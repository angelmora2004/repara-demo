# Requisitos iniciales de REPARA

Actualización 2026-11-11: el usuario aprobó avance técnico secuencial hasta listo para entrega; entrega, cancelación y retrocesos son administrativos. Fotos: administrador o técnico actualmente asignado puede subirlas y consultar sus referencias, verificando permisos en el backend. Se conservan ocho hojas; referencias e historial de fotos en Actividad. Estos acuerdos sustituyen las menciones pendientes equivalentes de este documento. Implementación y validación: [revisión del backend](backend-auth-review.md).

Actualización 2026-12-09: el técnico asignado puede solicitar la cancelación de su reparación, pero no cancelarla. El administrador aprueba (se cancela) o rechaza la solicitud. La solicitud pendiente se deriva de Actividad; no se agregan hojas ni columnas. Se mantienen: `final_cost` solo administrador, «listo para entrega» técnico, confirmación de entrega administrativa y retrocesos solo administrativos.

Actualización 2026-12-09 (matriz de transiciones): la matriz ya está implementada y probada en el backend. El técnico asignado solo avanza secuencialmente recibido → en diagnóstico → esperando aprobación → en reparación → listo para entrega; el administrador fija cualquier estado aprobado. Quedan resueltos los pendientes equivalentes de este documento.

REPARA permite gestionar reparaciones de dispositivos electrónicos. La implementación local está autorizada; la primera base fue una vista estática con datos ficticios y, desde entonces, el backend Apps Script quedó implementado y la API habilitada sobre las hojas reales de Sheets proporcionadas por el usuario (ver [revisión del backend](backend-auth-review.md)).

## Módulos

| Módulo | Alcance inicial |
| --- | --- |
| Dashboard | Resumen de reparaciones por estado y carga de trabajo, limitado por los permisos del usuario |
| Clientes | Registro de clientes y datos de contacto; asociación con sus dispositivos y reparaciones |
| Técnicos | Gestión administrativa de técnicos, su vínculo con usuarios y su disponibilidad para asignaciones |
| Usuarios | Gestión administrativa de cuentas, roles y estado de acceso |
| Reparaciones | Registro del dispositivo, falla reportada, diagnóstico, estado, técnico asignado y costo final |
| Actividad | Historial de creación y cambios con actor, fecha y reparación asociada cuando corresponda |
| Configuración | Parámetros generales y definición administrativa de estados y transiciones permitidas |

## Roles y permisos

| Operación | Administrador | Técnico |
| --- | --- | --- |
| Consultar reparaciones | Todas | Solo las asignadas al usuario autenticado |
| Crear clientes | Sí | Sí |
| Crear reparaciones | Sí | Sí, con asignación automática del backend a sí mismo y sin establecer el costo final |
| Elegir asignación o reasignar reparaciones | Sí | No; tampoco puede elegir otro técnico al crear |
| Registrar diagnósticos | Sí | Solo en reparaciones asignadas |
| Actualizar estados | Sí, según reglas de negocio | Solo en reparaciones asignadas y con transición autorizada |
| Solicitar cancelación de una reparación | No: cancela directamente | Sí, solo en reparaciones asignadas; no cancela |
| Aprobar o rechazar una solicitud de cancelación | Sí | No |
| Establecer o modificar `final_cost` | Sí | No |
| Consultar `final_cost` en reparaciones asignadas | Sí | Sí, solo lectura |
| Eliminar reparaciones | Sí | No |
| Gestionar técnicos, usuarios y configuración | Sí | No |
| Consultar Dashboard y Actividad | Alcance completo | Solo información de sus reparaciones asignadas |
| Editar o eliminar clientes | Sí | Sin autorización inicial |

El técnico puede buscar clientes por nombre, apellido o teléfono para seleccionar un registro. Los resultados contienen solo `id`, `first_name`, `last_name` y `phone`; el ID no acredita autorización. No se concede listado general sin búsqueda ni acceso a reparaciones ajenas. Tampoco se permite eliminar reparaciones ni modificar otros campos no autorizados.

Política de duplicados de clientes (2026-12-11): el teléfono se normaliza a solo dígitos y el correo se recorta y pasa a minúsculas; un correo vacío no se compara. `clients.create` y `clients.update` se rechazan con `ALREADY_EXISTS` si OTRO cliente comparte el mismo teléfono normalizado o el mismo correo no vacío. La regla es del dominio y aplica a cualquier rol que cree clientes (administrador o técnico). Una edición ignora el propio registro y solo se rechaza si introduce un conflicto con un cliente con el que no chocaba antes; así dos filas históricas duplicadas entre sí siguen siendo editables. No se fusionan, borran ni migran duplicados históricos: la política rige escrituras nuevas.

Solicitar la cancelación no cambia el estado ni el costo de la reparación: registra la petición en Actividad para que el administrador la resuelva. El técnico no asignado no puede solicitarla (la reparación le responde como inexistente) y una reparación entregada o cancelada no admite solicitudes. Una sola solicitud puede estar pendiente por reparación; el rechazo permite solicitarla de nuevo.

Al crear una reparación, el backend resuelve el técnico a partir de su identidad autenticada y se la asigna automáticamente. No confía en una asignación enviada por el navegador ni permite elegir otro técnico. La reparación queda disponible para su creador mientras conserve la asignación; el administrador puede asignarla o reasignarla posteriormente.

## Campos de clientes y reparaciones

| Entidad | Campo | Regla |
| --- | --- | --- |
| Cliente | `first_name` | Obligatorio |
| Cliente | `last_name` | Obligatorio |
| Cliente | `phone` | Obligatorio |
| Cliente | `email` | Opcional |
| Reparación | `estimated_cost` | Opcional; administrador puede gestionarlo y técnico puede registrarlo al crear y actualizarlo en sus reparaciones asignadas |
| Reparación | `final_cost` | Solo un administrador puede establecerlo o modificarlo, incluida la creación; el técnico asignado puede consultarlo en solo lectura |

Los tipos iniciales de dispositivos son `smartphone`, `tablet`, `laptop`, `desktop`, `smartwatch` y `other`. Esta lista constituye el catálogo inicial permitido.

## Sesiones, almacenamiento e imágenes

- Las sesiones tienen una duración fija de 12 horas desde su creación, sin renovación automática. Al expirar se requiere una nueva autenticación.
- Acceso por correo y contraseña de mínimo 8 caracteres, exclusivamente con Apps Script y Sheets. Solo hashes seguros con sal y parámetros versionados; sin truncamiento silencioso. Algoritmo y transporte pendientes de validación antes del acceso real.
- Se mantienen Google Sheets y Google Apps Script con siete hojas de negocio más `Sessions`, según [architecture.md](architecture.md). Una distribución distinta debe explicarse antes de cambiar el diseño.
- Las imágenes se suben a ImgBB desde el backend Apps Script. Su API Key se almacena en Script Properties y nunca se expone al frontend, respuestas o registros.
- Las referencias de imágenes viven en Actividad, sin hoja nueva: `images.list` devuelve `{items: [{id, url, repair_id, version}]}`, donde `id` es la fila de la subida (referencia estable) y `version` la versión de la reparación al subirse. `images.delete` exige `repair_id`, `image_id` y la versión vigente; lo pueden usar el administrador o el técnico actualmente asignado, registra la baja con la URL en Actividad y no borra la fila de la subida ni el archivo de ImgBB (no se guarda `delete_url`). Una URL de ImgBB ya conocida sigue siendo accesible fuera de REPARA aunque se retire la referencia.

## Reglas transversales

- La identidad y el rol se verifican en el servidor; las entradas del navegador no los acreditan.
- Las restricciones deben aplicarse en Apps Script a todas las operaciones, incluso solicitudes directas sin pasar por la interfaz.
- `estimated_cost` es opcional y distinto de `final_cost`. Solo el administrador puede establecer o modificar `final_cost`, incluida la creación; el técnico asignado lo consulta en solo lectura.
- Asignaciones, diagnósticos, cambios de estado y cambios del costo final deben quedar registrados en Actividad.
- Los identificadores son estables y no dependen del número de fila de Sheets.
- Las métricas, búsquedas y errores no deben exponer reparaciones ajenas a un técnico.
- Las transiciones de estado se validan contra una matriz explícita implementada en el backend. El técnico asignado solo avanza de forma secuencial recibido → en diagnóstico → esperando aprobación → en reparación → listo para entrega; el administrador puede fijar cualquier estado aprobado, incluidos entrega, retrocesos y cancelación.

## Criterios de aceptación para la implementación futura

- Un administrador puede gestionar los siete módulos y asignar reparaciones.
- Un técnico ve una reparación asignada y no puede leer una ajena mediante listado, identificador o búsqueda.
- Un técnico puede crear un cliente con `first_name`, `last_name` y `phone`, sin proporcionar `email`; omitir un campo obligatorio se rechaza.
- Al crear una reparación como técnico, el backend la asigna automáticamente usando su identidad autenticada y permite omitir `estimated_cost`.
- Una solicitud de creación del técnico no puede asignar la reparación a otro técnico ni establecer `final_cost`.
- El técnico no puede eliminar reparaciones, incluidas las propias.
- El técnico asignado puede solicitar la cancelación de su reparación, pero la reparación no se cancela hasta que el administrador aprueba la solicitud; rechazarla la deja operativa.
- El técnico no puede cancelar directamente una reparación ni aprobar su propia solicitud; un técnico no asignado no puede solicitarla.
- Los tipos de dispositivo se validan contra los seis valores iniciales permitidos.
- Una sesión expira a las 12 horas aunque haya actividad y no se renueva automáticamente.
- Las imágenes se envían a ImgBB desde el backend sin revelar la API Key al frontend.
- Un técnico asignado puede registrar un diagnóstico y efectuar una transición autorizada; una transición no autorizada se rechaza.
- Un intento de alterar costo final o asignación por un técnico se rechaza en el backend, aunque manipule la solicitud.
- Al reasignar una reparación, el técnico anterior pierde acceso en las solicitudes posteriores.
- Los cambios relevantes conservan actor, fecha y valores necesarios para auditar la operación.

## Decisiones pendientes antes de habilitar operaciones reales

1. Implementación del hash seguro y protección de sesión entre frontend estático y Apps Script. Sin servidor Next.js desplegado ni proveedor externo de autenticación; duración fija de 12 horas ya acordada.
2. Matriz de transiciones por rol: resuelta e implementada en el backend. Catálogo aprobado: recibido → en diagnóstico → esperando aprobación → en reparación → listo para entrega → entregado, más cancelado (solicitud técnica y aprobación administrativa, o cancelación directa del administrador). El técnico asignado solo avanza secuencialmente y no puede entregar, retroceder ni cancelar.
3. Límites de búsqueda de clientes. Política de duplicados resuelta (2026-12-11); campos de consulta ya aprobados.
4. Precisión de costos, volumen esperado y conservación. Moneda USD; permisos técnicos del estimado ya aprobados.
5. Contratos de API, estrategia de errores y entorno de despliegue.

Inventario, pagos, notificaciones e integraciones adicionales a ImgBB requieren requisitos propios antes de incorporarse.

## Experiencia visual aprobada

Interfaz limpia, minimalista y elegante inspirada en Apple, oscura por defecto, con superficies tipo Liquid Glass. Transparencias discretas con alternativa opaca, contraste legible, foco visible, navegación móvil y movimiento reducido. Sin marcas ni tipografías propietarias de Apple.

Identificar explícitamente los datos ficticios. No presentar acceso, persistencia o módulos pendientes como operaciones reales.
