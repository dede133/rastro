'use client';
import Link from 'next/link';
import { useCallback,useEffect,useRef,useState } from 'react';
import { MapView } from './map-view';
import { eventLabel,caseLabel,type PublicResults } from '../shared/cases.ts';

export function LossBrowser() {
  const [result,setResult]=useState<PublicResults|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState('');
  const [filter,setFilter]=useState('');
  const [ready,setReady]=useState(false);
  useEffect(()=>{const frame=requestAnimationFrame(()=>setReady(true));return()=>cancelAnimationFrame(frame);},[]);
  const sequence=useRef(0),pending=useRef<AbortController|null>(null);
  const receive=useCallback(async(query:string,current:number,controller:AbortController)=>{
    try {
      const response=await fetch('/api/cases'+(query?'?'+query:''),{cache:'no-store',signal:controller.signal});const data=await response.json();
      if(!response.ok)throw new Error(data.fields?.form??data.fields?.position??data.error??'No se han podido cargar los avisos.');
      if(current===sequence.current&&!controller.signal.aborted)setResult(data);
    }catch(problem){if(current===sequence.current&&!controller.signal.aborted)setError(problem instanceof Error?problem.message:'No se han podido cargar los avisos.');}
    finally{if(current===sequence.current&&!controller.signal.aborted)setBusy(false);}
  },[]);
  function load(query:string){
    const current=++sequence.current;pending.current?.abort();
    const controller=new AbortController();pending.current=controller;
    setBusy(true);setError('');setResult(null);setFilter(query);void receive(query,current,controller);
  }
  useEffect(()=>{
    const controller=new AbortController();pending.current=controller;
    void receive('',++sequence.current,controller);
    return()=>{controller.abort();pending.current?.abort();};
  },[receive]);
  function search(form:HTMLFormElement) {
    const data=new FormData(form),params=new URLSearchParams();
    for(const field of ['kind','species','from','to','longitude','latitude','radius']) {const value=String(data.get(field)??'').trim();if(value)params.set(field,value);}
    if(params.has('from')||params.has('to'))for(const field of ['zone','fromOffset','toOffset']){const value=String(data.get(field)??'').trim();if(value)params.set(field,value);}
    // Toda aplicación de filtros empieza de nuevo en la primera página.
    void load(params.toString());
  }
  function page(number:number){const params=new URLSearchParams(filter);params.set('page',String(number));void load(params.toString());}
  return <section aria-labelledby="browse-heading" aria-busy={busy}>
    <h1 id="browse-heading">Pérdidas, hallazgos y avistamientos</h1>
    <p>Consulta casos activos y avistamientos visibles. El mapa y el listado muestran los mismos avisos con su ubicación aproximada.</p>
    <details className="search-panel"><summary>Filtrar avisos</summary>
      <form noValidate onSubmit={event=>{event.preventDefault();search(event.currentTarget);}} onReset={()=>void load('')}>
        <div className="field-row">
          <label>Tipo de aviso<select name="kind" defaultValue="" aria-label="Tipo de aviso"><option value="">Todos los tipos</option><option value="loss">Pérdida</option><option value="finding">Hallazgo</option><option value="sighting">Avistamiento</option></select></label>
          <label>Especie<input name="species" maxLength={80} aria-describedby="species-filter-help"/></label>
        </div>
        <p id="species-filter-help" className="hint">Coincide el texto completo, sin distinguir mayúsculas ni espacios exteriores. Deja el campo vacío para ver todas las especies.</p>
        <fieldset className="form-fields"><legend>Momento del hecho u observación</legend>
          <div className="field-row"><label>Desde<input name="from" type="datetime-local" step="0.001"/></label><label>Hasta<input name="to" type="datetime-local" step="0.001"/></label></div>
          <p className="hint">Indica ambos extremos, incluidos en la búsqueda. Se muestran los momentos que se solapan con ese intervalo. Los momentos desconocidos solo se excluyen si aplicas este filtro.</p>
          <label>Zona horaria<input name="zone" defaultValue="Europe/Madrid"/></label>
          <details><summary>Desfases UTC para horas repetidas</summary><p className="hint">Si el cambio horario repite una hora, indica su desfase válido, por ejemplo +02:00 o +01:00.</p><div className="field-row"><label>Desfase UTC de inicio<input name="fromOffset" placeholder="+02:00"/></label><label>Desfase UTC de final<input name="toOffset" placeholder="+01:00"/></label></div></details>
        </fieldset>
        <fieldset className="form-fields"><legend>Buscar alrededor de un punto</legend>
          <p className="hint">Sin geolocalización obligatoria. Indica latitud, longitud y un radio positivo en metros. La distancia se mide hasta el centro público de cada zona.</p>
          <div className="field-row">
            <label>Latitud<input name="latitude" type="number" step="any" min="-90" max="90" placeholder="41.38" /></label>
            <label>Longitud<input name="longitude" type="number" step="any" min="-180" max="180" placeholder="2.17" /></label>
            <label>Radio en metros<input name="radius" type="number" min="0" step="any" placeholder="1000" /></label>
          </div>
        </fieldset>
        <div className="actions"><button type="submit" disabled={!ready}>Aplicar filtros</button><button type="reset" className="secondary" disabled={!ready}>Restablecer filtros</button></div>
      </form>
    </details>
    {error&&<div className="error-message" role="alert"><p>{error}</p><button type="button" onClick={()=>void load(filter)}>Reintentar consulta</button></div>}
    {busy&&<p role="status">Buscando avisos…</p>}
    {result&&<>
      <p className="hint" role="status">Página {result.page}: {result.items.length} {result.items.length===1?'aviso':'avisos'}. {result.hasMore?'Hay más resultados en la página siguiente.':''}</p>
      <div className="browse-grid">
        <div>{result.items.length===0?<div className="empty-state"><h2>No hay avisos con estos criterios</h2><p>Retira algún filtro, prueba otro punto o amplía el radio.</p><Link href="/perdidas/nueva">Publicar una pérdida</Link><p><Link href="/hallazgos/nuevo">Publicar un hallazgo</Link></p></div>
          :<ul className="loss-list">{result.items.map(item=><li key={item.id}><h2><Link href={'/avisos/'+item.id}><span className={'case-type '+item.case_kind}>{caseLabel(item.case_kind)}</span> · {item.species}</Link></h2><p className="loss-description">{item.description}</p><p className="hint">{eventLabel(item.event_source)}</p><p className="hint">Zona aproximada · Publicado por {item.author_alias}</p></li>)}</ul>}
          <nav className="pagination" aria-label="Páginas de avisos"><button type="button" className="secondary" disabled={busy||result.page===1} onClick={()=>page(result.page-1)}>Anterior</button><button type="button" disabled={busy||!result.hasMore} onClick={()=>page(result.page+1)}>Siguiente</button></nav>
        </div>
        <section aria-label="Mapa de ubicaciones públicas"><MapView zones={result.items} /></section>
      </div>
    </>}
  </section>;
}
