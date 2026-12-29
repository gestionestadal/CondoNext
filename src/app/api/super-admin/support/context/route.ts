import { NextResponse } from 'next/server';
import { endSupportContext, startSupportContext } from '@/lib/turso/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function sameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';
  if (!origin || !host) throw new Error('FORBIDDEN');
  try {
    if (new URL(origin).host !== host.split(',')[0].trim()) throw new Error('FORBIDDEN');
  } catch { throw new Error('FORBIDDEN'); }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const body = await request.json();
    const condoId = typeof body.condoId === 'string' ? body.condoId.trim() : '';
    if (!condoId || condoId.length > 128) return NextResponse.json({ error: 'Condominio inválido.' }, { status: 400 });
    await startSupportContext(condoId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'FORBIDDEN' ? 403 : message === 'CONDO_NOT_FOUND' ? 404 : 401;
    return NextResponse.json({ error: status === 403 ? 'Origen no autorizado.' : status === 404 ? 'Condominio no disponible.' : 'No se pudo iniciar el acceso de soporte.' }, { status });
  }
}

export async function DELETE(request: Request) {
  try {
    sameOrigin(request);
    await endSupportContext();
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'No se pudo finalizar el acceso de soporte.' }, { status: 403 });
  }
}
