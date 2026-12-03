import { getSightingHttp } from '../../../server/notices/runtime.ts';
import { noticeFailure } from '../../../server/notices/http.ts';
export const runtime='nodejs';
export async function POST(request:Request) {
  try{return await getSightingHttp().publish(request);}catch(error){return noticeFailure(error);}
}
