import { EditCase } from '../../../edit-case';
export default async function EditSightingPage({params}:{params:Promise<{id:string}>}) {
  const {id}=await params;
  return <main id="main" className="form-shell"><h1>Editar avistamiento</h1><EditCase key={id} id={id} sighting/></main>;
}
