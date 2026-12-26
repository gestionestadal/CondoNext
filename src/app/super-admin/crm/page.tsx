'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, RefreshCw, CreditCard, CalendarClock, AlertTriangle, CheckCircle2, Clock3, Loader2, Settings2, PlusCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';

type Plan = { id:string; name:string; months:number; price:number; currency:string; active:boolean };
type Condo = { id:string; name:string; status:string };
type Payment = { id:string; condoId:string; planId:string; amount:number; currency:string; method:string; reference:string; notes:string; status:string; submittedAt:string; reviewedAt:string|null; reviewedByEmail?:string|null; reviewedBy?:string|null };
type Subscription = { id:string; condoId:string; condoName:string; planId:string; planName:string; startsAt:string; endsAt:string; status:string };
type SalesRequest = {id:string;condoName:string;contactName:string;email:string;phone:string;planId:string;message:string;status:string;createdAt:string};
type Dashboard = { plans:Plan[]; condos:Condo[]; payments:Payment[]; requests:SalesRequest[]; subscriptions:Subscription[]; stats:{active:number;expired:number;dueSoon:number;pendingPayments:number} };

const money = (amount:number,currency:string) => new Intl.NumberFormat('es-VE',{style:'currency',currency,maximumFractionDigits:2}).format(amount);
const date = (value:string) => new Date(value).toLocaleDateString('es-VE',{day:'2-digit',month:'short',year:'numeric'});

export default function CrmSaasPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [data,setData] = useState<Dashboard|null>(null);
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState('');
  const [section,setSection] = useState<'overview'|'payments'|'subscriptions'|'plans'|'requests'>('overview');
  const [payment,setPayment] = useState({condoId:'',planId:'mensual',amount:'',method:'Transferencia',reference:'',notes:''});
  const [prices,setPrices] = useState<Record<string,{price:string;currency:string;active:boolean}>>({});

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/super-admin/crm',{credentials:'same-origin',cache:'no-store'});
      const result = await response.json();
      if(!response.ok) throw new Error(result.error || 'No se pudo cargar el CRM.');
      setData(result);
      setPrices(Object.fromEntries(result.plans.map((p:Plan)=>[p.id,{price:String(p.price),currency:p.currency,active:p.active}])));
      setPayment(old=>({...old,condoId:old.condoId || result.condos[0]?.id || '',planId:old.planId || result.plans[0]?.id || 'mensual'}));
    } catch(error:any) {
      toast({variant:'destructive',title:'CRM no disponible',description:error.message});
    } finally { setLoading(false); }
  },[toast]);

  useEffect(()=>{void load();},[load]);

  const post = async (payload:Record<string,unknown>,key:string) => {
    setBusy(key);
    try {
      const response=await fetch('/api/super-admin/crm',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const result=await response.json();
      if(!response.ok) throw new Error(result.error || 'No se pudo completar la operación.');
      toast({title:'Operación completada',description:'La información quedó registrada.'});
      await load();
      return true;
    } catch(error:any) {
      toast({variant:'destructive',title:'No se pudo completar',description:error.message});
      return false;
    } finally { setBusy(''); }
  };

  if(loading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="h-9 w-9 animate-spin text-amber-500"/></div>;

  const stats=[
    {label:'Suscripciones vigentes',value:data?.stats.active||0,icon:CheckCircle2,tone:'text-emerald-500'},
    {label:'Planes vencidos',value:data?.stats.expired||0,icon:AlertTriangle,tone:'text-red-500'},
    {label:'Renovaciones en 30 días',value:data?.stats.dueSoon||0,icon:CalendarClock,tone:'text-amber-500'},
    {label:'Pagos por confirmar',value:data?.stats.pendingPayments||0,icon:Clock3,tone:'text-sky-500'}
  ];

  return <main className="mx-auto min-h-screen max-w-7xl p-4 font-montserrat md:p-8">
    <header className="mb-8 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
      <div>
        <button onClick={()=>router.push('/super-admin/condominios')} className="mb-4 inline-flex items-center gap-2 text-sm font-bold text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4"/> Volver a Superadmin</button>
        <p className="mb-2 text-xs font-black uppercase tracking-[.35em] text-amber-500">Administración comercial</p>
        <h1 className="text-4xl font-black uppercase tracking-tight md:text-5xl">CRM <span className="text-amber-500">SaaS</span></h1>
        <p className="mt-2 text-sm text-muted-foreground">Planes, pagos confirmados manualmente, renovaciones y vencimientos.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={()=>void load()}><RefreshCw className="mr-2 h-4 w-4"/>Actualizar</Button>
        <Button onClick={()=>router.push('/planes')} className="bg-amber-500 font-bold text-white hover:bg-amber-600">Ver página de venta</Button>
      </div>
    </header>

    <section className="mb-7 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {stats.map(item=><Card key={item.label} className="border-white/10 bg-card/60 p-5"><div className="flex items-center justify-between"><p className="text-xs font-bold text-muted-foreground">{item.label}</p><item.icon className={'h-5 w-5 '+item.tone}/></div><p className="mt-3 text-3xl font-black tabular-nums">{item.value}</p></Card>)}
    </section>

    <nav className="mb-6 flex flex-wrap gap-2">
      {([['overview','Resumen'],['requests','Solicitudes de venta'],['payments','Pagos'],['subscriptions','Suscripciones'],['plans','Planes y precios']] as const).map(([id,label])=><Button key={id} size="sm" variant={section===id?'default':'outline'} onClick={()=>setSection(id)}>{label}</Button>)}
    </nav>

    {section==='overview' && <div className="grid gap-5 lg:grid-cols-2">
      <Card className="border-white/10 p-5"><h2 className="mb-4 text-lg font-black">Pagos pendientes de confirmación</h2>
        {data?.payments.filter(p=>p.status==='pending').slice(0,6).map(p=><div key={p.id} className="flex flex-col gap-2 border-b border-white/10 py-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-bold">{data.condos.find(c=>c.id===p.condoId)?.name||p.condoId}</p><p className="text-xs text-muted-foreground">{p.method} · Ref. {p.reference} · {date(p.submittedAt)}</p><p className="text-sm font-black">{money(p.amount,p.currency)}</p></div><div className="flex gap-2"><Button size="sm" onClick={()=>void post({action:'review-payment',paymentId:p.id,decision:'confirm'},p.id)} disabled={!!busy}>Confirmar</Button><Button size="sm" variant="outline" onClick={()=>void post({action:'review-payment',paymentId:p.id,decision:'reject'},p.id)} disabled={!!busy}>Rechazar</Button></div></div>)}
        {!data?.payments.some(p=>p.status==='pending')&&<p className="py-8 text-center text-sm text-muted-foreground">No hay pagos pendientes.</p>}
        <Button variant="link" className="mt-2 px-0" onClick={()=>setSection('payments')}>Ver historial de pagos</Button>
      </Card>
      <Card className="border-white/10 p-5"><h2 className="mb-4 text-lg font-black">Renovaciones próximas</h2>
        {data?.subscriptions.filter(s=>s.status==='active'&&new Date(s.endsAt).getTime()<=Date.now()+30*86400000).slice(0,8).map(s=><div key={s.id} className="flex items-center justify-between border-b border-white/10 py-3"><div><p className="font-bold">{s.condoName}</p><p className="text-xs text-muted-foreground">{s.planName}</p></div><div className="text-right"><p className="text-sm font-bold">{date(s.endsAt)}</p><p className="text-xs text-amber-500">Por vencer</p></div></div>)}
        {!data?.subscriptions.some(s=>s.status==='active'&&new Date(s.endsAt).getTime()<=Date.now()+30*86400000)&&<p className="py-8 text-center text-sm text-muted-foreground">No hay renovaciones próximas.</p>}
        <Button variant="link" className="mt-2 px-0" onClick={()=>setSection('subscriptions')}>Ver suscripciones</Button>
      </Card>
    </div>}

    {section==='payments' && <Card className="mb-5 border-white/10 p-5">
      <h2 className="mb-4 flex items-center gap-2 text-lg font-black"><PlusCircle className="h-5 w-5 text-amber-500"/> Registrar pago recibido</h2>
      <p className="mb-4 text-xs text-muted-foreground">El pago queda pendiente hasta que un superadministrador lo confirme.</p>
      <div className="grid gap-3 md:grid-cols-3">
        <select className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={payment.condoId} onChange={e=>setPayment({...payment,condoId:e.target.value})}><option value="">Seleccionar condominio</option>{data?.condos.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={payment.planId} onChange={e=>setPayment({...payment,planId:e.target.value})}>{data?.plans.filter(p=>p.active).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <Input type="number" min="0.01" step="0.01" placeholder="Monto recibido" value={payment.amount} onChange={e=>setPayment({...payment,amount:e.target.value})}/>
        <Input placeholder="Método de pago" value={payment.method} onChange={e=>setPayment({...payment,method:e.target.value})}/>
        <Input placeholder="Número de referencia" value={payment.reference} onChange={e=>setPayment({...payment,reference:e.target.value})}/>
        <Input placeholder="Observaciones (opcional)" value={payment.notes} onChange={e=>setPayment({...payment,notes:e.target.value})}/>
      </div>
      <Button className="mt-4 bg-amber-500 font-bold text-white hover:bg-amber-600" disabled={!!busy||!payment.condoId||!payment.amount||!payment.method||!payment.reference} onClick={()=>void post({action:'record-payment',...payment,amount:Number(payment.amount)},'record')}><CreditCard className="mr-2 h-4 w-4"/>Registrar pago pendiente</Button>
      <div className="mt-8 overflow-x-auto"><h3 className="mb-3 font-black">Historial de pagos</h3><table className="w-full min-w-[760px] text-left text-sm"><thead><tr className="border-b border-white/10 text-xs text-muted-foreground"><th className="p-2">Condominio</th><th className="p-2">Plan</th><th className="p-2">Monto</th><th className="p-2">Referencia</th><th className="p-2">Estado</th><th className="p-2">Acción</th></tr></thead><tbody>{data?.payments.map(p=><tr key={p.id} className="border-b border-white/5"><td className="p-2">{data.condos.find(c=>c.id===p.condoId)?.name||p.condoId}</td><td className="p-2">{data.plans.find(x=>x.id===p.planId)?.name||p.planId}</td><td className="p-2">{money(p.amount,p.currency)}</td><td className="p-2">{p.reference}</td><td className="p-2"><span className={p.status==='confirmed'?'text-emerald-500':p.status==='rejected'?'text-red-500':'text-amber-500'}>{p.status==='confirmed'?'Confirmado':p.status==='rejected'?'Rechazado':'Pendiente'}</span>{p.reviewedAt&&<p className="mt-1 text-[10px] text-muted-foreground">{date(p.reviewedAt)} · {p.reviewedByEmail||p.reviewedBy||'Superadmin'}</p>}</td><td className="p-2">{p.status==='pending'&&<div className="flex gap-1"><Button size="sm" onClick={()=>void post({action:'review-payment',paymentId:p.id,decision:'confirm'},p.id)} disabled={!!busy}>Confirmar</Button><Button size="sm" variant="outline" onClick={()=>void post({action:'review-payment',paymentId:p.id,decision:'reject'},p.id)} disabled={!!busy}>Rechazar</Button></div>}</td></tr>)}</tbody></table></div>
    </Card>}


    {section==='requests' && <Card className="overflow-x-auto border-white/10 p-5"><h2 className="mb-4 text-lg font-black">Solicitudes recibidas desde la página de venta</h2><table className="w-full min-w-[850px] text-left text-sm"><thead><tr className="border-b border-white/10 text-xs text-muted-foreground"><th className="p-2">Condominio</th><th className="p-2">Contacto</th><th className="p-2">Correo / Teléfono</th><th className="p-2">Plan</th><th className="p-2">Estado</th><th className="p-2">Gestión</th></tr></thead><tbody>{data?.requests.map(r=><tr key={r.id} className="border-b border-white/5"><td className="p-2 font-bold">{r.condoName}<p className="text-xs font-normal text-muted-foreground">{date(r.createdAt)}</p></td><td className="p-2">{r.contactName}<p className="max-w-xs text-xs text-muted-foreground">{r.message}</p></td><td className="p-2">{r.email}<p className="text-xs text-muted-foreground">{r.phone||'—'}</p></td><td className="p-2">{data.plans.find(p=>p.id===r.planId)?.name||r.planId}</td><td className="p-2">{r.status==='pending'?'Pendiente':r.status==='contacted'?'Contactado':'Cerrado'}</td><td className="p-2"><select className="h-9 rounded-md border border-input bg-background px-2 text-xs" value={r.status} onChange={e=>void post({action:'update-request',requestId:r.id,status:e.target.value},r.id)}><option value="pending">Pendiente</option><option value="contacted">Contactado</option><option value="closed">Cerrado</option></select></td></tr>)}</tbody></table>{!data?.requests.length&&<p className="py-10 text-center text-sm text-muted-foreground">Todavía no hay solicitudes de venta.</p>}</Card>}

    {section==='subscriptions' && <Card className="overflow-x-auto border-white/10 p-5"><h2 className="mb-4 text-lg font-black">Control de suscripciones</h2><table className="w-full min-w-[700px] text-left text-sm"><thead><tr className="border-b border-white/10 text-xs text-muted-foreground"><th className="p-2">Condominio</th><th className="p-2">Plan</th><th className="p-2">Inicio</th><th className="p-2">Vencimiento</th><th className="p-2">Estado</th></tr></thead><tbody>{data?.subscriptions.map(s=><tr key={s.id} className="border-b border-white/5"><td className="p-2 font-bold">{s.condoName}</td><td className="p-2">{s.planName}</td><td className="p-2">{date(s.startsAt)}</td><td className="p-2">{date(s.endsAt)}</td><td className={'p-2 font-bold '+(s.status==='active'?'text-emerald-500':s.status==='scheduled'?'text-sky-500':'text-red-500')}>{s.status==='active'?'Vigente':s.status==='scheduled'?'Programada':'Vencido'}</td></tr>)}</tbody></table>{!data?.subscriptions.length&&<p className="py-10 text-center text-sm text-muted-foreground">Todavía no hay suscripciones registradas.</p>}</Card>}

    {section==='plans' && <div className="grid gap-4 md:grid-cols-2">{data?.plans.map(plan=>{const value=prices[plan.id]||{price:String(plan.price),currency:plan.currency,active:plan.active};return <Card key={plan.id} className="border-white/10 p-5"><div className="mb-4 flex items-center justify-between"><div><h2 className="text-xl font-black">{plan.name}</h2><p className="text-xs text-muted-foreground">{plan.months} {plan.months===1?'mes':'meses'}</p></div><Settings2 className="h-5 w-5 text-amber-500"/></div><label className="mb-1 block text-xs font-bold text-muted-foreground">Precio</label><div className="grid grid-cols-[1fr_100px] gap-2"><Input type="number" min="0" step="0.01" value={value.price} onChange={e=>setPrices(old=>({...old,[plan.id]:{...value,price:e.target.value}}))}/><select className="h-10 rounded-md border border-input bg-background px-2 text-sm" value={value.currency} onChange={e=>setPrices(old=>({...old,[plan.id]:{...value,currency:e.target.value}}))}><option value="USD">USD</option><option value="VES">VES</option></select></div><label className="mt-4 flex items-center gap-2 text-sm"><input type="checkbox" checked={value.active} onChange={e=>setPrices(old=>({...old,[plan.id]:{...value,active:e.target.checked}}))}/> Publicar en página de venta</label><Button className="mt-4 w-full" disabled={!!busy} onClick={()=>void post({action:'save-plan',planId:plan.id,price:Number(value.price),currency:value.currency,active:value.active},plan.id)}>Guardar plan</Button></Card>})}</div>}
    <p className="mt-8 text-xs text-muted-foreground">La confirmación de un pago crea la vigencia o extiende la fecha de vencimiento. Los datos y la base de cada condominio se conservan aunque su plan venza; este panel no suspende ni elimina condominios automáticamente.</p>
  </main>;
}
