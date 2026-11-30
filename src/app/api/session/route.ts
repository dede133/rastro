import { getAuthHttp,authUnavailable } from '../../../server/auth/runtime.ts';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try { return await getAuthHttp().sessionStatus(request); } catch { return authUnavailable(); }
}
