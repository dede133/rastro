'use client';
import { useEffect,useRef,useState } from 'react';
type Session = {state:'anonymous'|'active'|'suspended';alias?:string;googleConfigured:boolean};
async function readSession(signal?: AbortSignal): Promise<Session> {
  const response=await fetch('/api/session',{cache:'no-store',signal});
  if (!response.ok) throw new Error();
  return response.json();
}
export function SessionControls() {
  const [session,setSession]=useState<Session|null>(null);
  const [busy,setBusy]=useState(true),[error,setError]=useState('');
  const sequence=useRef(0),operation=useRef(false);
  async function refresh() {
    if (operation.current) return;
    const current=++sequence.current;
    setError('');setBusy(true);
    try {
      const data=await readSession();
      if (current === sequence.current) setSession(data);
    } catch { if (current === sequence.current) setError('No se pudo comprobar la sesión. Vuelve a intentarlo.'); }
    finally { if (current === sequence.current) setBusy(false); }
  }
  useEffect(()=>{
    const current=++sequence.current;
    const controller=new AbortController();
    void readSession(controller.signal).then(data=>{
      if (current !== sequence.current || controller.signal.aborted) return;
      setSession(data);
      if (new URLSearchParams(window.location.search).get('auth') === 'failed') setError('No se completó el acceso con Google. Vuelve a intentarlo.');
    }).catch(()=>{ if (current === sequence.current && !controller.signal.aborted) setError('No se pudo comprobar la sesión. Vuelve a intentarlo.'); })
      .finally(()=>{ if (current === sequence.current && !controller.signal.aborted) setBusy(false); });
    const listener=()=>{ if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange',listener);
    return ()=>{ controller.abort();document.removeEventListener('visibilitychange',listener); };
  },[]);
  async function signIn() {
    if (operation.current) return;
    operation.current=true;const current=++sequence.current;
    setBusy(true);setError('');
    try {
      const response=await fetch('/api/auth/sign-in/social',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({provider:'google',callbackURL:'/',errorCallbackURL:'/?auth=failed'})});
      if (!response.ok) throw new Error();
      const data=await response.json();
      if (typeof data.url !== 'string' || new URL(data.url).origin !== 'https://accounts.google.com') throw new Error();
      window.location.assign(data.url);
    } catch {
      operation.current=false;
      if (current === sequence.current) { setError('No se pudo iniciar el acceso con Google. Vuelve a intentarlo.');setBusy(false); }
    }
  }
  async function signOut() {
    if (operation.current) return;
    operation.current=true;const current=++sequence.current;
    setBusy(true);setError('');
    try {
      const response=await fetch('/api/auth/sign-out',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      if (!response.ok) throw new Error();
      if (current === sequence.current) setSession({state:'anonymous',googleConfigured:session?.googleConfigured ?? false});
      const data=await readSession();
      if (current === sequence.current) setSession(data);
    } catch { if (current === sequence.current) setError('No se pudo completar la comprobación del cierre. Vuelve a intentarlo.'); }
    finally { operation.current=false;if (current === sequence.current) setBusy(false); }
  }
  return <section className="session" aria-labelledby="session-heading" aria-busy={busy}>
    <h2 id="session-heading">Tu cuenta</h2>
    <p role="status">{!session ? (busy ? 'Comprobando sesión…' : 'Estado de sesión no disponible.') : session.state === 'active' ? `Sesión iniciada como ${session.alias}.`
      : session.state === 'suspended' ? 'Esta cuenta no está activa. Solo puedes acceder a la información pública.' : 'No has iniciado sesión.'}</p>
    {session && session.state !== 'active' && !session.googleConfigured && <p>El acceso con Google no está disponible ahora.</p>}
    {error && <p className="session-error" role="alert">{error}</p>}
    {session?.state === 'active' || session?.state === 'suspended'
      ? <button type="button" disabled={busy} onClick={signOut}>{busy ? 'Espera…' : 'Cerrar sesión'}</button>
      : <button type="button" disabled={busy || !session?.googleConfigured} onClick={signIn}>{busy ? 'Espera…' : 'Continuar con Google'}</button>}
    {error && <button type="button" className="secondary" disabled={busy} onClick={refresh}>Reintentar</button>}
  </section>;
}
