// Solo pruebas: pausa el primer hijo real y observa spawn/close mediante IPC.
// No se carga desde la aplicación ni añade condiciones de prueba a producción.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
if (!process.send || !/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT ?? '')
    || process.env.PGHOST !== 'db' || process.env.PGDATABASE !== 'rastro_ras002_test') {
  throw new Error('El observador exige IPC y un contenedor/base aislados.');
}
const originalSpawn=childProcess.spawn;
const children=new Set();
let pauseNext=true;
childProcess.spawn=function(...args) {
  const child=Reflect.apply(originalSpawn,this,args);
  if (Array.isArray(args[1]) && args[1][0] === path.resolve('scripts/process-photo.mjs')) {
    children.add(child);
    child.once('spawn',()=>{
      if(pauseNext){
        pauseNext=false;
        process.kill(child.pid,'SIGSTOP');
        process.send?.({event:'photo-paused',pid:child.pid});
      }
    });
    child.once('close',(code,signal)=>{
      children.delete(child);
      process.send?.({event:'photo-closed',pid:child.pid,code,signal});
    });
  }
  return child;
};
syncBuiltinESMExports();
process.on('message',message=>{
  if(message === 'cleanup-photo-children')for(const child of children)child.kill('SIGKILL');
});
