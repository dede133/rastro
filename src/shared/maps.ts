// No reflejar mensajes/URLs del proveedor: pueden contener la clave web.
export function mapFailureMessage(status?:number) {
  if(status===401||status===403)return 'MapTiler ha rechazado el acceso. Revisa la clave web y los orígenes permitidos en su configuración.';
  if(status===404)return 'El estilo o recurso cartográfico no está disponible en MapTiler.';
  if(status===429)return 'Se ha alcanzado temporalmente el límite de MapTiler. Vuelve a intentarlo más tarde.';
  return 'No se ha podido cargar el mapa base. Comprueba la conexión y vuelve a intentarlo.';
}
