import { isIP } from 'node:net';
import type { IncomingMessage,ServerResponse } from 'node:http';
import { createNoticeLimits,LimitError } from './limits.ts';

// Solo el par TCP observado por Node. Ninguna cabecera del cliente identifica el origen.
export function peerOrigin(address:string|undefined) {
  if(!address||!isIP(address))return null;
  return address.toLowerCase().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/,'$1');
}
export function publicRequestGate(limit=createNoticeLimits()) {
  return (request:IncomingMessage,response:ServerResponse) => {
    let path;
    try {path=decodeURIComponent(new URL(request.url??'/','http://rastro.invalid').pathname).replace(/\/+/g,'/');}
    catch {response.writeHead(400,{'Cache-Control':'no-store'});response.end();return false;}
    const detail=/^\/avisos(?:\/|$)/.test(path);
    // La creación vinculada lee el caso antes de comprobar la sesión.
    // El editor comparte este presupuesto; cubre HTML/RSC y sus parámetros.
    const sightingPage=/^\/avistamientos\/(?:nuevo|[^/]+\/editar)\/?$/.test(path);
    const query=/^\/api\/(?:losses|cases|sightings)(?:\/|$)/.test(path)&&(request.method==='GET'||request.method==='HEAD');
    if(!detail&&!sightingPage&&!query)return true;
    const origin=peerOrigin(request.socket.remoteAddress);
    if(!origin){response.writeHead(503,{'Cache-Control':'no-store'});response.end('No se pudo identificar la conexión. Vuelve a intentarlo.');return false;}
    try {limit('public',origin);return true;}
    catch(error) {
      if(!(error instanceof LimitError))throw error;
      const message=`Has realizado demasiadas consultas. Espera ${error.retryAfter} segundos antes de volver a intentarlo.`;
      const html=detail||sightingPage;
      response.writeHead(429,{'Retry-After':String(error.retryAfter),'Cache-Control':'no-store','Content-Type':html?'text/html; charset=utf-8':'application/json; charset=utf-8'});
      response.end(request.method==='HEAD'?undefined:html
        ?`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Espera antes de consultar · Rastro</title><main><h1>Espera antes de consultar</h1><p>${message}</p><a href="/">Volver al listado</a></main></html>`
        :JSON.stringify({error:message}));
      return false;
    }
  };
}
