'use client';
import Link from 'next/link';
import { useEffect,useState } from 'react';
import { eventLabel,type PublicResults } from '../shared/cases.ts';

export function LinkedSightings({id}:{id:string}) {
  const [page,setPage]=useState(1),[result,setResult]=useState<PublicResults|null>(null);
  const [error,setError]=useState(''),[busy,setBusy]=useState(true),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      setBusy(true);setError('');
      try{
        const response=await fetch(`/api/cases/${id}/sightings?page=${page}`,{cache:'no-store',signal:controller.signal});
        const data=await response.json();
        if(!response.ok)throw new Error(data.error??'No se pudieron consultar los avistamientos.');
        if(!controller.signal.aborted)setResult(data);
      }catch(problem){if(!controller.signal.aborted)setError(problem instanceof Error?problem.message:'No se pudieron consultar los avistamientos.');}
      finally{if(!controller.signal.aborted)setBusy(false);}
    }
    void load();return()=>controller.abort();
  },[id,page,attempt]);
  return <section aria-labelledby="linked-heading" aria-busy={busy}>
    <h2 id="linked-heading">Avistamientos vinculados</h2>
    <p className="hint">Más recientes por publicación primero; hasta 25 por página. El vínculo no confirma la identidad del animal.</p>
    {busy&&<p role="status">Consultando avistamientos…</p>}
    {error?<p role="alert">{error} <button type="button" onClick={()=>setAttempt(value=>value+1)}>Reintentar</button></p>:result&&<>
      {result.items.length===0?<p>No hay avistamientos visibles vinculados.</p>:<ul className="loss-list">{result.items.map(item=><li key={item.id}><h3><Link href={'/avisos/'+item.id}>Avistamiento · {item.species}</Link></h3><p className="loss-description">{item.description}</p><p>{eventLabel(item.event_source)}</p></li>)}</ul>}
      <nav className="pagination" aria-label="Páginas de avistamientos vinculados"><button type="button" disabled={busy||page===1} onClick={()=>setPage(value=>value-1)}>Anterior</button><span>Página {result.page}</span><button type="button" disabled={busy||!result.hasMore} onClick={()=>setPage(value=>value+1)}>Siguiente</button></nav>
    </>}
  </section>;
}
