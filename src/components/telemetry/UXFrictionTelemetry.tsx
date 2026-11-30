'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { startUXFrictionTelemetry, type UXFrictionCollector } from '@/lib/telemetry/ux-friction';

/** Invisible root-level listener; it renders no UI and never reads message text. */
export function UXFrictionTelemetry() {
  const pathname = usePathname();
  const collectorRef = useRef<UXFrictionCollector | null>(null);

  useEffect(() => {
    const collector = startUXFrictionTelemetry();
    collectorRef.current = collector;
    return () => {
      collector.stop();
      collectorRef.current = null;
    };
  }, []);

  useEffect(() => {
    collectorRef.current?.routeChanged(pathname);
  }, [pathname]);

  return null;
}
