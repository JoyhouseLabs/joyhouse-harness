import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

const [a, b, outsider] = await Promise.all(process.argv.slice(2,5).map(async path => JSON.parse(await readFile(path, 'utf8'))))
assert.ok(a && b && outsider, 'Three isolated device connection files required')
for (const config of [a,b,outsider]) {
  assert.match(config.vault, /^smoke-[a-zA-Z0-9_-]+$/)
  assert.equal(new URL(config.endpoint).protocol, 'https:')
}
assert.equal(a.vault, b.vault)
assert.notEqual(a.token, b.token)
assert.notEqual(a.account, outsider.account)
const base = a.endpoint.replace(/\/$/,'') + `/v1/vaults/${a.vault}/`
async function call(config, route, data, expected=200) {
  const response = await fetch(base+route, { redirect:'error', signal:AbortSignal.timeout(20000), method:data?'POST':'GET', headers:{Authorization:`Bearer ${config.token}`,'Content-Type':'application/json'},body:data&&JSON.stringify(data) })
  assert.equal(response.status,expected,`Unexpected HTTP status for ${route}`)
  return response.json()
}
const prefix=`probe-${randomUUID()}`, note=`${prefix}.md`, image=`${prefix}.png`, conflict=`${prefix}.conflict.md`, restored=`${prefix}.restored.md`
const encoded=text=>Buffer.from(text).toString('base64')
const heads = new Map()
async function write(device,path,baseRev,dataBase64) {
  const head=await call(device,'commit',{path,baseRev,dataBase64}); heads.set(path,head.rev); return head
}
try {
  await call(outsider,'manifest',undefined,401)
  await call({token:''},'manifest',undefined,401)
  const first=await write(a,note,0,encoded(`# 日志\n![[${image}]]\n`))
  const binary=Buffer.from([137,80,78,71,13,10,26,10]).toString('base64')
  const picture=await write(a,image,0,binary)
  assert.equal((await call(b,`version?path=${image}&rev=${picture.rev}`)).dataBase64,binary)
  assert.ok((await call(b,'manifest')).some(entry=>entry.path===note))
  const latest=await write(b,note,first.rev,encoded('B concurrent edit'))
  await call(a,'commit',{path:note,baseRev:first.rev,dataBase64:encoded('A offline edit')},409)
  assert.equal((await call(b,'commit',{path:note,baseRev:first.rev,dataBase64:encoded('B concurrent edit')})).rev,latest.rev)
  await write(a,conflict,0,encoded('A offline edit'))
  assert.equal((await call(a,`history?path=${note}`)).length,2)
  assert.equal((await call(a,`history?path=${note}&before=${latest.rev}`))[0].rev,first.rev)
  await write(a,note,latest.rev,null)
  assert.equal((await call(b,'manifest')).find(entry=>entry.path===note).hash,null)
  const old=await call(b,`version?path=${note}&rev=${first.rev}`)
  const recovered=await write(b,restored,0,old.dataBase64)
  assert.equal((await call(a,`version?path=${restored}&rev=${recovered.rev}`)).dataBase64,old.dataBase64)
  console.log('PASS: live HTTPS, two device credentials, tenant isolation, image bytes, CAS conflict, retry idempotency, history pagination, tombstones, recovery.')
} finally {
  for (const [path,rev] of heads) await call(a,'commit',{path,baseRev:rev,dataBase64:null})
}
