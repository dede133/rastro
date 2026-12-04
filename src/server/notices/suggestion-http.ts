import 'server-only';
import type { Pool } from 'pg';
import type { RastroAuth } from '../auth/auth.ts';
import { authAccess,AccessError } from '../auth/access.ts';
import { suggestionReadStore } from '../model/suggestion-reads.ts';
import { CaseAccessError } from '../model/cases.ts';
import { noticeFailure,readNoticeJson } from './http.ts';
import { suggestionRatingStore,parseRating,RatingConflictError } from '../model/suggestion-ratings.ts';
import { noticeLimits } from './limits.ts';
import { isNoticeId,NoticeValidationError } from './validation.ts';

export function suggestionHttp(pool:Pool,auth:RastroAuth|(()=>RastroAuth),limit=noticeLimits()){
  const store=suggestionReadStore(pool);
  async function read(request:Request,kind:'suggestions'|'suggestion'|'notifications'|'notification',caseId?:string,id?:string){
    try{
      const session=await authAccess(pool,typeof auth==='function'?auth():auth).resolve(request.headers);
      if(session.state!=='active')throw new AccessError(session.state==='anonymous'?401:403);
      limit('preview',session.account.id);
      if((caseId!==undefined&&!isNoticeId(caseId))||(id!==undefined&&!isNoticeId(id)))throw new CaseAccessError();
      const url=new URL(request.url),list=kind==='suggestions'||kind==='notifications';
      const allowed=list?kind==='suggestions'?['page','view']:['page']:[];
      if([...url.searchParams.keys()].some(k=>!allowed.includes(k)||url.searchParams.getAll(k).length!==1))throw new NoticeValidationError({form:'Parámetros de consulta no válidos.'});
      const rawPage=url.searchParams.get('page')??'1',page=Number(rawPage),view=url.searchParams.get('view')??'current';
      if(!/^[1-9]\d{0,4}$/.test(rawPage)||page>10000||!['current','history'].includes(view))throw new NoticeValidationError({form:'Página o vista no válida.'});
      const actor=session.account.id;
      const result=kind==='suggestions'?await store.suggestions(actor,caseId!,view as 'current'|'history',page)
        :kind==='suggestion'?await store.suggestion(actor,caseId!,id!)
        :kind==='notifications'?await store.notifications(actor,page):await store.notification(actor,id!);
      const headers=new Headers({'Cache-Control':'no-store','Vary':'Cookie'});
      for(const cookie of session.headers.getSetCookie())headers.append('set-cookie',cookie);
      return Response.json(result,{headers});
    }catch(error){
      if(error instanceof AccessError)return Response.json({error:error.status===401?'Inicia sesión para consultar tus sugerencias y notificaciones.':'Tu cuenta no está activa.'},{status:error.status,headers:{'Cache-Control':'no-store','Vary':'Cookie'}});
      return noticeFailure(error);
    }
  }
  async function rate(request:Request,caseId:string,id:string){
    try{
      if(request.headers.get('origin')!=='http://localhost:3000')return Response.json({error:'Esta solicitud no procede del origen permitido.'},{status:403,headers:{'Cache-Control':'no-store','Vary':'Cookie'}});
      const session=await authAccess(pool,typeof auth==='function'?auth():auth).resolve(request.headers);
      if(session.state!=='active')throw new AccessError(session.state==='anonymous'?401:403);
      limit('publish',session.account.id);
      if(!isNoticeId(caseId)||!isNoticeId(id))throw new CaseAccessError();
      if(new URL(request.url).search)throw new NoticeValidationError({form:'Parámetros de consulta no válidos.'});
      const input=parseRating(await readNoticeJson(request));
      const result=await suggestionRatingStore(pool).save(session.account.id,caseId,id,input,request.signal);
      const headers=new Headers({'Cache-Control':'no-store','Vary':'Cookie'});
      for(const cookie of session.headers.getSetCookie())headers.append('set-cookie',cookie);
      return Response.json(result,{headers});
    }catch(error){
      if(error instanceof RatingConflictError)return Response.json({error:'La sugerencia ha cambiado o ya no está vigente. Consulta la información actual antes de volver a valorar.'},{status:409,headers:{'Cache-Control':'no-store','Vary':'Cookie'}});
      return noticeFailure(error);
    }
  }
  return {read,rate};
}
