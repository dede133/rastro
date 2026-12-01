import { getDatabase } from '../src/server/db.ts';
import { cleanPhotos } from '../src/server/photos/files.ts';
const pool=getDatabase();
try{
  const args=process.argv.slice(2);
  if(args.length>1||(args.length===1&&args[0]!=='--apply'))throw new Error();
  console.log(JSON.stringify(await cleanPhotos(pool,args[0]==='--apply'),null,2));
}catch{console.error('No se pudo completar la limpieza de fotografías. No se borran archivos sin comprobar sus referencias y el bloqueo exclusivo.');process.exitCode=1;}
finally{await pool.end();}
