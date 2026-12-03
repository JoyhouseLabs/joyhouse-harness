import {useEffect,useRef,useState,type CSSProperties} from 'react'
import type {InjectFace,PropsRuntime} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import {requestAccount,type AccountMethod,type AccountStatus} from './account-bridge.ts'
import type {JoyHouseGatewayInjected} from './gateway-settings.tsx'

type Props=PropsRuntime<'settings.launcher'> & InjectFace<JoyHouseGatewayInjected>
const panel:CSSProperties={position:'absolute',bottom:'100%',left:0,zIndex:50,width:248,maxWidth:'calc(100vw - 24px)',padding:10,border:'1px solid var(--dsw-alias-border-l2)',borderRadius:16,background:'var(--dsw-alias-bg-layer-1)',boxShadow:'var(--dsw-shadow-dialog, 0 8px 30px transparent)',color:'var(--dsw-alias-label-primary)'}
const row:CSSProperties={display:'flex',alignItems:'center',gap:10,width:'100%',minHeight:42,padding:'8px 12px',border:0,borderRadius:12,background:'transparent',color:'inherit',font:'inherit',fontSize:14,textAlign:'left',cursor:'pointer'}
function Icon({kind}:{kind:string}){return <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" style={{flex:'0 0 16px'}} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={kind==='settings'?'M4 7h16 M4 17h16 M8 4v6 M16 14v6':kind==='feedback'?'m3 10 18-7-7 18-3-8-8-3 8 3L21 3':kind==='more'?'M4 12h.01 M12 12h.01 M20 12h.01':'M4 21v-2a8 8 0 0 1 16 0v2 M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0'}/></svg>}
export function JoyhouseAccountMenu({wide,openSettings,t}:Props){
  const [open,setOpen]=useState(false),[state,setState]=useState<AccountStatus>({}),[error,setError]=useState(false),[busy,setBusy]=useState(false)
  const root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),gate=useRef(false),alive=useRef(true)
  async function run(method:AccountMethod){
    if(gate.current)return;gate.current=true;setBusy(true)
    try{const next=await requestAccount(method);if(!alive.current)return;if(next.phase)setState(next);setError(false)}catch{if(alive.current)setError(true)}finally{gate.current=false;if(alive.current)setBusy(false)}
  }
  useEffect(()=>{alive.current=true;void run('status');return()=>{alive.current=false}},[])
  useEffect(()=>{if(!open&&state.phase!=='pending')return;const timer=setInterval(()=>void run('status'),5000);return()=>clearInterval(timer)},[open,state.phase])
  useEffect(()=>{if(!open)return
    function outside(e:Event){if(!root.current?.contains(e.target as Node))setOpen(false)}
    document.addEventListener('pointerdown',outside);document.addEventListener('focusin',outside)
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('focusin',outside)}
  },[open])
  function close(){setOpen(false);trigger.current?.focus()}
  return <div ref={root} style={{position:'relative',width:wide?'100%':36}} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();close()}}}>
    <style>{`[data-joyhouse-account-action]:hover {background:var(--dsw-alias-interactive-bg-hover)!important}[data-joyhouse-account-action]:focus-visible {outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}`}</style>
    <button ref={trigger} data-joyhouse-account-action aria-expanded={open} aria-haspopup="dialog" aria-label={t('accountMenu')} title={t('accountMenu')}
      style={{...row,width:wide?'100%':36,height:wide?42:36,margin:wide?'4px 0':'8px 0 10px',boxSizing:'border-box',borderInline:wide?'3px solid transparent':0,backgroundClip:'padding-box',padding:wide?'0 9px':0,gap:wide?6:0,lineHeight:'22px',justifyContent:wide?'flex-start':'center'}}
      onClick={()=>{setOpen(!open);if(!open)void run('status')}}><Icon kind={state.phase==='active'?'user':'more'}/>{wide&&<span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{state.phase==='active'?state.displayName:t('accountMore')}</span>}</button>
    {open&&<div data-window-drag-exclude role="dialog" aria-label={t('accountMenu')} style={panel}>
      <button data-joyhouse-account-action style={row} onClick={()=>{close();openSettings()}}><Icon kind="settings"/>{t('accountSettings')}</button>
      <button data-joyhouse-account-action style={row} disabled={busy} onClick={()=>void run('feedback')}><Icon kind="feedback"/>{t('accountFeedback')}</button>
      {state.phase==='active'?<>
        <button data-joyhouse-account-action style={row} disabled={busy} onClick={()=>void run('account')}><Icon kind="user"/>{t('accountManage')}</button>
        <button data-joyhouse-account-action style={row} disabled={busy} onClick={()=>void run('logout')}>{t('accountLogout')}</button>
      </>:state.phase==='pending'?<div style={{padding:12}}>
        <p style={{margin:'4px 0'}}>{t('accountPending')}</p><strong style={{fontSize:22,letterSpacing:2,userSelect:'text'}}>{state.code}</strong>
        <p style={{fontSize:12,lineHeight:1.6}}>{t('accountInstructions')}</p>
        <button data-joyhouse-account-action style={row} disabled={busy} onClick={()=>void run('reopen')}>{t('accountReopen')}</button>
        <button data-joyhouse-account-action style={row} disabled={busy} onClick={()=>void run('logout')}>{t('accountCancel')}</button>
      </div>:<button data-joyhouse-account-action style={row} disabled={busy} onClick={()=>void run('start')}><Icon kind="user"/>{t('accountLogin')}</button>}
      {busy&&<p role="status" style={{padding:'0 12px',fontSize:12}}>{t('accountBusy')}</p>}
      {error&&<p role="alert" style={{padding:'0 12px',fontSize:12}}>{t('accountError')} <button onClick={()=>void run('status')}>{t('gatewayRetry')}</button></p>}
    </div>}
  </div>
}
