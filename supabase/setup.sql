-- DeepThink v1. Run as the project owner in Supabase SQL Editor.
begin;
create schema if not exists deepthink;
revoke all on schema deepthink from public, anon, authenticated;
create table if not exists deepthink.people (
  uid uuid primary key, seen timestamptz not null,
  skipped uuid, skip_until timestamptz,
  bucket timestamptz default now(), requests int default 0
);
create table if not exists deepthink.questions (
  id uuid primary key default gen_random_uuid(),
  asker uuid not null, request_id uuid not null,
  body text not null check (char_length(body) between 1 and 2000),
  created timestamptz not null default now(),
  expires timestamptz not null default now()+interval '72 hours',
  deep boolean not null, search boolean not null,
  -- One valid answer pays for exactly this question. There is no transferable balance.
  paid boolean not null default false, solo boolean not null default false,
  answer text check(char_length(answer) between 1 and 5000),
  completed timestamptz, seconds numeric, author uuid,
  invite uuid unique, holder uuid, ticket uuid unique, started timestamptz,
  deadline timestamptz, extended boolean not null default false,
  pays_for uuid, receipt uuid unique, rating smallint default 0,
  unique(asker,request_id),
  check (rating between -1 and 1)
);
create index if not exists dt_seen on deepthink.people(seen);
create index if not exists dt_owner on deepthink.questions(asker,created desc);
create index if not exists dt_pool on deepthink.questions(paid desc, created) where answer is null;
create unique index if not exists dt_one_task on deepthink.questions(holder) where holder is not null;
create table if not exists deepthink.reports (
  uid uuid, question uuid, kind text, created timestamptz default now(),
  primary key(uid,question,kind)
);
-- Only a wake-up signal is replicated. Text and invitations never enter this table.
create table if not exists public.deepthink_events (
  owner uuid primary key, touched timestamptz not null default now()
);
alter table public.deepthink_events enable row level security;
revoke all on public.deepthink_events from public, anon, authenticated;
grant select on public.deepthink_events to authenticated;
drop policy if exists dt_read_own on public.deepthink_events;
create policy dt_read_own on public.deepthink_events for select to authenticated
  using (owner=(select auth.uid()));
do $$
begin
 if exists(select 1 from pg_publication where pubname='supabase_realtime' and not puballtables)
 and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime'
                and schemaname='public' and tablename='deepthink_events') then
   alter publication supabase_realtime add table public.deepthink_events;
 end if;
end $$;

create or replace function deepthink.cleanup() returns void
language plpgsql set search_path='' as $$
begin
 delete from deepthink.questions where coalesce(completed,created)<now()-interval '30 days'
   or (expires<=now() and (not paid or answer is null));
 delete from deepthink.reports where created<now()-interval '30 days';
 delete from deepthink.people where seen<now()-interval '30 days';
 delete from public.deepthink_events where touched<now()-interval '30 days';
end $$;

create or replace function deepthink.view_question(q deepthink.questions) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',q.id,'q',q.body,'paid',q.paid,'ready',q.answer is not null,
   'a',case when q.paid then q.answer end,'self',q.solo,'secs',q.seconds,'deep',q.deep,
   'search',q.search,'vote',q.rating,'created',q.created,'expires',q.expires)
$$;

create or replace function deepthink.run(p_action text, p_arg jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 u uuid := auth.uid();
 n timestamptz := clock_timestamp();
 me deepthink.people;
 mine deepthink.questions;
 job deepthink.questions;
 arg_id uuid := (p_arg->>'id')::uuid;
 token uuid := (p_arg->>'ticket')::uuid;
 txt text := regexp_replace(coalesce(p_arg->>'text',''),'^[[:space:]]+|[[:space:]]+$','','g');
 result jsonb := '{}';
 assigned boolean := false;
begin
 if u is null then raise exception 'AUTH'; end if;
 if p_action is null or p_action not in ('status','history','ask','match','submit','extend',
   'skip','invite','join','delete','vote','report','revoke') then raise exception 'ACTION'; end if;
 if octet_length(p_arg::text)>32000 then raise exception 'SIZE'; end if;

 -- Short mutation transactions serialize cross-claims, submission and solo fallback.
 -- Status reads do not lock the whole pool. The RPC never waits for a human.
 if p_action not in ('history','status') then
   perform pg_advisory_xact_lock(197730218, 1);
   n := clock_timestamp();
   update deepthink.questions set holder=null,ticket=null,deadline=null,pays_for=null
    where holder is not null and (deadline<=n or expires<=n);
   if random()<0.02 then perform deepthink.cleanup(); end if;
 end if;
 insert into deepthink.people(uid,seen) values(u,n)
 on conflict(uid) do update set seen=n where deepthink.people.seen<n-interval '10 seconds';
 if p_action not in ('history','status') then
   update deepthink.people set
     requests=case when bucket<n-interval '1 minute' then 1 else requests+1 end,
     bucket=case when bucket<n-interval '1 minute' then n else bucket end
   where uid=u returning * into me;
   if me.requests>90 then raise exception 'RATE'; end if;
 end if;
 select * into mine from deepthink.questions where asker=u and expires>n
    and (answer is null or not paid) order by created desc limit 1;
 select * into job from deepthink.questions where holder=u and deadline>n and expires>n;

 if p_action='ask' then
   if arg_id is null or char_length(txt) not between 1 and 2000 then raise exception 'QUESTION'; end if;
   if exists(select 1 from deepthink.questions where asker=u and request_id=arg_id) then
     null; -- replay after a lost HTTP response
   elsif mine.id is not null or job.id is not null then raise exception 'BUSY';
   else
     if (select count(*) from deepthink.questions where asker=u and created>n-interval '1 hour')>=30 then
       raise exception 'RATE';
     end if;
     insert into deepthink.questions(asker,request_id,body,deep,search,created,expires)
       values(u,arg_id,txt,coalesce((p_arg->>'deep')::boolean,true),
       coalesce((p_arg->>'search')::boolean,false),n,n+interval '72 hours') returning * into mine;
   end if;
 end if;

 if p_action in ('ask','match','join') then
   if p_action='join' then
     if job.id is not null or mine.solo then raise exception 'BUSY'; end if;
     select * into job from deepthink.questions where invite=arg_id and asker<>u and not solo
       and expires>n and answer is null and holder is null;
     if job.id is null then raise exception 'INVITE'; end if;
     assigned:=true;
   elsif job.id is null and mine.id is not null and not mine.paid then
     if mine.solo then
       job:=mine;
     else
       select q.* into job from deepthink.questions q
       where q.asker<>u and not q.solo and q.answer is null and q.expires>n and q.holder is null
         and (q.paid or exists(select 1 from deepthink.people p where p.uid=q.asker and p.seen>n-interval '60 seconds'))
         and (me.skipped is distinct from q.id or me.skip_until<=n)
         and not exists(select 1 from deepthink.reports r where r.uid=u and r.question=q.id)
       order by q.paid desc,q.created,q.id limit 1 for update skip locked;
       if job.id is null and mine.answer is null and mine.holder is null
          and mine.created<=n-interval '15 seconds' and mine.invite is null then
         update deepthink.questions set solo=true where id=mine.id returning * into job;
       end if;
     end if;
     assigned:=job.id is not null;
   end if;
   if assigned then
     update deepthink.questions set holder=u,ticket=gen_random_uuid(),started=n,extended=false,
       deadline=least(expires,n+case when deep then interval '180 seconds' else interval '120 seconds' end),
       pays_for=case when not mine.paid then mine.id end where id=job.id;
   end if;
 elsif p_action='submit' then
   if token is null or char_length(txt) not between 1 and 5000 then raise exception 'ANSWER'; end if;
   if exists(select 1 from deepthink.questions where receipt=token and author=u) then
     result:=jsonb_build_object('replayed',true);
   else
     if job.ticket is distinct from token then raise exception 'STALE'; end if;
     if job.pays_for is not null and job.pays_for is distinct from mine.id then raise exception 'STALE'; end if;
     update deepthink.questions set answer=txt,author=u,completed=n,receipt=token,
       seconds=round(extract(epoch from (n-started)),1),holder=null,ticket=null,
       deadline=null,invite=null,pays_for=null where id=job.id;
     update deepthink.questions set paid=true where id=job.pays_for and asker=u;
     insert into public.deepthink_events(owner,touched) values(job.asker,n)
       on conflict(owner) do update set touched=n;
     result:=jsonb_build_object('gift',job.pays_for is null);
   end if;
 elsif p_action in ('skip','extend') or (p_action='report' and token is not null) then
   if token is null or job.ticket is distinct from token then raise exception 'STALE'; end if;
   if p_action='extend' then
     if job.extended then raise exception 'LIMIT'; end if;
     update deepthink.questions set extended=true,deadline=least(expires,deadline+interval '120 seconds')
       where id=job.id;
   else
     if p_action='report' and not job.solo then
       insert into deepthink.reports values(u,job.id,'question',n) on conflict do nothing;
     end if;
     update deepthink.people set skipped=job.id,skip_until=n+interval '60 seconds' where uid=u;
     update deepthink.questions set holder=null,ticket=null,deadline=null,pays_for=null where id=job.id;
   end if;
 elsif p_action in ('invite','revoke') then
   if mine.id is null or mine.id<>arg_id or arg_id is null or mine.solo or mine.answer is not null then
     raise exception 'INVITE';
   end if;
   update deepthink.questions set invite=case when p_action='invite' then coalesce(invite,gen_random_uuid()) end
    where id=mine.id returning jsonb_build_object('invite',invite) into result;
 elsif p_action='delete' then
   if exists(select 1 from deepthink.questions where asker=u and id=arg_id) then
     update deepthink.questions set holder=null,ticket=null,deadline=null,pays_for=null
       where holder=u and pays_for=arg_id;
     delete from deepthink.questions where asker=u and id=arg_id;
   end if;
 elsif p_action in ('vote','report') then
   if not exists(select 1 from deepthink.questions where id=arg_id and asker=u and paid and answer is not null)
      then raise exception 'MISSING'; end if;
   if p_action='vote' then
     update deepthink.questions set rating=coalesce((p_arg->>'vote')::smallint,0) where id=arg_id;
   else
     insert into deepthink.reports values(u,arg_id,'answer',n) on conflict do nothing;
   end if;
 end if;
 select * into mine from deepthink.questions where asker=u and expires>n
    and (answer is null or not paid) order by created desc limit 1;
 select * into job from deepthink.questions where holder=u and deadline>n and expires>n;
 if p_action='history' then
   result:=jsonb_build_object('items',coalesce((select jsonb_agg(deepthink.view_question(sub.q) order by (sub.q).created desc)
     from (select q from deepthink.questions q where q.asker=u and
       ((q.answer is not null and q.paid and q.completed>n-interval '30 days') or q.expires>n)
       order by created desc limit 100) sub),'[]'::jsonb));
 end if;
 return result || jsonb_build_object(
   'online',(select count(*) from deepthink.people where seen>n-interval '60 seconds'),
   'active',case when mine.id is not null then deepthink.view_question(mine) end,
   'linked',mine.invite is not null,'claimed',mine.holder is not null,
   'wait',greatest(0,ceil(extract(epoch from mine.created+interval '15 seconds'-n))),
   'task',case when job.id is not null then jsonb_build_object('ticket',job.ticket,'q',job.body,
      'self',job.solo,'guest',job.pays_for is null,'deep',job.deep,'search',job.search,
      'remaining',ceil(extract(epoch from job.deadline-n)),'extended',job.extended) end);
end $$;
revoke all on all functions in schema deepthink from public,anon,authenticated;
revoke all on all tables in schema deepthink from public,anon,authenticated;
alter table deepthink.people enable row level security;
alter table deepthink.questions enable row level security;
alter table deepthink.reports enable row level security;
grant usage on schema deepthink to authenticated;
grant execute on function deepthink.run(text,jsonb) to authenticated;
create or replace function public.deepthink_rpc(p_action text, p_arg jsonb default '{}')
returns jsonb language sql security invoker set search_path='' as $$
 select deepthink.run(p_action,p_arg)
$$;
revoke all on function public.deepthink_rpc(text,jsonb) from public,anon;
grant execute on function public.deepthink_rpc(text,jsonb) to authenticated;
-- If pg_cron is already enabled, also clean up when there is no traffic.
do $$
begin
 if exists(select 1 from pg_extension where extname='pg_cron') then
   perform cron.schedule('deepthink-cleanup','17 * * * *','select deepthink.cleanup()');
 end if;
end $$;
notify pgrst,'reload schema';
commit;
