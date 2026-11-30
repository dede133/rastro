# Rastro

Aplicación web para organizar la búsqueda de animales perdidos mediante avisos y
ubicaciones públicas aproximadas, manteniendo la posición precisa en privado.

## Funcionalidades actuales

- Base de aplicación y comprobación de disponibilidad de PostgreSQL/PostGIS y almacenamiento privado.
- Modelo interno de pérdidas con posiciones privadas, cuadrícula pública, momentos inciertos y control de revisiones.

No incluye hallazgos, avistamientos, fotos, mensajes ni sugerencias automáticas.
Este estado no tiene autenticación, formulario, consulta pública de pérdidas,
mapas ni cuotas. El modelo solo se usa internamente y en pruebas.

## Tecnologías y requisitos

Next.js 16.4.6, React 19.3.1, TypeScript y PostgreSQL 18/PostGIS 3.7, Drizzle 0.45.4 y Temporal polyfill 0.5.1. Dependencias fijadas en el lockfile e imágenes Docker por digest.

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

## Pruebas

```powershell
npm run test:storage
npm run test:time
npm run test:sql-readiness
npm run test:model
npm run lint
npm run typecheck
npm run build
```

`test:model` requiere Docker con contenedores Linux. Crea una base aislada
con credenciales sintéticas y comprueba migraciones, integridad, privacidad,
concurrencia y persistencia; limpia únicamente sus recursos temporales.

Decisiones técnicas en [arquitectura](docs/arquitectura.md).
