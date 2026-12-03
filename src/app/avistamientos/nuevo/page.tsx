import { CaseForm } from '../../case-form';
import { SessionControls } from '../../session-controls';
import { caseStore } from '../../../server/model/cases.ts';
import { getDatabase } from '../../../server/db.ts';
import { isNoticeId } from '../../../server/notices/validation.ts';
import { caseLabel } from '../../../shared/cases.ts';
import Link from 'next/link';
export const dynamic='force-dynamic';

export default async function NewSightingPage({searchParams}:{searchParams:Promise<{caso?:string}>}) {
  const {caso}=await searchParams;
  let linkedCase;
  if(caso!==undefined){
    if(!isNoticeId(caso))return <Unavailable/>;
    let destination;
    try{destination=await caseStore(getDatabase()).readPublic(caso);}catch{return <main id="main" className="form-shell"><h1>No se pudo cargar el caso</h1><p>Vuelve a intentarlo en unos instantes.</p><Link href={'/avistamientos/nuevo?caso='+caso}>Reintentar</Link></main>;}
    if(!destination || destination.case_kind==='sighting' || destination.state!=='active')return <Unavailable/>;
    linkedCase={id:destination.id,label:caseLabel(destination.case_kind)+' · '+destination.species};
  }
  return <main id="main" className="form-shell"><h1>Publicar un avistamiento</h1><p>Indica dónde y cuándo viste al animal. Puedes expresar lo que desconoces y añadir una fotografía opcional.</p><SessionControls/><CaseForm key={linkedCase?.id??'independent'} caseKind="sighting" linkedCase={linkedCase}/></main>;
}
function Unavailable(){return <main id="main" className="form-shell"><h1>Caso no disponible</h1><p>No se puede vincular un nuevo avistamiento a este destino.</p><Link href="/">Volver al listado</Link><p><Link href="/avistamientos/nuevo">Publicar un avistamiento independiente</Link></p></main>;}
