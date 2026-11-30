import { SessionControls } from './session-controls';
import { LossBrowser } from './loss-browser';
export default function Home() {
  return (
    <main id="main" className="app-shell">
      <LossBrowser />
      <SessionControls />
    </main>
  );
}
