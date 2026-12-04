import { getSuggestionHttp } from '../../../server/notices/runtime.ts';
import { noticeFailure } from '../../../server/notices/http.ts';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(request:Request){try{return await getSuggestionHttp().read(request,'notifications');}catch(error){return noticeFailure(error);}}
