import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { Store,hash } from '../services/library-sync/store.mjs'
import { IdentityStore,oauthConfig,exchangeCode } from '../services/library-sync/identity.mjs'
import { SESSION_AGE } from '../services/library-sync/web-store.mjs'
import { createSyncHandler } from '../services/library-sync/server.mjs'

function fixture(t){
  const store=new Store(':memory:');t.after(()=>store.close())
  const token=store.provision('same-name','old-library','Original desktop')
  const handler=createSyncHandler(store,{publicUrl:'https://cloud.test',oauth:{authOrigin:'https://auth.test',clientId:'registered-client'},exchange:async(config,code,verifier)=>{
    calls.push({config,code,verifier});return {user_id:code,status:code==='suspended'.repeat(4)?'suspended':'active',display_name:'same-name'}
  }}),calls=[]
  async function request(path,{data,method=data?'POST':'GET',cookie='',csrf='',vault='',origin='https://cloud.test',headers={}}={}){
    const req=Readable.from(data===undefined?[]:[Buffer.from(JSON.stringify(data))]);req.url=path;req.method=method
    req.socket={remoteAddress:'127.0.0.1'};req.headers={origin,cookie,'content-type':'application/json','x-csrf-token':csrf,'x-library-vault':vault,...headers}
    let status,responseHeaders,raw
    await handler(req,{writeHead(code,value){status=code;responseHeaders=value},end(value){raw=Buffer.from(value??'')}})
    return {status,headers:responseHeaders,body:responseHeaders['Content-Type']?.includes('application/json')?JSON.parse(raw):null,raw}
  }
  async function start(){const r=await request('/web/oauth/start');assert.equal(r.status,302);return {url:new URL(r.headers.Location),cookie:r.headers['Set-Cookie'].split(';')[0],response:r}}
  async function finish(attempt,code='alice'.repeat(8),options={}){return request('/auth/callback?'+new URLSearchParams({state:attempt.url.searchParams.get('state'),code}),{cookie:attempt.cookie,headers:{'sec-fetch-site':'cross-site'},...options})}
  async function login(code){const result=await finish(await start(),code);assert.equal(result.headers.Location,'/');const cookie=result.headers['Set-Cookie'][1].split(';')[0],session=(await request('/web/api/session',{cookie})).body;return {cookie,csrf:session.csrf,vault:session.vault,session}}
  return {store,token,request,start,finish,login,calls}
}

test('OAuth binds state to the initiating browser, uses PKCE and rejects replay, expiry and inactive accounts',async t=>{
  const f=fixture(t),a=await f.start()
  assert.equal(a.url.origin,'https://auth.test');assert.equal(a.url.pathname,'/oauth/authorize')
  assert.equal(a.url.searchParams.get('redirect_uri'),'https://cloud.test/auth/callback')
  assert.equal(a.url.searchParams.get('code_challenge_method'),'S256')
  assert.match(a.response.headers['Set-Cookie'],/HttpOnly; SameSite=Lax; Max-Age=600; Secure/)
  assert.equal((await f.finish(a,undefined,{cookie:''})).headers.Location,'/?login=failed');assert.equal(f.calls.length,0)
  const ok=await f.finish(a);assert.equal(ok.headers.Location,'/');assert.equal(f.calls.length,1)
  assert.equal(a.url.searchParams.get('code_challenge'),createHash('sha256').update(f.calls[0].verifier).digest('base64url'))
  assert.match(ok.headers['Set-Cookie'][1],/HttpOnly; SameSite=Strict; Max-Age=43200; Secure/)
  assert.equal((await f.finish(a)).headers.Location,'/?login=failed');assert.equal(f.calls.length,1)
  const b=await f.start();f.store.db.prepare('UPDATE library_oauth_attempts SET expires=0').run()
  assert.equal((await f.finish(b)).headers.Location,'/?login=failed');assert.equal(f.calls.length,1)
  assert.equal((await f.finish(await f.start(),'suspended'.repeat(4))).headers.Location,'/?login=failed')
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM library_identities').get().n,1)
  const sessions=f.store.db.prepare('SELECT * FROM library_account_sessions').all();assert.equal(sessions.length,1)
  assert.ok(!JSON.stringify(sessions).includes(ok.headers['Set-Cookie'][1].split(';')[0].split('=')[1]))
})

test('old library ownership requires both WeChat and a valid vault credential, never a matching display name',async t=>{
  const f=fixture(t),a=await f.login()
  assert.equal(a.session.vault,null);assert.deepEqual(a.session.libraries,[])
  assert.equal((await f.request('/web/api/manifest',a)).status,409)
  assert.equal((await f.request('/web/api/bind',{...a,data:{vault:'old-library',token:'b'.repeat(64)}})).status,401)
  assert.equal((await f.request('/web/api/bind',{...a,data:{vault:'old-library',token:f.token},csrf:''})).status,403)
  assert.equal((await f.request('/web/api/bind',{...a,data:{vault:'old-library',token:f.token,endpoint:'https://evil.test'}})).status,400)
  const bound=await f.request('/web/api/bind',{...a,data:{vault:'old-library',token:f.token}})
  assert.equal(bound.status,200);assert.equal(bound.body.vault,'old-library');a.vault=bound.body.vault
  assert.equal((await f.request('/web/api/bind',{...a,data:{vault:'old-library',token:f.token}})).status,200)
  assert.equal(f.store.db.prepare('SELECT account FROM vaults WHERE id=?').get('old-library').account,'same-name')
  const b=await f.login('bob'.repeat(10));assert.equal(b.session.vault,null)
  assert.equal((await f.request('/web/api/bind',{...b,data:{vault:'old-library',token:f.token}})).status,409)
  assert.equal((await f.request('/web/api/select-library',{...b,data:{vault:'old-library'}})).status,403)
  assert.equal((await f.request('/web/api/session',b)).body.vault,null)
  assert.equal((await f.login()).session.vault,'old-library')
  const legacy=await f.request('/web/api/login',{data:{vault:'old-library',token:f.token}}),device={cookie:legacy.headers['Set-Cookie'].split(';')[0],csrf:legacy.body.csrf}
  for(const route of ['bind','create-library','device-connection'])assert.equal((await f.request('/web/api/'+route,{...device,data:{vault:'old-library',token:f.token,label:'PC'}})).status,403)
  assert.equal((await f.request('/web/api/logout',{...a,data:{}})).status,200);assert.equal((await f.request('/web/api/session',a)).status,401)
})

test('WeChat library selection scopes content, download, recovery and device revocation; stale tabs fail closed',async t=>{
  const f=fixture(t),a=await f.login()
  const created=await f.request('/web/api/create-library',{...a,data:{}});assert.equal(created.status,200);a.vault=created.body.vault
  const connection=await f.request('/web/api/device-connection',{...a,data:{label:'Laptop'}});assert.equal(connection.status,200)
  const c=connection.body,d=f.store.authorize(c.token,c.vault)
  assert.equal(c.protocol,1);assert.equal(c.endpoint,'https://cloud.test');assert.equal(c.vault,a.vault)
  const first=f.store.commit(c.vault,d,{path:'notes/day.md',baseRev:0,dataBase64:Buffer.from('# first').toString('base64')})
  f.store.commit(c.vault,d,{path:'notes/day.md',baseRev:first.rev,dataBase64:Buffer.from('# second').toString('base64')})
  assert.equal((await f.request('/web/api/note?path=notes/day.md',a)).body.content,'# second')
  const restored=await f.request('/web/api/restore',{...a,data:{path:'notes/day.md',rev:first.rev}});assert.equal(restored.status,200);assert.notEqual(restored.body.path,'notes/day.md')
  assert.equal((await f.request('/v1/vaults/'+a.vault+'/manifest',a)).status,401)
  const another=await f.request('/web/api/create-library',{...a,data:{}});assert.equal(another.status,200)
  for(const route of ['device-connection','restore'])assert.equal((await f.request('/web/api/'+route,{...a,data:{label:'PC',path:'notes/day.md',rev:first.rev}})).status,409)
  assert.equal((await f.request('/web/api/note?path=notes/day.md',a)).status,409)
  assert.equal((await f.request('/web/api/image?path=pic.png&vault='+a.vault,{cookie:a.cookie,headers:{'x-library-vault':undefined}})).status,409)
  assert.equal((await f.request('/web/api/select-library',{...a,data:{vault:a.vault}})).status,200)
  const devices=await f.request('/web/api/devices',a);assert.equal(devices.body.length,1);assert.equal(devices.body[0].label,'Laptop');assert.ok(!JSON.stringify(devices.body).includes(c.token))
  const outsider=f.store.provision('someone','other-vault','Other')
  assert.equal((await f.request('/web/api/revoke-device',{...a,data:{id:hash(outsider)}})).status,404)
  assert.equal((await f.request('/web/api/revoke-device',{...a,data:{id:devices.body[0].id}})).status,200)
  assert.throws(()=>f.store.authorize(c.token,c.vault),/UNAUTHORIZED/)
  assert.equal((await f.request('/web/api/session',a)).status,200)
})

test('identity expiry and issuer separation; token exchange only trusts HTTPS configured issuer and returns account',async t=>{
  const store=new Store(':memory:');t.after(()=>store.close());const identities=new IdentityStore(store)
  const user={user_id:'id-1',status:'active',display_name:'<script>same</script>'}
  const a=identities.issue('https://auth.test',user,100),b=identities.issue('https://other.test',user,100)
  assert.notEqual(a.identity,b.identity);assert.equal(identities.authorize(a.session,100+SESSION_AGE),null)
  assert.throws(()=>oauthConfig('https://cloud.test',{authOrigin:'http://auth.test',clientId:'client'}),/CONFIGURATION/)
  let request
  t.mock.method(globalThis,'fetch',async(url,options)=>{request={url,options};return new Response(JSON.stringify({account:user,access_token:'upstream-secret'}),{status:200})})
  const config=oauthConfig('https://cloud.test',{authOrigin:'https://auth.test',clientId:'client'})
  assert.deepEqual(await exchangeCode(config,'code','verifier'),user)
  assert.equal(request.url,'https://auth.test/oauth/token');assert.equal(request.options.redirect,'error')
  assert.deepEqual(JSON.parse(request.options.body),{grant_type:'authorization_code',client_id:'client',redirect_uri:'https://cloud.test/auth/callback',code:'code',code_verifier:'verifier'})
})
