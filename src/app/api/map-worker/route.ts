import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
export const runtime='nodejs';
export async function GET() {
  try {
    const script=await readFile(join(process.cwd(),'node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs'));
    return new Response(script.toString('utf8'),{headers:{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'public, max-age=3600'}});
  }catch{return Response.json({error:'El mapa no está disponible.'},{status:503});}
}
