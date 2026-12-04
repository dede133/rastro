import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { caseStore, type LossInput, SightingDestinationError } from '../src/server/model/cases.ts';
import { migrate } from '../src/server/model/migrate.ts';
import { lockSuggestionWrites,reevaluateSuggestions,setNoticeVisibility } from '../src/server/model/suggestions.ts';
import { createTestAccount } from './helpers/accounts.ts';

if (!/^rastro-ras002-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')
  || process.env.PGDATABASE!=='rastro_ras002_test' || process.env.PGHOST!=='127.0.0.1') throw new Error('Solo base sintética aislada del runner.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD,max:10});
const store=caseStore(pool),sightings=caseStore(pool,undefined,'sighting');
const rev={publicRevision:1,privateRevision:1};
const syntheticFailure=(error:unknown)=>error instanceof Error && (error.cause as Error)?.message==='synthetic rollback';
const exact=(local:string)=>({kind:'exact' as const,zone:'Etc/UTC',at:{local}});
async function position(x:number,y=4600250){
  return (await pool.query('SELECT ST_X(p) longitude,ST_Y(p) latitude FROM (SELECT ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),25831),4326) p) q',[x,y])).rows[0];
}
const pair=async(l:string,c:string)=>(await pool.query('SELECT * FROM suggestion WHERE loss_id=$1 AND candidate_id=$2',[l,c])).rows[0];
const notifications=async(id:string)=>(await pool.query('SELECT recipient_id,case_id FROM suggestion_notification WHERE suggestion_id=$1 ORDER BY recipient_id',[id])).rows;
async function snapshot(){return (await pool.query(`SELECT
  (SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM notice n) n,
  (SELECT jsonb_agg(to_jsonb(l) ORDER BY notice_id) FROM private_location l) l,
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY notice_id) FROM notice_photo p) p,
  (SELECT jsonb_agg(to_jsonb(c) ORDER BY notice_id) FROM animal_case c) c,
  (SELECT jsonb_agg(to_jsonb(s) ORDER BY notice_id) FROM sighting s) s,
  (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM suggestion s) suggestions,
  (SELECT jsonb_agg(to_jsonb(e) ORDER BY suggestion_id,loss_revision,candidate_revision) FROM suggestion_evaluation e) evaluations,
  (SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM suggestion_notification n) notifications`)).rows[0];}
async function waiters(n:number){
  const until=Date.now()+5000;
  while(Date.now()<until){
    const r=await pool.query("SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND classid=25831 AND objid=7 AND NOT granted");
    if(r.rows[0].n===n)return;
    await delay(10);
  }
  assert.fail('No se alcanzó la barrera de bloqueo real.');
}
async function blocker(){const c=await pool.connect();await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(25831,7)');return async()=>{await c.query('COMMIT');c.release();};}

test('RAS-007: reglas, revisiones, notificaciones y transacciones reales',{timeout:90000},async t=>{
  try{
    await migrate(pool);await migrate(pool);
    assert.equal((await pool.query('SELECT count(*)::int n FROM suggestion')).rows[0].n,0);
    const a=await createTestAccount(pool,'Autor sintético A'),b=await createTestAccount(pool,'Autor sintético B');
    let group=0;
    async function fixture(){
      const y=4600250+group++*30000;
      const draft:LossInput={species:'Perro',description:'Ejemplo sintético RAS-007',position:await position(430250,y),event:exact('2026-11-20T12:00')};
      return {draft,at:(x:number)=>position(430250+x,y),loss:await store.create(a,{...draft,kind:'loss'})};
    }
    await t.test('S01–S06: radio, texto de especie e incertidumbre temporal, sin publicación como sustituto',async()=>{
      const {draft,at,loss}=await fixture();
      for(const [distance,valid] of [[9500,true],[10000,true],[10500,false]] as const){
        const c=await store.create(b,{...draft,position:await at(distance),kind:'finding'});
        assert.equal(!!await pair(loss,c),valid);
        if(valid){const s=await pair(loss,c);assert.equal(s.distance_metres,distance);assert(s.valid);assert.equal(s.rules_version,1);}
      }
      const cat=await store.create(b,{...draft,species:'Gato',position:await at(5000),kind:'finding'});assert.equal(await pair(loss,cat),undefined);
      const unknown=await store.create(b,{...draft,species:'  DeScOnOcIdA ',kind:'finding'});
      assert.equal((await pair(loss,unknown)).reasons.candidateSpeciesUnknown,true);
      const same=await store.create(b,{...draft,species:' pERRO ',kind:'finding'});assert((await pair(loss,same)).valid);
      const partial=await store.create(b,{...draft,species:'Perro grande',kind:'finding'});assert.equal(await pair(loss,partial),undefined);
      for(const [moment,valid] of [['2026-11-20T11:59',false],['2026-11-20T12:00',true],['2030-01-01T00:00',true]] as const){
        const c=await store.create(b,{...draft,kind:'finding',event:exact(moment)});assert.equal(!!await pair(loss,c),valid);
      }
      const range=await store.create(b,{...draft,kind:'finding',event:{kind:'approximate',zone:'Etc/UTC',start:{local:'2026-11-20T11:00'},end:{local:'2026-11-20T13:00'}}});
      assert.equal((await pair(loss,range)).reasons.candidateTimeApproximate,true);
      const noTime=await sightings.createSighting(b,{...draft,kind:'sighting',event:{kind:'unknown'}});
      assert.equal((await pair(loss,noTime)).reasons.candidateTimeUnknown,true);
      const midnight=await store.create(a,{...draft,kind:'loss',event:exact('2026-11-21T00:00')});
      const day=await sightings.createSighting(b,{...draft,kind:'sighting',event:{kind:'approximate',zone:'Etc/UTC',day:'2026-11-20'}});
      assert.equal(await pair(midnight,day),undefined); // final exclusivo igual al inicio
      assert((await pair(loss,day)).valid);
      const unknownLoss=await store.create(a,{...draft,kind:'loss',species:'Desconocida',event:{kind:'unknown'}});
      const s=await pair(unknownLoss,cat);assert(s.valid);assert(s.reasons.lossTimeUnknown);assert(s.reasons.lossSpeciesUnknown);
    });
    await t.test('publicaciones en ambos órdenes y destinatarios por tipo; autor común no duplica',async()=>{
      const {draft}=await fixture();
      const finding=await store.create(b,{...draft,kind:'finding'});
      const sighting=await sightings.createSighting(b,{...draft,kind:'sighting'});
      const loss=await store.create(a,{...draft,kind:'loss'});
      const f=await pair(loss,finding),s=await pair(loss,sighting);
      assert.deepEqual(await notifications(f.id),[{recipient_id:a,case_id:loss},{recipient_id:b,case_id:finding}].sort((x,y)=>x.recipient_id.localeCompare(y.recipient_id)));
      assert.deepEqual(await notifications(s.id),[{recipient_id:a,case_id:loss}]);
      const own=await store.create(a,{...draft,kind:'finding'});
      assert.equal((await notifications((await pair(loss,own)).id)).length,1);
      await drizzle(pool).transaction(async tx=>{await lockSuggestionWrites(tx);await reevaluateSuggestions(tx,loss);await reevaluateSuggestions(tx,loss);});
      assert.equal((await notifications(f.id)).length,2);
    });
    await t.test('corrección incorpora/invalida/reactiva conservando id, historial y notificaciones; movimiento privado no reevalúa',async()=>{
      const {draft,loss,at}=await fixture();
      const c=await store.create(b,{...draft,kind:'finding',position:await at(10500)});assert.equal(await pair(loss,c),undefined);
      await store.replace(b,c,rev,{...draft,position:await at(5000)});
      const first=await pair(loss,c);assert(first.valid);assert.equal(first.candidate_revision,2);
      const before=await snapshot();
      const p=await at(5001);await store.replace(b,c,{publicRevision:2,privateRevision:2},{...draft,position:p});
      assert.deepEqual(await pair(loss,c),first);
      assert.deepEqual((await snapshot()).evaluations,before.evaluations);
      await store.replace(b,c,{publicRevision:2,privateRevision:3},{...draft,position:await at(10500)});
      const invalid=await pair(loss,c);assert.equal(invalid.id,first.id);assert.equal(invalid.valid,false);assert.equal(invalid.reasons.outsideRadius,true);
      await store.replace(b,c,{publicRevision:3,privateRevision:4},{...draft,description:'Corrección compatible',position:await at(5000)});
      const again=await pair(loss,c);assert.equal(again.id,first.id);assert(again.valid);
      assert.equal((await notifications(first.id)).length,2);
      assert.equal((await pool.query('SELECT count(*)::int n FROM suggestion_evaluation WHERE suggestion_id=$1',[first.id])).rows[0].n,3);
      await store.replace(b,c,{publicRevision:4,privateRevision:5},{...draft,species:'Gato',position:await at(5000)});
      assert.equal((await pair(loss,c)).reasons.speciesMismatch,true);
      await store.replace(b,c,{publicRevision:5,privateRevision:5},{...draft,event:exact('2026-11-20T11:59'),position:await at(5000)});
      assert.equal((await pair(loss,c)).reasons.candidateBeforeLoss,true);
    });
    await t.test('cierre, ocultación/restauración y avistamiento independiente del caso vinculado',async()=>{
      const {draft,loss}=await fixture();
      const finding=await store.create(b,{...draft,kind:'finding'});
      const sighting=await sightings.createSighting(b,{...draft,kind:'sighting',caseId:finding});
      const f=await pair(loss,finding),s=await pair(loss,sighting);
      await setNoticeVisibility(pool,finding,'hidden');assert.equal((await pair(loss,finding)).valid,false);assert((await pair(loss,sighting)).valid);
      await setNoticeVisibility(pool,finding,'visible');assert((await pair(loss,finding)).valid);assert.equal((await pair(loss,finding)).id,f.id);
      await store.close(b,finding,{publicRevision:3,privateRevision:1});
      assert.equal((await pair(loss,finding)).reasons.candidateClosed,true);assert((await pair(loss,sighting)).valid);
      await setNoticeVisibility(pool,sighting,'hidden');assert.equal((await pair(loss,sighting)).reasons.candidateHidden,true);
      await setNoticeVisibility(pool,sighting,'visible');assert((await pair(loss,sighting)).valid);
      await setNoticeVisibility(pool,loss,'hidden');assert.equal((await pair(loss,sighting)).reasons.lossHidden,true);
      await setNoticeVisibility(pool,loss,'visible');assert((await pair(loss,sighting)).valid);
      await store.close(a,loss,{publicRevision:3,privateRevision:1});assert.equal((await pair(loss,sighting)).reasons.lossClosed,true);
      const before=await snapshot();await store.close(a,loss,rev);assert.deepEqual(await snapshot(),before);
      const fresh=await sightings.createSighting(b,{...draft,kind:'sighting'});assert.equal(await pair(loss,fresh),undefined);
      assert.equal((await notifications(f.id)).length,2);assert.equal((await notifications(s.id)).length,1);
    });
    await t.test('dos publicaciones simultáneas esperadas en barrera real nunca pierden el par',async()=>{
      const {draft,at}=await fixture();const input={...draft,position:await at(5000)};
      for(const kind of ['finding','sighting'] as const){
        const release=await blocker();
        const l=store.create(a,{...input,kind:'loss'});
        const c=kind==='finding'?store.create(b,{...input,kind}):sightings.createSighting(b,{...input,kind});
        try{await waiters(2);}finally{await release();}
        const [loss,candidate]=await Promise.all([l,c]);assert((await pair(loss,candidate)).valid);
      }
    });
    await t.test('edición/cierre concurrentes dejan revisiones actuales e invalidación; vínculo/cierre sin orden inverso',async()=>{
      const {draft,loss}=await fixture();const candidate=await store.create(b,{...draft,kind:'finding'});
      const release=await blocker();
      const edits=[store.replace(b,candidate,rev,{...draft,description:'Edición concurrente'}),store.close(a,loss,rev)];
      try{await waiters(2);}finally{await release();}await Promise.all(edits);
      const s=await pair(loss,candidate);assert.equal(s.valid,false);assert.equal(s.loss_revision,2);assert.equal(s.candidate_revision,2);
      const parent=await store.create(a,{...draft,kind:'finding'});
      const release2=await blocker();const sight=sightings.createSighting(b,{...draft,kind:'sighting',caseId:parent});
      // Instalar manejadores antes de liberar la barrera.
      const outcomes=Promise.allSettled([sight,store.close(a,parent,rev)]);
      try{await waiters(2);}finally{await release2();}
      const [created,closed]=await outcomes;assert.equal(closed.status,'fulfilled');
      if(created.status==='rejected')assert(created.reason instanceof SightingDestinationError);
      else assert.equal((await sightings.readOwn(b,created.value)).kind,'sighting');
    });
    await t.test('fallo de notificación revierte publicación, edición/foto, cierre y ocultación junto al motor',async()=>{
      const {draft,loss}=await fixture();
      await pool.query(`CREATE FUNCTION synthetic_suggestion_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$;
        CREATE TRIGGER synthetic_notification_failure BEFORE INSERT ON suggestion_notification FOR EACH ROW EXECUTE FUNCTION synthetic_suggestion_failure()`);
      try{
        const before=await snapshot();
        for(const kind of ['finding','sighting'] as const){
          const create=kind==='finding'?store.create(b,{...draft,kind}):sightings.createSighting(b,{...draft,kind});
          await assert.rejects(create,syntheticFailure);assert.deepEqual(await snapshot(),before);
        }
      }finally{await pool.query('DROP TRIGGER synthetic_notification_failure ON suggestion_notification');}
      const c=await store.create(b,{...draft,kind:'finding'});
      // Historial se escribe después de aviso/foto y antes de notificaciones.
      await pool.query('CREATE TRIGGER synthetic_evaluation_failure BEFORE INSERT ON suggestion_evaluation FOR EACH ROW EXECUTE FUNCTION synthetic_suggestion_failure()');
      try{
        const before=await snapshot();
        await assert.rejects(store.replace(b,c,rev,{...draft,description:'Nueva foto'}, {storageKey:randomUUID(),width:8,height:8,byteSize:100}),syntheticFailure);
        assert.deepEqual(await snapshot(),before);
        await assert.rejects(store.close(a,loss,rev),syntheticFailure);assert.deepEqual(await snapshot(),before);
        await assert.rejects(setNoticeVisibility(pool,c,'hidden'),syntheticFailure);assert.deepEqual(await snapshot(),before);
      }finally{await pool.query('DROP TRIGGER synthetic_evaluation_failure ON suggestion_evaluation; DROP FUNCTION synthetic_suggestion_failure()');}
    });
    await t.test('cancelación tras esperar el nuevo bloqueo: cero escrituras de publicación/edición',async()=>{
      const {draft,loss}=await fixture();
      for(const action of ['loss','finding','sighting','replace','close'] as const){
        const before=await snapshot(),controller=new AbortController(),release=await blocker();
        const pending=action==='close'?store.close(a,loss,rev,controller.signal)
          :action==='replace'?store.replace(a,loss,rev,{...draft,description:'Cancelada'},undefined,controller.signal)
          :action==='sighting'?sightings.createSighting(b,{...draft,kind:action},undefined,controller.signal)
          :store.create(b,{...draft,kind:action},undefined,controller.signal);
        const rejected=assert.rejects(pending,/cancelado/);
        try{await waiters(1);controller.abort();}finally{await release();}
        await rejected;assert.deepEqual(await snapshot(),before);
      }
    });
    await t.test('inicialización separada: simulación no escribe; apply crea relaciones ausentes e idempotencia',async()=>{
      const {draft,loss}=await fixture();
      const c=await store.create(b,{...draft,kind:'finding',species:'Gato'});
      // Fixture de datos anteriores al motor, no recorrido de modificación soportado.
      await pool.query("UPDATE notice SET species='Perro' WHERE id=$1",[c]);assert.equal(await pair(loss,c),undefined);
      const before=await snapshot(),run=promisify(execFile);
      const command=['--conditions=react-server','scripts/initialize-suggestions.ts'];
      const dry=await run(process.execPath,command);assert.match(dry.stdout,/Simulación/);assert.deepEqual(await snapshot(),before);
      await run(process.execPath,[...command,'--apply']);const s=await pair(loss,c);assert(s.valid);assert.equal((await notifications(s.id)).length,2);
      const initialized=await snapshot();await run(process.execPath,[...command,'--apply']);assert.deepEqual(await snapshot(),initialized);
    });
    await t.test('notificaciones y evaluaciones persisten en nuevas conexiones; datos públicos sin precisión ni endpoint añadido',async()=>{
      const client=await pool.connect();try{assert((await client.query('SELECT count(*)::int n FROM suggestion_notification')).rows[0].n>0);}finally{client.release();}
      const {draft,loss}=await fixture();const c=await store.create(b,{...draft,kind:'finding'});
      const s=await pair(loss,c);assert.equal(s.reasons.publicCentresOnly,true);assert.equal(s.reasons.identityConfirmed,false);
      const publicNotice=await store.readPublic(loss);assert(publicNotice);assert(!('suggestions' in publicNotice));assert(!('position' in publicNotice));
    });
  }finally{await pool.end();}
});
