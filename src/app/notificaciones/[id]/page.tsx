import { Notifications } from '../../private-suggestions';
export const dynamic='force-dynamic';
export default async function Page({params}:{params:Promise<{id:string}>}){return <main id="main" className="form-shell"><h1>Notificación interna</h1><Notifications key={(await params).id} id={(await params).id}/></main>;}
