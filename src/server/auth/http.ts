import 'server-only';
import { toNextJsHandler } from 'better-auth/next-js';
import type { Pool } from 'pg';
import type { RastroAuth } from './auth.ts';
import { AccessError,authAccess } from './access.ts';
const privateHeaders = () => new Headers({'Cache-Control':'no-store','Vary':'Cookie'});
function copyCookies(from: Headers,to: Headers) { for (const cookie of from.getSetCookie()) to.append('set-cookie',cookie); }

export function authHttp(pool: Pool,auth: RastroAuth,googleConfigured: boolean) {
  const handler=toNextJsHandler(auth),access=authAccess(pool,auth);
  return {
    async sessionStatus(request: Request) {
      const headers=privateHeaders();
      try {
        const result=await access.resolve(request.headers);
        copyCookies(result.headers,headers);
        return Response.json({state:result.state,...(result.state === 'active' ? {alias:result.account.alias} : {}),googleConfigured},{headers});
      } catch (error) {
        if (error instanceof AccessError) return Response.json({state:'anonymous',googleConfigured},{headers});
        return Response.json({error:'No se pudo comprobar la sesión.'},{status:503,headers});
      }
    },
    async auth(request: Request) {
      const path=new URL(request.url).pathname;
      const allowed=request.method === 'GET' && path === '/api/auth/callback/google'
        || request.method === 'POST' && ['/api/auth/sign-in/social','/api/auth/sign-out'].includes(path);
      if (!allowed) return Response.json({error:'No disponible.'},{status:404,headers:privateHeaders()});
      if (request.method === 'POST' && request.headers.get('origin') !== 'http://localhost:3000') return Response.json({error:'Origen no permitido.'},{status:403,headers:privateHeaders()});
      if (path === '/api/auth/sign-in/social') {
        if (!googleConfigured) return Response.json({error:'El acceso con Google no está disponible ahora.'},{status:503,headers:privateHeaders()});
        let body;
        try { body=await request.clone().json(); } catch { return Response.json({error:'Solicitud inválida.'},{status:400}); }
        if (!body || body.provider !== 'google' || body.idToken !== undefined
          || body.callbackURL !== '/' || body.errorCallbackURL !== '/?auth=failed'
          || Object.keys(body).some(k=>!['provider','callbackURL','errorCallbackURL'].includes(k))) {
          return Response.json({error:'Solicitud inválida.'},{status:400,headers:privateHeaders()});
        }
      }
      try {
        const response=await (request.method === 'GET' ? handler.GET(request) : handler.POST(request));
        if (path === '/api/auth/sign-out' && response.ok) {
          // Better Auth puede devolver éxito aunque falle DELETE. Comprobar la cookie
          // original contra servidor antes de enviar éxito o las cookies de borrado.
          const remaining=await auth.api.getSession({headers:request.headers,query:{disableRefresh:true,disableCookieCache:true}});
          if (remaining) throw new Error('La sesión sigue vigente.');
        }
        response.headers.set('Cache-Control','no-store');
        return response;
      } catch { return Response.json({error:'No se pudo completar la solicitud.'},{status:503,headers:privateHeaders()}); }
    },
  };
}
