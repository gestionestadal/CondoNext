import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireAdminSession } from '@/lib/turso/session';
import { ensureTursoRegistrySchema, getTursoRegistryConfig } from '@/lib/turso/registry';
import { tursoExecute, tursoBatch } from '@/lib/turso/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PLAN_MONTHS: Record<string, number> = { mensual: 1, trimestral: 3, semestral: 6, anual: 12 };

function addMonthsClamped(from: Date, months: number): Date {
  const result = new Date(from);
  const originalDay = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() + months);
  const lastDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(originalDay, lastDay));
  return result;
}

async function ensureCrmSchema() {
  await ensureTursoRegistrySchema();
  const { url, token } = getTursoRegistryConfig();
  await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS crm_plans (
    plan_id TEXT PRIMARY KEY, name TEXT NOT NULL, months INTEGER NOT NULL,
    price REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD',
    active INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS crm_payments (
    payment_id TEXT PRIMARY KEY, condo_id TEXT NOT NULL, plan_id TEXT NOT NULL,
    amount REAL NOT NULL, currency TEXT NOT NULL, method TEXT NOT NULL,
    reference TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('pending','confirmed','rejected')),
    submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reviewed_at TEXT,
    reviewed_by TEXT
  )`);
  await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS crm_sales_requests (
    request_id TEXT PRIMARY KEY, condo_name TEXT NOT NULL, contact_name TEXT NOT NULL,
    email TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', plan_id TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending'
      CHECK(status IN ('pending','contacted','closed')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await tursoExecute(url, token, `CREATE TABLE IF NOT EXISTS crm_subscriptions (
    subscription_id TEXT PRIMARY KEY, condo_id TEXT NOT NULL, plan_id TEXT NOT NULL,
    payment_id TEXT NOT NULL UNIQUE, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  for (const [id, name, months] of [['mensual','Mensual',1],['trimestral','Trimestral',3],['semestral','Semestral',6],['anual','Anual',12]] as const) {
    await tursoExecute(url, token,
      'INSERT INTO crm_plans(plan_id,name,months,price,currency,active) VALUES(?,?,?,0,\'USD\',0) ON CONFLICT(plan_id) DO NOTHING',
      [id, name, months]);
  }
}

async function requireSuperAdmin() {
  const session = await requireAdminSession();
  if (session.role !== 'super-admin') throw new Error('FORBIDDEN');
  return session;
}

export async function GET() {
  try {
    await requireSuperAdmin();
    await ensureCrmSchema();
    const { url, token } = getTursoRegistryConfig();
    const [plans, payments, subscriptions, condos, requests] = await Promise.all([
      tursoExecute(url, token, 'SELECT plan_id,name,months,price,currency,active,updated_at FROM crm_plans ORDER BY months'),
      tursoExecute(url, token, 'SELECT p.payment_id,p.condo_id,p.plan_id,p.amount,p.currency,p.method,p.reference,p.notes,p.status,p.submitted_at,p.reviewed_at,p.reviewed_by,u.email FROM crm_payments p LEFT JOIN auth_users u ON u.user_id=p.reviewed_by ORDER BY p.submitted_at DESC LIMIT 300'),
      tursoExecute(url, token, 'SELECT s.subscription_id,s.condo_id,c.display_name,s.plan_id,p.name,s.starts_at,s.ends_at,s.payment_id FROM crm_subscriptions s LEFT JOIN condo_registry c ON c.condo_id=s.condo_id LEFT JOIN crm_plans p ON p.plan_id=s.plan_id ORDER BY s.ends_at DESC LIMIT 500'),
      tursoExecute(url, token, 'SELECT condo_id,display_name,status FROM condo_registry ORDER BY display_name'),
      tursoExecute(url, token, 'SELECT request_id,condo_name,contact_name,email,phone,plan_id,message,status,created_at FROM crm_sales_requests ORDER BY created_at DESC LIMIT 300')
    ]);
    const now = Date.now();
    const subscriptionRows = subscriptions.rows.map((r) => ({
      id: String(r[0]), condoId: String(r[1]), condoName: String(r[2] || r[1]),
      planId: String(r[3]), planName: String(r[4] || r[3]), startsAt: String(r[5]),
      endsAt: String(r[6]), paymentId: String(r[7]),
      status: new Date(String(r[5])).getTime() > now ? 'scheduled' : new Date(String(r[6])).getTime() < now ? 'expired' : 'active'
    }));
    const latestByCondo = new Map<string, (typeof subscriptionRows)[number]>();
    const priority = (status: string) => status === 'active' ? 3 : status === 'scheduled' ? 2 : 1;
    for (const subscription of subscriptionRows) {
      const existing = latestByCondo.get(subscription.condoId);
      if (!existing || priority(subscription.status) > priority(existing.status) ||
          (subscription.status === existing.status && subscription.startsAt > existing.startsAt)) {
        latestByCondo.set(subscription.condoId, subscription);
      }
    }
    const currentSubscriptions = Array.from(latestByCondo.values());
    const paymentRows = payments.rows.map((r) => ({
      id: String(r[0]), condoId: String(r[1]), planId: String(r[2]), amount: Number(r[3]),
      currency: String(r[4]), method: String(r[5]), reference: String(r[6]), notes: String(r[7] || ''),
      status: String(r[8]), submittedAt: String(r[9]), reviewedAt: r[10] == null ? null : String(r[10]),
      reviewedBy: r[11] == null ? null : String(r[11]), reviewedByEmail: r[12] == null ? null : String(r[12])
    }));
    return NextResponse.json({
      plans: plans.rows.map((r) => ({ id: String(r[0]), name: String(r[1]), months: Number(r[2]), price: Number(r[3]), currency: String(r[4]), active: Number(r[5]) === 1, updatedAt: String(r[6]) })),
      payments: paymentRows,
      requests: requests.rows.map((r) => ({ id:String(r[0]), condoName:String(r[1]), contactName:String(r[2]), email:String(r[3]), phone:String(r[4] || ''), planId:String(r[5]), message:String(r[6] || ''), status:String(r[7]), createdAt:String(r[8]) })),
      subscriptions: subscriptionRows,
      condos: condos.rows.map((r) => ({ id: String(r[0]), name: String(r[1]), status: String(r[2]) })),
      stats: {
        active: currentSubscriptions.filter((s) => s.status === 'active').length,
        expired: currentSubscriptions.filter((s) => s.status === 'expired').length,
        dueSoon: currentSubscriptions.filter((s) => s.status === 'active' && new Date(s.endsAt).getTime() <= now + 30 * 86400000).length,
        pendingPayments: paymentRows.filter((p) => p.status === 'pending').length
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : 500;
    return NextResponse.json({ error: status === 401 ? 'Debes iniciar sesión.' : status === 403 ? 'Solo el superadministrador puede acceder al CRM.' : 'No se pudo cargar el panel CRM.' }, { status });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireSuperAdmin();
    await ensureCrmSchema();
    const body = await request.json();
    const { url, token } = getTursoRegistryConfig();
    const action = String(body.action || '');

    if (action === 'update-request') {
      const requestId = String(body.requestId || '');
      const status = String(body.status || '');
      if (!requestId || !['pending','contacted','closed'].includes(status)) return NextResponse.json({ error: 'Estado de solicitud inválido.' }, { status: 400 });
      const updated = await tursoExecute(url, token, 'UPDATE crm_sales_requests SET status=? WHERE request_id=?', [status,requestId]);
      if (!updated.rowsAffected) return NextResponse.json({ error: 'Solicitud no encontrada.' }, { status: 404 });
      return NextResponse.json({ ok: true });
    }

    if (action === 'save-plan') {
      const id = String(body.planId || '');
      const price = Number(body.price);
      const currency = String(body.currency || 'USD').toUpperCase();
      const active = body.active === true;
      if (!(id in PLAN_MONTHS) || !Number.isFinite(price) || price < 0 || price > 100000000 || !['USD','VES'].includes(currency)) {
        return NextResponse.json({ error: 'Datos del plan inválidos.' }, { status: 400 });
      }
      await tursoExecute(url, token, 'UPDATE crm_plans SET price=?,currency=?,active=?,updated_at=CURRENT_TIMESTAMP WHERE plan_id=?', [price,currency,active ? 1 : 0,id]);
      return NextResponse.json({ ok: true });
    }

    if (action === 'record-payment') {
      const condoId = String(body.condoId || '').trim();
      const planId = String(body.planId || '');
      const amount = Number(body.amount);
      const method = String(body.method || '').trim().slice(0,80);
      const reference = String(body.reference || '').trim().slice(0,120);
      const notes = String(body.notes || '').trim().slice(0,1000);
      const plan = await tursoExecute(url, token, 'SELECT price,currency,active FROM crm_plans WHERE plan_id=? LIMIT 1', [planId]);
      const condo = await tursoExecute(url, token, 'SELECT condo_id FROM condo_registry WHERE condo_id=? LIMIT 1', [condoId]);
      if (!condo.rows.length || !plan.rows.length || Number(plan.rows[0][2]) !== 1 || !Number.isFinite(amount) || amount <= 0 || !method || !reference) {
        return NextResponse.json({ error: 'Verifica el condominio, plan, monto, método y referencia.' }, { status: 400 });
      }
      const paymentId = randomUUID();
      await tursoExecute(url, token,
        'INSERT INTO crm_payments(payment_id,condo_id,plan_id,amount,currency,method,reference,notes,status) VALUES(?,?,?,?,?,?,?,? ,\'pending\')',
        [paymentId,condoId,planId,amount,String(plan.rows[0][1]),method,reference,notes]);
      return NextResponse.json({ ok: true, paymentId }, { status: 201 });
    }

    if (action === 'review-payment') {
      const paymentId = String(body.paymentId || '');
      const decision = String(body.decision || '');
      if (!paymentId || !['confirm','reject'].includes(decision)) return NextResponse.json({ error: 'Revisión inválida.' }, { status: 400 });
      const payment = await tursoExecute(url, token,
        'SELECT condo_id,plan_id,status FROM crm_payments WHERE payment_id=? LIMIT 1', [paymentId]);
      if (!payment.rows.length) return NextResponse.json({ error: 'Pago no encontrado.' }, { status: 404 });
      if (String(payment.rows[0][2]) !== 'pending') return NextResponse.json({ error: 'Este pago ya fue revisado.' }, { status: 409 });
      if (decision === 'reject') {
        const updated = await tursoExecute(url, token,
          "UPDATE crm_payments SET status='rejected',reviewed_at=CURRENT_TIMESTAMP,reviewed_by=? WHERE payment_id=? AND status='pending'",
          [session.userId,paymentId]);
        if (!updated.rowsAffected) return NextResponse.json({ error: 'El pago ya fue revisado.' }, { status: 409 });
        return NextResponse.json({ ok: true });
      }
      const condoId = String(payment.rows[0][0]);
      const planId = String(payment.rows[0][1]);
      const plan = await tursoExecute(url, token, 'SELECT months FROM crm_plans WHERE plan_id=? LIMIT 1', [planId]);
      if (!plan.rows.length) return NextResponse.json({ error: 'El plan asociado ya no existe.' }, { status: 409 });
      const current = await tursoExecute(url, token,
        'SELECT ends_at FROM crm_subscriptions WHERE condo_id=? ORDER BY ends_at DESC LIMIT 1', [condoId]);
      const now = new Date();
      const latestEnd = current.rows[0]?.[0] ? new Date(String(current.rows[0][0])) : null;
      const start = latestEnd && latestEnd.getTime() > now.getTime() ? latestEnd : now;
      const end = addMonthsClamped(start, Number(plan.rows[0][0]));
      const statements = [
        { sql: "UPDATE crm_payments SET status='confirmed',reviewed_at=CURRENT_TIMESTAMP,reviewed_by=? WHERE payment_id=? AND status='pending'", args: [session.userId,paymentId] },
        { sql: 'INSERT INTO crm_subscriptions(subscription_id,condo_id,plan_id,payment_id,starts_at,ends_at) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM crm_payments WHERE payment_id=? AND status=\'confirmed\' AND reviewed_by=?)', args: [randomUUID(),condoId,planId,paymentId,start.toISOString(),end.toISOString(),paymentId,session.userId] }
      ];
      await tursoBatch(url, token, statements);
      return NextResponse.json({ ok: true, startsAt: start.toISOString(), endsAt: end.toISOString() });
    }

    return NextResponse.json({ error: 'Acción no reconocida.' }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : 500;
    return NextResponse.json({ error: status === 401 ? 'Debes iniciar sesión.' : status === 403 ? 'Solo el superadministrador puede gestionar el CRM.' : 'No se pudo completar la operación.' }, { status });
  }
}
