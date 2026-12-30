import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { ensureTenantSchema, ensureTursoRegistrySchema, findCondoDatabase, getTursoRegistryConfig } from '@/lib/turso/registry';
import { tursoExecute } from '@/lib/turso/http';
import { hashPassword, requireAdminSession, getSupportContext, recordSupportAudit } from '@/lib/turso/session';
import { blockIfDemoReadOnly } from '@/lib/edition-guard';
import { acquireCondoWriteLease } from '@/lib/turso/tenant-write-lease';

export const runtime = 'nodejs';
// El límite de ejecución queda por debajo del TTL de leases/bloqueos (10 min).
export const maxDuration = 300;

function sameOriginCheck(request: Request): void {
  const origin = request.headers.get('origin');
  const rawHost = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';
  const host = rawHost.split(',')[0].trim();
  if (!origin || !host) throw new Error('FORBIDDEN');
  let originHost = '';
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new Error('FORBIDDEN');
  }
  if (originHost !== host) throw new Error('FORBIDDEN');
}

export async function POST(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  let releaseLease: (() => Promise<void>) | null = null;
  try {
    sameOriginCheck(request);
    const session = await requireAdminSession();
    const body = await request.json();
    const requestedCondoId = typeof body.condoId === 'string' ? body.condoId.trim() : '';
    const support = session.role === 'super-admin' ? await getSupportContext() : null;
    const condoId = session.role === 'super-admin' ? support?.condoId ?? null : session.condoId;

    if (session.role === 'super-admin' && (!condoId || (requestedCondoId && requestedCondoId !== condoId))) {
      return NextResponse.json({ error: 'Debes seleccionar el condominio desde el panel global antes de administrar sus usuarios.' }, { status: 403 });
    }
    if (!condoId || !/^[a-zA-Z0-9_-]{3,120}$/.test(condoId)) {
      return NextResponse.json({ error: 'Debes indicar un condominio válido.' }, { status: 400 });
    }
    if (session.role === 'admin' && requestedCondoId && requestedCondoId !== session.condoId) {
      return NextResponse.json({ error: 'No puedes crear usuarios en otro condominio.' }, { status: 403 });
    }

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const rawRole = typeof body.role === 'string' ? body.role.trim().toLowerCase() : 'owner';
    const authRole: 'admin' | 'owner' =
      rawRole === 'administrador' || rawRole === 'admin' ? 'admin' : 'owner';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return NextResponse.json({ error: 'Correo inválido.' }, { status: 400 });
    }
    if (password.length < 12 || password.length > 200) {
      return NextResponse.json({ error: 'La contraseña debe tener al menos 12 caracteres.' }, { status: 400 });
    }

    await ensureTursoRegistrySchema();
    const { url, token } = getTursoRegistryConfig();
    const existing = await tursoExecute(url, token, 'SELECT user_id FROM auth_users WHERE email=? LIMIT 1', [email]);
    if (existing.rows.length) {
      return NextResponse.json({ error: 'Ese correo ya está registrado.' }, { status: 409 });
    }

    const tenant = await findCondoDatabase(condoId);
    if (!tenant) {
      return NextResponse.json({ error: 'No se encontró el condominio.' }, { status: 404 });
    }
    // Adquirir el bloqueo antes de cualquier operación sobre la base tenant,
    // incluida la preparación del esquema, para excluir migraciones/eliminaciones.
    releaseLease = await acquireCondoWriteLease(condoId);
    await ensureTenantSchema(tenant);

    const userId = randomUUID();
    if (session.role === 'super-admin') {
      await recordSupportAudit(session.userId, condoId, 'support.users.create.attempt', 'auth_users', userId);
    }
    const passwordHash = await hashPassword(password);
    await tursoExecute(
      url,
      token,
      'INSERT INTO auth_users(user_id,email,password_hash,role,condo_id,active) VALUES(?,?,?,?,?,1)',
      [userId, email, passwordHash, authRole, condoId]
    );

    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 160) : email;
    const balance = Number.isFinite(Number(body.balance)) ? Number(body.balance) : 0;
    const properties =
      authRole === 'admin'
        ? []
        : Array.isArray(body.properties)
          ? body.properties
              .slice(0, 50)
              .map((p: any) => ({
                street: String(p?.street || '').trim().slice(0, 80),
                house: String(p?.house || '').trim().slice(0, 80),
                tower: String(p?.tower || p?.towerName || '').trim().slice(0, 100),
                building: String(p?.building || p?.buildingName || '').trim().slice(0, 100),
                apartment: String(p?.apartment || p?.unit || '').trim().slice(0, 80),
              }))
              .filter((p: { street: string; house: string; tower: string; building: string; apartment: string }) =>
                p.street || p.house || p.tower || p.building || p.apartment)
          : [];
    const ownersCollectionName = condoId === 'condo_01' ? 'owners' : 'propietarios';
    const profile = {
      uid: userId,
      userId,
      ownerId: userId,
      email,
      name,
      displayName: name,
      role: authRole === 'admin' ? 'administrador' : 'propietario',
      condoId,
      condominioId: condoId,
      balance,
      properties,
      createdAt: new Date().toISOString(),
      active: true,
    };

    try {
      await tursoExecute(
        tenant.databaseUrl,
        tenant.databaseToken,
        'INSERT INTO app_documents(collection_name,document_id,document_json) VALUES(?,?,?)',
        ['condominios/' + condoId + '/' + ownersCollectionName, userId, JSON.stringify(profile)]
      );
    } catch (profileError) {
      try {
        await tursoExecute(url, token, 'DELETE FROM auth_users WHERE user_id=? AND condo_id=?', [userId, condoId]);
      } catch {
        // Si la compensación de borrado también falla, desactivar la cuenta evita
        // que pueda iniciar sesión sin un perfil tenant válido.
        await tursoExecute(
          url,
          token,
          'UPDATE auth_users SET active=0,updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND condo_id=?',
          [userId, condoId]
        );
        throw new Error('No se pudo guardar el perfil. La cuenta quedó desactivada para evitar un acceso incompleto; requiere revisión.');
      }
      throw profileError;
    }

    if (session.role === 'super-admin') await recordSupportAudit(session.userId, condoId, 'support.users.create', 'auth_users', userId);
    return NextResponse.json(
      { ok: true, userId, email, role: authRole, condoId, name },
      { status: 201 }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : message === 'CONDO_LIFECYCLE_LOCKED' || message.includes('no está activa') ? 409 : 500;
    return NextResponse.json(
      {
        error:
          message === 'UNAUTHORIZED'
            ? 'Debes iniciar sesión.'
            : message === 'FORBIDDEN'
              ? 'Acceso denegado.'
              : 'No se pudo crear la cuenta.',
      },
      { status }
    );
  } finally {
    await releaseLease?.().catch(() => undefined);
  }
}

export async function DELETE(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  let releaseLease: (() => Promise<void>) | null = null;
  try {
    sameOriginCheck(request);
    const session = await requireAdminSession();
    const body = await request.json().catch(() => ({}));
    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const requestedCondoId = typeof body.condoId === 'string' ? body.condoId.trim() : '';
    if (!userId || userId.length > 128) {
      return NextResponse.json({ error: 'Identificador de usuario inválido.' }, { status: 400 });
    }
    if (userId === session.userId) {
      return NextResponse.json({ error: 'No puedes eliminar tu propia cuenta.' }, { status: 403 });
    }

    await ensureTursoRegistrySchema();
    const { url, token } = getTursoRegistryConfig();
    const account = await tursoExecute(
      url,
      token,
      'SELECT role,condo_id FROM auth_users WHERE user_id=? LIMIT 1',
      [userId]
    );

    const support = session.role === 'super-admin' ? await getSupportContext() : null;
    let targetCondoId = session.role === 'super-admin' ? support?.condoId ?? '' : session.condoId ?? '';
    if (session.role === 'super-admin' && (!targetCondoId || (requestedCondoId && requestedCondoId !== targetCondoId))) {
      return NextResponse.json({ error: 'Debes seleccionar el condominio desde el panel global antes de administrar sus usuarios.' }, { status: 403 });
    }
    if (!targetCondoId) {
      return NextResponse.json({ error: 'Debes indicar un condominio válido.' }, { status: 400 });
    }
    // No desactivar ni borrar la cuenta si no podemos localizar y preparar su base tenant.
    const tenant = await findCondoDatabase(targetCondoId);
    if (!tenant) {
      return NextResponse.json({ error: 'No se encontró la base de datos del condominio; la cuenta permanece intacta.' }, { status: 404 });
    }
    await ensureTenantSchema(tenant);
    releaseLease = await acquireCondoWriteLease(targetCondoId);

    if (account.rows.length) {
      const accountRole = String(account.rows[0][0]);
      const accountCondoId = String(account.rows[0][1] || '');
      if (!['owner', 'admin'].includes(accountRole)) {
        return NextResponse.json({ error: 'No se puede eliminar esta cuenta.' }, { status: 403 });
      }
      if (session.role === 'admin' && accountCondoId !== session.condoId) {
        return NextResponse.json({ error: 'La cuenta no pertenece a este condominio.' }, { status: 403 });
      }
      if (session.role === 'super-admin' && accountCondoId !== targetCondoId) {
        return NextResponse.json({ error: 'La cuenta no pertenece al condominio seleccionado en soporte.' }, { status: 403 });
      }
      targetCondoId = accountCondoId;
      if (session.role === 'super-admin') {
        await recordSupportAudit(session.userId, targetCondoId, 'support.users.delete.attempt', 'auth_users', userId);
      }
      await tursoExecute(
        url,
        token,
        'UPDATE auth_users SET active=0,updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND condo_id=?',
        [userId, targetCondoId]
      );
    }

    await tursoExecute(
      tenant.databaseUrl,
      tenant.databaseToken,
      'DELETE FROM app_documents WHERE document_id=? AND collection_name IN (?,?)',
      [userId, 'condominios/' + targetCondoId + '/owners', 'condominios/' + targetCondoId + '/propietarios']
    );
    if (account.rows.length) {
      await tursoExecute(
        url,
        token,
        "DELETE FROM auth_users WHERE user_id=? AND condo_id=? AND role IN ('owner','admin')",
        [userId, targetCondoId]
      );
    }
    if (session.role === 'super-admin') await recordSupportAudit(session.userId, targetCondoId, 'support.users.delete', 'auth_users', userId);
    return NextResponse.json({ ok: true, userId });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : message === 'CONDO_LIFECYCLE_LOCKED' || message.includes('no está activa') ? 409 : 500;
    return NextResponse.json(
      {
        error:
          message === 'UNAUTHORIZED'
            ? 'Debes iniciar sesión.'
            : message === 'FORBIDDEN'
              ? 'Acceso denegado.'
              : 'No se pudo eliminar la cuenta.',
      },
      { status }
    );
  } finally {
    await releaseLease?.().catch(() => undefined);
  }
}
