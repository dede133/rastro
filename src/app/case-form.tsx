'use client';
import { useRouter } from 'next/navigation';
import { useEffect,useRef,useState } from 'react';
import type { EventInput } from '../server/model/time.ts';
import type { CaseErrors,NoticeKind,Position,PublicZone } from '../shared/cases.ts';
import type { OwnNotice } from '../shared/own-case.ts';
import Link from 'next/link';
import { MapView } from './map-view';
import { LossPhoto } from './loss-photo';

export function CaseForm({caseKind,initial,linkedCase}:{caseKind:NoticeKind;initial?:OwnNotice;linkedCase?:{id:string;label:string}}) {
  const source=initial?.event,editing=!!initial;
  const router=useRouter(),finding=caseKind==='finding',sighting=caseKind==='sighting';
  const [destination,setDestination]=useState(linkedCase),[destinationUnavailable,setDestinationUnavailable]=useState(false);
  const [account,setAccount]=useState('loading'),[kind,setKind]=useState(source?.kind??'unknown'),[approximation,setApproximation]=useState(source?.kind==='approximate'&&!('day' in source)?'range':'day');
  const [longitude,setLongitude]=useState(initial?String(initial.position.longitude):''),[latitude,setLatitude]=useState(initial?String(initial.position.latitude):'');
  const [zone,setZone]=useState<PublicZone|null>(null),[previewError,setPreviewError]=useState('');
  const [busy,setBusy]=useState(false),[errors,setErrors]=useState<CaseErrors>({});
  const [photo,setPhoto]=useState<File|null>(null),[photoPreview,setPhotoPreview]=useState(''),[photoClientError,setPhotoClientError]=useState('');
  const [photoAction,setPhotoAction]=useState<'keep'|'replace'|'remove'>('keep');
  const photoInput=useRef<HTMLInputElement>(null);
  function cancelPhoto(){selectPhoto(null);setPhotoAction('keep');if(photoInput.current)photoInput.current.value='';}
  useEffect(()=>()=>{if(photoPreview)URL.revokeObjectURL(photoPreview);},[photoPreview]);
  function selectPhoto(file:File|null){setPhoto(file);setPhotoPreview(file?URL.createObjectURL(file):'');setPhotoClientError(file&&(file.size>10_000_000||file.size===0)?'La fotografía debe ocupar entre 1 y 10.000.000 bytes.':file&&file.type!==''&&file.type!=='application/octet-stream'&&!['image/jpeg','image/png','image/webp'].includes(file.type)?'Selecciona una fotografía JPEG, PNG o WebP estática.':'');setErrors(previous=>{const updated={...previous};delete updated.photo;return updated;});}
  const errorSummary=useRef<HTMLDivElement>(null),operation=useRef(false),eventEdited=useRef(false);
  useEffect(()=>{const controller=new AbortController();void fetch('/api/session',{cache:'no-store',signal:controller.signal}).then(async response=>{if(!response.ok)throw new Error();return response.json();}).then(value=>setAccount(value.state)).catch(()=>{if(!controller.signal.aborted)setAccount('error');});return()=>controller.abort();},[]);
  useEffect(()=>{
    if(!longitude.trim()||!latitude.trim()||!Number.isFinite(Number(longitude))||!Number.isFinite(Number(latitude))||account!=='active')return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      void fetch('/api/cases/preview-location',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({position:{longitude:Number(longitude),latitude:Number(latitude)}}),signal:controller.signal})
        .then(async response=>{const value=await response.json();if(!response.ok)throw new Error(value.error);return value;})
        .then(value=>{if(!controller.signal.aborted)setZone(value);})
        .catch(()=>{if(!controller.signal.aborted)setPreviewError('No se pudo previsualizar la zona. Revisa las coordenadas o vuelve a intentarlo.');});
    },500);
    return()=>{clearTimeout(timer);controller.abort();};
  },[longitude,latitude,account]);
  function choose(point:Position){if(operation.current)return;setLongitude(String(point.longitude));setLatitude(String(point.latitude));setZone(null);setPreviewError('');clearField('longitude');}
  function changeCoordinate(name:'longitude'|'latitude',value:string){(name==='longitude'?setLongitude:setLatitude)(value);setZone(null);setPreviewError('');}
  function clearField(name:string) {
    const field: keyof CaseErrors=name==='species'||name==='description'?name:name==='photo'?'photo':name==='longitude'||name==='latitude'?'position':'event';
    setErrors(previous=>{if(!previous[field])return previous;const updated={...previous};delete updated[field];return updated;});
  }
  async function publish(form:HTMLFormElement) {
    if(operation.current)return;if(photoClientError){setErrors({photo:photoClientError});requestAnimationFrame(()=>errorSummary.current?.focus());return;}operation.current=true;setBusy(true);setErrors({});
    const data=new FormData(form),text=(name:string)=>String(data.get(name)??'').trim();
    const instant=(name:string)=>({local:text(name),...(text(name+'Offset')?{offset:text(name+'Offset')}:{})});
    const event:EventInput=kind==='unknown'?{kind:'unknown',zone:text('zone')}:kind==='exact'?{kind:'exact',at:instant('at'),zone:text('zone')}
      :approximation==='day'?{kind:'approximate',day:text('day'),zone:text('zone')}:{kind:'approximate',start:instant('start'),end:instant('end'),zone:text('zone')};
    let saved=false;
    try {
      const input={species:text('species'),description:text('description'),event:initial&&!eventEdited.current?initial.event:event,
        position:{longitude:longitude.trim()?Number(longitude):null,latitude:latitude.trim()?Number(latitude):null}};
      const payload=JSON.stringify(initial?{input,revisions:initial.revisions,photoAction}:{...input,kind:caseKind,...(destination?{caseId:destination.id}:{})});
      let submission:FormData|undefined;
      if(photo){submission=new FormData();submission.set('payload',payload);submission.set('photo',photo);}
      const response=await fetch(initial?(sighting?'/api/sightings/':'/api/cases/')+initial.id:sighting?'/api/sightings':'/api/cases',{method:initial?'PATCH':'POST',...(submission?{body:submission}:{headers:{'Content-Type':'application/json'},body:payload})});
      const result=await response.json();
      if(!response.ok){if(sighting&&destination&&response.status===409)setDestinationUnavailable(true);setErrors(result.fields??{form:result.error??'No se pudo publicar. Vuelve a intentarlo.'});return;}
      saved=true;router.push('/avisos/'+result.id);router.refresh();
    }catch{setErrors({form:editing?'No se pudo confirmar el guardado. Conserva tus cambios y consulta la ficha para comprobar su estado.':'No se pudo confirmar el guardado. Comprueba el listado antes de volver a publicar.'});}
    finally{if(!saved){operation.current=false;setBusy(false);requestAnimationFrame(()=>errorSummary.current?.focus());}}
  }
  const point=longitude.trim()&&latitude.trim()&&Number.isFinite(Number(longitude))&&Number.isFinite(Number(latitude))?{longitude:Number(longitude),latitude:Number(latitude)}:undefined;
  if(account==='loading')return <p role="status">{editing?'Comprobando si puedes editar…':'Comprobando si puedes publicar…'}</p>;
  if(account==='error')return <p role="alert">No se pudo comprobar la cuenta. <button type="button" onClick={()=>window.location.reload()}>Volver a comprobar</button></p>;
  if(account!=='active')return <p className="form-intro">{account==='suspended'?'La cuenta no está activa.':'Inicia sesión con Google para publicar un aviso.'} Puedes consultar los avisos sin identificarte.</p>;
  const originalInstant=(name:'at'|'start'|'end')=>source?.kind==='exact'&&name==='at'?source.at:source?.kind==='approximate'&&'start' in source&&name!=='at'?source[name]:undefined;
  const timeInput=(name:'at'|'start'|'end',label:string)=><div className="field-row"><label>{label}<input id={name} name={name} type="datetime-local" defaultValue={originalInstant(name)?.local} step="0.001" aria-describedby="event-help event-error" /></label><label>Desfase UTC (opcional)<input name={name+'Offset'} defaultValue={originalInstant(name)?.offset} placeholder="+02:00" aria-describedby="event-help" /></label></div>;
  return <form noValidate onInput={event=>{const target=event.target;if(target instanceof HTMLInputElement||target instanceof HTMLSelectElement||target instanceof HTMLTextAreaElement){if(!['species','description','longitude','latitude','photo'].includes(target.name))eventEdited.current=true;clearField(target.name);}}} onSubmit={event=>{event.preventDefault();void publish(event.currentTarget);}}>
    {Object.keys(errors).length>0&&<div ref={errorSummary} tabIndex={-1} className="error-summary" role="alert"><h2>{editing?'No se han guardado los cambios':'No se ha confirmado la publicación'}</h2>{editing&&<p><Link href={(sighting?'/avistamientos/':'/avisos/')+initial.id+'/editar'} onClick={event=>{event.preventDefault();window.location.reload();}}>Volver a cargar la versión actual (descarta lo escrito)</Link></p>}{errors.form&&<p>{errors.form}</p>}<ul>{Object.entries(errors).filter(([key])=>key!=='form').map(([key,value])=><li key={key}><a href={'#'+key}>{value}</a></li>)}</ul></div>}
    {sighting&&!editing&&<div><p>{destination?<>Avistamiento vinculado a <Link href={'/avisos/'+destination.id}>{destination.label}</Link>.</>:<>Avistamiento independiente.</>} Informar de que lo has visto no implica haberlo recogido ni confirma su identidad.</p>
      {destinationUnavailable&&<button type="button" className="secondary" disabled={busy} onClick={()=>{setDestination(undefined);setDestinationUnavailable(false);setErrors({});}}>Continuar como independiente (conserva los campos)</button>}
    </div>}
    <fieldset disabled={busy} className="form-fields"><legend>El animal</legend>
      <label htmlFor="species">Especie</label><input id="species" name="species" defaultValue={initial?.species} maxLength={80} list="species-options" aria-invalid={!!errors.species} aria-describedby="species-help species-error" /><datalist id="species-options"><option value="Perro"/><option value="Gato"/><option value="Desconocida"/></datalist><p id="species-help" className="hint">Escribe la especie; si no la sabes, indica «Desconocida».</p>{errors.species&&<p id="species-error" className="field-error">{errors.species}</p>}
      <label htmlFor="description">Descripción</label><textarea id="description" name="description" defaultValue={initial?.description} rows={5} maxLength={4000} aria-invalid={!!errors.description} aria-describedby="description-help description-error"/><p id="description-help" className="hint">Explica sus rasgos y las circunstancias {sighting?'del avistamiento':finding?'del hallazgo':'de la pérdida'}. Este texto será público; evita incluir teléfonos, correos y direcciones precisas.</p>{errors.description&&<p id="description-error" className="field-error">{errors.description}</p>}
    </fieldset>
    <fieldset disabled={busy} className="form-fields"><legend>Fotografía (opcional)</legend>
      {editing&&<>
        {initial.photo?<div className="photo-preview"><p>Fotografía actual tratada</p><LossPhoto id={initial.id} width={initial.photo.width} height={initial.photo.height} species={initial.species} src={(sighting?'/api/sightings/':'/api/cases/')+initial.id+'/own?view=photo'}/></div>:<p>Este aviso no tiene fotografía.</p>}
        <p role="status">{photoAction==='keep'?(initial.photo?'Se conservará la fotografía actual.':'El aviso seguirá sin fotografía.'):photoAction==='remove'?'Se retirará la fotografía al guardar.':'Se guardará la nueva fotografía.'} Nada cambia hasta pulsar «Guardar cambios».</p>
        <div className="photo-actions">
          {initial.photo&&photoAction!=='remove'&&<button type="button" className="secondary" onClick={()=>{selectPhoto(null);setPhotoAction('remove');if(photoInput.current)photoInput.current.value='';}}>Retirar fotografía actual</button>}
          {photoAction!=='keep'&&<button type="button" className="secondary" onClick={cancelPhoto}>Cancelar cambio de fotografía</button>}
        </div>
        {sighting&&<p className="hint">El vínculo actual del avistamiento se conserva.</p>}
      </>}
      <label htmlFor="photo">Fotografía del animal</label><input ref={photoInput} id="photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp" onChange={event=>{const file=event.currentTarget.files?.[0];if(file){selectPhoto(file);setPhotoAction('replace');}}} aria-invalid={!!(errors.photo||photoClientError)} aria-describedby="photo-help photo-error"/>
      <p id="photo-help" className="hint">Una imagen JPEG, PNG o WebP estática de hasta 10.000.000 bytes y 50.000.000 píxeles. Será pública: evita personas, contactos y direcciones visibles. Se retirarán sus metadatos, incluida la ubicación GPS.</p>
      {photoPreview&&<div className="photo-preview">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photoPreview} alt="Vista previa de la fotografía seleccionada" onError={()=>setPhotoClientError('No se pudo previsualizar la fotografía. Puedes cambiarla o retirarla.')}/>
        <div className="photo-actions"><button type="button" onClick={()=>photoInput.current?.click()}>Cambiar fotografía</button><button type="button" onClick={cancelPhoto}>{editing?'Cancelar selección':'Retirar fotografía'}</button></div>
      </div>}
      {(errors.photo||photoClientError)&&<p id="photo-error" className="field-error">{errors.photo||photoClientError}</p>}
    </fieldset>
    <fieldset disabled={busy} className="form-fields"><legend>{sighting?'Cuándo lo viste':finding?'Cuándo lo encontraste':'Cuándo se perdió'}</legend>
      <label htmlFor="event">Precisión del momento</label><select id="event" value={kind} onChange={event=>{eventEdited.current=true;setKind(event.target.value as EventInput['kind']);}} aria-invalid={!!errors.event} aria-describedby="event-help event-error"><option value="unknown">No conozco el momento</option><option value="exact">Momento exacto</option><option value="approximate">Momento aproximado</option></select>
      <label>Zona horaria<input name="zone" defaultValue={source?.zone??"Europe/Madrid"} aria-describedby="event-help"/></label>
      {kind==='exact'&&timeInput('at','Fecha y hora')}
      {kind==='approximate'&&<><label>Aproximación<select value={approximation} onChange={event=>{eventEdited.current=true;setApproximation(event.target.value);}}><option value="day">Un día, sin hora conocida</option><option value="range">Un intervalo</option></select></label>{approximation==='day'?<label>Día aproximado<input name="day" type="date" defaultValue={source?.kind==='approximate'&&'day' in source?source.day:undefined}/></label>:<>{timeInput('start','Inicio del intervalo')}{timeInput('end','Final del intervalo')}</>}</>}
      <p id="event-help" className="hint">Se conserva la precisión indicada. No se inventa una hora para un día completo. Si una hora se repite por el cambio horario, indica el desfase UTC válido (p. ej., +02:00 o +01:00).</p>{errors.event&&<p id="event-error" className="field-error">{errors.event}</p>}
    </fieldset>
    <fieldset disabled={busy} className="form-fields"><legend>{sighting?'Dónde lo viste':finding?'Dónde lo encontraste':'Dónde se perdió'}</legend>
      <p id="position-help">Elige un punto en el mapa o introduce sus coordenadas. Guardaremos la posición precisa en privado. El aviso público mostrará una zona de 500 × 500 m y su centro, nunca el punto elegido.</p>
      <MapView zones={zone?[zone]:[]} selectedPoint={point} onPick={choose}/>
      <div className="field-row"><label htmlFor="position">Latitud<input id="position" name="latitude" type="number" step="any" value={latitude} onChange={event=>changeCoordinate('latitude',event.target.value)} aria-invalid={!!errors.position} aria-describedby="position-help position-error"/></label><label>Longitud<input name="longitude" type="number" step="any" value={longitude} onChange={event=>changeCoordinate('longitude',event.target.value)} aria-describedby="position-help position-error"/></label></div>
      {zone&&<p className="hint" role="status">La zona verde es la que se publicará. La precisión pública puede diferir hasta unos 354 m del punto elegido.</p>}{previewError&&<p role="status">{previewError}</p>}{errors.position&&<p id="position-error" className="field-error">{errors.position}</p>}
    </fieldset>
    <button type="submit" disabled={busy}>{busy?'Guardando…':editing?'Guardar cambios':sighting?'Publicar avistamiento':finding?'Publicar hallazgo':'Publicar pérdida'}</button><p className="hint">Se confirmará el guardado solo después de completarlo.</p>
  </form>;
}
