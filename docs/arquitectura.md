# Arquitectura y garantías

Aplicación Next.js con PostgreSQL/PostGIS y un modelo interno de pérdidas.
El navegador dispone de la página inicial, controles de sesión, autenticación
y diagnóstico de disponibilidad; el modelo de pérdidas no se expone mediante rutas HTTP. Las credenciales, el pool SQL
y el almacenamiento privado permanecen en servidor.
Los módulos privados importan `server-only`. Las migraciones SQL versionadas
definen restricciones, índices, columnas generadas y triggers; Drizzle mapea
las tablas utilizadas por la aplicación y no reemplaza esas garantías.

## Persistencia y permisos

Aviso, caso y posición privada se guardan en una transacción. Las claves
foráneas diferidas impiden avisos incompletos. El modelo comprueba cuenta
activa y autoría; el rol administrativo no permite consultar posiciones ajenas.
Las operaciones internas de sustitución comprueban revisiones y bloquean filas.
Un fallo revierte datos y revisiones. La interfaz de edición y cierre aún no existe.

Las migraciones aplicadas se identifican mediante SHA-256 del SQL normalizado
a LF. No editar una migración aplicada: los cambios de esquema requieren otra
migración. La ejecución está serializada con un bloqueo transaccional.

## Ubicación pública y privada

La posición precisa usa WGS84 (EPSG:4326). La referencia pública es una celda
de 500 × 500 m en ETRS89/UTM 31N (EPSG:25831), con origen fijo (0, 0).
`floor(coordenada/500)` asigna bordes inferiores incluidos y superiores excluidos,
también para coordenadas negativas. PostgreSQL comprueba que la celda procede
de la posición privada. El centro y el polígono se convierten a WGS84 al responder.

Las pruebas SQL miden radios en metros respecto al centro público mediante
PostGIS e incluyen el límite. No usan posiciones privadas para corregir resultados.
El listado, la paginación y la previsualización de mapas pertenecen a un estado posterior.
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
