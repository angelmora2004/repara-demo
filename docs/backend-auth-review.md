# Backend Apps Script: implementación y habilitación

Backend en TypeScript para las ocho hojas existentes. El inicializador ya fue ejecutado por el usuario; el nuevo backend incorpora autenticación y operaciones, con la API deshabilitada por defecto. El usuario creó el primer administrador y se verificó `REPARA_ADMIN_CREATED` en el registro de Google. La interfaz de módulos consume la API a través del adaptador del frontend.

## Compilar y verificar

Desde `apps-script/`:

```powershell
npm.cmd install --ignore-scripts
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

El compilador genera `build/apps-script/Backend.js` y una copia `.txt` para transferir mediante el navegador. Ambos están ignorados por Git. Copiar su contenido a **Backend.gs**, conservando **Repara.gs**, que define las ocho hojas. No pegar TypeScript directamente en Apps Script.

## Habilitación por etapas

1. Mantener Sheets restringido y acceso al proyecto limitado a responsables de confianza. Las cuentas técnicas de la aplicación no requieren acceso directo a Sheets ni al editor.
2. Ejecutar `benchmarkReparaAuth` desde el editor como propietario. Comprueba el vector PBKDF2 a 600.000 iteraciones y rechaza tiempos de 20 segundos o más. Solo guarda el marcador `AUTH_BENCHMARK` tras aprobar. No usar contraseñas reales en esta medición.
3. El propietario introduce `INITIAL_ADMIN_EMAIL` y `INITIAL_ADMIN_PASSWORD` directamente en Script Properties. Ejecutar `bootstrapReparaAdmin` una única vez: crea el administrador y elimina ambas propiedades. No compartir la contraseña en chat, código o registros. `AUTH_SECRET` no se utiliza.
4. Preparar un despliegue web ejecutado como propietario. La publicación y sus permisos requieren revisión antes de confirmar: una URL de biblioteca no es una URL de API `/exec`.
5. Probar desde el origen HTTPS del frontend con un POST `transport.probe` (sin credenciales ni token). Se requiere respuesta JSON legible que devuelva el mismo nonce. No usar `no-cors`, JSONP, tokens en URL ni asumir CORS por una prueba de terminal.
6. Solo después de validar el transporte, el propietario establece `TRANSPORT_VALIDATED=true` y `API_ENABLED=true` en Script Properties. Antes de eso, `doPost` solo permite la prueba inocua; las operaciones devuelven un error.

La marca de benchmark valida compatibilidad y duración, no sustituye una revisión de seguridad ni una prueba completa de acceso desde el navegador. El propietario debe repetirla al actualizar el algoritmo, biblioteca o parámetros.

## Seguridad implementada

| Tema | Comportamiento |
| --- | --- |
| Contraseñas | PBKDF2-HMAC-SHA256, 600.000 iteraciones, 32 bytes; biblioteca `@noble/hashes` fijada en lockfile; sal única, algoritmo y parámetros versionados. 8–256 caracteres Unicode; rechazo explícito fuera de límites, sin truncamiento. |
| Aleatoriedad | Dos `Utilities.getUuid()` para token y sal. Google documenta equivalencia con Java `UUID.randomUUID()`. SHA-256 del token en Sessions; nunca token crudo persistido. |
| Sesiones | 12 horas exactas, sin renovación. Cada solicitud valida usuario activo y asignación vigente. Logout y cambio administrativo de contraseña revocan las sesiones; la caché de validación (60 s) y su semántica de revocación se documentan en Latencia. |
| Intentos | Contadores persistentes en Configuración bajo `security:`: 40 fallos globales y 5 por bucket de correo cada 15 minutos. Solo los intentos fallidos consumen cupo; un login exitoso no incrementa contadores. El corte ocurre antes de verificar credenciales para frenar la fuerza bruta: durante la ventana, un bucket lleno puede rechazar una contraseña correcta (bloqueo dirigido) y 40 fallos bloquean todo el login (DoS temporal). Suavizarlo exigiría verificar igual bajo límite (intentos ilimitados) o señales adicionales no disponibles. 64 buckets acotan almacenamiento; colisiones pueden limitar usuarios distintos. Se necesita ajuste con volumen real. |
| Navegador | Token solo en memoria: recargar exige iniciar sesión. POST `text/plain`, CORS normal y redirecciones verificables. No se promete una cookie HttpOnly propia. XSS puede leer la credencial activa. |
| Autorización | Backend determina identidad y rol. Técnico ve únicamente asignadas; crea clientes y reparaciones, registra diagnósticos y estimados, y solicita la cancelación sin cancelar. Administrador asigna, modifica costo final y aprueba o rechaza solicitudes de cancelación. Campos desconocidos se rechazan. |
| Secretos | ImgBB exclusivamente Script Properties y cuerpo POST a ImgBB. Errores externos se reemplazan por códigos. Sin registros de eventos o respuestas crudas. |
| Imágenes | Permiso aprobado para administrador y técnico asignado. PNG/JPEG hasta 2 MiB, enviados únicamente por Apps Script. Referencias guardadas en Actividad; consulta `images.list` con autorización actual y baja `images.delete` sin borrar el archivo de ImgBB ni la fila de la subida. No se han subido imágenes reales. |

## Contrato de solicitudes

`{action, token, data, request_id}`. Login omite token. Las mutaciones necesitan `request_id` único de 16–80 caracteres alfanuméricos, guiones o guion bajo. Respuestas: `{ok:true,data}` o `{ok:false,error:{code}}`; Apps Script devuelve los errores de negocio dentro del JSON, no mediante códigos HTTP personalizados.

Lecturas: `auth.me`, `clients.search`, `clients.list` (admin), `repairs.list`, `repairs.get`, `repairs.cancellation`, `diagnoses.list`, `images.list`, `dashboard.get`, `activity.list`, `users.list` (admin), `technicians.list` (admin), `settings.list` (admin). Listados paginados con `offset` y `limit` de 1–100; búsqueda de clientes exige al menos dos caracteres y proyecta solo ID, nombres y teléfono. `images.list` responde `{items: [{id, url, repair_id, version}]}`: `id` es la fila de Actividad de la subida (referencia estable), `version` la versión de la reparación al subirse y solo se proyectan esos cuatro campos aunque el ledger se edite a mano.

Las filas de reparación que se devuelven al cliente (`repairs.get`, `repairs.list` y los resultados de las mutaciones de Reparaciones, incluidos los reintentos idempotentes) incluyen dos campos derivados en lectura: `technician_name` (nombre visible de la ficha del técnico asignado) y `customer_name` (nombre y apellido del cliente). No agregan columnas ni exponen correo, teléfono u otros datos: se resuelven con las hojas ya autorizadas y la caché por solicitud. Sin asignación, o si la ficha o el cliente referenciado no existe, el valor es una cadena vacía. El técnico solo recibe nombres de sus reparaciones asignadas; el administrador, de todas.

Mutaciones: `auth.logout`, `clients.create/update/delete`, `repairs.create/update/assign/status/delete`, `repairs.cancel_request/cancel_approve/cancel_reject`, `diagnoses.create`, `images.upload`, `images.delete`, `users.create/update/password`, `technicians.create/update`, `settings.set`. Actualizaciones y borrados exigen la versión vigente. `users.update` permite activar/desactivar; no inventa una política de cambio de rol. No hay recuperación pública de contraseña: el administrador puede restablecerla con revocación de sesiones.

El usuario aprobó la secuencia técnica recibido → en diagnóstico → esperando aprobación → en reparación → listo para entrega. Entrega, retrocesos y cancelación directa son administrativos; además, el técnico asignado puede solicitar la cancelación y el administrador resolverla (2026-12-09). Las fotos pueden subirse y consultarse por administrador/técnico asignado; la referencia de ImgBB queda en Actividad sin nueva pestaña. Una URL de ImgBB puede ser accesible por quien ya la conoce: retirar acceso en REPARA impide nuevas consultas, no vuelve privada ni revoca una URL externa. No subir material sensible sin revisar ese límite. Los duplicados de clientes se conservan como registros independientes, sin fusión automática: `clients.create` y `clients.update` rechazan con `ALREADY_EXISTS` el mismo teléfono normalizado (solo dígitos) o el mismo correo no vacío (recortado y en minúsculas) que otro cliente; una edición ignora su propio id y solo rechaza un conflicto nuevo (dos filas históricas duplicadas entre sí se pueden editar conservando el campo compartido), y la regla aplica también al técnico que crea clientes. Los importes USD aceptan hasta dos decimales y no negativos; son una decisión técnica del adaptador, pendiente de confirmar antes de persistir datos reales.

## Cancelación con solicitud del técnico

Representación sin cambios de esquema: la solicitud se deriva de Actividad (ocho hojas intactas). Una fila committed `repairs.cancel_request` abre la solicitud; `repairs.cancel_approve`, `repairs.cancel_reject` o el cierre administrativo de la reparación (estado entregado o cancelado) la resuelven. Manda la última fila del ledger, cuyo orden es el de escritura bajo ScriptLock. No se lee ningún campo nuevo de Reparaciones.

| Acción | Payload | Autorización | Resultado | Errores propios |
| --- | --- | --- | --- | --- |
| `repairs.cancel_request` | `{id, version}` | Solo el técnico asignado que ve la reparación | Fila de reparación sin cambios (misma versión) | `NOT_FOUND` (ajena o no asignada), `FORBIDDEN` (administrador u otro rol), `ALREADY_REQUESTED`, `INVALID_STATUS`, `CONFLICT` |
| `repairs.cancel_approve` | `{id, version}` | Solo administrador | Reparación con `status=cancelled` y versión incrementada | `NO_PENDING_REQUEST`, `INVALID_STATUS`, `CONFLICT` |
| `repairs.cancel_reject` | `{id, version}` | Solo administrador | Fila de reparación sin cambios (misma versión) | `NO_PENDING_REQUEST`, `INVALID_STATUS`, `CONFLICT` |
| `repairs.cancellation` | `{id}` | Administrador o técnico asignado (igual que `repairs.get`) | `{repair_id, pending: null \| {activity_id, requested_by, requested_at}}` | `NOT_FOUND` |

Reglas: una reparación entregada o cancelada no admite solicitudes (`INVALID_STATUS`); una sola solicitud pendiente por reparación; el rechazo permite volver a solicitarla; solicitar o rechazar no modifica estado, costos ni versión; aprobar es la cancelación efectiva. El técnico sigue sin poder usar `repairs.status` para poner `cancelled`, y el administrador conserva la cancelación directa. Los códigos `ALREADY_REQUESTED`, `NO_PENDING_REQUEST` e `INVALID_STATUS` están mapeados en la interfaz con mensajes propios. `requested_by` es el ID de usuario del solicitante, visible también en Actividad.

## Fotos: consulta y baja

La representación sigue sin hoja nueva: cada fila committed `images.upload` de Actividad es una foto y su `id` de fila es la referencia estable. Una baja es otra fila committed `images.delete` con `audit.image_id`; `images.list` excluye las subidas con baja confirmada. No se borran filas de Actividad.

| Acción | Payload | Autorización | Resultado | Errores propios |
| --- | --- | --- | --- | --- |
| `images.list` | `{id}` (reparación) | Administrador o técnico asignado | `{items: [{id, url, repair_id, version}]}` | `NOT_FOUND` |
| `images.upload` | `{repair_id, version, image}` | Administrador o técnico asignado | `{url, repair_id, version}` con la reparación incrementada | `INVALID_IMAGE`, `CONFIGURATION_REQUIRED`, `IMAGE_UPLOAD_FAILED`, `CONFLICT` |
| `images.delete` | `{repair_id, image_id, version}` | Administrador o técnico asignado | Fila de reparación actualizada (versión+1) | `NOT_FOUND`, `CONFLICT` |

`images.delete` valida la versión vigente de la reparación antes de la foto: con una versión obsoleta responde `CONFLICT`; con la vigente, una foto ya borrada, inexistente o de otra reparación responde `NOT_FOUND` (igual que una reparación no visible). El reintento con el mismo `request_id` devuelve el resultado registrado sin duplicar la baja. No se intenta borrar el archivo de ImgBB porque el backend nunca guardó `delete_url`: la URL externa sigue accesible para quien la conozca, como ya se documenta para las fotos subidas.

Refuerzos acotados en esta revisión: `repairs.create` persiste el ID canónico del cliente encontrado en la hoja (antes guardaba el valor recibido, que podía diferir por espacios y romper relaciones como `clients.delete`); `images.list` proyecta solo los cuatro campos del contrato aunque el ledger se edite a mano; `images.upload` rechaza base64 de longitud inválida como `INVALID_IMAGE` (antes podía caer en un error genérico del servicio) y traduce respuestas ilegibles o con otra forma del proveedor a `IMAGE_UPLOAD_FAILED`; el punto de entrada trata un `postData` sin contenido como solicitud inválida.

## Consistencia, reintentos y recuperación

Las mutaciones (login, logout, escrituras y bootstrap) obtienen ScriptLock; las lecturas puras (`auth.me` y las acciones de consulta) no lo toman porque nunca escriben en Sheets y la interfaz abre el detalle con varias en paralelo. Se descartó ampliar la espera del lock: solo reduce la probabilidad del choque, serializa lecturas independientes y cualquier límite fijo puede superarse con una escritura lenta (por ejemplo, una subida a ImgBB). Las mutaciones primero escriben Actividad con `phase=prepared`, aplican el registro y completan `phase=committed`. Los reintentos conservan `request_id`; mismo actor, acción y datos devuelven el resultado registrado sin duplicar. Se comprueba otra vez el acceso actual a la reparación. Operaciones que contienen contraseñas no guardan huella del payload (`fingerprint` vacío) para no dejar fuera de Usuarios un verificador atacable: por eso un reintento con el mismo `request_id` responde `CONFLICT` en lugar del resultado registrado. Límite: si se pierde la respuesta, el cliente no puede saber si la operación se aplicó; debe verificarse en Usuarios/Actividad antes de repetirla con otro `request_id`.

Sheets no ofrece una transacción entre pestañas. Un fallo con Actividad `prepared` bloquea mutaciones posteriores con `RECOVERY_REQUIRED`. El propietario debe comparar el registro con el cambio sanitizado `before/after`, completar o revertir manualmente según el estado real y documentar la resolución antes de marcar la actividad como resuelta. No borrar la evidencia ni reintentar con otro ID sin revisión. No existe recuperación automática todavía.

Como las lecturas no toman el lock, una consulta puede solaparse con una escritura en curso y observar por un instante la fila ya aplicada mientras Actividad aún dice `prepared` (o al revés). No debilita autorización ni idempotencia: cada lectura revalida permisos contra el estado vigente, `images.list` y `activity.list` solo devuelven filas `committed`, los reintentos y la recuperación corren bajo el lock y las lecturas nunca reparan ni abandonan filas del ledger.

Las cadenas potencialmente interpretables como fórmulas se escriben apostrofadas. No se borran clientes con reparaciones ni reparaciones con diagnósticos; historial de actividad se conserva. No se eliminan usuarios, técnicos ni sesiones automáticamente mientras no exista política de conservación aprobada.

## Latencia: perfil por solicitud y cachés

Mediciones reales contra el despliegue vigente antes de estos cambios (2026-12-09, desde una máquina del equipo; la URL del despliegue no se guarda en el repositorio):

| Solicitud | Tiempo |
| --- | --- |
| `transport.probe` (no toca datos) | 1044–1874 ms |
| `auth.me` sin token | 5152–6685 ms |
| Acción inválida que muere en autenticación | 6242–7023 ms |

El piso de transporte de Apps Script es ~1–2 s por solicitud; el resto se iba en abrir la planilla y leer hojas. Perfil estático de llamadas remotas por solicitud, antes de los cambios:

- Apertura incondicional de la planilla: `DriveApp.getFileById`, `getSharingAccess`, `SpreadsheetApp.openById` y `getSheets`.
- Ocho validaciones de encabezado: por hoja, `getSheetByName` + `getLastRow` + `getLastColumn` + `getRange().getValues()`.
- Validación de sesión: lectura completa de `Sessions` y de `Usuarios`.
- Escrituras: cada `put`/`remove` releía la hoja completa para ubicar la fila.

Cambios aplicados:

1. **Apertura perezosa**: el adaptador de almacenamiento recibe una función `open` y solo abre la planilla en el primer acceso real a datos. Una solicitud que falla antes (token ausente o inválido, JSON inválido, acción desconocida sin sesión) ya no paga Drive ni Sheets.
2. **Una sola lectura de propiedades** por solicitud (`getProperties()` en lugar de una llamada por clave).
3. **Validación de encabezados fusionada con la lectura**: `Store.all` valida el encabezado dentro de la misma lectura de rango que ya necesitaba, en lugar de prevalidar las ocho hojas en cada solicitud. Una hoja que la solicitud no usa ya no bloquea acciones no relacionadas; la primera lectura de esa hoja sí falla con `SCHEMA_MISMATCH`.
4. **Caché por solicitud en el adaptador**: cada hoja se lee una vez por ejecución y `put`/`remove` actualizan la entrada solo después de una escritura confirmada. Las mutaciones corren bajo ScriptLock, así que la caché de una ejecución no puede quedar desfasada respecto de otra escritura.
5. **Caché de validación de sesión** en `CacheService` (compartida entre ejecuciones), TTL de 60 s. Guarda únicamente `user_id`, `created_at`, `expires_at` y la versión del usuario; nunca el token crudo.

### Semántica de revocación de la caché de sesión

| Evento | Efecto | Ventana máxima |
| --- | --- | --- |
| Logout | se borra la entrada de ese token | 0 s; solo una ejecución concurrente que repueble la caché justo después de la revocación puede extenderla hasta el TTL |
| Cambio de contraseña | sube la versión del usuario; la entrada se descarta en la misma solicitud | inmediata |
| Desactivación de la cuenta | `active` y el rol se comprueban siempre contra la fila vigente | inmediata |
| Vencimiento de la sesión (12 h) | `expires_at` se compara exacto contra el reloj, también en la entrada cacheada | exacta |
| Evicción de la caché | se cae a la lectura de la hoja | no aplica |

No se cachean la fila de `Usuarios` (rol, estado y versión), la comprobación de acceso privado de Drive ni la identidad de la planilla. Un cambio de permisos de Drive o de estructura de hojas se detecta en la primera llamada que abre la planilla. La ventana de 60 s aplica solo a una revocación por logout que compita con otra lectura en vuelo; es el precio de ahorrar la lectura completa de `Sessions` en la mayoría de las solicitudes autenticadas. Si se requiere revocación estrictamente inmediata incluso ante esa carrera, debe desactivarse la caché de sesión.

Pruebas añadidas: apertura perezosa (sin token, token malformado, acción desconocida y probe no abren la planilla), hojas leídas solo cuando se usan con validación de encabezado al leer, una única lectura por hoja en escrituras, y semántica de la caché de sesión: acierto sin releer `Sessions`, vencimiento a los 60 s, invalidación por logout, por desactivación y por cambio de contraseña, y aislamiento entre tokens de usuarios distintos.

Para re-medir tras redesplegar: repetir las mismas tres solicitudes (`transport.probe`, `auth.me` sin token y una acción inválida) y además `auth.me` con token y un login. La diferencia entre el probe y `auth.me` sin token debe reducirse a las llamadas de apertura de la planilla (ya no ocho lecturas de encabezado), y con token la segunda solicitud dentro del minuto no debe sumar una lectura de `Sessions`.

## Evidencia y pendientes

Las suites de backend (dominio y endurecimiento) pasan con 77 casos en la última ejecución: comparación independiente con OpenSSL, Unicode largo, sesión, reloj que avanza durante login, revocación, acceso por rol, asignación, costo final, reasignación, proyección de búsqueda, métricas, versiones, idempotencia, fallo parcial, transiciones, imágenes, lock y caché de sesión. La suite del cliente corresponde al carril de frontend y puede cambiar en paralelo; consultar su resultado antes de afirmar aprobación. Para la cancelación con solicitud se añadieron casos permitidos y denegados: técnico no asignado y reparación ajena (`NOT_FOUND`), administrador que intenta solicitar (`FORBIDDEN`), doble solicitud (`ALREADY_REQUESTED`), aprobación y rechazo administrativos, rechazo sin solicitud (`NO_PENDING_REQUEST`), versión obsoleta (`CONFLICT`), estados entregado/cancelado (`INVALID_STATUS`), reintento idempotente sin duplicar, cancelación directa del técnico aún denegada y resolución de la solicitud al cancelar o reabrir como administrador. Para las fotos se añadieron casos de baja permitida (técnico asignado y administrador), denegada (técnico ajeno, foto de otra reparación, versión obsoleta, doble baja), idempotencia de la baja, conservación de la subida en Actividad, proyección estricta de `images.list`, base64 de longitud inválida y respuestas ilegibles del proveedor. Para la política de duplicados de clientes se añadieron casos permitidos y denegados: mismo teléfono con formatos distintos, correo con mayúsculas y espacios, correo vacío que no bloquea, edición del propio registro, edición que choca con otro y técnico creando un duplicado. También se cubre la edición de dos filas históricas duplicadas entre sí: conservar el campo compartido no se rechaza porque el conflicto ya existía, mientras que un choque con un tercer cliente sí responde `ALREADY_EXISTS`.

Benchmark ejecutado en Apps Script durante esta sesión: vector correcto, 600.000 iteraciones, 1499 ms. Primer administrador creado por el usuario y confirmado mediante el registro de ejecución. La corrección que usa un único instante para creación/vencimiento de sesión quedó guardada en Backend.gs. El cuadro de nueva implementación web quedó preparado, sin publicar ni modificar sus permisos. Pendientes: publicación autorizada, POST desde navegador, concurrencia real, fallos parciales reales y subida autorizada a ImgBB. La interfaz de módulos todavía no consume el adaptador. No declarar funcionamiento de producción hasta completar esas verificaciones.

El usuario posteriormente publicó la implementación y proporcionó su URL fuera de Git. GET devuelve el servicio REPARA; dos pruebas de POST desde `http://localhost:3000/connection/` fallaron con CORS (sin `Access-Control-Allow-Origin`). La inspección de la implementación confirmó `Ejecutar como: Usuario que accede a la app web` y acceso limitado a personas con cuenta de Google. El propietario debe cambiar a ejecución como propietario y acceso anónimo antes de repetir la prueba; no se ha habilitado `TRANSPORT_VALIDATED` ni `API_ENABLED`. La página `/connection/` usa el adaptador real, solicita la URL en memoria y no pide credenciales. Lint, tipos y exportación estática aprobados tras añadirla.

Tras corregir el usuario los permisos y guardar una nueva versión, se repitió la prueba en el mismo navegador desde `http://localhost:3000/connection/`: POST y redirecciones devolvieron JSON legible con el nonce idéntico al enviado. Transporte local validado. La validación del origen HTTPS de producción sigue pendiente y debe repetirse antes de publicar el frontend. No se han cambiado las propiedades de habilitación ni realizado login con credenciales reales desde el frontend.

El usuario confirmó haber guardado `TRANSPORT_VALIDATED=true` y `API_ENABLED=true`. Se añadió al adaptador una comprobación sin credenciales (`auth.me` debe devolver `UNAUTHENTICATED` si la API ya está habilitada), sin consumir intentos de login. La página `/connection/` muestra el formulario de cuenta solo cuando aprueban transporte y habilitación. El usuario introduce personalmente sus credenciales; después se comprueban `auth.me` y `dashboard.get`, sin mostrar tokens. También permite logout con revocación. Cuatro pruebas nuevas del cliente aprobadas: puerta de acceso, errores de red, nonce, login/logout y eliminación local tras error de autorización. La comprobación real y el login siguen pendientes: se detectó entrada del usuario en el navegador y no se interrumpió su otra actividad.

Referencias: [OWASP: almacenamiento de contraseñas](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html), [noble-hashes](https://github.com/paulmillr/noble-hashes), [Utilities de Google](https://developers.google.com/apps-script/reference/utilities/utilities#getUuid()), [Content Service y redirecciones](https://developers.google.com/apps-script/guides/content).
