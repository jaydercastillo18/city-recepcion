# CITY Recepción · KaliHub

[Explorar demostración](https://city-recepcion-demo-kalihub.netlify.app/) · [Capturas de Chromium](screens)

Un equipo de almacén puede localizar una remesa, contrastar cantidades, registrar cajas con cámara o lector y documentar diferencias antes del cierre. El historial y los informes descargables facilitan la revisión de cada entrega.

## Recorrido

1. Pulsa «Explorar demostración» y abre KH-2401.
2. Busca 74000000 o usa la recepción rápida. El lector manual requiere confirmar «+1 caja». La cámara admite lectura automática.
3. Consulta Movimientos, vuelve al panel y descarga PDF o CSV. Restablecer descarta los cambios de este perfil de navegador.

## Arquitectura y reproducción

Desde 5475034, Next.js 16.4.0. Con Node 24 ejecuta `npm ci` y `bash demo/build.sh` desde la raíz en un clon limpio. Publica exclusivamente la carpeta out generada. El script adapta en un directorio temporal los componentes originales de búsqueda, historial, recepción normal, cierre y escaneo rápido. Si se actualiza el origen, revisa las sustituciones de build.sh, en particular el bloque de exportación. El build estándar del repositorio corresponde a la aplicación original.

La demo utiliza 300 productos, 15 proveedores y ocho remesas ficticias con movimientos. Sustituye las acciones remotas por almacenamiento en el origen del navegador. No usa Supabase, API propia, autenticación, importaciones reales ni datos de personal. Los cambios se comparten entre pestañas del mismo perfil. Un dispositivo compartido requiere restablecer al terminar. No guardar datos reales. El historial local es modificable. La recepción en cámara requiere permiso y HTTPS. El modo OCR no está validado.

## Pruebas

`npm test`, `npm run lint`, `npx tsc --noEmit` y compilación independiente. Para Playwright instala playwright aparte y define CHROMIUM con la ruta del ejecutable. Ejecuta `CITY=https://city-recepcion-demo-kalihub.netlify.app/ node demo/e2e.mjs` para navegación, entrada manual, aislamiento, recarga, reinicio y descargas. Para cámara usa demo/camera.mjs con CAMERA apuntando a un vídeo Y4M de Code 128 con valor 74000000, CAPTURES a una carpeta de salida y CITY a la URL base con barra final. Las capturas usan anchos de 390, 820 y 1440 px.
