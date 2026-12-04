'use client';
import Link from 'next/link';
import { useEffect,useState } from 'react';
import { eventLabel,caseLabel as kindLabel } from '../shared/cases.ts';
import { suggestionStatus,type SuggestionItem,type SuggestionResults,type SuggestionDetail,type NotificationResults,type NotificationItem } from '../shared/suggestions.ts';
import { LossPhoto } from './loss-photo';
import { RatingSummary,RatingControls } from './suggestion-rating';
type Result=SuggestionResults|SuggestionDetail|NotificationResults|NotificationItem;
// La clave impide mostrar datos de otra ruta, página o respuesta tardía.
function PrivateRead({url,children}:{url:string;children:(data:Result,refresh:()=>void,outdate:(message:string)=>void)=>React.ReactNode}){
  const [attempt,setAttempt]=useState(0),[state,setState]=useState<{key:string;data?:Result;error?:string;outdated?:boolean}>({key:''});
  const key=url+'#'+attempt;
  useEffect(()=>{
    const controller=new AbortController();let alive=true;
    void fetch(url,{cache:'no-store',signal:controller.signal}).then(async response=>{
      const data=await response.json();if(!response.ok)throw new Error(data.error??'No se pudo completar la consulta.');
      if(alive)setState({key,data});
    }).catch(error=>{if(alive)setState({key,error:error instanceof Error?error.message:'No se pudo completar la consulta.'});});
    return()=>{alive=false;controller.abort();};
  },[url,key]);
  const ready=state.key===key;
  return <section aria-busy={!ready}>{!ready?<p role="status">Consultando información privada…</p>:state.error?<div><p role="alert">{state.error}</p><button type="button" onClick={()=>setAttempt(n=>n+1)}>{state.outdated?'Consultar información actual':'Reintentar'}</button></div>:state.data?children(state.data,()=>setAttempt(n=>n+1),message=>setState({key,error:message,outdated:true})):null}</section>;
}
function Relation({item,showRating=true}:{item:SuggestionItem;showRating?:boolean}){
  const related=item.related;
  return <article className="suggestion-relation"><h2>{suggestionStatus(item.status)}</h2>
    {related&&<><h3>{kindLabel(related.kind)} · {related.species}</h3><p className="loss-description">{related.description}</p><p>{eventLabel(related.event)}</p>
      {related.state==='closed'&&<p>El caso relacionado está cerrado.</p>}
      {related.photo&&<LossPhoto key={related.id} id={related.id} species={related.species} {...related.photo}/>}</>}
    {item.distanceMetres!==undefined&&<p>{Math.round(item.distanceMetres).toLocaleString('es-ES')} m entre centros públicos. Las ubicaciones son aproximadas.</p>}
    <ul className="suggestion-reasons">{item.messages.map(message=><li key={message}>{message}</li>)}</ul>
    {showRating&&<RatingSummary item={item}/>}
    {related&&<p><Link href={'/avisos/'+related.id}>Consultar ficha pública</Link></p>}
  </article>;
}
function Pages({page,hasMore,change}:{page:number;hasMore:boolean;change:(page:number)=>void}){return <nav className="pagination" aria-label="Páginas de resultados"><button disabled={page===1} onClick={()=>change(page-1)}>Anterior</button><span>Página {page}</span><button disabled={!hasMore||page===10000} onClick={()=>change(page+1)}>Siguiente</button></nav>;}
function Disclaimer(){return <p className="hint">Una sugerencia no confirma que sea el mismo animal. Revisa los datos y sus incertidumbres.</p>;}
export function CaseSuggestions({id,suggestionId}:{id:string;suggestionId?:string}){return <CaseSuggestionsView key={id+'/'+(suggestionId??'')} id={id} suggestionId={suggestionId}/>;}
function CaseSuggestionsView({id,suggestionId}:{id:string;suggestionId?:string}){
  const [page,setPage]=useState(1),[view,setView]=useState<'current'|'history'>('current');
  const url='/api/cases/'+encodeURIComponent(id)+'/suggestions'+(suggestionId?'/'+encodeURIComponent(suggestionId):`?view=${view}&page=${page}`);
  return <><p><Link href={'/avisos/'+id}>Volver a mi caso</Link></p><Disclaimer/>
    {!suggestionId&&<nav className="actions" aria-label="Vigencia de relaciones"><button aria-pressed={view==='current'} onClick={()=>{setView('current');setPage(1);}}>Vigentes</button><button aria-pressed={view==='history'} onClick={()=>{setView('history');setPage(1);}}>Historial</button></nav>}
    <PrivateRead key={url} url={url}>{(raw,refresh,outdate)=>{
      const data=raw as SuggestionResults&SuggestionDetail;
      return <><h2>Tu {kindLabel(data.case.kind).toLocaleLowerCase('es-ES')} · {data.case.species}</h2>
        {data.case.state==='closed'&&<p>Tu caso está cerrado. Puedes consultar el historial de sus relaciones.</p>}
        {suggestionId?<><Relation item={data.suggestion} showRating={false}/><RatingControls key={JSON.stringify([id,data.suggestion.id,data.suggestion.evaluation])} item={data.suggestion} caseId={id} refresh={refresh} outdate={outdate}/></>:<><p className="hint">{view==='current'?'Ordenadas por distancia pública, publicación más reciente del candidato e identificador.':'Relaciones que ya no están vigentes o no están disponibles; no son coincidencias actuales.'} Hasta 25 por página.</p>
          {data.items.length?<ul className="loss-list">{data.items.map(item=><li key={item.id}><Relation item={item}/><p><Link href={`/avisos/${id}/sugerencias/${item.id}`}>Abrir relación</Link></p></li>)}</ul>:<p className="empty-state">{view==='current'?'No hay sugerencias vigentes para este caso.':'No hay relaciones en el historial.'}</p>}
          <Pages page={data.page} hasMore={data.hasMore} change={setPage}/></>}
      </>;
    }}</PrivateRead></>;
}
export function Notifications({id}:{id?:string}){
  const [page,setPage]=useState(1);
  const url='/api/notifications'+(id?'/'+encodeURIComponent(id):'?page='+page);
  return <><p>Notificaciones internas de tus casos. Al abrirlas se comprueba el estado actual de la relación.</p><Disclaimer/>
    {id&&<p><Link href="/notificaciones">Volver a notificaciones</Link></p>}
    <PrivateRead key={url} url={url}>{raw=>{
      const data=raw as NotificationResults;const items=id?[raw as NotificationItem]:data.items;
      return <>{items.length?<ul className="loss-list">{items.map(n=><li key={n.id}>
        <p className="hint">{new Date(n.createdAt).toLocaleString('es-ES')} · Tu {kindLabel(n.case.kind).toLocaleLowerCase('es-ES')} · {n.case.species}</p>
        {id?<><Relation item={n.suggestion}/><p><Link href={`/avisos/${n.case.id}/sugerencias/${n.suggestion.id}`}>Abrir sugerencia en mi caso</Link></p></>:<><h2>{suggestionStatus(n.suggestion.status)}</h2><p><Link href={'/notificaciones/'+n.id}>Abrir notificación</Link></p></>}
      </li>)}</ul>:<p className="empty-state">Todavía no tienes notificaciones internas.</p>}
      {!id&&<Pages page={data.page} hasMore={data.hasMore} change={setPage}/>}</>;
    }}</PrivateRead></>;
}
