import { LinkedSightings } from '../../linked-sightings';
import { ShareNotice } from '../../share-notice';
import Link from 'next/link';
import { OwnCaseControls } from '../../own-case-controls';
import { publicPhoto } from '../../../server/photos/files.ts';
import { LossPhoto } from '../../loss-photo';
import { notFound } from 'next/navigation';
import { getDatabase } from '../../../server/db.ts';
import { caseStore } from '../../../server/model/cases.ts';
import { isNoticeId } from '../../../server/notices/validation.ts';
import { eventLabel,caseLabel } from '../../../shared/cases.ts';
import { MapView } from '../../map-view';
export const dynamic='force-dynamic';
export default async function LossDetail({params}:{params:Promise<{id:string}>}) {
  const {id}=await params;if(!isNoticeId(id))notFound();
  let notice;
  try{notice=await caseStore(getDatabase()).readPublic(id);}catch{return <main id="main" className="form-shell"><h1>No se pudo cargar el aviso</h1><p>Vuelve a intentarlo en unos instantes.</p><Link href={'/avisos/'+id}>Reintentar</Link></main>;}
  if(!notice)notFound();
  let photo,photoFailed=false;try{photo=await publicPhoto(getDatabase(),id);}catch{photoFailed=true;}
  return <main id="main" className="form-shell"><Link href="/">Volver al listado</Link><h1><span className={'case-type '+notice.case_kind}>{caseLabel(notice.case_kind)}</span> · {notice.species}</h1>{notice.case_kind!=='sighting'&&<p className="case-status">{notice.state==='active'?'Caso activo':'Caso cerrado'}</p>}
    {notice.case_kind==='sighting'&&<p>Este avistamiento no implica haber recogido al animal ni confirma su identidad. {notice.linked_case_id?<Link href={'/avisos/'+notice.linked_case_id}>Consultar el caso vinculado{notice.linked_case_state==='closed'?' (cerrado)':''}</Link>:'Sin caso vinculado disponible públicamente.'}</p>}
    {photo&&<LossPhoto id={id} width={photo.width} height={photo.height} species={notice.species}/>}
    {photoFailed&&<p role="status">No se pudo cargar la fotografía. Vuelve a consultar la ficha en unos instantes.</p>}
    <p className="detail-description">{notice.description}</p><dl className="notice-facts"><dt>Momento {notice.case_kind==='sighting'?'de la observación':notice.case_kind==='finding'?'del hallazgo':'de la pérdida'}</dt><dd>{eventLabel(notice.event_source)}</dd><dt>Publicado por</dt><dd>{notice.author_alias}</dd><dt>Fecha de publicación</dt><dd><time dateTime={notice.published_at}>{new Intl.DateTimeFormat('es-ES',{dateStyle:'long',timeStyle:'short',timeZone:'Europe/Madrid'}).format(new Date(notice.published_at))} · Europe/Madrid</time></dd></dl>
    <ShareNotice id={id}/>
    <OwnCaseControls key={id} id={id} sighting={notice.case_kind==='sighting'}/>
    <h2>Zona aproximada</h2><p>Esta zona de 500 × 500 m protege la ubicación precisa. El punto del mapa indica su centro, no el lugar exacto {notice.case_kind==='sighting'?'de la observación':notice.case_kind==='finding'?'del hallazgo':'de la pérdida'}.</p><MapView zones={[notice]}/>
    {notice.case_kind!=='sighting'&&<>{notice.state==='active'&&<Link className="primary-link" href={'/avistamientos/nuevo?caso='+id}>Añadir avistamiento a este caso</Link>}<LinkedSightings id={id}/></>}
  </main>;
}
