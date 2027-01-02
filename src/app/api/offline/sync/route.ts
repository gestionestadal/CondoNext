import { NextResponse } from 'next/server';
import { ensureTenantSchema, findCondoDatabase } from '@/lib/turso/registry';
import { tursoExecute, tursoBatch } from '@/lib/turso/http';
import { getSession, getSupportContext, recordSupportAudit } from '@/lib/turso/session';
import { blockIfDemoReadOnly } from '@/lib/edition-guard';
import { acquireCondoWriteLease } from '@/lib/turso/tenant-write-lease';

export const runtime = 'nodejs';
// El límite de ejecución queda por debajo del TTL de leases/bloqueos (10 min).
export const maxDuration = 300;

const PATH = /^[a-zA-Z][a-zA-Z0-9_/-]{0,190}$/;
const OWNER_WRITABLE = new Set([
  'payment_reports',
  'paymentReports',
  'payments_reported',
  'reported_payments',
  'payments',
  '_storage_files',
  'survey_responses',
  'surveyResponses',
  'notifications',
  'app_feedback',
  'feedback',
]);
const ownerIdOf = (d: any) => d?.ownerId ?? d?.userId ?? d?.createdBy ?? d?.uid ?? d?.reportedBy;
const validOwnerPayment = (d: any, userId: string) =>
  d?.status === 'pendiente' &&
  (!Array.isArray(d?.beneficiaryIds) || d.beneficiaryIds.every((id: any) => id === userId)) &&
  (!Array.isArray(d?.beneficiaries) || d.beneficiaries.every((item: any) => item?.ownerId === userId));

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

async function ensureSchema(db: any) {
  await ensureTenantSchema(db);
}

function versionGuard(collection: string, id: string, expected: number) {
  return {
    sql: "SELECT CASE WHEN (?=0 AND NOT EXISTS(SELECT 1 FROM app_documents WHERE collection_name=? AND document_id=?)) OR EXISTS(SELECT 1 FROM app_documents WHERE collection_name=? AND document_id=? AND version=?) THEN 1 ELSE json_extract('invalid','$') END",
    args: [expected, collection, id, collection, id, expected],
  };
}

async function writeStatements(ops: any[], session: any, condoId: string, db: any) {
  const statements: any[] = [];
  for (const op of ops) {
    if (
      !op ||
      typeof op.collection !== 'string' ||
      !PATH.test(op.collection) ||
      op.collection.includes('..') ||
      typeof op.id !== 'string' ||
      !op.id ||
      op.id.length > 128 ||
      !['set', 'update', 'delete'].includes(op.action)
    ) {
      throw new Error('Operación de lote inválida.');
    }
    const parts = op.collection.split('/');
    const pathCondo = parts[0] === 'condominios' ? parts[1] : null;
    if (pathCondo && pathCondo !== condoId) throw new Error('El lote no puede cruzar condominios.');
    if (typeof op.expectedVersion !== 'number' || !Number.isInteger(op.expectedVersion) || op.expectedVersion < 0) {
      throw new Error('Cada operación offline debe incluir expectedVersion; usa 0 únicamente al crear un documento.');
    }
    let expected: number = op.expectedVersion;
    if (op.action === 'delete' && expected < 1) throw new Error('Para eliminar un documento debes indicar su versión actual.');
    const data = op.data;
    if (session.role === 'admin' && !op.collection.startsWith('condominios/' + session.condoId + '/')) {
      throw new Error('Operación no autorizada.');
    }
    if (session.role === 'owner') {
      const leaf = op.collection.split('/').pop() || '';
      if (
        !op.collection.startsWith('condominios/' + session.condoId + '/') ||
        op.action === 'delete' ||
        !OWNER_WRITABLE.has(leaf) ||
        ownerIdOf(data) !== session.userId ||
        (leaf === '_storage_files' && data?.shared === true) ||
        (leaf === 'payments' && !validOwnerPayment(data, session.userId))
      ) {
        throw new Error('Operación no autorizada para propietarios.');
      }
      const old = await tursoExecute(
        db.databaseUrl,
        db.databaseToken,
        'SELECT document_json,version FROM app_documents WHERE collection_name=? AND document_id=? LIMIT 1',
        [op.collection, op.id]
      );
      if (old.rows.length) {
        const oldData = JSON.parse(String(old.rows[0][0]));
        if (ownerIdOf(oldData) !== session.userId || (leaf === 'payments' && oldData?.status !== 'pendiente')) {
          throw new Error('No puedes modificar un documento de otro usuario o un pago ya procesado.');
        }
        if (expected !== Number(old.rows[0][1])) throw new Error('Conflicto de versión: el documento cambió desde la última lectura.');
      } else {
        if (expected !== 0) throw new Error('Conflicto de versión: el documento ya no existe.');
      }
    }
    if (op.action === 'delete') {
      statements.push(versionGuard(op.collection, op.id, expected));
      statements.push({
        sql: 'DELETE FROM app_documents WHERE collection_name=? AND document_id=?',
        args: [op.collection, op.id],
      });
      continue;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data) || JSON.stringify(data).length > 500000) {
      throw new Error('Contenido documental inválido o demasiado grande.');
    }
    const json = JSON.stringify(data);
    if (expected === 0) {
      statements.push({
        sql: 'INSERT INTO app_documents(collection_name,document_id,document_json,version) VALUES(?,?,?,1)',
        args: [op.collection, op.id, json],
      });
    } else {
      statements.push({
        sql: "INSERT INTO app_documents(collection_name,document_id,document_json,version) VALUES(?,?,?,1) ON CONFLICT(collection_name,document_id) DO UPDATE SET document_json=CASE WHEN app_documents.version=? THEN excluded.document_json ELSE json_extract('invalid','$') END,version=app_documents.version+1,updated_at=CURRENT_TIMESTAMP",
        args: [op.collection, op.id, json, expected],
      });
    }
  }
  return statements;
}

export async function POST(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  let releaseLease: (() => Promise<void>) | null = null;
  try {
    sameOriginCheck(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
    const body = await request.json();
    if (body.originUserId !== session.userId) {
      return NextResponse.json({ error: 'La cola offline pertenece a otra cuenta.' }, { status: 403 });
    }
    if (!Array.isArray(body.operations) || body.operations.length < 1 || body.operations.length > 50) {
      return NextResponse.json({ error: 'Envía entre 1 y 50 operaciones por lote.' }, { status: 400 });
    }
    let condoId: string | null = session.condoId;
    if (session.role === 'super-admin') {
      const support = await getSupportContext();
      condoId = support?.condoId ?? null;
      if (!condoId || (body.condoId && body.condoId !== condoId)) {
        return NextResponse.json({ error: 'No existe un contexto de soporte válido para este condominio.' }, { status: 403 });
      }
    }
    if (!condoId || (session.role !== 'super-admin' && body.condoId && body.condoId !== session.condoId)) {
      return NextResponse.json({ error: 'Condominio no autorizado.' }, { status: 403 });
    }
    const db = await findCondoDatabase(condoId);
    if (!db) return NextResponse.json({ error: 'Condominio no encontrado.' }, { status: 404 });
    releaseLease = await acquireCondoWriteLease(condoId);
    await ensureSchema(db);
    const results: any[] = [];
    for (const op of body.operations) {
      if (
        !op ||
        typeof op.idempotencyKey !== 'string' ||
        op.idempotencyKey.length < 8 ||
        op.idempotencyKey.length > 128 ||
        typeof op.entity !== 'string' ||
        !PATH.test(op.entity) ||
        op.entity.includes('..') ||
        typeof op.id !== 'string' ||
        !op.id ||
        op.id.length > 128 ||
        !['create', 'update', 'delete', 'batch'].includes(op.action)
      ) {
        results.push({ id: op?.id || null, status: 'conflict', error: 'Operación inválida.' });
        continue;
      }
      const seen = await tursoExecute(
        db.databaseUrl,
        db.databaseToken,
        'SELECT outcome_json FROM processed_operations WHERE idempotency_key=? LIMIT 1',
        [op.idempotencyKey]
      );
      if (seen.rows.length) {
        results.push({ id: op.id, status: 'success', replay: true });
        continue;
      }
      try {
        let statements: any[] = [];
        if (op.action === 'batch') {
          if (
            op.entity !== 'batch' ||
            !Array.isArray(op.payload?.operations) ||
            op.payload.operations.length < 1 ||
            op.payload.operations.length > 250 ||
            JSON.stringify(op.payload.operations).length > 10000000
          ) {
            throw new Error('Lote offline inválido: máximo 250 operaciones y 10 MB.');
          }
          statements = await writeStatements(op.payload.operations, session, condoId, db);
        } else {
          const payload = op.payload && typeof op.payload === 'object' ? op.payload : {};
          const id = typeof payload.id === 'string' ? payload.id : op.id;
          const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
          const collection = op.entity;
          const pathParts = collection.split('/');
          const pathCondo = pathParts[0] === 'condominios' ? pathParts[1] : null;
          if (pathCondo && pathCondo !== condoId) throw new Error('La operación offline intenta cruzar condominios.');
          if (!Number.isInteger(payload.expectedVersion) || payload.expectedVersion < 0) {
            throw new Error('La operación offline debe incluir expectedVersion.');
          }
          let expected: number = payload.expectedVersion;
          if (op.action === 'delete' && expected < 1) throw new Error('Para eliminar un documento debes indicar su versión actual.');
          if (op.action === 'create' && expected !== 0) throw new Error('Una creación debe usar expectedVersion=0.');
          if (op.action === 'update' && expected === 0) throw new Error('Una actualización requiere la versión existente del documento.');
          if (session.role === 'admin' && !collection.startsWith('condominios/' + session.condoId + '/')) {
            throw new Error('Operación no autorizada.');
          }
          if (session.role === 'owner') {
            const leaf = collection.split('/').pop() || '';
            if (
              !collection.startsWith('condominios/' + session.condoId + '/') ||
              !OWNER_WRITABLE.has(leaf) ||
              op.action === 'delete' ||
              ownerIdOf(data) !== session.userId ||
              (leaf === '_storage_files' && data?.shared === true) ||
              (leaf === 'payments' && !validOwnerPayment(data, session.userId))
            ) {
              throw new Error('Operación no autorizada para propietarios.');
            }
            const old = await tursoExecute(
              db.databaseUrl,
              db.databaseToken,
              'SELECT document_json,version FROM app_documents WHERE collection_name=? AND document_id=? LIMIT 1',
              [collection, id]
            );
            if (old.rows.length) {
              const oldData = JSON.parse(String(old.rows[0][0]));
              if (ownerIdOf(oldData) !== session.userId || (leaf === 'payments' && oldData?.status !== 'pendiente')) {
                throw new Error('No puedes modificar un documento de otro usuario o un pago ya procesado.');
              }
              if (expected !== Number(old.rows[0][1])) throw new Error('Conflicto de versión: el documento cambió desde la última lectura.');
            } else {
              if (expected !== 0) throw new Error('Conflicto de versión: el documento ya no existe.');
            }
          }
          statements.push(versionGuard(collection, id, expected));
          if (op.action === 'delete') {
            statements.push({
              sql: 'DELETE FROM app_documents WHERE collection_name=? AND document_id=?',
              args: [collection, id],
            });
          } else {
            if (!data || typeof data !== 'object' || Array.isArray(data) || JSON.stringify(data).length > 500000) {
              throw new Error('Contenido inválido.');
            }
            if (expected === 0) {
              statements.push({
                sql: 'INSERT INTO app_documents(collection_name,document_id,document_json,version) VALUES(?,?,?,1)',
                args: [collection, id, JSON.stringify(data)],
              });
            } else {
              statements.push({
                sql: "UPDATE app_documents SET document_json=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE collection_name=? AND document_id=? AND version=?",
                args: [JSON.stringify(data), collection, id, expected],
              });
            }
          }
        }
        statements.push({
          sql: 'INSERT INTO processed_operations(idempotency_key,operation_id,outcome_json) VALUES(?,?,?)',
          args: [op.idempotencyKey, String(op.id), JSON.stringify({ status: 'success' })],
        });
        if (session.role === 'super-admin') {
          // La intención debe persistir antes de aplicar la operación offline.
          await recordSupportAudit(session.userId, condoId, 'support.offline.' + op.action + '.attempt', op.entity, op.id);
        }
        // Una migración puede bloquear el tenant después de resolver db al inicio
        // de la solicitud. Revalidar justo antes del commit evita escribir en la
        // base heredada cuando el bloqueo ya está activo.
        const currentDb = await findCondoDatabase(condoId);
        if (!currentDb || currentDb.databaseUrl !== db.databaseUrl) {
          throw new Error('CONDO_MIGRATING');
        }
        await tursoBatch(db.databaseUrl, db.databaseToken, statements);
        if (session.role === 'super-admin') {
          await recordSupportAudit(session.userId, condoId, 'support.offline.' + op.action, op.entity, op.id);
        }
        results.push({ id: op.id, status: 'success' });
      } catch {
        const replay = await tursoExecute(
          db.databaseUrl,
          db.databaseToken,
          'SELECT outcome_json FROM processed_operations WHERE idempotency_key=? LIMIT 1',
          [op.idempotencyKey]
        ).catch(() => ({ rows: [] }));
        if (replay.rows.length) results.push({ id: op.id, status: 'success', replay: true });
        else results.push({ id: op.id, status: 'conflict', error: 'La operación no se aplicó; requiere revisión.' });
      }
    }
    return NextResponse.json({ ok: true, results });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : message === 'CONDO_LIFECYCLE_LOCKED' || message === 'CONDO_MIGRATING' || message.includes('no está activa') ? 409 : 500;
    return NextResponse.json(
      { error: status === 500 ? 'No se pudo sincronizar el lote.' : message },
      { status }
    );
  } finally {
    await releaseLease?.().catch(() => undefined);
  }
}
