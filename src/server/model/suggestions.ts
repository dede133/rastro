import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { assertPhotoActive } from '../photos/processor.ts';

type Executor = { execute(query:SQL):Promise<unknown> };

/** READ COMMITTED: adquirir ANTES de cuentas/avisos/subtipos. La consulta de
 * candidatos es otra sentencia y ve el COMMIT de quien liberó el bloqueo.
 * Serializa también pares que aún no existen (dos publicaciones simultáneas).
 * No usar en transacciones REPEATABLE READ ni después de bloquear un aviso.
 */
export async function lockSuggestionWrites(tx:Executor) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(25831, 7)`);
}

/** Interno, sin proyección HTTP. El llamante posee el bloqueo hasta COMMIT.
 * Incluye anteriores fuera del radio; nunca consulta private_location.
 */
export async function reevaluateSuggestions(tx:Executor, noticeId:string) {
  await tx.execute(sql`
    WITH pairs AS (
      SELECT l.id loss_id, n.id candidate_id
      FROM notice l JOIN animal_case lc ON lc.notice_id=l.id AND lc.kind='loss'
      CROSS JOIN notice n LEFT JOIN animal_case nc ON nc.notice_id=n.id
      WHERE l.id=${noticeId}
        AND (nc.kind='finding' OR n.kind='sighting')
        AND (ST_DWithin(l.public_center,n.public_center,10000)
          OR EXISTS (SELECT 1 FROM suggestion s WHERE s.loss_id=l.id AND s.candidate_id=n.id))
      UNION ALL
      SELECT l.id loss_id, n.id candidate_id
      FROM notice n LEFT JOIN animal_case nc ON nc.notice_id=n.id
      CROSS JOIN notice l JOIN animal_case lc ON lc.notice_id=l.id AND lc.kind='loss'
      WHERE n.id=${noticeId}
        AND (nc.kind='finding' OR n.kind='sighting')
        AND (ST_DWithin(l.public_center,n.public_center,10000)
          OR EXISTS (SELECT 1 FROM suggestion s WHERE s.loss_id=l.id AND s.candidate_id=n.id))
    ), evaluated AS (
      SELECT p.*, l.public_revision loss_revision,n.public_revision candidate_revision,
        ST_Distance(l.public_center,n.public_center) distance_metres,
        jsonb_build_object(
          'lossHidden',l.visibility<>'visible','candidateHidden',n.visibility<>'visible',
          'lossClosed',lc.state<>'active','candidateClosed',COALESCE(nc.state<>'active',false),
          'outsideRadius',NOT ST_DWithin(l.public_center,n.public_center,10000),
          'speciesMismatch',lower(btrim(l.species))<>'desconocida' AND lower(btrim(n.species))<>'desconocida'
            AND lower(btrim(l.species))<>lower(btrim(n.species)),
          'candidateBeforeLoss',COALESCE(n.event_end<l.event_start OR (n.event_end=l.event_start AND NOT n.event_end_inclusive),false),
          'lossSpeciesUnknown',lower(btrim(l.species))='desconocida',
          'candidateSpeciesUnknown',lower(btrim(n.species))='desconocida',
          'lossTimeUnknown',l.event_kind='unknown','candidateTimeUnknown',n.event_kind='unknown',
          'lossTimeApproximate',l.event_kind='approximate','candidateTimeApproximate',n.event_kind='approximate',
          'publicCentresOnly',true,'identityConfirmed',false
        ) reasons
      FROM pairs p JOIN notice l ON l.id=p.loss_id JOIN animal_case lc ON lc.notice_id=l.id
      JOIN notice n ON n.id=p.candidate_id LEFT JOIN animal_case nc ON nc.notice_id=n.id
    ), qualified AS (
      SELECT *, NOT EXISTS (SELECT 1 FROM jsonb_each(reasons) r
        WHERE r.key IN ('lossHidden','candidateHidden','lossClosed','candidateClosed','outsideRadius','speciesMismatch','candidateBeforeLoss')
          AND r.value='true'::jsonb) valid FROM evaluated
    ), changed AS (
      INSERT INTO suggestion(loss_id,candidate_id,rules_version,loss_revision,candidate_revision,valid,reasons,distance_metres)
      SELECT loss_id,candidate_id,1,loss_revision,candidate_revision,valid,reasons,distance_metres FROM qualified q
      WHERE valid OR EXISTS (SELECT 1 FROM suggestion s WHERE s.loss_id=q.loss_id AND s.candidate_id=q.candidate_id)
      ON CONFLICT(loss_id,candidate_id) DO UPDATE SET
        rules_version=EXCLUDED.rules_version,loss_revision=EXCLUDED.loss_revision,candidate_revision=EXCLUDED.candidate_revision,
        valid=EXCLUDED.valid,reasons=EXCLUDED.reasons,distance_metres=EXCLUDED.distance_metres,evaluated_at=clock_timestamp()
      WHERE (suggestion.rules_version,suggestion.loss_revision,suggestion.candidate_revision)
        IS DISTINCT FROM (EXCLUDED.rules_version,EXCLUDED.loss_revision,EXCLUDED.candidate_revision)
      RETURNING *
    )
    INSERT INTO suggestion_evaluation SELECT id,rules_version,loss_revision,candidate_revision,valid,reasons,distance_metres,evaluated_at
      FROM changed
  `);
  // Otra sentencia ve los UPSERT anteriores. Las restricciones garantizan la
  // idempotencia incluso si se reevalúa/restaura una relación ya notificada.
  await tx.execute(sql`
    WITH recipients AS (
      SELECT s.id suggestion_id,l.author_id recipient_id,l.id case_id,0 priority,s.rules_version,s.loss_revision,s.candidate_revision
        FROM suggestion s JOIN notice l ON l.id=s.loss_id
        WHERE s.valid AND (s.loss_id=${noticeId} OR s.candidate_id=${noticeId})
      UNION ALL
      SELECT s.id,n.author_id,n.id,1,s.rules_version,s.loss_revision,s.candidate_revision FROM suggestion s JOIN notice n ON n.id=s.candidate_id
        JOIN animal_case c ON c.notice_id=n.id AND c.kind='finding'
        WHERE s.valid AND (s.loss_id=${noticeId} OR s.candidate_id=${noticeId})
    )
    INSERT INTO suggestion_notification(suggestion_id,recipient_id,case_id,rules_version,loss_revision,candidate_revision)
    SELECT DISTINCT ON (suggestion_id,recipient_id) suggestion_id,recipient_id,case_id,rules_version,loss_revision,candidate_revision FROM recipients r
      WHERE NOT EXISTS (SELECT 1 FROM suggestion_notification n WHERE n.suggestion_id=r.suggestion_id AND n.recipient_id=r.recipient_id)
      ORDER BY suggestion_id,recipient_id,priority
    ON CONFLICT(suggestion_id,recipient_id) DO NOTHING
  `);
}

/** Operación interna reutilizable por futura moderación. No autoriza por sí
 * misma a ningún actor; no exponer como endpoint sin permisos y actuación RF18.
 */
export async function setNoticeVisibility(pool:Pool,id:string,visibility:'visible'|'hidden',signal?:AbortSignal) {
  assertPhotoActive(signal);
  if (!['visible','hidden'].includes(visibility)) throw new Error('Visibilidad inválida.');
  const db=drizzle(pool);
  await db.transaction(async tx=>{
    await lockSuggestionWrites(tx);
    await tx.execute(sql`SELECT id FROM notice WHERE id=${id} FOR UPDATE`);
    assertPhotoActive(signal);
    await tx.execute(sql`UPDATE notice SET visibility=${visibility},public_revision=public_revision+1,public_updated_at=clock_timestamp()
      WHERE id=${id} AND visibility<>${visibility}`);
    await reevaluateSuggestions(tx,id);
  },{isolationLevel:'read committed'});
}
