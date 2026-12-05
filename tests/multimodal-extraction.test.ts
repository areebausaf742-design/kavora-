import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { MAX_EXTRACTED_TEXT_CHARS } from '@/features/attachments/contracts';
import { processAttachments } from '@/server/attachments/process';
import { readZipDirectory } from '@/server/attachments/zip';
import { attachmentPayload, buildDocx, buildPdf, buildPptx, buildXlsx, buildZip } from './helpers/fixtures';

describe('document extraction', () => {
  it('reads WordprocessingML paragraphs and keeps provenance', async () => {
    const bytes = buildDocx(['Kavora multimodal plan', 'Ship attachments to every user.']);
    const [result] = await processAttachments([attachmentPayload('plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes, 'document')]);
    expect(result?.content).toContain('Kavora multimodal plan');
    expect(result?.content).toContain('Ship attachments to every user.');
    expect(result?.provenance[0]?.label).toBe('Body');
    expect(result?.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('reads presentation slides in order with slide-level provenance', async () => {
    const bytes = buildPptx([
      { title: 'Multimodal', bullets: ['Photos up to 45 MB', 'Any document'] },
      { title: 'Vision', bullets: ['Evidence-first answers'] },
    ]);
    const [result] = await processAttachments([attachmentPayload('deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', bytes, 'presentation')]);
    expect(result?.slideCount).toBe(2);
    expect(result?.content).toContain('## Slide 1');
    expect(result?.content).toContain('Photos up to 45 MB');
    expect((result?.content ?? '').indexOf('## Slide 1')).toBeLessThan((result?.content ?? '').indexOf('## Slide 2'));
    expect(result?.provenance.map((item) => item.label)).toContain('Slide 2');
  });

  it('reads spreadsheet sheets, shared strings, and numbers', async () => {
    const bytes = buildXlsx([
      { name: 'Revenue', rows: [['Quarter', 'Revenue'], ['Q1', '1200'], ['Q2', '1800']] },
      { name: 'Notes', rows: [['Region', 'EMEA']] },
    ]);
    const [result] = await processAttachments([attachmentPayload('numbers.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes, 'spreadsheet')]);
    expect(result?.sheetNames).toEqual(['Revenue', 'Notes']);
    expect(result?.content).toContain('Quarter\tRevenue');
    expect(result?.content).toContain('Q1\t1200');
    expect(result?.content).toContain('## Sheet: Notes');
  });

  it('reads PDF page text with page provenance', async () => {
    const bytes = buildPdf(['Kavora PDF report', 'Total revenue was 4200.']);
    const [result] = await processAttachments([attachmentPayload('report.pdf', 'application/pdf', bytes, 'pdf')]);
    expect(result?.pageCount).toBe(1);
    expect(result?.content).toContain('Kavora PDF report');
    expect(result?.content).toContain('Total revenue was 4200.');
    expect(result?.provenance[0]?.label).toBe('Page 1');
  });

  it('lists ZIP entries and extracts readable text inside', async () => {
    const bytes = buildZip([
      { name: 'docs/readme.md', data: '# Inside the archive' },
      { name: 'data/table.csv', data: 'name,score\nAda,99' },
      { name: 'bin/blob.dat', data: Buffer.from([0, 1, 2, 3, 4, 5]) },
    ]);
    const [result] = await processAttachments([attachmentPayload('bundle.zip', 'application/zip', bytes, 'archive')]);
    expect(result?.entryCount).toBe(3);
    expect(result?.content).toContain('docs/readme.md');
    expect(result?.content).toContain('# Inside the archive');
    expect(result?.content).toContain('Ada,99');
  });

  it('rejects traversal entries at the ZIP boundary', () => {
    const bytes = buildZip([{ name: '../escape.txt', data: 'no' }]);
    expect(() => readZipDirectory(bytes)).toThrow(/unsafe path/i);
  });

  it('rejects content that does not match its extension', async () => {
    const pdf = buildPdf(['spoofed']);
    await expect(
      processAttachments([attachmentPayload('photo.png', 'image/png', pdf, 'image')]),
    ).rejects.toThrow(/does not match its file type/);
  });

  it('truncates very large text with an explicit marker', async () => {
    const bytes = Buffer.from('K'.repeat(MAX_EXTRACTED_TEXT_CHARS + 5_000));
    const [result] = await processAttachments([attachmentPayload('huge.txt', 'text/plain', bytes)]);
    expect(result?.truncated).toBe(true);
    expect(result?.content?.length).toBeLessThanOrEqual(MAX_EXTRACTED_TEXT_CHARS);
    expect(result?.content).toContain('[Truncated:');
  });
});

describe('vision normalization', () => {
  it('downscales large photos into provider-ready JPEG data without lossy recompression of the original file', async () => {
    const original = await sharp({
      create: { width: 2400, height: 1600, channels: 3, background: { r: 24, g: 120, b: 180 } },
    }).png().toBuffer();
    const [result] = await processAttachments([attachmentPayload('beach.png', 'image/png', original, 'image')]);
    expect(result?.imageDataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(result?.width).toBeLessThanOrEqual(1568);
    expect(result?.height).toBeLessThanOrEqual(1568);
    expect(result?.provenance[0]?.label).toContain('2400×1600');
    expect(result?.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
});
