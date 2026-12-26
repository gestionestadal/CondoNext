import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { ensureTursoRegistrySchema, getTursoRegistryConfig } from '@/lib/turso/registry';
import { tursoExecute } from '@/lib/turso/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function ensureSalesSchema() {
  await ensureTursoRegistrySchema();
  const { url, token } = getTursoRegistryConfig();
  await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS crm_plans (
    plan_id TEXT PRIMARY KEY, name TEXT NOT NULL, months INTEGER NOT NULL,
    price REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD',
    active INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  for (const [id,name,months] of [['mensual','Mensual',1],['trimestral','Trimestral',3],['semestral','Semestral',6],['anual','Anual',12]] as const) {\n    await tursoExecute(url,token,'INSERT INTO crm_plans(plan_id,name,months,price,currency,active) VALUES(?,?,?,0,\\'USD\\',0) ON CONFLICT(plan_id) DO NOTHING',[id,name,months]);\n  }\n  await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS crm_sales_requests (
    request_id TEXT PRIMARY KEY, condo_name TEXT NOT NULL, contact_name TEXT NOT NULL,
    email TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', plan_id TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending'
      CHECK(status IN ('pending','contacted','closed')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
}

export async function GET() {
  try {
    await ensureSalesSchema();
    const { url, token } = getTursoRegistryConfig();
    const result = await tursoExecute(url, token,
      'SELECT plan_id,name,months,price,currency FROM crm_plans WHERE active=1 AND price>0 ORDER BY months');
    return NextResponse.json({ plans: result.rows.map(r => ({
      id:String(r[0]),name:String(r[1]),months:Number(r[2]),price:Number(r[3]),currency:String(r[4])
    })) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'La página de planes no está disponible temporalmente.' }, { status: 503 });
  }
}

export async function POST(request: Request) {
  try {
    await ensureSalesSchema();
    const body = await request.json();
    const condoName = String(body.condoName || '').trim();
    const contactName = String(body.contactName || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const phone = String(body.phone || '').trim();
    const planId = String(body.planId || '').trim();
    const message = String(body.message || '').trim();
    if (condoName.length < 2 || condoName.length > 120 || contactName.length < 2 || contactName.length > 120 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
        phone.length > 40 || message.length > 1000 || !planId) {
      return NextResponse.json({ error: 'Completa los datos requeridos con información válida.' }, { status: 400 });
    }
    const { url, token } = getTursoRegistryConfig();
    const plan = await tursoExecute(url, token, 'SELECT plan_id FROM crm_plans WHERE plan_id=? AND active=1 AND price>0 LIMIT 1', [planId]);
    if (!plan.rows.length) return NextResponse.json({ error: 'El plan seleccionado ya no está disponible.' }, { status: 409 });
    const recent = await tursoExecute(url, token,
      "SELECT request_id FROM crm_sales_requests WHERE email=? AND created_at >= datetime('now','-10 minutes') LIMIT 1", [email]);
    if (recent.rows.length) return NextResponse.json({ ok: true, message: 'Ya recibimos una solicitud reciente con este correo.' });
    await tursoExecute(url, token,
      'INSERT INTO crm_sales_requests(request_id,condo_name,contact_name,email,phone,plan_id,message) VALUES(?,?,?,?,?,?,?)',
      [randomUUID(),condoName,contactName,email,phone,planId,message]);
    return NextResponse.json({ ok: true, message: 'Solicitud recibida. Nuestro equipo se pondrá en contacto contigo.' }, { status: 201 });
  } catch {
    return NextResponse.json({ error: 'No se pudo enviar la solicitud. Inténtalo nuevamente.' }, { status: 500 });
  }
}
