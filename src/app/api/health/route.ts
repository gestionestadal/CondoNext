import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Public liveness probe only. Never query the registry or reveal internal configuration here.
export async function GET() {
  return NextResponse.json(
    { ok: true, service: 'condonexo' },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
