'use client';

import { Check, ChevronDown, CircleAlert, Wrench } from 'lucide-react';
import type { Message } from '@/types/workspace';

type ToolStep = NonNullable<Message['toolSteps']>[number];

/** Displays only progress actually supplied by the server, never invented reasoning. */
export function ThinkingBlock({ active, thoughts = [] }: { active: boolean; thoughts?: string[] }) {
  return (
    <details className="kv-thinking-block" data-streaming-indicator={active ? 'true' : undefined}>
      <summary className="kv-thinking-summary">
        <span className={active ? 'kv-thinking-shimmer' : ''}>
          {active ? 'Thinking...' : 'Thought process'}
        </span>
        <ChevronDown aria-hidden="true" />
      </summary>
      {active && (
        <div className="kv-thinking-skeleton" aria-hidden="true">
          <span />
          <span />
        </div>
      )}
      <div className="kv-thinking-detail">
        {thoughts.length ? (
          <ol>
            {thoughts.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        ) : (
          <p>Progress details will appear here when available.</p>
        )}
      </div>
    </details>
  );
}

export function ToolTimeline({ steps, streaming }: { steps: ToolStep[]; streaming: boolean }) {
  return (
    <section className="kv-tool-timeline" aria-label="Tool activity">
      {steps.map((step) => {
        const status = step.status === 'running' && !streaming ? 'interrupted' : step.status;
        return (
          <details className="kv-tool-step" key={step.index}>
            <summary>
              <Wrench aria-hidden="true" />
              <span>{step.name}</span>
              <span className={`kv-tool-status is-${status}`}>
                {status === 'complete' ? (
                  <Check aria-hidden="true" />
                ) : status === 'error' || status === 'interrupted' ? (
                  <CircleAlert aria-hidden="true" />
                ) : null}
                {status === 'running'
                  ? 'Running'
                  : status === 'complete'
                    ? 'Done'
                    : status === 'error'
                      ? 'Failed'
                      : 'Interrupted'}
              </span>
              <ChevronDown aria-hidden="true" />
            </summary>
            <div className="kv-thinking-detail">
              <span>Arguments</span>
              <pre>{step.arguments || '{}'}</pre>
            </div>
          </details>
        );
      })}
    </section>
  );
}
