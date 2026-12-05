export interface MarkdownFeatureSet {
  gfmTables: true;
  fencedCode: true;
  copyCode: true;
  citations: true;
  provenance: true;
  safeExternalLinks: true;
}

export const ANSWER_EXPERIENCE: MarkdownFeatureSet = {
  gfmTables: true,
  fencedCode: true,
  copyCode: true,
  citations: true,
  provenance: true,
  safeExternalLinks: true,
};

export type ProvenanceInput = {
  messageId: string;
  title: string;
  url: string;
  snippet?: string;
  quote?: string;
};

export function normalizeProvenance(input: ProvenanceInput) {
  const url = new URL(input.url);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Unsupported source URL protocol');
  return {
    message_id: input.messageId.trim(),
    title: input.title.trim().slice(0, 300),
    url: url.toString(),
    domain: url.hostname.replace(/^www\./, ''),
    snippet: input.snippet?.trim().slice(0, 2_000) || null,
    quote: input.quote?.trim().slice(0, 4_000) || null,
  };
}
