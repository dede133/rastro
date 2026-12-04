// Separado de migraciones y arranque: no ejecutar sin revisar el alcance.
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { getDatabase } from '../src/server/db.ts';
import { lockSuggestionWrites,reevaluateSuggestions } from '../src/server/model/suggestions.ts';

const args=process.argv.slice(2);
if(args.length>1 || (args.length===1 && args[0]!=='--apply'))throw new Error('Uso: initialize-suggestions.ts [--apply]');
const pool=getDatabase();
try{
  const count=await pool.query("SELECT count(*)::int n FROM animal_case WHERE kind='loss'");
  console.log(`Pérdidas existentes que se evaluarían: ${count.rows[0].n}. Incluye historial y nuevas notificaciones internas.`);
  if(args[0]==='--apply'){
    await drizzle(pool).transaction(async tx=>{
      await lockSuggestionWrites(tx);
      const losses=await tx.execute<{notice_id:string}>(sql`SELECT notice_id FROM animal_case WHERE kind='loss' ORDER BY notice_id`);
      for(const loss of losses.rows)await reevaluateSuggestions(tx,loss.notice_id);
    },{isolationLevel:'read committed'});
    console.log('Inicialización confirmada.');
  }else console.log('Simulación: no se ha escrito ningún dato. Revisar antes de usar --apply.');
}catch{
  console.error('Inicialización no confirmada. Comprobar persistencia antes de reintentar.');
  process.exitCode=1;
}finally{await pool.end();}
