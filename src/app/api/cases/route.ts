import { getCaseHttp } from '../../../server/notices/runtime.ts';
import { noticeFailure } from '../../../server/notices/http.ts';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(request:Request) {try{return await getCaseHttp().list(request);}catch(error){return noticeFailure(error);}}
export async function POST(request:Request) {try{return await getCaseHttp().publish(request);}catch(error){return noticeFailure(error);}}
