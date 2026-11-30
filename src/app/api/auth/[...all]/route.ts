import { getAuthHttp,authUnavailable } from '../../../../server/auth/runtime.ts';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
async function handle(request: Request) {
  try { return await getAuthHttp().auth(request); } catch { return authUnavailable(); }
}
export const GET = handle;
export const POST = handle;
