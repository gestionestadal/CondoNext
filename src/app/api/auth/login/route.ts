import { randomUUID, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { clearLoginFailures, createSession, findAuthUser, hashPassword, loginLockoutSeconds, recordLoginFailure, verifyPassword } from '@/lib/turso/session';
import { ensureTursoRegistrySchema, findCondoDatabase, getTursoRegistryConfig } from '@/lib/turso/registry';
import { tursoExecute } from '@/lib/turso/http';

export const runtime = 'nodejs';

function matchesBootstrapCredentials(email: string, password: string): boolean {
  const configuredEmail = process.env.EFAS_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const configuredPassword = process.env.EFAS_BOOTSTRAP_ADMIN_PASSWORD;
  if (!configuredEmail || !configuredPassword || email !== configuredEmail || password.length !== configuredPassword.length) return false;
  const supplied = Buffer.from(password);
  const expected = Buffer.from(configuredPassword);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function ensureInitialSuperAdmin(email: string, password: string) {
  if (!matchesBootstrapCredentials(email, password)) return null;

  // Solo crea la cuenta si auth_users está completamente vacía.
  // La condición y el INSERT se ejecutan en una sola sentencia para evitar carreras.
  await ensureTursoRegistrySchema();
  const { url, token } = getTursoRegistryConfig();
  const passwordHash = await hashPassword(password);
  await tursoExecute(
    url,
    token,
    "INSERT INTO auth_users (user_id,email,password_hash,role,condo_id,active) SELECT ?,?,?, 'super-admin',NULL,1 WHERE NOT EXISTS (SELECT 1 FROM auth_users)",
    [randomUUID(), email, passwordHash]
  );

  // Si otra petición ganó la carrera, esta lectura recupera la cuenta ya creada.
  return findAuthUser(email);
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password || email.length > 254 || password.length > 200) return NextResponse.json({ error: 'Correo o contraseña incorrectos.' }, { status: 400 });

    const waitSeconds = await loginLockoutSeconds(email);
    if (waitSeconds > 0) return NextResponse.json({ error: 'Demasiados intentos fallidos. Espera antes de volver a intentarlo.', retryAfterSeconds: waitSeconds }, { status: 429, headers: { 'Retry-After': String(waitSeconds) } });

    let user = await findAuthUser(email);
    if (!user) user = await ensureInitialSuperAdmin(email, password);

    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      await recordLoginFailure(email);
      return NextResponse.json({ error: 'Correo o contraseña incorrectos.' }, { status: 401 });
    }

    if (user.condoId) {
      try {
        const condoDatabase = await findCondoDatabase(user.condoId);
        if (!condoDatabase) {
          return NextResponse.json({ error: 'El condominio está suspendido o no disponible.' }, { status: 403 });
        }
      } catch {
        return NextResponse.json({ error: 'El condominio está suspendido o no disponible.' }, { status: 403 });
      }
    }

    await clearLoginFailures(email);
    await createSession({ userId: user.userId, email: user.email, role: user.role, condoId: user.condoId });
    return NextResponse.json({ ok: true, user: { userId: user.userId, email: user.email, role: user.role, condoId: user.condoId } });
  } catch {
    return NextResponse.json({ error: 'No se pudo iniciar sesión. Verifica la configuración de Turso y el secreto de sesión.' }, { status: 500 });
  }
}
