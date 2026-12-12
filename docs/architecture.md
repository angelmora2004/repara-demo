# Arquitectura inicial de REPARA

Actualización 2026-11-11: backend en TypeScript separado en `apps-script/backend/`, compilado con esbuild a JavaScript V8. Se conserva el inicializador `Repara.gs` y se añade `Backend.gs`. El usuario confirmó esquema válido y clave ImgBB configurada en Script Properties. El backend y adaptador del navegador están implementados; acceso real sujeto a benchmark en Apps Script, primer administrador y prueba CORS desde el origen final. Fotos autorizadas para administrador/técnico asignado con referencias en Actividad; avance técnico secuencial hasta listo, cierre/retroceso administrativos y cancelación directa administrativa o por aprobación de una solicitud técnica (2026-12-09, derivada de Actividad sin columnas nuevas). Detalles y límites en [backend-auth-review.md](backend-auth-review.md); estas decisiones sustituyen los pendientes equivalentes de la arquitectura inicial.

Next.js genera el frontend estático; Google Apps Script aplica las reglas de negocio y Google Sheets almacena los datos. El backend está implementado y cargado en el editor de Apps Script; el usuario proporcionó las hojas reales y la API quedó habilitada tras validar el transporte (ver [backend-auth-review.md](backend-auth-review.md)). La publicación pública del frontend sigue pendiente.

## Capas y flujo previsto

`Frontend estático en el navegador → Google Apps Script → Google Sheets`

| Capa | Decisión inicial |
| --- | --- |
| Presentación | Next.js con TypeScript y Tailwind CSS; pantallas organizadas por módulo |
| Exportación | `output: "export"`; alojamiento de archivos de `out/`. Sin rutas de servidor Next.js, Server Actions ni proxy privado |
| Dominio | Apps Script valida identidad verificable, permisos, entradas y transiciones antes de operar |
| Persistencia | Sheets con pestañas por entidad y acceso centralizado desde Apps Script |
| Contratos | Tipos y esquemas explícitos de solicitudes, respuestas y errores; definición pendiente |
| Imágenes | Apps Script sube las imágenes a ImgBB; API Key almacenada en Script Properties |

El navegador no accede directamente a Sheets ni recibe claves de servicios. Apps Script autoriza cada operación. El transporte seguro navegador–Apps Script, incluidos POST, CORS, redirecciones y representación de sesión, debe probarse antes del acceso real. No suponer cookies HttpOnly propias ni cabeceras arbitrarias en `doPost`. `no-cors` no permite verificar la respuesta y no resuelve la integración.

## Organización futura del código

La base ya contiene `src/app/`, `src/features/` y `src/contracts/`; las demás rutas se crearán dentro de las tareas asignadas.

| Ruta | Contenido previsto |
| --- | --- |
| `src/app/` | Páginas y layouts exportables estáticamente |
| `src/features/` | Interfaz y lógica de presentación por módulo |
| `src/components/` | Componentes visuales compartidos |
| `src/lib/api/` | Futuro adaptador del navegador a Apps Script, sin secretos |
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

Las solicitudes de cancelación tampoco agregan hojas ni columnas: se derivan de Actividad. Una fila `repairs.cancel_request` en fase committed abre la solicitud; `repairs.cancel_approve`, `repairs.cancel_reject` o el cierre administrativo de la reparación (estado entregado o cancelado) la resuelven. El orden del ledger, escrito bajo ScriptLock, determina la solicitud vigente. El estado pendiente se consulta con la lectura `repairs.cancellation` y nunca se toma de un campo de Reparaciones.

El catálogo inicial de tipos de dispositivo es `smartphone`, `tablet`, `laptop`, `desktop`, `smartwatch` y `other`. El backend validará estos valores.

Dashboard se deriva de las reparaciones visibles al usuario. El dispositivo se documenta inicialmente dentro de la reparación; una entidad independiente dependerá de los requisitos de historial por dispositivo.

Los identificadores no dependen de filas. La relación técnico–usuario resuelve la asignación desde la identidad autenticada. Moneda USD; precisión y representación monetaria pendientes antes de persistir costos.

## Autorización

- El administrador tiene gestión completa, respetando validaciones e integridad de datos.
- El técnico solo consulta reparaciones asignadas y opera sobre ellas para diagnóstico y transiciones autorizadas.
- El técnico puede crear clientes y reparaciones. Al crear una reparación, Apps Script resuelve su identidad autenticada y la asigna automáticamente al técnico correspondiente; no permite elegir otro técnico mediante la solicitud.
- Solo el administrador puede elegir la asignación o reasignar reparaciones. La asignación automática al creador técnico es una operación del backend, no un permiso de asignación libre.
- Solo el administrador puede establecer o modificar `final_cost`. El técnico puede registrar `estimated_cost` al crear y actualizarlo en sus reparaciones asignadas.
- El técnico no puede eliminar reparaciones ni consultar reparaciones ajenas, aunque conozca sus identificadores.
- El técnico asignado puede solicitar la cancelación de su reparación; solo el administrador aprueba (cancela) o rechaza la solicitud. La cancelación directa sigue siendo administrativa y el técnico no puede cambiar el estado a cancelado.
- Los filtros de acceso se aplican antes de devolver registros, métricas o actividad. Una consulta individual también verifica la asignación vigente.
- Los campos modificables se definen por operación y rol; no se aplican objetos arbitrarios recibidos del cliente.

La matriz funcional completa está en [requirements.md](requirements.md).

## Sesiones e imágenes

Las sesiones tienen una duración fija de 12 horas desde su creación y no se renuevan automáticamente por actividad. El backend debe comprobar el vencimiento y exigir una nueva autenticación al expirar. `Sessions` conserva los datos necesarios para esta validación; el formato de credenciales de sesión, su protección y el mecanismo de revocación requieren diseño previo.

Acceso propio por correo y contraseña de mínimo 8 caracteres, exclusivamente Apps Script y Sheets. Hash, sal y parámetros versionados en Usuarios, nunca en respuestas. Algoritmo pendiente de validar seguridad, compatibilidad y rendimiento; no reducir parámetros para superar cuotas. Ver [tareas de arranque](tasks/01-arranque.md).

Flujo de imágenes: `Navegador → Apps Script → ImgBB`. API Key exclusivamente en Script Properties, nunca navegador, Git, respuestas, registros o Sheets. Formatos, límites, permisos y referencias pendientes; no conectar ImgBB en esta entrega.

`.env` permanece local e ignorado, pero un compilador puede insertar valores en JavaScript: ningún secreto se referenciará en frontend. Un token personal de sesión es una credencial de ejecución distinta de una clave de servicio; el navegador necesitará presentarlo y debe tratarse su riesgo de exposición a XSS. No prometer que un frontend estático oculta su propia credencial de sesión a todo código del navegador.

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

## Secuencia de implementación

1. Revisar autenticación y almacenamiento seguro de contraseñas; resolver protección de sesiones, estados y contratos de API con los requisitos pendientes.
2. Preparar la base estática y datos ficticios con las dependencias ya autorizadas; validar exportación.
3. Desarrollar interfaz y backend en tareas con archivos separados y contratos acordados.
4. Integrar y verificar permisos, errores y concurrencia en un entorno de pruebas autorizado.

El despliegue de Apps Script, las cuentas Google y las credenciales ya existen fuera de Git; los identificadores de Sheets no se guardan en el repositorio. La publicación del frontend, su alojamiento definitivo y la validación del origen HTTPS de producción siguen pendientes.
