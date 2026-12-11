"""Only use a disposable, empty PostgreSQL database. Never use a production URL."""
import os
import uuid
from pathlib import Path
import psycopg
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
def connect():
    return psycopg.connect(os.environ["TEST_DATABASE_URL"], autocommit=True)

def install():
    with connect() as db:
        if db.execute("select to_regnamespace('auth') is not null or to_regnamespace('deepthink') is not null").fetchone()[0]:
            raise RuntimeError("Use a fresh disposable database")
        for role in ['anon', 'authenticated']:
            if not db.execute('select 1 from pg_roles where rolname=%s',(role,)).fetchone():
                db.execute(f'create role {role} nologin')
        db.execute("""create schema auth;
          create function auth.uid() returns uuid language sql stable as
          $$select current_setting('request.jwt.claim.sub',true)::uuid$$;
          grant usage on schema auth to authenticated;
          create publication supabase_realtime;""")
        for _ in range(2):
            db.execute((ROOT/'supabase/setup.sql').read_text())

def uid():
    return str(uuid.uuid4())

def call(user, action, **args):
    with connect() as db:
        db.execute("select set_config('request.jwt.claim.sub',%s,false)", (user,))
        db.execute('set role authenticated')
        return db.execute('select public.deepthink_rpc(%s,%s)',(action,Jsonb(args))).fetchone()[0]
