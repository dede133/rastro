// Núcleo sin dependencias de Next: lo usa también la entrada HTTP de Node.

export class LimitError extends Error {
  readonly retryAfter:number;
  constructor(retryAfter:number) { super('Has realizado demasiadas solicitudes. Espera un momento y vuelve a intentarlo.');this.retryAfter=retryAfter; }
}
// Límite del piloto de un proceso. No confiar en cabeceras de IP aportadas por el cliente.
export function createNoticeLimits(env:Record<string,string|undefined>=process.env,now=()=>Date.now()) {
  const entries=new Map<string,{count:number;until:number}>();
  const number=(key:string,fallback:number)=>{const value=Number(env[key] ?? fallback);if (!Number.isSafeInteger(value)||value<1) throw new Error('Configuración de límites inválida.');return value;};
  const window=number('RASTRO_RATE_WINDOW_SECONDS',60)*1000;
  const budgets={publish:number('RASTRO_PUBLISH_LIMIT',5),preview:number('RASTRO_PREVIEW_LIMIT',60),public:number('RASTRO_PUBLIC_LIMIT',120)};
  return (action:keyof typeof budgets,identity:string)=>{
    const time=now();
    for (const [key,value] of entries) if (value.until<=time) entries.delete(key);
    const key=action+':'+identity;
    let value=entries.get(key);
    if (!value) { if (entries.size>=4096) throw new LimitError(Math.ceil(window/1000)); value={count:0,until:time+window};entries.set(key,value); }
    if (value.count>=budgets[action]) throw new LimitError(Math.max(1,Math.ceil((value.until-time)/1000)));
    value.count++;
  };
}
const state=globalThis as typeof globalThis & {rastroNoticeLimits?:ReturnType<typeof createNoticeLimits>};
export function noticeLimits() { return state.rastroNoticeLimits ??=createNoticeLimits(); }
