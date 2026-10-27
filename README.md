# REPARA

Sistema de gestión de reparaciones de dispositivos electrónicos. El proyecto está en fase de definición: este repositorio contiene documentación inicial, sin aplicación implementada ni dependencias instaladas.

## Arquitectura prevista

| Capa | Tecnología | Responsabilidad |
| --- | --- | --- |
| Interfaz y servidor web | Next.js y TypeScript | Pantallas, sesión y acceso al backend desde el servidor |
| Estilos | Tailwind CSS | Diseño adaptable y componentes visuales |
| Backend de negocio | Google Apps Script | Validación, permisos y operaciones de dominio |
| Persistencia | Google Sheets | Clientes, usuarios, técnicos, reparaciones e historial |
| Imágenes | ImgBB mediante Apps Script | Subida desde el backend con API Key en Script Properties |

Se mantienen siete hojas de negocio más `Sessions`. Las sesiones duran 12 horas, sin renovación automática; la autenticación y el almacenamiento seguro de contraseñas requieren revisión antes de implementarse.

Al crear una reparación como técnico, el backend la asigna automáticamente según la identidad autenticada. Solo el administrador puede elegir o cambiar la asignación y establecer o modificar `final_cost`.

## Módulos

Dashboard, Clientes, Técnicos, Usuarios, Reparaciones, Actividad y Configuración. Su alcance y permisos están definidos en [Requisitos](docs/requirements.md).

## Lectura inicial

1. [Requisitos y criterios de aceptación](docs/requirements.md).
2. [Arquitectura y decisiones pendientes](docs/architecture.md).
3. [Responsabilidades y reglas de colaboración](AGENTS.md).

## Estado y siguiente fase

La rama inicial es `main`. No hay scripts de ejecución, pruebas automatizadas ni configuración de despliegue todavía.

Antes de implementar se deben definir autenticación, estados autorizados, acceso de técnicos a clientes y contratos de API. Después se prepararán tareas independientes con responsables y criterios de aceptación.
