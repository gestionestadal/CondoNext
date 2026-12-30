'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Building2, CreditCard, Users, LifeBuoy, LayoutDashboard, RefreshCw, LogOut, Plus, ShieldCheck, CalendarClock, TrendingUp, CircleDollarSign, Loader2, ExternalLink, History } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import { signOutSession } from '@/lib/turso/session-client';
import { sessionClient } from '@/lib/turso/connection';
import { useToast } from '@/hooks/use-toast';

type Data = { metrics: unknown[]; condos: unknown[][]; plans: unknown[][]; subscriptions: unknown[][]; payments: unknown[][]; contacts: unknown[][]; tickets: unknown[][]; auditEvents: unknown[][] };
type Section = 'overview' | 'condos' | 'plans' | 'subscriptions' | 'payments' | 'crm' | 'support' | 'audit';
const nav: { id: Section; label: string; icon: any }[] = [
  { id: 'overview', label: 'Resumen general', icon: LayoutDashboard },
  { id: 'condos', label: 'Condominios', icon: Building2 },
  { id: 'plans', label: 'Planes y precios', icon: CalendarClock },
  { id: 'subscriptions', label: 'Suscripciones', icon: CreditCard },
  { id: 'payments', label: 'Pagos y renovaciones', icon: CircleDollarSign },
  { id: 'crm', label: 'CRM comercial', icon: Users },
  { id: 'support', label: 'Soporte', icon: LifeBuoy },
  { id: 'audit', label: 'Auditoría de soporte', icon: History },
];
const money = (v: unknown, currency = 'USD') => new Intl.NumberFormat('es-VE', { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(v || 0));
const date = (v: unknown) => v ? new Date(String(v)).toLocaleDateString('es-VE') : '—';

export default function SuperAdminPage() {
  const [section, setSection] = useState<Section>('overview');
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [planName, setPlanName] = useState('');
  const [planDuration, setPlanDuration] = useState('1');
  const [planPrice, setPlanPrice] = useState('');
  const [planCurrency, setPlanCurrency] = useState('USD');
  const [payCondo, setPayCondo] = useState('');
  const [payPlan, setPayPlan] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Transferencia');
  const [payReference, setPayReference] = useState('');
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0,10));
  const [payNotes, setPayNotes] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactCompany, setContactCompany] = useState('');
  const [contactStage, setContactStage] = useState('lead');
  const [contactNotes, setContactNotes] = useState('');
  const [ticketCondo, setTicketCondo] = useState('');
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketDescription, setTicketDescription] = useState('');
  const [ticketPriority, setTicketPriority] = useState('normal');
  const router = useRouter();
  const { toast } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/super-admin/dashboard', { credentials: 'same-origin', cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo cargar el panel.');
      setData(result);
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'Error de carga', description: error.message || 'No se pudo consultar Turso.' });
    } finally { setLoading(false); }
  }, [toast]);

  useEffect(() => { void load(); }, [load]);

  const submit = async (payload: Record<string, unknown>, success: string) => {
    setSaving(true);
    try {
      const response = await fetch('/api/super-admin/dashboard', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo guardar.');
      toast({ title: success });
      await load();
      return true;
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'No se pudo guardar', description: error.message });
      return false;
    } finally { setSaving(false); }
  };

  const metrics = data?.metrics || [];
  const metric = (index: number) => Number(metrics[index] || 0);
  const activePlans = useMemo(() => (data?.plans || []).filter(p => Number(p[5]) === 1), [data]);
  const activeCondos = useMemo(() => (data?.condos || []).filter(c => String(c[2]) === 'active'), [data]);

  const createPlan = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await submit({ action: 'create-plan', name: planName, durationMonths: Number(planDuration), price: Number(planPrice), currency: planCurrency }, 'Plan creado correctamente.');
    if (ok) { setPlanName(''); setPlanPrice(''); }
  };
  const registerPayment = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await submit({ action: 'register-payment', condoId: payCondo, planId: payPlan, amount: Number(payAmount), currency: activePlans.find(p => p[0] === payPlan)?.[4] || 'USD', method: payMethod, reference: payReference, paidAt: payDate, notes: payNotes }, 'Pago confirmado y suscripción registrada.');
    if (ok) { setPayAmount(''); setPayReference(''); setPayNotes(''); }
  };
  const createContact = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await submit({ action: 'create-contact', name: contactName, email: contactEmail, phone: contactPhone, company: contactCompany, stage: contactStage, notes: contactNotes }, 'Contacto agregado al CRM.');
    if (ok) { setContactName(''); setContactEmail(''); setContactPhone(''); setContactCompany(''); setContactNotes(''); }
  };

  const createTicket = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await submit({ action: 'create-ticket', condoId: ticketCondo, subject: ticketSubject, description: ticketDescription, priority: ticketPriority }, 'Caso de soporte creado.');
    if (ok) { setTicketSubject(''); setTicketDescription(''); setTicketCondo(''); setTicketPriority('normal'); }
  };
  const cancelSubscription = async (subscription: unknown[]) => {
    if (!window.confirm('¿Seguro que deseas cancelar esta suscripción?')) return;
    await submit({ action: 'update-subscription', subscriptionId: subscription[0], status: 'cancelled' }, 'Suscripción cancelada.');
  };
  const updateContactStage = async (contact: unknown[], stage: string) => {
    await submit({ action: 'update-contact', contactId: contact[0], stage }, 'Etapa del contacto actualizada.');
  };
  const updateTicketStatus = async (ticket: unknown[], status: string) => {
    await submit({ action: 'update-ticket', ticketId: ticket[0], status }, 'Estado del caso actualizado.');
  };

  const togglePlan = async (plan: unknown[]) => {
    await submit({ action: 'toggle-plan', planId: plan[0], active: Number(plan[5]) !== 1 }, Number(plan[5]) === 1 ? 'Plan desactivado.' : 'Plan activado.');
  };

  const toggleCondo = async (condo: unknown[]) => {
    const condoId = String(condo[0] || '');
    const currentStatus = String(condo[2] || '');
    const status = currentStatus === 'active' ? 'suspended' : 'active';
    const label = status === 'suspended' ? 'suspender' : 'reactivar';
    if (!condoId || !window.confirm(`¿Confirmas ${label} ${String(condo[1] || 'este condominio')}?`)) return;
    setSaving(true);
    try {
      const response = await fetch('/api/super-admin/condos', {
        method: 'PATCH', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ condoId, status }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo cambiar el estado.');
      toast({ title: status === 'suspended' ? 'Condominio suspendido.' : 'Condominio reactivado.' });
      await load();
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'No se pudo actualizar', description: error.message });
    } finally { setSaving(false); }
  };

  const deleteCondo = async (condo: unknown[]) => {
    const condoId = String(condo[0] || '');
    const condoName = String(condo[1] || 'este condominio');
    if (!condoId) return;
    const sharedStorage = String(condo[4]) === 'shared-registry';
    const storageWarning = sharedStorage
      ? 'Esta acción elimina únicamente los documentos y cuentas de este condominio dentro de la base compartida. La base común y los demás condominios no se borrarán.'
      : 'Esta acción elimina la base Turso exclusiva y las cuentas de este condominio.';
    const confirmation = window.prompt(
      `${storageWarning} Se conservará el historial SaaS de pagos y auditoría. Para confirmar, escribe exactamente: ELIMINAR ${condoId}`
    );
    if (confirmation !== 'ELIMINAR ' + condoId) {
      if (confirmation !== null) toast({ variant: 'destructive', title: 'Confirmación incorrecta', description: 'No se eliminó ningún dato.' });
      return;
    }
    setSaving(true);
    try {
      const response = await fetch('/api/super-admin/condos', {
        method: 'DELETE', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ condoId, confirmation }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo eliminar el condominio.');
      toast({ title: 'Condominio eliminado', description: sharedStorage ? 'Se eliminaron únicamente los datos y cuentas de esta comunidad. La base compartida y otros condominios permanecen intactos.' : 'La base dedicada y sus cuentas fueron eliminadas. El historial SaaS se conserva.' });
      await load();
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'No se pudo eliminar', description: error.message });
    } finally { setSaving(false); }
  };

  const migrateCondo = async (condo: unknown[]) => {
    const condoId = String(condo[0] || '');
    const condoName = String(condo[1] || 'este condominio');
    if (!condoId || !window.confirm('Se copiarán los documentos de ' + condoName + ' a una base Turso exclusiva. Se verificará la integridad antes de cambiar la conexión. La base compartida original no se modificará. ¿Continuar?')) return;
    setSaving(true);
    try {
      const response = await fetch('/api/super-admin/condos/migrate', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ condoId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo migrar el condominio.');
      toast({ title: 'Migración verificada', description: String(result.documents || 0) + ' documentos copiados a ' + String(result.databaseName || 'la base exclusiva') + '.' });
      await load();
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'Migración no completada', description: error.message || 'La conexión original se conserva.' });
    } finally { setSaving(false); }
  };

  const enterSupport = async (condoId: string) => {
    setSaving(true);
    try {
      const response = await fetch('/api/super-admin/support/context', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ condoId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo abrir el condominio.');
      window.location.assign('/' + condoId + '/admin/dashboard');
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'No se pudo iniciar soporte', description: error.message });
      setSaving(false);
    }
  };

  const logout = async () => {
    await signOutSession(sessionClient);
    await fetch('/api/super-admin/support/context', { method: 'DELETE', credentials: 'same-origin' }).catch(() => undefined);
    router.replace('/welcome');
  };

  return (
    <div className="min-h-screen bg-[#10141c] text-white">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#10141c]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-3 px-4 py-4 md:px-8">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-amber-500 p-2 text-slate-950"><ShieldCheck className="h-6 w-6" /></div>
            <div><div className="text-xs font-bold uppercase tracking-[.25em] text-amber-400">CondoNEXO</div><div className="text-lg font-black">Centro de control</div></div>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}><RefreshCw className="mr-2 h-4 w-4" />Actualizar</Button>
            <Button variant="destructive" size="sm" onClick={() => void logout()}><LogOut className="mr-2 h-4 w-4" />Salir</Button>
          </div>
        </div>
      </header>
      <div className="mx-auto grid max-w-[1600px] gap-6 px-4 py-6 md:grid-cols-[250px_1fr] md:px-8">
        <aside className="h-fit rounded-2xl border border-white/10 bg-[#171d28] p-3">
          <p className="px-3 pb-3 pt-2 text-[10px] font-black uppercase tracking-[.25em] text-slate-500">Administración SaaS</p>
          <nav className="grid grid-cols-2 gap-1 md:grid-cols-1">
            {nav.map(item => { const Icon = item.icon; return <button key={item.id} onClick={() => setSection(item.id)} className={'flex items-center gap-3 rounded-xl px-3 py-3 text-left text-sm font-semibold transition ' + (section === item.id ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:bg-white/5')}><Icon className="h-4 w-4 shrink-0" />{item.label}</button>; })}
          </nav>
          <div className="mt-5 border-t border-white/10 px-3 pt-4 text-xs leading-relaxed text-slate-500">
            La gestión de comunidades, suspensiones y soporte está centralizada en la sección Condominios.
          </div>
        </aside>

        <main className="min-w-0 space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div><p className="text-xs font-bold uppercase tracking-[.25em] text-amber-400">Super administrador</p><h1 className="mt-1 text-3xl font-black tracking-tight">{nav.find(n => n.id === section)?.label}</h1><p className="mt-1 text-sm text-slate-400">Gestión central de la plataforma y sus comunidades.</p></div>
            {loading && <span className="flex items-center gap-2 text-xs text-slate-400"><Loader2 className="h-4 w-4 animate-spin" />Sincronizando Turso</span>}
          </div>

          {section === 'overview' && <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[
                ['Condominios registrados',metric(0),Building2],
                ['Condominios activos',metric(1),ShieldCheck],
                ['Suscripciones vigentes',metric(2),CreditCard],
                ['Suscripciones vencidas',metric(3),CalendarClock],
                ['Pagos este mes',metric(4),CircleDollarSign],
                ['Ingresos este mes',money(metric(5)),TrendingUp],
                ['Contactos CRM',metric(6),Users],
                ['Casos de soporte abiertos',metric(7),LifeBuoy],
              ].map(([label,value,Icon]: any) => <Card key={label} className="border-white/10 bg-[#171d28] p-5"><div className="flex items-center justify-between text-slate-400"><span className="text-xs font-semibold">{label}</span><Icon className="h-5 w-5 text-amber-400" /></div><div className="mt-4 text-3xl font-black">{value}</div></Card>)}
            </div>
            <div className="grid gap-4 xl:grid-cols-2">
              <Card className="border-white/10 bg-[#171d28] p-5"><h2 className="mb-4 text-lg font-bold">Condominios recientes</h2>{(data?.condos || []).slice(0,5).map(c => <div key={String(c[0])} className="flex items-center justify-between border-t border-white/5 py-3"><div><p className="font-semibold">{String(c[1])}</p><p className="text-xs text-slate-500">{String(c[0])}</p></div><span className="text-xs text-slate-400">{String(c[2])}</span></div>)}{!data?.condos.length && <p className="text-sm text-slate-400">No hay condominios registrados.</p>}<Button className="mt-3" variant="outline" onClick={() => setSection('condos')}>Ver directorio</Button></Card>
              <Card className="border-white/10 bg-[#171d28] p-5"><h2 className="mb-4 text-lg font-bold">Actividad comercial reciente</h2>{(data?.payments || []).slice(0,5).map(p => <div key={String(p[0])} className="flex items-center justify-between border-t border-white/5 py-3"><div><p className="font-semibold">{String(p[2] || 'Condominio')}</p><p className="text-xs text-slate-500">{date(p[8])} · {String(p[6])}</p></div><span className="font-bold text-emerald-400">{money(p[4],String(p[5] || 'USD'))}</span></div>)}{!data?.payments.length && <p className="text-sm text-slate-400">Aún no hay pagos registrados.</p>}<Button className="mt-3" variant="outline" onClick={() => setSection('payments')}>Gestionar pagos</Button></Card>
            </div>
          </>}

          {section === 'condos' && <Card className="border-white/10 bg-[#171d28] p-5"><div className="mb-4 flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-lg font-bold">Gestión integral de condominios</h2><p className="mt-1 text-sm text-slate-400">Suspende, reactiva o entra al panel de cualquier comunidad desde este mismo centro de control.</p></div><Button onClick={() => router.push('/super-admin/condominios/nuevo')} disabled={saving}><Plus className="mr-2 h-4 w-4" />Registrar nuevo</Button></div>{(data?.condos || []).map(c => <div key={String(c[0])} className="flex flex-wrap items-center justify-between gap-3 border-t border-white/5 py-4"><div className="min-w-0"><p className="font-bold">{String(c[1])}</p><p className="break-all text-xs text-slate-500">{String(c[0])} · Alta: {date(c[3])}</p><p className="mt-1 text-[11px] font-semibold">{String(c[4]) === 'shared-registry' ? <span className="text-amber-300">Base compartida heredada · migración pendiente</span> : <span className="text-emerald-300">Base Turso independiente</span>}</p></div><div className="flex flex-wrap items-center gap-2"><span className={'mr-2 text-xs font-bold ' + (String(c[2]) === 'active' ? 'text-emerald-400' : 'text-red-400')}>{String(c[2]) === 'active' ? 'Activo' : String(c[2]) === 'suspended' ? 'Suspendido' : String(c[2])}</span><Button size="sm" variant="outline" disabled={saving} onClick={() => void toggleCondo(c)}>{String(c[2]) === 'active' ? 'Suspender' : 'Reactivar'}</Button>{String(c[4]) === 'shared-registry' && <Button size="sm" variant="secondary" disabled={saving} onClick={() => void migrateCondo(c)}><RefreshCw className="mr-1 h-3 w-3"/>Migrar a base propia</Button>}{String(c[2]) === 'active' && <Button size="sm" disabled={saving} onClick={() => void enterSupport(String(c[0]))}>Entrar a gestionar</Button>}<Button size="sm" variant="destructive" disabled={saving} onClick={() => void deleteCondo(c)}>Eliminar</Button></div></div>)}{!data?.condos?.length && <p className="py-6 text-sm text-slate-400">Todavía no hay condominios registrados.</p>}</Card>}

          {section === 'plans' && <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
            <Card className="border-white/10 bg-[#171d28] p-5"><h2 className="mb-4 text-lg font-bold">Planes configurados</h2>{(data?.plans || []).map(p => <div key={String(p[0])} className="flex flex-wrap items-center justify-between gap-3 border-t border-white/5 py-4"><div><p className="font-bold">{String(p[1])}</p><p className="text-sm text-slate-400">{Number(p[2])} mes(es) · {money(p[3],String(p[4]))}</p></div><div className="flex items-center gap-3"><span className={'text-xs ' + (Number(p[5]) === 1 ? 'text-emerald-400' : 'text-slate-500')}>{Number(p[5]) === 1 ? 'Activo' : 'Inactivo'}</span><Button size="sm" variant="outline" onClick={() => void togglePlan(p)}>{Number(p[5]) === 1 ? 'Desactivar' : 'Activar'}</Button></div></div>)}{!data?.plans.length && <p className="text-sm text-slate-400">Aún no has creado planes.</p>}</Card>
            <Card className="h-fit border-white/10 bg-[#171d28] p-5"><h2 className="mb-4 text-lg font-bold">Crear plan</h2><form onSubmit={createPlan} className="space-y-3"><Input value={planName} onChange={e=>setPlanName(e.target.value)} placeholder="Nombre (ej. Plan mensual)" required maxLength={80}/><select value={planDuration} onChange={e=>setPlanDuration(e.target.value)} className="h-10 w-full rounded-full border border-white/10 bg-[#10141c] px-4 text-sm"><option value="1">Mensual</option><option value="3">Trimestral</option><option value="6">Semestral</option><option value="12">Anual</option></select><Input type="number" min="0" step="0.01" value={planPrice} onChange={e=>setPlanPrice(e.target.value)} placeholder="Precio" required/><select value={planCurrency} onChange={e=>setPlanCurrency(e.target.value)} className="h-10 w-full rounded-full border border-white/10 bg-[#10141c] px-4 text-sm"><option>USD</option><option>VES</option><option>EUR</option></select><Button type="submit" className="w-full" disabled={saving}><Plus className="mr-2 h-4 w-4"/>Guardar plan</Button></form></Card>
          </div>}

          {section === 'subscriptions' && <Card className="border-white/10 bg-[#171d28] p-5"><h2 className="mb-4 text-lg font-bold">Suscripciones y vencimientos</h2>{(data?.subscriptions || []).map(s => <div key={String(s[0])} className="grid gap-2 border-t border-white/5 py-4 md:grid-cols-[1.4fr_1fr_1fr_1fr_auto]"><div><p className="font-bold">{String(s[2] || s[1])}</p><p className="text-xs text-slate-500">{String(s[4] || 'Plan')}</p></div><div className="text-sm text-slate-300">Inicio: {date(s[6])}</div><div className="text-sm text-slate-300">Vence: {date(s[7])}</div><div><span className={'text-xs font-bold ' + (String(s[5]) === 'active' && new Date(String(s[7])) >= new Date() ? 'text-emerald-400' : 'text-amber-400')}>{String(s[5]) === 'active' && new Date(String(s[7])) < new Date() ? 'Vencida' : String(s[5])}</span><p className="text-sm">{money(s[8],String(s[9] || 'USD'))}</p></div>{String(s[5]) === 'active' && new Date(String(s[7])) >= new Date() && <Button size="sm" variant="destructive" disabled={saving} onClick={() => void cancelSubscription(s)}>Cancelar</Button>}</div>)}{!data?.subscriptions.length && <p className="text-sm text-slate-400">No hay suscripciones registradas. Se generan al confirmar un pago.</p>}</Card>}

          {section === 'payments' && <div className="space-y-4">
            <Card className="border-white/10 bg-[#171d28] p-5"><h2 className="mb-4 text-lg font-bold">Registrar pago confirmado</h2><form onSubmit={registerPayment} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              <select value={payCondo} onChange={e=>setPayCondo(e.target.value)} required className="h-10 rounded-full border border-white/10 bg-[#10141c] px-4 text-sm"><option value="">Seleccionar condominio</option>{activeCondos.map(c=><option key={String(c[0])} value={String(c[0])}>{String(c[1])}</option>)}</select>
              <select value={payPlan} onChange={e=>setPayPlan(e.target.value)} required className="h-10 rounded-full border border-white/10 bg-[#10141c] px-4 text-sm"><option value="">Seleccionar plan</option>{activePlans.map(p=><option key={String(p[0])} value={String(p[0])}>{String(p[1])} · {money(p[3],String(p[4]))}</option>)}</select>
              <Input type="number" min="0.01" step="0.01" value={payAmount} onChange={e=>setPayAmount(e.target.value)} placeholder="Monto recibido" required/>
              <select value={payMethod} onChange={e=>setPayMethod(e.target.value)} className="h-10 rounded-full border border-white/10 bg-[#10141c] px-4 text-sm"><option>Transferencia</option><option>Pago móvil</option><option>Efectivo</option><option>Zelle</option><option>Otro</option></select>
              <Input type="date" value={payDate} onChange={e=>setPayDate(e.target.value)} required/>
              <Input value={payReference} onChange={e=>setPayReference(e.target.value)} placeholder="Referencia (opcional)"/>
              <Input value={payNotes} onChange={e=>setPayNotes(e.target.value)} placeholder="Observaciones (opcional)" className="md:col-span-2"/>
              <Button type="submit" disabled={saving}><CreditCard className="mr-2 h-4 w-4"/>Confirmar pago y activar plan</Button>
            </form><p className="mt-3 text-xs text-amber-300/80">La confirmación registra el pago y crea la suscripción correspondiente. Verifica el comprobante antes de confirmar.</p></Card>
            <Card className="border-white/10 bg-[#171d28] p-5"><h2 className="mb-4 text-lg font-bold">Historial de pagos</h2>{(data?.payments || []).map(p=><div key={String(p[0])} className="grid gap-1 border-t border-white/5 py-3 md:grid-cols-[1.5fr_1fr_1fr_1fr]"><div><p className="font-semibold">{String(p[2] || p[1])}</p><p className="text-xs text-slate-500">{String(p[6])} · {String(p[7] || 'Sin referencia')}</p></div><p className="text-sm text-slate-300">{date(p[8])}</p><p className="text-sm text-slate-400">Confirmado por {String(p[9])}</p><p className="font-bold text-emerald-400">{money(p[4],String(p[5] || 'USD'))}</p></div>)}{!data?.payments.length && <p className="text-sm text-slate-400">No hay pagos registrados.</p>}</Card>
          </div>}

          {section === 'crm' && <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
            <Card className="border-white/10 bg-[#171d28] p-5"><h2 className="mb-4 text-lg font-bold">Contactos y oportunidades</h2>{(data?.contacts || []).map(c=><div key={String(c[0])} className="border-t border-white/5 py-4"><div className="flex flex-wrap justify-between gap-2"><p className="font-bold">{String(c[1])}</p><select aria-label={'Etapa de '+String(c[1])} value={String(c[5])} disabled={saving} onChange={e=>void updateContactStage(c,e.target.value)} className="h-9 rounded-full border border-white/10 bg-[#10141c] px-3 text-xs"><option value="lead">Prospecto</option><option value="contacted">Contactado</option><option value="proposal">Propuesta</option><option value="customer">Cliente</option><option value="lost">No concretado</option></select></div><p className="text-sm text-slate-400">{[c[3],c[2],c[4]].filter(Boolean).join(' · ')}</p>{Boolean(c[6]) && <p className="mt-1 text-xs text-slate-500">{String(c[6])}</p>}</div>)}{!data?.contacts.length && <p className="text-sm text-slate-400">Aún no hay contactos comerciales.</p>}</Card>
            <Card className="h-fit border-white/10 bg-[#171d28] p-5"><h2 className="mb-4 text-lg font-bold">Agregar contacto</h2><form onSubmit={createContact} className="space-y-3"><Input value={contactName} onChange={e=>setContactName(e.target.value)} placeholder="Nombre o empresa" required/><Input type="email" value={contactEmail} onChange={e=>setContactEmail(e.target.value)} placeholder="Correo"/><Input value={contactPhone} onChange={e=>setContactPhone(e.target.value)} placeholder="Teléfono"/><Input value={contactCompany} onChange={e=>setContactCompany(e.target.value)} placeholder="Organización"/><select value={contactStage} onChange={e=>setContactStage(e.target.value)} className="h-10 w-full rounded-full border border-white/10 bg-[#10141c] px-4 text-sm"><option value="lead">Prospecto</option><option value="contacted">Contactado</option><option value="proposal">Propuesta</option><option value="customer">Cliente</option><option value="lost">No concretado</option></select><Input value={contactNotes} onChange={e=>setContactNotes(e.target.value)} placeholder="Notas"/><Button type="submit" className="w-full" disabled={saving}><Plus className="mr-2 h-4 w-4"/>Guardar contacto</Button></form></Card>
          </div>}

          {section === 'audit' && <Card className="border-white/10 bg-[#171d28] p-5"><div className="mb-4 flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-lg font-bold">Registro interno de soporte</h2><p className="text-xs text-slate-400">Actividad visible únicamente para el Super Admin. Últimos 200 eventos.</p></div><Button variant="outline" onClick={() => void load()} disabled={loading}><RefreshCw className="mr-2 h-4 w-4"/>Actualizar</Button></div>{(data?.auditEvents || []).map((event, index) => <div key={String(event[0] || index)} className="grid gap-1 border-t border-white/5 py-3 md:grid-cols-[1.1fr_1fr_1.4fr_1fr]"><div><p className="text-sm font-semibold">{String(event[3] || 'Evento')}</p><p className="text-[11px] text-slate-500">{date(event[6])}</p></div><div className="text-xs text-slate-300">Condominio: {String(event[2] || '—')}</div><div className="text-xs text-slate-400">{String(event[4] || '—')} {event[5] ? '· '+String(event[5]) : ''}</div><div className="break-all text-[10px] text-slate-500">Super Admin: {String(event[1] || '—')}</div></div>)}{!data?.auditEvents?.length && <p className="text-sm text-slate-400">Todavía no hay eventos de auditoría.</p>}</Card>}

          {section === 'support' && <div className="space-y-4"><Card className="border-white/10 bg-[#171d28] p-5"><h2 className="mb-4 text-lg font-bold">Abrir caso de soporte</h2><form onSubmit={createTicket} className="grid gap-3 md:grid-cols-2"><select value={ticketCondo} onChange={e=>setTicketCondo(e.target.value)} className="h-10 rounded-full border border-white/10 bg-[#10141c] px-4 text-sm"><option value="">Consulta general (sin condominio)</option>{(data?.condos || []).map(co=><option key={String(co[0])} value={String(co[0])}>{String(co[1])}</option>)}</select><select value={ticketPriority} onChange={e=>setTicketPriority(e.target.value)} className="h-10 rounded-full border border-white/10 bg-[#10141c] px-4 text-sm"><option value="low">Baja</option><option value="normal">Normal</option><option value="high">Alta</option><option value="urgent">Urgente</option></select><Input value={ticketSubject} onChange={e=>setTicketSubject(e.target.value)} placeholder="Asunto del caso" required maxLength={160}/><Input value={ticketDescription} onChange={e=>setTicketDescription(e.target.value)} placeholder="Descripción detallada" required maxLength={4000} className="md:col-span-2"/><Button type="submit" disabled={saving}><Plus className="mr-2 h-4 w-4"/>Crear caso</Button></form></Card><Card className="border-white/10 bg-[#171d28] p-5"><div className="mb-4 flex items-center justify-between"><h2 className="text-lg font-bold">Centro de soporte</h2><Button onClick={() => setSection('condos')} variant="outline">Ir a condominios</Button></div><p className="mb-4 text-sm text-slate-400">Desde el directorio puedes abrir una sesión de soporte administrativo en cada comunidad. Las operaciones de soporte existentes mantienen su registro de auditoría.</p>{(data?.tickets || []).map(t=><div key={String(t[0])} className="border-t border-white/5 py-4"><div className="flex flex-wrap justify-between gap-2"><div><p className="font-bold">{String(t[2])}</p><p className="text-xs text-slate-500">{String(t[1] || 'Consulta general')} · {date(t[6])}</p></div><select aria-label={'Estado de '+String(t[2])} value={String(t[5])} disabled={saving} onChange={e=>void updateTicketStatus(t,e.target.value)} className="h-9 rounded-full border border-white/10 bg-[#10141c] px-3 text-xs"><option value="open">Abierto</option><option value="in_progress">En progreso</option><option value="resolved">Resuelto</option><option value="closed">Cerrado</option></select></div><p className="mt-2 text-xs text-amber-300">Prioridad: {String(t[4])}</p><p className="text-sm text-slate-400">{String(t[3])}</p></div>)}{!data?.tickets.length && <p className="text-sm text-slate-400">No hay casos de soporte registrados todavía.</p>}</Card></div>}
        </main>
      </div>
    </div>
  );
}
