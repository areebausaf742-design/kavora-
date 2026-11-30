export class PlainTextSanitizer {
  private pending = '';
  private inFence = false;

  push(chunk: string, final = false): string {
    this.pending += chunk;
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
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(body)) return ending;
    let text = body.replace(/^(\s*)#+\s*/, '$1').replace(/^(\s*)>\s?/, '$1').replace(/^(\s*)[*-]\s+/, '$1');
    // Protect citations and markdown links/images while stripping emphasis markers.
    const protectedParts: string[] = [];
    text = text.replace(/!?\[[^\]]*\]\([^)]*\)|\[\d+\]/g, (match) => {
      const key = `\u0000${protectedParts.length}\u0000`;
      protectedParts.push(match);
      return key;
    });
    text = text.replace(/\*\*|__/g, '').replace(/(?<!\w)_|_(?!\w)|(?<!\d)\*(?!\d)|(?<!\d)\*(?=\s)|(?<=\s)\*(?!\d)/g, '').replace(/`/g, '');
    text = text.replace(/\u0000(\d+)\u0000/g, (_, index: string) => protectedParts[Number(index)] ?? '');
    return text + ending;
  }
}

export function sanitizePlainText(text: string): string {
  return new PlainTextSanitizer().push(text, true);
}
