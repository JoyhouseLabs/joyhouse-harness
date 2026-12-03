import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { Store, hash } from '../services/library-sync/store.mjs'
import { WebStore, SESSION_AGE } from '../services/library-sync/web-store.mjs'
import { createSyncHandler } from '../services/library-sync/server.mjs'
import { resolvePath, externalLink } from '../packages/joyhouse-library-web/src/preview.mjs'

function fixture(t) {
  const store=new Store(':memory:');t.after(()=>store.close())
  const token=store.provision('alice','alice-vault','Desktop'),other=store.provision('bob','bob-vault','Other')
  const device=store.authorize(token,'alice-vault')
  const write=(path,content,base=0)=>store.commit('alice-vault',device,{path,baseRev:base,dataBase64:content===null?null:Buffer.from(content).toString('base64')})
  const handler=createSyncHandler(store,{publicUrl:'https://cloud.example.test'})
  async function request(path,{data,method=data?'POST':'GET',cookie='',csrf='',origin='https://cloud.example.test',headers={}}={}) {
    const req=Readable.from(data===undefined?[]:[Buffer.from(JSON.stringify(data))]);req.url=path;req.method=method
    req.socket={remoteAddress:'127.0.0.1'};req.headers={origin,cookie,'x-csrf-token':csrf,'content-type':'application/json',...headers}
    let status,responseHeaders,raw
    await handler(req,{writeHead(code,value){status=code;responseHeaders=value},end(value){raw=value===undefined?Buffer.alloc(0):Buffer.from(value)}})
    return {status,headers:responseHeaders,raw,body:responseHeaders['Content-Type']?.startsWith('application/json')?JSON.parse(raw):null}
  }
  async function login(){const response=await request('/web/api/login',{data:{vault:'alice-vault',token}});assert.equal(response.status,200);return {cookie:response.headers['Set-Cookie'].split(';')[0],csrf:response.body.csrf}}
  return {store,token,other,write,request,login}
}

test('web login establishes a bounded HttpOnly session; no device token returned or persisted in sessions',async t=>{
  const {store,token,request,login}=fixture(t)
  const page=await request('/');assert.equal(page.status,200);assert.match(page.raw.toString(),/登录你的资料库/)
  assert.match(page.headers['Content-Security-Policy'],/frame-ancestors 'none'/)
  assert.equal((await request('/web/api/entries')).status,401)
  assert.equal((await request('/web/api/image?path=a.png')).status,401)
  assert.equal((await request('/web/api/login',{data:{vault:'alice-vault',token},origin:'https://evil.test'})).status,403)
  assert.equal((await request('/web/api/login',{data:{vault:'alice-vault',token,endpoint:'https://other.test'}})).status,400)
  const response=await request('/web/api/login',{data:{vault:'alice-vault',token}})
  assert.match(response.headers['Set-Cookie'],/^__Host-joyhouse_library=/)
  for(const flag of ['HttpOnly','SameSite=Strict','Secure','Path=/','Max-Age=43200'])assert.ok(response.headers['Set-Cookie'].includes(flag))
  assert.ok(!response.raw.toString().includes(token))
  const auth=await login();const session=await request('/web/api/session',auth)
  assert.equal(session.body.account,'alice');assert.equal(session.body.vault,'alice-vault')
  const saved=store.db.prepare('SELECT * FROM web_sessions').all();assert.ok(!JSON.stringify(saved).includes(token))
  assert.ok(saved.every(row=>row.hash!==auth.cookie.split('=')[1]))
  assert.equal((await request('/v1/vaults/alice-vault/manifest',auth)).status,401)
  assert.equal((await request('/web/api/logout',{...auth,method:'POST',csrf:''})).status,403)
  assert.equal((await request('/web/api/logout',{...auth,method:'POST'})).status,200)
  assert.equal((await request('/web/api/session',auth)).status,401)
})

test('web list, full text search, pagination and images are scoped to the logged in vault',async t=>{
  const {store,write,other,request,login}=fixture(t)
  const image=Buffer.from([137,80,78,71,13,10,26,10])
  const pic=write('attachments/a.png',image)
  write('notes/work-log-2026-11-08.md','# 工作日志\n\n今天画了一只猫\n![[attachments/a.png]]')
  for(let i=0;i<52;i++)write(`notes/note-${i}.md`,`# 记录 ${i}\n文本`)
  store.commit('bob-vault',store.authorize(other,'bob-vault'),{path:'secret.md',baseRev:0,dataBase64:Buffer.from('secret').toString('base64')})
  const auth=await login()
  const list=await request('/web/api/entries',auth);assert.equal(list.body.total,54);assert.equal(list.body.items.length,50);assert.equal(list.body.next,50)
  assert.equal((await request('/web/api/entries?offset=50',auth)).body.items.length,4)
  const found=await request('/web/api/entries?q='+encodeURIComponent('画了一只猫'),auth);assert.equal(found.body.items.length,1);assert.equal(found.body.items[0].title,'工作日志')
  assert.equal((await request('/web/api/entries?kind=logs',auth)).body.total,1)
  assert.equal((await request('/web/api/entries?kind=images',auth)).body.total,1)
  assert.equal((await request('/web/api/entries?q=secret&vault=bob-vault',auth)).body.total,0)
  assert.equal((await request('/web/api/note?path=secret.md',auth)).status,404)
  const result=await request(`/web/api/image?path=attachments/a.png&rev=${pic.rev}`,auth)
  assert.equal(result.headers['Content-Type'],'image/png');assert.equal(result.headers['Cache-Control'],'no-store');assert.deepEqual(result.raw,image)
  assert.equal((await request('/web/api/image?path=../private.png',auth)).status,400)
  assert.equal((await request('/web/api/entries?offset=-1',auth)).status,400)
  assert.equal((await request('/web/api/note?path=attachments/a.png',auth)).status,400)
  assert.equal((await request('/web/api/entries?kind=bad',auth)).status,400)
})

test('browser can recover an existing version only into a copy; CSRF, arbitrary writes and replacement are blocked',async t=>{
  const {store,write,request,login}=fixture(t),auth=await login()
  const first=write('notes/day.md','# old'),second=write('notes/day.md','# current',first.rev)
  assert.equal((await request('/web/api/restore',{...auth,data:{path:'notes/day.md',rev:first.rev},csrf:''})).status,403)
  assert.equal((await request('/web/api/restore',{...auth,data:{path:'notes/day.md',rev:first.rev},origin:'https://evil.test'})).status,403)
  assert.equal((await request('/web/api/commit',{...auth,data:{path:'notes/day.md',content:'overwrite'}})).status,404)
  const restored=await request('/web/api/restore',{...auth,data:{path:'notes/day.md',rev:first.rev}})
  assert.equal(restored.status,200);assert.notEqual(restored.body.path,'notes/day.md')
  assert.equal((await request('/web/api/note?path=notes/day.md',auth)).body.content,'# current')
  const copy=await request('/web/api/note?path='+encodeURIComponent(restored.body.path),auth);assert.equal(copy.body.content,'# old')
  assert.equal((await request('/web/api/restore',{...auth,data:{path:'notes/day.md',rev:first.rev}})).body.rev,restored.body.rev)
  write(restored.body.path,'newly edited copy',restored.body.rev)
  assert.equal((await request('/web/api/restore',{...auth,data:{path:'notes/day.md',rev:first.rev}})).status,409)
  write('notes/day.md',null,second.rev)
  assert.equal((await request('/web/api/entries?kind=deleted',auth)).body.items[0].path,'notes/day.md')
  assert.equal((await request('/web/api/note?path=notes/day.md',auth)).status,410)
  assert.equal((await request('/web/api/note?path=notes/day.md&rev='+first.rev,auth)).body.content,'# old')
  assert.equal((await request('/web/api/history?path=notes/day.md',auth)).body.length,3)
  assert.ok(store.manifest('alice-vault').some(entry=>entry.path===restored.body.path))
})

test('session expiry, device revocation, login rate limiting and static route traversal',async t=>{
  const {store,token,request,login}=fixture(t)
  const auth=await login();store.revoke(token)
  assert.equal((await request('/web/api/session',auth)).status,401)
  const newToken=store.provision('alice','alice-vault','new'),web=new WebStore(store),session=web.login('alice-vault',newToken,100)
  assert.equal(web.authorize(session.session,101).vault,'alice-vault')
  assert.throws(()=>web.authorize(session.session,100+SESSION_AGE),/UNAUTHORIZED/)
  assert.equal((await request('/web/../../../etc/passwd')).status,404)
  for(let i=0;i<20;i++)assert.equal((await request('/web/api/login',{data:{vault:'alice-vault',token:'b'.repeat(64)}})).status,401)
  assert.equal((await request('/web/api/login',{data:{vault:'alice-vault',token:newToken}})).status,429)
})

test('preview links resolve inside the library; schemes and external image targets cannot become asset URLs',()=>{
  const manifest=[{path:'notes/a.md',hash:'a'},{path:'attachments/cat.png',hash:'b'},{path:'other/deleted.md',hash:null}]
  assert.equal(resolvePath('../attachments/cat.png','notes/a.md',manifest,true),'attachments/cat.png')
  assert.equal(resolvePath('cat.png|300','notes/a.md',manifest,true),'attachments/cat.png')
  assert.equal(resolvePath('a','notes/other.md',manifest),'notes/a.md')
  for(const target of ['https://tracker.test/a.png','javascript:alert(1)','data:image/svg+xml,xxx','../../secret.png','%2e%2e/%2e%2e/secret.png','other/deleted.md'])assert.equal(resolvePath(target,'notes/a.md',manifest,true),null)
  assert.equal(externalLink('javascript:alert(1)'),null);assert.equal(externalLink('https://user:password@example.com'),null)
  assert.equal(externalLink('https://example.com/read'),'https://example.com/read')
})
