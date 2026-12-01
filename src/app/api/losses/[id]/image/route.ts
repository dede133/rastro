import { getDatabase } from '../../../../../server/db.ts';
import { photoResponse } from '../../../../../server/photos/files.ts';
import { isNoticeId } from '../../../../../server/notices/validation.ts';
import { noticeFailure } from '../../../../../server/notices/http.ts';
export const runtime='nodejs';
export const dynamic='force-dynamic';
async function read(request:Request,{params}:{params:Promise<{id:string}>}) {
  const {id}=await params;if(!isNoticeId(id))return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
  try{return await photoResponse(getDatabase(),id,request.method==='HEAD');}catch(error){return noticeFailure(error);}
}
export const GET=read;
export const HEAD=read;
