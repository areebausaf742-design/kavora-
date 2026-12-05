'use client';

import { useEffect, useRef, useState } from 'react';
import { File, FileArchive, FileImage, FileText, Paperclip, X } from 'lucide-react';
import { toast } from 'sonner';
import { attachmentInputAccept, filesToAttachments } from '@/features/attachments/client';
import type { AttachmentPayload } from '@/features/attachments/contracts';

export function AttachmentTray({ attachments, onChange, disabled = false }: { attachments: AttachmentPayload[]; onChange: (attachments: AttachmentPayload[]) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const attachmentsRef = useRef(attachments);
  useEffect(() => { attachmentsRef.current = attachments; }, [attachments]);

  async function add(files: File[]) {
    try { onChange([...attachmentsRef.current, ...(await filesToAttachments(files))]); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Could not attach those files.'); }
  }

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'));
      if (files.length) { event.preventDefault(); void add(files); }
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, []);

  const Icon = ({ kind }: { kind: AttachmentPayload['kind'] }) => kind === 'image' ? <FileImage aria-hidden="true" /> : kind === 'archive' ? <FileArchive aria-hidden="true" /> : kind === 'text' ? <FileText aria-hidden="true" /> : <File aria-hidden="true" />;
  return <div className="contents">
    <input ref={input} type="file" hidden multiple accept={attachmentInputAccept} aria-label="Choose photos and files" onChange={(event) => { void add(Array.from(event.target.files ?? [])); event.currentTarget.value = ''; }} />
    <button type="button" aria-label="Attach photos and files" title="Attach photos and files" disabled={disabled} onClick={() => input.current?.click()} className="kv-composer-tool"><Paperclip aria-hidden="true" /></button>
    {attachments.length > 0 && <div aria-label="Attached files" className="flex max-w-full gap-2 overflow-x-auto px-1 py-2">{attachments.map((attachment) => <div key={attachment.id} className="flex min-w-0 max-w-56 items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"><span className="h-4 w-4 shrink-0"><Icon kind={attachment.kind} /></span><span className="truncate">{attachment.name}</span><button type="button" aria-label={`Remove ${attachment.name}`} onClick={() => onChange(attachments.filter((item) => item.id !== attachment.id))}><X className="h-4 w-4" aria-hidden="true" /></button></div>)}</div>}
    <div aria-hidden={!dragging} onDragEnter={(event) => { event.preventDefault(); setDragging(true); }} onDragOver={(event) => event.preventDefault()} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); void add(Array.from(event.dataTransfer.files)); }} className={dragging ? 'fixed inset-4 z-50 grid place-items-center rounded-3xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface)]/95 text-lg font-medium' : 'pointer-events-none fixed inset-0'}>{dragging ? 'Drop photos and files here' : null}</div>
  </div>;
}
