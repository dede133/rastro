import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { publicRequestGate } from '../src/server/notices/public-limit.ts';

const {values}=parseArgs({options:{dev:{type:'boolean',default:false},hostname:{type:'string',default:'127.0.0.1'},port:{type:'string',default:'3000'}}});
process.env.NODE_ENV??=values.dev?'development':'production';
const port=Number(values.port);
if(!Number.isSafeInteger(port)||port<1||port>65535)throw new Error('Puerto HTTP inválido.');
const {default:next}=await import('next');
// Cargar .env como Next antes de construir las cuotas (Compose ya inyecta su entorno).
const {default:envConfig}=await import('@next/env');
envConfig.loadEnvConfig(process.cwd(),values.dev);
const gate=publicRequestGate();
let handle;
const server=createServer((request,response)=>{
  if(!gate(request,response))return;
  Promise.resolve(handle(request,response)).catch(()=>{
    if(!response.headersSent){response.writeHead(503,{'Cache-Control':'no-store'});response.end('No se pudo completar la solicitud. Vuelve a intentarlo.');}
    else response.destroy();
  });
});
const app=next({dev:values.dev,hostname:values.hostname,port,httpServer:server});
handle=app.getRequestHandler();
await app.prepare();
server.listen(port,values.hostname,()=>console.log('Rastro: entrada HTTP disponible en el puerto '+port+'.'));
