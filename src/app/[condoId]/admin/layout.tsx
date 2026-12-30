'use client';

import {
    Home,
    Users,
    Settings,
    Landmark,
    Grid3X3,
    WalletCards,
    ClipboardList,
    Plus,
    Loader2,
    FileSearch,
    Receipt,
    BookCopy,
    Scale,
    Coins,
    Wallet
} from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { usePathname, useRouter, useParams } from 'next/navigation';
import { DashboardLayout, type NavItem } from '@/components/dashboard-layout';
import { useAuth } from '@/hooks/use-auth';
import { BottomNavBar, type BottomNavItem } from '@/components/bottom-nav-bar';
import Header from '@/components/Header';
import { Button } from '@/components/ui/button';

export default function AdminLayout({ children }: { children: ReactNode }) {
    const { ownerData, role, loading, user, activeCondoId } = useAuth();
    const pathname = usePathname() ?? '';
    const router = useRouter();
    const params = useParams();
    const condoId = params?.condoId as string;

    const adminNavItems: NavItem[] = [
        { href: `/${condoId}/admin/dashboard`, icon: Home, label: "Dashboard" },
        { href: `/${condoId}/admin/morosidad`, icon: WalletCards, label: "Morosidad" },
        { 
            href: "#",
            icon: Receipt,
            label: "Gestión de Pagos",
            items: [
                { href: `/${condoId}/admin/payments?tab=verify`, label: "Verificación de Pagos" },
                { href: `/${condoId}/admin/payments?tab=report`, label: "Reportar Pago Manual" },
                { href: `/${condoId}/admin/payments?tab=calculator`, label: "Calculadora" },
            ]
        },
        { 
            href: "#",
            icon: Grid3X3,
            label: "Utilidades",
            items: [
                { href: `/${condoId}/admin/accounts`, label: "Cuentas y Tesorería" },
                { href: `/${condoId}/admin/debts`, label: "Gestión de Deudas" },
                { href: `/${condoId}/admin/financial-balance`, label: "Balance Financiero" },
                { href: `/${condoId}/admin/extraordinary-fund`, label: "Fondo Extraordinario" },
                { href: `/${condoId}/admin/extraordinary-fund/manage`, label: "Gestionar Cuotas" },
                { href: `/${condoId}/admin/expense-support`, label: "Soportes de Gastos" },
                { href: `/${condoId}/admin/accounting`, label: "Contabilidad" },
                { href: `/${condoId}/admin/reports`, label: "Informes" },
                { href: `/${condoId}/admin/billboard`, label: "Cartelera" },
                { href: `/${condoId}/admin/surveys`, label: "Encuestas" },
                { href: `/${condoId}/admin/certificates`, label: "Constancias" },
                { href: `/${condoId}/admin/people`, label: "Personas" },
                { href: `/${condoId}/admin/settings`, label: "Config. General" },
                { href: `/${condoId}/admin/settings/sync`, label: "Sincronización" },
                { href: `/${condoId}/admin/validation`, label: "Validación de Datos" },
            ]
        },
    ];

    const adminBottomNavItems: BottomNavItem[] = [
      { href: `/${condoId}/admin/dashboard`, icon: Home, label: 'Inicio' },
      { href: `/${condoId}/admin/payments?tab=verify`, icon: Receipt, label: 'Pagos' },
      {
        href: '#',
        icon: Plus,
        label: 'Más',
        isCentral: true,
        subMenu: [
            { href: `/${condoId}/admin/accounts`, icon: Wallet, label: "Tesorería" },
            { href: `/${condoId}/admin/debts`, icon: WalletCards, label: "Deudas" },
            { href: `/${condoId}/admin/morosidad`, icon: ClipboardList, label: "Morosidad" },
            { href: `/${condoId}/admin/financial-balance`, icon: Scale, label: "Balance" },
            { href: `/${condoId}/admin/people`, icon: Users, label: "Personas" },
            { href: `/${condoId}/admin/settings`, icon: Settings, label: "Configuración" },
        ]
      },
      { href: `/${condoId}/admin/reports`, icon: FileSearch, label: 'Informes' },
      { href: `/${condoId}/admin/settings`, icon: Settings, label: 'Ajustes' },
    ];


    useEffect(() => {
        if (!loading) {
            if (!user) {
                router.replace('/login?role=admin');
                return;
            }

            const userRole = role?.toLowerCase();
            const isAdmin = userRole === 'admin' || userRole === 'super-admin';

            if (userRole === 'super-admin' && !activeCondoId) {
                router.replace('/super-admin/condominios');
                return;
            }

            if (!isAdmin) {
                console.warn("Acceso denegado: Usuario sin rol administrativo");
                router.replace('/welcome');
            }
        }
    }, [role, loading, user, router, activeCondoId]);
    
    const userRoleLower = role?.toLowerCase();
    // Acceso exclusivo para super-admin y admin.
    const authorized = userRoleLower === 'admin' || userRoleLower === 'super-admin';

    if (loading || !user || !authorized) {
        return (
            <div className="flex h-screen w-full flex-col items-center justify-center bg-background">
                <Loader2 className="h-10 w-10 animate-spin text-primary" />
                <p className="ml-2 mt-4 text-muted-foreground font-black text-[10px] uppercase tracking-[0.3em] italic">
                    EFAS CondoSys: Validando...
                </p>
            </div>
        );
    }

    return (
        <div className="flex flex-col min-h-screen bg-background">
            {userRoleLower === 'super-admin' && activeCondoId && (
                <div className="flex justify-end px-4 pt-2">
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                            const response = await fetch('/api/super-admin/support/context', { method: 'DELETE', credentials: 'same-origin' });
                            if (response.ok) {
                                localStorage.removeItem('activeCondoId');
                                localStorage.removeItem('workingCondoId');
                                window.location.assign('/super-admin/condominios');
                            }
                        }}
                    >
                        Volver al panel global
                    </Button>
                </div>
            )}
            <Header />

            <div className="flex flex-1 overflow-hidden">
                <DashboardLayout 
                    ownerData={ownerData} 
                    userRole={role} 
                    navItems={adminNavItems} 
                    mobileNavItems={adminNavItems}
                >
                    <div className="pb-24 sm:pb-8 px-4 sm:px-6 pt-6 bg-background min-h-full rounded-t-[2.5rem] sm:rounded-none">
                        {children}
                    </div>
                    
                    <BottomNavBar items={adminBottomNavItems} pathname={pathname} />
                </DashboardLayout>
            </div>
        </div>
    );
}
