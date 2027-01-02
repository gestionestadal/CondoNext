import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { ensureTenantSchema, findCondoDatabase } from '@/lib/turso/registry';
import { tursoExecute, tursoBatch } from '@/lib/turso/http';
import { getSession, getSupportContext, recordSupportAudit, type EfasSession } from '@/lib/turso/session';
import { blockIfDemoReadOnly } from '@/lib/edition-guard';
import { acquireCondoWriteLease } from '@/lib/turso/tenant-write-lease';

export const runtime = 'nodejs';
// El límite de ejecución queda por debajo del TTL de leases/bloqueos (10 min).
export const maxDuration = 300;

const VALID_PATH = /^[a-zA-Z][a-zA-Z0-9_/-]{0,190}$/;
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
const OWNER_SHARED_READ = new Set([
  'condominios',
  'config',
  'settings',
  'extraordinary_campaigns',
  'surveys',
  'exchange_rates',
  'company',
  'billboard_announcements',
  'announcements',
  'community_updates',
  'payment_methods',
  'paymentMethods',
  'published_reports',
  'expense_support',
]);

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

async function context(request: Request, routeCollection: string) {
  const session = await getSession();
  if (!session) throw new Error('UNAUTHORIZED');
  const url = new URL(request.url);
  const collection = routeCollection === 'documents' ? (url.searchParams.get('collection') || '') : routeCollection;
  if (!VALID_PATH.test(collection) || collection.includes('..') || collection.startsWith('/') || collection.endsWith('/')) {
    throw new Error('INVALID_COLLECTION');
  }
  const parts = collection.split('/');
  const pathCondo = parts[0] === 'condominios' ? parts[1] : null;
  const requested = url.searchParams.get('condoId') || pathCondo;
  let condoId: string | null = session.condoId;
  if (session.role === 'super-admin') {
    const support = await getSupportContext();
    condoId = support?.condoId ?? null;
    if (!condoId || (requested && requested !== condoId)) throw new Error('FORBIDDEN');
  }
  if (
    !condoId ||
    (session.role !== 'super-admin' && requested && requested !== session.condoId) ||
    (pathCondo && pathCondo !== condoId)
  ) {
    throw new Error('FORBIDDEN');
  }
  if (session.role === 'admin' && !collection.startsWith('condominios/' + session.condoId + '/')) {
    throw new Error('FORBIDDEN');
  }
  if (
    session.role === 'owner' &&
    collection !== 'condominios' &&
    !collection.startsWith('condominios/' + session.condoId + '/')
  ) {
    throw new Error('FORBIDDEN');
  }
  const db = await findCondoDatabase(condoId);
  if (!db) throw new Error('CONDO_NOT_FOUND');
  return { db, collection, session, condoId };
}

async function assertCurrentCondoDatabase(ctx: { condoId: string; db: { databaseUrl: string } }) {
  // Revalida el estado justo antes de escribir: una migración puede haber
  // bloqueado el condominio después de resolver la conexión inicial.
  const current = await findCondoDatabase(ctx.condoId);
  if (!current || current.databaseUrl !== ctx.db.databaseUrl) {
    throw new Error('CONDO_MIGRATING');
  }
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const status =
    message === 'UNAUTHORIZED'
      ? 401
      : message === 'FORBIDDEN'
        ? 403
        : message === 'INVALID_COLLECTION'
          ? 400
          : message === 'CONDO_NOT_FOUND'
            ? 404
            : message === 'CONDO_LIFECYCLE_LOCKED' || message === 'CONDO_MIGRATING' || message.includes('no está activa')
              ? 409
              : 500;
  return NextResponse.json(
    { error: status === 500 ? 'Error interno procesando la solicitud.' : message },
    { status }
  );
}

function ownerIdOf(data: any) {
  return data?.ownerId ?? data?.userId ?? data?.createdBy ?? data?.uid ?? data?.reportedBy;
}

function isOwnerBeneficiary(data: any, userId: string): boolean {
  if (Array.isArray(data?.beneficiaryIds) && data.beneficiaryIds.includes(userId)) return true;
  if (Array.isArray(data?.beneficiaries) && data.beneficiaries.some((b: any) => b?.ownerId === userId)) return true;
  return false;
}

function sanitizePaymentForOwner(doc: { id: string; data: any; updatedAt: any; version: number }, userId: string) {
  const data = doc.data;
  if (!data || typeof data !== 'object') return doc;
  const isReporter = ownerIdOf(data) === userId;
  const hasMultipleBeneficiaries =
    (Array.isArray(data.beneficiaryIds) && data.beneficiaryIds.some((id: any) => id !== userId)) ||
    (Array.isArray(data.beneficiaries) && data.beneficiaries.some((b: any) => b?.ownerId !== userId));
  if (isReporter && !hasMultipleBeneficiaries) return doc;
  const ownBeneficiaries = Array.isArray(data.beneficiaries)
    ? data.beneficiaries.filter((b: any) => b?.ownerId === userId)
    : undefined;
  const ownReceiptNumbers =
    data.receiptNumbers && typeof data.receiptNumbers === 'object' && !Array.isArray(data.receiptNumbers)
      ? (data.receiptNumbers[userId] !== undefined ? { [userId]: data.receiptNumbers[userId] } : {})
      : undefined;
  const ownLiquidated = Array.isArray(data.liquidatedConcepts)
    ? data.liquidatedConcepts.filter((c: any) => !c?.ownerId || c.ownerId === userId)
    : undefined;
  return {
    ...doc,
    data: {
      ...data,
      beneficiaryIds: [userId],
      ...(ownBeneficiaries !== undefined ? { beneficiaries: ownBeneficiaries } : {}),
      ...(ownReceiptNumbers !== undefined ? { receiptNumbers: ownReceiptNumbers } : {}),
      ...(ownLiquidated !== undefined ? { liquidatedConcepts: ownLiquidated } : {}),
    },
  };
}

function sanitizeIntegralReportForOwner(doc: { id: string; data: any; updatedAt: any; version: number }, userId: string) {
  const data = doc.data;
  if (!data || typeof data !== 'object' || !Array.isArray(data.data)) return doc;
  return {
    ...doc,
    data: {
      ...data,
      data: data.data.filter((row: any) => row?.ownerId === userId),
    },
  };
}

function canOwnerWrite(collection: string, data: any, userId: string) {
  const leaf = collection.split('/').pop() || '';
  const ownPayment =
    data?.status === 'pendiente' &&
    (!Array.isArray(data?.beneficiaryIds) || data.beneficiaryIds.every((id: any) => id === userId)) &&
    (!Array.isArray(data?.beneficiaries) || data.beneficiaries.every((item: any) => item?.ownerId === userId));
  return (
    OWNER_WRITABLE.has(leaf) &&
    ownerIdOf(data) === userId &&
    (leaf !== '_storage_files' || data?.shared !== true) &&
    (leaf !== 'payments' || ownPayment)
  );
}

function versionGuard(collection: string, id: string, expected: number) {
  return {
    sql: "SELECT CASE WHEN (?=0 AND NOT EXISTS(SELECT 1 FROM app_documents WHERE collection_name=? AND document_id=?)) OR EXISTS(SELECT 1 FROM app_documents WHERE collection_name=? AND document_id=? AND version=?) THEN 1 ELSE json_extract('invalid','$') END",
    args: [expected, collection, id, collection, id, expected],
  };
}

async function getPublishedSourceIds(db: any, condoId: string): Promise<Set<string>> {
  const pubResult = await tursoExecute(
    db.databaseUrl,
    db.databaseToken,
    'SELECT document_json FROM app_documents WHERE collection_name=? LIMIT 1000',
    ['condominios/' + condoId + '/published_reports']
  );
  const ids = new Set<string>();
  for (const row of pubResult.rows) {
    try {
      const parsed = JSON.parse(String(row[0]));
      if (typeof parsed?.sourceId === 'string' && parsed.sourceId) ids.add(parsed.sourceId);
    } catch {
      // Ignore malformed report metadata
    }
  }
  return ids;
}

async function filterDocumentsForOwner(
  db: any,
  session: EfasSession,
  collection: string,
  documents: Array<{ id: string; data: any; updatedAt: any; version: number }>
) {
  const leaf = collection.split('/').pop() || '';
  if (collection === 'condominios') {
    return documents.filter((d) => d.id === session.condoId);
  }
  if (leaf === 'owners' || leaf === 'propietarios') {
    return documents.filter((d) => d.id === session.userId);
  }
  if (leaf === 'notifications') {
    return documents.filter((d) => d.id === session.userId || ownerIdOf(d.data) === session.userId);
  }
  if (leaf === 'config') {
    return documents.filter((d) => d.id !== 'authorization');
  }
  if (leaf === '_storage_files') {
    return documents.filter((d) => d.data?.shared === true || ownerIdOf(d.data) === session.userId);
  }
  if (leaf === 'financial_statements' || leaf === 'integral_reports') {
    const publishedIds = await getPublishedSourceIds(db, session.condoId!);
    const onlyPublished = documents.filter((d) => publishedIds.has(d.id));
    if (leaf === 'integral_reports') {
      return onlyPublished.map((d) => sanitizeIntegralReportForOwner(d, session.userId));
    }
    return onlyPublished;
  }
  if (leaf === 'payments') {
    return documents
      .filter((d) => ownerIdOf(d.data) === session.userId || isOwnerBeneficiary(d.data, session.userId))
      .map((d) => sanitizePaymentForOwner(d, session.userId));
  }
  if (OWNER_SHARED_READ.has(leaf)) {
    return documents;
  }
  return documents.filter((d) => ownerIdOf(d.data) === session.userId);
}

async function handleBatch(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  let releaseLease: (() => Promise<void>) | null = null;
  try {
    sameOriginCheck(request);
    const body = await request.json();
    if (
      !Array.isArray(body.operations) ||
      body.operations.length < 1 ||
      body.operations.length > 250 ||
      JSON.stringify(body.operations).length > 10000000
    ) {
      return NextResponse.json(
        { error: 'Lote inválido: se permiten hasta 250 operaciones y 10 MB por solicitud.' },
        { status: 400 }
      );
    }
    const first = body.operations[0];
    if (!first || typeof first.collection !== 'string') {
      return NextResponse.json({ error: 'Falta la colección de la operación.' }, { status: 400 });
    }
    const ctx = await context(request, first.collection);
    releaseLease = await acquireCondoWriteLease(ctx.condoId);
    await ensureTenantSchema(ctx.db);
    const statements: any[] = [];

    for (const op of body.operations) {
      if (
        !op ||
        typeof op.collection !== 'string' ||
        !VALID_PATH.test(op.collection) ||
        op.collection.includes('..') ||
        typeof op.id !== 'string' ||
        !op.id ||
        op.id.length > 128 ||
        !['set', 'update', 'delete'].includes(op.action)
      ) {
        return NextResponse.json({ error: 'Operación de lote inválida.' }, { status: 400 });
      }
      const parts = op.collection.split('/');
      const pathCondo = parts[0] === 'condominios' ? parts[1] : null;
      if (pathCondo && pathCondo !== ctx.condoId) {
        return NextResponse.json({ error: 'El lote no puede cruzar condominios.' }, { status: 403 });
      }
      if (ctx.session.role === 'admin' && !op.collection.startsWith('condominios/' + ctx.session.condoId + '/')) {
        return NextResponse.json({ error: 'Operación no autorizada.' }, { status: 403 });
      }
      if (
        ctx.session.role === 'owner' &&
        (!op.collection.startsWith('condominios/' + ctx.session.condoId + '/') || op.action === 'delete')
      ) {
        return NextResponse.json({ error: 'Operación no autorizada.' }, { status: 403 });
      }

      if (typeof op.expectedVersion !== 'number' || !Number.isInteger(op.expectedVersion) || op.expectedVersion < 0) {
        return NextResponse.json({ error: 'Cada operación debe incluir expectedVersion; usa 0 únicamente al crear un documento.' }, { status: 400 });
      }
      let expected: number = op.expectedVersion;
      if (op.action === 'delete' && expected < 1) {
        return NextResponse.json({ error: 'Para eliminar un documento debes indicar su versión actual.' }, { status: 400 });
      }
      const data = op.data;
      if (ctx.session.role === 'owner') {
        if (!canOwnerWrite(op.collection, data, ctx.session.userId)) {
          return NextResponse.json({ error: 'Operación no autorizada para propietarios.' }, { status: 403 });
        }
        const old = await tursoExecute(
          ctx.db.databaseUrl,
          ctx.db.databaseToken,
          'SELECT document_json,version FROM app_documents WHERE collection_name=? AND document_id=? LIMIT 1',
          [op.collection, op.id]
        );
        if (old.rows.length) {
          const oldData = JSON.parse(String(old.rows[0][0]));
          if (
            ownerIdOf(oldData) !== ctx.session.userId ||
            (op.collection.split('/').pop() === 'payments' && oldData?.status !== 'pendiente')
          ) {
            return NextResponse.json(
              { error: 'No puedes modificar un documento de otro usuario o un pago ya procesado.' },
              { status: 403 }
            );
          }
          if (expected !== Number(old.rows[0][1])) {
            return NextResponse.json({ error: 'El documento cambió desde la última lectura. Recarga e inténtalo de nuevo.' }, { status: 409 });
          }
        } else {
          if (expected !== 0) {
            return NextResponse.json({ error: 'El documento ya no existe. Recarga e inténtalo de nuevo.' }, { status: 409 });
          }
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
        return NextResponse.json({ error: 'Contenido documental inválido o demasiado grande.' }, { status: 400 });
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
    if (ctx.session.role === 'super-admin') {
      // Registrar todas las intenciones antes del batch; si la auditoría falla, no se modifica el condominio.
      for (const op of body.operations) {
        await recordSupportAudit(ctx.session.userId, ctx.condoId, 'support.data.' + op.action + '.attempt', op.collection, op.id);
      }
    }
    await assertCurrentCondoDatabase(ctx);
    await tursoBatch(ctx.db.databaseUrl, ctx.db.databaseToken, statements);
    if (ctx.session.role === 'super-admin') {
      for (const op of body.operations) {
        await recordSupportAudit(ctx.session.userId, ctx.condoId, 'support.data.' + op.action, op.collection, op.id);
      }
    }
    return NextResponse.json({ ok: true, applied: body.operations.length });
  } catch (error) {
    return fail(error);
  } finally {
    await releaseLease?.().catch(() => undefined);
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ collection: string }> }) {
  try {
    const route = await params;
    const ctx = await context(request, route.collection);
    const search = new URL(request.url).searchParams;
    const id = search.get('id');
    const offsetValue = Number(search.get('offset') || 0);
    const offset = Number.isSafeInteger(offsetValue) ? Math.max(0, Math.min(1000000, offsetValue)) : 0;
    const sql = id
      ? 'SELECT document_id,document_json,updated_at,version FROM app_documents WHERE collection_name=? AND document_id=? LIMIT 1'
      : 'SELECT document_id,document_json,updated_at,version FROM app_documents WHERE collection_name=? ORDER BY updated_at DESC, document_id ASC LIMIT 1000 OFFSET ?';
    // La lectura queda auditada antes de consultar y entregar datos al Super Admin.
    if (ctx.session.role === 'super-admin') {
      await recordSupportAudit(ctx.session.userId, ctx.condoId, 'support.data.read', ctx.collection, id || undefined);
    }
    const result = await tursoExecute(
      ctx.db.databaseUrl,
      ctx.db.databaseToken,
      sql,
      id ? [ctx.collection, id] : [ctx.collection, offset]
    );
    let documents = result.rows.map((row) => ({
      id: String(row[0]),
      data: JSON.parse(String(row[1])),
      updatedAt: row[2],
      version: Number(row[3] || 1),
    }));
    if (ctx.session.role === 'owner') {
      documents = await filterDocumentsForOwner(ctx.db, ctx.session, ctx.collection, documents);
    }
    return NextResponse.json({
      documents,
      hasMore: !id && result.rows.length === 1000,
      nextOffset: !id && result.rows.length === 1000 ? offset + result.rows.length : null,
    });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ collection: string }> }) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  const route = await params;
  if (route.collection === 'batch') return handleBatch(request);
  let releaseLease: (() => Promise<void>) | null = null;
  try {
    sameOriginCheck(request);
    const ctx = await context(request, route.collection);
    releaseLease = await acquireCondoWriteLease(ctx.condoId);
    await ensureTenantSchema(ctx.db);
    const body = await request.json();
    const id = typeof body.id === 'string' && body.id.length <= 512 ? body.id : randomUUID();
    if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
      return NextResponse.json({ error: 'El documento debe ser un objeto JSON.' }, { status: 400 });
    }
    if (ctx.session.role === 'owner') {
      if (!canOwnerWrite(ctx.collection, body.data, ctx.session.userId)) {
        return NextResponse.json({ error: 'Tu rol no puede modificar este tipo de documento.' }, { status: 403 });
      }
      const old = await tursoExecute(
        ctx.db.databaseUrl,
        ctx.db.databaseToken,
        'SELECT document_json FROM app_documents WHERE collection_name=? AND document_id=? LIMIT 1',
        [ctx.collection, id]
      );
      if (old.rows.length) {
        const oldData = JSON.parse(String(old.rows[0][0]));
        if (
          ownerIdOf(oldData) !== ctx.session.userId ||
          (ctx.collection.split('/').pop() === 'payments' && oldData?.status !== 'pendiente')
        ) {
          return NextResponse.json(
            { error: 'No puedes modificar un documento de otro usuario o un pago ya procesado.' },
            { status: 403 }
          );
        }
      }
    }
    const json = JSON.stringify(body.data);
    if (json.length > 500000) return NextResponse.json({ error: 'Documento demasiado grande.' }, { status: 413 });
    if (body.action === 'update') {
      if (!Number.isInteger(body.expectedVersion) || body.expectedVersion < 0) {
        return NextResponse.json({ error: 'Falta la versión esperada del documento.' }, { status: 400 });
      }
      if (ctx.session.role === 'super-admin') {
        await recordSupportAudit(ctx.session.userId, ctx.condoId, 'support.data.update.attempt', ctx.collection, id);
      }
      await assertCurrentCondoDatabase(ctx);
      let result;
      if (body.expectedVersion === 0) {
        result = await tursoExecute(
          ctx.db.databaseUrl,
          ctx.db.databaseToken,
          'INSERT INTO app_documents(collection_name,document_id,document_json,version) VALUES(?,?,?,1) ON CONFLICT(collection_name,document_id) DO NOTHING',
          [ctx.collection, id, json]
        );
      } else {
        result = await tursoExecute(
          ctx.db.databaseUrl,
          ctx.db.databaseToken,
          'UPDATE app_documents SET document_json=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE collection_name=? AND document_id=? AND version=?',
          [json, ctx.collection, id, body.expectedVersion]
        );
      }
      if (result.rowsAffected !== 1) {
        return NextResponse.json(
          { error: 'El documento cambió desde la última lectura. Recarga e inténtalo de nuevo.' },
          { status: 409 }
        );
      }
      if (ctx.session.role === 'super-admin') await recordSupportAudit(ctx.session.userId, ctx.condoId, 'support.data.update', ctx.collection, id);
      return NextResponse.json({ ok: true, id, version: body.expectedVersion + 1 });
    }
    if (ctx.session.role === 'super-admin') {
      await recordSupportAudit(ctx.session.userId, ctx.condoId, 'support.data.create.attempt', ctx.collection, id);
    }
    await assertCurrentCondoDatabase(ctx);
    const saved = await tursoExecute(
      ctx.db.databaseUrl,
      ctx.db.databaseToken,
      'INSERT INTO app_documents(collection_name,document_id,document_json,version) VALUES(?,?,?,1) ON CONFLICT(collection_name,document_id) DO NOTHING RETURNING version',
      [ctx.collection, id, json]
    );
    if (saved.rowsAffected !== 1) {
      return NextResponse.json({ error: 'El documento ya existe. Recarga antes de modificarlo.' }, { status: 409 });
    }
    if (ctx.session.role === 'super-admin') await recordSupportAudit(ctx.session.userId, ctx.condoId, 'support.data.create', ctx.collection, id);
    return NextResponse.json({ ok: true, id, version: 1 }, { status: 201 });
  } catch (error) {
    return fail(error);
  } finally {
    await releaseLease?.().catch(() => undefined);
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ collection: string }> }) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  let releaseLease: (() => Promise<void>) | null = null;
  try {
    sameOriginCheck(request);
    const route = await params;
    const ctx = await context(request, route.collection);
    releaseLease = await acquireCondoWriteLease(ctx.condoId);
    await ensureTenantSchema(ctx.db);
    if (ctx.session.role === 'owner') {
      return NextResponse.json(
        { error: 'Los propietarios no pueden eliminar documentos mediante esta operación.' },
        { status: 403 }
      );
    }
    const body = await request.json();
    if (typeof body.id !== 'string' || !body.id) {
      return NextResponse.json({ error: 'Falta el ID del documento.' }, { status: 400 });
    }
    if (!Number.isInteger(body.expectedVersion) || body.expectedVersion < 1) {
      return NextResponse.json({ error: 'Falta expectedVersion para eliminar el documento de forma segura.' }, { status: 400 });
    }
    if (ctx.session.role === 'super-admin') {
      await recordSupportAudit(ctx.session.userId, ctx.condoId, 'support.data.delete.attempt', ctx.collection, body.id);
    }
    await assertCurrentCondoDatabase(ctx);
    const deleted = await tursoExecute(
      ctx.db.databaseUrl,
      ctx.db.databaseToken,
      'DELETE FROM app_documents WHERE collection_name=? AND document_id=? AND version=?',
      [ctx.collection, body.id, body.expectedVersion]
    );
    if (deleted.rowsAffected !== 1) {
      return NextResponse.json({ error: 'El documento cambió o ya no existe. Recarga e inténtalo de nuevo.' }, { status: 409 });
    }
    if (ctx.session.role === 'super-admin') await recordSupportAudit(ctx.session.userId, ctx.condoId, 'support.data.delete', ctx.collection, body.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  } finally {
    await releaseLease?.().catch(() => undefined);
  }
}