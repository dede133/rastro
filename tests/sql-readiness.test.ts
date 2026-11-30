import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { test } from 'node:test';
import { waitForSql } from '../scripts/lib/sql-readiness.ts';

async function tcpFixture(mode: 'disconnect' | 'stall', run: (port: number, connections: () => number) => Promise<void>) {
  const sockets = new Set<Socket>();
  let connections = 0;
  const server = createServer(socket => {
    connections++; sockets.add(socket); socket.on('error',() => {}); socket.on('close',() => sockets.delete(socket));
    if (mode === 'disconnect') socket.destroy();
  });
  await new Promise<void>((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  try {
    const address = server.address(); assert(address && typeof address !== 'string');
    await run(address.port,() => connections);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
const config = {host:'127.0.0.1',user:'synthetic',database:'synthetic',password:'synthetic-test-only'};

test('disponibilidad SQL: reintenta desconexiones temporales con plazo acotado', async () => {
  await tcpFixture('disconnect',async (port,connections) => {
    const start = performance.now();
    await assert.rejects(waitForSql({...config,port},{timeoutMs:200,retryMs:20,attemptTimeoutMs:80}),{code:'SQL_UNAVAILABLE'});
    assert(connections() >= 2); assert(performance.now()-start < 1500);
  });
});
test('un puerto TCP abierto que no responde SQL no supera el plazo global', async () => {
  await tcpFixture('stall',async port => {
    const start = performance.now();
    await assert.rejects(waitForSql({...config,port},{timeoutMs:200,retryMs:20,attemptTimeoutMs:5000}),{code:'SQL_UNAVAILABLE'});
    assert(performance.now()-start < 1500);
  });
});
test('configuración inválida falla antes de conectarse', async () => {
  await assert.rejects(waitForSql({...config,port:0}),{code:'SQL_CONFIGURATION',attempts:0});
  await assert.rejects(waitForSql({...config,port:5432},{timeoutMs:0}),{code:'SQL_CONFIGURATION',attempts:0});
});
