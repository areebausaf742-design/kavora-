/**
 * Relevance-based tool selection.
 *
 * Never hands "every tool" to a model. Given the discovered registry views for
 * the owner and the intent analysis, produces a small, bounded, ranked candidate
 * list. Scoring uses only local signals:
 *
 *   capability match  (strongest)  — intent capability ∩ tool capability
 *   provider match               — intent provider hint
 *   description/token overlap    — cheap lexical relevance
 *   risk eligibility             — write/destructive tools only for mutation intents
 *   read-only preference         — ties break toward the least risky tool
 *
 * No model call is made here, so selection is deterministic, testable and free.
 */
import type {
  CapabilityId,
  PluginAdapterTool,
  PluginProviderDto,
  PluginToolRegistryView,
  ProviderId,
} from '@/server/plugins/contracts';
import { isRiskEligible, type IntentAnalysis } from './intent';

/** Hard cap on candidates considered for one plan. */
export const MAX_CANDIDATES = 8;
/** Hard cap on steps in one plan. */
export const MAX_PLAN_STEPS = 6;

const RISK_WEIGHT = { read: 0.12, write: 0.06, destructive: 0 } as const;

export interface SelectionCandidate {
  providerId: ProviderId;
  connectionId: string;
  tool: PluginAdapterTool;
  score: number;
  /** Capabilities that caused the match. */
  matchedCapabilities: readonly CapabilityId[];
  reasons: readonly string[];
}

export interface SelectorInput {
  intent: IntentAnalysis;
  views: readonly PluginToolRegistryView[];
  providers: readonly PluginProviderDto[];
  /** Providers explicitly pinned by the user for this turn. */
  pinnedProviders?: readonly ProviderId[];
  maxCandidates?: number;
}

export interface SelectorResult {
  candidates: readonly SelectionCandidate[];
  /** Number of tools considered before ranking. */
  considered: number;
  /** Providers that were considered but had no eligible tool. */
  skippedProviders: readonly ProviderId[];
}

function tokenSet(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .filter((token) => token.length > 2),
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  let count = 0;
  for (const token of a) if (b.has(token)) count++;
  return count;
}

/**
 * Score and rank tools. Providers pinned by the user are boosted but not
 * exclusive; a pinned provider with no eligible tool is reported, not silently
 * substituted with a different provider.
 */
export function selectTools(input: SelectorInput): SelectorResult {
  const maxCandidates = Math.min(input.maxCandidates ?? MAX_CANDIDATES, MAX_CANDIDATES);
  const intentCapabilities = new Set(input.intent.capabilities);
  const intentTerms = new Set(input.intent.terms);
  const pinned = new Set(input.pinnedProviders ?? []);
  const providerById = new Map(input.providers.map((provider) => [provider.providerId, provider]));
  const providerHintRank = new Map(input.intent.providerHints.map((id, index) => [id, index]));

  const candidates: SelectionCandidate[] = [];
  const skippedProviders: ProviderId[] = [];
  let considered = 0;

  for (const view of input.views) {
    const providerId = view.provider.providerId;
    if (pinned.size > 0 && !pinned.has(providerId)) continue;
    const provider = providerById.get(providerId) ?? view.provider;
    const eligible = view.tools.filter((tool) =>
      isRiskEligible(tool.riskClass, input.intent),
    );
    if (eligible.length === 0) {
      skippedProviders.push(providerId);
      continue;
    }

    for (const tool of eligible) {
      considered++;
      const matchedCapabilities = tool.capabilities.filter((capability) =>
        intentCapabilities.has(capability),
      );

      let score = 0;
      const reasons: string[] = [];

      if (matchedCapabilities.length > 0) {
        score += 2.4 * matchedCapabilities.length;
        reasons.push(`capability:${matchedCapabilities.join(',')}`);
      }

      const hintRank = providerHintRank.get(providerId);
      if (hintRank !== undefined) {
        score += Math.max(0, 1.2 - hintRank * 0.15);
        reasons.push('provider-hint');
      }
      if (pinned.has(providerId)) {
        score += 1.5;
        reasons.push('pinned');
      }

      const toolText = tokenSet(`${tool.toolName} ${tool.label} ${tool.description}`);
      const lexical = overlap(toolText, intentTerms);
      if (lexical > 0) {
        score += Math.min(1.2, lexical * 0.2);
        reasons.push(`terms:${lexical}`);
      }
      // Provider capability coverage is a weak signal that the provider can
      // plausibly answer this class of question at all.
      if (provider.capabilities.some((capability) => intentCapabilities.has(capability))) {
        score += 0.15;
        reasons.push('provider-capability');
      }

      score += RISK_WEIGHT[tool.riskClass];

      // Tools with no signal at all are noise: they would waste a model slot and
      // risk executing an unrelated call.
      const hasSignal =
        matchedCapabilities.length > 0 || lexical > 0 || hintRank !== undefined || pinned.has(providerId);
      if (!hasSignal || score <= 0) continue;

      candidates.push({
        providerId,
        connectionId: view.connectionId,
        tool,
        score: Number(score.toFixed(4)),
        matchedCapabilities,
        reasons,
      });
    }
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.providerId.localeCompare(b.providerId) ||
      a.tool.toolName.localeCompare(b.tool.toolName),
  );

  return {
    candidates: candidates.slice(0, maxCandidates),
    considered,
    skippedProviders,
  };
}

/**
 * Ensure a candidate set can answer the dominant capability. If the intent's
 * strongest capability has no candidate, return it as unsatisfied so the router
 * can report `NO_MATCHING_TOOL` instead of planning an unrelated call.
 */
export function unsatisfiedCapabilities(
  intent: IntentAnalysis,
  candidates: readonly SelectionCandidate[],
): CapabilityId[] {
  const covered = new Set(candidates.flatMap((candidate) => candidate.matchedCapabilities));
  // Only the two strongest capabilities are required; the rest are optional
  // enrichment (a task usually needs one primary capability).
  return intent.capabilities.slice(0, 2).filter((capability) => !covered.has(capability));
}
