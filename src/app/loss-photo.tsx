'use client';
import { useState } from 'react';
export function LossPhoto({id,width,height,species,src}:{id:string;width:number;height:number;species:string;src?:string}) {
  const [failed,setFailed]=useState(false);
  if(failed)return <p role="status">No se pudo cargar la fotografía. Puedes seguir consultando los datos del aviso.</p>;
  // La ruta comprueba visibilidad en cada petición; no usar caché del optimizador.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="loss-photo" src={src??'/api/cases/'+id+'/image'} width={width} height={height} alt={'Fotografía del animal del aviso: '+species} onError={()=>setFailed(true)}/>;
}
