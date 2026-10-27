# Colaboración de agentes en REPARA

Estas instrucciones aplican a todo el repositorio. Leer primero README.md, docs/requirements.md y docs/architecture.md.

## Responsabilidades

| Participante | Responsabilidad | Entrega esperada |
| --- | --- | --- |
| Orquestador principal Codex | Planificar arquitectura y tareas, fijar contratos, coordinar sesiones, revisar e integrar cambios | Decisiones documentadas, tareas acotadas y reporte de validación |
| Trabajador Codex de frontend | Implementar la interfaz Next.js, TypeScript y Tailwind dentro del alcance asignado | Archivos cambiados y evidencia de validación |
| Trabajador Codex de backend | Implementar Apps Script, acceso a Sheets y permisos de negocio | Operaciones verificadas y pruebas de autorización |
| Trabajador Codex de calidad | Revisar contratos, permisos y flujos de integración | Hallazgos reproducibles y resultados de pruebas |
| Sesión OpenCode | Ejecutar una tarea explícita de desarrollo o revisión con archivos y límites asignados | Resumen, archivos modificados, pruebas y asuntos pendientes |

Los roles son un plan de colaboración; no implican que existan trabajadores activos ni herramientas OpenCode conectadas. No asumir disponibilidad de Alethe. El orquestador debe verificar las herramientas antes de prometer delegación automática.

## Asignación e integración

1. Definir objetivo, dependencias, archivos autorizados y criterios de aceptación antes de delegar.
2. Crear trabajadores o iniciar sesiones solo cuando el usuario autorice esa etapa.
3. Asignar conjuntos de archivos distintos a tareas paralelas. Coordinar cambios a contratos compartidos con el orquestador.
4. Respetar cambios ajenos; no sobrescribirlos ni revertirlos para resolver conflictos.
5. Reportar cambios, validaciones, limitaciones y decisiones pendientes. El orquestador revisa antes de integrar.

## Reglas de negocio obligatorias

- Administrador: gestión completa de todos los módulos y registros.
- Técnico: consultar únicamente reparaciones asignadas a su usuario; crear clientes y reparaciones; registrar diagnósticos y ejecutar transiciones de estado expresamente autorizadas en sus reparaciones asignadas.
- El backend asigna automáticamente cada reparación creada por un técnico al técnico correspondiente a su identidad autenticada. El técnico no puede elegir otro técnico al crearla.
- Solo el administrador puede elegir la asignación o reasignar reparaciones, y establecer o modificar `final_cost`. La asignación automática del backend al crear es la excepción explícita a la asignación administrativa.
- El técnico no puede consultar reparaciones ajenas ni eliminar reparaciones.
- Clientes: `first_name`, `last_name` y `phone` obligatorios; `email` opcional. Reparaciones: `estimated_cost` opcional; tipos iniciales `smartphone`, `tablet`, `laptop`, `desktop`, `smartwatch` y `other`.
- Las sesiones duran 12 horas sin renovación automática. Revisar autenticación y almacenamiento seguro de contraseñas antes de implementarlos.
- Mantener las siete hojas de negocio documentadas más `Sessions`. Explicar cualquier distribución alternativa antes de cambiar el diseño.
- Subir imágenes a ImgBB desde Apps Script. Guardar la API Key exclusivamente en Script Properties; nunca exponerla al frontend ni incluirla en Git o registros.
- Aplicar permisos y filtros en el backend, incluidas lecturas individuales, listados, búsquedas, métricas y exportaciones futuras. Ocultar controles en la interfaz no basta.
- No confiar en un rol, identificador de usuario, costo final o asignación enviado por el navegador como prueba de autorización.
- Si una operación no tiene permiso definido, denegarla hasta resolver el requisito. No ampliar permisos por inferencia.

## Calidad y seguridad

- Mantener TypeScript como lenguaje de la aplicación y contratos explícitos entre capas.
- Validar entradas en el backend y evitar devolver campos o registros fuera del permiso del usuario.
- Mantener credenciales, identificadores privados y datos reales fuera de Git y de los registros de diagnóstico.
- Añadir pruebas proporcionales al cambio; las reglas de acceso requieren casos permitidos y denegados.
- No declarar pruebas aprobadas si no se ejecutaron. Indicar cuando aún no existe infraestructura de pruebas.
- Actualizar la documentación cuando cambien arquitectura, alcance o permisos.

## Límite de la fase inicial

En esta fase solo se autoriza Git y documentación inicial. No implementar funcionalidades, instalar dependencias, conectar servicios externos, crear trabajadores, realizar commits ni hacer pushes. Una instrucción posterior del usuario puede ampliar este alcance.
