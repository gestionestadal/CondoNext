import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireAdminSession } from '@/lib/turso/session';
import { ensureTursoRegistrySchema, getTursoRegistryConfig } from '@/lib/turso/registry';
import { tursoBatch, tursoExecute } from '@/lib/turso/http';
import { blockIfDemoReadOnly } from '@/lib/edition-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const jsonError = (message: string, status = 400) => NextResponse.json({ error: message }, { status });

async function recordPlatformAudit(url: string, token: string, userId: string, action: string, collection: string, documentId: string, condoId = 'platform') {
  await tursoExecute(url, token,
    'INSERT INTO support_audit_events(event_id,super_admin_user_id,condo_id,action,collection_name,document_id) VALUES(?,?,?,?,?,?)',
    [randomUUID(), userId, condoId, action, collection, documentId]);
}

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

export async function GET() {
  try {
    const session = await requireAdminSession();
    if (session.role !== 'super-admin') return jsonError('Solo el superadministrador.', 403);
    await ensureTursoRegistrySchema();
    const { url, token } = getTursoRegistryConfig();
    const [condos, plans, subscriptions, payments, contacts, tickets, auditEvents, totals] = await Promise.all([
      tursoExecute(url, token, 'SELECT condo_id,display_name,status,created_at,database_url FROM condo_registry ORDER BY created_at DESC'),
      tursoExecute(url, token, 'SELECT plan_id,name,duration_months,price,currency,active FROM saas_plans ORDER BY duration_months'),
      tursoExecute(url, token, `SELECT s.subscription_id,s.condo_id,c.display_name,s.plan_id,p.name,CASE WHEN s.status='active' AND date(s.ends_at)<date('now') THEN 'expired' ELSE s.status END,s.starts_at,s.ends_at,s.amount,s.currency,s.notes FROM condo_subscriptions s LEFT JOIN condo_registry c ON c.condo_id=s.condo_id LEFT JOIN saas_plans p ON p.plan_id=s.plan_id ORDER BY s.created_at DESC LIMIT 100`),
      tursoExecute(url, token, `SELECT p.payment_id,p.condo_id,c.display_name,p.subscription_id,p.amount,p.currency,p.method,p.reference,p.paid_at,p.confirmed_by,p.notes FROM subscription_payments p LEFT JOIN condo_registry c ON c.condo_id=p.condo_id ORDER BY p.created_at DESC LIMIT 100`),
      tursoExecute(url, token, 'SELECT contact_id,name,email,phone,company,stage,notes,created_at FROM crm_contacts ORDER BY created_at DESC LIMIT 100'),
      tursoExecute(url, token, 'SELECT ticket_id,condo_id,subject,description,priority,status,created_at FROM support_tickets ORDER BY created_at DESC LIMIT 100'),
      tursoExecute(url, token, 'SELECT event_id,super_admin_user_id,condo_id,action,collection_name,document_id,created_at FROM support_audit_events ORDER BY created_at DESC LIMIT 200'),
      tursoExecute(url, token, `SELECT
        (SELECT COUNT(*) FROM condo_registry) AS condos,
        (SELECT COUNT(*) FROM condo_registry WHERE status='active') AS active_condos,
        (SELECT COUNT(*) FROM condo_subscriptions WHERE status='active' AND date(ends_at)>=date('now')) AS active_subscriptions,
        (SELECT COUNT(*) FROM condo_subscriptions WHERE status='expired' OR (status='active' AND date(ends_at)<date('now'))) AS expired_subscriptions,
        (SELECT COUNT(*) FROM subscription_payments WHERE strftime('%Y-%m',paid_at)=strftime('%Y-%m','now')) AS payments_month,
        (SELECT COALESCE(SUM(amount),0) FROM subscription_payments WHERE strftime('%Y-%m',paid_at)=strftime('%Y-%m','now')) AS revenue_month,
        (SELECT COUNT(*) FROM crm_contacts) AS contacts,
        (SELECT COUNT(*) FROM support_tickets WHERE status IN ('open','in_progress')) AS open_tickets`)
    ]);
    const map = (rows: unknown[][]) => rows.map(row => row);
    return NextResponse.json({
      metrics: totals.rows[0] || [],
      condos: map(condos.rows), plans: map(plans.rows), subscriptions: map(subscriptions.rows),
      payments: map(payments.rows), contacts: map(contacts.rows), tickets: map(tickets.rows),
      auditEvents: map(auditEvents.rows),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return jsonError(message === 'UNAUTHORIZED' ? 'Debes iniciar sesión.' : 'No se pudo cargar el panel central.', message === 'UNAUTHORIZED' ? 401 : 500);
  }
}

export async function POST(request: Request) {
  const blocked = blockIfDemoReadOnly();
  if (blocked) return blocked;
  try {
    sameOriginCheck(request);
    const session = await requireAdminSession();
    if (session.role !== 'super-admin') return jsonError('Solo el superadministrador.', 403);
    const body = await request.json();
    const action = String(body.action || '');
    await ensureTursoRegistrySchema();
    const { url, token } = getTursoRegistryConfig();

    if (action === 'create-plan') {
      const name = String(body.name || '').trim();
      const duration = Number(body.durationMonths);
      const price = Number(body.price);
      const currency = String(body.currency || 'USD').toUpperCase();
      if (!name || name.length > 80) return jsonError('Indica un nombre de plan válido.');
      if (![1, 3, 6, 12].includes(duration)) return jsonError('La duración debe ser mensual, trimestral, semestral o anual.');
      if (!Number.isFinite(price) || price < 0 || price > 100000000) return jsonError('Precio inválido.');
      if (!['USD','VES','EUR'].includes(currency)) return jsonError('Moneda no admitida.');
      const id = randomUUID();
      await tursoExecute(url, token, 'INSERT INTO saas_plans(plan_id,name,duration_months,price,currency,active) VALUES(?,?,?,?,?,1)', [id,name,duration,price,currency]);
      await recordPlatformAudit(url, token, session.userId, 'saas.plan.created', 'saas_plans', id);
      return NextResponse.json({ ok: true, id }, { status: 201 });
    }

    if (action === 'toggle-plan') {
      const planId = String(body.planId || '');
      const active = body.active ? 1 : 0;
      if (!planId) return jsonError('Plan inválido.');
      const result = await tursoExecute(url, token, 'UPDATE saas_plans SET active=?,updated_at=CURRENT_TIMESTAMP WHERE plan_id=?', [active,planId]);
      if (!result.rowsAffected) return jsonError('Plan no encontrado.',404);
      await recordPlatformAudit(url, token, session.userId, 'saas.plan.toggled:' + (active ? 'active' : 'inactive'), 'saas_plans', planId);
      return NextResponse.json({ ok: true });
    }

    if (action === 'register-payment') {
      const condoId = String(body.condoId || '');
      const planId = String(body.planId || '');
      const amount = Number(body.amount);
      const method = String(body.method || '').trim();
      const currency = String(body.currency || 'USD').toUpperCase();
      const reference = String(body.reference || '').trim().slice(0,120);
      const notes = String(body.notes || '').trim().slice(0,1000);
      const paidAt = String(body.paidAt || new Date().toISOString().slice(0,10));
      const parsedPaidAt = new Date(paidAt + 'T00:00:00.000Z');
      if (!condoId || !planId || !Number.isFinite(amount) || amount <= 0 || amount > 100000000 || !method || method.length > 80) return jsonError('Completa condominio, plan, monto y método de pago.');
      if (!['USD','VES','EUR'].includes(currency)) return jsonError('Moneda no admitida.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(paidAt) || Number.isNaN(parsedPaidAt.getTime()) || parsedPaidAt.toISOString().slice(0,10) !== paidAt) return jsonError('Fecha de pago inválida.');
      const condo = await tursoExecute(url, token, 'SELECT display_name FROM condo_registry WHERE condo_id=? AND status=\'active\' LIMIT 1',[condoId]);
      if (!condo.rows.length) return jsonError('El condominio no existe o está suspendido.');
      const plan = await tursoExecute(url, token, 'SELECT name,duration_months FROM saas_plans WHERE plan_id=? AND active=1 LIMIT 1',[planId]);
      if (!plan.rows.length) return jsonError('El plan no existe o está inactivo.');
      const months = Number(plan.rows[0][1]);
      const subscriptionId = randomUUID();
      const paymentId = randomUUID();

      // La renovación se calcula dentro del mismo batch transaccional que
      // vence la suscripción anterior e inserta la nueva. Así dos confirmaciones
      // concurrentes no pueden basarse en la misma fecha anterior ni dejar dos
      // suscripciones activas. El día se limita al último día del mes destino.
      await tursoBatch(url, token, [
        {
          sql: `WITH previous AS (
            SELECT CASE WHEN MAX(ends_at)>? THEN MAX(ends_at) ELSE ? END AS starts_at
            FROM condo_subscriptions WHERE condo_id=? AND status='active' AND ends_at>?
          ), target AS (
            SELECT starts_at,
              date(starts_at,'start of month',printf('+%d months',?)) AS target_month
            FROM previous
          )
          INSERT INTO condo_subscriptions(subscription_id,condo_id,plan_id,status,starts_at,ends_at,amount,currency,notes)
          SELECT ?,?,?, 'active', starts_at,
            date(target_month,printf('+%d days',
              min(CAST(strftime('%d',starts_at) AS INTEGER),
                  CAST(strftime('%d',date(target_month,'+1 month','-1 day')) AS INTEGER))-1)),
            ?,?,?
          FROM target`,
          args: [paidAt,paidAt,condoId,paidAt,months,subscriptionId,condoId,planId,amount,currency,notes || null]
        },
        { sql: "UPDATE condo_subscriptions SET status='expired',updated_at=CURRENT_TIMESTAMP WHERE condo_id=? AND status='active' AND subscription_id<>?", args: [condoId,subscriptionId] },
        { sql: 'INSERT INTO subscription_payments(payment_id,condo_id,subscription_id,amount,currency,method,reference,paid_at,confirmed_by,notes) VALUES(?,?,?,?,?,?,?,?,?,?)', args: [paymentId,condoId,subscriptionId,amount,currency,method,reference || null,paidAt,session.email,notes || null] },
        { sql: 'INSERT INTO support_audit_events(event_id,super_admin_user_id,condo_id,action,collection_name,document_id) VALUES(?,?,?,?,?,?)', args: [randomUUID(),session.userId,condoId,'saas.subscription.payment.confirmed','subscription_payments',paymentId] }
      ]);
      const savedSubscription = await tursoExecute(url, token,
        'SELECT ends_at FROM condo_subscriptions WHERE subscription_id=? AND condo_id=? LIMIT 1',
        [subscriptionId,condoId]);
      if (!savedSubscription.rows.length) throw new Error('La renovación se registró, pero no se pudo confirmar su fecha de vencimiento.');
      const endAt = String(savedSubscription.rows[0][0]).slice(0,10);
      return NextResponse.json({ ok: true, subscriptionId, paymentId, endsAt: endAt }, { status: 201 });
    }

    if (action === 'update-subscription') {
      const subscriptionId = String(body.subscriptionId || '');
      const status = String(body.status || '');
      if (!subscriptionId || !['cancelled','expired'].includes(status)) return jsonError('Estado de suscripción inválido.');
      const result = await tursoExecute(url, token, 'UPDATE condo_subscriptions SET status=?,updated_at=CURRENT_TIMESTAMP WHERE subscription_id=?', [status,subscriptionId]);
      if (!result.rowsAffected) return jsonError('Suscripción no encontrada.',404);
      await recordPlatformAudit(url, token, session.userId, 'saas.subscription.status:' + status, 'condo_subscriptions', subscriptionId);
      return NextResponse.json({ ok: true });
    }

    if (action === 'update-contact') {
      const contactId = String(body.contactId || '');
      const stage = String(body.stage || '');
      if (!contactId || !['lead','contacted','proposal','customer','lost'].includes(stage)) return jsonError('Etapa CRM inválida.');
      const result = await tursoExecute(url, token, 'UPDATE crm_contacts SET stage=?,updated_at=CURRENT_TIMESTAMP WHERE contact_id=?', [stage,contactId]);
      if (!result.rowsAffected) return jsonError('Contacto no encontrado.',404);
      await recordPlatformAudit(url, token, session.userId, 'saas.crm.contact.stage:' + stage, 'crm_contacts', contactId);
      return NextResponse.json({ ok: true });
    }

    if (action === 'create-ticket') {
      const condoId = String(body.condoId || '').trim();
      const subject = String(body.subject || '').trim();
      const description = String(body.description || '').trim();
      const priority = String(body.priority || 'normal');
      if (!subject || subject.length > 160 || !description || description.length > 4000) return jsonError('Asunto y descripción son obligatorios.');
      if (!['low','normal','high','urgent'].includes(priority)) return jsonError('Prioridad inválida.');
      if (condoId) {
        const condo = await tursoExecute(url, token, 'SELECT condo_id FROM condo_registry WHERE condo_id=? LIMIT 1',[condoId]);
        if (!condo.rows.length) return jsonError('Condominio no encontrado.');
      }
      const id = randomUUID();
      await tursoExecute(url, token, 'INSERT INTO support_tickets(ticket_id,condo_id,subject,description,priority,status) VALUES(?,?,?,?,?,\'open\')', [id,condoId || null,subject,description,priority]);
      await recordPlatformAudit(url, token, session.userId, 'saas.support.ticket.created', 'support_tickets', id, condoId || 'platform');
      return NextResponse.json({ ok: true, id }, { status: 201 });
    }

    if (action === 'update-ticket') {
      const ticketId = String(body.ticketId || '');
      const status = String(body.status || '');
      if (!ticketId || !['open','in_progress','resolved','closed'].includes(status)) return jsonError('Estado de caso inválido.');
      const result = await tursoExecute(url, token, 'UPDATE support_tickets SET status=?,updated_at=CURRENT_TIMESTAMP WHERE ticket_id=?', [status,ticketId]);
      if (!result.rowsAffected) return jsonError('Caso no encontrado.',404);
      await recordPlatformAudit(url, token, session.userId, 'saas.support.ticket.status:' + status, 'support_tickets', ticketId);
      return NextResponse.json({ ok: true });
    }

    if (action === 'create-contact') {
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const phone = String(body.phone || '').trim();
      const company = String(body.company || '').trim();
      const stage = String(body.stage || 'lead');
      const notes = String(body.notes || '').trim();
      if (!name || name.length > 120) return jsonError('El nombre del contacto es obligatorio.');
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return jsonError('Correo inválido.');
      if (!['lead','contacted','proposal','customer','lost'].includes(stage)) return jsonError('Etapa CRM inválida.');
      const id = randomUUID();
      await tursoExecute(url, token, 'INSERT INTO crm_contacts(contact_id,name,email,phone,company,stage,notes) VALUES(?,?,?,?,?,?,?)', [id,name,email || null,phone || null,company || null,stage,notes || null]);
      await recordPlatformAudit(url, token, session.userId, 'saas.crm.contact.created', 'crm_contacts', id);
      return NextResponse.json({ ok: true, id }, { status: 201 });
    }

    return jsonError('Acción no reconocida.');
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return jsonError(message === 'UNAUTHORIZED' ? 'Debes iniciar sesión.' : message === 'FORBIDDEN' ? 'Origen no autorizado.' : 'No se pudo guardar la operación en el registro central.', message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : 500);
  }
}
