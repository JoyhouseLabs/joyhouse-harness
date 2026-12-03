import { hostConnection } from './fixtures/host-connection.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { CreatorStore } from '../packages/joyhouse-dsh-creator/src/store.ts'
import { CreatorService } from '../packages/joyhouse-dsh-creator/src/service.ts'
import { sourceUrl } from '../packages/joyhouse-dsh-creator/src/contracts.ts'
import { SYSTEM } from '../packages/joyhouse-dsh-creator/src/prompts.ts'
const profile={name:'A',positioning:'真实生活',audience:'家长',tone:'温和',boundaries:'不虚构经历',platform:'小红书',style:''}
function fixture(t,path=':memory:',gateway){
 const store=new CreatorStore(path),calls=[]
 const service=new CreatorService(store,gateway??{models:async()=>[{provider:'local',providerName:'Local',model:'text',name:'Text'}],async *stream(...args){calls.push(args);yield{type:'text-delta',text:'# 参考分析\n来源 1：一般表达特点'};yield{type:'finish',reason:{kind:'stop'}}}})
 t.after(()=>service.dispose())
 const mutate=(action,data={})=>store.mutate(action,{...data,version:store.read().version,operationId:randomUUID()})
 const identity=mutate('identity.save',{profile}).id
 const ref=mutate('reference.add',{identityId:identity,title:'样本',url:'https://www.xiaohongshu.com/explore/abc?xsec_token=secret',content:'先观察，再动手。',ownership:'reference'}).id
 const topic=mutate('topic.add',{identityId:identity,title:'用图形画小猫',brief:'基于自己的实践'}).id
 const project=mutate('project.create',{identityId:identity,topicId:topic,format:'xiaohongshu',referenceIds:[ref]}).id
 const start=async(kind='style',data={})=>service.call('job.start',{identityId:identity,kind,referenceIds:[ref],projectId:project,brief:'请引用原文',provider:'local',model:'text',consent:true,version:store.read().version,operationId:randomUUID(),...data})
 return{store,service,mutate,identity,ref,topic,project,start,calls}
}

test('creator projects freeze identity and source snapshots; each identity owns its inputs',t=>{
 const f=fixture(t),other=f.mutate('identity.save',{profile:{...profile,name:'B'}}).id
 f.mutate('identity.save',{id:f.identity,baseRevision:1,profile:{...profile,name:'New',tone:'活泼'}})
 assert.equal(f.store.read().projects[0].profile.name,'A');assert.equal(f.store.read().projects[0].profile.revision,1)
 assert.throws(()=>f.mutate('project.create',{identityId:other,topicId:f.topic,format:'article',referenceIds:[]}),/WRONG_IDENTITY/)
 assert.throws(()=>f.mutate('job.start',{identityId:other,kind:'style',referenceIds:[f.ref],brief:'',provider:'local',model:'text'}),/WRONG_IDENTITY/)
 f.mutate('reference.remove',{identityId:f.identity,id:f.ref});assert.equal(f.store.read().references.length,0);assert.equal(f.store.read().projects[0].references[0].content,'先观察，再动手。')
 assert.doesNotMatch(f.store.read().projects[0].references[0].url,/secret|xsec_token/)
})

test('mutations reject stale state, preserve manual draft revisions and replay idempotently',t=>{
 const f=fixture(t),data={identityId:f.identity,id:f.project,baseRevision:null,content:'first',version:f.store.read().version,operationId:randomUUID()}
 const result=f.store.mutate('project.save',data);assert.deepEqual(f.store.mutate('project.save',data),result)
 assert.equal(f.store.read().projects[0].revisions.length,1)
 assert.throws(()=>f.store.mutate('project.save',{...data,content:'changed'}),/OPERATION_CONFLICT/)
 assert.throws(()=>f.store.mutate('project.save',{...data,operationId:randomUUID()}),/CONFLICT/)
 assert.throws(()=>f.mutate('project.save',{identityId:f.identity,id:f.project,content:'stale',baseRevision:null}),/DRAFT_CONFLICT/)
 const first=f.store.read().projects[0].revisions[0];f.mutate('project.save',{identityId:f.identity,id:f.project,content:'second',baseRevision:first.id})
 assert.deepEqual(f.store.read().projects[0].revisions.map(r=>r.content),['first','second'])
 assert.throws(()=>f.mutate('identity.save',{id:f.identity,baseRevision:0,profile}),/STALE_PROFILE/)
})

test('analysis is a candidate, with consent, bounded input, explicit model route and deliberate adoption',async t=>{
 const f=fixture(t)
 await assert.rejects(f.start('style',{consent:false}),/CONSENT_REQUIRED/)
 await assert.rejects(f.start('style',{model:'not-configured'}),/MODEL_UNAVAILABLE/)
 const job=await f.start();await f.service.idle()
 assert.equal(f.store.read().identities[0].style,'');assert.equal(f.store.read().jobs[0].status,'completed')
 assert.equal(f.calls[0][0],'local');assert.equal(f.calls[0][1],'text');assert.match(f.calls[0][2],/先观察，再动手/);assert.equal(f.calls[0][3],SYSTEM)
 f.mutate('job.adopt',{identityId:f.identity,id:job.id});assert.match(f.store.read().identities[0].style,/参考分析/)
 assert.equal(f.store.read().projects[0].profile.style,'')
 assert.throws(()=>f.mutate('job.adopt',{identityId:f.identity,id:job.id}),/INVALID_JOB/)
})

test('profile changes invalidate style adoption and draft generations use project snapshots',async t=>{
 const f=fixture(t);const analysis=await f.start();await f.service.idle()
 f.mutate('identity.save',{id:f.identity,baseRevision:1,profile:{...profile,name:'Updated'}})
 assert.throws(()=>f.mutate('job.adopt',{identityId:f.identity,id:analysis.id}),/STALE_PROFILE/)
 const draft=await f.start('draft');await f.service.idle();assert.match(f.calls[1][2],/"name":"A"/);assert.doesNotMatch(f.calls[1][2],/Updated/)
 assert.equal(f.store.read().projects[0].revisions.length,0)
 f.mutate('job.adopt',{identityId:f.identity,id:draft.id});assert.equal(f.store.read().projects[0].revisions[0].origin,'model')
 const file=await f.service.call('export',{identityId:f.identity,id:f.project});assert.match(file.markdown,/本地稿件，未发布/);assert.match(file.markdown,/参考来源/)
})

test('cancellation and partial outputs never become accepted content; raw provider errors are not exposed',async t=>{
 let release;const gate=new Promise(r=>release=r)
 const gateway={models:async()=>[{provider:'local',model:'text'}],async *stream(){await gate;yield{type:'text-delta',text:'do not adopt'};yield{type:'finish',reason:{kind:'stop'}}}}
 const f=fixture(t,':memory:',gateway),job=await f.start()
 await assert.rejects(f.start(),/BUSY/)
 await assert.rejects(f.service.call('job.cancel',{id:job.id,identityId:'other'}),/NOT_FOUND/)
 await f.service.call('job.cancel',{id:job.id,identityId:f.identity});release();await f.service.idle()
 assert.equal(f.store.read().jobs[0].status,'cancelled');assert.equal(f.store.read().jobs[0].result,'')
 gateway.stream=async function*(){yield{type:'text-delta',text:'truncated'};yield{type:'finish',reason:{kind:'max-tokens'}}}
 await f.start();await f.service.idle();assert.equal(f.store.read().jobs[1].error,'OUTPUT_INCOMPLETE')
 gateway.stream=async function*(){throw new Error('sensitive API key and endpoint')}
 await f.start();await f.service.idle();assert.equal(f.store.read().jobs[2].error,'MODEL_FAILED');assert.doesNotMatch(JSON.stringify(f.store.read()),/sensitive API/)
})

test('private data survives restart and unfinished tasks are marked interrupted without automatic model calls',t=>{
 const dir=mkdtempSync(join(tmpdir(),'creator-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,'creator.sqlite')
 const store=new CreatorStore(path),mutate=(action,data)=>store.mutate(action,{...data,version:store.read().version,operationId:randomUUID()})
 const identity=mutate('identity.save',{profile}).id
 mutate('job.start',{identityId:identity,kind:'topics',referenceIds:[],brief:'',provider:'local',model:'text'})
 store.close()
 const reopened=new CreatorStore(path),service=new CreatorService(reopened,{models:async()=>[],async *stream(){throw new Error('must not call')}});t.after(()=>service.dispose())
 assert.equal(reopened.read().identities[0].name,'A');assert.equal(reopened.read().jobs[0].status,'interrupted')
})

test('input validation rejects unsafe links, unsupported output formats and oversized selected material',t=>{
 for(const url of ['javascript:alert(1)','file:///private/key','https://u:pass@example.com'])assert.throws(()=>sourceUrl(url),/INVALID_URL/)
 const f=fixture(t);assert.throws(()=>f.mutate('project.create',{identityId:f.identity,topicId:f.topic,format:'rendered-video',referenceIds:[]}),/INVALID_INPUT/)
 const refs=[];for(let n=0;n<5;n++)refs.push(f.mutate('reference.add',{identityId:f.identity,title:'large',url:'',content:'中'.repeat(20000),ownership:'own'}).id)
 assert.throws(()=>f.mutate('job.start',{identityId:f.identity,kind:'style',referenceIds:refs,brief:'',provider:'local',model:'text'}),/INPUT_LIMIT/)
 assert.equal(f.store.read().jobs.length,0)
})

test('Host adapter uses Harness messages, models and loopback RPC; model secrets never enter browser state',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'creator-host-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const original=process.env.DSH_HOME;process.env.DSH_HOME=dir
 t.after(()=>{if(original===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=original})
 const {apply}=await import('../packages/joyhouse-dsh-creator/src/index.ts')
 let called
 const host = await hostConnection(t)
 host.ctx.provide('llm', {listProviders:()=>[{id:'route',name:'Configured model'}],listModels:async()=>[{id:'text',name:'Text'}],async *stream(request){called=request;yield{type:'text-delta',text:'# Draft'};yield{type:'finish',reason:{kind:'stop'}}}})
 await host.mount(await import('../packages/joyhouse-dsh-creator/lib/index.js'))
 const { createApi } = await import('../packages/joyhouse-dsh-creator/src/client/api.ts')
 const client = createApi(await host.client())
 assert.deepEqual(await client('models'), [{ provider: 'route', providerName: 'Configured model', model: 'text', name: 'Text' }])
 const path = '/api/joyhouse-creator/call'
 assert.equal((await host.request(path,'state',{}, {guest:true})).status,403)
 assert.throws(()=>apply({webServer:{host:'0.0.0.0'}}),/LOOPBACK_REQUIRED/)
 const handler = async (method,data={},signal) => (await (await host.request(path,method,data,{signal})).json()).result
 const call=async(method,data={})=>{const response=await handler(method,data);assert.equal(response.ok,true,JSON.stringify(response));return response.value}
 const mutate=async(method,data)=>call(method,{...data,version:(await call('state')).version,operationId:randomUUID()})
 const identity=(await mutate('identity.save',{profile})).id
 const started=await mutate('job.start',{identityId:identity,kind:'topics',referenceIds:[],brief:'one idea',provider:'route',model:'text',consent:true})
 for(let i=0;i<10;i++){if((await call('state')).jobs[0].status==='completed')break;await new Promise(resolve=>setImmediate(resolve))}
 assert.equal((await call('state')).jobs[0].id,started.id);assert.equal((await call('state')).jobs[0].status,'completed')
 assert.deepEqual(called.tools,[]);assert.equal(called.provider,'route');assert.equal(called.model,'text');assert.equal(called.messages[0].role,'user');assert.equal(called.messages[0].content[0].type,'text');assert.equal(called.messages[0].source.kind,'user');assert.ok(called.messages[0].id)
 const aborted=new AbortController();aborted.abort()
 const cancelled=await handler('profile.suggest',{draft:profile,fields:['tone'],brief:'',provider:'route',model:'text',consent:true},aborted.signal)
 assert.equal(cancelled.ok,false);assert.equal(cancelled.error.message,'CANCELLED')
 const rejected=await handler('unknown',{},undefined);assert.equal(rejected.ok,false);assert.ok(!JSON.stringify(rejected).includes(dir))
})

async function profileFixture(t, response) {
 const f=fixture(t)
 f.service.models.stream=async function* (...args) { f.calls.push(args); yield {type:'text-delta',text:response}; yield {type:'finish',reason:{kind:'stop'}} }
 const input={draft:{...profile,name:''},fields:['positioning','audience'],brief:'我想记录画画和手工的过程',provider:'local',model:'text',consent:true}
 return {...f,input}
}

test('profile assistance uses the unsaved form and creator prompt, without saving or reading another identity',async t=>{
 const f=await profileFixture(t,JSON.stringify({suggestions:{positioning:'建议：记录手工过程'},questions:['你希望主要帮助哪些读者？']}))
 f.mutate('identity.save',{profile:{...profile,name:'PRIVATE_OTHER_IDENTITY'}})
 const before=f.store.read()
 const result=await f.service.call('profile.suggest',f.input)
 assert.equal(result.suggestions.positioning,'建议：记录手工过程')
 assert.deepEqual(f.store.read(),before)
 assert.match(f.calls[0][2],/"name":""/)
 assert.doesNotMatch(f.calls[0][2],/PRIVATE_OTHER_IDENTITY|先观察，再动手/)
 assert.match(f.calls[0][3],/创作者定位与表达顾问/)
 assert.match(f.calls[0][3],/不得从名字、昵称推断/)
})

test('profile assistance requires consent, a configured model and supported bounded fields before inference',async t=>{
 const f=await profileFixture(t,'{}')
 await assert.rejects(f.service.call('profile.suggest',{...f.input,consent:false}),/CONSENT_REQUIRED/)
 await assert.rejects(f.service.call('profile.suggest',{...f.input,fields:['name']}),/INVALID_INPUT/)
 await assert.rejects(f.service.call('profile.suggest',{...f.input,draft:{...profile,tone:'a'.repeat(2001)}}),/INVALID_INPUT/)
 await assert.rejects(f.service.call('profile.suggest',{...f.input,model:'missing'}),/MODEL_UNAVAILABLE/)
 assert.equal(f.calls.length,0)
})

test('profile output permits clarifying questions but rejects malformed, oversized and unrequested suggestions',async t=>{
 const {parseProfileSuggestion}=await import('../packages/joyhouse-dsh-creator/src/profile-assist.ts')
 assert.deepEqual(parseProfileSuggestion('```json\n{"suggestions":{},"questions":["你想写什么？"]}\n```',['tone']),{suggestions:{},questions:['你想写什么？']})
 for(const output of ['plain prose','{}','{"suggestions":{},"questions":[]}',JSON.stringify({suggestions:{name:'invented'},questions:[]}),JSON.stringify({suggestions:{tone:'x'.repeat(2001)},questions:[]})])assert.throws(()=>parseProfileSuggestion(output,['tone']),/PROFILE_OUTPUT_INVALID/)
 const f=await profileFixture(t,'not JSON'),before=f.store.read()
 await assert.rejects(f.service.call('profile.suggest',f.input),/PROFILE_OUTPUT_INVALID/)
 assert.deepEqual(f.store.read(),before)
})

test('profile assistance cancels through the caller signal and excludes concurrent generations',async t=>{
 const f=fixture(t),controller=new AbortController();let signalSeen
 f.service.models.stream=async function* (_p,_m,_text,_system,signal) { signalSeen=signal; await new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true})}); }
 const input={draft:profile,fields:['tone'],brief:'更亲切',provider:'local',model:'text',consent:true}
 const pending=f.service.call('profile.suggest',input,controller.signal)
 const stopped=assert.rejects(pending,/CANCELLED/)
 await new Promise(resolve=>setImmediate(resolve))
 await assert.rejects(f.service.call('profile.suggest',input),/BUSY/)
 await assert.rejects(f.start(),/BUSY/)
 controller.abort();await stopped
 assert.equal(signalSeen.aborted,true)
 assert.equal(f.store.read().jobs.length,0)
 f.service.models.stream=async function* () { yield {type:'text-delta',text:'{"suggestions":{"tone":"温和具体"},"questions":[]}'};yield{type:'finish',reason:{kind:'stop'}} }
 assert.equal((await f.service.call('profile.suggest',input)).suggestions.tone,'温和具体')
})

test('profile assistance rejects incomplete model output and sanitizes provider errors',async t=>{
 const f=await profileFixture(t,'{}'),before=f.store.read()
 f.service.models.stream=async function* () { yield {type:'text-delta',text:'{"suggestions":{"audience":"建议读者"},"questions":[]}'};yield{type:'finish',reason:{kind:'max-tokens'}} }
 await assert.rejects(f.service.call('profile.suggest',f.input),/OUTPUT_INCOMPLETE/)
 f.service.models.stream=async function* () { throw new Error('secret provider credentials') }
 await assert.rejects(f.service.call('profile.suggest',f.input),/^Error: MODEL_FAILED$/)
 assert.deepEqual(f.store.read(),before)
})
