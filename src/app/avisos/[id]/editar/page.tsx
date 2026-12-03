import { EditCase } from '../../../edit-case';
export default async function EditPage({params}:{params:Promise<{id:string}>}) {return <main id="main" className="form-shell"><h1>Editar caso</h1><EditCase id={(await params).id}/></main>;}
