# EFAS CondoSys — Dos ediciones (`full` y `demo`) e integración con CRM

Este repositorio está preparado para publicarse **una sola vez en GitHub** y desplegarse como **dos proyectos independientes en Vercel**: la versión **Completa** y la versión **Demo**.

---

## 1. Despliegue en Vercel (1 repositorio → 2 proyectos)

1. Sube este proyecto a tu repositorio de GitHub (`main`).
2. En Vercel, importa **el mismo repositorio** dos veces:
   - Proyecto 1: `efas-el-valle-prod` (ej. `app.tudominio.com`)
   - Proyecto 2: `efas-el-valle-demo` (ej. `demo.tudominio.com`)

### Variables de entorno — Proyecto **Completo** (`full`)

```env
APP_EDITION=full
NEXT_PUBLIC_APP_EDITION=full
TURSO_DATABASE_URL=libsql://tu-base-produccion.turso.io
TURSO_AUTH_TOKEN=...
SESSION_SECRET=minimo-32-caracteres-aleatorios
TURSO_CREDENTIALS_ENCRYPTION_KEY=clave-base64-32-bytes
CRON_SECRET=secreto-del-cron
```

### Variables de entorno — Proyecto **Demo** (`demo`)

Usa **otra base de datos Turso aislada** (con datos de ejemplo ficticios, nunca datos reales de clientes):

```env
APP_EDITION=demo
NEXT_PUBLIC_APP_EDITION=demo
DEMO_READ_ONLY=true
NEXT_PUBLIC_DEMO_READ_ONLY=true
DEMO_ACCESS_ENABLED=true
DEMO_ADMIN_EMAIL=demo-admin@tudominio.com
DEMO_OWNER_EMAIL=demo-propietario@tudominio.com
NEXT_PUBLIC_CRM_BUY_URL=https://tu-crm.com/catalogo/efas-condosys?accion=comprar
NEXT_PUBLIC_CRM_DOWNLOAD_URL=https://tu-crm.com/catalogo/efas-condosys?accion=demo
TURSO_DATABASE_URL=libsql://tu-base-demo.turso.io
TURSO_AUTH_TOKEN=...
SESSION_SECRET=otro-secreto-minimo-32-caracteres
```

### Comportamiento automático de la edición `demo`

- **Franja superior (`DemoBanner`)**: visible solo en modo `demo`, con botones hacia tu CRM (`Adquirir completo` y `Descargar demo`).
- **Bloqueo de escrituras (`DEMO_READ_ONLY=true`)**: las rutas `POST`/`PATCH`/`DELETE` de `/api/data/*`, `/api/admin/users`, `/api/super-admin/condos`, `/api/offline/sync`, `/api/auth/bootstrap` y `/api/bcv/sync` responden `403` con `code: "DEMO_READ_ONLY"` y `buyUrl`. Si deseas que la demo permita probar escrituras sobre la base sandbox, cambia `DEMO_READ_ONLY=false` y `NEXT_PUBLIC_DEMO_READ_ONLY=false`.
- **Acceso rápido sin exponer contraseñas**: con `DEMO_ACCESS_ENABLED=true`, en `/login` aparece un botón para entrar como Administrador u Propietario demo llamando a `POST /api/auth/demo` (nunca permite `super-admin` ni envía contraseñas al navegador).

---

## 2. Endpoints útiles para tu CRM

- `GET /api/edition` (público, con CORS habilitado): devuelve el producto, si es `full` o `demo`, `demoReadOnly`, `demoAccessEnabled`, `buyUrl` y `downloadUrl`.
- `GET /api/health`: incluye además `edition`, `demoMode`, `demoReadOnly`, estado de Turso y configuración del servidor.

Ejemplo de respuesta de `GET /api/edition`:

```json
{
  "product": "EFAS CondoSys",
  "edition": "demo",
  "demoMode": true,
  "demoReadOnly": true,
  "buyUrl": "https://tu-crm.com/catalogo/efas-condosys?accion=comprar",
  "downloadUrl": "https://tu-crm.com/catalogo/efas-condosys?accion=demo",
  "demoAccessEnabled": true,
  "demoPortals": { "admin": true, "owner": true }
}
```

---

## 3. Cómo integrarlo al catálogo de tu CRM

En el registro del producto **EFAS CondoSys** dentro de tu CRM, guarda dos campos (o flags) editables:

1. `demo_url`: URL del despliegue Vercel en modo `demo` (o archivo instalable/ZIP si ofreces descarga offline).
2. `demo_enabled`: `true/false` — controla si el botón **Probar Demo / Descargar Demo** aparece en el catálogo.
3. `purchase_enabled`: `true/false` — controla si el botón **Comprar / Solicitar licencia** aparece en el catálogo.
4. `full_url` / `plan_price`: enlace o proceso de pago para la versión completa.

### Flujo recomendado en producción

1. **Catálogo del CRM**: lee `demo_enabled` y `purchase_enabled` desde tu CRM para mostrar dinámicamente los botones **Ver/Descargar Demo** y **Comprar**.
2. **Descarga Demo**: si el cliente elige la demo:
   - Opción A (web, recomendada): lo rediriges a `demo.tudominio.com/welcome` (y puedes registrar el lead en tu CRM antes de redirigir).
   - Opción B (descargable): le entregas el ZIP/release de GitHub de la versión demo (o un enlace firmado temporal generado por el CRM).
3. **Compra**: cuando el CRM confirma el pago:
   - **Modelo SaaS (recomendado)**: tu CRM llama a la API de tu servidor principal o crea el condominio en Turso (un tenant nuevo en `condo_registry` + usuario `admin` en `auth_users`), y envía por correo al cliente la URL de `app.tudominio.com/login?role=admin` junto con sus credenciales temporales.
   - **Modelo licencia instalada**: el CRM le entrega acceso al repositorio privado / release completo y genera las variables (`TURSO_*`, `SESSION_SECRET`) para su propio despliegue en Vercel.
4. **Cierre comercial desde la demo**: como el despliegue `demo` tiene `NEXT_PUBLIC_CRM_BUY_URL` apuntando de vuelta a la ficha del producto en tu CRM, cualquier visitante que intente modificar datos en modo solo lectura o pulse **Adquirir completo** regresa directo al checkout de tu CRM.
