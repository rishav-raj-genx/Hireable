'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

interface RouteFocusManagerProps {
  targetId?: string;
}

export function RouteFocusManager({ targetId = 'main-content' }: RouteFocusManagerProps) {
  const pathname = usePathname();
  const isInitialMount = useRef(true);

  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }
    document.getElementById(targetId)?.focus({ preventScroll: true });
  }, [pathname, targetId]);

  return null;
}
