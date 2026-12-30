import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { deleteCondoDatabase, provisionCondoDatabase } from '@/lib/turso/provisioning';
import { requireAdminSession, hashPassword } from '@/lib/turso/session';
import { ensureTenantSchema, ensureTursoRegistrySchema, findCondoDatabase, getTursoRegistryConfig, SHARED_REGISTRY_MARKER } from '@/lib/turso/registry';
import { tursoBatch, tursoExecute } from '@/lib/turso/http';
import { BCV_RATE_URL, fetchBcvRatesLast60Days } from '@/lib/bcv-sync';
import { blockIfDemoReadOnly } from '@/lib/edition-guard';
import { acquireCondoLifecycleLock } from '@/lib/turso/tenant-write-lease';
export const runtime = 'nodejs';
// El límite de ejecución queda por debajo del TTL de leases/bloqueos (10 min).
export const maxDuration = 300;

function sameOriginCheck(request: Request): void {
  const origin = request.headers.get('origin');
  const rawHost = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';
  const host = rawHost.split(',')[0].trim();
  if (!origin || !host) throw new Error('FORBIDDEN');
  try {
    if (new URL(origin).host !== host) throw new Error('FORBIDDEN');
  } catch {
    throw new Error('FORBIDDEN');
  }
}

export async function GET() {
  try {
    const session = await requireAdminSession();
    if (session.role !== 'super-admin') return NextResponse.json({ error: 'Solo el superadministrador.' }, { status: 403 });
    await ensureTursoRegistrySchema();
    const { url, token } = getTursoRegistryConfig();
    const result = await tursoExecute(url, token, 'SELECT condo_id,display_name,status,created_at FROM condo_registry ORDER BY created_at DESC');
    return NextResponse.json({ condos: result.rows.map(row => ({ id: String(row[0]), name: String(row[1]), nombre: String(row[1]), status: String(row[2]), createdAt: row[3] })) });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return NextResponse.json({ error: message === 'UNAUTHORIZED' ? 'Debes iniciar sesión.' : 'No se pudo consultar el directorio de condominios.' }, { status: message === 'UNAUTHORIZED' ? 401 : 500 });
  }
}

export async function POST(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  let provisionedCondoId: string | null = null;
  try {
    sameOriginCheck(request);
    const session = await requireAdminSession();
    if (session.role !== 'super-admin') return NextResponse.json({ error: 'Solo el superadministrador puede crear condominios.' }, { status: 403 });
    const body = await request.json();
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const adminEmail = typeof body.adminEmail === 'string' ? body.adminEmail.trim().toLowerCase() : '';
    const adminPassword = typeof body.adminPassword === 'string' ? body.adminPassword : '';
    if (!displayName || displayName.length > 120) return NextResponse.json({ error: 'Nombre de condominio inválido.' }, { status: 400 });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail) || adminEmail.length > 254) return NextResponse.json({ error: 'Correo del administrador inválido.' }, { status: 400 });
    if (adminPassword.length < 12 || adminPassword.length > 200) return NextResponse.json({ error: 'La contraseña inicial debe tener al menos 12 caracteres.' }, { status: 400 });

    await ensureTursoRegistrySchema();
    const config = getTursoRegistryConfig();
    const exists = await tursoExecute(config.url, config.token, 'SELECT user_id FROM auth_users WHERE email=? LIMIT 1', [adminEmail]);
    if (exists.rows.length) return NextResponse.json({ error: 'Ese correo ya pertenece a una cuenta.' }, { status: 409 });

    const condoId = 'condo-' + randomUUID();
    // CondoNEXO exige una base Turso exclusiva para cada comunidad.
    // Si falta la configuración de aprovisionamiento, se falla sin crear un tenant compartido.
    provisionedCondoId = condoId;
    const provisioned = await provisionCondoDatabase({ condoId, displayName });
    const databaseName = provisioned.databaseName;

    const userId = randomUUID();
    const passwordHash = await hashPassword(adminPassword);
    await tursoExecute(config.url, config.token,
      "INSERT INTO auth_users(user_id,email,password_hash,role,condo_id,active) VALUES(?,?,?,'admin',?,1)",
      [userId, adminEmail, passwordHash, condoId]);

    const db = await findCondoDatabase(condoId);
    if (!db) throw new Error('No se pudo abrir la base del condominio.');
    await ensureTenantSchema(db);

    const now = new Date().toISOString();
    const registrationKey = 'KEY-' + randomUUID().slice(0, 8).toUpperCase();
    let initialRates: any[] = [];
    let bcvSyncMeta: { bcvLastSyncAt: string; bcvSource: string } | null = null;
    try {
      const bcv = await fetchBcvRatesLast60Days();
      initialRates = bcv.history;
      bcvSyncMeta = { bcvLastSyncAt: bcv.fetchedAt, bcvSource: BCV_RATE_URL };
    } catch {
      // Si BCV Today no responde al momento del alta, el primer acceso y el cron diario poblarán los 60 días.
    }
    const condoDocument = { id: condoId, name: displayName.toUpperCase(), nombre: displayName.toUpperCase(), registrationKey, status: 'active', createdAt: now };
    await tursoExecute(db.databaseUrl, db.databaseToken,
      'INSERT INTO app_documents(collection_name,document_id,document_json) VALUES(?,?,?) ON CONFLICT(collection_name,document_id) DO UPDATE SET document_json=excluded.document_json,updated_at=CURRENT_TIMESTAMP',
      ['condominios', condoId, JSON.stringify(condoDocument)]);
    await tursoExecute(db.databaseUrl, db.databaseToken,
      'INSERT INTO app_documents(collection_name,document_id,document_json) VALUES(?,?,?) ON CONFLICT(collection_name,document_id) DO UPDATE SET document_json=excluded.document_json,updated_at=CURRENT_TIMESTAMP',
      ['condominios/' + condoId + '/config', 'mainSettings', JSON.stringify({ companyInfo: { name: displayName, logo: '' }, exchangeRates: initialRates, propertyStructure: { type: 'streets-houses', hasTowers: false, towers: [], buildings: [] }, ...(bcvSyncMeta || {}), lastUpdated: now })]);

    return NextResponse.json({ ok: true, condoId, databaseName, adminEmail, registrationKey }, { status: 201 });
  } catch (error) {
    if (provisionedCondoId) {
      try {
        const { url, token } = getTursoRegistryConfig();
        const tenant = await tursoExecute(url, token,
          'SELECT database_url,database_token FROM condo_registry WHERE condo_id=? LIMIT 1', [provisionedCondoId]);
        if (!tenant.rows.length || typeof tenant.rows[0][0] !== 'string' || typeof tenant.rows[0][1] !== 'string') {
          throw new Error('No se pudo resolver la base recién aprovisionada para compensar el alta.');
        }
        if (tenant.rows[0][0] !== SHARED_REGISTRY_MARKER || tenant.rows[0][1] !== SHARED_REGISTRY_MARKER) {
          await deleteCondoDatabase(String(tenant.rows[0][0]), provisionedCondoId);
        } else {
          throw new Error('La compensación detectó un marcador de base compartida inesperado; se protegieron los datos.');
        }
        await tursoBatch(url, token, [
          { sql: 'DELETE FROM auth_users WHERE condo_id=?', args: [provisionedCondoId] },
          { sql: 'DELETE FROM condo_registry WHERE condo_id=?', args: [provisionedCondoId] }
        ]);
      } catch {
        try {
          const { url, token } = getTursoRegistryConfig();
          await tursoExecute(url, token, "UPDATE condo_registry SET status='failed', updated_at=CURRENT_TIMESTAMP WHERE condo_id=?", [provisionedCondoId]);
        } catch { /* se conserva el registro para recuperación manual */ }
      }
    }
    const message = error instanceof Error ? error.message : '';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : message === 'CONDO_WRITERS_BUSY_OR_LIFECYCLE_LOCKED' ? 409 : 500;
    return NextResponse.json({ error: status === 401 ? 'Debes iniciar sesión como superadministrador.' : status === 403 ? 'Origen no autorizado.' : 'No se pudo crear el condominio. Se intentó revertir el aprovisionamiento; revisa el directorio si quedó en estado fallido.' }, { status });
  }
}

export async function PATCH(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  try {
    sameOriginCheck(request);
    const session = await requireAdminSession();
    if (session.role !== 'super-admin') return NextResponse.json({ error: 'Solo el superadministrador.' }, { status: 403 });
    const body = await request.json();
    const condoId = typeof body.condoId === 'string' ? body.condoId : '';
    const status = body.status;
    if (!condoId || !['active', 'suspended'].includes(status)) return NextResponse.json({ error: 'Datos de estado inválidos.' }, { status: 400 });
    await ensureTursoRegistrySchema();
    const { url, token } = getTursoRegistryConfig();
    const current = await tursoExecute(url, token,
      'SELECT status FROM condo_registry WHERE condo_id=? LIMIT 1', [condoId]);
    if (!current.rows.length) return NextResponse.json({ error: 'Condominio no encontrado.' }, { status: 404 });
    const previousStatus = String(current.rows[0][0]);
    if (!['active', 'suspended'].includes(previousStatus)) {
      return NextResponse.json({ error: 'El condominio tiene una operación en curso o requiere revisión; no se puede cambiar su estado.' }, { status: 409 });
    }
    await tursoExecute(url, token,
      'INSERT INTO support_audit_events(event_id,super_admin_user_id,condo_id,action,collection_name,document_id) VALUES(?,?,?,?,?,?)',
      [randomUUID(), session.userId, condoId, 'saas.condo.status.change.requested', 'condo_registry', condoId]);
    const result = await tursoExecute(url, token,
      'UPDATE condo_registry SET status=?,updated_at=CURRENT_TIMESTAMP WHERE condo_id=? AND status=?',
      [status, condoId, previousStatus]);
    if (!result.rowsAffected) return NextResponse.json({ error: 'El estado cambió en paralelo. Actualiza el directorio e inténtalo de nuevo.' }, { status: 409 });
    await tursoExecute(url, token,
      'INSERT INTO support_audit_events(event_id,super_admin_user_id,condo_id,action,collection_name,document_id) VALUES(?,?,?,?,?,?)',
      [randomUUID(), session.userId, condoId, 'saas.condo.status.change.completed:' + status, 'condo_registry', condoId]);
    return NextResponse.json({ ok: true, condoId, status });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return NextResponse.json({ error: message === 'UNAUTHORIZED' ? 'Debes iniciar sesión.' : message === 'FORBIDDEN' ? 'Origen no autorizado.' : 'No se pudo actualizar el estado.' }, { status: message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : 500 });
  }
}


export async function DELETE(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  let frozenCondoId: string | null = null;
  let frozenPreviousStatus: string | null = null;
  let destructiveStepStarted = false;
  let deletionActorId: string | null = null;
  let releaseLifecycleLock: (() => Promise<void>) | null = null;
  try {
    sameOriginCheck(request);
    const session = await requireAdminSession();
    if (session.role !== 'super-admin') return NextResponse.json({ error: 'Solo el superadministrador puede eliminar condominios.' }, { status: 403 });
    deletionActorId = session.userId;
    const body = await request.json().catch(() => ({}));
    const condoId = typeof body.condoId === 'string' ? body.condoId.trim() : '';
    const confirmation = typeof body.confirmation === 'string' ? body.confirmation : '';
    if (!condoId || condoId.length > 128) return NextResponse.json({ error: 'Condominio inválido.' }, { status: 400 });
    if (confirmation !== 'ELIMINAR ' + condoId) return NextResponse.json({ error: 'La confirmación no coincide. Escribe ELIMINAR seguido del identificador del condominio.' }, { status: 400 });

    await ensureTursoRegistrySchema();
    const { url, token, dedicatedRegistry } = getTursoRegistryConfig();
    const found = await tursoExecute(url, token,
      'SELECT display_name,database_url,database_token,status FROM condo_registry WHERE condo_id=? LIMIT 1', [condoId]);
    if (!found.rows.length) return NextResponse.json({ error: 'Condominio no encontrado.' }, { status: 404 });
    const [displayName, databaseUrl, databaseToken, currentStatus] = found.rows[0];
    if (!['active', 'suspended'].includes(String(currentStatus))) {
      return NextResponse.json({ error: 'El condominio tiene una operación en curso o requiere revisión. No se eliminó nada.' }, { status: 409 });
    }
    if (typeof databaseUrl !== 'string' || typeof databaseToken !== 'string') {
      return NextResponse.json({ error: 'El registro de base de datos está incompleto; no se eliminó nada.' }, { status: 409 });
    }
    const sharedUrl = databaseUrl === SHARED_REGISTRY_MARKER;
    const sharedToken = databaseToken === SHARED_REGISTRY_MARKER;
    if (sharedUrl && dedicatedRegistry && (!process.env.TURSO_DATABASE_URL?.trim() || !process.env.TURSO_AUTH_TOKEN?.trim())) {
      return NextResponse.json({ error: 'No se configuró la base Turso compartida de origen; se protegieron los datos y no se eliminó el condominio.' }, { status: 409 });
    }
    if (sharedUrl !== sharedToken) {
      return NextResponse.json({ error: 'El registro de almacenamiento está inconsistente; no se eliminó ningún dato.' }, { status: 409 });
    }
    releaseLifecycleLock = await acquireCondoLifecycleLock(condoId);

    // Congelar el tenant mediante transición condicional antes de eliminarlo.
    // Esto bloquea nuevas resoluciones de conexión y evita competir con migraciones.
    await tursoExecute(url, token,
      'INSERT INTO support_audit_events(event_id,super_admin_user_id,condo_id,action,collection_name,document_id) VALUES(?,?,?,?,?,?)',
      [randomUUID(), session.userId, condoId, 'saas.condo.delete.requested', 'condo_registry', condoId]);
    const freeze = await tursoExecute(url, token,
      'UPDATE condo_registry SET status=\'provisioning\',updated_at=CURRENT_TIMESTAMP WHERE condo_id=? AND status=?',
      [condoId, String(currentStatus)]);
    if (!freeze.rowsAffected) {
      return NextResponse.json({ error: 'El condominio cambió de estado en paralelo. No se eliminó nada.' }, { status: 409 });
    }
    frozenCondoId = condoId;
    frozenPreviousStatus = String(currentStatus);

    if (sharedUrl) {
      destructiveStepStarted = true;
      // En una base compartida se borran únicamente las rutas documentales de este condo.
      // Nunca se elimina físicamente la base común ni se toca el espacio de otros condominios.
      const sharedUrl = process.env.TURSO_DATABASE_URL?.trim() || url;
      const sharedToken = process.env.TURSO_AUTH_TOKEN?.trim() || token;
      await tursoBatch(sharedUrl, sharedToken, [
        { sql: "DELETE FROM app_documents WHERE (collection_name='condominios' AND document_id=?) OR substr(collection_name,1,length(?))=?", args: [condoId, 'condominios/' + condoId + '/', 'condominios/' + condoId + '/'] }
      ]);
      await tursoBatch(url, token, [
        { sql: 'INSERT INTO support_audit_events(event_id,super_admin_user_id,condo_id,action,collection_name,document_id) VALUES(?,?,?,?,?,?)', args: [randomUUID(), session.userId, condoId, 'saas.condo.delete.completed', 'condo_registry', condoId] },
        { sql: 'DELETE FROM auth_users WHERE condo_id=?', args: [condoId] },
        { sql: 'DELETE FROM condo_registry WHERE condo_id=?', args: [condoId] }
      ]);
    } else {
      // La API de Turso elimina solo el recurso dedicado validado por el aprovisionador.
      destructiveStepStarted = true;
      await deleteCondoDatabase(databaseUrl, condoId);
      await tursoExecute(url, token,
        'INSERT INTO support_audit_events(event_id,super_admin_user_id,condo_id,action,collection_name,document_id) VALUES(?,?,?,?,?,?)',
        [randomUUID(), session.userId, condoId, 'saas.condo.delete.completed', 'condo_registry', condoId]);
      // Si esta limpieza falla, la petición puede repetirse: la eliminación física es idempotente.
      await tursoBatch(url, token, [
        { sql: 'DELETE FROM auth_users WHERE condo_id=?', args: [condoId] },
        { sql: 'DELETE FROM condo_registry WHERE condo_id=?', args: [condoId] }
      ]);
    }
    return NextResponse.json({ ok: true, condoId, displayName: String(displayName || '') });
  } catch (error) {
    if (frozenCondoId && frozenPreviousStatus) {
      try {
        const { url, token } = getTursoRegistryConfig();
        if (!destructiveStepStarted) {
          // Si aún no se tocaron datos del tenant, devolverlo al estado anterior.
          await tursoExecute(url, token,
            "UPDATE condo_registry SET status=?,updated_at=CURRENT_TIMESTAMP WHERE condo_id=? AND status='provisioning'",
            [frozenPreviousStatus, frozenCondoId]);
        } else {
          // Tras iniciar una eliminación parcial, mantenerlo bloqueado para evitar
          // reactivar una base que podría estar incompleta o haber sido borrada.
          await tursoExecute(url, token,
            "UPDATE condo_registry SET status='failed',updated_at=CURRENT_TIMESTAMP WHERE condo_id=? AND status='provisioning'",
            [frozenCondoId]);
        }
        await tursoExecute(url, token,
          'INSERT INTO support_audit_events(event_id,super_admin_user_id,condo_id,action,collection_name,document_id) VALUES(?,?,?,?,?,?)',
          [randomUUID(), deletionActorId || 'unknown', frozenCondoId, destructiveStepStarted ? 'saas.condo.delete.failed' : 'saas.condo.delete.cancelled', 'condo_registry', frozenCondoId]);
      } catch { /* el registro permanece congelado si no puede verificarse la recuperación */ }
    }
    const message = error instanceof Error ? error.message : '';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : message === 'CONDO_WRITERS_BUSY_OR_LIFECYCLE_LOCKED' ? 409 : 500;
    return NextResponse.json({ error: status === 401 ? 'Debes iniciar sesión.' : status === 403 ? 'Origen no autorizado.' : status === 409 ? 'El condominio tiene escrituras activas u otra operación de ciclo de vida. Inténtalo nuevamente.' : 'No se pudo completar la eliminación segura del condominio. El estado se conserva bloqueado si no fue posible verificar la recuperación.' }, { status });
  } finally {
    await releaseLifecycleLock?.().catch(() => undefined);
  }
}
