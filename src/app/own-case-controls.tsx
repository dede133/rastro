'use client';
import Link from 'next/link';
import { useEffect,useState } from 'react';
import { useRouter } from 'next/navigation';
import type { OwnCase } from '../shared/own-case.ts';
export function OwnCaseControls({id,sighting=false}:{id:string;sighting?:boolean}) {
  return <OwnCaseControlsView key={id+'/'+sighting} id={id} sighting={sighting}/>;
}
function OwnCaseControlsView({id,sighting}:{id:string;sighting:boolean}) {
  const [own,setOwn]=useState<Pick<OwnCase,'revisions'>&Partial<Pick<OwnCase,'state'>>|null>(null),[confirm,setConfirm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const router=useRouter();
  useEffect(()=>{const controller=new AbortController();void fetch('/api/session',{cache:'no-store',signal:controller.signal}).then(async response=>{if(!response.ok||(await response.json()).state!=='active')return null;return fetch((sighting?'/api/sightings/':'/api/cases/')+id+'/own?view=actions',{cache:'no-store',signal:controller.signal});}).then(async response=>{if(response?.ok&&!controller.signal.aborted)setOwn(await response.json());}).catch(()=>{});return()=>controller.abort();},[id,sighting]);
  async function close(){
    if(busy||!own)return;setBusy(true);setError('');
    try{const response=await fetch('/api/cases/'+id+'/close',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revisions:own.revisions})});const value=await response.json();
      if(!response.ok){setError(value.error);return;}setOwn({...own,state:'closed'});setConfirm(false);router.refresh();
    }catch{setError('No se pudo confirmar el cierre. Vuelve a consultar la ficha antes de intentarlo de nuevo.');}finally{setBusy(false);}
  }
  if(!own)return null;
  return <section className="own-case-controls" aria-label={sighting?'Gestionar mi avistamiento':'Gestionar mi caso'}><h2>{sighting?'Tu avistamiento':'Tu caso'}</h2><p><Link href={(sighting?'/avistamientos/':'/avisos/')+id+'/editar'}>{sighting?'Editar avistamiento':'Editar caso'}</Link></p>
    {!sighting&&own.state==='active'&&(!confirm?<button type="button" onClick={()=>setConfirm(true)}>Cerrar caso</button>:<div><h3>¿Cerrar este caso?</h3><p>Dejará de aparecer en las búsquedas de casos activos. La ficha y su fotografía seguirán visibles. El cierre no confirma que el animal haya sido recuperado. No podrás reabrirlo.</p><div className="photo-actions"><button type="button" disabled={busy} onClick={()=>void close()}>{busy?'Cerrando…':'Confirmar cierre'}</button><button type="button" disabled={busy} onClick={()=>setConfirm(false)}>Cancelar</button></div></div>)}
    {!sighting&&<p><Link href={'/avisos/'+id+'/sugerencias'}>Consultar sugerencias de mi caso</Link></p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
