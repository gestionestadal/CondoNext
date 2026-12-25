'use client';

import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Plus } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { LucideIcon } from 'lucide-react';

type SubMenuItem = {
  href: string;
  icon: LucideIcon;
  label: string;
};

export type BottomNavItem = {
  href: string;
  icon: React.ElementType;
  label: string;
  isCentral?: boolean;
  subMenu?: SubMenuItem[];
};

export function BottomNavBar({ items, pathname }: { items: BottomNavItem[]; pathname: string }) {
  const router = useRouter();

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 grid h-[4.25rem] grid-flow-col auto-cols-fr items-center border-t bg-card/95 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur-md shadow-[0_-4px_20px_rgba(0,0,0,0.25)] sm:hidden">
      {items.map((item) => {
        const basePath = item.href.split('?')[0];
        const isActive =
          item.href !== '#' &&
          (pathname === item.href || (basePath.length > 1 && pathname?.startsWith(basePath)));

        if (item.isCentral) {
          return (
            <div key={item.label} className="flex h-full min-w-0 flex-col items-center justify-end pb-1.5">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="default"
                    size="icon"
                    aria-label={item.label}
                    className="-mt-6 mb-0.5 flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-2 border-background shadow-lg shadow-primary/30"
                  >
                    <Plus className="h-6 w-6 stroke-[2.5px]" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="center" className="mb-2 w-56 max-h-[65vh] overflow-y-auto">
                  {item.subMenu?.map((subItem) => (
                    <DropdownMenuItem
                      key={subItem.href}
                      onClick={() => router.push(subItem.href)}
                      className="cursor-pointer gap-2 py-2.5 font-semibold"
                    >
                      <subItem.icon className="h-4 w-4 shrink-0 text-primary" />
                      <span>{subItem.label}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <span className="truncate text-[10px] font-bold leading-none text-muted-foreground">
                {item.label}
              </span>
            </div>
          );
        }

        return (
          <button
            type="button"
            key={item.href}
            onClick={() => router.push(item.href)}
            className={cn(
              'flex h-full min-w-0 flex-col items-center justify-center gap-1 rounded-md px-1 py-1.5 transition-colors',
              isActive ? 'text-primary' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <item.icon className="h-5 w-5 shrink-0" />
            <span className="w-full truncate text-center text-[10px] font-bold leading-none">
              {item.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
