# Arquitectura inicial de REPARA

La propuesta separa presentación, reglas de negocio y persistencia. Next.js sirve la aplicación; Google Apps Script aplica las reglas de negocio; Google Sheets almacena los datos. Esta arquitectura está documentada, sin servicios provisionados ni conectados.

## Capas y flujo previsto

`Navegador → servidor Next.js → Google Apps Script → Google Sheets`

| Capa | Decisión inicial |
| --- | --- |
| Presentación | Next.js con TypeScript y Tailwind CSS; pantallas organizadas por módulo |
| Servidor web | Rutas de servidor Next.js como entrada para la interfaz y adaptador al backend |
| Dominio | Apps Script valida identidad verificable, permisos, entradas y transiciones antes de operar |
| Persistencia | Sheets con pestañas por entidad y acceso centralizado desde Apps Script |
| Contratos | Tipos y esquemas explícitos de solicitudes, respuestas y errores; definición pendiente |
| Imágenes | Apps Script sube las imágenes a ImgBB; API Key almacenada en Script Properties |

El navegador no accede directamente a Sheets ni recibe credenciales de servicios. Next.js puede validar temprano para mejorar la experiencia, pero Apps Script vuelve a autorizar cada operación. El mecanismo seguro para transmitir y verificar identidad es una decisión pendiente y bloquea la implementación del acceso real.

## Organización futura del código

Estas rutas son una propuesta; no se crean en la fase documental.

| Ruta | Contenido previsto |
| --- | --- |
| `src/app/` | Páginas, layouts y rutas de servidor de Next.js |
| `src/features/` | Interfaz y lógica de presentación por módulo |
| `src/components/` | Componentes visuales compartidos |
| `src/lib/server/` | Sesión y adaptador de comunicación con Apps Script |
| `src/contracts/` | Contratos de datos y validación compartida cuando sea compatible |
| `apps-script/` | Backend, autorización, servicios de negocio y repositorios de Sheets |
| `tests/` | Pruebas de permisos, contratos y flujos principales |
| `docs/` | Requisitos y decisiones de arquitectura |

No se fijan versiones ni herramientas de compilación de Apps Script en esta fase. TypeScript se usará en la aplicación; el uso de TypeScript con compilación a JavaScript para Apps Script se decidirá al preparar el backend.

## Modelo conceptual de datos

| Entidad o pestaña | Datos principales propuestos |
| --- | --- |
| Usuarios | ID, referencia de identidad según el mecanismo por definir, rol y estado de acceso |
| Técnicos | ID, usuario asociado y datos operativos |
| Clientes | ID; `first_name`, `last_name` y `phone` obligatorios; `email` opcional |
| Reparaciones | ID, cliente, dispositivo, falla, estado, técnico asignado, `estimated_cost` opcional, `final_cost` reservado al administrador, fechas y versión |
| Diagnósticos | ID, reparación, autor, descripción y fecha |
| Actividad | ID, actor, acción, entidad, fecha y cambios relevantes |
| Configuración | Claves de parámetros y reglas de estados/transiciones |
| Sessions | Referencia de sesión y usuario, creación y vencimiento; representación segura pendiente de revisión |

Se conserva la distribución documentada de siete hojas de negocio: Usuarios, Técnicos, Clientes, Reparaciones, Diagnósticos, Actividad y Configuración. Se completa con `Sessions`, para un total de ocho hojas. La tabla anterior omitía `Sessions`; no se reemplazan ni redistribuyen las siete hojas existentes. Los módulos de interfaz no equivalen a hojas: Dashboard se calcula y Diagnósticos pertenece al módulo Reparaciones.

El detalle de un modelo anterior fuera de estos documentos no está disponible en el repositorio. Esta revisión mantiene las siete entidades aquí documentadas más `Sessions`; cualquier diferencia posterior en sus nombres o distribución debe explicarse antes de modificar el diseño. Las referencias de imágenes aún no tienen representación definitiva y no justifican agregar otra hoja en esta fase.

El catálogo inicial de tipos de dispositivo es `smartphone`, `tablet`, `laptop`, `desktop`, `smartwatch` y `other`. El backend validará estos valores.

Dashboard se deriva de las reparaciones visibles al usuario. El dispositivo se documenta inicialmente dentro de la reparación; una entidad independiente dependerá de los requisitos de historial por dispositivo.

Los identificadores no dependen de posiciones de filas. La relación entre técnico y usuario permite resolver la asignación desde la identidad autenticada. Moneda y representación del costo final se definirán antes de crear el esquema definitivo.

## Autorización

- El administrador tiene gestión completa, respetando validaciones e integridad de datos.
- El técnico solo consulta reparaciones asignadas y opera sobre ellas para diagnóstico y transiciones autorizadas.
- El técnico puede crear clientes y reparaciones. Al crear una reparación, Apps Script resuelve su identidad autenticada y la asigna automáticamente al técnico correspondiente; no permite elegir otro técnico mediante la solicitud.
- Solo el administrador puede elegir la asignación o reasignar reparaciones. La asignación automática al creador técnico es una operación del backend, no un permiso de asignación libre.
- Solo el administrador puede establecer o modificar `final_cost`, tanto al crear como al actualizar. `estimated_cost` es opcional y sus permisos de modificación están pendientes.
- El técnico no puede eliminar reparaciones ni consultar reparaciones ajenas, aunque conozca sus identificadores.
- Los filtros de acceso se aplican antes de devolver registros, métricas o actividad. Una consulta individual también verifica la asignación vigente.
- Los campos modificables se definen por operación y rol; no se aplican objetos arbitrarios recibidos del cliente.

La matriz funcional completa está en [requirements.md](requirements.md).

## Sesiones e imágenes

Las sesiones tienen una duración fija de 12 horas desde su creación y no se renuevan automáticamente por actividad. El backend debe comprobar el vencimiento y exigir una nueva autenticación al expirar. `Sessions` conserva los datos necesarios para esta validación; el formato de credenciales de sesión, su protección y el mecanismo de revocación requieren diseño previo.

La autenticación y el almacenamiento seguro de contraseñas deben revisarse antes de implementar. No se ha decidido si las credenciales se gestionarán con un proveedor o con otro mecanismo, ni se prescribe guardar contraseñas en Sheets.

Flujo de imágenes previsto: `Navegador → servidor Next.js → Apps Script → ImgBB`. Apps Script obtiene la API Key de Script Properties y realiza la subida. La clave no se envía al navegador, no se incluye en respuestas o registros y no se guarda en Sheets, código fuente ni variables públicas de Next.js. La validación de archivos, permisos y almacenamiento de referencias se definirán antes de implementar; no se conecta ImgBB en esta fase.

## Consistencia y trazabilidad

Sheets no se tratará como una base de datos con transacciones relacionales. Se prevé centralizar escrituras, proteger operaciones concurrentes mediante bloqueos de Apps Script y comprobar versiones para evitar sobrescribir cambios recientes. Los detalles y pruebas se definirán antes de implementar.

La escritura de datos y su actividad asociada debe contemplar fallos parciales. Se debe definir recuperación e idempotencia para operaciones reintentables, sin afirmar atomicidad entre pestañas.

## Verificación prevista

| Nivel | Evidencia esperada |
| --- | --- |
| Dominio | Casos permitidos y denegados por rol, asignación automática, estado, campo y eliminación |
| Contratos | Validación de entradas, respuestas y errores entre Next.js y Apps Script |
| Integración | Escritura y lectura en un entorno de pruebas de Sheets, incluida concurrencia |
| Flujo completo | Crear cliente y reparación como técnico, comprobar asignación automática, diagnosticar y cambiar estado; reasignar como administrador |
| Sesiones e imágenes | Vencimiento fijo a las 12 horas sin renovación automática y subida a ImgBB sin exponer la API Key |
| Calidad estática | Comprobación de tipos, lint y compilación una vez exista el proyecto ejecutable |

## Secuencia de implementación posterior

1. Revisar autenticación y almacenamiento seguro de contraseñas; resolver protección de sesiones, estados y contratos de API con los requisitos pendientes.
2. Preparar la base del proyecto y datos simulados, cuando se autoricen dependencias.
3. Desarrollar interfaz y backend en tareas con archivos separados y contratos acordados.
4. Integrar y verificar permisos, errores y concurrencia en un entorno de pruebas autorizado.

El alojamiento, las cuentas Google, los identificadores de Sheets, las credenciales y el despliegue de Apps Script todavía no están configurados.
