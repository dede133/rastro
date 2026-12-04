import { getSuggestionHttp } from '../../../../../../server/notices/runtime.ts';
import { noticeFailure } from '../../../../../../server/notices/http.ts';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(request:Request,{params}:{params:Promise<{id:string;suggestionId:string}>}){try{const p=await params;return await getSuggestionHttp().read(request,'suggestion',p.id,p.suggestionId);}catch(error){return noticeFailure(error);}}
export async function PATCH(request:Request,{params}:{params:Promise<{id:string;suggestionId:string}>}){try{const p=await params;return await getSuggestionHttp().rate(request,p.id,p.suggestionId);}catch(error){return noticeFailure(error);}}
