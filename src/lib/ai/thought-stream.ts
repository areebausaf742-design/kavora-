/**
 * Mandatory reasoning protocol for the `/api/chat` SSE stream.
 *
 * When the model reasons inside `<thought>…</thought>` tags the interceptor
 * rewrites the engine's `delta` frames so the UI can stream the reasoning
 * live: text inside the block becomes `thought_delta` frames, the closing tag
 * emits exactly one `thought_end`, and answer text after the block is renamed
 * to `text_delta`. Turns that never open a thought block pass through
 * byte-for-byte, so every existing consumer keeps the original contract.
 *
 * The raw tags never reach either output stream. Tags split across chunk or
 * frame boundaries are reassembled; a tag fragment the stream never completes
 * is rendered as literal text. The interceptor is pure (bytes in, bytes out,
 * no I/O) so it is trivially unit-testable.
 */

import { PlainTextSanitizer } from '@/lib/ai/plain-text';

export const THOUGHT_OPEN_TAG = '<thought>';
export const THOUGHT_CLOSE_TAG = '</thought>';

/**
 * Keeps the model's public reasoning transcript lossless and immediate while
 * retaining the existing plain-text cleanup for answer text. The engine's
 * line-oriented sanitizer otherwise holds a tokenless partial line such as
 * `Reading page one.` until a newline or the end of the turn, which leaves the
 * UI on its optimistic skeleton even though Gemini has already answered.
 */
export class ThoughtContentSanitizer {
  private readonly answerSanitizer: PlainTextSanitizer;
  private held = '';
  private inThought = false;

  constructor(options: { preserveMarkdownStructure?: boolean } = {}) {
    this.answerSanitizer = new PlainTextSanitizer(options);
  }

  push(chunk: string, final = false): string {
    const buffer = this.held + chunk;
    this.held = '';
    let out = '';
    let index = 0;

    while (index < buffer.length) {
      if (this.inThought) {
        const close = buffer.indexOf(THOUGHT_CLOSE_TAG, index);
        if (close === -1) {
          const fragment = tailFragment(buffer.slice(index), THOUGHT_CLOSE_TAG);
          const end = buffer.length - fragment.length;
          out += buffer.slice(index, end);
          this.held = fragment;
          break;
        }
        out += buffer.slice(index, close + THOUGHT_CLOSE_TAG.length);
        this.inThought = false;
        index = close + THOUGHT_CLOSE_TAG.length;
        continue;
      }

      const open = buffer.indexOf(THOUGHT_OPEN_TAG, index);
      if (open === -1) {
        const fragment = tailFragment(buffer.slice(index), THOUGHT_OPEN_TAG);
        const end = buffer.length - fragment.length;
        out += this.answerSanitizer.push(buffer.slice(index, end));
        this.held = fragment;
        break;
      }

      // Settle any buffered answer text before emitting the protocol tag so
      // sanitizer buffering can never reorder a preamble behind the thought.
      out += this.answerSanitizer.push(buffer.slice(index, open), true);
      out += THOUGHT_OPEN_TAG;
      this.inThought = true;
      index = open + THOUGHT_OPEN_TAG.length;
    }

    if (final) {
      if (this.held) {
        out += this.inThought
          ? this.held
          : this.answerSanitizer.push(this.held, true);
        this.held = '';
      }
      out += this.answerSanitizer.push('', true);
    }
    return out;
  }
}

/**
 * Added to the system prompt of every turn. Verbatim protocol the interceptor
 * depends on: the model must open every single response with a `<thought>`
 * block carrying its reasoning — no exceptions, not even for a greeting.
 */
export const THOUGHT_PROTOCOL_PROMPT =
  'You must ALWAYS begin your response with a <thought> block containing your reasoning, even for simple greetings like "hi" — every single response, with no exceptions. Inside the <thought> and </thought> tags, reason through the request: what the user is asking, the key considerations, checks and edge cases, and the approach for the answer. After the closing tag, provide your final answer.';

type ContentEventType = 'delta' | 'text_delta' | 'thought_delta';

type Segment =
  { kind: 'content'; type: ContentEventType; content: string } | { kind: 'event'; event: string };

/** Frame types whose arrival must not be reordered behind held-back content. */
const TERMINAL_FRAME_TYPES = new Set(['done', 'error', 'meta']);

/**
 * Longest suffix of `text` that is a proper prefix of `tag` — the fragment
 * that might still grow into the tag and must be held back.
 */
function tailFragment(text: string, tag: string): string {
  const max = Math.min(tag.length - 1, text.length);
  for (let size = max; size > 0; size -= 1) {
    if (text.endsWith(tag.slice(0, size))) return text.slice(text.length - size);
  }
  return '';
}

export class ThoughtStreamInterceptor {
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();
  /** Incomplete SSE frame text carried across pushes. */
  private frameBuffer = '';
  /** Undecided trailing tag fragment (`<tho`, `</th`, …) awaiting more content. */
  private held = '';
  private mode: 'text' | 'thought' = 'text';
  private sawThought = false;

  push(chunk: Uint8Array): Uint8Array {
    this.frameBuffer += this.decoder.decode(chunk, { stream: true });
    return this.encoder.encode(this.drain(false));
  }

  flush(): Uint8Array {
    this.frameBuffer += this.decoder.decode();
    let out = this.drain(true);
    out += this.flushPending();
    if (this.mode === 'thought') {
      out += frameText({ type: 'thought_end' });
      this.mode = 'text';
    }
    return this.encoder.encode(out);
  }

  private drain(final: boolean): string {
    this.frameBuffer = this.frameBuffer.replace(/\r\n/g, '\n');
    let out = '';
    let separator = this.frameBuffer.indexOf('\n\n');
    while (separator >= 0) {
      const frame = this.frameBuffer.slice(0, separator);
      this.frameBuffer = this.frameBuffer.slice(separator + 2);
      if (frame.trim()) out += this.transformFrame(frame);
      separator = this.frameBuffer.indexOf('\n\n');
    }
    if (final && this.frameBuffer.trim()) {
      out += this.transformFrame(this.frameBuffer);
      this.frameBuffer = '';
    }
    return out;
  }

  private transformFrame(frame: string): string {
    const dataLines = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice('data:'.length).replace(/^ /, ''));
    if (dataLines.length === 0) return `${frame}\n\n`;
    let event: unknown;
    try {
      event = JSON.parse(dataLines.join('\n'));
    } catch {
      return `${frame}\n\n`;
    }
    const record = event && typeof event === 'object' ? (event as Record<string, unknown>) : null;
    if (record && record.type === 'delta' && typeof record.content === 'string') {
      if (this.canPassThrough(record.content)) return `${frame}\n\n`;
      return this.processContent(record.content);
    }
    // Non-content frames keep their original bytes. Terminal/summary frames
    // must not be reordered behind held content and must never follow a
    // thought block that the model forgot to close, so settle both first;
    // other frames may pass through while a split tag is still being resolved.
    let settle = '';
    if (record && TERMINAL_FRAME_TYPES.has(String(record.type))) {
      settle = this.flushPending();
      if (this.mode === 'thought') {
        settle += frameText({ type: 'thought_end' });
        this.mode = 'text';
      }
    }
    return settle + `${frame}\n\n`;
  }

  /** A delta that needs no rewriting: no pending state, no tags, no rename. */
  private canPassThrough(content: string): boolean {
    return this.mode === 'text' && !this.sawThought && !this.held && !content.includes('<');
  }

  private textType(): ContentEventType {
    return this.sawThought ? 'text_delta' : 'delta';
  }

  private currentContentType(): ContentEventType {
    return this.mode === 'thought' ? 'thought_delta' : this.textType();
  }

  /** Settle only the undecided tag fragment as literal content. */
  private flushPending(): string {
    const content = this.held;
    this.held = '';
    return content ? frameText({ type: this.currentContentType(), content }) : '';
  }

  private processContent(content: string): string {
    const buf = this.held + content;
    this.held = '';
    const segments: Segment[] = [];
    const pushContent = (type: ContentEventType, text: string) => {
      if (!text) return;
      const last = segments.at(-1);
      if (last && last.kind === 'content' && last.type === type) last.content += text;
      else segments.push({ kind: 'content', type, content: text });
    };

    let index = 0;
    while (index < buf.length) {
      if (this.mode === 'thought') {
        const close = buf.indexOf(THOUGHT_CLOSE_TAG, index);
        if (close === -1) {
          const fragment = tailFragment(buf.slice(index), THOUGHT_CLOSE_TAG);
          pushContent('thought_delta', buf.slice(index, buf.length - fragment.length));
          this.held = fragment;
          index = buf.length;
          break;
        }
        pushContent('thought_delta', buf.slice(index, close));
        segments.push({ kind: 'event', event: 'thought_end' });
        this.mode = 'text';
        index = close + THOUGHT_CLOSE_TAG.length;
      } else {
        const open = buf.indexOf(THOUGHT_OPEN_TAG, index);
        if (open === -1) {
          const fragment = tailFragment(buf.slice(index), THOUGHT_OPEN_TAG);
          pushContent(this.textType(), buf.slice(index, buf.length - fragment.length));
          this.held = fragment;
          break;
        }
        pushContent(this.textType(), buf.slice(index, open));
        this.mode = 'thought';
        this.sawThought = true;
        index = open + THOUGHT_OPEN_TAG.length;
      }
    }

    // Hold only an ambiguous tag suffix; emit all available summary text now.
    return segments
      .map((segment) =>
        segment.kind === 'content'
          ? frameText({ type: segment.type, content: segment.content })
          : frameText({ type: segment.event }),
      )
      .join('');
  }
}

function frameText(event: Record<string, unknown>): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}
