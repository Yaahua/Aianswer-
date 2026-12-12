import unittest
from concurrent.futures import ThreadPoolExecutor
from db import call, connect, install, uid, psycopg

def ask(user, text="question", **args):
    return call(user,'ask',text=text,id=uid(),**args)
def submit(user, job, text='reply'):
    return call(user,'submit',text=text,ticket=job['ticket'])
def sql(query,*args):
    with connect() as db:
        db.execute(query,args)
def parallel(count, func):
    with ThreadPoolExecutor(count) as pool:
        return list(pool.map(func, range(count)))
def pair():
    a,b=uid(),uid()
    ask(a,"a")
    tb=ask(b,"b")["task"]
    ta=call(a,'match')["task"]
    return a,b,ta,tb

class PoolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        install()
    def setUp(self):
        sql('truncate deepthink.people,deepthink.questions,deepthink.reports,public.deepthink_events')
    def test_double_post(self):
        a,k=uid(),uid()
        replies=parallel(10,lambda _: call(a,'ask',id=k,text='a'))
        self.assertEqual(len({x['active']['id'] for x in replies}),1)
        with self.assertRaisesRegex(psycopg.Error,'BUSY'):ask(a)
    def test_solo_boundary(self):
        a=uid()
        initial=ask(a)
        self.assertEqual(initial['wait'],10)
        self.assertIsNone(initial['task'])
        sql("update deepthink.questions set created=now()-interval '9 seconds'")
        self.assertIsNone(call(a,'match')['task'])
        sql("update deepthink.questions set created=now()-interval '10 seconds'")
        task=call(a,'match')['task']
        self.assertTrue(task['self'])
        self.assertIsNone(ask(uid())['task'])
        submit(a,task,'solo')
        self.assertEqual(call(a,'history')['items'][0]['a'],'solo')
        self.assertFalse(ask(a)['active']['paid'])
    def test_locked_history_and_replay(self):
        a,b,ta,tb=pair()
        self.assertEqual([ta['q'],tb['q']],['b','a'])
        submit(a,ta,'secret')
        locked=call(b,'history')
        self.assertTrue(locked['active']['ready'])
        self.assertNotIn('secret',str(locked))
        self.assertNotIn('secret',str(call(uid(),'history')))
        self.assertTrue(submit(a,ta,'overwritten')['replayed'])
        submit(b,tb)
        self.assertEqual(call(b,'history')['items'][0]['a'],'secret')
        self.assertIsNone(call(a,'status')['active'])
    def test_pending_paid_priority_and_offline(self):
        a,b,ta,tb=pair()
        submit(a,ta)
        sql("update deepthink.questions set deadline=now()-interval '1 second' where holder=%s",b)
        sql("update deepthink.people set seen=now()-interval '1 day'")
        c=uid()
        tc=ask(c)['task']
        self.assertEqual(tc['q'],'a')
        with self.assertRaisesRegex(psycopg.Error,'STALE'): submit(b,tb)
        submit(c,tc,'asynchronous')
        self.assertEqual(call(a,'history')['items'][0]['a'],'asynchronous')
    def test_thirty_two_claimants(self):
        a=uid()
        ask(a,'unique target')
        res=parallel(32,lambda i:ask(uid(),str(i)))
        tasks=[r['task'] for r in res if r['task']]
        self.assertEqual(sum(t['q']=='unique target' for t in tasks),1)
        self.assertEqual(len({t['q'] for t in tasks}),len(tasks))
        self.assertEqual(len(tasks),32)
    def test_submit_race(self):
        a,b,ta,tb=pair()
        replies=parallel(12,lambda i:submit(a,ta,str(i)))
        self.assertEqual(sum(bool(r.get('replayed')) for r in replies),11)
        submit(b,tb)
        self.assertTrue(call(b,'history')['items'][0]['a'].isdigit())
    def test_invitation(self):
        a,b,c=uid(),uid(),uid()
        q=ask(a)['active']['id']
        k=call(a,'invite',id=q)['invite']
        with self.assertRaisesRegex(psycopg.Error,'INVITE'):call(a,'join',id=k)
        call(a,'revoke',id=q)
        with self.assertRaisesRegex(psycopg.Error,'INVITE'):call(b,'join',id=k)
        k=call(a,'invite',id=q)['invite']
        task=call(b,'join',id=k)['task']
        self.assertTrue(task['guest'])
        with self.assertRaisesRegex(psycopg.Error,'INVITE'):call(c,'join',id=k)
        self.assertTrue(submit(b,task)['gift'])
        self.assertFalse(call(a,'status')['active']['paid'])
        self.assertIsNone(call(a,'status')['active']['a'])
        with self.assertRaisesRegex(psycopg.Error,'INVITE'):call(c,'join',id=k)
    def test_async_invite_unlock(self):
        a,b,ta,tb=pair()
        submit(a,ta)
        call(b,'skip',ticket=tb['ticket'])
        q=call(a,'status')['active']['id']
        k=call(a,'invite',id=q)['invite']
        c=uid()
        submit(c,call(c,'join',id=k)['task'],'friend')
        self.assertEqual(call(a,'history')['items'][0]['a'],'friend')
    def test_lease_protection(self):
        a,b,ta,tb=pair()
        with self.assertRaisesRegex(psycopg.Error,'STALE'):submit(uid(),ta)
        self.assertGreater(call(a,'extend',ticket=ta['ticket'])['task']['remaining'],180)
        with self.assertRaisesRegex(psycopg.Error,'LIMIT'):call(a,'extend',ticket=ta['ticket'])
        call(a,'skip',ticket=ta['ticket'])
        self.assertIsNone(call(a,'match')['task'])
        with self.assertRaisesRegex(psycopg.Error,'STALE'):submit(a,ta)
    def test_delete_and_expire(self):
        a,b,ta,tb=pair()
        q=call(a,'status')['active']['id']
        call(b,'delete',id=q)
        self.assertIsNotNone(call(a,'status')['active'])
        call(a,'delete',id=q)
        with self.assertRaisesRegex(psycopg.Error,'STALE'):submit(b,tb)
        sql("update deepthink.questions set expires=now()-interval '1 second'")
        self.assertEqual(call(b,'history')['items'],[])
        ask(b)
    def test_validation(self):
        a=uid()
        for bad in ['  \t\n','a'*2001]:
            with self.assertRaisesRegex(psycopg.Error,'QUESTION'):ask(a,bad)
        a,b,ta,tb=pair()
        for bad in ['   ','x'*5001]:
            with self.assertRaisesRegex(psycopg.Error,'ANSWER'):submit(a,ta,bad)
    def test_privileges(self):
        a,b,ta,tb=pair()
        submit(a,ta)
        with connect() as db:
            db.execute('set role anon')
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                db.execute("select public.deepthink_rpc('history')")
            db.execute('set role authenticated')
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                db.execute("select * from deepthink.questions")
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                db.execute("update deepthink.questions set paid=true")
            for user,count in [(a,0),(b,1)]:
                db.execute("select set_config('request.jwt.claim.sub',%s,false)",(user,))
                self.assertEqual(len(db.execute('select * from public.deepthink_events').fetchall()),count)
    def test_report_vote_and_history_expiry(self):
        a,b,ta,tb=pair()
        submit(a,ta);submit(b,tb)
        q=call(b,'history')['items'][0]['id']
        call(b,'vote',id=q,vote=1)
        call(b,'report',id=q)
        self.assertEqual(call(b,'history')['items'][0]['vote'],1)
        with self.assertRaisesRegex(psycopg.Error,'MISSING'):call(a,'vote',id=q,vote=-1)
        sql("update deepthink.questions set created=now()-interval '31 days', completed=now()-interval '31 days',expires=now()-interval '28 days'")
        self.assertEqual(call(b,'history')['items'],[])
        sql('select deepthink.cleanup()')
    def test_rate(self):
        a=uid()
        ask(a)
        sql("update deepthink.people set requests=90")
        with self.assertRaisesRegex(psycopg.Error,'RATE'):call(a,'match')

if __name__=='__main__':unittest.main(verbosity=2)
