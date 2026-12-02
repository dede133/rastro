import 'server-only';
import { parseLoss } from '../notices/validation.ts';
import { PHOTO_BYTES,PhotoError,assertPhotoActive } from './processor.ts';

const JSON_BYTES=24_576,HEADER_BYTES=4096;
export const MULTIPART_BYTES=PHOTO_BYTES+JSON_BYTES+16_384;
async function boundedBody(request:Request) {
  assertPhotoActive(request.signal);
  const declared=request.headers.get('content-length');
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>MULTIPART_BYTES))throw new PhotoError('El formulario con fotografía supera el tamaño permitido.',413);
  const reader=request.body?.getReader();if(!reader)throw new PhotoError('Faltan los datos del formulario.');
  let length=0,timedOut=false;const chunks:Uint8Array[]=[];
  const abort=()=>{void reader.cancel().catch(()=>{});};
  request.signal.addEventListener('abort',abort,{once:true});
  if(request.signal.aborted)abort();
  const timer=setTimeout(()=>{timedOut=true;void reader.cancel().catch(()=>{});},30_000);
  try{
    while(true){const part=await reader.read();assertPhotoActive(request.signal);if(timedOut)throw new PhotoError('Se agotó el tiempo de recepción. Vuelve a enviar el formulario.',408);if(part.done)break;length+=part.value.length;if(length>MULTIPART_BYTES)throw new PhotoError('El formulario con fotografía supera el tamaño permitido.',413);chunks.push(part.value);}
    return Buffer.concat(chunks,length);
  }finally{request.signal.removeEventListener('abort',abort);clearTimeout(timer);await reader.cancel().catch(()=>{});reader.releaseLock();}
}

export async function photoSubmission<T = ReturnType<typeof parseLoss>>(request:Request,parse:(value:unknown)=>T=parseLoss as (value:unknown)=>T) {
  assertPhotoActive(request.signal);
  const type=request.headers.get('content-type')??'';
  const match=/^multipart\/form-data;\s*boundary=(?:"([^"\r\n]{1,70})"|([^;\s]{1,70}))\s*$/i.exec(type);
  if(!match)throw new PhotoError('No se ha podido leer el formulario con fotografía.');
  const boundary=match[1]??match[2],body=await boundedBody(request);
  assertPhotoActive(request.signal);
  const marker=Buffer.from('--'+boundary),next=Buffer.from('\r\n--'+boundary);
  // Antes del parser nativo: máximo dos partes y cabeceras/campos acotados.
  // Evita miles de campos pequeños dentro de un cuerpo aparentemente permitido.
  let offset=0,count=0;const names=new Set<string>();
  while(true){
    if(!body.subarray(offset,offset+marker.length).equals(marker))throw new PhotoError('Formulario multipart no válido.');
    offset+=marker.length;
    if(body.subarray(offset,offset+2).toString()==='--'){
      const tail=body.subarray(offset+2).toString();if(tail!==''&&tail!=='\r\n')throw new PhotoError('Formulario multipart no válido.');break;
    }
    if(++count>2||body.subarray(offset,offset+2).toString()!=='\r\n')throw new PhotoError('Solo se admite el aviso y una fotografía.');
    offset+=2;const end=body.indexOf('\r\n\r\n',offset);
    if(end<0||end-offset>HEADER_BYTES)throw new PhotoError('Cabeceras de fotografía no válidas.');
    const dispositions=body.toString('utf8',offset,end).split('\r\n').filter(h=>/^content-disposition:/i.test(h));
    if(dispositions.length!==1)throw new PhotoError('Content-Disposition repetido o ausente.');
    // Consumir valores entrecomillados completos, también si filename contiene ;.
    const parameters=[...dispositions[0].matchAll(/;\s*([^\s=;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g)];
    const field=parameters.filter(p=>p[1].toLowerCase()==='name');
    if(field.length!==1)throw new PhotoError('El nombre de campo es ambiguo.');
    const name=field[0][2]==='"payload"'?'payload':field[0][2]==='"photo"'?'photo':undefined;
    if(!name||names.has(name))throw new PhotoError('El formulario contiene campos repetidos o no admitidos.');names.add(name);
    const start=end+4,finish=body.indexOf(next,start);if(finish<0)throw new PhotoError('Formulario multipart incompleto.');
    if(finish-start>(name==='payload'?JSON_BYTES:PHOTO_BYTES))throw new PhotoError(name==='photo'?'La fotografía supera 10.000.000 bytes.':'Los datos del aviso superan 24 KiB.',413);
    offset=finish+2;
  }
  let form:FormData;
  try{form=await new Request(request.url,{method:'POST',headers:{'content-type':type},body:new Uint8Array(body)}).formData();}catch{throw new PhotoError('Formulario multipart no válido.');}
  assertPhotoActive(request.signal);
  const actualNames=[...form.keys()];
  if(form.getAll('payload').length!==1||form.getAll('photo').length>1
    ||actualNames.length!==names.size||actualNames.some(name=>!['payload','photo'].includes(name)||!names.has(name)))
    throw new PhotoError('El formulario contiene campos ausentes, repetidos o no admitidos.');
  const payload=form.get('payload'),photo=form.get('photo');
  if(typeof payload!=='string'||(photo!==null&&!(photo instanceof File)))throw new PhotoError('Formulario con fotografía no válido.');
  if(Buffer.byteLength(payload,'utf8')>JSON_BYTES)throw new PhotoError('Los datos del aviso superan 24 KiB.',413);
  let value:unknown;try{value=JSON.parse(payload);}catch{throw new PhotoError('No se han podido leer los datos del aviso.');}
  const input=parse(value);
  if(photo&&(!photo.size||photo.size>PHOTO_BYTES))throw new PhotoError('La fotografía debe ocupar entre 1 y 10.000.000 bytes.',413);
  const bytes=photo?Buffer.from(await photo.arrayBuffer()):null;
  assertPhotoActive(request.signal);
  return {input,photo:bytes};
}
