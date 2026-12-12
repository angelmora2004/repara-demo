# REPARA

Gestor de taller de reparaciones de electrónica. Registra clientes, técnicos, cuentas y reparaciones, sigue el estado de cada equipo, guarda diagnósticos y conserva el historial de actividad.

El frontend es una aplicación **Next.js estática** (TypeScript y Tailwind CSS) y el backend son funciones de **Google Apps Script** que leen y escriben en **Google Sheets**. Las fotos de los equipos se suben a **ImgBB** desde el backend.

## Estado del proyecto

- **DEMO funcional.** La interfaz, el adaptador del navegador y el backend están implementados; las reglas de negocio y los permisos se ejecutan en Apps Script.
- **No es un producto de producción.** Está validado en local y sobre hojas reales habilitadas por el propietario, pero faltan verificaciones de producción (origen HTTPS, publicación del frontend, concurrencia real, política de conservación de datos).
- El proyecto está **abierto a desarrollar versiones más completas para talleres reales**: el código y los documentos están preparados para evolucionar, no congelados como una demo.

| Área | Estado |
| --- | --- |
| Backend, permisos y reglas de negocio | Implementados y cubiertos por suites automatizadas |
| Transporte navegador–Apps Script | Validado desde el origen local; origen HTTPS de producción pendiente |
| Publicación del frontend | Pendiente |
| Pruebas end-to-end en navegador | No existen |
| Subida real de imágenes a ImgBB | Flujo implementado; sin subida real verificada |

### Versiones para talleres reales

REPARA nació como una demo funcional y está abierto a convertirse en una herramienta más completa para talleres reales. Una versión de producción debería añadir, como mínimo:

- Alojamiento del frontend y validación de su origen HTTPS contra el despliegue de Apps Script.
- Política de conservación, respaldo y recuperación de datos de Sheets.
- Pruebas end-to-end en navegador y un plan de cuotas y concurrencia de Apps Script.
- Recuperación automática de fallos parciales entre hojas.
- Los módulos de negocio que cada taller necesite (inventario, pagos, notificaciones, facturación), que hoy están fuera de alcance y requieren requisitos propios.

Nada de esa lista está implementado hoy: son líneas de trabajo, no funcionalidades existentes.

## Stack y arquitectura

| Capa | Tecnología | Responsabilidad |
| --- | --- | --- |
| Presentación | Next.js, React, TypeScript y Tailwind CSS | Pantallas estáticas exportables; sin rutas de servidor ni secretos de compilación |
| Backend de negocio | Google Apps Script | Autenticación, autorización, validación y operaciones de dominio |
| Persistencia | Google Sheets | Siete hojas de negocio más `Sessions` |
| Imágenes | ImgBB, solo desde Apps Script | Subida con la API Key guardada en Script Properties |

```
Navegador (Next.js estático, exportado a out/)
        │  POST text/plain
        ▼
Google Apps Script  ──►  Google Sheets (7 hojas de negocio + Sessions)
        └──────────────►  ImgBB (API Key solo en Script Properties)
```

Decisiones clave:

- **Sin servidor Next.js desplegado.** `next.config.ts` usa `output: "export"`; el resultado es `out/`, alojable como archivos estáticos. No hay Server Actions ni proxy privado.
- **Contrato envelope.** Cada solicitud envía `{action, token, data, request_id}`. El login omite `token`; las mutaciones necesitan un `request_id` único de 16–80 caracteres para reintentos idempotentes. Las respuestas son `{ok:true,data}` o `{ok:false,error:{code}}`: los errores de negocio viajan dentro del JSON, no como códigos HTTP personalizados.
- **Sesión en memoria, 12 horas.** El token vive únicamente en memoria del navegador; recargar la página exige iniciar sesión de nuevo. La sesión dura 12 horas fijas, sin renovación automática.
- **Protección de carga.** El frontend deduplica lecturas idénticas en vuelo, cachea lecturas 15 segundos (invalidadas por cada escritura), limita los refrescos silenciosos y aplica debounce a la búsqueda de clientes. Los errores `BUSY_RETRY` se reintentan con espera acotada.

## Estructura del repositorio

```
repara-demo/
├── src/
│   ├── app/                  # Rutas estáticas: / y /connection
│   ├── components/           # Componentes compartidos
│   ├── contracts/            # Contratos de presentación (domain.ts)
│   ├── features/
│   │   ├── auth/             # Pantalla de acceso
│   │   └── workspace/        # Módulos, diálogos y modelos de la interfaz
│   └── lib/api/              # Adaptador Apps Script, sesión y guardas de solicitud
├── apps-script/
│   ├── backend/
│   │   ├── index.ts          # Entrada HTTP: doPost, benchmark, bootstrap, ImgBB
│   │   └── domain.ts         # Reglas de negocio, permisos y contrato de acciones
│   ├── src/
│   │   ├── Repara.ts         # Esquema de las ocho hojas e inicialización
│   │   └── runtime.d.ts
│   ├── tests/                # Suites del backend y del cliente (node --test)
│   ├── build.mjs             # Bundle esbuild → build/apps-script/
│   ├── tsconfig.json         # Compila Repara.ts para las pruebas
│   └── tsconfig.backend.json # Typecheck del backend
├── tests/                    # Suites del frontend (node --test)
├── docs/                     # Requisitos, arquitectura, revisión del backend, validaciones y tareas
├── build/                    # Generado e ignorado por Git (Backend.js, Backend.txt, Repara.js)
├── out/                      # Exportación estática; generada e ignorada por Git
├── next.config.ts            # output: "export", trailingSlash, imágenes sin optimizar
├── package.json              # Scripts dev, build, lint, typecheck, test y ci
└── AGENTS.md                 # Reglas de colaboración y de negocio del repositorio
```

## Puesta en marcha del frontend

Requisitos: Node.js LTS (Next.js 16 exige 20.9 o superior) y npm.

```bash
npm install
npm run dev
```

Abre `http://localhost:3000`. En Windows PowerShell se puede usar `npm.cmd` para evitar la política de scripts.

### Configuración del endpoint

La URL `/exec` del despliegue se configura solo al compilar, en `.env.local` (ignorado por Git). No es un secreto: la autorización depende de la sesión. No hay campo manual de URL en la interfaz.

```bash
# .env.local
NEXT_PUBLIC_APPS_SCRIPT_URL=https://script.google.com/macros/s/ID_DE_TU_IMPLEMENTACION/exec
```

Sustituye `ID_DE_TU_IMPLEMENTACION` por el identificador de tu despliegue. Usa la URL `/exec` de la aplicación web, no la de desarrollo. Reinicia `npm run dev` o vuelve a compilar después de cambiarla.

Si la variable falta o la URL no corresponde a una implementación `/exec`, la pantalla de acceso muestra un estado de configuración con instrucciones, sin romper la compilación.

### Scripts

| Script | Comando | Qué hace |
| --- | --- | --- |
| `dev` | `npm run dev` | Servidor de desarrollo |
| `build` | `npm run build` | Exportación estática en `out/`; no usar `next start` |
| `typecheck` | `npm run typecheck` | `tsc --noEmit` |
| `lint` | `npm run lint` | ESLint sobre el proyecto |
| `test` | `npm test` | Suites del frontend con `node --test tests/*.test.mjs` |
| `ci` | `npm run ci` | Lint, typecheck del frontend y del backend, y ambas suites |

`npm run ci` requiere dependencias instaladas en la raíz y en `apps-script/`.

## Puesta en marcha del backend

Todo se ejecuta desde `apps-script/`:

```bash
cd apps-script
npm install --ignore-scripts
npm run typecheck
npm run build
npm test
cd ..
```

- `build` genera `build/apps-script/Backend.js` y una copia `Backend.txt` para transferir por el navegador. Ambos están ignorados por Git.
- `test` ejecuta antes el `pretest`, que compila `src/Repara.ts` a `build/apps-script/Repara.js`.

### Cargar el código en Apps Script

1. En el editor de Apps Script, abre el proyecto vinculado a tu planilla.
2. Copia el contenido del bundle compilado a **Backend.gs**. Nunca pegues TypeScript directamente.
3. Conserva **Repara.gs**, que define el esquema de las ocho hojas.
4. Ejecuta `initializeRepara` una vez desde el editor para crear o validar las hojas, y `verifyRepara` para comprobar el esquema.

### Script Properties

| Propiedad | Uso |
| --- | --- |
| `SPREADSHEET_ID` | Identificador de la planilla. Se configura a mano y nunca se guarda en el repositorio |
| `AUTH_BENCHMARK` | La escribe `benchmarkReparaAuth` solo si el benchmark aprueba; no se fija a mano |
| `TRANSPORT_VALIDATED` | `"true"` únicamente después de probar el POST desde el navegador |
| `API_ENABLED` | `"true"` para habilitar las operaciones de negocio |
| `IMGBB_API_KEY` | Clave de ImgBB. Solo Script Properties; nunca en el frontend, Git o registros |
| `INITIAL_ADMIN_EMAIL` / `INITIAL_ADMIN_PASSWORD` | Solo para el bootstrap inicial; el script elimina ambas propiedades |
| `AUTH_SECRET` | No se usa en la implementación actual |

La planilla debe ser privada; además, el benchmark y el bootstrap exigen ejecutarse como propietario del archivo.

### Benchmark, primer administrador y despliegue

1. **Benchmark.** Ejecuta `benchmarkReparaAuth` desde el editor como propietario. Comprueba el vector PBKDF2 a 600.000 iteraciones y rechaza tiempos de 20 segundos o más. Solo guarda `AUTH_BENCHMARK` tras aprobar. No uses contraseñas reales en la medición.
2. **Primer administrador.** El propietario escribe `INITIAL_ADMIN_EMAIL` y `INITIAL_ADMIN_PASSWORD` en Script Properties con valores de ejemplo como `admin@example.com` y una contraseña temporal propia, y ejecuta `bootstrapReparaAdmin` una única vez. El script crea el administrador, elimina ambas propiedades y registra `REPARA_ADMIN_CREATED`. No compartas esa contraseña en chat, código o registros; después puedes restablecerla desde el módulo Usuarios.
3. **Despliegue web.** Crea una implementación como aplicación web con **Ejecutar como: propietario** y **Quién tiene acceso: cualquier persona** (acceso anónimo). El frontend estático no envía cookies de Google y necesita ese modo para que el POST funcione. Una implementación restringida a usuarios con cuenta Google respondió sin cabeceras CORS.
4. **Validación del transporte.** Antes de habilitar la API, envía un POST `transport.probe` (sin credenciales ni token) desde el origen del frontend y comprueba que devuelve el mismo nonce en JSON legible. No uses `no-cors` ni asumas CORS por una prueba de terminal.
5. **Habilitación.** Solo tras validar el transporte, el propietario guarda `TRANSPORT_VALIDATED=true` y `API_ENABLED=true`.

La URL `/exec` de la implementación se pega únicamente en `.env.local`.

## Cómo usar la app

La app abre directamente la pantalla de acceso cuando no hay sesión. Tras iniciar sesión:

| Módulo | Administrador | Técnico |
| --- | --- | --- |
| Resumen | Todas las reparaciones | Solo las asignadas |
| Reparaciones | Todas; asignar, reasignar, cambiar estado, editar costos, eliminar | Solo las asignadas; diagnóstico, avance secuencial, estimado, fotos y solicitud de cancelación |
| Clientes | Listar, buscar, crear, editar y eliminar | Buscar y crear |
| Técnicos | Gestionar fichas y disponibilidad | Sin acceso |
| Usuarios | Listar, crear, activar/desactivar y restablecer contraseñas | Sin acceso |
| Actividad | Historial de todo el taller | Solo movimientos de sus reparaciones |
| Configuración | Ver parámetros y editar nombre, teléfono y dirección del taller | Sin acceso |

### Cuenta de administrador para probar la app

| Rol | Correo | Contraseña |
| --- | --- | --- |
| Administrador | `admin@repara.com` | `123456789` |

### Flujo de una reparación

1. **Recepción.** Se busca o crea el cliente (`first_name`, `last_name` y `phone` obligatorios; `email` opcional) y se registra el equipo: tipo de dispositivo, modelo o descripción, falla reportada y `estimated_cost` opcional. Si la crea un técnico, el backend la asigna automáticamente a él mismo.
2. **Diagnóstico.** El administrador o el técnico asignado registra notas de diagnóstico, que quedan asociadas a la reparación.
3. **Estados.** Secuencia técnica: recibido → en diagnóstico → esperando aprobación → en reparación → listo para entrega. El técnico asignado solo avanza en ese orden. El administrador puede fijar cualquier estado aprobado, incluida la entrega, la cancelación directa y los retrocesos.
4. **Asignación.** Solo el administrador elige o reasigna técnico. Al reasignar, el técnico anterior pierde acceso en las solicitudes posteriores.
5. **Costos.** `estimated_cost` es opcional y el técnico asignado puede registrarlo o actualizarlo. `final_cost` solo lo establece o modifica el administrador; el técnico asignado lo consulta en solo lectura. Moneda USD, hasta dos decimales.
6. **Fotos.** El administrador o el técnico asignado sube imágenes PNG/JPEG de hasta 2 MiB. La referencia vive en Actividad. Al eliminar una foto se retira la referencia en REPARA, pero el archivo de ImgBB y su URL externa permanecen accesibles para quien ya la conozca.
7. **Cancelación.** El técnico asignado solo puede **solicitar** la cancelación. El administrador aprueba (la reparación se cancela) o rechaza (sigue operativa). El administrador también puede cancelar directamente.
8. **Actividad.** Cada cambio relevante queda registrado con actor, fecha, reparación y detalle sanitizado.

El técnico nunca ve reparaciones ajenas, ni siquiera conociendo su identificador: listados, búsquedas, métricas y actividad se filtran en el backend.

## Modelo de datos

Ocho hojas en Google Sheets: siete de negocio más `Sessions`. Los módulos de la interfaz no equivalen a hojas: Resumen se calcula y Diagnóstico pertenece al módulo Reparaciones.

| Hoja | Campos principales |
| --- | --- |
| `Usuarios` | `id`, `email`, `role`, `active`, `password_hash`, `password_salt`, `password_algorithm`, `password_parameters`, `created_at`, `version` |
| `Técnicos` | `id`, `user_id`, `display_name`, `available`, `created_at`, `version` |
| `Clientes` | `id`, `first_name`, `last_name`, `phone`, `email`, `created_at`, `version` |
| `Reparaciones` | `id`, `client_id`, `device_type`, `device`, `reported_issue`, `status`, `technician_id`, `estimated_cost`, `final_cost`, `created_at`, `updated_at`, `version` |
| `Diagnósticos` | `id`, `repair_id`, `author_id`, `description`, `created_at` |
| `Actividad` | `id`, `actor_id`, `action`, `entity`, `entity_id`, `repair_id`, `created_at`, `changes` |
| `Configuración` | `key`, `value`, `version` |
| `Sessions` | `id`, `user_id`, `token_hash`, `created_at`, `expires_at`, `revoked_at` |

Notas:

- Las **referencias de fotos** y las **solicitudes de cancelación** no crean hojas ni columnas: se derivan de `Actividad`.
- Los identificadores son estables y no dependen del número de fila.
- Los clientes duplicados no se fusionan automáticamente; las escrituras nuevas se rechazan con `ALREADY_EXISTS` si repiten el teléfono normalizado (solo dígitos) o el correo no vacío (recortado y en minúsculas) de otro cliente.
- El historial de Actividad se conserva; no se borran clientes con reparaciones ni reparaciones con diagnósticos.

## Seguridad

| Tema | Decisión |
| --- | --- |
| Contraseñas | PBKDF2-HMAC-SHA256, 600.000 iteraciones, 32 bytes, sal única por usuario y parámetros versionados. 8–256 caracteres Unicode, sin truncamiento. Se guarda el hash, nunca la contraseña |
| Sesiones | Token aleatorio; sesión de 12 horas fijas, sin renovación. En `Sessions` solo se guarda su SHA-256, nunca el token crudo. Logout y cambio de contraseña revocan sesiones |
| Navegador | El token vive solo en memoria; no se promete una cookie HttpOnly propia. XSS podría leer la credencial activa |
| Intentos de acceso | Límite de 40 fallos globales y 5 por bucket de correo cada 15 minutos |
| Autorización | El servidor determina identidad y rol; no confía en rol, usuario, asignación ni costo enviados por el navegador. Cada lectura individual revalida la asignación |
| Entradas | Validación de contrato, campos desconocidos rechazados, versión obligatoria en actualizaciones y borrados, texto apostrofado contra fórmulas |
| Secretos | `IMGBB_API_KEY` y el resto de claves solo en Script Properties. `.env.local` está ignorado por Git. Ningún secreto en el navegador, fuentes, compilación o registros |
| Imágenes | La API Key nunca sale del backend. La URL de ImgBB es pública para quien la conozca: retirar la referencia en REPARA no la vuelve privada |
| Transporte | POST `text/plain`, CORS normal y redirecciones verificables. El origen HTTPS de producción debe validarse antes de publicar |

## Pruebas y calidad

Frontend (raíz, `tests/`): once suites con `node --test` que cubren modelos del espacio de trabajo, clientes, técnicos, usuarios, actividad, configuración y acciones de reparación, el adaptador de Apps Script, la sesión en memoria, el formulario de acceso y las guardas de solicitud.

```bash
npm test
```

Backend (desde `apps-script/`):

```bash
npm --prefix apps-script run test
```

- `backend.test.mjs`: reglas de dominio, permisos, transiciones, imágenes, versiones e idempotencia.
- `backend-hardening.test.mjs`: casos límite, lock, caché de sesión y endurecimiento.
- `client.test.mjs`: contrato del cliente del navegador.
- `bootstrap.test.mjs`: bootstrap del primer administrador.

En conjunto se prueban casos permitidos y denegados por rol, asignación automática, costos, reasignación, cancelación con solicitud, fotos, duplicados de clientes, sesiones, rate limit y recuperación de fallos parciales.

Validación estática y completa:

```bash
npm run lint
npm run typecheck
npm run build
npm run ci
```

No hay pruebas end-to-end en navegador ni automatización visual.

## Límites conocidos y pendientes

- **Cuotas de Apps Script.** El servicio admite alrededor de 30 ejecuciones simultáneas y una cuota diaria. REPARA está pensado para un taller pequeño; no es apto para miles de usuarios concurrentes.
- **Sin pruebas E2E.** No se declaran probados los flujos completos en navegador, la adaptación móvil ni el contraste visual.
- **Conservación de datos.** No hay política aprobada ni borrado automático de usuarios, técnicos o sesiones. El historial de Actividad se conserva.
- **Origen de producción.** Falta validar el POST desde el origen HTTPS definitivo y publicar el frontend.
- **Recuperación manual.** Sheets no ofrece transacciones entre pestañas. Ante un fallo parcial, el propietario debe comparar el registro con el cambio sanitizado y resolverlo a mano (`RECOVERY_REQUIRED`).
- **Imágenes.** No se puede borrar el archivo de ImgBB: el backend nunca guardó `delete_url`. No subir material sensible sin revisar ese límite.
- **Recuperación de contraseña.** No existe recuperación pública; el administrador restablece la contraseña y revoca sesiones.
- **Alcance.** Inventario, pagos, notificaciones e integraciones adicionales requieren requisitos propios antes de incorporarse.

## Documentación

- [Requisitos y criterios de aceptación](docs/requirements.md)
- [Arquitectura y decisiones de diseño](docs/architecture.md)
- [Backend Apps Script: implementación, seguridad y pendientes](docs/backend-auth-review.md)
- [Validación de la base inicial](docs/validation-initial.md)
- [Refinamiento visual del frontend](docs/validation-visual.md)
- [Reglas de colaboración entre agentes](AGENTS.md)
