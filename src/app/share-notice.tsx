'use client';
import { useEffect,useRef,useState } from 'react';

export function ShareNotice({id}:{id:string}) {
  const [message,setMessage]=useState(''),[fallback,setFallback]=useState(''),[busy,setBusy]=useState(false);
  const [ready,setReady]=useState(false);
  useEffect(()=>{const frame=requestAnimationFrame(()=>setReady(true));return()=>cancelAnimationFrame(frame);},[]);
  const input=useRef<HTMLInputElement>(null);
  async function copy(){
    if(busy)return;
    setBusy(true);setMessage('');setFallback('');
    const url=new URL('/avisos/'+encodeURIComponent(id),window.location.origin).href;
    try{
      if(!navigator.clipboard?.writeText)throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(url);
      setMessage('Enlace público copiado.');
    }catch{
      setFallback(url);setMessage('No se pudo copiar. Selecciona el enlace y cópialo con el menú del navegador o con Ctrl+C.');
      requestAnimationFrame(()=>{input.current?.focus();input.current?.select();});
    }finally{setBusy(false);}
  }
  return <section aria-label="Compartir aviso"><button type="button" className="secondary" disabled={busy||!ready} onClick={()=>void copy()}>{busy?'Copiando…':'Copiar enlace público'}</button>
    <p role="status">{message}</p>
    {fallback&&<label>Enlace público del aviso<input ref={input} readOnly value={fallback} onFocus={event=>event.currentTarget.select()}/></label>}
  </section>;
}
