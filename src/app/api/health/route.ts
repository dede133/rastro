import { getDatabase } from '@/server/db';
import { preparePrivateImagesDirectory } from '@/server/storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await getDatabase().query('SELECT PostGIS_Version()');
    await preparePrivateImagesDirectory();
    return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ status: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
