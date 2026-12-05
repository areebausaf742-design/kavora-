import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  INTEGRATION_PROVIDERS,
  KAVORA_PILLARS,
  KAVORA_POSITIONING,
  USER_FACING_MODELS,
  reasoningSummaryPolicy,
  selectKavoraTier,
} from '@/features/pillars/pillar-registry';

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('Kavora seven pillars', () => {
  it('ships the seven phases in priority order without provider branding', () => {
    expect(KAVORA_POSITIONING).toBe(
      'Kavora — One intelligent workspace for thinking, creating, researching and building.',
    );
    expect(KAVORA_PILLARS).toHaveLength(7);
    expect(KAVORA_PILLARS.map((pillar) => pillar.phase)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(KAVORA_PILLARS[0]?.priority).toBe('highest');
    for (const pillar of KAVORA_PILLARS) {
      expect(pillar.capabilities.length).toBeGreaterThanOrEqual(4);
      expect(pillar.dataStores.length).toBeGreaterThan(0);
      expect(pillar.testContracts.length).toBeGreaterThan(0);
      expect(`${pillar.title} ${pillar.workspaceValue}`).not.toMatch(/ChatGPT|Provider Hub/i);
    }
    expect(USER_FACING_MODELS).toEqual(['kavora', 'pro', 'light']);
  });

  it('keeps smart model selection product-owned', () => {
    expect(selectKavoraTier({ requestedTier: 'pro', lowLatency: true })).toBe('pro');
    expect(selectKavoraTier({ lowLatency: true })).toBe('light');
    expect(selectKavoraTier({ wantsResearch: true })).toBe('pro');
    expect(selectKavoraTier({ hasFiles: true })).toBe('pro');
    expect(selectKavoraTier({ longContext: true })).toBe('pro');
    expect(selectKavoraTier({ requestedTier: 'external-provider-name' })).toBe('kavora');
  });

  it('never exposes private chain-of-thought through reasoning summaries', () => {
    expect(reasoningSummaryPolicy({}).exposePrivateChainOfThought).toBe(false);
    expect(reasoningSummaryPolicy({ hasSummary: true })).toMatchObject({
      label: 'summary-only',
      exposePrivateChainOfThought: false,
    });
    expect(reasoningSummaryPolicy({ hasPublicResearchProgress: true })).toMatchObject({
      label: 'research-progress',
      exposePrivateChainOfThought: false,
    });
  });

  it('adds durable migration coverage for all seven pillars with service-role-only access', () => {
    const sql = read('supabase/migrations/20261205160000_seven_pillars_workspace.sql');
    for (const table of [
      'kavora_conversation_spaces',
      'kavora_thread_branches',
      'kavora_message_provenance',
      'kavora_multimodal_assets',
      'kavora_research_reports',
      'kavora_model_routing_events',
      'kavora_user_memory_preferences',
      'kavora_integration_connections',
    ]) {
      expect(sql).toContain(`create table if not exists public.${table}`);
      expect(sql).toContain(`alter table public.${table} enable row level security`);
      expect(sql).toContain(`revoke all on public.${table} from public, anon, authenticated`);
      expect(sql).toContain(`grant select, insert, update, delete on public.${table} to service_role, postgres`);
    }
    expect(sql).toContain("selected_tier in ('kavora', 'pro', 'light')");
    for (const provider of INTEGRATION_PROVIDERS) expect(sql).toContain(provider);
  });

  it('documents implementation, validation and product boundaries', () => {
    const doc = read('docs/SEVEN-PILLARS.md');
    for (const pillar of KAVORA_PILLARS) expect(doc).toContain(pillar.title);
    expect(doc).toContain('Do not reintroduce Provider Hub');
    expect(doc).toContain('Kavora, Kavora Pro and Kavora Light');
    expect(doc).toContain('npm run check');
  });

  it('renders the seven-pillar rail on the empty workspace welcome screen', () => {
    const welcome = read('src/components/chat/WelcomeGreeting.tsx');
    const rail = read('src/features/pillars/KavoraPillarRail.tsx');
    expect(welcome).toContain('KavoraPillarRail');
    expect(welcome).toContain('KAVORA_POSITIONING');
    expect(rail).toContain('data-testid="kavora-pillar-rail"');
    expect(rail).toContain('Phase {pillar.phase}');
  });
});
