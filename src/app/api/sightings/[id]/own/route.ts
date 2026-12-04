import { getSightingHttp } from '../../../../../server/notices/runtime.ts';
import { noticeFailure } from '../../../../../server/notices/http.ts';
export const runtime='nodejs';
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}) {
  try{return await getSightingHttp().own(request,(await params).id);}catch(error){return noticeFailure(error);}
}
export const HEAD=GET;
