import { getNoticeHttp } from '../../../server/notices/runtime.ts';
import { noticeFailure } from '../../../server/notices/http.ts';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(request:Request) {try{return await getNoticeHttp().list(request);}catch(error){return noticeFailure(error);}}
export async function POST(request:Request) {try{return await getNoticeHttp().publish(request);}catch(error){return noticeFailure(error);}}
