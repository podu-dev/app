'use client';

import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useState } from 'react';

type Override = { path: string; label: string } | null;
const Ctx = createContext<{ override: Override; set: (o: Override) => void } | null>(null);

export function CrumbProvider({ children }: { children: React.ReactNode }) {
  const [override, set] = useState<Override>(null);
  return <Ctx.Provider value={{ override, set }}>{children}</Ctx.Provider>;
}

export function useCrumbOverride(pathname: string): string | null {
  const ctx = useContext(Ctx);
  return ctx?.override && ctx.override.path === pathname ? ctx.override.label : null;
}

export function PageCrumb({ label }: { label: string }) {
  const ctx = useContext(Ctx);
  const pathname = usePathname() ?? '';
  const set = ctx?.set;
  useEffect(() => {
    if (!set) return;
    set({ path: pathname, label });
    return () => set(null);
  }, [set, pathname, label]);
  return null;
}
