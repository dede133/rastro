'use client';
import { useEffect,useRef,useState } from 'react';
import type { SuggestionItem,OwnRating,RatingValue } from '../shared/suggestions.ts';

export function RatingSummary({item,rating=item.rating}:{item:SuggestionItem;rating?:OwnRating}){
  if(item.status==='unavailable')return null;
  return <div><p>{rating?`Tu valoración: ${rating.value==='relevant'?'Relevante':'Descartada'}.`:'Todavía no has valorado esta sugerencia.'}</p>
    {rating?.status==='previous'&&<p className="hint">Tu valoración corresponde a una revisión anterior. Revisa los datos actuales y elige expresamente cómo valorarla de nuevo.</p>}
    {rating?.status==='antecedent'&&<p className="hint">Esta valoración se conserva como antecedente. La relación no es una sugerencia vigente.</p>}
  </div>;
}
export function RatingControls({item,caseId,refresh,outdate}:{item:SuggestionItem;caseId:string;refresh:()=>void;outdate:(message:string)=>void}){
  const [rating,setRating]=useState(item.rating),[busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
  const [last,setLast]=useState<RatingValue>('relevant');
  const active=useRef(true),operation=useRef(false),controller=useRef<AbortController|null>(null);
  useEffect(()=>{active.current=true;return()=>{active.current=false;controller.current?.abort();};},[]);
  async function save(value:RatingValue){
    if(operation.current||!item.evaluation||item.status!=='current')return;
    operation.current=true;setBusy(true);setError('');setSaved(false);setLast(value);
    const request=new AbortController();controller.current=request;
    try{
      const response=await fetch(`/api/cases/${caseId}/suggestions/${item.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({value,evaluation:item.evaluation}),cache:'no-store',signal:request.signal});
      const result=await response.json();if(!active.current)return;
      if(!response.ok){const message=result.error??'No se pudo confirmar la valoración.';
        if(response.status===409)outdate(message);else setError(message);return;}
      setRating(result.rating);setSaved(true);
    }catch{if(active.current)setError('No se pudo confirmar la valoración. Reintenta o consulta la información actual.');}
    finally{operation.current=false;if(active.current)setBusy(false);}
  }
  if(item.status==='unavailable')return null;
  return <section className="own-rating" aria-label="Valorar desde mi caso" aria-busy={busy}><h2>Mi valoración</h2><RatingSummary item={item} rating={rating}/>
    {item.status==='current'&&item.evaluation&&<><p className="hint">Solo cambia tu valoración desde este caso. No confirma la identidad del animal ni modifica el otro aviso.</p>
      <div className="actions"><button type="button" disabled={busy} onClick={()=>void save('relevant')}>Marcar como relevante</button><button type="button" disabled={busy} onClick={()=>void save('dismissed')}>Marcar como descartada</button></div></>}
    {busy&&<p role="status">Guardando valoración…</p>}
    {saved&&<p role="status">Valoración guardada.</p>}
    {error&&<div><p role="alert">{error}</p><button type="button" disabled={busy} onClick={()=>void save(last)}>Reintentar valoración</button></div>}
    {error&&<p><button type="button" disabled={busy} onClick={refresh}>Consultar información actual</button></p>}
  </section>;
}
