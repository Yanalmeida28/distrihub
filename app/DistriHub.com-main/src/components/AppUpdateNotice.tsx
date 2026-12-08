import { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import {prepareAppUpdate} from '../lib/appUpdateSession';

export function AppUpdateNotice({expectedUserId=null}:{expectedUserId?:string|null}) {
  const [newBuild, setNewBuild] = useState('');
  const [deferredUntil, setDeferredUntil] = useState(0);
  useEffect(() => { if (!deferredUntil) return; const timer = window.setTimeout(() => setDeferredUntil(0), Math.max(0, deferredUntil - Date.now())); return () => window.clearTimeout(timer); }, [deferredUntil]);
  const [updating,setUpdating] = useState(false);
  const [updateError,setUpdateError] = useState('');
  const pendingUpdate = useRef(false);
  const mounted = useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  async function update(){
    if(pendingUpdate.current)return;
    pendingUpdate.current=true;setUpdating(true);setUpdateError('');
    try{
      await prepareAppUpdate(expectedUserId);
      if(!mounted.current)return;
      const target = new URL(window.location.href); target.searchParams.set('_app_version', newBuild);
      window.location.replace(target.toString());
    }catch(cause){
      if(mounted.current)setUpdateError(cause instanceof Error?cause.message:'Não foi possível manter o login salvo. Verifique a conexão e tente novamente.');
    }finally{pendingUpdate.current=false;if(mounted.current)setUpdating(false);}
  }
  useEffect(() => {
    let active = true, pending = false;
    let request: AbortController | null = null;
    async function check() {
      if (pending || document.visibilityState === 'hidden') return;
      pending = true; request = new AbortController();
      const timeout = window.setTimeout(() => request?.abort(), 10_000);
      try {
        const response = await fetch(`/app-version.json?check=${Date.now()}`, { cache: 'no-store', signal: request.signal });
        if (!response.ok) return;
        const version: unknown = await response.json();
        if (active && version && typeof version === 'object' && 'buildId' in version && typeof version.buildId === 'string') {
          setNewBuild(version.buildId && version.buildId !== __APP_BUILD_ID__ ? version.buildId : '');
        }
      } catch { /* Offline or an in-progress deployment must not interrupt work. */ }
      finally { window.clearTimeout(timeout); pending = false; }
    }
    const onResume = () => { void check(); };
    onResume();
    const timer = window.setInterval(onResume, 120_000);
    window.addEventListener('pageshow', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => { active = false; request?.abort(); window.clearInterval(timer); window.removeEventListener('pageshow', onResume); document.removeEventListener('visibilitychange', onResume); };
  }, []);
  if (!newBuild || deferredUntil) return null;
  const defer = () => setDeferredUntil(Date.now() + 15 * 60_000);
  return <aside role="status" style={{ position: 'fixed', top: 'calc(env(safe-area-inset-top, 0px) + 64px)', left: 12, right: 12, zIndex: 6000, maxWidth: 420, margin: '0 auto', padding: 12, borderRadius: 16, background: 'var(--dh-surface, #142c40)', color: 'var(--dh-text, #e8f1fb)', border: '1px solid var(--dh-border, #365b78)', boxShadow: '0 6px 24px #0003', backdropFilter: 'blur(14px)' }}>
    <div style={{display:'flex',alignItems:'center',gap:10}}>
      <RefreshCw size={24} style={{color:'var(--dh-blue, #3b9bed)',flexShrink:0}} aria-hidden="true"/>
      <div style={{flex:1,minWidth:0}}><strong>Nova versão disponível</strong><p style={{margin:'3px 0',fontSize:12,color:'var(--dh-text-secondary, #9db3c8)'}}>Salve o formulário ou trabalho em andamento antes de atualizar.</p></div>
      <button type="button" aria-label="Adiar atualização" disabled={updating} onClick={defer} style={{background:'transparent',border:0,color:'inherit',padding:8}}><X size={18}/></button>
    </div>
    {updateError&&<p role="alert">{updateError}</p>}
    <div style={{display:'flex',gap:8,marginTop:10}}>
      <button type="button" className="rma-advance-btn" style={{flex:1}} disabled={updating} onClick={defer}>Mais tarde</button>
      <button type="button" aria-label="Atualizar agora" className="rma-advance-btn" style={{flex:1,background:'var(--dh-blue, #22649c)',color:'#fff'}} disabled={updating} onClick={()=>void update()}>{updating?'Confirmando acesso…':'Atualizar agora'}</button>
    </div>
  </aside>;
}
