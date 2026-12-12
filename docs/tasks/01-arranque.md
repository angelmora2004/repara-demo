# Primera entrega de REPARA

Preparar la base estática y resolver la viabilidad de autenticación antes de conectar datos. Implementación y dependencias autorizadas; sin commits, pushes, despliegues o conexiones reales.

## Coordinación

Principal: configuración raíz, `src/contracts/`, requisitos y arquitectura. Trabajadores proponen cambios a contratos; no editarlos sin coordinar. Las sesiones creadas por el usuario reciben estos encargos mediante él; no se asume conexión automática ni se crean duplicados. Leer la base actual antes de modificarla.

## Frontend

**Objetivo:** revisar y ampliar la base visual estática, oscura, minimalista, con superficies tipo Liquid Glass.

**Archivos autorizados:** `src/features/`, `src/components/`, `src/app/globals.css`. Lectura de contratos; no modificar backend o configuración raíz.

**Aceptación:** desktop/móvil, navegación, búsqueda, filtros, detalle accesible, vacíos, foco, contraste, alternativa sin blur y movimiento reducido. Solo datos ficticios identificados, sin falsa persistencia. No agregar operaciones o permisos pendientes. Entregar archivos y resultados de lint, tipos y build.

## Backend

**Objetivo:** preparar propuesta local reproducible de hash y transporte Apps Script para frontend estático; no habilitar autenticación de producción.

**Archivos autorizados:** `apps-script/`, `tests/backend/`, `docs/backend-auth-review.md`. Proponer dependencias al principal para evitar cambios concurrentes al lockfile. No modificar frontend ni contratos.

**Aceptación:** evaluar biblioteca mantenida de hash, sal, parámetros versionados, vectores conocidos y mínimo aprobado de 8 caracteres. Sin criptografía inventada. Revisar aleatoriedad, verificadores, vencimiento fijo de 12 horas, revocación, límites persistentes de intentos y recuperación de un solo uso. Conservar ocho hojas.

Diseñar prueba de POST, CORS y redirecciones con respuesta verificable; no usar `no-cors`. No asumir `crypto`/`SubtleCrypto`, APIs Node.js, acceso a IP, cabeceras arbitrarias ni cookies HttpOnly propias. Tratar exposición de sesión a XSS; ninguna clave compartida en navegador. Medición en Apps Script requiere autorización de entorno de pruebas: reportarla pendiente mientras no se ejecute. No usar credenciales ni datos reales.

## Calidad

**Objetivo:** revisión independiente de base y propuesta de autenticación.

**Archivos autorizados:** `docs/qa/`, `tests/quality/`. Lectura del resto; reportar defectos sin modificar archivos ajenos. Proponer herramientas adicionales al principal.

**Aceptación:** exportación estática, ausencia de secretos en fuentes/exportación sin imprimir valores, 390 y 1440 px, teclado, contraste, filtros, búsqueda, vacíos y detalle. Preparar casos de permisos permitidos/denegados, reasignación, expiración exacta y concurrencia para el futuro backend. Separar inspección y pruebas ejecutadas.

## Bloqueos de operaciones reales

- Matriz de transiciones por rol, incluida cancelación; solo catálogo aprobado.
- Hash y transporte validados en Apps Script; alojamiento estático por elegir.
- Duplicados, límites de búsqueda, campos de reparación, precisión monetaria y conservación.
- Permisos, formatos, límites y referencias de imágenes.

## Validación de la base

Ejecutar `npm.cmd run lint`, `npm.cmd run typecheck` y `npm.cmd run build`; comprobar `out/` y revisar en navegador desktop/móvil si está disponible. Reportar resultados ejecutados y limitaciones, sin inferir aprobaciones.
