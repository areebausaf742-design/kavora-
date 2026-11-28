'use client';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { X, FileCode2 } from 'lucide-react';
import { Button, Dialog } from '@/components/ui';
import type { Artifact } from '@/types/workspace';
import { CodeBlock } from './CodeBlock';
const subscribeViewport = (notify: () => void) => {
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
};
const mobileSnapshot = () => window.innerWidth < 768;
export function WorkbenchPanel({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const mobile = useSyncExternalStore(subscribeViewport, mobileSnapshot, () => false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => previous?.focus();
  }, []);
  const panel = (
    <aside
      className="workbench"
      aria-label="Artifact Panel"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="workbench-header">
        <div>
          <span className="eyebrow">WORKBENCH</span>
          <h2>
            <FileCode2 />
            {artifact.title}
          </h2>
        </div>
        <Button ref={close} className="icon" aria-label="Close Artifact Panel" onClick={onClose}>
          <X />
        </Button>
      </header>
      <div className="workbench-content">
        <span className="badge">Read-only artifact</span>
        <CodeBlock artifact={artifact} />
        <p className="quiet">A little structure for your next big idea.</p>
      </div>
    </aside>
  );
  return mobile ? (
    <Dialog
      drawer
      contentClassName="artifact-dialog"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Artifact Panel"
    >
      {panel}
    </Dialog>
  ) : (
    panel
  );
}
