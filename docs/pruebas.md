# Comprobaciones

Las pruebas usan datos sintéticos. Ninguna prueba automatizada verifica el
consentimiento o la entrada real en Google: esa comprobación requiere una cuenta
y un cliente OAuth propios. Los casos de navegador usan sesiones sintéticas.

Las pruebas rápidas verifican tiempo/DST, configuración de entorno, almacenamiento,
revocación de sesión, validación y cuotas. Las pruebas de integración comprueban
PostgreSQL/PostGIS y rutas HTTP reales: restricciones, transacciones, permisos,
privacidad, revisiones concurrentes, persistencia tras recreación y recuperación
de cuotas. El proveedor cartográfico se sustituye por respuestas sintéticas.

`scripts/test-model.mjs` crea un proyecto Compose con nombre aleatorio, puertos
libres, credenciales nuevas y volúmenes exclusivos. Comprueba sus etiquetas antes
de limpiar. Conserva la huella de `.env` y las identidades de contenedores y
volúmenes preexistentes. La captura de persistencia contiene solo una huella,
no publica filas de datos. No ejecutar los archivos de integración directamente
contra una base habitual: sus guardas exigen el entorno aislado.

Los modos de modelo, autenticación y avisos repiten la migración y comparan el
contenido tras recrear sus contenedores conservando volúmenes. Mapas y cuotas
tienen recorridos específicos y no repiten esa comprobación de persistencia.

La prueba de encuadre usa el lienzo sin cartografía de fondo y mide la proporción
dibujada respecto al fondo, sin depender del verde de la interfaz. No sustituye una
revisión visual ni una auditoría completa de accesibilidad. Las pruebas de teclado
y tamaños de pantalla son comprobaciones parciales.

Los comandos disponibles y sus requisitos están en el [README](../README.md).
No se incluyen resultados históricos ni se afirma una validación no ejecutada.

## Fotografías

`test:photos:unit` verifica contenido/formatos estáticos, byte exacto y exceso,
50 millones de píxeles y exceso, orientación, metadatos, rechazo de animaciones,
reserva única y límites de multipart sin confiar en Content-Length.
Las fixtures se generan; no se guardan fotografías personales en el repositorio.

`test:photos` trabaja dentro de app Docker aislada: HTTP real y sesiones sintéticas,
autoría, subida de 10 MB, permisos, URL directa/HEAD, visibilidad, fallo de disco y
SQL, COMMIT incierto, simulación y aplicación segura de limpieza, concurrencia y
persistencia de referencias/bytes tras recrear contenedores. Pausa un hijo propio
para comprobar su terminación al plazo y ausencia de transacción durante tratamiento.
Registra medidas para imágenes sintéticas de 50 MP y los recursos cgroup del entorno;
son muestras, no una garantía de rendimiento o memoria para todas las imágenes.

`test:photos:browser` comprueba selección, retirada y conservación de campos ante
error, envío real, ficha visitante y recarga en 360 × 800 y 1280 × 720 con ambas
orientaciones. Guarda capturas locales en `test-results/photos` (ignorado), o en
`RASTRO_PHOTO_EVIDENCE_DIR` si se configura para el ejecutor de pruebas. El puerto
aleatorio de transporte usa el origen canónico del piloto como los tests de avisos;
no se amplía la lista de orígenes de la aplicación. No completa OAuth ni carga
MapTiler real. No equivale a una auditoría completa de accesibilidad.

## Regresiones de la revisión de fotografías

Las pruebas específicas rechazan las dos variantes reproducidas de nombre/cabecera
Content-Disposition duplicados; incluyen texto cuyo tamaño UTF-8 decodificado supera
24 KiB aunque los bytes originales no lo hagan, antes de interpretar JSON.
Se verifican cancelación previa, durante lectura y durante el hijo: terminación y
recogida, ausencia de aviso/archivo nuevo, limpieza de listeners, reutilización de
la reserva y ausencia de promesas rechazadas sin manejar. Una señal antigua no
puede liberar una reserva nueva. La prueba de timeout también comprueba listeners.
Se conserva otra prueba en la que se cancela durante un COMMIT incierto ya
confirmado: referencia y bytes se conservan; no se borra por asumir rollback.

La concurrencia usa dos imágenes de colores y dimensiones distintos y verifica
para cada aviso descripción, clave exclusiva, dimensiones y hash de sus bytes.
El recorrido de navegador comprueba File.type vacío y application/octet-stream
reales en el DOM, con JPEG válido, y completa la publicación/consulta de ambos.
Son regresiones con datos sintéticos y no sustituyen las validaciones reales pendientes.

`test:photos:http` usa `compose.notices-test.yaml` y compila una salida separada
antes de arrancar la entrada HTTP de producción en otro proceso. Un observador
exclusivo de pruebas pausa el primer hijo real al recibir su evento de arranque;
la publicación ya ha pasado por TCP, sesión, multipart y reserva del servidor.
Se comprueban PID/estado detenido y un 503 concurrente antes de cerrar el socket
del cliente. La prueba espera el evento close del hijo, exige SIGKILL y ausencia
del PID (también de la lista de hijos, sin zombi) antes de cinco segundos, comprueba
que no aumentan avisos/casos/posiciones/referencias/archivos y completa después
una publicación HTTP con 201. No llama al controlador ni aborta su Request.
La pausa no cambia el tratamiento de producción: el preload solo se carga desde
esta prueba, exige IPC y destino aislado. La prueba anterior del Request/controlador
y las regresiones de COMMIT incierto siguen siendo comprobaciones separadas.

## Validación manual pendiente

No se ha ejecutado en esta copia el recorrido real de Google con consentimiento,
retorno y sesión. Tampoco se ha validado la carga real de cartografía ni las
restricciones de origen con una clave real de MapTiler. Tras configurar ambas
integraciones localmente, se deben comprobar esos recorridos sin guardar sus
credenciales en Git. Las pruebas automatizadas descritas utilizan fixtures.

## Hallazgos y compatibilidad de pérdidas

Las suites existentes incorporan publicación de hallazgos con/sin foto, autoría y
estado inicial, cuatro precisiones temporales, validación, privacidad, visibilidad,
consulta mixta, paginación e invariancia intracelda. Se comprueba que `/api/losses`
no acepta el tipo en el cuerpo antiguo ni devuelve hallazgos o sus imágenes, y
que `/api/cases` requiere un tipo permitido. Los presupuestos privados se verifican
alternando servicios/rutas y tipos; las cuotas públicas se prueban mediante TCP
real alternando prefijos y peticiones HEAD. La previsualización es compartida.

La prueba de fotografías aplica primero 0001–0003, guarda una pérdida y una foto
tratada real, y después aplica 0004 dos veces: compara todas sus filas y los bytes
servidos. La recreación posterior conserva referencias y archivos, incluidos los
hallazgos. El navegador verifica redirección a ficha de ambos tipos y hallazgo sin
foto, errores, selección/retirada de imagen, consulta visitante, leyenda del mapa
y ausencia de desbordamiento en móvil/escritorio. Las capturas son sintéticas y
la cartografía no se configura en ese recorrido; no acreditan MapTiler real.


## Edición y cierre de casos propios

`npm run test:cases` utiliza el ejecutor común con proyecto/puertos/volúmenes
aleatorios y sesiones sintéticas, sin tocar datos habituales. Comprueba pérdidas
y hallazgos mediante HTTP: campos editables y validación, origen, ausencia de
sesión, otra cuenta y administración sin acceso por rol, revisiones desactualizadas,
dos ediciones simultáneas (200/409), movimiento intracelda con respuestas públicas
idénticas, cambio de zona pública y conservación de publicación y fotografía.
Comprueba cierre transaccional, incremento público, fecha, repetición idempotente,
exclusión de búsqueda activa y ficha/imagen visible conservadas. Un fallo SQL
revierte edición/cierre; corregir un cerrado oculto no lo reabre ni lo restablece.
La recreación compara todas las tablas del dominio y las referencias de imágenes.

Chromium recorre edición, error de validación, conflicto sin perder campos,
recarga explícita, guardado con teclado, cancelación y confirmación de cierre
a 1280 × 720 y 360 × 800. Capturas locales en `test-results/ras005`, ignoradas.
No completa OAuth, MapTiler real ni el estudio de usabilidad RNF06. La validación
manual conjunta del incremento anterior queda a cargo de Roger.


## Avistamientos

`npm run test:sightings` usa recursos Docker aislados y sesiones sintéticas.
Comprueba publicación independiente y vinculada, incertidumbre temporal, permisos,
validación, cuotas compartidas, fotografías tratadas, consulta y privacidad.
Incluye destinos inexistentes, avistamientos usados como destino, casos ocultos
y cerrados, rollback diferido de aviso/relación/posición/foto y carreras con cierre
u ocultación bajo bloqueo real. La consulta de relacionados comprueba orden,
paginación de 25 y visibilidad propia. La recreación y migración repetida comparan
las tablas, incluida la relación nueva.

Chromium recorre los formularios y fichas a 1280 × 720 y 360 × 800, publicación
con/sin foto, teclado, errores sin perder campos ni selección de imagen y conversión
explícita a independiente tras perder disponibilidad el destino. Google no se
contacta y MapTiler no se configura: no acreditan integraciones reales ni RNF06/07.

La regresión `test:quotas` cubre además `/avistamientos/nuevo?caso=…` mediante
HTML y RSC: acceso normal, presupuesto compartido con API/fichas, parámetros y
cabeceras falsas sin evasión, y 429 previo al render. Un bloqueo de `notice` en
PostgreSQL retiene una consulta de control permitida; las peticiones limitadas
responden sin añadir consultas bloqueadas. Usa límites pequeños en Docker aislado.


## RF07: edición de avistamientos

`npm run test:sightings:edit` usa sesiones y recursos Docker aislados. Comprueba
propietario/visitante/otra cuenta/administración/suspensión, respuestas privadas,
validación, inmutables, revisión pública/privada obsoleta, dos ediciones concurrentes
y rollback de datos/posición. Compara respuesta y fecha/revisión públicas ante
movimientos intracelda, cambio de zona, foto y vínculo conservados, visibilidad
propia y casos vinculados cerrados/ocultos sin modificaciones en el caso.

Chromium recorre carga autenticada, errores de validación/conexión, conflicto,
recarga explícita y guardado con teclado en móvil y escritorio. Comprueba que
visitantes y otras cuentas no reciben la acción de editar y que la posición no
aparece en HTML público. Las regresiones de casos y publicación/consulta existentes
verifican compatibilidad. Son pruebas sintéticas; no acreditan Google/MapTiler
reales, aceptación humana, usabilidad RNF06 ni rendimiento RNF07.


## RAS-006: filtros públicos y copia

`npm run test:search:unit` comprueba parámetros, combinación, intervalos y cambios
horarios sin ampliar el contrato de pérdidas. `npm run test:search` usa Docker
aisladamente: tipos/especie completa parametrizada, conservación del texto, rechazo
de parciales, límites temporales inclusivos/exclusivos, días de 23/25 horas,
desconocidos, tiempo del hecho, radio público e invariancia intracelda, ocultos,
casos cerrados, orden estable y páginas de 25. No depende de proveedores reales.

Chromium recorre filtros/restablecimiento/paginación y errores a 360 × 800 y
1280 × 720, con mapa y listado sobre la misma selección. Una respuesta anterior
se resuelve después de la nueva ignorando la cancelación para comprobar la secuencia.
La copia usa Clipboard simulado para confirmar URL sin query/hash, denegación y
API ausente con alternativa manual; no modifica el portapapeles del usuario.
Las capturas y sesiones son sintéticas y no acreditan aceptación humana ni RNF06/07.

## CU04: fotografía en edición propia

`npm run test:photos:edit` verifica añadir, conservar, sustituir y retirar en
pérdida/hallazgo/avistamiento; autoría y cuenta activa, contenido inválido y
multipart contradictorio, revisiones pública/privada, concurrencia, rollback y
COMMIT incierto, cancelación del hijo, cuota compartida y exclusión con limpieza.
Comprueba estado, publicación, vínculos y referencias/archivos, también con casos
cerrados/ocultos y GET/HEAD públicos/privados. Reutiliza el procesamiento existente.
Las suites de casos y edición de avistamientos incluyen el recorrido real de
fotografías en móvil/escritorio, selección cancelable y conservada ante errores y
conflictos. Cada ejecutor usa un proyecto aislado y limpia solo recursos propios
tras comprobar identidad. No modifica publicaciones habituales ni acredita
aceptación manual, OAuth/MapTiler reales o los criterios completos de RF04/RF07.
