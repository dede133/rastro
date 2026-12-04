import 'server-only';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat,mkdir,open,readdir,unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Pool,PoolClient } from 'pg';
import { preparePrivateImagesDirectory } from '../storage.ts';
import { caseStore,type LossInput,type NoticeInput,type PhotoReference,type Revisions } from '../model/cases.ts';
import type { CaseKind } from '../../shared/cases.ts';
import { PHOTO_BYTES,PhotoError,assertPhotoActive,type ProcessedPhoto } from './processor.ts';

const keyPattern=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const lock=[25831,4]; // Distinto del bloqueo del migrador.
async function directory(create=true) {
  const root=await preparePrivateImagesDirectory({create}),folder=path.join(/* turbopackIgnore: true */ root,'photos');
  if(create)await mkdir(folder,{mode:0o700}).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='EEXIST')throw e;});
  const info=await lstat(folder).catch((e:NodeJS.ErrnoException)=>{if(!create&&e.code==='ENOENT')return null;throw e;});
  if(!info)return null;
  if(!info.isDirectory()||info.isSymbolicLink())throw new Error('Directorio de fotografías no válido.');
  return folder;
}
async function locked<T>(pool:Pool,exclusive:boolean,run:(client:PoolClient)=>Promise<T>,signal?:AbortSignal) {
  assertPhotoActive(signal);
  const client=await pool.connect();let acquired=false,lost=false;
  const interrupted=()=>{lost=true;};client.on('error',interrupted);
  try{
    assertPhotoActive(signal);
    const result=await client.query(`SELECT pg_try_advisory_lock${exclusive?'':'_shared'}($1,$2) AS ok`,lock);
    acquired=result.rows[0].ok;
    assertPhotoActive(signal);
    if(!acquired)throw new PhotoError('El almacenamiento de fotografías está ocupado. Vuelve a intentarlo.',503);
    return await run(client);
  }finally{
    if(acquired)await client.query(`SELECT pg_advisory_unlock${exclusive?'':'_shared'}($1,$2)`,lock).catch(()=>{lost=true;});
    client.removeListener('error',interrupted);client.release(lost);
  }
}
export async function publishPhoto(pool:Pool,actorId:string,input:LossInput|NoticeInput,photo:ProcessedPhoto,signal?:AbortSignal) {
  return savePhoto(pool,photo,(client,reference)=>{
    const store=caseStore(client);
    return 'kind' in input && input.kind==='sighting'
      ?store.createSighting(actorId,input,reference,signal)
      :store.create(actorId,{...input,kind:'kind' in input?input.kind:'loss'},reference,signal);
  },signal);
}
export async function replacePhoto(pool:Pool,actorId:string,id:string,expected:Revisions,input:LossInput,photo:ProcessedPhoto,onlyKind?:CaseKind,subtype:'case'|'sighting'='case',signal?:AbortSignal) {
  return savePhoto(pool,photo,(client,reference)=>caseStore(client,onlyKind,subtype).replace(actorId,id,expected,input,reference,signal),signal);
}
async function savePhoto<T>(pool:Pool,photo:ProcessedPhoto,save:(client:PoolClient,reference:PhotoReference)=>Promise<T>,signal?:AbortSignal) {
  return locked(pool,false,async client=>{
    const folder=(await directory())!,key=randomUUID(),file=path.join(/* turbopackIgnore: true */ folder,key+'.webp');
    assertPhotoActive(signal);
    // No hay original ni temporal en disco. El archivo exclusivo solo se sirve
    // después de asociarlo en una transacción confirmada.
    let owned=false;
    try{
      const handle=await open(file,'wx',0o600);owned=true;
      try{assertPhotoActive(signal);await handle.writeFile(photo.data);await handle.sync();}finally{await handle.close();}
      assertPhotoActive(signal);
      return await save(client,{storageKey:key,width:photo.width,height:photo.height,byteSize:photo.data.length});
    }catch(error){
      if(owned){
        // La misma conexión actúa como barrera tras COMMIT/ROLLBACK. Si está rota
        // no se puede decidir: conservar privado hasta reconciliación manual.
        try{const reference=await client.query('SELECT 1 FROM notice_photo WHERE storage_key=$1',[key]);if(!reference.rowCount)await unlink(file);}catch{/* No borrar un resultado incierto. */}
      }
      throw error;
    }
  },signal);
}
export async function publicPhoto(pool:Pool,id:string,onlyKind?:CaseKind,actorId?:string) {
  const result=await pool.query('SELECT p.storage_key,p.width,p.height,p.byte_size FROM notice_photo p JOIN notice n ON n.id=p.notice_id LEFT JOIN animal_case c ON c.notice_id=n.id WHERE n.id=$1 AND (n.visibility=\'visible\' OR n.author_id=$3::uuid) AND ($2::text IS NULL OR c.kind=$2)',[id,onlyKind??null,actorId??null]);
  return result.rows[0] as {storage_key:string;width:number;height:number;byte_size:number}|undefined;
}
export async function photoResponse(pool:Pool,id:string,head=false,onlyKind?:CaseKind,actorId?:string) {
  const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...(actorId?{'Vary':'Cookie'}:{})};
  const photo=await publicPhoto(pool,id,onlyKind,actorId);
  if(!photo)return new Response(null,{status:404,headers});
  if(!keyPattern.test(photo.storage_key)||photo.byte_size<1||photo.byte_size>PHOTO_BYTES)throw new Error('Referencia de fotografía no válida.');
  const folder=await directory(false);if(!folder)throw new Error('Fotografía no disponible.');
  const file=path.join(/* turbopackIgnore: true */ folder,photo.storage_key+'.webp'),before=await lstat(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)throw new Error('Fotograf?a no disponible.');
  const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const info=await handle.stat();
    if(!info.isFile()||info.nlink!==1||info.ino!==before.ino||info.dev!==before.dev||info.size!==photo.byte_size)throw new Error('Fotografía no disponible.');
    return new Response(head?null:new Uint8Array(await handle.readFile()),{headers:{...headers,'Content-Type':'image/webp','Content-Length':String(photo.byte_size)}});
  }finally{await handle.close();}
}
export async function cleanPhotos(pool:Pool,apply=false) {
  return locked(pool,true,async client=>{
    const folder=await directory(false),candidates:{file:string;bytes:number}[]=[],skipped:string[]=[];
    if(!folder)return {apply,candidates,skipped};
    const cutoff=Date.now()-24*60*60*1000;
    for(const entry of await readdir(/* turbopackIgnore: true */ folder,{withFileTypes:true})){
      const key=entry.name.replace(/\.webp$/,'');
      if(!entry.name.endsWith('.webp')||!keyPattern.test(key)){skipped.push(entry.name);continue;}
      const file=path.join(/* turbopackIgnore: true */ folder,entry.name),before=await lstat(file);
      if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.mtimeMs>=cutoff){skipped.push(entry.name);continue;}
      if((await client.query('SELECT 1 FROM notice_photo WHERE storage_key=$1',[key])).rowCount)continue;
      if(apply){
        const now=await lstat(file);
        if(!now.isFile()||now.isSymbolicLink()||now.nlink!==1||now.ino!==before.ino||now.dev!==before.dev||now.mtimeMs!==before.mtimeMs||now.size!==before.size)throw new Error('El archivo cambió durante la limpieza.');
        await unlink(file);
      }
      candidates.push({file:entry.name,bytes:before.size});
    }
    return {apply,candidates,skipped};
  });
}
