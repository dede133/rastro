import 'server-only';
import type { Pool,PoolClient } from 'pg';
import { AccessError } from '../auth/access.ts';
import { CaseAccessError } from './cases.ts';
import type { SuggestionContext,SuggestionItem,NotificationItem } from '../../shared/suggestions.ts';

type Row={id:string;available:boolean;current:boolean;aligned:boolean;reasons:Record<string,boolean>;
  evaluation:SuggestionItem['evaluation'];rating:SuggestionItem['rating']|null;
  distanceMetres:number|null;related:SuggestionItem['related']|null;case:SuggestionContext};
// Los aliases son propios, nunca entrada del cliente. La proyección y todas las
// comprobaciones comparten una sentencia/instantánea, sin bloquear escrituras.
const joins=`JOIN notice l ON l.id=s.loss_id JOIN animal_case lc ON lc.notice_id=l.id AND lc.kind='loss'
  JOIN notice c ON c.id=s.candidate_id LEFT JOIN animal_case cc ON cc.notice_id=c.id
  JOIN notice other ON other.id=CASE WHEN o.id=l.id THEN c.id ELSE l.id END
  LEFT JOIN animal_case other_case ON other_case.notice_id=other.id
  LEFT JOIN notice_photo photo ON photo.notice_id=other.id
  LEFT JOIN suggestion_rating rating ON rating.suggestion_id=s.id AND rating.case_id=o.id AND rating.author_id=$1`;
const permission=`(o.id=l.id OR (o.id=c.id AND cc.kind='finding'))
  AND (cc.kind='finding' OR c.kind='sighting')
  AND EXISTS (SELECT 1 FROM suggestion_notification recipient WHERE recipient.suggestion_id=s.id AND recipient.recipient_id=$1)`;
const available=`(l.visibility='visible' AND c.visibility='visible')`;
const aligned=`(s.loss_revision=l.public_revision AND s.candidate_revision=c.public_revision)`;
const current=`(s.valid AND ${available} AND ${aligned} AND lc.state='active' AND (cc.state='active' OR c.kind='sighting'))`;
const context=`jsonb_build_object('id',o.id,'kind',oc.kind,'species',o.species,'state',oc.state,'visible',o.visibility='visible')`;
const projection=`jsonb_build_object('id',s.id,'available',${available},'current',${current},'aligned',${aligned},
  'case',${context},
  'evaluation',CASE WHEN ${current} THEN jsonb_build_object('rulesVersion',s.rules_version,'lossRevision',s.loss_revision,'candidateRevision',s.candidate_revision) END,
  'rating',CASE WHEN ${available} AND rating.suggestion_id IS NOT NULL THEN jsonb_build_object('value',rating.value,'status',
    CASE WHEN NOT ${current} THEN 'antecedent'
      WHEN (rating.rules_version,rating.loss_revision,rating.candidate_revision)=(s.rules_version,s.loss_revision,s.candidate_revision) THEN 'current'
      ELSE 'previous' END) END,
  'reasons',CASE WHEN ${available} AND ${aligned} THEN s.reasons ELSE '{}'::jsonb END,
  'distanceMetres',CASE WHEN ${available} AND ${aligned} THEN s.distance_metres END,
  'related',CASE WHEN ${available} THEN jsonb_build_object('id',other.id,'kind',COALESCE(other_case.kind,'sighting'),
    'species',other.species,'description',other.description,'event',other.event_source,'state',other_case.state,
    'photo',CASE WHEN photo.notice_id IS NOT NULL THEN jsonb_build_object('width',photo.width,'height',photo.height) END) END)`;
function item(row:Row):SuggestionItem{
  if(!row.available)return {id:row.id,status:'unavailable',messages:['Esta relación no está disponible porque uno de los avisos está oculto.']};
  const status=row.current?'current':row.aligned?'invalid':'changed';
  const messages:string[]=[];
  if(!row.aligned)messages.push('Los datos han cambiado respecto a la revisión evaluada. Esta relación no se presenta como vigente.');
  else{
    const r=row.reasons;
    if(r.lossClosed)messages.push('El caso de pérdida está cerrado.');
    if(r.candidateClosed)messages.push('El caso de hallazgo está cerrado.');
    messages.push(r.outsideRadius?'Las zonas públicas están a más de 10 km.':'Las zonas públicas están dentro del radio de 10 km, incluido su límite.');
    messages.push(r.speciesMismatch?'Las especies indicadas son diferentes.':r.lossSpeciesUnknown||r.candidateSpeciesUnknown
      ?'La especie es desconocida en uno o ambos avisos; no se puede comprobar que coincida.':'Los avisos indican la misma especie.');
    messages.push(r.candidateBeforeLoss?'El momento del hallazgo o avistamiento termina antes del inicio de la pérdida.':r.lossTimeUnknown||r.candidateTimeUnknown
      ?'Falta el momento del hecho en uno o ambos avisos; no hay evidencia temporal suficiente.':'El momento del hallazgo o avistamiento no queda completamente antes de la pérdida.');
    if(r.lossTimeApproximate||r.candidateTimeApproximate)messages.push('Uno o ambos momentos son aproximados; revisa la amplitud del intervalo.');
    if(!row.current&&!r.lossClosed&&!r.candidateClosed&&!r.outsideRadius&&!r.speciesMismatch&&!r.candidateBeforeLoss)messages.push('La relación ya no cumple las condiciones de vigencia.');
  }
  return {id:row.id,status,messages,...(row.current&&row.evaluation?{evaluation:row.evaluation}:{}),...(row.rating?{rating:row.rating}:{}),...(row.distanceMetres===null?{}:{distanceMetres:row.distanceMetres}),...(row.related?{related:row.related}:{})};
}
function active<T>(rows:T[]):T{if(!rows.length)throw new AccessError(403);return rows[0];}

export function suggestionReadStore(pool:Pool|PoolClient){
  async function suggestions(actor:string,caseId:string,view:'current'|'history',page:number,suggestionId?:string){
    const result=await pool.query<{case:SuggestionContext|null;items:Row[]}>(`WITH own AS (
      SELECT n.* FROM notice n JOIN animal_case ac ON ac.notice_id=n.id WHERE n.id=$2 AND n.author_id=$1
    ), eligible AS (
      SELECT ${projection} data,${current} is_current,
        CASE WHEN ${available} THEN s.distance_metres END distance,
        CASE WHEN ${available} THEN c.published_at END published,c.id candidate_id,s.id
      FROM own o JOIN animal_case oc ON oc.notice_id=o.id
      JOIN suggestion s ON (s.loss_id=o.id OR s.candidate_id=o.id) ${joins}
      WHERE ${permission} AND ($3::uuid IS NULL OR s.id=$3)
    ) SELECT (SELECT ${context} FROM own o JOIN animal_case oc ON oc.notice_id=o.id) AS case,
      COALESCE((SELECT jsonb_agg(data ORDER BY distance NULLS LAST,published DESC NULLS LAST,candidate_id,id)
        FROM (SELECT * FROM eligible WHERE ($3::uuid IS NOT NULL OR is_current=$4)
          ORDER BY distance NULLS LAST,published DESC NULLS LAST,candidate_id,id LIMIT 26 OFFSET $5) limited),'[]'::jsonb) items
      FROM local_account actor WHERE actor.id=$1 AND actor.state='active'`,[actor,caseId,suggestionId??null,view==='current',(page-1)*25]);
    const row=active(result.rows);if(!row.case)throw new CaseAccessError();
    return {case:row.case,items:row.items.slice(0,25).map(item),page,hasMore:row.items.length>25};
  }
  async function notifications(actor:string,page:number,id?:string){
    const result=await pool.query<{items:{id:string;createdAt:string;data:Row}[]}>(`SELECT COALESCE((SELECT jsonb_agg(data ORDER BY created_at DESC,id)
      FROM (SELECT nn.created_at,nn.id,jsonb_build_object('id',nn.id,'createdAt',nn.created_at,'data',${projection}) data
        FROM suggestion_notification nn JOIN suggestion s ON s.id=nn.suggestion_id
        JOIN notice o ON o.id=nn.case_id AND o.author_id=$1 JOIN animal_case oc ON oc.notice_id=o.id ${joins}
        WHERE nn.recipient_id=$1 AND ${permission} AND ($2::uuid IS NULL OR nn.id=$2)
        ORDER BY nn.created_at DESC,nn.id LIMIT 26 OFFSET $3) limited),'[]'::jsonb) items
      FROM local_account actor WHERE actor.id=$1 AND actor.state='active'`,[actor,id??null,(page-1)*25]);
    const row=active(result.rows);
    const items:NotificationItem[]=row.items.slice(0,25).map(n=>({id:n.id,createdAt:n.createdAt,case:n.data.case,suggestion:item(n.data)}));
    return {items,page,hasMore:row.items.length>25};
  }
  return {
    suggestions,
    async suggestion(actor:string,caseId:string,id:string){const result=await suggestions(actor,caseId,'current',1,id);if(!result.items[0])throw new CaseAccessError();return {case:result.case,suggestion:result.items[0]};},
    notifications,
    async notification(actor:string,id:string){const result=await notifications(actor,1,id);if(!result.items[0])throw new CaseAccessError();return result.items[0];},
  };
}
