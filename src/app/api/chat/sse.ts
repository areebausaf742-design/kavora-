/**
 * Server-sent-events writer for `/api/chat`.
 *
 * The route's public contract is three JSON lines per kind of content:
 *
 *   {"type":"reasoning","delta":"…"}   raw provider reasoning, as produced
 *   {"type":"answer","delta":"…"}      the visible answer, as produced
 *   {"type":"done"}                    the turn finished cleanly
 *   {"type":"error","message":"…"}     the turn failed (partial content kept)
 *
 * Every other engine event (progress steps, plugin tool activity, search state,
 * usage telemetry) keeps its existing structured frame and is forwarded verbatim
 * so connected-app and research UI keep working.
 *
 * Nothing is accumulated: each call writes one frame and returns, so a token is
 * in the network the moment it arrives from the provider.
 */

type Controller = ReadableStreamDefaultController<Uint8Array>;

/** An engine SSE frame, as parsed from `data: {…}`. */
export type EngineFrame = Record<string, unknown> & { type?: string };

/**
 * Parse one chunk of engine output into its JSON frames. Comments (`: ready`)
 * and malformed frames are dropped; the engine always writes whole frames.
 */
export function readEngineFrames(chunk: Uint8Array): EngineFrame[] {
  const text = new TextDecoder().decode(chunk);
  const frames: EngineFrame[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice('data:'.length).trimStart())
      .join('\n');
    if (!data) continue;
    try {
      const parsed: unknown = JSON.parse(data);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        frames.push(parsed as EngineFrame);
      }
    } catch {
      // A partial or non-JSON frame is not part of the contract.
    }
  }
  return frames;
}

export class SseWriter {
  private readonly controller: Controller;
  private readonly encoder: TextEncoder;
  private readonly isCancelled: () => boolean;
  private closed = false;
  /** True once the client can no longer receive frames (it disconnected). */
  failed = false;
  /** True once at least one answer character was written for this turn. */
  wroteAnswer = false;
  private reasoningOpen = false;

  constructor(controller: Controller, encoder: TextEncoder, isCancelled: () => boolean) {
    this.controller = controller;
    this.encoder = encoder;
    this.isCancelled = isCancelled;
  }

  /** Write exactly one frame; never throws into the stream loop. */
  private send(frame: Record<string, unknown>): void {
    if (this.closed || this.failed || this.isCancelled()) return;
    try {
      this.controller.enqueue(this.encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
    } catch {
      this.failed = true;
    }
  }

  /** First reasoning token: opens the client's thinking box. */
  reasoningStart(): void {
    this.reasoningOpen = true;
    this.send({ type: 'reasoning_start' });
  }

  reasoning(delta: string): void {
    this.send({ type: 'reasoning', delta });
  }

  reasoningEnd(): void {
    if (!this.reasoningOpen) return;
    this.reasoningOpen = false;
    this.send({ type: 'reasoning_end' });
  }

  answer(delta: string): void {
    if (!delta) return;
    this.wroteAnswer = true;
    // An answer that starts while reasoning is still open closes the box first,
    // so the client never renders both as live.
    if (this.reasoningOpen) this.reasoningEnd();
    this.send({ type: 'answer', delta });
  }

  /**
   * A typed failure. `code` is the existing machine-readable reason (timeouts,
   * provider auth/quota); the client keeps using it to pick its wording while
   * `message` is the human sentence the thinking box and retry card show.
   */
  error(message: string, code?: string): void {
    this.send({ type: 'error', message, ...(code ? { code } : {}) });
  }

  raw(frame: EngineFrame): void {
    this.send(frame);
  }

  finish(): void {
    // Reserved for future teardown hooks; the terminal frame is `done`.
  }

  done(): void {
    this.send({ type: 'done' });
    this.closed = true;
  }
}
