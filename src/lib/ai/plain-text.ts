export class PlainTextSanitizer {
  private pending = '';
  private inFence = false;
  private inMath = false;

  private rawJsonThoughtPrefixState: 'undecided' | 'active' | 'disabled' = 'undecided';
  private rawJsonThoughtProbe = '';

  constructor(private readonly options: { preserveMarkdownStructure?: boolean } = {}) {}

  push(chunk: string, final = false): string {
    if (this.rawJsonThoughtPrefixState === 'active') {
      return chunk;
    }
    if (this.rawJsonThoughtPrefixState === 'undecided') {
      const combined = this.rawJsonThoughtProbe + chunk;
      if (/^\s*\{\s*"thought"\s*:\s*"/.test(combined)) {
        this.rawJsonThoughtPrefixState = 'active';
        this.rawJsonThoughtProbe = '';
        return combined;
      }
      const trimmed = combined.trimStart();
      const maybeStillJsonThought =
        combined.length <= 48 &&
        (!trimmed ||
          (trimmed.startsWith('{') &&
            (() => {
              const rest = trimmed.slice(1).trimStart();
              if (!rest) return true;
              if (rest.length < '"thought"'.length) return '"thought"'.startsWith(rest);
              if (!rest.startsWith('"thought"')) return false;
              const afterKey = rest.slice('"thought"'.length).trimStart();
              if (!afterKey) return true;
              if (!afterKey.startsWith(':')) return false;
              const afterColon = afterKey.slice(1).trimStart();
              return !afterColon || afterColon.startsWith('"');
            })()));
      if (maybeStillJsonThought && !final) {
        this.rawJsonThoughtProbe = combined;
        return '';
      }
      this.rawJsonThoughtPrefixState = 'disabled';
      this.rawJsonThoughtProbe = '';
      this.pending += combined;
    } else {
      this.pending += chunk;
    }
    const output: string[] = [];
    let newline: number;
    while ((newline = this.pending.indexOf('\n')) >= 0) {
      const line = this.pending.slice(0, newline + 1);
      this.pending = this.pending.slice(newline + 1);
      output.push(this.cleanLine(line, true));
    }
    if (final && this.pending) {
      output.push(this.cleanLine(this.pending, false));
      this.pending = '';
    }
    return output.join('');
  }

  private cleanLine(line: string, hasNewline: boolean): string {
    const ending = hasNewline ? '\n' : '';
    const body = hasNewline ? line.slice(0, -1) : line;
    if (/^\s*```/.test(body)) {
      this.inFence = !this.inFence;
      return line;
    }
    if (this.inFence) return line;
    if (body.trim() === '$$') {
      this.inMath = !this.inMath;
      return '';
    }
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(body)) return ending;
    // Web Search reports need Markdown headings and list markers to survive
    // streaming. Keep just the structural prefix; the usual text and math
    // cleanup still applies to the content of each line.
    const prefix = this.options.preserveMarkdownStructure
      ? (/^(\s*(?:#{1,6}|[-*+])\s+)/.exec(body)?.[0] ?? '')
      : '';
    let text = (prefix ? body.slice(prefix.length) : body)
      .replace(/^(\s*)#+\s*/, '$1')
      .replace(/^(\s*)>\s?/, '$1')
      .replace(/^(\s*)[*-]\s+/, '$1');
    // Protect citations and markdown links/images while stripping emphasis markers.
    const protectedParts: string[] = [];
    text = text.replace(/!?\[[^\]]*\]\([^)]*\)|\[\d+\]/g, (match) => {
      const key = `\u0000${protectedParts.length}\u0000`;
      protectedParts.push(match);
      return key;
    });
    // Strip LaTeX math (outside code fences only, after link/citation protection).
    text = this.stripLatexBlocks(text);
    text = text.replace(/\*\*|__/g, '').replace(/(?<!\w)_|_(?!\w)|(?<!\d)\*(?!\d)|(?<!\d)\*(?=\s)|(?<=\s)\*(?!\d)/g, '').replace(/`/g, '');
    text = text.replace(/\u0000(\d+)\u0000/g, (_, index: string) => protectedParts[Number(index)] ?? '');
    return prefix + text + ending;
  }

  private stripLatexBlocks(text: string): string {
    if (this.inMath) {
      const closeIdx = text.indexOf('$$');
      if (closeIdx >= 0) {
        const mathPart = text.slice(0, closeIdx);
        const rest = text.slice(closeIdx + 2);
        this.inMath = false;
        return this.stripLatex(mathPart) + this.stripLatexBlocks(rest);
      }
      return this.stripLatex(text);
    }
    let result = text.replace(/\$\$([\s\S]*?)\$\$/g, (_, inner: string) => this.stripLatex(inner));
    const openIdx = result.indexOf('$$');
    if (openIdx >= 0) {
      const before = result.slice(0, openIdx);
      const after = result.slice(openIdx + 2);
      this.inMath = true;
      result = before + this.stripLatex(after);
    }
    result = result.replace(/\$([^$\n]+?)\$/g, (match, inner: string) => {
      if (/^\d\s/.test(inner)) return match;
      if (!/[\\^_=]/.test(inner)) return match;
      return this.stripLatex(inner);
    });
    // Any dollar sign left over is not part of a currency amount ($5, $20, 5$), so drop it.
    result = result.replace(/(?<![\d])\$(?![\d])/g, '');
    return result;
  }

  private stripLatex(text: string): string {
    let out = text;
    out = out.replace(/\\frac\s*\{([^}]*)\}\s*\{([^}]*)\}/g, '($1)/($2)');
    out = out.replace(/\\(sin|cos|tan|log|ln|sqrt)(?![a-zA-Z])/g, '$1');
    out = out.replace(/\\(?:cdot|times)(?![a-zA-Z])/g, '×');
    out = out.replace(/\\approx(?![a-zA-Z])/g, '≈');
    out = out.replace(/\\leq(?![a-zA-Z])/g, '<=');
    out = out.replace(/\\geq(?![a-zA-Z])/g, '>=');
    out = out.replace(/\\neq(?![a-zA-Z])/g, '!=');
    out = out.replace(/\\pi(?![a-zA-Z])/g, 'pi');
    out = out.replace(/\\lambda(?![a-zA-Z])/g, 'lambda');
    out = out.replace(/\\theta(?![a-zA-Z])/g, 'theta');
    out = out.replace(/\\alpha(?![a-zA-Z])/g, 'alpha');
    out = out.replace(/\\beta(?![a-zA-Z])/g, 'beta');
    out = out.replace(/\\gamma(?![a-zA-Z])/g, 'gamma');
    out = out.replace(/\\delta(?![a-zA-Z])/g, 'delta');
    out = out.replace(/\\mu(?![a-zA-Z])/g, 'mu');
    out = out.replace(/\\omega(?![a-zA-Z])/g, 'omega');
    out = out.replace(/\\Delta(?![a-zA-Z])/g, 'Delta');
    out = out.replace(/\^\{2\}/g, '²');
    out = out.replace(/\^\{3\}/g, '³');
    out = out.replace(/\^\{([^}]*)\}/g, '^$1');
    out = out.replace(/\^2/g, '²');
    out = out.replace(/\^3/g, '³');
    out = out.replace(/_\{([^}]*)\}/g, '$1');
    out = out.replace(/_([0-9]+)/g, '$1');
    out = out.replace(/_([A-Za-z])(?![A-Za-z0-9])/g, '$1');
    out = out.replace(/\\(?:left|right)(?![a-zA-Z])/g, '');
    out = out.replace(/\\[,\s;]/g, '');
    out = out.replace(/[{}]/g, '');
    out = out.replace(/\\[a-zA-Z]+/g, '');
    out = out.replace(/\\./g, '');
    out = out.replace(/\\/g, '');
    return out;
  }
}

export function sanitizePlainText(text: string): string {
  return new PlainTextSanitizer().push(text, true);
}
