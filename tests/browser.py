"""Run with an empty database. Supabase Auth/HTTP boundary mocked, actual SDK, browser and PostgreSQL."""
import os, json, time, base64
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from db import call, connect, uid, install, ROOT, psycopg

install()
errors=[]
origin='https://example.test'
def b64(obj):
    return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip('=')
def page(browser, width=392, url='/', user=None):
    user=user or uid()
    p=browser.new_page(viewport={'width':width,'height':684})
    p.set_default_timeout(5500)
    p.on("pageerror", lambda err: errors.append(str(err)))
    def route(req):
        r=req.request
        if r.url.startswith(origin+'/'):
            path=r.url[len(origin):].split('?')[0] or '/'
            if path=='/docs/config.js':
                return req.fulfill(content_type='application/javascript',body="window.DEEPTHINK={url:'https://database.test',key:'sb_publishable_mock'}")
            return req.fulfill(path=ROOT/(path.strip('/') or 'index.html'))
        headers={'access-control-allow-origin':origin,'access-control-allow-headers':r.headers.get('access-control-request-headers','*'),'access-control-allow-methods':'POST,GET,OPTIONS'}
        if r.method=='OPTIONS': return req.fulfill(status=200,headers=headers)
        if '/auth/v1/' in r.url:
            jwt=b64({'alg':'HS256'})+'.'+b64({'sub':user,'exp':int(time.time())+3600})+'.YQ'
            return req.fulfill(headers=headers,json={'user':{'id':user,'is_anonymous':True},'access_token':jwt,'refresh_token':'test','expires_in':3600,'token_type':'bearer'})
        if r.url.endswith('/rpc/deepthink_rpc'):
            payload=r.post_data_json
            try:
                res=call(user,payload['p_action'],**payload['p_arg'])
                return req.fulfill(headers=headers,json=res)
            except psycopg.Error as exc:
                return req.fulfill(status=400,headers=headers,json={'message':str(exc).splitlines()[0]})
        req.abort()
    p.route('**/*',route)
    p.route_web_socket('**/*',lambda ws:None)
    p.goto(origin+url)
    expect(p.locator('#online')).to_contain_text('碳基算力节点在线')
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
    return p

def send(p,text):
    p.fill('#question',text)
    p.click('#send'); p.click('#yes')
    p.locator('#confirm').wait_for(state='hidden')
def answer(p,text):
    p.fill('#reply',text);p.click('#submit')
    p.click('#show')
def reset():
    with connect() as db:db.execute("truncate deepthink.questions,deepthink.people,deepthink.reports,public.deepthink_events")

with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=os.environ.get('CHROME') or None,args=['--disable-gpu'])
    try:
        a=page(b)
        expect(a.locator('body')).not_to_contain_text('真人互答')
        expect(a.locator('body')).not_to_contain_text('单人也能玩')
        a.route('**/rpc/deepthink_rpc',lambda route: route.fulfill(status=503,json={'message':'test outage'}))
        a.reload()
        expect(a.locator('#connection button')).to_have_text(['重试'])
        a.unroute('**/rpc/deepthink_rpc')
        a.click('#connection button')
        expect(a.locator('#online')).to_contain_text('碳基算力节点在线')
        print('PASS retry returns to automatic matching without a mode picker')
        a.fill('#question','draft');a.click('#send');a.click('#no')
        expect(a.locator('#question')).to_have_value('draft')
        send(a,'为什么讨论AI幻觉的问题现在越来越少了')
        expect(a.locator('#matchPhase')).to_have_text('正在连接网络中，请等待 7s')
        expect(a.locator('.wait button')).to_have_text(['稍后查看'])
        expect(a.locator('#matchPhase')).to_have_text('正在调用工具中 3s',timeout=8500)
        expect(a.locator('.wait button')).to_have_text(['稍后查看'])
        expect(a.locator('#prompt')).to_contain_text('为什么讨论AI',timeout=5000)
        print('PASS 7s network and 3s tool countdown, then solo fallback')
        a.click('#submit');expect(a.locator('#hint')).to_contain_text('请先')
        answer(a,'<img src=x onerror=alert(1)>')
        expect(a.locator('.answer')).to_have_text('<img src=x onerror=alert(1)>')
        assert not a.locator('.answer img').count()
        a.click('#menu');a.click('#new');expect(a.locator('#welcome')).to_be_visible()
        a.close()
        print('PASS blank validation, XSS escaping, new chat')
        reset()
        a=page(b,360);other=page(b,1280)
        send(a,'A?');send(other,'B?')
        expect(a.locator('#prompt')).to_have_text('B?')
        expect(other.locator('#prompt')).to_have_text('A?')
        other.click('#extend');expect(other.locator('#extend')).to_be_hidden()
        answer(a,'answer from A')
        expect(a.locator('.wait')).to_contain_text('正在深度思考')
        other.reload();expect(other.locator('#prompt')).to_have_text('A?')
        assert 'answer from A' not in other.locator('body').inner_text()
        answer(other,'answer from B')
        expect(other.locator('.answer')).to_have_text('answer from A')
        expect(a.locator('.answer')).to_have_text('answer from B',timeout=11000)
        a.reload();a.click('#menu');a.locator('.history-row button').first.click()
        expect(a.locator('.answer')).to_have_text('answer from B')
        print('PASS two independent identities, lease extension, reload, polling recovery, history')
        a.close();other.close();reset()
        # Existing invitation links must remain usable after removing the wait-screen actions.
        owner=uid()
        question=call(owner,'ask',id=uid(),text='friend?')['active']
        token=call(owner,'invite',id=question['id'])['invite']
        a=page(b,320,user=owner)
        expect(a.locator('.wait')).not_to_contain_text('邀请好友')
        other=page(b,url='/#invite='+token)
        other.get_by_text('接受邀请',exact=True).click()
        expect(other.locator('#prompt')).to_have_text('friend?')
        answer(other,'from a friend')
        expect(a.locator('.wait')).to_contain_text('已收到回答',timeout=11000)
        expect(a.locator('.wait')).not_to_contain_text('邀请好友')
        assert 'from a friend' not in a.locator('body').inner_text()
        send(other,'my turn')
        expect(a.locator('#prompt')).to_have_text('my turn')
        answer(a,'received')
        expect(a.locator('.answer')).to_have_text('from a friend')
        print('PASS invitation, guest answer locked until recipient contributes')
        assert not errors,errors
    except Exception:
        print(errors)
        for context in b.contexts:
            for tab in context.pages:print(tab.locator('body').inner_text()[:500])
        raise
    finally:b.close()
