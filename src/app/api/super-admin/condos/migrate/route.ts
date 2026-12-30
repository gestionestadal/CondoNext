import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { migrateLegacyCondoDatabase } from '@/lib/turso/provisioning';
import { ensureTursoRegistrySchema, getTursoRegistryConfig } from '@/lib/turso/registry';
import { requireAdminSession } from '@/lib/turso/session';
import { tursoExecute } from '@/lib/turso/http';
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

export async function POST(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  let releaseLifecycleLock: (() => Promise<void>) | null = null;
  try {
    sameOriginCheck(request);
    const session = await requireAdminSession();
    if (session.role !== 'super-admin') return NextResponse.json({ error: 'Solo el superadministrador.' }, { status: 403 });
    const body = await request.json().catch(() => ({}));
    const condoId = typeof body.condoId === 'string' ? body.condoId.trim() : '';
    if (!condoId || condoId.length > 128) return NextResponse.json({ error: 'Identificador de condominio inválido.' }, { status: 400 });

    await ensureTursoRegistrySchema();
    const { url, token } = getTursoRegistryConfig();
    const found = await tursoExecute(url, token,
      'SELECT display_name,database_url,database_token,status FROM condo_registry WHERE condo_id=? LIMIT 1', [condoId]);
    if (!found.rows.length) return NextResponse.json({ error: 'Condominio no encontrado.' }, { status: 404 });
    if (found.rows[0][1] !== 'shared-registry' || found.rows[0][2] !== 'shared-registry') {
      return NextResponse.json({ error: 'Este condominio ya utiliza una base independiente o tiene un registro inconsistente.' }, { status: 409 });
    }
    const restoreStatus = String(found.rows[0][3]) as 'active' | 'suspended';
    if (!['active', 'suspended'].includes(restoreStatus)) {
      return NextResponse.json({ error: 'El condominio tiene una operación en curso o un estado que requiere revisión.' }, { status: 409 });
    }
    releaseLifecycleLock = await acquireCondoLifecycleLock(condoId);

    await tursoExecute(url, token,
      'INSERT INTO support_audit_events(event_id,super_admin_user_id,condo_id,action,collection_name,document_id) VALUES(?,?,?,?,?,?)',
      [randomUUID(), session.userId, condoId, 'saas.condo.migration.requested', 'condo_registry', condoId]);

    const freeze = await tursoExecute(url, token,
      "UPDATE condo_registry SET status='provisioning',updated_at=CURRENT_TIMESTAMP WHERE condo_id=? AND status=? AND database_url='shared-registry' AND database_token='shared-registry'",
      [condoId, restoreStatus]);
    if (!freeze.rowsAffected) return NextResponse.json({ error: 'No se pudo pausar el acceso para iniciar la migración.' }, { status: 409 });

    let result: { databaseName: string; documents: number };
    try {
      result = await migrateLegacyCondoDatabase({ condoId, displayName: String(found.rows[0][0] || 'Condominio'), restoreStatus, superAdminUserId: session.userId });
    } catch (error) {
      await tursoExecute(url, token,
        "UPDATE condo_registry SET status=?,updated_at=CURRENT_TIMESTAMP WHERE condo_id=? AND status='provisioning' AND database_url='shared-registry'",
        [restoreStatus, condoId]).catch(() => undefined);
      throw error;
    }

    return NextResponse.json({ ok: true, condoId, databaseName: result.databaseName, documents: result.documents });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : message === 'CONDO_WRITERS_BUSY_OR_LIFECYCLE_LOCKED' ? 409 : 500;
    return NextResponse.json({
      error: status === 401 ? 'Debes iniciar sesión.' : status === 403 ? 'Origen no autorizado.' : status === 409 ? 'El condominio tiene escrituras activas u otra operación de ciclo de vida. Inténtalo nuevamente.' : 'No se pudo migrar el condominio. La conexión original se conserva si la verificación no terminó correctamente.'
    }, { status });
  } finally {
    await releaseLifecycleLock?.().catch(() => undefined);
  }
}
