import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readZip } from '@/server/attachments/binary';
import { extractFile, verifyFileSignature } from '@/server/attachments/extract';
import { toAnthropicContent, toGeminiContent, toOpenAIContent } from '@/lib/ai/provider-content';

function zip(name: string, content: Buffer, method = 0): Buffer {
  const compressed = method === 8 ? deflateRawSync(content) : content;
  const fileName = Buffer.from(name);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(method, 8);
  header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(content.length, 22);
  header.writeUInt16LE(fileName.length, 26);
  const end = Buffer.alloc(4); end.writeUInt32LE(0x06054b50, 0);
  return Buffer.concat([header, fileName, compressed, end]);
}

describe('secure file extraction', () => {
  it('extracts text ZIP entries without executing them', () => {
    const result = extractFile('evidence.zip', 'archive', zip('notes.txt', Buffer.from('verified evidence')));
    expect(result.content).toContain('verified evidence');
    expect(result.references[0]?.label).toBe('notes.txt');
  });
  it('rejects traversal, excessive compression and malformed signatures', () => {
    expect(() => readZip(zip('../secret.txt', Buffer.from('x')))).toThrow(/Unsafe ZIP path/);
    const bombHeader = zip('bomb.txt', Buffer.alloc(10), 8); bombHeader.writeUInt32LE(10_000_000, 22);
    expect(() => readZip(bombHeader)).toThrow(/compression-ratio|expanded size/);
    expect(() => verifyFileSignature(Buffer.from('not pdf'), 'pdf')).toThrow(/do not match/);
  });
  it('extracts PDF text with page references and flags scanned PDFs', () => {
    const pdf = Buffer.from('%PDF-1.7 /Type /Page (Page one) Tj /Type /Page (Page two) Tj %%EOF', 'latin1');
    const result = extractFile('report.pdf', 'pdf', pdf);
    expect(result.content).toContain('[Page 1]'); expect(result.references).toHaveLength(2);
    const scanned = extractFile('scan.pdf', 'pdf', Buffer.from('%PDF-1.7 /Type /Page /XObject %%EOF', 'latin1'));
    expect(scanned.scanned).toBe(true); expect(scanned.warnings[0]).toMatch(/vision\/OCR/);
  });
  it('extracts PPTX slide text, images and slide references', () => {
    const pptx = zip('ppt/slides/slide1.xml', Buffer.from('<p:sld><a:t>Quarterly results</a:t></p:sld>'));
    const result = extractFile('deck.pptx', 'presentation', pptx);
    expect(result.content).toContain('[Slide 1]'); expect(result.content).toContain('Quarterly results');
  });
});

describe('provider-native multimodal payloads', () => {
  const parts = [{ type: 'text' as const, text: 'Evidence follows' }, { type: 'image' as const, mimeType: 'image/png', base64: 'YWJj' }, { type: 'document' as const, mimeType: 'application/pdf' as const, base64: 'cGRm', name: 'a.pdf' }];
  it('uses OpenAI input_image/input_file blocks', () => { expect(toOpenAIContent(parts).map((p) => p.type)).toEqual(['input_text','input_image','input_file']); });
  it('uses Anthropic base64 image/document sources', () => { expect(toAnthropicContent(parts).map((p) => p.type)).toEqual(['text','image','document']); });
  it('uses Gemini inlineData instead of textifying bytes', () => { const output = toGeminiContent(parts); expect(output[1]).toHaveProperty('inlineData.mimeType', 'image/png'); expect(output[2]).toHaveProperty('inlineData.mimeType', 'application/pdf'); });
});
