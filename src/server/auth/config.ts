import 'server-only';
import { randomBytes } from 'node:crypto';
export const SESSION_SECONDS = 7*24*60*60;
export const SESSION_UPDATE_SECONDS = 24*60*60;
export function neutralAlias() { return `Rastro-${randomBytes(6).toString('hex')}`; }
export function authEnvironment(env: Record<string,string|undefined> = process.env) {
  const url = env.BETTER_AUTH_URL ?? 'http://localhost:3000';
  if (url !== 'http://localhost:3000') throw new Error('RAS-003 requiere BETTER_AUTH_URL=http://localhost:3000.');
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error('Falta un BETTER_AUTH_SECRET de al menos 32 caracteres.');
  const clientId=env.GOOGLE_CLIENT_ID?.trim(),clientSecret=env.GOOGLE_CLIENT_SECRET?.trim();
  return {url,secret,clientId,clientSecret,googleConfigured:Boolean(clientId && clientSecret)};
}
