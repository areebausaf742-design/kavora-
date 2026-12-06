/**
 * Tool selection and routing: intent extraction, relevance ranking, rejection of
 * unknown tools/connections, ambiguity handling and plan bounding.
 */
import { describe, expect, it } from 'vitest';
import { analyzeIntent, isRiskEligible } from '@/server/plugins/routing/intent';
import { selectTools } from '@/server/plugins/routing/selector';
import { buildPlan } from '@/server/plugins/routing/planner';
import { routeRequest } from '@/server/plugins/routing/router';
import { extractResourceHints, bindResourceArgs } from '@/server/plugins/routing/resource';
import { PROVIDER_CATALOG } from '@/server/plugins/registry/registry';
import type { PluginProviderDto, PluginToolRegistryView } from '@/server/plugins/contracts';
import { OWNER_A, connection, githubTools, tool, schema } from './fixtures';

const providers: PluginProviderDto[] = PROVIDER_CATALOG.map((entry) => ({
  ...entry,
  adapterAvailable: true,
}));

function view(
  connectionId: string,
  tools = githubTools(),
  providerId: 'github' | 'supabase' = 'github',
): PluginToolRegistryView {
  return {
    provider: providers.find((provider) => provider.providerId === providerId)!,
    connectionId,
    tools,
    discoveredAt: Date.now(),
    fromCache: false,
  };
}

describe('analyzeIntent', () => {
  it('maps "inspect my GitHub repository and identify all important problems" to read-oriented capabilities', () => {
    const intent = analyzeIntent('Inspect my GitHub repository and identify all important problems.');
    expect(intent.capabilities).toContain('repo.read');
    expect(intent.capabilities).toContain('code.search');
    expect(intent.providerHints[0]).toBe('github');
    expect(intent.wantsMutation).toBe(false);
    expect(intent.wantsDestructive).toBe(false);
  });

  it('detects mutation and destructive intent', () => {
    const write = analyzeIntent('Create an issue in acme/api about the flaky test');
    expect(write.wantsMutation).toBe(true);
    expect(write.wantsDestructive).toBe(false);

    const destructive = analyzeIntent('Drop the legacy users table migration');
    expect(destructive.wantsDestructive).toBe(true);
  });

  it('caps hostile input length and stays pure', () => {
    const intent = analyzeIntent('repo '.repeat(20_000));
    expect(intent.text.length).toBeLessThanOrEqual(4_000);
  });

  it('only allows write/destructive tools for matching intents', () => {
    const read = analyzeIntent('Inspect my repository');
    const write = analyzeIntent('Create an issue in my repository');
    expect(isRiskEligible('read', read)).toBe(true);
    expect(isRiskEligible('write', read)).toBe(false);
    expect(isRiskEligible('write', write)).toBe(true);
    expect(isRiskEligible('destructive', write)).toBe(false);
  });
});

describe('selectTools', () => {
  it('selects capability-matching tools and excludes unrelated ones', () => {
    const intent = analyzeIntent('Inspect acme/api and identify problems in the code');
    const result = selectTools({ intent, views: [view('c1')], providers });
    const names = result.candidates.map((candidate) => candidate.tool.toolName);
    expect(names).toContain('code.search');
    // A read-only inspection never selects the issue-creation tool.
    expect(names).not.toContain('issues.create');
    expect(result.candidates.length).toBeLessThanOrEqual(8);
  });

  it('does not select write tools for a read-only request even when capabilities overlap', () => {
    const intent = analyzeIntent('Review the open issues in acme/api');
    const result = selectTools({ intent, views: [view('c1')], providers });
    expect(result.candidates.map((c) => c.tool.toolName)).not.toContain('issues.create');
  });

  it('respects provider pinning', () => {
    const intent = analyzeIntent('Inspect acme/api for problems');
    const supabaseTools = [
      tool({
        providerId: 'supabase',
        toolName: 'db.query',
        label: 'Run read query',
        capabilities: ['db.read'],
        inputSchema: schema({ project: { type: 'string', description: '' } }, ['project']),
      }),
    ];
    const result = selectTools({
      intent,
      views: [view('gh', githubTools()), view('sb', supabaseTools, 'supabase')],
      providers,
      pinnedProviders: ['supabase'],
    });
    expect(result.candidates.every((candidate) => candidate.providerId === 'supabase')).toBe(true);
  });

  it('reports providers that had no eligible tool instead of substituting', () => {
    const intent = analyzeIntent('Inspect acme/api for problems');
    const result = selectTools({
      intent,
      views: [
        view('gh'),
        view(
          'sb',
          [
            tool({
              providerId: 'supabase',
              toolName: 'db.write',
              riskClass: 'write',
              capabilities: ['db.write'],
            }),
          ],
          'supabase',
        ),
      ],
      providers,
    });
    expect(result.skippedProviders).toContain('supabase');
  });
});

describe('buildPlan validation', () => {
  const intent = analyzeIntent('Inspect acme/api for problems');
  const ctx = {
    planId: 'plan-1',
    traceId: 'trace-1',
    intent,
    viewsByConnection: new Map([['c1', view('c1')]]),
    connections: new Map([['c1', connection({ connectionId: 'c1' })]]),
    providers,
    approvals: [],
    ownerId: OWNER_A,
    now: () => 1_700_000_000_000,
  };

  it('rejects an invented tool name and keeps the valid steps', () => {
    const outcome = buildPlan(ctx, {
      intent: intent.text,
      steps: [
        {
          id: 'a',
          providerId: 'github',
          connectionId: 'c1',
          toolName: 'repos.force_push',
          args: {},
          dependsOn: [],
        },
        {
          id: 'b',
          providerId: 'github',
          connectionId: 'c1',
          toolName: 'repos.get',
          args: { owner: 'acme', repo: 'api' },
          dependsOn: [],
        },
      ],
    });
    expect(outcome.runnable.map((step) => step.toolName)).toEqual(['repos.get']);
    expect(outcome.plan.rejected[0]).toMatchObject({ code: 'UNKNOWN_TOOL' });
  });

  it('rejects an unknown connection and a cross-owner connection', () => {
    const foreign = connection({ connectionId: 'foreign', ownerId: 'someone-else' });
    const outcome = buildPlan(
      { ...ctx, connections: new Map([['foreign', foreign]]) },
      {
        intent: intent.text,
        steps: [
          {
            id: 'a',
            providerId: 'github',
            connectionId: 'nope',
            toolName: 'repos.get',
            args: {},
            dependsOn: [],
          },
          {
            id: 'b',
            providerId: 'github',
            connectionId: 'foreign',
            toolName: 'repos.get',
            args: { owner: 'acme', repo: 'api' },
            dependsOn: [],
          },
        ],
      },
    );
    expect(outcome.runnable).toHaveLength(0);
    expect(outcome.plan.rejected.map((entry) => entry.code)).toEqual([
      'CONNECTION_NOT_FOUND',
      'OWNER_MISMATCH',
    ]);
  });

  it('rejects invalid arguments before execution', () => {
    const outcome = buildPlan(ctx, {
      intent: intent.text,
      steps: [
        {
          id: 'a',
          providerId: 'github',
          connectionId: 'c1',
          toolName: 'repos.get',
          args: { owner: 'acme', repo: 'api', admin: true },
          dependsOn: [],
        },
      ],
    });
    expect(outcome.runnable).toHaveLength(0);
    expect(outcome.plan.rejected[0].code).toBe('INVALID_TOOL_ARGUMENTS');
  });

  it('rejects a step whose scopes are missing', () => {
    const narrow = connection({ connectionId: 'c1', grantedScopes: ['repo:read'] });
    const outcome = buildPlan(
      { ...ctx, connections: new Map([['c1', narrow]]) },
      {
        intent: intent.text,
        steps: [
          {
            id: 'a',
            providerId: 'github',
            connectionId: 'c1',
            toolName: 'issues.create',
            args: { owner: 'acme', repo: 'api', title: 'flaky test' },
            dependsOn: [],
          },
        ],
      },
    );
    expect(outcome.runnable).toHaveLength(0);
    expect(outcome.plan.rejected[0].code).toBe('INSUFFICIENT_SCOPE');
  });

  it('queues a write step for approval instead of running it', () => {
    const writer = analyzeIntent('Create an issue titled flaky test in acme/api');
    const approvedWriter = connection({
      connectionId: 'c1',
      grantedScopes: ['repo', 'repo:read', 'issues:read', 'issues:write'],
    });
    const outcome = buildPlan(
      { ...ctx, intent: writer, connections: new Map([['c1', approvedWriter]]) },
      {
        intent: writer.text,
        steps: [
          {
            id: 'a',
            providerId: 'github',
            connectionId: 'c1',
            toolName: 'issues.create',
            args: { owner: 'acme', repo: 'api', title: 'flaky test' },
            dependsOn: [],
          },
        ],
      },
    );
    expect(outcome.runnable).toHaveLength(0);
    expect(outcome.awaitingApproval).toHaveLength(1);
    expect(outcome.awaitingApproval[0].requiresApproval).toBe(true);
  });

  it('bounds the plan and reports the excess', () => {
    const steps = Array.from({ length: 12 }, (_, index) => ({
      id: `s${index}`,
      providerId: 'github' as const,
      connectionId: 'c1',
      toolName: 'repos.get',
      args: { owner: 'acme', repo: 'api' },
      dependsOn: [],
    }));
    const outcome = buildPlan({ ...ctx, maxSteps: 6 }, { intent: intent.text, steps });
    expect(outcome.runnable.length).toBe(6);
    expect(outcome.plan.rejected.some((entry) => entry.code === 'PLAN_TOO_LARGE')).toBe(true);
  });

  it('drops a dependency that points at a rejected step', () => {
    const outcome = buildPlan(ctx, {
      intent: intent.text,
      steps: [
        {
          id: 'bad',
          providerId: 'github',
          connectionId: 'c1',
          toolName: 'repos.nope',
          args: {},
          dependsOn: [],
        },
        {
          id: 'good',
          providerId: 'github',
          connectionId: 'c1',
          toolName: 'repos.get',
          args: { owner: 'acme', repo: 'api' },
          dependsOn: ['bad'],
        },
      ],
    });
    expect(outcome.runnable).toHaveLength(1);
    expect(outcome.runnable[0].dependsOn).toEqual([]);
  });
});

describe('resource extraction', () => {
  it('extracts a repository from a GitHub URL and a bare slug', () => {
    expect(extractResourceHints('Inspect https://github.com/acme/api for bugs').slug).toBe('acme/api');
    expect(extractResourceHints('look at acme/api please').slug).toBe('acme/api');
  });

  it('does not mistake a file path for a repository', () => {
    const hints = extractResourceHints('check src/lib/ai/engine.ts');
    expect(hints.slug).toBeUndefined();
    expect(hints.path).toBe('src/lib/ai/engine.ts');
  });

  it('distinguishes issue and pull request numbers', () => {
    expect(extractResourceHints('fix issue 42').issueNumber).toBe(42);
    expect(extractResourceHints('review PR 17').pullRequestNumber).toBe(17);
  });

  it('reports missing required resources instead of inventing them', () => {
    const reposGet = githubTools()[0];
    const result = bindResourceArgs(reposGet, extractResourceHints('inspect my repository'), []);
    expect(result.missing.map((entry) => entry.kind)).toEqual(['owner', 'repo']);
  });
});

describe('routeRequest', () => {
  const base = {
    ownerId: OWNER_A,
    traceId: 'trace-1',
    planId: 'plan-1',
    providers,
    approvals: [],
    now: () => 1_700_000_000_000,
  };

  it('is inert for an unrelated chat turn', () => {
    const outcome = routeRequest({
      ...base,
      userMessage: 'Explain quantum entanglement in one paragraph.',
      views: [view('c1')],
      connections: new Map([['c1', connection({ connectionId: 'c1' })]]),
    });
    expect(outcome.plan.steps).toHaveLength(0);
    expect(outcome.plan.needsClarification).toBe(false);
    expect(outcome.runnable).toHaveLength(0);
  });

  it('reports unavailable connections when nothing is connected', () => {
    const outcome = routeRequest({
      ...base,
      userMessage: 'Inspect my GitHub repository for problems',
      views: [],
      connections: new Map(),
      pinnedProviders: ['github'],
    });
    expect(outcome.plan.needsClarification).toBe(true);
    expect(outcome.plan.clarification).toMatch(/No connected provider/i);
    expect(outcome.unavailableProviders).toEqual(['github']);
  });

  it('asks which repository when the request is ambiguous', () => {
    const outcome = routeRequest({
      ...base,
      userMessage: 'Inspect my GitHub repository and identify all important problems.',
      views: [view('c1')],
      connections: new Map([['c1', connection({ connectionId: 'c1' })]]),
    });
    expect(outcome.plan.needsClarification).toBe(true);
    expect(outcome.plan.clarification).toMatch(/Which .*repository/i);
    expect(outcome.runnable).toHaveLength(0);
    expect(outcome.plan.rejected[0].code).toBe('AMBIGUOUS_RESOURCE');
  });

  it('plans read-only calls for a fully specified request', () => {
    const outcome = routeRequest({
      ...base,
      userMessage: 'Inspect acme/api and identify all important problems in the code',
      views: [view('c1')],
      connections: new Map([['c1', connection({ connectionId: 'c1' })]]),
    });
    expect(outcome.plan.needsClarification).toBe(false);
    expect(outcome.runnable.length).toBeGreaterThan(0);
    expect(outcome.runnable.every((step) => step.riskClass === 'read')).toBe(true);
    expect(outcome.runnable.every((step) => step.args.owner === 'acme')).toBe(true);
  });
});
