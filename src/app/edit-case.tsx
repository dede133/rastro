'use client';
import Link from 'next/link';
import { useEffect,useState } from 'react';
import type { OwnNotice } from '../shared/own-case.ts';
import { CaseForm } from './case-form';
export function EditCase({id,sighting=false}:{id:string;sighting?:boolean}) {
  const [own,setOwn]=useState<OwnNotice|null>(null),[error,setError]=useState('');
  useEffect(()=>{const controller=new AbortController();void fetch((sighting?'/api/sightings/':'/api/cases/')+id+'/own',{cache:'no-store',signal:controller.signal}).then(async response=>{const value=await response.json();if(!response.ok)throw new Error(value.error);if(!controller.signal.aborted)setOwn(value);}).catch(error=>{if(!controller.signal.aborted)setError(error.message||'No se pudo cargar el aviso.');});return()=>controller.abort();},[id,sighting]);
  return <><Link href={'/avisos/'+id}>Volver a la ficha</Link>{error?<p role="alert">{error}</p>:own?<CaseForm caseKind={own.kind} initial={own}/>:<p role="status">Cargando tus datos privados…</p>}</>;
}
