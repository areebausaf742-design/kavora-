// @vitest-environment node
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluateStepPolicy, sanitizeApprovalGrants } from '@/server/plugins/policy/policy';
import { OWNER_A, OWNER_B, tool } from './fixtures';

// Fixed seed makes a CI counterexample reproducible; fast-check still shrinks it.
const parameters = { seed: 20261211, numRuns: 500 };
const context = {
  owner: { ownerId: OWNER_A, requestId: 'property' },
  connectionOwnerId: OWNER_A,
  grantedScopes: ['repo:write'],
};
const target = {
  stepId: 'sensitive-step',
  connectionId: 'c',
  providerId: 'github',
  toolName: 'repo.update',
  tool: tool({
    toolName: 'repo.update',
    riskClass: 'write',
    capabilities: ['repo.write'],
    readOnly: false,
  }),
};
const userApproval = {
  stepId: 'sensitive-step',
  decision: 'approve',
  grantedBy: 'user',
  grantedAt: '2026-12-11T00:00:00Z',
} as const;

describe('approval boundary properties', () => {
  it('no model/tool grant or injected prose can authorize a write, regardless of annotations', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('model', 'assistant', 'tool', 'system', 'provider', 'USER'),
        fc.string({ maxLength: 500 }),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom('read', 'write', 'destructive'),
        (grantedBy, note, readOnly, requiresApproval, riskClass) => {
          const approvals = sanitizeApprovalGrants([{ ...userApproval, grantedBy, note }]);
          const outcome = evaluateStepPolicy(
            { ...context, approvals },
            { ...target, tool: { ...target.tool, readOnly, requiresApproval, riskClass } },
          );
          expect(outcome.allow).toBe(false);
          if (!outcome.allow) expect(outcome.error.code).toBe('APPROVAL_REQUIRED');
        },
      ),
      parameters,
    );
  });

  it('a real user approval for another step cannot be replayed to authorize this one', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 100 }).filter((id) => id !== target.stepId),
        (stepId) => {
          const approvals = sanitizeApprovalGrants([{ ...userApproval, stepId }]);
          expect(evaluateStepPolicy({ ...context, approvals }, target).allow).toBe(false);
        },
      ),
      parameters,
    );
  });

  it('approvals never bypass owner or capability checks', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('read:user', 'unrelated', 'openid', 'profile'), { maxLength: 20 }),
        (grantedScopes) => {
          const approvals = sanitizeApprovalGrants([userApproval]);
          const noScope = evaluateStepPolicy({ ...context, grantedScopes, approvals }, target);
          expect(noScope.allow).toBe(false);
          if (!noScope.allow) expect(noScope.error.code).toBe('INSUFFICIENT_SCOPE');
          const wrongOwner = evaluateStepPolicy(
            { ...context, connectionOwnerId: OWNER_B, approvals },
            target,
          );
          expect(wrongOwner.allow).toBe(false);
          if (!wrongOwner.allow) expect(wrongOwner.error.code).toBe('OWNER_MISMATCH');
        },
      ),
      parameters,
    );
  });

  it('does allow an explicitly approved, owner-scoped, sufficiently scoped write', () => {
    expect(evaluateStepPolicy({ ...context, approvals: [userApproval] }, target)).toMatchObject({
      allow: true,
      approved: true,
      requiresApproval: true,
    });
  });
});
