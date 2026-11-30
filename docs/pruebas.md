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

## Validación manual pendiente

No se ha ejecutado en esta copia el recorrido real de Google con consentimiento,
retorno y sesión. Tampoco se ha validado la carga real de cartografía ni las
restricciones de origen con una clave real de MapTiler. Tras configurar ambas
integraciones localmente, se deben comprobar esos recorridos sin guardar sus
credenciales en Git. Las pruebas automatizadas descritas utilizan fixtures.
