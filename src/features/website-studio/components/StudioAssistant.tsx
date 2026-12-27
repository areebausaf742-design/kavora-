'use client';

import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Send, Square } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { readStoredSession, sessionAuthorization } from '@/features/auth/supabase-session';
import {
  createStudioAiProposal,
  parseStudioAiUpdates,
  requestStudioAi,
  StudioAiError,
} from '../ai';
import type { StudioSelection, WebsiteProject } from '../types';
import { StudioDiff } from './StudioDiff';

interface StudioAssistantProps {
  project: WebsiteProject;
  selection: StudioSelection | null;
  activeFile: string;
  prompt: string;
  onPromptChange: (prompt: string) => void;
  onCommit: (project: WebsiteProject, label: string) => void;
}

type Proposal = NonNullable<ReturnType<typeof createStudioAiProposal>>;
interface AssistantMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
}

const quickPrompts = [
  { label: 'Refine the layout', prompt: 'Refine this website with a calmer editorial layout, a clear hierarchy, and a restrained neutral palette. Preserve its content and functionality.' },
  { label: 'Improve typography', prompt: 'Improve typography, spacing, and readability without changing the content or existing functionality.' },
  { label: 'Polish mobile', prompt: 'Improve the mobile layout, navigation, and touch targets while preserving the desktop design and functionality.' },
];

export function StudioAssistant({
  project,
  selection,
  activeFile,
  prompt,
  onPromptChange,
  onCommit,
}: StudioAssistantProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const projectRef = useRef(project);
  const messageId = useRef(0);

  useEffect(() => {
    projectRef.current = project;
  }, [project]);
  useEffect(() => () => controllerRef.current?.abort(), []);

  const addMessage = (role: AssistantMessage['role'], content: string) => {
    messageId.current += 1;
    const id = messageId.current;
    setMessages((current) => [...current.slice(-19), { id, role, content }]);
  };

  const run = async (requestedPrompt: string) => {
    const request = requestedPrompt.trim();
    if (!request || busy) return;
    const before = project;
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError('');
    setNotice('');
    onPromptChange(request);
    addMessage('user', request);
    try {
      const auth = readStoredSession() ? await sessionAuthorization() : { state: 'guest' as const, header: null };
      const response = await requestStudioAi({
        project: before,
        prompt: request,
        selection,
        activeFile,
        signal: controller.signal,
        authorization: auth.header ?? undefined,
      });
      const updates = parseStudioAiUpdates(response);
      const nextProposal = createStudioAiProposal(before, updates, response);
      if (!nextProposal) {
        throw new StudioAiError('The response did not contain explicit file updates. Your project is unchanged.', 'no_updates');
      }
      if (projectRef.current.id !== before.id || projectRef.current.updatedAt !== before.updatedAt) {
        throw new StudioAiError('The project changed while AI was working. Review the latest version before trying again.', 'stale_project');
      }
      setProposal(nextProposal);
      setReviewOpen(true);
      addMessage('assistant', `I prepared changes to ${nextProposal.changes.map((change) => change.path).join(', ')}. Review them before applying.`);
    } catch (cause) {
      if (controller.signal.aborted) {
        setNotice('Stopped. Your project is unchanged.');
        return;
      }
      const message = cause instanceof Error ? cause.message.slice(0, 280) : 'The AI request failed. Your project is unchanged.';
      setError(message);
      addMessage('assistant', message);
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setBusy(false);
      }
    }
  };

  const accept = () => {
    if (!proposal) return;
    if (projectRef.current.id !== proposal.before.id || projectRef.current.updatedAt !== proposal.before.updatedAt) {
      setError('The project changed after this preview was created. No changes were applied.');
      return;
    }
    onCommit(proposal.project, 'AI edit');
    setProposal(null);
    setReviewOpen(false);
    setNotice('AI changes applied. Undo is available.');
  };

  return (
    <div className="studio-assistant">
      <div className="studio-assistant-messages" aria-live="polite">
        {messages.length === 0 ? (
          <div className="studio-assistant-empty"><h2>Start with a brief</h2><p>Describe the audience, pages, and style. Review every change before applying it.</p></div>
        ) : messages.map((message) => (
          <div className={`studio-assistant-message studio-message-${message.role}`} key={message.id}>
            <span>{message.role === 'user' ? 'You' : 'Kavora'}</span>
            <p>{message.content}</p>
          </div>
        ))}
        {busy && <div className="studio-assistant-working"><LoaderCircle className="studio-spin" aria-hidden="true" /> Preparing a reviewable edit…</div>}
      </div>
      {proposal && !reviewOpen && (
        <button type="button" className="studio-proposal-row" onClick={() => setReviewOpen(true)}>
          <span><strong>Changes ready for review</strong><small>{proposal.changes.map((change) => change.path).join(', ')}</small></span>
          <span>Review</span>
        </button>
      )}
      {error && <p className="studio-field-error" role="alert">{error}</p>}
      {notice && <p className="studio-field-success" role="status">{notice}</p>}
      {messages.length === 0 && (
        <div className="studio-quick-prompts" aria-label="Suggested edits">
          {quickPrompts.map((item) => (
            <button type="button" key={item.label} onClick={() => { onPromptChange(item.prompt); document.getElementById('studio-ai-prompt')?.focus(); }} disabled={busy}>{item.label}</button>
          ))}
        </div>
      )}
      <form
        className="studio-ai-composer"
        onSubmit={(event) => { event.preventDefault(); void run(prompt); }}
      >
        <label htmlFor="studio-ai-prompt">What would you like to build?</label>
        <textarea
          id="studio-ai-prompt"
          value={prompt}
          onChange={(event) => onPromptChange(event.target.value)}
          placeholder="Describe a website, or an edit to this one…"
          rows={3}
          maxLength={4000}
          disabled={busy}
        />
        <div className="studio-ai-composer-footer">
          <span>{selection ? `Targeting ${selection.tag} · ${selection.id}` : 'Whole project context'}</span>
          {busy ? (
            <button type="button" className="studio-icon-button" aria-label="Stop AI edit" onClick={() => controllerRef.current?.abort()}><Square aria-hidden="true" /></button>
          ) : (
            <button type="submit" className="studio-button studio-button-primary" disabled={!prompt.trim()}><Send aria-hidden="true" /> Send</button>
          )}
        </div>
      </form>
      <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
        <DialogContent className="studio-dialog studio-review-dialog">
          <DialogHeader>
            <DialogTitle>Review AI changes</DialogTitle>
            <DialogDescription>Nothing has been applied yet. Your current project remains unchanged until you accept.</DialogDescription>
          </DialogHeader>
          {proposal && <StudioDiff before={proposal.before} after={proposal.project} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setProposal(null); setReviewOpen(false); }}>Discard</Button>
            <Button onClick={accept}>Apply changes</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
