import 'server-only';

// Clave web de MapTiler, pública y restringida por origen. Nunca publicar otras variables.
// El navegador solicita los recursos directamente al proveedor, sin proxy ni caché servidor.
export function mapConfig(env:Record<string,string|undefined>=process.env) {
  const key=env.MAPTILER_API_KEY?.trim();
  if(!key)return {configured:false as const};
  const style=new URL('https://api.maptiler.com/maps/streets-v4/style.json');
  style.searchParams.set('key',key);
  return {configured:true as const,styleUrl:style.toString()};
}
