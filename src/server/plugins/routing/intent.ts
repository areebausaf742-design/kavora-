/**
 * Intent analysis.
 *
 * Turns the latest user turn into a small set of capability requirements plus
 * search terms. Deliberately deterministic and local: no model call, no network,
 * no token spend. A model-assisted planner can be injected later, but it only
 * ever *proposes* — the same validator gates its output.
 *
 * The analysis is a hint, not an authority: it can select a bounded candidate
 * set, never grant a capability, and never bypass ownership, scope or approval.
 */
import type { CapabilityId, ProviderId } from '@/server/plugins/contracts';

/** Capability cues. A cue requires the whole phrase (word-boundary matched). */
const CAPABILITY_CUES: Readonly<Record<CapabilityId, readonly string[]>> = {
  'repo.read': [
    'repo',
    'repository',
    'repositories',
    'codebase',
    'source code',
    'branch',
    'commit',
    'file',
    'files',
    'inspect',
    'read the code',
    'audit',
  ],
  'repo.write': ['push', 'commit changes', 'update the file', 'write to the repo', 'patch the repo'],
  'code.search': [
    'find',
    'search',
    'grep',
    'locate',
    'where is',
    'identify',
    'problems',
    'bugs',
    'issues in the code',
    'vulnerabilities',
    'review',
  ],
  'issues.read': ['issue', 'issues', 'ticket', 'tickets', 'backlog', 'bug report'],
  'issues.write': ['create an issue', 'open an issue', 'file a bug', 'assign', 'close the issue'],
  'pull-request.read': ['pull request', 'pull requests', 'pr', 'prs', 'merge request', 'diff'],
  'pull-request.write': ['open a pull request', 'create a pr', 'raise a pr', 'merge the pr'],
  'db.read': ['database', 'table', 'tables', 'rows', 'query', 'schema', 'sql', 'supabase'],
  'db.write': ['insert', 'update the row', 'write to the database', 'seed the database'],
  'db.migrate': ['migration', 'migrations', 'migrate', 'alter table', 'drop table'],
  'deploy.read': ['deployment', 'deployments', 'deploy status', 'builds', 'vercel'],
  'deploy.write': ['deploy', 'redeploy', 'rollback', 'promote'],
  'docs.read': ['notion', 'doc', 'docs', 'wiki', 'page', 'workspace notes'],
  'docs.write': ['append to the page', 'update the doc', 'write documentation'],
  'design.read': ['figma', 'design', 'mockup', 'frame', 'component library'],
  'chat.post': ['slack', 'post a message', 'notify the channel', 'send to the channel'],
};

/** Provider cues reinforce a provider without granting capabilities. */
const PROVIDER_CUES: Readonly<Record<ProviderId, readonly string[]>> = {
  github: ['github', 'repo', 'repository', 'pull request', 'octocat'],
  supabase: ['supabase', 'postgres', 'rls', 'database', 'sql'],
  linear: ['linear', 'cycle', 'roadmap'],
  notion: ['notion', 'wiki', 'doc', 'docs'],
  vercel: ['vercel', 'deployment', 'production', 'rollback'],
  figma: ['figma', 'frame', 'mockup', 'design file'],
  slack: ['slack', 'channel', 'dm'],
  'generic-mcp': ['mcp server', 'mcp tool'],
};

/** Words that indicate the user wants a mutation. */
const MUTATION_CUES = [
  'create',
  'open',
  'add',
  'post',
  'send',
  'write',
  'update',
  'edit',
  'fix',
  'apply',
  'deploy',
  'push',
  'commit',
  'merge',
  'close',
  'assign',
  'delete',
  'remove',
  'drop',
  'migrate',
  'rollback',
  'revoke',
  'rotate',
];

/** Words that indicate destruction, which escalates the approval requirement. */
const DESTRUCTIVE_CUES = ['delete', 'remove', 'drop', 'truncate', 'destroy', 'migrate', 'revoke'];

/** Terms that carry no selection signal. */
const STOP_WORDS = new Set([
  'a','an','and','are','as','at','be','by','can','could','do','does','for','from','give','has','have','how','i','if','in','into','is','it','its','me','my','of','on','or','our','please','so','that','the','their','them','then','there','these','this','those','to','us','was','we','were','what','when','where','which','who','why','will','with','would','you','your','all','any','each','every','some','about','after','before','up','out','not','no','yes','just','also','more','most','important','main','key','top','look','check','inspect','find','identify','search','see','show','tell',
]);

export interface IntentAnalysis {
  /** Capabilities the request appears to need, ordered by strength. */
  capabilities: readonly CapabilityId[];
  /** Providers reinforced by the text, strongest first. */
  providerHints: readonly ProviderId[];
  /** True when the request asks for a change rather than an inspection. */
  wantsMutation: boolean;
  /** True when the request asks for something irreversible. */
  wantsDestructive: boolean;
  /** Salient terms used for tool-description scoring. */
  terms: readonly string[];
  /** Normalized text (lowercase, whitespace collapsed, length capped). */
  text: string;
}

const MAX_INTENT_CHARS = 4_000;

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_INTENT_CHARS);
}

function tokenize(text: string): string[] {
  return text
    .split(/[^a-z0-9_.-]+/)
    .map((token) => token.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

function containsPhrase(tokens: readonly string[], phrase: string): boolean {
  const needle = phrase.split(' ');
  if (needle.length === 1) return tokens.includes(needle[0]);
  for (let i = 0; i + needle.length <= tokens.length; i++) {
    let match = true;
    for (let j = 0; j < needle.length; j++) {
      if (tokens[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

/** Analyze the latest user turn. Pure and cheap; safe to call per request. */
export function analyzeIntent(userMessage: string): IntentAnalysis {
  const text = normalize(typeof userMessage === 'string' ? userMessage : '');
  const tokens = tokenize(text);

  const scored: { capability: CapabilityId; hits: number }[] = [];
  for (const [capability, cues] of Object.entries(CAPABILITY_CUES) as [
    CapabilityId,
    readonly string[],
  ][]) {
    let hits = 0;
    for (const cue of cues) if (containsPhrase(tokens, cue)) hits++;
    if (hits > 0) scored.push({ capability, hits });
  }
  scored.sort((a, b) => b.hits - a.hits || a.capability.localeCompare(b.capability));

  const providerScored: { provider: ProviderId; hits: number }[] = [];
  for (const [provider, cues] of Object.entries(PROVIDER_CUES) as [
    ProviderId,
    readonly string[],
  ][]) {
    let hits = 0;
    for (const cue of cues) if (containsPhrase(tokens, cue)) hits++;
    if (hits > 0) providerScored.push({ provider, hits });
  }
  providerScored.sort((a, b) => b.hits - a.hits || a.provider.localeCompare(b.provider));

  const wantsMutation = MUTATION_CUES.some((cue) => tokens.includes(cue));
  const wantsDestructive = DESTRUCTIVE_CUES.some((cue) => tokens.includes(cue));

  return {
    capabilities: scored.map((entry) => entry.capability),
    providerHints: providerScored.map((entry) => entry.provider),
    wantsMutation,
    wantsDestructive,
    terms: [...new Set(tokens)].slice(0, 40),
    text,
  };
}

/**
 * Whether a tool with this risk class is eligible given the intent. Read tools are
 * always eligible; write tools only for mutation intents; destructive tools only
 * for explicitly destructive intents. This keeps write/destructive tools from
 * being selected (and then failing on approval) for a plain question.
 */
export function isRiskEligible(
  riskClass: 'read' | 'write' | 'destructive',
  intent: IntentAnalysis,
): boolean {
  if (riskClass === 'read') return true;
  if (riskClass === 'write') return intent.wantsMutation;
  return intent.wantsDestructive;
}
