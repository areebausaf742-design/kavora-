import { describe, expect, it } from 'vitest';
import {
  branchConversation,
  buildFileQuestionContext,
  buildPersonalizedInstruction,
  buildResearchReport,
  classifyAsset,
  compareKavoraTiers,
  editMessage,
  normalizeProvenance,
  redactIntegration,
  regenerateFromMessage,
  renameConversation,
  searchConversations,
  validateMultimodalFile,
  validateWebhookUrl,
} from '@/features/pillars';

describe('seven pillars functional behavior', () => {
  const thread = {
    id: 'one',
    title: 'Launch research',
    messages: [
      { id: 'u1', role: 'user' as const, content: 'Find competitors' },
      { id: 'a1', role: 'assistant' as const, content: 'Here are three.' },
      { id: 'u2', role: 'user' as const, content: 'Compare pricing' },
    ],
  };

  it('searches, renames, branches, edits and regenerates conversations', () => {
    expect(searchConversations([thread], 'competitors pricing')).toHaveLength(1);
    expect(renameConversation(thread, '  Market map  ').title).toBe('Market map');
    expect(branchConversation(thread, 'a1', 'two').messages).toHaveLength(2);
    expect(editMessage(thread, 'u1', 'Find AI competitors').messages).toHaveLength(1);
    expect(regenerateFromMessage(thread, 'a1').messages).toHaveLength(1);
  });

  it('normalizes provenance and rejects unsafe source protocols', () => {
    expect(normalizeProvenance({ messageId: 'm1', title: 'Example', url: 'https://www.example.com/a' }).domain).toBe('example.com');
    expect(() => normalizeProvenance({ messageId: 'm1', title: 'Bad', url: 'file:///tmp/a' })).toThrow();
  });

  it('validates multimodal input and builds grounded file context', () => {
    expect(classifyAsset('application/pdf')).toBe('document');
    expect(classifyAsset('image/png')).toBe('image');
    expect(validateMultimodalFile({ name: 'brief.pdf', type: 'application/pdf', size: 10 }).ok).toBe(true);
    expect(buildFileQuestionContext([{ id: '1', name: 'brief.txt', mimeType: 'text/plain', size: 2, kind: 'document', extractedText: 'Revenue grew.' }], 'How much?')).toContain('Revenue grew.');
  });

  it('selects and compares healthy Kavora tiers without provider exposure', () => {
    const rows = compareKavoraTiers(
      { wantsResearch: true },
      { kavora: { available: true }, pro: { available: false }, light: { available: true } },
    );
    expect(rows.find((row) => row.recommended)?.tier).toBe('kavora');
    expect(JSON.stringify(rows)).not.toMatch(/openai|anthropic|gemini/i);
  });

  it('builds a source-backed research report with follow-up questions', () => {
    const report = buildResearchReport(
      'Kavora market',
      [{ text: 'Demand is growing.', sourceIndexes: [0], confidence: 0.9 }],
      [{ url: 'https://example.com/report', title: 'Report', domain: 'example.com' }],
    );
    expect(report.findings).toHaveLength(1);
    expect(report.followUps).toHaveLength(3);
  });

  it('applies personalization while respecting memory controls', () => {
    expect(buildPersonalizedInstruction({ memoryEnabled: false, customInstructions: 'Use British English.', responseStyle: 'concise' })).toContain('Do not use saved memory');
  });

  it('redacts integration credentials and rejects unsafe webhooks', () => {
    const safe = redactIntegration({ id: '1', provider: 'notion', label: 'Docs', enabled: true, config: { apiKey: 'secret', database: 'roadmap' } });
    expect(safe.config).toEqual({ database: 'roadmap' });
    expect(validateWebhookUrl('https://example.com/hook')).toBe('https://example.com/hook');
    expect(() => validateWebhookUrl('http://localhost/hook')).toThrow();
  });
});
