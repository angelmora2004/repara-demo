# Requisitos iniciales de REPARA

REPARA permite gestionar reparaciones de dispositivos electrónicos. Esta especificación define el alcance inicial; todavía no existe implementación.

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
| Establecer o modificar `final_cost` | Sí | No |
| Eliminar reparaciones | Sí | No |
| Gestionar técnicos, usuarios y configuración | Sí | No |
| Consultar Dashboard y Actividad | Alcance completo | Solo información de sus reparaciones asignadas |
| Editar o eliminar clientes | Sí | Sin autorización inicial |

La lectura general de clientes y los campos de cliente visibles al técnico quedan pendientes de definición. Crear un cliente no otorga acceso al listado completo. Tampoco se concede al técnico permiso para eliminar reparaciones o modificar otros campos no autorizados.

Al crear una reparación, el backend resuelve el técnico a partir de su identidad autenticada y se la asigna automáticamente. No confía en una asignación enviada por el navegador ni permite elegir otro técnico. La reparación queda disponible para su creador mientras conserve la asignación; el administrador puede asignarla o reasignarla posteriormente.

## Campos de clientes y reparaciones

| Entidad | Campo | Regla |
| --- | --- | --- |
| Cliente | `first_name` | Obligatorio |
| Cliente | `last_name` | Obligatorio |
| Cliente | `phone` | Obligatorio |
| Cliente | `email` | Opcional |
| Reparación | `estimated_cost` | Opcional; los permisos de modificación se definirán antes de implementar |
| Reparación | `final_cost` | Solo un administrador puede establecerlo o modificarlo, incluida la creación |

Los tipos iniciales de dispositivos son `smartphone`, `tablet`, `laptop`, `desktop`, `smartwatch` y `other`. Esta lista constituye el catálogo inicial permitido.

## Sesiones, almacenamiento e imágenes

- Las sesiones tienen una duración fija de 12 horas desde su creación, sin renovación automática. Al expirar se requiere una nueva autenticación.
- El mecanismo de autenticación y el almacenamiento seguro de contraseñas deben revisarse antes de implementarse; todavía no se ha seleccionado una solución.
- Se mantienen Google Sheets y Google Apps Script con siete hojas de negocio más `Sessions`, según [architecture.md](architecture.md). Una distribución distinta debe explicarse antes de cambiar el diseño.
- Las imágenes se suben a ImgBB desde el backend Apps Script. Su API Key se almacena en Script Properties y nunca se expone al frontend, respuestas o registros.
- La representación de las referencias de imágenes y sus permisos de carga y consulta quedan pendientes; no se añade una hoja de imágenes en esta revisión.

## Reglas transversales

- La identidad y el rol se verifican en el servidor; las entradas del navegador no los acreditan.
- Las restricciones deben aplicarse en Apps Script a todas las operaciones, incluso solicitudes directas sin pasar por la interfaz.
- `estimated_cost` es opcional y distinto de `final_cost`. Solo el administrador puede establecer o modificar `final_cost`, incluida la creación.
- Asignaciones, diagnósticos, cambios de estado y cambios del costo final deben quedar registrados en Actividad.
- Los identificadores son estables y no dependen del número de fila de Sheets.
- Las métricas, búsquedas y errores no deben exponer reparaciones ajenas a un técnico.
- Las transiciones de estado se validan contra una matriz explícita. Hasta definirla, no se presume ninguna transición autorizada al técnico.

## Criterios de aceptación para la implementación futura

- Un administrador puede gestionar los siete módulos y asignar reparaciones.
- Un técnico ve una reparación asignada y no puede leer una ajena mediante listado, identificador o búsqueda.
- Un técnico puede crear un cliente con `first_name`, `last_name` y `phone`, sin proporcionar `email`; omitir un campo obligatorio se rechaza.
- Al crear una reparación como técnico, el backend la asigna automáticamente usando su identidad autenticada y permite omitir `estimated_cost`.
- Una solicitud de creación del técnico no puede asignar la reparación a otro técnico ni establecer `final_cost`.
- El técnico no puede eliminar reparaciones, incluidas las propias.
- Los tipos de dispositivo se validan contra los seis valores iniciales permitidos.
- Una sesión expira a las 12 horas aunque haya actividad y no se renueva automáticamente.
- Las imágenes se envían a ImgBB desde el backend sin revelar la API Key al frontend.
- Un técnico asignado puede registrar un diagnóstico y efectuar una transición autorizada; una transición no autorizada se rechaza.
- Un intento de alterar costo final o asignación por un técnico se rechaza en el backend, aunque manipule la solicitud.
- Al reasignar una reparación, el técnico anterior pierde acceso en las solicitudes posteriores.
- Los cambios relevantes conservan actor, fecha y valores necesarios para auditar la operación.

## Decisiones pendientes antes de desarrollar

1. Método de autenticación, almacenamiento seguro de contraseñas, transporte y protección de sesión y verificación de identidad entre Next.js y Apps Script. La duración de 12 horas sin renovación automática ya está fijada.
2. Estados, transiciones y campos obligatorios de una reparación.
3. Alcance de consulta de clientes para técnicos y tratamiento de clientes duplicados.
4. Moneda, precisión de costos, permisos de modificación de `estimated_cost`, volumen esperado y política de conservación de datos.
5. Contratos de API, estrategia de errores y entorno de despliegue.

Inventario, pagos, notificaciones e integraciones adicionales a ImgBB requieren requisitos propios antes de incorporarse.
