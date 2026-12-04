import { CaseSuggestions } from '../../../private-suggestions';
export const dynamic='force-dynamic';
export default async function Page({params}:{params:Promise<{id:string}>}){return <main id="main" className="form-shell"><h1>Sugerencias de mi caso</h1><CaseSuggestions id={(await params).id}/></main>;}
