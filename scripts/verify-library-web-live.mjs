import { readFile, writeFile, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

const [connectionFile, stateFile, phase='prepare']=process.argv.slice(2)
assert.ok(connectionFile && stateFile,'Connection and private state file paths required')
const connection=JSON.parse(await readFile(connectionFile,'utf8'))
assert.match(connection.vault,/^smoke-[a-zA-Z0-9_-]+$/)
const origin=new URL(connection.endpoint).origin;assert.equal(new URL(origin).protocol,'https:')
async function request(path,{method='GET',data,headers={},expect=200}={}){
  const response=await fetch(origin+path,{method,redirect:'error',signal:AbortSignal.timeout(20000),headers:{Origin:origin,...(data?{'Content-Type':'application/json'}:{}),...headers},body:data&&JSON.stringify(data)})
  assert.equal(response.status,expect,`Unexpected status for ${path}`)
  return response
}
const syncBase=`/v1/vaults/${connection.vault}`
async function write(path,baseRev,dataBase64){return (await request(syncBase+'/commit',{method:'POST',headers:{Authorization:`Bearer ${connection.token}`},data:{path,baseRev,dataBase64}})).json()}
if(phase==='prepare'){
  const page=await request('/');assert.match(await page.text(),/登录你的资料库/);assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/)
  for(const asset of ['/web/app.mjs','/web/preview.mjs','/web/styles.css'])await request(asset)
  await request('/web/api/entries',{expect:401})
  const prefix=`web-${randomUUID()}`,path=`notes/work-log-${prefix}.md`,image=`attachments/${prefix}.png`
  const first=await write(path,0,Buffer.from(`# 网页验收\n\n云端搜索标记 ${prefix}\n\n![[${image}]]`).toString('base64'))
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6PoAAAAAASUVORK5CYII=','base64')
  const picture=await write(image,0,png.toString('base64'))
  const latest=await write(path,first.rev,Buffer.from(`# 当前版本\n${prefix}`).toString('base64'))
  const login=await request('/web/api/login',{method:'POST',data:{vault:connection.vault,token:connection.token,endpoint:origin}})
  const cookie=login.headers.get('set-cookie');assert.match(cookie,/HttpOnly/);assert.match(cookie,/Secure/)
  const session=await login.json(),headers={Cookie:cookie.split(';')[0],'X-CSRF-Token':session.csrf}
  const list=await (await request('/web/api/entries?q='+prefix,{headers})).json();assert.ok(list.items.some(item=>item.path===path))
  const note=await (await request('/web/api/note?'+new URLSearchParams({path}),{headers})).json();assert.equal(note.rev,latest.rev)
  const binary=await request('/web/api/image?'+new URLSearchParams({path:image}),{headers});assert.deepEqual(Buffer.from(await binary.arrayBuffer()),png)
  const history=await (await request('/web/api/history?'+new URLSearchParams({path}),{headers})).json();assert.equal(history.length,2)
  await request('/web/api/restore',{method:'POST',data:{path,rev:first.rev},headers:{Cookie:headers.Cookie},expect:403})
  await request('/web/api/restore',{method:'POST',data:{path,rev:first.rev},headers:{...headers,Origin:'https://other.example'},expect:403})
  await request('/v1/vaults/'+connection.vault+'/manifest',{headers,expect:401})
  const restored=await (await request('/web/api/restore',{method:'POST',data:{path,rev:first.rev},headers})).json()
  assert.notEqual(restored.path,path)
  const again=await (await request('/web/api/note?'+new URLSearchParams({path}),{headers})).json();assert.equal(again.rev,latest.rev)
  const copy=await (await request('/web/api/note?'+new URLSearchParams({path:restored.path}),{headers})).json();assert.match(copy.content,/网页验收/)
  await writeFile(stateFile,JSON.stringify({headers,paths:[{path,rev:latest.rev},{path:image,rev:picture.rev},{path:restored.path,rev:restored.rev}]}),{mode:0o600,flag:'wx'})
  console.log('PASS: website assets, browser login, protected reads, search, Markdown source, image bytes, history, CSRF, scoped recovery. Restart service before resume.')
}else if(phase==='resume'){
  const state=JSON.parse(await readFile(stateFile,'utf8'))
  await request('/web/api/session',{headers:state.headers})
  for(const item of state.paths)await write(item.path,item.rev,null)
  const deleted=await (await request('/web/api/entries?kind=deleted',{headers:state.headers})).json();assert.ok(deleted.items.length>=3)
  await request('/web/api/logout',{method:'POST',headers:state.headers,data:{}})
  await request('/web/api/session',{headers:state.headers,expect:401})
  await unlink(stateFile)
  console.log('PASS: browser session persists across service restart; deleted records visible; logout invalidates session; test files tombstoned.')
}else throw new Error('Unknown phase')
