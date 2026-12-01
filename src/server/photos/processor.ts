import 'server-only';
import { spawn } from 'node:child_process';
import path from 'node:path';

export const PHOTO_BYTES=10_000_000;
export class PhotoError extends Error {
  status:number;
  constructor(message:string,status=400){super(message);this.status=status;}
}
export type ProcessedPhoto={data:Buffer;width:number;height:number};
const state=globalThis as typeof globalThis & {rastroPhotoBusy?:boolean};
const cancellation=()=>new DOMException('La solicitud se ha cancelado.','AbortError');
export function assertPhotoActive(signal?:AbortSignal) {
  if(signal?.aborted)throw cancellation();
}

// Reserva antes de leer multipart: tampoco hay una cola de cuerpos de 10 MB.
// El hijo no comparte el heap ni el trabajo nativo de libvips con Next.
export async function withPhotoProcessing<T>(operation:(process:(input:Buffer)=>Promise<ProcessedPhoto>)=>Promise<T>,signal?:AbortSignal):Promise<T> {
  assertPhotoActive(signal);
  if(state.rastroPhotoBusy)throw new PhotoError('Se está tratando otra fotografía. Espera un momento y vuelve a intentarlo.',503);
  state.rastroPhotoBusy=true;
  let started=false;
  try{return await operation(async input=>{
    assertPhotoActive(signal);
    if(started)throw new PhotoError('Solo se admite una fotografía por pérdida.');started=true;
    if(!input.length||input.length>PHOTO_BYTES)throw new PhotoError('La fotografía debe ocupar entre 1 y 10.000.000 bytes.',413);
    return new Promise<ProcessedPhoto>((resolve,reject)=>{
      const child=spawn(process.execPath,[path.resolve('scripts/process-photo.mjs')],{stdio:['pipe','pipe','ignore'],windowsHide:true});
      type StopReason='abort'|'timeout'|'overflow'|'io';
      let length=0,stopping:StopReason|undefined,failure:PhotoError|undefined;
      const chunks:Buffer[]=[];
      const stop=(reason:StopReason)=>{if(stopping)return;stopping=reason;child.kill('SIGKILL');};
      const abort=()=>stop('abort');
      const timer=setTimeout(()=>stop('timeout'),10_000);
      child.stdout.on('data',(chunk:Buffer)=>{length+=chunk.length;if(length>PHOTO_BYTES+8)stop('overflow');else chunks.push(chunk);});
      child.stdout.on('error',()=>{failure=new PhotoError('No se pudo leer la fotografía tratada.',503);stop('io');});
      child.stdin.on('error',()=>{}); // EPIPE si el hijo rechaza, se cancela o vence el plazo.
      child.once('error',()=>{failure=new PhotoError('No se pudo iniciar o terminar el tratamiento de la fotografía.',503);});
      // Todos los caminos esperan close: no liberar la reserva con el hijo vivo.
      child.once('close',code=>{
        clearTimeout(timer);signal?.removeEventListener('abort',abort);
        if(stopping==='abort'||signal?.aborted)return reject(cancellation());
        if(stopping==='timeout')return reject(new PhotoError('La fotografía ha superado los 10 segundos de tratamiento. Prueba con una imagen más pequeña.',503));
        if(failure)return reject(failure);
        if(code===2)return reject(new PhotoError('Usa una imagen JPEG, PNG o WebP estática, válida y de hasta 50.000.000 píxeles.'));
        if(code!==0||stopping||length<=8)return reject(new PhotoError('No se pudo tratar la fotografía. Vuelve a intentarlo.',503));
        const output=Buffer.concat(chunks),width=output.readUInt32BE(0),height=output.readUInt32BE(4);
        if(!width||!height||width>2048||height>2048)return reject(new PhotoError('No se pudo tratar la fotografía.',503));
        resolve({width,height,data:output.subarray(8)});
      });
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted)abort();
      child.stdin.end(input);
    });
  });}finally{state.rastroPhotoBusy=false;}
}
