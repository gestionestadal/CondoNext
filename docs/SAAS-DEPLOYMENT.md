# Guía de despliegue SaaS: Demo y Completa

## 1. Regla principal: dos despliegues, dos entornos de datos

Usa el mismo repositorio y la misma rama de código, pero crea dos proyectos independientes en Vercel:

| Proyecto | APP_EDITION | NEXT_PUBLIC_APP_EDITION | Datos |
|---|---|---|---|
| CondoNext Demo | demo | demo | Registro y bases Turso exclusivos de Demo |
| CondoNext Completo | full | full | Registro y bases Turso de producción |

No configures ambos proyectos con el mismo `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `TURSO_REGISTRY_DATABASE_URL` ni `TURSO_REGISTRY_AUTH_TOKEN`. La separación debe existir en las credenciales y en las bases, no solo en el banner o en la variable de edición.

## 2. Variables comunes por proyecto

Configura individualmente en Vercel:

- `TURSO_DATABASE_URL` y `TURSO_AUTH_TOKEN`: base principal del proyecto.
- `TURSO_REGISTRY_DATABASE_URL` y `TURSO_REGISTRY_AUTH_TOKEN`: registro central dedicado. En una instalación SaaS se recomienda mantenerlo separado de las bases tenant.
- Si el registro es dedicado y todavía existe algún condominio heredado con `database_url/database_token = shared-registry`, `TURSO_DATABASE_URL` y `TURSO_AUTH_TOKEN` deben apuntar explícitamente a la antigua base compartida. Sin esas dos variables, el acceso, la migración y la eliminación de esos tenants se bloquean de forma segura; nunca se usa el registro dedicado como sustituto.
- `SESSION_SECRET`: secreto aleatorio propio de cada despliegue, mínimo 32 caracteres.
- `TURSO_CREDENTIALS_ENCRYPTION_KEY`: clave base64 de 32 bytes, distinta por entorno.
- `TURSO_API_TOKEN`, `TURSO_ORG`, `TURSO_GROUP`: necesarios para aprovisionar automáticamente una base Turso por condominio.
- `EFAS_BOOTSTRAP_ADMIN_EMAIL`, `EFAS_BOOTSTRAP_ADMIN_PASSWORD`, `EFAS_BOOTSTRAP_TOKEN`: solo durante el bootstrap inicial. Retira estas variables después de crear el superadministrador.

No reutilices secretos entre Demo y Completa.

## 3. Configuración de Demo

- `APP_EDITION=demo`
- `NEXT_PUBLIC_APP_EDITION=demo`
- `DEMO_READ_ONLY=true` para una demostración de solo lectura.
- `DEMO_ACCESS_ENABLED=true` solo si se han creado y probado las cuentas demo.
- `DEMO_ADMIN_EMAIL` y `DEMO_OWNER_EMAIL`: correos de las cuentas demo existentes en el registro Turso de Demo.
- `NEXT_PUBLIC_CRM_BUY_URL`: destino comercial de compra.

Si se requiere una Demo interactiva, `DEMO_READ_ONLY=false` solo puede configurarse después de verificar que sus credenciales Turso apuntan exclusivamente al entorno Demo. Debe existir un procedimiento de restauración/resembrado de datos demo para recuperar el estado de muestra. No uses información de clientes reales como datos demo.

## 4. Configuración Completa

- `APP_EDITION=full`
- `NEXT_PUBLIC_APP_EDITION=full`
- No habilitar accesos rápidos demo.
- Mantener bootstrap deshabilitado después de crear el superadministrador.
- Activar el aprovisionamiento de bases tenant con las variables de API Turso.
- Definir política de respaldos y restauración antes de incorporar clientes reales.

## 5. Aislamiento de condominios

El registro central conserva el identificador, nombre, estado, URL y token cifrado de cada base tenant. Cuando está configurado el aprovisionamiento, cada condominio recibe una base propia.

El código también conserva un modo compartido identificado por `shared-registry`. En ese modo, varios condominios comparten la misma base y dependen del aislamiento lógico de las rutas y consultas. No se debe asumir que ese modo equivale a una base independiente por cliente. Antes de usarlo comercialmente, ejecutar pruebas negativas que intenten leer, modificar y borrar datos de otro `condoId`.

Las cuentas de propietario nunca deben acceder a rutas administrativas. Los endpoints de administración deben exigir `admin` o `super-admin`; las operaciones exclusivas de plataforma deben comprobar además `super-admin`.

## 6. Caché y operaciones offline

IndexedDB no es la base oficial ni un respaldo. Puede contener datos en el dispositivo y debe tratarse como información sensible. No almacenar contraseñas, tokens ni credenciales de Turso. Las operaciones offline deben revalidarse en el servidor, comprobar el tenant y utilizar claves de idempotencia y control de versiones.

## 7. Lista de aceptación antes de producción

- [ ] Demo y Completa usan registros Turso distintos.
- [ ] Cada entorno tiene secretos de sesión y cifrado diferentes.
- [ ] La cuenta Demo no existe en el registro Completo y viceversa.
- [ ] Los condominios de clientes tienen estado y base tenant correctos.
- [ ] Un propietario no puede crear, eliminar ni administrar usuarios.
- [ ] Un administrador no puede operar sobre otro condominio.
- [ ] Un superadministrador puede administrar el SaaS, sin saltarse las validaciones de estado.
- [ ] Las pruebas de pagos, recibos y saldos se ejecutan en una base de ensayo.
- [ ] Se ha probado restaurar un respaldo.
- [ ] `/api/health` confirma el registro Turso, esquema, secreto de sesión y configuración de cifrado/aprovisionamiento esperada.
- [ ] La compilación y el chequeo TypeScript pasan sin omitir errores.

## 8. Advertencia sobre migraciones

No ejecutar scripts SQLite locales ni migraciones heredadas contra producción. Toda migración de datos debe ser explícita, idempotente, respaldada y probada sobre una copia antes de aplicarse a una base tenant real.
