import { renderMarkdown, imageUrl } from './preview.mjs'
const $=id=>document.getElementById(id)
const state={session:null,manifest:[],kind:'all',next:null,active:null,preview:null,historyNext:null,restoring:false,listRequest:0,fileRequest:0,historyRequest:0}
const messages={WEB_DEVICE_LIMIT:'连接设备数量已达上限，请先撤销不再使用的设备。',WEB_DEVICE_NOT_FOUND:'这台设备已撤销或不可访问，请刷新。',WEB_LIBRARY_CHANGED:'资料库已在其他窗口切换，请刷新页面后重试。',WEB_LIBRARY_ALREADY_BOUND:'这个资料库已绑定其他微信账号，无法重复绑定。',WEB_LIBRARY_ACCESS:'当前微信账号无权访问这个资料库。',WEB_LIBRARY_LIMIT:'资料库数量已达上限。',WEB_INVALID_DEVICE:'请填写有效的设备名称。',WEB_WECHAT_REQUIRED:'请先使用微信扫码登录。',WEB_FILE_NOT_FOUND:'没有找到这份资料，请刷新列表。',WEB_UNAUTHORIZED:'登录已过期或设备凭据已撤销，请重新登录。',SYNC_UNAUTHORIZED:'设备连接文件无效或已撤销。',WEB_WRONG_SERVER:'这个连接文件属于其他服务器。',WEB_ORIGIN_REJECTED:'请求来源不匹配，请从本站重新打开。',WEB_CSRF_REJECTED:'登录状态已变化，请刷新页面后重试。',WEB_RATE_LIMITED:'登录尝试较多，请稍后再试。',SYNC_RATE_LIMITED:'访问较频繁，请稍后重试。',SYNC_CONFLICT:'同名恢复副本已被修改，未覆盖现有内容。',SYNC_QUOTA_EXCEEDED:'资料库空间不足，暂时无法恢复副本。',WEB_DELETED:'这份文件已删除，可以在版本历史中恢复。',SYNC_VERSION_NOT_FOUND:'没有找到这个版本，请刷新列表。'}
function el(tag,text,className) { const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node }
function date(time){return new Date(time).toLocaleString('zh-CN',{dateStyle:'medium',timeStyle:'short'})}
function notice(text,error=false){$('notice').textContent=text;$('notice').className=error?'error':'';$('notice').hidden=!text}
function clearSession(){state.session=null;state.manifest=[];state.active=null;state.preview=null;state.listRequest++;state.fileRequest++;state.historyRequest++;$('workspace').hidden=true;$('library-manager').hidden=true;$('account-bar').hidden=true;$('login').hidden=false;$('file-list').replaceChildren();$('content').replaceChildren();$('history-list').replaceChildren();$('search').value='';$('history-panel').hidden=true;$('document').hidden=true;$('reader-empty').hidden=false}
async function api(route,{method='GET',data,signal}={}) {
  let response
  try { response=await fetch(`/web/api/${route}`,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal,headers:{...(state.session?.mode==='wechat'?{'X-Library-Vault':state.session.vault??''}:{}),...(method==='POST'?{'Content-Type':'application/json','X-CSRF-Token':state.session?.csrf??''}:{})},body:data===undefined?undefined:JSON.stringify(data)}) }
  catch(error){if(error.name==='AbortError')throw error;throw new Error('连接暂时不可用，请检查网络后重试。')}
  const result=await response.json()
  if(!response.ok){if(response.status===401 && route!=='login')clearSession();throw new Error(messages[result.error]??`暂时无法完成请求（${response.status}），请稍后重试。`)}
  return result
}
async function enter(session) {
  clearSession();state.session=session;state.kind='all'
  $('login').hidden=true;$('account-bar').hidden=false
  $('account-label').textContent=session.account;$('vault-label').textContent=session.vault??''
  $('manage-library').hidden=session.mode!=='wechat';$('refresh').hidden=!session.vault
  setFilters();notice('')
  if(!session.vault){await showManager();return}
  $('workspace').hidden=false
  await refresh()
}
function setFilters(){document.querySelectorAll('[data-kind]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.kind===state.kind)))}
function setListSelection(){document.querySelectorAll('.file-item').forEach(button=>button.setAttribute('aria-current',String(button.dataset.path===state.active?.path)))}
async function loadEntries(append=false) {
  if(!state.session?.vault)return
  const request=++state.listRequest
  const params=new URLSearchParams({kind:state.kind,q:$('search').value.trim(),offset:String(append?state.next??0:0)})
  $('more').disabled=true;$('count').textContent='正在查找…'
  try {
    const result=await api(`entries?${params}`)
    if(request!==state.listRequest || !state.session)return
    if(!append)$('file-list').replaceChildren()
    for(const entry of result.items){
      const button=el('button',undefined,'file-item');button.type='button';button.dataset.path=entry.path
      button.append(el('strong',`${entry.kind==='image'?'▧  ':''}${entry.title}`),el('span',`${date(entry.time)} · ${entry.path}`))
      if($('search').value.trim() && entry.snippet)button.append(el('span',entry.snippet))
      button.addEventListener('click',()=>void openFile(entry.path,entry))
      $('file-list').append(button)
    }
    if(!result.total)$('file-list').append(el('p',$('search').value.trim()?'没有找到匹配的资料。':state.kind==='deleted'?'没有已删除的资料。':'这里还没有同步的资料。在桌面端开启云同步后，记录就会出现在这里。','list-empty'))
    state.next=result.next;$('more').hidden=result.next===null;$('count').textContent=`${result.total} 份资料`;setListSelection()
  }catch(error){if(request===state.listRequest){notice(error.message,true);$('count').textContent='加载失败'}}
  finally{if(request===state.listRequest)$('more').disabled=false}
}
async function refresh(){
  const session=state.session
  if(!session?.vault)return
  $('refresh').disabled=true
  try{const manifest=await api('manifest');if(state.session!==session)return;state.manifest=manifest;await loadEntries();if(state.active && !state.preview)await openFile(state.active.path)}catch(error){notice(error.message,true)}finally{$('refresh').disabled=false}
}
async function openFile(path,entry=null,revision=null){
  const request=++state.fileRequest;state.historyRequest++
  const current=state.manifest.find(item=>item.path===path)
  state.active={path,rev:current?.rev??entry?.rev,hash:current?.hash??entry?.hash}
  state.preview=revision
  $('reader-empty').hidden=true;$('document').hidden=false;$('content').replaceChildren(el('p','正在打开…','small'))
  $('document-path').textContent=path;$('document-title').textContent=entry?.title??path.split('/').at(-1).replace(/\.md$/i,'');$('document-meta').textContent=''
  $('version-banner').hidden=revision===null;setListSelection()
  const query=new URLSearchParams({path});if(revision!==null)query.set('rev',String(revision))
  try{
    if(current?.hash===null && revision===null){$('content').replaceChildren(el('p','这份资料已删除。打开版本历史，选择一个旧版本恢复为副本。','small'));await showHistory();return}
    if(/\.md$/i.test(path)){
      const file=await api(`note?${query}`)
      if(request!==state.fileRequest || !state.session)return
      $('document-meta').textContent=`${date(file.time)} · 版本 ${file.rev}${revision===null?' · 云端已保存':''}`
      $('document-title').textContent=/^#\s+(.+)$/m.exec(file.content)?.[1]??$('document-title').textContent
      $('content').replaceChildren(renderMarkdown(file.content,{path,manifest:state.manifest,vault:state.session.vault,onOpen:target=>void openFile(target)}))
    }else{
      const img=el('img');img.src=imageUrl(path,revision??current?.rev,state.session.vault);img.alt=path.split('/').at(-1);img.decoding='async'
      img.addEventListener('error',()=>{if(request===state.fileRequest)$('content').replaceChildren(el('p','图片暂时无法显示，请刷新或查看历史版本。','small'))},{once:true})
      $('content').replaceChildren(img,el('p',path,'image-caption'));$('document-meta').textContent=`版本 ${revision??current?.rev??''}`
    }
    if(!$('history-panel').hidden)await showHistory()
    if(window.matchMedia('(max-width:720px)').matches)$('reader').scrollIntoView({behavior:'instant',block:'start'})
  }catch(error){if(request===state.fileRequest){notice(error.message,true);$('content').replaceChildren(el('p',error.message,'small'))}}
}
async function showHistory(append=false){
  if(!state.active || !state.session)return
  const path=state.active.path,request=++state.historyRequest
  $('history-panel').hidden=false;$('history-toggle').setAttribute('aria-expanded','true');$('history-more').disabled=true
  if(!append)$('history-list').replaceChildren(el('p','正在读取历史…','small'))
  const query=new URLSearchParams({path});if(append&&state.historyNext)query.set('before',String(state.historyNext))
  try{
    const versions=await api(`history?${query}`)
    if(request!==state.historyRequest || path!==state.active?.path || !state.session)return
    if(!append)$('history-list').replaceChildren()
    for(const version of versions){
      const item=el('section',undefined,'history-item');item.append(el('p',date(version.time)),el('p',`版本 ${version.rev} · ${version.device}`,'small'))
      if(version.hash===null)item.append(el('p','已删除','small'))
      else{
        const actions=el('div',undefined,'actions'),view=el('button','查看','quiet'),restore=el('button','恢复副本','quiet')
        view.type=restore.type='button';restore.dataset.restore='true';restore.disabled=state.restoring
        view.addEventListener('click',()=>void openFile(path,null,version.rev));restore.addEventListener('click',()=>confirmRestore(path,version.rev))
        actions.append(view,restore);item.append(actions)
      }
      $('history-list').append(item)
    }
    if(!versions.length&&!append)$('history-list').append(el('p','暂无历史版本。','small'))
    state.historyNext=versions.at(-1)?.rev;$('history-more').hidden=versions.length<100
    if(!append && window.matchMedia('(max-width:720px)').matches)$('history-panel').scrollIntoView({behavior:'instant',block:'start'})
  }catch(error){if(request===state.historyRequest){notice(error.message,true);if(!append)$('history-list').replaceChildren(el('p','历史读取失败，请重试。','small'))}}
  finally{if(request===state.historyRequest)$('history-more').disabled=false}
}
function confirmRestore(path,rev){
  if(state.restoring)return
  const dialog=$('restore-dialog');dialog.returnValue='cancel';$('restore-name').textContent=`${path} · 版本 ${rev}`
  dialog.onclose=()=>{if(dialog.returnValue==='restore')void restore(path,rev)};dialog.showModal()
}
async function restore(path,rev){
  if(state.restoring)return
  const session=state.session
  state.restoring=true;document.querySelectorAll('[data-restore],#restore-preview').forEach(button=>button.disabled=true)
  try{
    const result=await api('restore',{method:'POST',data:{path,rev}})
    if(state.session!==session)return
    notice('已恢复为新副本。桌面下次同步时会收到这份记录。')
    state.kind='all';$('search').value='';setFilters();state.preview=null;state.active=null
    await refresh();await openFile(result.path)
  }catch(error){notice(error.message,true)}finally{state.restoring=false;document.querySelectorAll('[data-restore],#restore-preview').forEach(button=>button.disabled=false)}
}
$('connection').addEventListener('change',()=>{$('login-button').disabled=!$('connection').files.length;$('login-error').hidden=true})
$('login-button').addEventListener('click',async()=>{
  const file=$('connection').files[0];if(!file)return
  $('login-button').disabled=true;$('login-button').textContent='正在登录…';$('login-error').hidden=true
  try{
    let connection=await readConnection(file)
    const session=await api('login',{method:'POST',data:{endpoint:connection.endpoint,vault:connection.vault,token:connection.token}})
    connection=null;$('connection').value='';await enter(session)
  }catch(error){$('login-error').textContent=error.message;$('login-error').hidden=false}
  finally{$('login-button').textContent='登录资料中心';$('login-button').disabled=!$('connection').files.length}
})
$('logout').addEventListener('click',async()=>{try{await api('logout',{method:'POST',data:{}});clearSession();notice('已退出登录。')}catch(error){notice(error.message,true)}})
$('refresh').addEventListener('click',()=>void refresh())
let searchTimer
$('search').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>void loadEntries(),300)})
document.querySelectorAll('[data-kind]').forEach(button=>button.addEventListener('click',()=>{state.kind=button.dataset.kind;setFilters();void loadEntries()}))
$('more').addEventListener('click',()=>void loadEntries(true))
$('history-more').addEventListener('click',()=>void showHistory(true))
$('history-toggle').addEventListener('click',()=>{if($('history-panel').hidden)void showHistory();else{$('history-panel').hidden=true;$('history-toggle').setAttribute('aria-expanded','false');state.historyRequest++}})
$('history-close').addEventListener('click',()=>{$('history-panel').hidden=true;$('history-toggle').setAttribute('aria-expanded','false');state.historyRequest++})
$('back-current').addEventListener('click',()=>{if(state.active)void openFile(state.active.path)})
$('restore-preview').addEventListener('click',()=>{if(state.active&&state.preview)confirmRestore(state.active.path,state.preview)})
async function readConnection(file){
  if(!file||file.size>16384)throw new Error('请选择设备连接 JSON 文件。')
  let connection;try{connection=JSON.parse(await file.text())}catch{throw new Error('无法识别这个连接文件。')}
  if(connection?.protocol!==1 || typeof connection.token!=='string' || typeof connection.vault!=='string')throw new Error('连接文件不完整，请使用桌面端的设备连接文件。')
  let origin;try{origin=new URL(connection.endpoint).origin}catch{throw new Error('连接文件中的服务器地址无效。')}
  if(origin!==location.origin)throw new Error('这个连接文件属于其他服务器，请在对应的 Cloud 网站登录。')
  return connection
}
let managing=false
async function managerAction(button,action){
  if(managing)return;managing=true;button.disabled=true;$('manager-error').hidden=true
  try{await action()}catch(error){$('manager-error').textContent=error.message;$('manager-error').hidden=false}
  finally{managing=false;button.disabled=false}
}
async function showManager(){
  if(state.session?.mode!=='wechat')return
  state.listRequest++;state.fileRequest++;state.historyRequest++
  $('workspace').hidden=true;$('library-manager').hidden=false;$('manager-close').hidden=!state.session.vault
  $('manager-error').hidden=true;$('library-choice').hidden=!state.session.libraries.length
  $('library-select').replaceChildren(...state.session.libraries.map(({vault})=>{const option=el('option',vault);option.value=vault;option.selected=vault===state.session.vault;return option}))
  $('device-section').hidden=!state.session.vault;$('device-vault').textContent=state.session.vault??''
  $('device-list').replaceChildren()
  if(state.session.vault){
    const session=state.session
    try{
      const devices=await api('devices');if(state.session!==session)return
      for(const device of devices){const row=el('div',undefined,'device-row'),button=el('button','撤销','quiet');row.append(el('span',device.label),button);button.addEventListener('click',()=>void managerAction(button,async()=>{if(!confirm(`撤销「${device.label}」的连接？这台设备将无法继续同步。`))return;await api('revoke-device',{method:'POST',data:{id:device.id}});await showManager()}));$('device-list').append(row)}
      if(!devices.length)$('device-list').append(el('p','还没有连接桌面设备。','small'))
    }catch(error){$('manager-error').textContent=error.message;$('manager-error').hidden=false}
  }
}
$('manage-library').addEventListener('click',()=>void showManager())
$('manager-close').addEventListener('click',()=>{if(!managing){$('library-manager').hidden=true;$('workspace').hidden=false;void refresh()}})
$('bind-connection').addEventListener('change',()=>{$('bind-library').disabled=!$('bind-connection').files.length})
$('bind-library').addEventListener('click',()=>void managerAction($('bind-library'),async()=>{
  let connection=await readConnection($('bind-connection').files[0])
  if(!confirm(`将资料库「${connection.vault}」绑定到当前微信账号「${state.session.account}」？请确认这是你要使用的账号。`))return
  const session=await api('bind',{method:'POST',data:{vault:connection.vault,token:connection.token,endpoint:connection.endpoint}})
  connection=null;$('bind-connection').value='';await enter(session);notice('资料库已绑定。以后微信扫码即可查看。')
}))
$('create-library').addEventListener('click',()=>void managerAction($('create-library'),async()=>{
  if(!confirm('创建一个空白资料库？如果你已有同步记录，请取消并使用原设备连接文件绑定。'))return
  await enter(await api('create-library',{method:'POST',data:{}}));await showManager()
}))
$('select-library').addEventListener('click',()=>void managerAction($('select-library'),async()=>{await enter(await api('select-library',{method:'POST',data:{vault:$('library-select').value}}))}))
$('download-connection').addEventListener('click',()=>void managerAction($('download-connection'),async()=>{
  const connection=await api('device-connection',{method:'POST',data:{label:$('device-label').value.trim()}})
  const url=URL.createObjectURL(new Blob([JSON.stringify(connection,null,2)],{type:'application/json'}))
  const link=el('a');link.href=url;link.download=`${connection.vault}.joyhouse-connection.json`;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)
  await showManager();notice('连接文件已生成。请导入桌面资料中心；若下载失败，可撤销这条设备连接后重试。')
}))
if(new URLSearchParams(location.search).get('login')==='failed'){notice('登录未完成或已过期，请重新扫码。',true);history.replaceState(null,'','/')}
try{const options=await api('auth-options');$('wechat-login').hidden=!options.wechat;$('auth-status').textContent=options.wechat?'使用 Joyhouse 统一微信账号登录。首次登录可绑定已有资料库。':'微信登录暂不可用，可使用设备连接文件登录。'}catch{$('auth-status').textContent='暂时无法连接登录服务，请刷新重试。'}
try{await enter(await api('session'));if(new URLSearchParams(location.search).get('connect')==='desktop'&&state.session?.mode==='wechat')await showManager()}catch(error){if(state.session)notice(error.message,true)}
