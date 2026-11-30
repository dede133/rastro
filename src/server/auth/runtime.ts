import 'server-only';
import { getDatabase } from '../db.ts';
import { getAuth } from './auth.ts';
import { authEnvironment } from './config.ts';
import { authHttp } from './http.ts';
export function getAuthHttp() { return authHttp(getDatabase(),getAuth(),authEnvironment().googleConfigured); }
export function authUnavailable() {
  return Response.json({error:'El acceso no está disponible ahora.'},{status:503,headers:{'Cache-Control':'no-store'}});
}
