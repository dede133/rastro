import { getCaseHttp } from '../../../../../server/notices/runtime.ts';
import { noticeFailure } from '../../../../../server/notices/http.ts';
export const runtime='nodejs';
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}) {try{return await getCaseHttp().update(request,(await params).id,true);}catch(error){return noticeFailure(error);}}
