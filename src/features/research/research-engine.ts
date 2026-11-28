import { estimateMarkdownTokens, estimateTokens } from '@/lib/token-estimator';

export type ResearchDepth = 'fast' | 'deep';
export type ResearchSourceKind = 'reference' | 'synthesis';

export const MAX_RESEARCH_QUERY_LENGTH = 12_000;
export const MAX_RESEARCH_SOURCES = 12;
export const MAX_RESEARCH_SOURCE_TITLE_LENGTH = 180;
export const MAX_RESEARCH_SOURCE_CONTENT_LENGTH = 16_000;
export const MAX_RESEARCH_SOURCE_URL_LENGTH = 2_048;

export interface ResearchSourceInput {
  title: string;
  content: string;
  url?: string;
}

export interface ResearchRequest {
  query: string;
  depth: ResearchDepth;
  sources?: ResearchSourceInput[];
}

export interface ResearchSubQuery {
  id: string;
  label: string;
  question: string;
  rationale: string;
  sourceIds: string[];
  citationIndexes: number[];
  analysisNote: string;
}

export interface ResearchSource {
  id: string;
  citationIndex: number;
  citationMarker: string;
  title: string;
  content: string;
  snippet: string;
  url?: string;
  kind: ResearchSourceKind;
  provenanceLabel: string;
  verificationNote: string;
  relevanceScore: number;
  credibilityScore: number;
  relatedSubQueryIds: string[];
}

export interface ResearchFinding {
  id: string;
  title: string;
  detail: string;
  citationIndexes: number[];
  signalLabel: string;
}

export interface ResearchRecommendation {
  id: string;
  title: string;
  detail: string;
  citationIndexes: number[];
}

export interface ResearchReport {
  title: string;
  executiveSummary: string;
  keyFindings: ResearchFinding[];
  recommendations: ResearchRecommendation[];
  limitations: string[];
  markdown: string;
}

export interface ResearchMetrics {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  latencyMs: number;
}

export interface ResearchResult {
  query: string;
  depth: ResearchDepth;
  subQueries: ResearchSubQuery[];
  sources: ResearchSource[];
  report: ResearchReport;
  reportMarkdown: string;
  metrics: ResearchMetrics;
}

export type ResearchValidationResult =
  | { success: true; data: ResearchRequest }
  | { success: false; errors: string[] };

interface CitationIndex<T> {
  source: T;
  index: number;
  marker: string;
}

type DraftSource = Omit<ResearchSource, 'citationIndex' | 'citationMarker'>;

const STOP_WORDS = new Set([
  'about',
  'across',
  'after',
  'also',
  'among',
  'and',
  'are',
  'but',
  'can',
  'could',
  'does',
  'from',
  'have',
  'into',
  'its',
  'more',
  'most',
  'not',
  'our',
  'should',
  'some',
  'than',
  'that',
  'the',
  'their',
  'then',
  'these',
  'this',
  'those',
  'through',
  'what',
  'when',
  'where',
  'which',
  'while',
  'with',
  'would',
]);

const TECHNICAL_TERMS =
  /\b(architecture|api|application|backend|database|deployment|distributed|engineering|infrastructure|platform|protocol|reliability|security|software|system|technical|technology|typescript|workload)\b/i;
const MARKET_TERMS =
  /\b(adoption|buyer|buyers|competitor|customer|demand|go-to-market|growth|market|pricing|product-market|revenue|segment|strategy|willingness to pay)\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function safeDisplayText(value: string): string {
  return cleanText(value).replace(/\[(\d+)\]/g, '［$1］');
}

function markdownText(value: string): string {
  return cleanText(value)
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\*/g, '\\*')
    .replace(/_/g, '\\_')
    .replace(/\|/g, '\\|');
}

function markdownCell(value: string): string {
  return markdownText(value).replace(/\n/g, ' ').trim();
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function extractTerms(value: string): string[] {
  const terms = value.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return [...new Set(terms.filter((term) => !STOP_WORDS.has(term)))];
}

function getResearchDomain(query: string): 'technical' | 'market' | 'general' {
  if (MARKET_TERMS.test(query)) return 'market';
  if (TECHNICAL_TERMS.test(query)) return 'technical';
  return 'general';
}

function querySubject(query: string): string {
  const subject = safeDisplayText(query).slice(0, 280).trim();
  return subject || 'the stated research question';
}

export function decomposeResearchQuery(query: string): ResearchSubQuery[] {
  const subject = querySubject(query);
  const domain = getResearchDomain(query);
  let plan: Array<Pick<ResearchSubQuery, 'id' | 'label' | 'question' | 'rationale'>>;

  if (domain === 'technical') {
    plan = [
      {
        id: 'scope',
        label: 'Workload and constraints',
        question: `What workload, users, operating conditions, and success measures define ${subject}?`,
        rationale: 'Establish a measurable baseline before choosing a design.',
      },
      {
        id: 'architecture',
        label: 'Architecture and interfaces',
        question: `Which components, data boundaries, and deployment options best address ${subject}?`,
        rationale: 'Compare viable technical approaches and the boundaries they create.',
      },
      {
        id: 'tradeoffs',
        label: 'Risks and trade-offs',
        question: `Which reliability, security, performance, cost, and maintenance trade-offs matter most for ${subject}?`,
        rationale: 'Surface failure modes and costs that can change the preferred option.',
      },
      {
        id: 'validation',
        label: 'Validation and rollout',
        question: `What tests, measurements, and rollout gates would validate a decision about ${subject}?`,
        rationale: 'Turn the research into a reversible decision and measurable next step.',
      },
    ];
  } else if (domain === 'market') {
    plan = [
      {
        id: 'scope',
        label: 'Market scope and demand',
        question: `Which customer segments, use cases, and demand signals define ${subject}?`,
        rationale: 'Clarify the market boundary and the customer problem being measured.',
      },
      {
        id: 'landscape',
        label: 'Competitive landscape',
        question: `Which alternatives, competitors, pricing models, and differentiators shape ${subject}?`,
        rationale: 'Compare existing substitutes and where a differentiated position may exist.',
      },
      {
        id: 'tradeoffs',
        label: 'Adoption and business risks',
        question: `What adoption barriers, buying criteria, economics, and evidence gaps affect ${subject}?`,
        rationale: 'Test whether stated interest can translate into durable adoption and value.',
      },
      {
        id: 'validation',
        label: 'Strategic validation',
        question: `Which customer experiments and success metrics should guide a decision about ${subject}?`,
        rationale: 'Prioritize a low-cost test that can confirm or reject the strategic thesis.',
      },
    ];
  } else {
    plan = [
      {
        id: 'scope',
        label: 'Context and constraints',
        question: `What outcome, baseline, stakeholders, and constraints matter for ${subject}?`,
        rationale: 'Separate the decision objective from assumptions and surrounding context.',
      },
      {
        id: 'options',
        label: 'Options and mechanisms',
        question: `Which options and causal mechanisms could produce the outcome in ${subject}?`,
        rationale: 'Identify plausible approaches before comparing their consequences.',
      },
      {
        id: 'tradeoffs',
        label: 'Evidence and uncertainty',
        question: `What evidence, risks, trade-offs, and unknowns should be weighed for ${subject}?`,
        rationale: 'Distinguish supported conclusions from uncertainties that still need proof.',
      },
      {
        id: 'validation',
        label: 'Recommendation and proof',
        question: `What recommendation, experiment, and success measures would resolve ${subject}?`,
        rationale: 'Translate the evidence into a practical next action with a decision gate.',
      },
    ];
  }

  return plan.map((item) => ({
    ...item,
    sourceIds: [],
    citationIndexes: [],
    analysisNote: 'Evidence mapping will appear after the research pass.',
  }));
}

export function indexCitations<T>(sources: readonly T[]): CitationIndex<T>[] {
  return sources.map((source, position) => {
    const index = position + 1;
    return { source, index, marker: `[${index}]` };
  });
}

function normalizeSourceUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function sourceRelevance(query: string, title: string, content: string): number {
  const queryTerms = extractTerms(query).slice(0, 24);
  if (queryTerms.length === 0) return 35;

  const bodyTerms = new Set(extractTerms(`${title} ${content.slice(0, 8_000)}`));
  const titleTerms = new Set(extractTerms(title));
  const matched = queryTerms.filter((term) => bodyTerms.has(term)).length;
  const titleMatched = queryTerms.filter((term) => titleTerms.has(term)).length;
  const coverage = matched / queryTerms.length;
  return clampScore(22 + coverage * 62 + Math.min(titleMatched, 3) * 4);
}

function sourceCredibility(source: ResearchSourceInput): number {
  let score = 42;
  const normalizedUrl = normalizeSourceUrl(source.url);

  if (normalizedUrl) {
    score += 8;
    const hostname = new URL(normalizedUrl).hostname.toLocaleLowerCase();
    if (/(^|\.)(gov|edu|ac\.[a-z]{2})$/.test(hostname)) score += 18;
    else if (/^(docs?|research|developer|support)\./.test(hostname)) score += 10;
  }

  if (source.content.length >= 100) score += 8;
  if (source.content.length >= 900) score += 6;
  if (/\b(methodology|sample size|benchmark|dataset|survey|study|measured|cohort)\b/i.test(source.content)) {
    score += 8;
  }
  if (/\b(20\d{2})\b/.test(source.content)) score += 5;

  return Math.min(94, score);
}

function makeSnippet(content: string, maximumLength = 250): string {
  const normalized = safeDisplayText(content);
  if (normalized.length <= maximumLength) return normalized;
  return `${normalized.slice(0, maximumLength).trimEnd()}…`;
}

function buildDraftSources(
  query: string,
  depth: ResearchDepth,
  subQueries: ResearchSubQuery[],
  inputs: readonly ResearchSourceInput[],
): DraftSource[] {
  if (inputs.length === 0) {
    const content =
      'No user-supplied URLs or documents were attached. This internal note records the analytical frame only; it is not external evidence. Verify current facts before making a decision.';
    return [
      {
        id: 'kavora-synthesis-note',
        title: 'Kavora synthesis note',
        content,
        snippet: makeSnippet(content),
        kind: 'synthesis',
        provenanceLabel: 'Kavora synthesis',
        verificationNote: 'Internal framing only; no external source was supplied.',
        relevanceScore: 100,
        credibilityScore: 58,
        relatedSubQueryIds: subQueries.map((item) => item.id),
      },
    ];
  }

  return inputs.slice(0, MAX_RESEARCH_SOURCES).map((source, position) => {
    const title = safeDisplayText(source.title) || `Reference ${position + 1}`;
    const content = cleanText(source.content);
    const url = normalizeSourceUrl(source.url);
    const evidenceScores = subQueries.map((item) => ({
      id: item.id,
      score: sourceRelevance(item.question, title, content),
    }));
    const threshold = depth === 'deep' ? 25 : 34;
    const relatedSubQueryIds = evidenceScores
      .filter((item) => item.score >= threshold)
      .sort((left, right) => right.score - left.score)
      .map((item) => item.id);

    return {
      id: `reference-${position + 1}`,
      title,
      content,
      snippet: makeSnippet(content),
      ...(url ? { url } : {}),
      kind: 'reference',
      provenanceLabel: url ? 'User-provided URL and excerpt' : 'User-provided document',
      verificationNote: url
        ? 'URL supplied by the researcher; it was not fetched or independently checked.'
        : 'Document supplied by the researcher; its origin was not independently checked.',
      relevanceScore: sourceRelevance(query, title, content),
      credibilityScore: sourceCredibility({ title, content, url }),
      relatedSubQueryIds,
    };
  });
}

export function validateResearchRequest(payload: unknown): ResearchValidationResult {
  const errors: string[] = [];
  if (!isRecord(payload)) {
    return { success: false, errors: ['Request body must be a JSON object.'] };
  }

  let query = '';
  if (typeof payload.query !== 'string') {
    errors.push('Query must be a string.');
  } else {
    query = cleanText(payload.query);
    if (!query) errors.push('Query must not be empty.');
    if (payload.query.length > MAX_RESEARCH_QUERY_LENGTH) {
      errors.push(`Query must not exceed ${MAX_RESEARCH_QUERY_LENGTH} characters.`);
    }
  }

  const depth = payload.depth;
  if (depth !== 'fast' && depth !== 'deep') {
    errors.push('Depth must be either fast or deep.');
  }

  const sources: ResearchSourceInput[] = [];
  if (payload.sources !== undefined) {
    if (!Array.isArray(payload.sources)) {
      errors.push('Sources must be an array when provided.');
    } else if (payload.sources.length > MAX_RESEARCH_SOURCES) {
      errors.push(`At most ${MAX_RESEARCH_SOURCES} sources can be attached.`);
    } else {
      payload.sources.forEach((value, index) => {
        const path = `Source ${index + 1}`;
        if (!isRecord(value)) {
          errors.push(`${path} must be an object.`);
          return;
        }

        let title = '';
        let content = '';
        let url: string | undefined;
        let valid = true;

        if (typeof value.title !== 'string') {
          errors.push(`${path} title must be a string.`);
          valid = false;
        } else {
          title = cleanText(value.title);
          if (!title) {
            errors.push(`${path} title must not be empty.`);
            valid = false;
          }
          if (value.title.length > MAX_RESEARCH_SOURCE_TITLE_LENGTH) {
            errors.push(`${path} title is too long.`);
            valid = false;
          }
        }

        if (typeof value.content !== 'string') {
          errors.push(`${path} content must be a string.`);
          valid = false;
        } else {
          content = cleanText(value.content);
          if (!content) {
            errors.push(`${path} content must not be empty.`);
            valid = false;
          }
          if (value.content.length > MAX_RESEARCH_SOURCE_CONTENT_LENGTH) {
            errors.push(`${path} content is too long.`);
            valid = false;
          }
        }

        if (value.url !== undefined) {
          if (typeof value.url !== 'string') {
            errors.push(`${path} URL must be a string.`);
            valid = false;
          } else if (value.url.trim()) {
            if (value.url.length > MAX_RESEARCH_SOURCE_URL_LENGTH) {
              errors.push(`${path} URL is too long.`);
              valid = false;
            } else {
              const normalizedUrl = normalizeSourceUrl(value.url);
              if (!normalizedUrl) {
                errors.push(`${path} URL must use the HTTP or HTTPS protocol.`);
                valid = false;
              } else {
                url = normalizedUrl;
              }
            }
          }
        }

        if (valid) sources.push({ title, content, ...(url ? { url } : {}) });
      });
    }
  }

  if (errors.length > 0) return { success: false, errors };

  return {
    success: true,
    data: {
      query,
      depth: depth as ResearchDepth,
      ...(payload.sources !== undefined ? { sources } : {}),
    },
  };
}

function buildSubQueryTrace(
  subQueries: ResearchSubQuery[],
  sources: ResearchSource[],
  depth: ResearchDepth,
): ResearchSubQuery[] {
  const maxReferences = depth === 'deep' ? 4 : 2;
  return subQueries.map((subQuery) => {
    const ranked = [...sources]
      .map((source) => ({ source, score: sourceRelevance(subQuery.question, source.title, source.content) }))
      .sort((left, right) => right.score - left.score || left.source.citationIndex - right.source.citationIndex)
      .slice(0, maxReferences);
    const matched = ranked.filter(({ source }) => source.kind === 'reference');
    const cited = matched.length > 0 ? matched : ranked.slice(0, 1);
    const references = cited.map(({ source }) => source);

    return {
      ...subQuery,
      sourceIds: references.map((source) => source.id),
      citationIndexes: references.map((source) => source.citationIndex),
      analysisNote:
        matched.length > 0
          ? `${matched.length} supplied reference${matched.length === 1 ? '' : 's'} mapped to this line of inquiry; confirm context and recency before relying on them.`
          : 'No supplied reference mapped cleanly to this line of inquiry; validate it with current primary evidence.',
    };
  });
}

function sourceMarkers(sources: readonly ResearchSource[]): string {
  return sources.map((source) => source.citationMarker).join(' ');
}

function createFindings(sources: ResearchSource[]): ResearchFinding[] {
  const references = sources.filter((source) => source.kind === 'reference');
  const ranked = [...sources].sort(
    (left, right) => right.relevanceScore - left.relevanceScore || left.citationIndex - right.citationIndex,
  );
  const lead = ranked[0]!;
  const second = ranked[1];
  const leadMarker = lead.citationMarker;
  const evidenceNote =
    references.length === 0
      ? `No external evidence was attached. The four research passes establish a decision frame for the question, not an independently sourced factual conclusion. ${leadMarker}`
      : `The strongest supplied excerpt reads: “${lead.snippet}” ${leadMarker} Keep this statement in its source context and verify its date, method, and scope before treating it as a conclusion.`;

  const comparisonNote =
    references.length > 1 && second
      ? `The reference set also includes “${second.snippet}” ${sourceMarkers([lead, second])}. Compare definitions, time windows, and populations before treating the material as corroboration.`
      : references.length === 1
        ? `The brief has one supplied reference. It can frame a useful hypothesis, but it cannot establish independent corroboration on its own. ${leadMarker}`
        : `There is no source-level corroboration in the current brief. Add primary documents or current URLs before relying on factual claims. ${leadMarker}`;

  const qualityRefs = ranked.slice(0, Math.min(3, ranked.length));
  const qualityNote =
    references.length === 0
      ? `The relevance and credibility signals describe the internal synthesis note only. They do not represent a source review or external fact check. ${sourceMarkers(qualityRefs)}`
      : `Relevance and credibility scores are transparent heuristics over the supplied text and URL. They do not confirm author identity, publication quality, or recency. ${sourceMarkers(qualityRefs)}`;

  return [
    {
      id: 'evidence-base',
      title: references.length > 0 ? 'Evidence base' : 'Evidence boundary',
      detail: evidenceNote,
      citationIndexes: [lead.citationIndex],
      signalLabel: references.length > 0 ? `${lead.credibilityScore} source signal` : 'Internal synthesis only',
    },
    {
      id: 'cross-source-view',
      title: references.length > 1 ? 'Cross-source view' : 'Corroboration check',
      detail: comparisonNote,
      citationIndexes: references.length > 1 && second ? [lead.citationIndex, second.citationIndex] : [lead.citationIndex],
      signalLabel: references.length > 1 ? 'Compare definitions' : 'Needs corroboration',
    },
    {
      id: 'evidence-quality',
      title: 'Evidence quality and gaps',
      detail: qualityNote,
      citationIndexes: qualityRefs.map((source) => source.citationIndex),
      signalLabel: 'Heuristic score',
    },
  ];
}

function createRecommendations(
  domain: 'technical' | 'market' | 'general',
  sources: ResearchSource[],
): ResearchRecommendation[] {
  const ranked = [...sources].sort(
    (left, right) => right.relevanceScore - left.relevanceScore || left.citationIndex - right.citationIndex,
  );
  const primary = ranked[0]!;
  const secondary = ranked[1] ?? primary;
  const primaryCitations = [primary.citationIndex];
  const sharedCitations = [...new Set([primary.citationIndex, secondary.citationIndex])];

  if (domain === 'technical') {
    return [
      {
        id: 'architecture-path',
        title: 'Architecture path',
        detail: `Start from explicit workload, reliability, security, and ownership constraints. Keep boundaries modular, and introduce distributed components only when evidence shows a clear isolation or scaling need. ${sourceMarkers([primary])}`,
        citationIndexes: primaryCitations,
      },
      {
        id: 'technical-proof',
        title: 'Prove the critical trade-off',
        detail: `Build a small, measurable evaluation around the highest-risk interface or bottleneck. Compare latency, failure recovery, operating effort, and change ownership using the same workload. ${sourceMarkers([primary, secondary])}`,
        citationIndexes: sharedCitations,
      },
      {
        id: 'release-gate',
        title: 'Use a reversible rollout gate',
        detail: `Define success and rollback thresholds before rollout. Re-check access control, data boundaries, and operational ownership against the supplied evidence and current primary documentation. ${sourceMarkers([secondary])}`,
        citationIndexes: [secondary.citationIndex],
      },
    ];
  }

  if (domain === 'market') {
    return [
      {
        id: 'segment-focus',
        title: 'Focus the market thesis',
        detail: `Name the priority customer segment, the costly job to be done, and the current substitute before sizing the opportunity. Separate observed demand from stated interest. ${sourceMarkers([primary])}`,
        citationIndexes: primaryCitations,
      },
      {
        id: 'commercial-test',
        title: 'Test commercial pull',
        detail: `Run a bounded customer test that measures willingness to adopt or pay, switching friction, and time to value. Compare results across a clearly defined cohort. ${sourceMarkers([primary, secondary])}`,
        citationIndexes: sharedCitations,
      },
      {
        id: 'strategic-gate',
        title: 'Set a strategy gate',
        detail: `Validate competitor claims, price points, and market dates against current primary sources before committing spend. Expand only when the leading indicators and unit economics meet an agreed threshold. ${sourceMarkers([secondary])}`,
        citationIndexes: [secondary.citationIndex],
      },
    ];
  }

  return [
    {
      id: 'decision-frame',
      title: 'Make the decision frame explicit',
      detail: `Write down the target outcome, baseline, constraints, and decision owner. Use the supplied reference as a hypothesis source rather than assuming it covers every stakeholder or context. ${sourceMarkers([primary])}`,
      citationIndexes: primaryCitations,
    },
    {
      id: 'test-options',
      title: 'Test the highest-impact option',
      detail: `Choose a small experiment that distinguishes the leading options and measures the outcome that matters. Capture cost, failure modes, and unintended effects alongside the primary metric. ${sourceMarkers([primary, secondary])}`,
      citationIndexes: sharedCitations,
    },
    {
      id: 'decision-gate',
      title: 'Close evidence gaps before scaling',
      detail: `Verify source date, method, and scope; then define the threshold that would change the decision. Preserve a rollback path until the evidence is strong enough to expand. ${sourceMarkers([secondary])}`,
      citationIndexes: [secondary.citationIndex],
    },
  ];
}

function buildExecutiveSummary(
  query: string,
  depth: ResearchDepth,
  sourceCount: number,
  sources: ResearchSource[],
): string {
  const lead = [...sources].sort(
    (left, right) => right.relevanceScore - left.relevanceScore || left.citationIndex - right.citationIndex,
  )[0]!;
  const depthLabel = depth === 'deep' ? 'deep multi-hop' : 'fast scan';
  const evidenceLine =
    sourceCount > 0
      ? `It combines ${sourceCount} researcher-supplied reference${sourceCount === 1 ? '' : 's'}; URLs and document provenance were not independently checked.`
      : 'No researcher-supplied references were attached, so the result is an internal analytical frame rather than an externally evidenced conclusion.';
  return `${depthLabel[0]!.toLocaleUpperCase()}${depthLabel.slice(1)} brief on “${safeDisplayText(query)}”. ${evidenceLine} Four focused research passes map the decision, options, trade-offs, and validation path. Treat the scorecard as a prioritization aid, not a substitute for source review. ${lead.citationMarker}`;
}

function buildMarkdownReport(
  title: string,
  executiveSummary: string,
  subQueries: ResearchSubQuery[],
  findings: ResearchFinding[],
  recommendations: ResearchRecommendation[],
  sources: ResearchSource[],
  limitations: string[],
): string {
  const findingRows = findings
    .map((finding) => `| ${markdownCell(finding.title)} | ${markdownCell(finding.detail)} |`)
    .join('\n');
  const sourceRows = sources
    .map((source) => {
      const location = source.url ? ` · <${source.url}>` : '';
      return `- ${source.citationMarker} **${markdownText(source.title)}** — ${source.credibilityScore}/100 credibility signal · ${source.relevanceScore}/100 relevance${location}. ${markdownText(source.verificationNote)}`;
    })
    .join('\n');
  const questionRows = subQueries
    .map((item, position) => `${position + 1}. **${markdownText(item.label)}** — ${markdownText(item.question)} ${item.citationIndexes.map((index) => `[${index}]`).join(' ')}`)
    .join('\n');
  const recommendationSections = recommendations
    .map((item) => `### ${markdownText(item.title)}\n\n${markdownText(item.detail)}`)
    .join('\n\n');

  return [
    `# ${markdownText(title)}`,
    '',
    '## Executive briefing',
    '',
    markdownText(executiveSummary),
    '',
    '## Decomposition trace',
    '',
    questionRows,
    '',
    '## Key findings',
    '',
    '| Finding | Evidence and interpretation |',
    '| --- | --- |',
    findingRows,
    '',
    '## Architecture and strategic recommendations',
    '',
    recommendationSections,
    '',
    '## Sources and credibility signals',
    '',
    sourceRows,
    '',
    '## Evidence limitations',
    '',
    ...limitations.map((item) => `- ${markdownText(item)}`),
    '',
  ].join('\n');
}

export function synthesizeResearch(
  request: ResearchRequest,
  now: () => number = () => Date.now(),
): ResearchResult {
  const startedAt = now();
  const query = cleanText(request.query);
  const depth = request.depth;
  const userSources = request.sources ?? [];
  const subQueries = decomposeResearchQuery(query);
  const drafts = buildDraftSources(query, depth, subQueries, userSources);
  const sources: ResearchSource[] = indexCitations(drafts).map(({ source, index, marker }) => ({
    ...source,
    citationIndex: index,
    citationMarker: marker,
  }));
  const tracedSubQueries = buildSubQueryTrace(subQueries, sources, depth);
  const domain = getResearchDomain(query);
  const keyFindings = createFindings(sources);
  const recommendations = createRecommendations(domain, sources);
  const limitations =
    userSources.length > 0
      ? [
          'Reference URLs and document provenance are user supplied and were not fetched or independently verified.',
          'Relevance and credibility scores are deterministic heuristics based on visible title, URL, and excerpt signals.',
          'Confirm dates, methods, sample boundaries, and claims against current primary sources before making high-impact decisions.',
        ]
      : [
          'No external URLs or documents were supplied. The internal synthesis note is a planning aid, not external evidence.',
          'Research passes and recommendations are analytical prompts; validate factual claims with current primary sources.',
        ];
  const title = `Research brief: ${safeDisplayText(query).slice(0, 120)}`;
  const executiveSummary = buildExecutiveSummary(query, depth, userSources.length, sources);
  const markdown = buildMarkdownReport(
    title,
    executiveSummary,
    tracedSubQueries,
    keyFindings,
    recommendations,
    sources,
    limitations,
  );
  const promptText = [
    query,
    depth,
    ...tracedSubQueries.map((item) => `${item.label} ${item.question}`),
    ...userSources.map((source) => `${source.title} ${source.content}`),
  ].join('\n');
  const inputTokens = estimateTokens(promptText);
  const outputTokens = estimateMarkdownTokens(markdown);
  const latencyMs = Math.max(0, Math.round(now() - startedAt));
  const report: ResearchReport = {
    title,
    executiveSummary,
    keyFindings,
    recommendations,
    limitations,
    markdown,
  };

  return {
    query,
    depth,
    subQueries: tracedSubQueries,
    sources,
    report,
    reportMarkdown: markdown,
    metrics: {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      latencyMs,
    },
  };
}
