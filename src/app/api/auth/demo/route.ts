import { NextResponse } from 'next/server';
import { createSession, findAuthUser } from '@/lib/turso/session';
import { findCondoDatabase } from '@/lib/turso/registry';
import { isDemoEdition } from '@/lib/edition';
import { getDemoAccountEmail, isDemoQuickAccessEnabled } from '@/lib/edition-guard';

export const runtime = 'nodejs';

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
  if (!isDemoEdition()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  if (!isDemoQuickAccessEnabled()) {
    return NextResponse.json(
      { error: 'El acceso directo de demo no está habilitado en este despliegue.' },
      { status: 403 }
    );
  }
  try {
    sameOriginCheck(request);
    const body = await request.json().catch(() => ({}));
    const requestedRole = body?.role;
    if (requestedRole !== 'admin' && requestedRole !== 'owner') {
      return NextResponse.json({ error: 'Portal demo inválido.' }, { status: 400 });
    }

    const demoEmail = getDemoAccountEmail(requestedRole);
    if (!demoEmail) {
      return NextResponse.json(
        { error: 'La cuenta demo para este portal no está configurada.' },
        { status: 503 }
      );
    }

    const user = await findAuthUser(demoEmail);
    if (!user || user.role !== requestedRole || !user.condoId) {
      return NextResponse.json(
        { error: 'La cuenta demo no existe o no coincide con el portal solicitado.' },
        { status: 403 }
      );
    }

    try {
      await findCondoDatabase(user.condoId);
    } catch {
      return NextResponse.json(
        { error: 'El condominio demo no está disponible o se encuentra suspendido.' },
        { status: 403 }
      );
    }

    await createSession({
      userId: user.userId,
      email: user.email,
      role: user.role,
      condoId: user.condoId,
    });

    return NextResponse.json({
      ok: true,
      edition: 'demo',
      user: {
        userId: user.userId,
        email: user.email,
        role: user.role,
        condoId: user.condoId,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'FORBIDDEN' ? 403 : 500;
    return NextResponse.json(
      {
        error:
          status === 403
            ? 'Acceso denegado.'
            : 'No se pudo iniciar la sesión demo. Verifica la configuración de Turso y las variables DEMO_*.',
      },
      { status }
    );
  }
}
