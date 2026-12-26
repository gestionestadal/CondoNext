# CondoNext — SaaS para administración de condominios

CondoNext es una aplicación SaaS multiempresa construida con Next.js, React, TypeScript y Turso/libSQL. La persistencia oficial está en Turso; el navegador solo mantiene caché y una cola de operaciones offline, nunca una base de datos maestra local.

## Ediciones

El mismo código fuente admite dos despliegues independientes:

- **Demo:** instancia de demostración con cuentas y datos ficticios. Puede ser de solo lectura o interactiva; si permite escrituras, estas deben permanecer en una infraestructura Turso separada de producción.
- **Completa:** instancia comercial para clientes reales, con persistencia, usuarios y operaciones reales en Turso.

No se debe cambiar la edición de una instancia que ya contiene datos reales mediante una simple variable de entorno. Demo y Completa deben tener despliegues y credenciales de base de datos independientes.

## Arquitectura de datos

- El registro SaaS central administra condominios, usuarios, estado y credenciales cifradas de las bases tenant.
- Cada condominio puede tener una base Turso independiente, aprovisionada por la API de Turso.
- El modo compartido existente utiliza una sola base con aislamiento lógico por `condoId`; solo debe habilitarse conscientemente y con pruebas de autorización.
- Las credenciales de las bases tenant se cifran en servidor con AES-256-GCM.
- IndexedDB se utiliza únicamente para caché y cola offline. La confirmación definitiva ocurre al sincronizar con Turso.

## Desarrollo

Requisitos: Node.js 20 y npm.

```bash
npm ci
npm run typecheck
npm run build
```

Configura las variables de entorno a partir de `.env.example`. No guardes tokens reales en el repositorio.

## Despliegue

Consulta [docs/SAAS-DEPLOYMENT.md](docs/SAAS-DEPLOYMENT.md) para configurar Demo y Completa, el registro central, aprovisionamiento Turso, bootstrap del superadministrador y verificaciones previas a producción.

## Seguridad

- Los roles válidos de sesión son `super-admin`, `admin` y `owner`.
- Las rutas administrativas deben aceptar únicamente `super-admin` y `admin`; los propietarios usan rutas y permisos limitados.
- No se deben exponer tokens Turso al navegador.
- No se deben copiar datos reales a la instancia Demo.
- Las escrituras financieras requieren control de versión, autorización por tenant e idempotencia en los procesos offline.
