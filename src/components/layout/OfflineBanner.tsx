'use client';

import { useEffect, useState } from 'react';

export function OfflineBanner() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  return offline ? (
    <div
      role="status"
      className="border-b border-border/60 bg-surface/60 px-4 py-1 text-center text-xs text-muted-foreground"
    >
      You’re offline · Local workspace available
    </div>
  ) : null;
}
