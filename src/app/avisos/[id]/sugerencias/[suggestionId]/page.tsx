import { CaseSuggestions } from '../../../../private-suggestions';
export const dynamic='force-dynamic';
export default async function Page({params}:{params:Promise<{id:string;suggestionId:string}>}){const p=await params;return <main id="main" className="form-shell"><h1>Relación sugerida</h1><CaseSuggestions id={p.id} suggestionId={p.suggestionId}/></main>;}
