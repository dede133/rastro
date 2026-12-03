'use client';
import Link from 'next/link';
import { useCallback,useEffect,useRef,useState } from 'react';
import { MapView } from './map-view';
import { eventLabel,caseLabel,type PublicResults } from '../shared/cases.ts';

export function LossBrowser() {
  const [result,setResult]=useState<PublicResults|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState('');
  const [filter,setFilter]=useState('');
  const sequence=useRef(0);
  const load=useCallback(async(query:string)=>{
    const current=++sequence.current;setBusy(true);setError('');
    try {const response=await fetch('/api/cases'+(query?'?'+query:''),{cache:'no-store'});const data=await response.json();
      if(!response.ok)throw new Error(data.error??'No se han podido cargar los avisos.');
      if(current===sequence.current){setResult(data);setFilter(query);}
    }catch(problem){if(current===sequence.current)setError(problem instanceof Error?problem.message:'No se han podido cargar los avisos.');}
    finally{if(current===sequence.current)setBusy(false);}
  },[]);
  useEffect(()=>{
    const current=++sequence.current,controller=new AbortController();
    async function initial(){try{const response=await fetch('/api/cases',{cache:'no-store',signal:controller.signal});const data=await response.json();if(!response.ok)throw new Error(data.error??'No se han podido cargar los avisos.');if(!controller.signal.aborted&&current===sequence.current)setResult(data);}
      catch(problem){if(!controller.signal.aborted&&current===sequence.current)setError(problem instanceof Error?problem.message:'No se han podido cargar los avisos.');}
      finally{if(!controller.signal.aborted&&current===sequence.current)setBusy(false);}}
    void initial();return()=>controller.abort();
  },[]);
  function search(form:HTMLFormElement) {
    const data=new FormData(form),params=new URLSearchParams();
    for(const field of ['longitude','latitude','radius']) {const value=String(data.get(field)??'').trim();if(value)params.set(field,value);}
    void load(params.toString());
  }
  function page(number:number){const params=new URLSearchParams(filter);params.set('page',String(number));void load(params.toString());}
  return <section aria-labelledby="browse-heading" aria-busy={busy}>
    <h1 id="browse-heading">Pérdidas, hallazgos y avistamientos</h1>
    <p>Consulta casos activos y avistamientos visibles. El mapa y el listado muestran los mismos avisos con su ubicación aproximada.</p>
    <details className="search-panel"><summary>Buscar alrededor de un punto</summary>
      <form onSubmit={event=>{event.preventDefault();search(event.currentTarget);}}>
        <p className="hint">Sin geolocalización obligatoria. La distancia se mide hasta el centro público de cada zona.</p>
        <div className="field-row">
          <label>Latitud<input name="latitude" type="number" step="any" min="-90" max="90" placeholder="41.38" /></label>
          <label>Longitud<input name="longitude" type="number" step="any" min="-180" max="180" placeholder="2.17" /></label>
          <label>Radio en metros<input name="radius" type="number" min="0" step="any" placeholder="1000" /></label>
        </div>
        <div className="actions"><button disabled={busy} type="submit">Buscar por radio</button><button type="reset" className="secondary" disabled={busy} onClick={()=>void load('')}>Ver todos los avisos</button></div>
      </form>
    </details>
    {error&&<div className="error-message" role="alert"><p>{error}</p><button type="button" onClick={()=>void load(filter)}>Reintentar consulta</button></div>}
    {busy&&<p role="status">Buscando avisos…</p>}
    {result&&<>
      <p className="hint" role="status">Página {result.page}: {result.items.length} {result.items.length===1?'aviso':'avisos'}. {result.hasMore?'Hay más resultados en la página siguiente.':''}</p>
      <div className="browse-grid">
        <div>{result.items.length===0?<div className="empty-state"><h2>No hay avisos con estos criterios</h2><p>Prueba otro punto o amplía el radio. Puedes publicar una pérdida, un hallazgo o un avistamiento.</p><Link href="/perdidas/nueva">Publicar una pérdida</Link><p><Link href="/hallazgos/nuevo">Publicar un hallazgo</Link></p></div>
          :<ul className="loss-list">{result.items.map(item=><li key={item.id}><h2><Link href={'/avisos/'+item.id}><span className={'case-type '+item.case_kind}>{caseLabel(item.case_kind)}</span> · {item.species}</Link></h2><p className="loss-description">{item.description}</p><p className="hint">{eventLabel(item.event_source)}</p><p className="hint">Zona aproximada · Publicado por {item.author_alias}</p></li>)}</ul>}
          <nav className="pagination" aria-label="Páginas de avisos"><button type="button" className="secondary" disabled={busy||result.page===1} onClick={()=>page(result.page-1)}>Anterior</button><button type="button" disabled={busy||!result.hasMore} onClick={()=>page(result.page+1)}>Siguiente</button></nav>
        </div>
        <section aria-label="Mapa de ubicaciones públicas"><MapView zones={result.items} /></section>
      </div>
    </>}
  </section>;
}
