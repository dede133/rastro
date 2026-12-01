import Link from 'next/link';
import { publicPhoto } from '../../../server/photos/files.ts';
import { LossPhoto } from '../../loss-photo';
import { notFound } from 'next/navigation';
import { getDatabase } from '../../../server/db.ts';
import { lossStore } from '../../../server/model/losses.ts';
import { isNoticeId } from '../../../server/notices/validation.ts';
import { eventLabel } from '../../../shared/losses.ts';
import { MapView } from '../../map-view';
export const dynamic='force-dynamic';
export default async function LossDetail({params}:{params:Promise<{id:string}>}) {
  const {id}=await params;if(!isNoticeId(id))notFound();
  let notice;
  try{notice=await lossStore(getDatabase()).readPublic(id);}catch{return <main id="main" className="form-shell"><h1>No se pudo cargar el aviso</h1><p>Vuelve a intentarlo en unos instantes.</p><Link href={'/avisos/'+id}>Reintentar</Link></main>;}
  if(!notice)notFound();
  let photo,photoFailed=false;try{photo=await publicPhoto(getDatabase(),id);}catch{photoFailed=true;}
  return <main id="main" className="form-shell"><Link href="/">Volver a las pérdidas</Link><h1>Pérdida · {notice.species}</h1><p className="case-status">{notice.state==='active'?'Caso activo':'Caso cerrado'}</p>
    {photo&&<LossPhoto id={id} width={photo.width} height={photo.height} species={notice.species}/>}
    {photoFailed&&<p role="status">No se pudo cargar la fotografía. Vuelve a consultar la ficha en unos instantes.</p>}
    <p className="detail-description">{notice.description}</p><dl className="notice-facts"><dt>Momento de la pérdida</dt><dd>{eventLabel(notice.event_source)}</dd><dt>Publicado por</dt><dd>{notice.author_alias}</dd><dt>Fecha de publicación</dt><dd><time dateTime={notice.published_at}>{new Intl.DateTimeFormat('es-ES',{dateStyle:'long',timeStyle:'short',timeZone:'Europe/Madrid'}).format(new Date(notice.published_at))} · Europe/Madrid</time></dd></dl>
    <h2>Zona aproximada</h2><p>Esta zona de 500 × 500 m protege la ubicación precisa. El punto del mapa indica su centro, no el lugar exacto de la pérdida.</p><MapView zones={[notice]}/>
  </main>;
}
