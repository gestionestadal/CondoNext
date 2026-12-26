# CondoNext: arquitectura SaaS con Turso y operación offline

## Fuente única de persistencia

Turso/libSQL es la única base de datos de la aplicación. No se utilizan bases locales del servidor, proveedores alternativos de base de datos ni servicios externos de autenticación o almacenamiento.

- El registro SaaS central administra condominios, usuarios, estado, planes y credenciales cifradas de las bases tenant.
- Cada condominio debe tener su propia base de datos Turso, aprovisionada mediante la API de Turso.
- Las sesiones se firman y validan en el servidor mediante `SESSION_SECRET`; las contraseñas se verifican contra hashes almacenados en Turso.
- Los documentos operativos, pagos, recibos, gastos, auditoría y configuración se persisten en la base Turso asignada al condominio.
- Los archivos adjuntos se almacenan como registros de archivo asociados al tenant en Turso; ningún bucket externo participa en la persistencia.

## Caché y operación offline

IndexedDB es exclusivamente una caché temporal y una cola de operaciones pendientes del navegador. No es una base de datos maestra, no autentica usuarios y no sustituye a Turso.

1. Validar en cliente los datos que puedan verificarse localmente.
2. Guardar la intención offline con una clave de idempotencia estable.
3. Mostrar el estado pendiente; nunca presentar una operación no sincronizada como pago confirmado.
4. Al recuperar conectividad, enviar las operaciones al API autenticado.
5. El servidor vuelve a validar sesión, rol, tenant, permisos, versión e idempotencia antes de escribir en Turso.
6. Retirar la operación de la cola solo después de recibir confirmación del servidor.

## Integridad y aislamiento

- No encolar contraseñas, tokens ni credenciales.
- No confiar en el `condoId`, el rol ni los saldos enviados por el navegador.
- Las escrituras financieras requieren control de versión e idempotencia.
- Un tenant nunca puede consultar ni modificar datos de otro tenant.
- Demo y Completa deben usar registros y credenciales Turso independientes.
- IndexedDB puede borrarse y no es un respaldo. Los respaldos y restauraciones deben ejecutarse desde Turso.

## Estado

La aplicación ya cuenta con un registro SaaS, aprovisionamiento de bases tenant, API de datos, sesión propia, cola offline e idempotencia. Antes de producción deben completarse pruebas de aislamiento, concurrencia, operaciones financieras, restauración de respaldos y recuperación de conflictos.
