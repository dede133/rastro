import 'server-only';
import type { Pool } from 'pg';
import type { RastroAuth } from '../auth/auth.ts';
import { authAccess,AccessError } from '../auth/access.ts';
import { caseStore,CaseAccessError,CaseConflictError,SightingDestinationError,type NoticeInput } from '../model/cases.ts';
import { photoResponse } from '../photos/files.ts';
import { parseRevisions,isRecord,isNoticeId,NoticeValidationError,parseCase,parseLoss,parsePosition,parseQuery,parseSighting } from './validation.ts';
import { noticeLimits,LimitError } from './limits.ts';

import { withPhotoProcessing,PhotoError,assertPhotoActive } from '../photos/processor.ts';
import { photoSubmission } from '../photos/upload.ts';
import { publishPhoto,replacePhoto } from '../photos/files.ts';

const headers=()=>new Headers({'Cache-Control':'no-store','Vary':'Cookie'});
class NoticeOriginError extends Error {}
export function noticeFailure(error:unknown) {
  const responseHeaders=headers();
  if(error instanceof SightingDestinationError)return Response.json({error:'El caso ya no está disponible para vincular un avistamiento. Conserva los campos y revisa su ficha.'},{status:409,headers:responseHeaders});
  if(error instanceof CaseAccessError)return Response.json({error:'Aviso no disponible para esta cuenta.'},{status:404,headers:responseHeaders});
  if(error instanceof CaseConflictError)return Response.json({error:'El aviso ha cambiado desde que lo abriste. Tus cambios no se han guardado. Conserva el texto y vuelve a abrir el aviso para revisar la versión actual.'},{status:409,headers:responseHeaders});
  if(error instanceof DOMException&&error.name==='AbortError')return Response.json({error:'La solicitud se ha cancelado.'},{status:400,headers:responseHeaders});
  if(error instanceof PhotoError){if(error.status===503)responseHeaders.set('Retry-After','1');return Response.json({error:error.message,fields:{photo:error.message}},{status:error.status,headers:responseHeaders});}
  if (error instanceof NoticeValidationError) return Response.json({error:error.message,fields:error.fields},{status:400,headers:responseHeaders});
  if (error instanceof NoticeOriginError) return Response.json({error:'Esta solicitud no procede del origen permitido.'},{status:403,headers:responseHeaders});
  if (error instanceof AccessError) return Response.json({error:error.status===401 ? 'Inicia sesión para gestionar un caso.' : 'Tu cuenta no está activa.'},{status:error.status,headers:responseHeaders});
  if (error instanceof LimitError) {responseHeaders.set('Retry-After',String(error.retryAfter));return Response.json({error:error.message},{status:429,headers:responseHeaders});}
  return Response.json({error:'No se pudo completar la solicitud. Vuelve a intentarlo.'},{status:503,headers:responseHeaders});
}
export async function readNoticeJson(request:Request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') throw new NoticeValidationError({form:'Envía los datos del formulario en formato JSON.'});
  const reader=request.body?.getReader();
  if (!reader) throw new NoticeValidationError({form:'Faltan los datos del formulario.'});
  let length=0;const chunks:Uint8Array[]=[];
  try {
    while (true) {const part=await reader.read();if(part.done)break;length+=part.value.length;if(length>24576){await reader.cancel();throw new NoticeValidationError({form:'El formulario supera el tamaño permitido.'});}chunks.push(part.value);}
    const bytes=new Uint8Array(length);let offset=0;for(const part of chunks){bytes.set(part,offset);offset+=part.length;}
    try {return JSON.parse(new TextDecoder().decode(bytes)) as unknown;} catch {throw new NoticeValidationError({form:'No se han podido leer los datos del formulario.'});}
  } finally {reader.releaseLock();}
}
const json=readNoticeJson;
export function noticeHttp(pool:Pool,auth:RastroAuth|(()=>RastroAuth),limit=noticeLimits(),scope:'losses'|'cases'|'sightings'='losses') {
  const onlyKind=scope==='losses'?'loss':undefined;
  const store=caseStore(pool,onlyKind,scope==='sightings'?'sighting':'case');
  const parse:(value:unknown)=>NoticeInput=scope==='losses'?(value:unknown)=>({...parseLoss(value),kind:'loss' as const}):scope==='sightings'?parseSighting:parseCase;
  const create=(actor:string,input:NoticeInput,signal?:AbortSignal)=>input.kind==='sighting'?store.createSighting(actor,input,undefined,signal):store.create(actor,input,undefined,signal);
  async function active(request:Request,responseHeaders:Headers,checkOrigin=true) {
    if(checkOrigin && request.headers.get('origin')!=='http://localhost:3000') throw new NoticeOriginError();
    const result=await authAccess(pool,typeof auth==='function'?auth():auth).resolve(request.headers);
    for(const cookie of result.headers.getSetCookie()) responseHeaders.append('set-cookie',cookie);
    if(result.state!=='active') throw new AccessError(result.state==='anonymous'?401:403);
    return result.account;
  }
  return {
    async own(request:Request,id:string) {
      try {
        const responseHeaders=headers(),account=await active(request,responseHeaders,false);
        limit('preview',account.id);
        if(!isNoticeId(id))throw new CaseAccessError();
        const own=await store.readOwn(account.id,id);
        // Vista privada tratada para el autor, también cuando el aviso está oculto.
        // La ruta pública de imágenes mantiene su comprobación de visibilidad.
        if(new URL(request.url).searchParams.get('view')==='photo'){
          const response=await photoResponse(pool,id,request.method==='HEAD',onlyKind,account.id);
          for(const cookie of responseHeaders.getSetCookie())response.headers.append('set-cookie',cookie);
          return response;
        }
        const actions=scope==='sightings'?{revisions:own.revisions}:{state:own.state,revisions:own.revisions};
        return Response.json(new URL(request.url).searchParams.get('view')==='actions'?actions:own,{headers:responseHeaders});
      }catch(error){return noticeFailure(error);}
    },
    async update(request:Request,id:string,close=false) {
      try {
        const responseHeaders=headers(),account=await active(request,responseHeaders);
        limit('publish',account.id);
        if(!isNoticeId(id))throw new CaseAccessError();
        // Rechazar autoría/tipo antes de recibir o tratar archivos; se revalidan
        // dentro de replace, junto con ambas revisiones y la cuenta activa.
        if(!close)await store.readOwn(account.id,id);
        const parseEdit=(value:unknown)=>{
          if(!isRecord(value)||Object.keys(value).some(key=>!['revisions',...(close?[]:['input','photoAction'])].includes(key)))throw new NoticeValidationError({form:'La solicitud contiene campos no admitidos.'});
          const expected=parseRevisions(value.revisions);
          if(close)return {expected};
          const action=value.photoAction===undefined?'keep':value.photoAction;
          if(!['keep','replace','remove'].includes(action as string))throw new NoticeValidationError({photo:'Selecciona conservar, sustituir o retirar la fotografía.'});
          return {expected,input:parseLoss(value.input),action};
        };
        if(!close&&request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data')){
          await withPhotoProcessing(async process=>{
            const {input:edit,photo}=await photoSubmission(request,parseEdit);
            if((edit.action==='replace')!==!!photo)throw new NoticeValidationError({photo:'La fotografía debe acompañar únicamente a la opción de sustituir.'});
            const treated=photo?await process(photo):null;
            assertPhotoActive(request.signal);
            if(treated)await replacePhoto(pool,account.id,id,edit.expected,edit.input!,treated,onlyKind,scope==='sightings'?'sighting':'case',request.signal);
            else await store.replace(account.id,id,edit.expected,edit.input!,edit.action==='remove'?null:undefined,request.signal);
          },request.signal);
        }else{
          const edit=parseEdit(await json(request));
          if(close)await store.close(account.id,id,edit.expected,request.signal);
          else{
            if(edit.action==='replace')throw new NoticeValidationError({photo:'Selecciona la nueva fotografía antes de guardar.'});
            await store.replace(account.id,id,edit.expected,edit.input!,edit.action==='remove'?null:undefined,request.signal);
          }
        }
        return Response.json({id},{headers:responseHeaders});
      }catch(error){return noticeFailure(error);}
    },
    async publish(request:Request) {
      try {
        const responseHeaders=headers(),account=await active(request,responseHeaders);
        limit('publish',account.id);
        const id=request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data')
          ?await withPhotoProcessing(async process=>{
            const {input,photo}=await photoSubmission(request,parse);
            const treated=photo?await process(photo):null;
            // Frontera de guardado: no iniciar escrituras tras una cancelación.
            // Una vez iniciada esa fase se conserva la política de COMMIT incierto.
            assertPhotoActive(request.signal);
            return treated?publishPhoto(pool,account.id,input,treated,request.signal):create(account.id,input,request.signal);
          },request.signal)
          :await create(account.id,parse(await json(request)),request.signal);
        return Response.json({id},{status:201,headers:responseHeaders});
      } catch(error) {return noticeFailure(error);}
    },
    async preview(request:Request) {
      try {
        const responseHeaders=headers(),account=await active(request,responseHeaders);
        limit('preview',account.id);
        const value=await json(request);
        if (!isRecord(value)||Object.keys(value).some(key=>key!=='position')) throw new NoticeValidationError({position:'Selecciona un punto válido.'});
        const position=parsePosition(value.position);
        const zone=await store.previewLocation(position);
        return Response.json(zone,{headers:responseHeaders});
      } catch(error) {return noticeFailure(error);}
    },
    async list(request:Request) {
      try {const query=parseQuery(new URL(request.url),scope==='cases');return Response.json(await store.listPublic(query.page,query.origin,query.radius,query.filters),{headers:headers()});}
      catch(error) {return noticeFailure(error);}
    },
    async linked(request:Request,id:string) {
      try {
        if(!isNoticeId(id))throw new CaseAccessError();
        const destination=await store.readPublic(id);
        if(!destination || destination.case_kind==='sighting')throw new CaseAccessError();
        const url=new URL(request.url);
        if([...url.searchParams.keys()].some(key=>key!=='page'))throw new NoticeValidationError({form:'Filtro no admitido.'});
        const {page}=parseQuery(url);
        return Response.json(await store.linkedSightings(id,page),{headers:headers()});
      }catch(error){return noticeFailure(error);}
    },
    async image(request:Request,id:string) {
      try {
        if(!isNoticeId(id))return new Response(null,{status:404,headers:headers()});
        return await photoResponse(pool,id,request.method==='HEAD',onlyKind);
      }catch(error){return noticeFailure(error);}
    },
    async detail(id:string) {
      try {if(!isNoticeId(id))return Response.json({error:'Aviso no disponible.'},{status:404,headers:headers()});
        const notice=await store.readPublic(id);return notice?Response.json(notice,{headers:headers()}):Response.json({error:'Aviso no disponible.'},{status:404,headers:headers()});}
      catch(error){return noticeFailure(error);}
    },
  };
}
