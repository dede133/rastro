import 'server-only';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { AccessError } from '../auth/access.ts';
import { lockSuggestionWrites } from './suggestions.ts';
import { suggestionReadStore } from './suggestion-reads.ts';
import { assertPhotoActive } from '../photos/processor.ts';
import { isRecord,NoticeValidationError } from '../notices/validation.ts';
import type { SuggestionEvaluation,RatingValue,OwnRating } from '../../shared/suggestions.ts';

export class RatingConflictError extends Error {}
export type RatingInput={value:RatingValue;evaluation:SuggestionEvaluation};
export function parseRating(input:unknown):RatingInput{
  const positiveInteger=(value:unknown)=>typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=2147483647;
  if(!isRecord(input)||Object.keys(input).length!==2||!['relevant','dismissed'].includes(input.value as string)
    ||!isRecord(input.evaluation)||Object.keys(input.evaluation).length!==3
    ||!positiveInteger(input.evaluation.rulesVersion)||!positiveInteger(input.evaluation.lossRevision)||!positiveInteger(input.evaluation.candidateRevision))
    throw new NoticeValidationError({form:'Envía una valoración y la evaluación consultada válidas.'});
  return input as RatingInput;
}
export function suggestionRatingStore(pool:Pool){
  return {async save(actor:string,caseId:string,id:string,input:RatingInput,signal?:AbortSignal):Promise<{rating:OwnRating}>{
    assertPhotoActive(signal);parseRating(input);
    const client=await pool.connect();
    try{
      return await drizzle(client).transaction(async tx=>{
        // Mismo orden que edición/cierre/visibilidad. La lectura posterior a la
        // espera usa READ COMMITTED, nunca la instantánea anterior al bloqueo.
        await lockSuggestionWrites(tx);assertPhotoActive(signal);
        const account=await client.query('SELECT state FROM local_account WHERE id=$1 FOR SHARE',[actor]);
        assertPhotoActive(signal);
        if(account.rows[0]?.state!=='active')throw new AccessError(403);
        const {suggestion}=await suggestionReadStore(client).suggestion(actor,caseId,id);
        const e=input.evaluation,actual=suggestion.evaluation;
        if(suggestion.status!=='current'||!actual||actual.rulesVersion!==e.rulesVersion
          ||actual.lossRevision!==e.lossRevision||actual.candidateRevision!==e.candidateRevision)throw new RatingConflictError();
        // Última comprobación antes de la primera escritura. Desde aquí se
        // espera COMMIT/rollback aunque se cancele el transporte.
        assertPhotoActive(signal);
        await client.query(`INSERT INTO suggestion_rating(suggestion_id,case_id,author_id,value,rules_version,loss_revision,candidate_revision)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(suggestion_id,case_id,author_id) DO UPDATE SET
          value=EXCLUDED.value,rules_version=EXCLUDED.rules_version,loss_revision=EXCLUDED.loss_revision,
          candidate_revision=EXCLUDED.candidate_revision,updated_at=clock_timestamp()
          WHERE (suggestion_rating.value,suggestion_rating.rules_version,suggestion_rating.loss_revision,suggestion_rating.candidate_revision)
            IS DISTINCT FROM (EXCLUDED.value,EXCLUDED.rules_version,EXCLUDED.loss_revision,EXCLUDED.candidate_revision)`,
          [id,caseId,actor,input.value,e.rulesVersion,e.lossRevision,e.candidateRevision]);
        return {rating:{value:input.value,status:'current' as const}};
      },{isolationLevel:'read committed'});
    }finally{client.release();}
  }};
}
