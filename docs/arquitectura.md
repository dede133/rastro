# Arquitectura y garantías

Aplicación Next.js con PostgreSQL/PostGIS. El navegador consulta rutas HTTP;
las credenciales, el pool SQL y el almacenamiento privado permanecen en servidor.
Los módulos privados importan `server-only`. Las migraciones SQL versionadas
definen restricciones, índices, columnas generadas y triggers; Drizzle mapea
las tablas utilizadas por la aplicación y no reemplaza esas garantías.

## Persistencia y permisos

Aviso, caso y posición privada se guardan en una transacción. Las claves
foráneas diferidas impiden avisos incompletos. El servidor comprueba cuenta
activa y autoría; el rol administrativo no permite consultar posiciones ajenas.
Las operaciones internas de sustitución comprueban revisiones y bloquean filas.
Un fallo revierte datos y revisiones. El autor edita y cierra desde su ficha;
la posición para editar se obtiene mediante una consulta privada autenticada.

Las migraciones aplicadas se identifican mediante SHA-256 del SQL normalizado
a LF. No editar una migración aplicada: los cambios de esquema requieren otra
migración. La ejecución está serializada con un bloqueo transaccional.

## Ubicación pública y privada

La posición precisa usa WGS84 (EPSG:4326). La referencia pública es una celda
de 500 × 500 m en ETRS89/UTM 31N (EPSG:25831), con origen fijo (0, 0).
`floor(coordenada/500)` asigna bordes inferiores incluidos y superiores excluidos,
también para coordenadas negativas. PostgreSQL comprueba que la celda procede
de la posición privada. El centro y el polígono se convierten a WGS84 al responder.

Los radios se miden en metros respecto al centro público mediante PostGIS e
incluyen el límite. No se consultan posiciones privadas para corregir resultados.
La separación entre un punto y su centro público puede alcanzar unos 354 m.
Mover un punto dentro de la misma celda conserva revisión, fecha y respuesta
públicas. Cambiar de celda o de contenido público modifica la revisión pública.
El sistema de referencia se eligió para Barcelona y alrededores; ampliar el ámbito
requiere revisar su validez. Cambiar la cuadrícula exige migración y recálculo.

## Tiempo del hecho

Se conserva el instante exacto, el intervalo aproximado o el estado desconocido,
separados de publicación y actualización. Se guardan extremos `timestamptz`,
zona IANA y entrada original. Un día completo termina al inicio del siguiente
día local con extremo exclusivo: puede durar 23, 24 o 25 horas. Las horas
inexistentes se rechazan y las repetidas exigen un desfase UTC válido.

## Identidad y sesión

Better Auth verifica Google y enlaza su usuario con una cuenta local mediante
`auth_local_account`. El alias público es neutro. Correos y sesiones son privados;
los tokens OAuth no se conservan. La sesión dura siete días y se renueva a partir
de un día, sin caché de cookies. Suspender una cuenta revoca sus sesiones al
comprobar su estado. El cierre confirma la revocación antes de comunicar éxito.

La tabla `google_identity` permanece por pertenecer a una migración inmutable;
la aplicación ya no usa aquel mecanismo previo de resolución. Las pruebas crean
cuentas sintéticas en un helper separado y comprueban que actualizar el esquema
conserva los datos anteriores.

Las pruebas de sesión utilizan cuentas sintéticas. La configuración OAuth, el
consentimiento y el retorno real desde Google requieren una comprobación manual.

## Consulta y ejecución

La consulta pública selecciona explícitamente campos permitidos, excluye avisos
ocultos y lista casos activos. Una ficha pública puede conservar su estado cerrado.
Mapa y listado reciben la misma página de resultados, de hasta 25 casos de pérdida y hallazgo.
MapLibre solicita la cartografía directamente a MapTiler con una clave web pública
restringida por origen, manteniendo atribución y logotipo. Sin clave se conservan
las zonas y la consulta, sin calles de referencia.

Las cuotas privadas se aplican por cuenta y acción; las públicas usan la conexión
TCP observada por `scripts/server.mjs`, sin confiar en cabeceras del cliente.
Son cuotas por proceso y ventana fija: NAT comparte presupuesto; no hay
coordinación entre instancias ni configuración de proxies de confianza.

El almacenamiento privado se mantiene fuera de `public`, `.next`, `out` y la
salida configurada. Se resuelven enlaces y rutas ausentes antes de crear carpetas.
Los volúmenes Docker conservan base y almacenamiento al recrear contenedores.
El acceso está limitado a HTTP local en
`localhost:3000`; HTTPS, cookies Secure y orígenes públicos requieren adaptar
la configuración antes de un despliegue público.

## Fotografía opcional

`notice_photo` asocia como máximo una copia tratada a un aviso, con clave UUID,
formato WebP, tamaño y dimensiones. Se añade mediante una migración nueva;
las migraciones previas no cambian. La consulta pública del modelo mantiene
su selección explícita; la ficha consulta aparte la imagen visible y solo entrega
su URL de acceso y dimensiones, nunca la clave de almacenamiento.

La ruta de publicación conserva JSON de 24 KiB y admite multipart acotado solo
para este recorrido: máximo 10.040.960 bytes totales, un campo JSON de 24 KiB,
una foto de 10.000.000 bytes y cabeceras de parte de 4096 bytes. Se comprueban
bytes reales, número de partes/campos y errores antes de procesar la imagen.
Recepción máxima 30 s. Origen, cuenta activa y cuota se comprueban antes de leer.
Se rechazan cabeceras Content-Disposition o parámetros name duplicados, y se
revalidan nombres, cardinalidad y bytes UTF-8 del FormData real antes de JSON.parse;
el lector previo no sustituye la validación de la representación ya decodificada.

Una reserva por proceso, sin cola, abarca recepción, tratamiento y guardado.
La decodificación/compresión ocurre en un proceso hijo con sharp, caché desactivada
y un hilo de trabajo. Solo JPEG/PNG/WebP estáticos, máximo 50 millones de píxeles;
se rechazan también APNG y WebP animados. Se aplica orientación y se recodifica
a WebP calidad 80, máximo 2048 × 2048 sin ampliar, recortar ni deformar. No se
copian EXIF/GPS/XMP/IPTC/ICC. Un supervisor termina y espera al hijo al agotar 10 s;
no es un plazo total de recepción y SQL ni una garantía de tiempo real bajo saturación.

La señal de la solicitud se comprueba también si ya llega abortada. Durante
recepción se cancela el reader; durante tratamiento se termina al hijo y se espera
close antes de liberar la reserva. Se eliminan listeners y temporizador en todas
las salidas. La señal se propaga al almacenamiento: se comprueba tras esperar
conexión/bloqueo y escritura/sync/cierre de la copia, y dentro de la transacción
tras las lecturas/bloqueos, antes de la primera escritura de datos. Esto cubre
también conservar/retirar. Se esperan las operaciones pendientes y su limpieza;
desde la primera escritura no se interrumpe por esta señal la confirmación SQL
ni se sustituye su resultado por un error de cancelación.
Con la entrada HTTP de Node, Next vincula esa señal al cierre prematuro de la
respuesta: la desconexión TCP durante tratamiento activa la misma cancelación.
La terminación normal de la respuesta no se interpreta como desconexión.

No se mantiene una transacción SQL durante la decodificación o compresión.
Después, una conexión toma bloqueo asesor compartido (25831,4), escribe solo la
copia tratada con nombre exclusivo y permisos restringidos, y guarda aviso/caso,
posición y referencia en una transacción. El archivo no es accesible por HTTP
antes de esa referencia confirmada. No hacen falta originales ni temporales en
disco: la entrada y el tratamiento se mantienen en memoria acotada. Una caída
durante escritura puede dejar un archivo privado sin referencia.

SQL y filesystem no son una transacción conjunta. Ante error se consulta la
referencia en la misma conexión como barrera tras COMMIT/ROLLBACK: solo si confirma
ausencia se retira el archivo propio; si hay referencia o la conexión no permite
decidir, se conserva. No se anuncia éxito por una excepción de resultado incierto.
La limpieza manual simula por defecto y solo elimina con `--apply`, tras más de
24 h según mtime, sin referencias y bajo bloqueo exclusivo frente a creaciones.
Solo reconoce UUID.webp de su subdirectorio; no sigue enlaces, no recorre otros
directorios y no borra archivos ajenos ni imágenes de avisos ocultos/cerrados.

GET/HEAD `/api/cases/{id}/image` comprueba aviso visible y referencia en cada
petición; cerrado visible conserva foto. Ausente/oculto/sin foto da 404, sin
excepción administrativa. Fallos de archivo/SQL dan error temporal genérico.
No hay acceso estático, y se responde WebP con no-store/nosniff; se evita el
optimizador público de Next para no mantener copias que eludan la visibilidad.
La cuota pública existente cubre el prefijo, incluidas las peticiones HEAD.
No se pueden retirar copias ya descargadas por un visitante.

El límite de píxeles, la reserva y el plazo no constituyen una cota de memoria
por proceso ni garantizan aceptar todas las imágenes válidas en 10 segundos.
El hijo hereda los recursos del contenedor; medir en cada entorno antes de
desplegar. El desarrollo local no acredita producción ni despliegue multiinstancia.

Estas decisiones cubren partes de RF01–RF05, RF08–RF09 y RNF01–RNF04,
RNF08–RNF09. No equivalen a una acreditación completa de todos los requisitos.

## Casos de pérdida y hallazgo

La migración 0004 amplía únicamente la restricción de tipo de `animal_case` a
`loss`/`finding`, conservando el valor predeterminado `loss` y las filas existentes.
Las migraciones 0001–0003 permanecen intactas. No hay tabla de custodia ni otro
subtipo de aviso: ambos son casos activos, con autoría de sesión y visibilidad
independiente. El lugar y momento corresponden al hecho, no al alojamiento actual
ni a la publicación; se conserva el tratamiento existente de incertidumbre.

`caseStore` comparte guardado transaccional y proyecciones públicas. `lossStore`
es un adaptador interno de pérdidas. La entrada `/api/cases` requiere tipo
explícito, mientras `/api/losses` conserva su cuerpo sin tipo y restringe consulta,
detalle e imagen a pérdidas. La previsualización solo deriva una zona del punto;
ambas rutas llaman al mismo servicio, sin aceptar datos adicionales de caso.
Las rutas comparten presupuestos por acción/cuenta y la entrada Node protege
GET/HEAD de ambos prefijos con el mismo presupuesto por conexión TCP observada.

El formulario compartido mantiene fotografía opcional y validación existente;
solo navega a `/avisos/{id}` después de recibir el guardado confirmado. La ficha,
listado y GeoJSON público incluyen el tipo; pérdidas usan centros verdes llenos y
hallazgos centros marrones huecos, con leyenda textual. La consulta conjunta mantiene
25 resultados por página, orden y radio sobre centros públicos. No añade filtros
avanzados ni las funcionalidades de tareas posteriores.


## Edición y cierre propios

GET `/api/cases/{id}/own` entrega una instantánea privada solo al autor con cuenta
activa: campos editables, posición y ambas revisiones. La lectura bloquea la fila
del aviso de forma compartida; edición y cierre usan esa misma fila en exclusiva.
La ficha usa la variante `?view=actions`, que solo entrega estado y revisiones;
no descarga la posición precisa. La página `/avisos/{id}/editar` carga los datos
completos por HTTP privado en el cliente:
no los incorpora al HTML ni a las proyecciones públicas. Las acciones de ficha se
muestran tras comprobar sesión y autoría; los permisos se vuelven a comprobar en
cada operación del servidor. Administración no tiene excepción por rol.

PATCH `/api/cases/{id}` reutiliza validación y sustitución del modelo con
`{input,revisions,photoAction?}`; no acepta autor, tipo, estado ni visibilidad.
`photoAction` omitida o `keep` conserva la referencia sin regenerar la imagen;
`remove` la retira y `replace` requiere multipart con `payload` y un archivo `photo`.
Se reutilizan recepción/validación del FormData real, reserva, procesamiento y
cuota de publicación existentes. Archivo y acción contradictorios se rechazan.
Mantiene publicación y visibilidad administrativa. El formulario compartido
precarga la incertidumbre temporal original y conserva los campos ante errores.
Si el momento no se toca, reenvía su entrada original para evitar que la
normalización visual de `datetime-local` produzca una actualización pública.
Una revisión pública o privada desactualizada da 409 sin sustituir cambios;
recargar la versión actual es una acción explícita que descarta lo escrito.
El movimiento intracelda mantiene respuesta, revisión y fecha públicas.

La fotografía y los campos se modifican bajo el mismo bloqueo/transacción,
tras comprobar cuenta activa, autoría y ambas revisiones. Un cambio de foto
incrementa revisión/fecha pública una sola vez junto con otros cambios públicos;
la revisión privada solo cambia por posición precisa. La nueva copia usa el mismo
bloqueo asesor compartido y la misma barrera de referencias ante rollback/COMMIT
incierto que la publicación. Nunca se borra la copia anterior en este recorrido:
queda sujeta a la limpieza existente de archivos sin referencia de más de 24 h.
Solo se limpia inmediatamente una copia nueva propia cuya ausencia de referencia
se haya confirmado. Sin cambios de esquema ni migraciones.

La lectura privada añade dimensiones o `photo: null`, sin claves. La variante
autenticada `own?view=photo` sirve la copia tratada únicamente al autor activo,
incluido un aviso oculto, con `no-store`/`Vary: Cookie` y soporte HEAD. La ruta
pública de imágenes conserva su contrato y comprueba visibilidad en GET y HEAD.
El editor muestra copia actual y previsualización local, conserva por defecto y
permite cancelar selección/retirada antes de guardar. Errores y conflictos
conservan el archivo seleccionado, el texto y los demás campos.

POST `/api/cases/{id}/close` recibe ambas revisiones tras confirmación explícita.
En una transacción comprueba autoría y versiones, cambia estado a `closed`, fija
`closed_at` en servidor y aumenta solo la revisión y fecha públicas. El reintento
autorizado de un caso ya cerrado conserva fecha y revisiones, incluso con las
versiones originales. Se puede corregir un cerrado sin reabrirlo. Ficha e imagen
visibles se conservan; la consulta activa compartida lo excluye. No hay reapertura.
No se añaden migraciones: las restricciones publicadas ya cubren estado/fecha.

Las mutaciones mantienen JSON de 24 KiB, origen canónico y presupuesto existente
de publicación por cuenta; la lectura privada comparte el de previsualización.
Las respuestas privadas son `no-store` y `Vary: Cookie`. Guardado y cierre solo
se confirman tras resolver la transacción; un error SQL devuelve fallo genérico.
Este incremento no incorpora avistamientos, sugerencias, mensajes ni moderación.


## Avistamientos

La migración 0005 añade `sighting`, con una relación opcional a `animal_case`.
Sustituye la FK inversa exclusiva de casos por triggers diferidos que comprueban
la totalidad, exclusividad y correspondencia del subtipo, tanto al insertar como
al cambiar o borrar sus referencias. Conserva la FK inversa a posición privada y
las garantías de cuadrícula. Las migraciones anteriores permanecen intactas.

`createSighting` guarda aviso, subtipo, posición y foto opcional en una transacción.
Comprueba cuenta activa y, para vincular, bloquea compartidamente la fila del aviso
de destino antes de leer su subtipo y estado. Debe ser pérdida o hallazgo visible
y activo; cierre y ocultación escriben la misma fila. Un destino no disponible
produce 409 sin crear un aviso independiente. Continuar como independiente exige
una acción explícita en el formulario y conserva los campos y la foto seleccionada.

Se reutilizan recepción, proceso de imágenes, almacenamiento y presupuestos de
publicación existentes. Las proyecciones públicas seleccionan únicamente zona de
500 × 500 m y campos autorizados. En avistamientos `state` es nulo; el identificador
y estado del caso vinculado solo se incluyen si sigue visible. Ocultar el caso
no oculta el avistamiento ni su foto, y cerrarlo no lo retira de la búsqueda.
Las respuestas antiguas de casos y `/api/losses` conservan sus campos y restricciones.
El cierre sigue restringido a casos propios. La edición de avistamientos se
describe en el incremento siguiente.

La ficha del caso consulta avistamientos visibles, hasta 25 por página, ordenados
por publicación descendente e identificador ascendente. Listado y mapa generales
comparten resultados: casos activos y avistamientos visibles. Pérdida usa círculo
lleno, hallazgo círculo hueco y avistamiento rombo, con etiquetas y leyenda textual.

La entrada Node aplica el presupuesto público TCP existente también a
`/avistamientos/nuevo`, antes de que Next renderice o consulte el caso. Incluye
HTML y RSC y comparte identidad/presupuesto con las consultas ya protegidas;
los parámetros y las cabeceras de IP del cliente no alteran la cuota.


## RF07: edición de avistamientos propios

GET `/api/sightings/{id}/own` y PATCH `/api/sightings/{id}` reutilizan autorización,
validación, cuotas y transacción de edición, restringidas al subtipo avistamiento.
Las rutas de casos conservan su contrato y rechazan ese subtipo. El editor común
se abre desde la ficha en `/avistamientos/{id}/editar`; no consulta datos privados
en servidor ni los incorpora al HTML. La respuesta `?view=actions` incluye solo
revisiones y permite mostrar la acción exclusivamente al autor con cuenta activa.
La página queda cubierta por el gate TCP y las lecturas privadas por la cuota
existente de previsualización, además de volver a comprobar cuenta y autoría.

El guardado bloquea el aviso y comprueba ambas revisiones antes de modificarlo.
Conflicto devuelve 409; un fallo revierte también la posición. Se conserva la
entrada temporal original si no se edita. Movimiento intracelda conserva todos
los campos/revisión/fecha públicos. Se preservan publicación, autoría, visibilidad,
vínculo y foto salvo corrección explícita de esta. No se consulta ni escribe el
caso vinculado para editar: su cierre
u ocultación no impide corregir el avistamiento y no cambia su relación almacenada.
La proyección pública sigue omitiendo enlaces a casos ocultos. No hay cierre ni
reapertura de avistamientos. No se requieren cambios de esquema ni migraciones.


## RAS-006: consulta combinada y enlace público

`/api/cases` amplía solo la lectura de listado con tipo, especie e intervalo del
hecho/observación. `/api/losses` mantiene su lista de parámetros y forma de respuesta.
Los filtros nuevos se validan en servidor, rechazando parámetros ambiguos o inválidos;
la conversión temporal reutiliza `normalizeEvent`, zona IANA y resolución explícita
de horas repetidas. El filtro permite extremos iguales (un instante), y sus extremos
son inclusivos. SQL aplica solapamiento respetando `event_end_inclusive`; extremos
nulos no satisfacen un filtro de fecha. Publicación/actualización no sustituyen al hecho.

Concreción de RF10 autorizada: `lower(btrim(species))` coincide con el texto completo
del filtro normalizado del mismo modo, mediante SQL parametrizado. No se altera
texto almacenado ni se incorporan taxonomías, sinónimos o coincidencias parciales.
La regla es común a pérdida/hallazgo/avistamiento.

Se conservan visibilidad, casos activos, avistamientos visibles, 25 resultados por
página y orden existente: distancia a centro público si hay radio, publicación
descendente e identificador ascendente. Distancias y filtro espacial solo usan
`public_center`, nunca posición privada. No se requieren migraciones ni índices
nuevos para este alcance; no se acredita rendimiento objetivo sin medir RNF07.

Listado y mapa reciben la misma respuesta. Al aplicar/restablecer filtros se vuelve
a página 1. Se cancela la petición anterior y además se comprueba su secuencia;
respuestas antiguas no pueden sobrescribir resultados. Mientras se carga o ante
error no se muestran datos del filtro anterior. Reintentar usa la última consulta.

La acción de ficha copia únicamente `/avisos/{id}` en el origen actual. No conserva
query/hash ni usa servicios externos. Solo confirma tras resolver Clipboard.writeText;
fallo o API ausente presenta el enlace de solo lectura y seleccionable. Fichas
ocultas no se renderizan; casos cerrados visibles conservan su enlace público.
