import { getNoticeHttp } from '../../../../server/notices/runtime.ts';
import { noticeFailure } from '../../../../server/notices/http.ts';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}) {try{return await getNoticeHttp().detail((await params).id);}catch(error){return noticeFailure(error);}}
