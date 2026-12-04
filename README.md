# Rastro

Aplicación web para organizar la búsqueda de animales perdidos mediante avisos y
ubicaciones públicas aproximadas, manteniendo la posición precisa en privado.

## Funcionalidades actuales

- Base de aplicación y comprobación de disponibilidad de PostgreSQL/PostGIS y almacenamiento privado.
- Modelo interno de pérdidas y hallazgos con posiciones privadas, cuadrícula pública, momentos inciertos y control de revisiones.
- Acceso con Google, cuenta local, sesión y cierre con comprobación de revocación.
- Publicación de pérdidas, hallazgos y avistamientos con una fotografía opcional; ficha pública, listado paginado y mapa con búsqueda por radio.
- Filtros combinables de tipo, especie, momento y radio; copia del enlace público desde la ficha.
- Cuotas de publicación, previsualización y consulta.

No incluye mensajes ni sugerencias automáticas.
El autor puede editar especie, descripción, momento y ubicación de sus casos y
avistamientos desde la ficha. Solo los casos se pueden cerrar, con confirmación.
La fotografía se conserva por defecto; se puede añadir, sustituir o retirar al
guardar la edición. En avistamientos se conserva el vínculo.
Un caso cerrado visible mantiene su ficha y fotografía, y sale de las búsquedas activas.

El hallazgo informa de un animal encontrado o recogido cuyo responsable se desconoce;
si solo se ha visto, corresponde a un avistamiento. Publicación de hallazgos en
`/hallazgos/nuevo` y pérdidas en `/perdidas/nueva`, con un formulario compartido y
redirección a la ficha tras guardar. Listado y mapa consultan casos activos y avistamientos visibles,
con etiquetas y símbolos distintos, la misma paginación y radio públicos.

`/api/cases` admite ambos tipos (`kind: loss | finding` al publicar).
Las rutas `/api/losses` conservan su contrato exclusivo de pérdidas, incluidas
ficha e imagen; un identificador de hallazgo devuelve 404 en esas rutas.
Ambas familias comparten las cuotas por acción, cuenta u origen público.

Los avistamientos se publican en `/avistamientos/nuevo`, de forma independiente o
desde la ficha de una pérdida o hallazgo activo y visible. El vínculo no confirma
identidad ni implica recogida. Un cierre posterior conserva los avistamientos;
ocultar el caso retira su enlace y estado de sus fichas públicas.

POST `/api/sightings` recibe los campos comunes con `kind: sighting` y `caseId`
opcional. Comparte las cuotas y el tratamiento de fotografías existentes. La
consulta y las imágenes usan `/api/cases`; los contratos de casos existentes y
`/api/losses` se conservan. GET `/api/cases/{id}/sightings?page=1` pagina las
aportaciones visibles, incluso tras el cierre, por publicación descendente e
identificador, con 25 resultados por página. La edición propia usa
`/avistamientos/{id}/editar`, GET `/api/sightings/{id}/own` y PATCH
`/api/sightings/{id}`; permite corregir la fotografía y conserva vínculo y visibilidad.

GET `/api/cases` admite `kind`, `species` e intervalo `from`/`to`, además de
`page`, `longitude`, `latitude` y `radius`. Fechas locales con `zone` IANA
(Europe/Madrid por defecto) y desfases opcionales `fromOffset`/`toOffset` para horas
repetidas. Los extremos del filtro son inclusivos y se comparan con el momento
del hecho/observación; los días aproximados mantienen su final exclusivo y los
momentos desconocidos solo se excluyen al filtrar por fechas. Especie coincide
por texto completo, ignorando mayúsculas y espacios exteriores al comparar,
sin modificar los datos ni introducir equivalencias. `/api/losses` conserva sus
parámetros anteriores y su contrato exclusivo de pérdidas.

La ficha permite copiar su URL pública estable, también si el caso está cerrado.
La confirmación exige que el navegador complete la copia; si falla, muestra el
enlace seleccionable para copiarlo manualmente. No comparte parámetros, fragmentos
ni datos de sesión y no usa servicios externos.

## Tecnologías y requisitos

Next.js 16.4.6, React 19.3.1, TypeScript y PostgreSQL 18/PostGIS 3.7, Drizzle 0.45.4 y Temporal polyfill 0.5.1, Better Auth 1.7.27 y MapLibre 6.19.0/MapTiler y sharp 0.35.6. Dependencias fijadas en el lockfile e imágenes Docker por digest.

Node **24.22.3**, npm **11.20.0**, Docker con contenedores Linux y Compose ≥2.32
para Watch. Comprueba `node --version` y `npm --version`; `.node-version` no instala Node.

## Instalación

Desde la raíz:

```powershell
npm ci
npm run env:init
docker compose up -d --build --wait
docker compose exec app npm run db:migrate
docker compose exec app npm run check:db
docker compose exec app npm run check:storage
```

Abre http://localhost:3000. `/api/health` devuelve 200 cuando base y almacenamiento
están disponibles, y 503 si no lo están. La base local usa `127.0.0.1:54329`;
entre contenedores usa `db:5432`.

## Configuración

`.env.example` no contiene secretos. `env:init` crea `.env` con credenciales locales
aleatorias y conserva los valores existentes. No publiques `.env`, credenciales ni
datos de ejecución. Cambiar la contraseña en `.env` no modifica una base ya inicializada.

Para habilitar Google, configura el consentimiento en Google Cloud y crea un
cliente OAuth de aplicación web. Si la aplicación está en modo de prueba, añade
las cuentas que vayas a utilizar como usuarios de prueba. Usa el origen
`http://localhost:3000` y la redirección
`http://localhost:3000/api/auth/callback/google`. Completa `GOOGLE_CLIENT_ID` y
`GOOGLE_CLIENT_SECRET` en `.env`. Sin esos valores el acceso queda deshabilitado.
Conserva `BETTER_AUTH_SECRET` y `BETTER_AUTH_URL=http://localhost:3000`.
Guarda las credenciales únicamente en tu `.env` local; no las incluyas en Git
ni en variables `NEXT_PUBLIC_*`. `env:init` genera el secreto de sesión y conserva
la contraseña de base de datos existente.

`MAPTILER_API_KEY` es una clave web pública: restríngela a `localhost` en MapTiler.
El navegador consulta al proveedor directamente. Sin clave se muestran las zonas
sin calles. Los límites `RASTRO_PUBLISH_LIMIT`, `RASTRO_PREVIEW_LIMIT`,
`RASTRO_PUBLIC_LIMIT` y `RASTRO_RATE_WINDOW_SECONDS` se configuran en servidor.

Si cambias `NEXT_DIST_DIR`, añade también la nueva salida a `.gitignore`.
No sitúes el almacenamiento privado dentro de una salida de compilación.

Después de editar `.env`, recrea la aplicación:

```powershell
docker compose up -d --no-deps --force-recreate app
```

El entorno está preparado para HTTP local. Un despliegue público requiere adaptar
HTTPS, orígenes y configuración de cookies; no se presenta como despliegue listo.

## Ejecución y persistencia

`docker compose up --watch` sincroniza el código y reconstruye dependencias cuando
cambian. `docker compose down` conserva los volúmenes; `--volumes` borra sus datos.
Las migraciones se ejecutan explícitamente y sus archivos aplicados no deben editarse.

Para desarrollar con Node local, detén `app`, arranca `db` y usa `npm run dev`.
Para compilar y arrancar la aplicación compilada usa `npm run build` y `npm start`.
Usa estos scripts: la entrada Node aplica cuotas por IP TCP antes de Next.

## Fotografías y limpieza

Una fotografía opcional por aviso: JPEG, PNG o WebP estáticos, máximo
10.000.000 bytes y 50.000.000 píxeles. Puedes previsualizarla, cambiarla o retirarla
antes de publicar. Se aplica orientación y se genera una sola copia WebP de calidad
80, encajada en 2048 × 2048 sin recortar ni ampliar; el original y sus metadatos
no se conservan. Evita contactos, personas o direcciones visibles en la propia imagen.

La copia reside en el volumen privado y se sirve mediante una ruta que comprueba
la visibilidad del aviso. No hay galería; el autor puede cambiar la fotografía al editar.
Una subida ocupa la reserva del proceso desde la recepción: otra recibe 503 con
espera indicada; no se encola. El tratamiento usa un hijo con límite de 10 segundos.
Si la solicitud se cancela antes de guardar, se detienen recepción y tratamiento;
se espera al cierre del hijo antes de liberar la reserva. Una confirmación SQL ya
iniciada conserva el manejo de resultado incierto descrito debajo.
El multipart tiene recepción máxima de 30 segundos y límites propios de cuerpo,
campos y cabeceras; los JSON de otras operaciones mantienen 24 KiB.

Para revisar archivos de fotografías sin referencia, usando la misma base y volumen:

```powershell
docker compose exec app npm run photos:clean
```

Por defecto **simula**. Para aplicar la limpieza revisada:

```powershell
docker compose exec app npm run photos:clean -- --apply
```

Solo considera archivos propios con más de 24 horas sin referencia en base; conserva
las fotos de avisos ocultos/cerrados, enlaces y archivos ajenos. Usa exclusión frente
a publicaciones activas y falla sin borrar si no puede comprobar SQL. No es una
tarea periódica ni elimina los datos de un aviso. Tras un guardado incierto puede
quedar una copia privada para esta reconciliación: no se anuncia éxito ni se borra
una imagen posiblemente referenciada. Los reenvíos no son idempotentes; si se pierde
la respuesta, comprueba el listado antes de publicar otra vez.

## Pruebas

```powershell
npm run test:storage
npm run test:time
npm run test:sql-readiness
npm run test:env
npm run test:auth-signout
npm run test:auth
npm run test:notices:unit
npm run test:notices
npm run test:cases
npm run test:sightings
npm run test:sightings:edit
npm run test:search:unit
npm run test:search
npm run test:maps
npm run test:quotas:unit
npm run test:quotas
npm run test:photos:unit
npm run test:photos
npm run test:photos:browser
npm run test:photos:http
npm run test:model
npm run lint
npm run typecheck
npm run build
```

Las pruebas de integración requieren Docker. Las de navegador requieren Chromium:
`npx playwright-core install chromium`. Usan recursos aislados y datos sintéticos;
no necesitan credenciales reales de Google ni MapTiler.

Estas pruebas no realizan un acceso real en Google. Para comprobarlo manualmente,
configura tus credenciales locales, recrea `app`, abre `http://localhost:3000`
y usa «Continuar con Google». Comprueba el retorno a Rastro, la recarga con
sesión, el cierre y un acceso posterior con la misma cuenta. Ese recorrido
requiere validación manual y no se da por probado mediante las fixtures.

La cartografía real de MapTiler y la restricción efectiva de su clave por origen
tampoco se han validado en esta copia. Las pruebas automatizadas sustituyen al
proveedor por respuestas sintéticas.

Decisiones técnicas en [arquitectura](docs/arquitectura.md) y alcance de las [pruebas](docs/pruebas.md).
