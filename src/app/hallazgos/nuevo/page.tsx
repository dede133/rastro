import { CaseForm } from '../../case-form';
import { SessionControls } from '../../session-controls';
export default function NewFindingPage(){return <main id="main" className="form-shell"><h1>Publicar un hallazgo</h1><p>Un hallazgo informa de un animal encontrado o recogido cuyo responsable desconoces. Si solo lo has visto, se trata de un avistamiento; puedes publicarlo desde «Publicar avistamiento».</p><p>Indica dónde y cuándo lo encontraste, sin publicar su lugar de alojamiento actual. Puedes añadir una fotografía; es opcional.</p><SessionControls /><CaseForm caseKind="finding"/></main>;}
