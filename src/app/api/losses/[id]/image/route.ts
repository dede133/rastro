import { getNoticeHttp } from '../../../../../server/notices/runtime.ts';
import { noticeFailure } from '../../../../../server/notices/http.ts';
export const runtime='nodejs';
export const dynamic='force-dynamic';
async function read(request:Request,{params}:{params:Promise<{id:string}>}) {
  try{return await getNoticeHttp().image(request,(await params).id);}catch(error){return noticeFailure(error);}
}
export const GET=read;
export const HEAD=read;
