import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSession, getSupportContext, recordSupportAudit } from '@/lib/turso/session';
import {
  fetchBcvRatesLast60Days,
  syncAllCondosExchangeRates,
  syncCondoExchangeRates,
  BCV_RATE_URL,
} from '@/lib/bcv-sync';
import { blockIfDemoReadOnly } from '@/lib/edition-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function isValidCronRequest(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const authHeader = request.headers.get('authorization') || '';
  const expected = Buffer.from(`Bearer ${secret}`);
  const supplied = Buffer.from(authHeader);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

function sameOriginCheck(request: Request): void {
  const origin = request.headers.get('origin');
  if (!origin) return;
  const rawHost = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';
  const host = rawHost.split(',')[0].trim();
  if (!host) return;
  let originHost = '';
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new Error('FORBIDDEN');
  }
  if (originHost !== host) throw new Error('FORBIDDEN');
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const scope = url.searchParams.get('scope');
    const force = url.searchParams.get('force') === '1';
    const requestedCondoId = url.searchParams.get('condoId')?.trim() || '';

    // 1. Ejecución automática diaria (Vercel Cron) o global por super-admin
    if (scope === 'all') {
      if (isValidCronRequest(request)) {
        const result = await syncAllCondosExchangeRates(true);
        return NextResponse.json({ ok: true, mode: 'cron', source: BCV_RATE_URL, ...result });
      }
      const session = await getSession();
      if (!session) return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
      if (session.role !== 'super-admin') return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 });
      const result = await syncAllCondosExchangeRates(force);
      return NextResponse.json({ ok: true, mode: 'manual-all', source: BCV_RATE_URL, ...result });
    }

    // 2. Sincronización automática en tiempo real por usuario autenticado
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });

    const support = session.role === 'super-admin' ? await getSupportContext() : null;
    const condoId = session.role === 'super-admin' ? support?.condoId ?? null : session.condoId;
    if (
      (session.role === 'super-admin' && requestedCondoId && requestedCondoId !== condoId) ||
      (session.role !== 'super-admin' && requestedCondoId && requestedCondoId !== session.condoId)
    ) {
      return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 });
    }

    // Si es super-admin fuera de un condominio, devolver solo la tasa vigente de BCV Today
    if (!condoId) {
      const bcv = await fetchBcvRatesLast60Days(force && session.role === 'super-admin');
      return NextResponse.json({
        ok: true,
        activeRate: bcv.latest.rate,
        rateDate: bcv.latest.date,
        effectiveDate: bcv.latest.effectiveDate || bcv.latest.date,
        totalRates: bcv.history.length,
        updated: false,
        lastSyncAt: bcv.fetchedAt,
        source: BCV_RATE_URL,
      });
    }

    const canForce = force && (session.role === 'admin' || session.role === 'super-admin');
    const result = await syncCondoExchangeRates(condoId, { force: canForce });
    if (session.role === 'super-admin') await recordSupportAudit(session.userId, condoId, 'support.bcv.sync').catch(() => undefined);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'CONDO_NOT_FOUND' ? 404 : message === 'FORBIDDEN' ? 403 : 502;
    return NextResponse.json(
      {
        error:
          status === 404
            ? 'Condominio no encontrado.'
            : status === 403
              ? 'Acceso denegado.'
              : 'No se pudo sincronizar la tasa BCV en este momento.',
      },
      { status }
    );
  }
}

export async function POST(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  try {
    sameOriginCheck(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
    if (session.role !== 'admin' && session.role !== 'super-admin') {
      return NextResponse.json({ error: 'Solo administradores pueden forzar la sincronización.' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    if (body?.scope === 'all') {
      if (session.role !== 'super-admin') {
        return NextResponse.json({ error: 'Solo el superadministrador puede sincronizar todos los condominios.' }, { status: 403 });
      }
      const result = await syncAllCondosExchangeRates(true);
      return NextResponse.json({ ok: true, source: BCV_RATE_URL, ...result });
    }

    const requestedCondoId = typeof body?.condoId === 'string' ? body.condoId.trim() : '';
    const support = session.role === 'super-admin' ? await getSupportContext() : null;
    const condoId = session.role === 'super-admin' ? support?.condoId ?? null : session.condoId;
    if (session.role === 'super-admin' && (!condoId || (requestedCondoId && requestedCondoId !== condoId))) {
      return NextResponse.json({ error: 'No existe un contexto de soporte válido para este condominio.' }, { status: 403 });
    }
    if (!condoId) return NextResponse.json({ error: 'Debes indicar un condominio válido.' }, { status: 400 });
    if (session.role === 'admin' && requestedCondoId && requestedCondoId !== session.condoId) {
      return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 });
    }

    const result = await syncCondoExchangeRates(condoId, { force: true });
    if (session.role === 'super-admin') await recordSupportAudit(session.userId, condoId, 'support.bcv.sync').catch(() => undefined);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'FORBIDDEN' ? 403 : message === 'CONDO_NOT_FOUND' ? 404 : 502;
    return NextResponse.json(
      { error: status === 403 ? 'Acceso denegado.' : 'No se pudo sincronizar la tasa BCV.' },
      { status }
    );
  }
}
