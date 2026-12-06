/**
 * Execution tracing.
 *
 * Emits typed lifecycle/progress events with timings and structured errors. There
 * is intentionally no free-text "reasoning" field anywhere: the trace describes
 * *what* happened (phase, provider, safe tool label, duration, error code) and
 * never *why the model thought so*.
 *
 * The sink is injectable so tests can assert on events and so a caller can stream
 * them to a response body without the runtime knowing about HTTP.
 */
import type {
  ExecutionEventBase,
  ExecutionLifecycleState,
  ExecutionProgressEvent,
  PluginErrorCode,
  ProviderId,
  StructuredPluginError,
} from '@/server/plugins/contracts';

export type ExecutionEventSink = (event: ExecutionProgressEvent) => void;

export class ExecutionTracer {
  private seq = 0;
  private readonly startedAt: number;
  private readonly events: ExecutionProgressEvent[] = [];

  constructor(
    readonly traceId: string,
    private sink?: ExecutionEventSink,
    private now: () => number = () => Date.now(),
  ) {
    this.startedAt = this.now();
  }

  get elapsedMs(): number {
    return this.now() - this.startedAt;
  }

  /** All events emitted so far, in order (bounded by the caller's plan size). */
  snapshot(): readonly ExecutionProgressEvent[] {
    return this.events;
  }

  private base(): ExecutionEventBase {
    return {
      seq: ++this.seq,
      at: new Date(this.now()).toISOString(),
      traceId: this.traceId,
    };
  }

  private emit(event: ExecutionProgressEvent): void {
    this.events.push(event);
    try {
      this.sink?.(event);
    } catch {
      // A misbehaving consumer must never break execution.
    }
  }

  lifecycle(state: ExecutionLifecycleState, durationMs?: number, message?: string): void {
    this.emit({
      ...this.base(),
      type: 'lifecycle',
      state,
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(message ? { message } : {}),
    });
  }

  discovery(input: {
    providerId: ProviderId;
    connectionId: string;
    toolCount?: number;
    fromCache?: boolean;
  }): void {
    this.emit({ ...this.base(), type: 'discovery', ...input });
  }

  selection(providerId: ProviderId | undefined, tools: readonly string[], considered: number): void {
    this.emit({
      ...this.base(),
      type: 'selection',
      ...(providerId ? { providerId } : {}),
      tools,
      considered,
    });
  }

  step(input: {
    phase: 'started' | 'succeeded' | 'failed' | 'skipped' | 'awaiting-approval';
    stepId: string;
    providerId: ProviderId;
    toolName: string;
    label: string;
    durationMs?: number;
    attempts?: number;
    error?: StructuredPluginError;
  }): void {
    this.emit({ ...this.base(), type: 'step', ...input });
  }

  verification(input: {
    findingsKept: number;
    findingsDropped: number;
    duplicatesRemoved: number;
    suspiciousFindings: number;
  }): void {
    this.emit({ ...this.base(), type: 'verification', ...input });
  }

  approval(requirement: import('@/server/plugins/contracts').ApprovalRequirementDto): void {
    this.emit({ ...this.base(), type: 'approval', requirement });
  }

  summary(input: {
    state: ExecutionLifecycleState;
    stepCount: number;
    succeeded: number;
    failed: number;
    skipped: number;
    errors: readonly StructuredPluginError[];
  }): void {
    this.emit({
      ...this.base(),
      type: 'summary',
      ...input,
      durationMs: this.elapsedMs,
    });
  }
}

/** A credential-free error object suitable for a trace. */
export function traceError(
  code: PluginErrorCode,
  message: string,
  extra: Omit<Partial<StructuredPluginError>, 'code' | 'message'> = {},
): StructuredPluginError {
  return { code, message, retryable: extra.retryable ?? false, ...extra };
}
