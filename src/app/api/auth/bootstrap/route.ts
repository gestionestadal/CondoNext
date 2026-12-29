import { randomUUID, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { ensureTursoRegistrySchema, getTursoRegistryConfig } from '@/lib/turso/registry';
import { tursoExecute } from '@/lib/turso/http';
import { hashPassword } from '@/lib/turso/session';
import { blockIfDemoReadOnly } from '@/lib/edition-guard';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  try {
    const email = process.env.EFAS_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.EFAS_BOOTSTRAP_ADMIN_PASSWORD;
    const expectedToken = process.env.EFAS_BOOTSTRAP_TOKEN;
    const suppliedToken = request.headers.get('x-bootstrap-token') ?? '';
    if (!email || !password || !expectedToken || expectedToken.length < 32) {
      return NextResponse.json({ error: 'El bootstrap inicial no está habilitado correctamente en el servidor.' }, { status: 503 });
    }
    const expected = Buffer.from(expectedToken);
    const supplied = Buffer.from(suppliedToken);
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
      return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
    }

    await ensureTursoRegistrySchema();
    const { url, token } = getTursoRegistryConfig();
    const hash = await hashPassword(password);

    // Una sola sentencia serializa la condición de tabla vacía y la inserción.
    // La restricción UNIQUE(email) permanece como segunda barrera de concurrencia.
    const inserted = await tursoExecute(
      url,
      token,
      "INSERT INTO auth_users (user_id,email,password_hash,role,condo_id,active) SELECT ?,?,?, 'super-admin',NULL,1 WHERE NOT EXISTS (SELECT 1 FROM auth_users)",
      [randomUUID(), email, hash]
    );
    if (inserted.rowsAffected !== 1) {
      return NextResponse.json({ error: 'El bootstrap ya fue utilizado.' }, { status: 409 });
    }
    return NextResponse.json({ ok: true, message: 'Administrador inicial creado. Retira todas las variables EFAS_BOOTSTRAP_* del servidor.' }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : '';
    if (message.includes('unique') || message.includes('constraint')) {
      return NextResponse.json({ error: 'El bootstrap ya fue utilizado.' }, { status: 409 });
    }
    return NextResponse.json({ error: 'No se pudo inicializar la cuenta. Verifica las variables de servidor y la base Turso.' }, { status: 500 });
  }
}
