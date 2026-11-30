import { SessionControls } from './session-controls';
export default function Home() {
  return (
    <main>
      <p className="eyebrow">Proyecto de fin de máster</p>
      <h1>Rastro</h1>
      <p>Una plataforma para ayudar a localizar animales perdidos, encontrados y avistados.</p>
      <p className="status">Aplicación en desarrollo.</p>
      <SessionControls />
    </main>
  );
}
