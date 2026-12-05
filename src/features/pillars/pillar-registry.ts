export const USER_FACING_MODELS = ['kavora', 'pro', 'light'] as const;

export type KavoraTier = (typeof USER_FACING_MODELS)[number];

export type KavoraPillarId =
  | 'answer-experience'
  | 'conversation-management'
  | 'multimodal'
  | 'model-intelligence'
  | 'research-mode'
  | 'personalization'
  | 'integrations';

export type PillarStatus = 'implemented' | 'backed-by-existing' | 'new-foundation';

export interface PillarCapability {
  id: string;
  label: string;
  description: string;
  status: PillarStatus;
}

export interface KavoraPillar {
  id: KavoraPillarId;
  phase: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  title: string;
  priority: 'highest' | 'high' | 'medium';
  workspaceValue: string;
  capabilities: PillarCapability[];
  dataStores: string[];
  testContracts: string[];
}

export const KAVORA_POSITIONING =
  'Kavora — One intelligent workspace for thinking, creating, researching and building.';

export const KAVORA_PILLARS: readonly KavoraPillar[] = [
  {
    id: 'answer-experience',
    phase: 1,
    title: 'Exceptional answer experience',
    priority: 'highest',
    workspaceValue: 'Readable, source-aware answers with code, tables and clear provenance.',
    capabilities: [
      {
        id: 'gfm-tables',
        label: 'Beautiful Markdown and GFM tables',
        description: 'Tables are rendered in a mobile-safe horizontal scroller with token-backed surfaces.',
        status: 'backed-by-existing',
      },
      {
        id: 'code-blocks',
        label: 'Syntax-ready code blocks',
        description: 'Code blocks carry language labels, copy controls, overflow handling and accessible focus states.',
        status: 'backed-by-existing',
      },
      {
        id: 'provenance',
        label: 'Source citations and provenance',
        description: 'Citations map to source cards and can be persisted through message provenance records.',
        status: 'new-foundation',
      },
      {
        id: 'reasoning-summary',
        label: 'Safe reasoning summaries',
        description: 'Only short progress summaries are exposed; private chain-of-thought remains hidden.',
        status: 'implemented',
      },
    ],
    dataStores: ['kavora_message_provenance'],
    testContracts: ['Markdown surfaces', 'citation/source mapping', 'no private chain-of-thought'],
  },
  {
    id: 'conversation-management',
    phase: 2,
    title: 'Better conversation management',
    priority: 'high',
    workspaceValue: 'Searchable, branchable conversations that stay organised without clutter.',
    capabilities: [
      {
        id: 'chat-search',
        label: 'Search chat history',
        description: 'Thread search is available from the sidebar and command palette.',
        status: 'backed-by-existing',
      },
      {
        id: 'pin-rename',
        label: 'Rename, pin and organise chats',
        description: 'Thread rows support rename, pin and delete actions with hidden empty-start placeholders.',
        status: 'backed-by-existing',
      },
      {
        id: 'branches',
        label: 'Branch conversations',
        description: 'Assistant responses expose a branch action; the migration adds durable branch metadata.',
        status: 'new-foundation',
      },
      {
        id: 'edit-regenerate',
        label: 'Edit and regenerate messages',
        description: 'User prompts can be edited and assistant turns can be regenerated without losing the mode flags.',
        status: 'implemented',
      },
    ],
    dataStores: ['kavora_conversation_spaces', 'kavora_thread_branches'],
    testContracts: ['branch metadata', 'thread organisation', 'mode-preserving retries'],
  },
  {
    id: 'multimodal',
    phase: 3,
    title: 'Powerful multimodal capabilities',
    priority: 'high',
    workspaceValue: 'Documents, images and voice sit inside the same thinking workspace.',
    capabilities: [
      {
        id: 'documents',
        label: 'PDF and document understanding',
        description: 'Attachment text can be folded into the prompt and persisted as extracted asset text.',
        status: 'new-foundation',
      },
      {
        id: 'images',
        label: 'Image analysis records',
        description: 'Image assets can be tracked with MIME type, extraction status and derived text.',
        status: 'new-foundation',
      },
      {
        id: 'voice',
        label: 'Voice conversations and dictation',
        description: 'Voice and precision dictation modules remain first-class feature areas.',
        status: 'backed-by-existing',
      },
      {
        id: 'file-qa',
        label: 'File-based question answering',
        description: 'Stored asset text can be joined to a thread for grounded file Q&A.',
        status: 'new-foundation',
      },
    ],
    dataStores: ['kavora_multimodal_assets'],
    testContracts: ['asset extraction status', 'safe MIME metadata', 'file text ownership'],
  },
  {
    id: 'model-intelligence',
    phase: 4,
    title: 'Intelligent model experience',
    priority: 'high',
    workspaceValue: 'Users see Kavora tiers while routing, fallback and transparency stay product-owned.',
    capabilities: [
      {
        id: 'smart-selection',
        label: 'Smart model selection',
        description: 'Task signals can select Kavora, Kavora Pro or Kavora Light without exposing provider names.',
        status: 'implemented',
      },
      {
        id: 'comparison-ready',
        label: 'Model comparison foundation',
        description: 'Routing events record selected tiers and signals for safe product-level comparisons.',
        status: 'new-foundation',
      },
      {
        id: 'fallback',
        label: 'Automatic fallback on failures',
        description: 'Fallback reasons can be logged without revealing upstream provider branding.',
        status: 'new-foundation',
      },
      {
        id: 'transparent-info',
        label: 'Transparent model information',
        description: 'The only user-facing model names remain Kavora, Kavora Pro and Kavora Light.',
        status: 'implemented',
      },
    ],
    dataStores: ['kavora_model_routing_events'],
    testContracts: ['provider branding hidden', 'tier selection', 'fallback metadata'],
  },
  {
    id: 'research-mode',
    phase: 5,
    title: 'Research mode',
    priority: 'high',
    workspaceValue: 'Multi-hop research with reliable sources, verification and follow-up questions.',
    capabilities: [
      {
        id: 'web-research',
        label: 'Web research with reliable sources',
        description: 'Web Search and Deep Research already keep source state on assistant turns.',
        status: 'backed-by-existing',
      },
      {
        id: 'verification',
        label: 'Source verification',
        description: 'Verified claims can be displayed and persisted with exact source quotes.',
        status: 'new-foundation',
      },
      {
        id: 'reports',
        label: 'Structured research reports',
        description: 'Research outputs can be stored as reports with status, summary, sources and claims.',
        status: 'new-foundation',
      },
      {
        id: 'follow-ups',
        label: 'Follow-up research questions',
        description: 'Follow-up prompts are generated and can be stored with the report.',
        status: 'new-foundation',
      },
    ],
    dataStores: ['kavora_research_reports'],
    testContracts: ['source counts', 'verified claims', 'partial run honesty'],
  },
  {
    id: 'personalization',
    phase: 6,
    title: 'Personalization',
    priority: 'medium',
    workspaceValue: 'User-controlled memory, instructions and response style that remain easy to turn off.',
    capabilities: [
      {
        id: 'memory',
        label: 'User-controlled memory',
        description: 'Memory Vault remains explicit and user-managed.',
        status: 'backed-by-existing',
      },
      {
        id: 'instructions',
        label: 'Custom instructions',
        description: 'Instruction text is validated and can be stored per owner.',
        status: 'implemented',
      },
      {
        id: 'style',
        label: 'Preferred response styles',
        description: 'Concise, balanced and detailed response styles are part of settings.',
        status: 'implemented',
      },
      {
        id: 'personal-chat',
        label: 'Personalized chat experience',
        description: 'Defaults for thinking, web search and deep research can be attached to owner preferences.',
        status: 'new-foundation',
      },
    ],
    dataStores: ['kavora_user_memory_preferences'],
    testContracts: ['owner-scoped preferences', 'settings validation', 'user-controlled memory'],
  },
  {
    id: 'integrations',
    phase: 7,
    title: 'AI integrations',
    priority: 'medium',
    workspaceValue: 'A safe connection registry for external workflows without adding provider clutter.',
    capabilities: [
      {
        id: 'make',
        label: 'Make.com',
        description: 'Connection metadata can describe workflow endpoints without storing secrets in the client.',
        status: 'new-foundation',
      },
      {
        id: 'google',
        label: 'Google services',
        description: 'Scopes and status can be tracked per owner for future Google integrations.',
        status: 'new-foundation',
      },
      {
        id: 'notion',
        label: 'Notion',
        description: 'Notion connection state can be stored without exposing tokens to the browser.',
        status: 'new-foundation',
      },
      {
        id: 'workflows',
        label: 'External tools and workflows',
        description: 'The registry supports workflow metadata while keeping execution behind server-owned routes.',
        status: 'new-foundation',
      },
    ],
    dataStores: ['kavora_integration_connections'],
    testContracts: ['service-role only storage', 'no client secrets', 'scoped integration metadata'],
  },
] as const;

export interface TaskSignals {
  requestedTier?: string | null;
  wantsResearch?: boolean;
  hasFiles?: boolean;
  longContext?: boolean;
  lowLatency?: boolean;
}

export function isKavoraTier(value: string | null | undefined): value is KavoraTier {
  return USER_FACING_MODELS.includes(value as KavoraTier);
}

export function selectKavoraTier(signals: TaskSignals): KavoraTier {
  if (isKavoraTier(signals.requestedTier)) return signals.requestedTier;
  if (signals.lowLatency) return 'light';
  if (signals.wantsResearch || signals.hasFiles || signals.longContext) return 'pro';
  return 'kavora';
}

export interface ReasoningSummaryPolicy {
  label: 'hidden' | 'summary-only' | 'research-progress';
  exposePrivateChainOfThought: false;
  displayLabel: string;
}

export function reasoningSummaryPolicy(input: {
  hasPublicResearchProgress?: boolean;
  hasSummary?: boolean;
}): ReasoningSummaryPolicy {
  if (input.hasPublicResearchProgress) {
    return {
      label: 'research-progress',
      exposePrivateChainOfThought: false,
      displayLabel: 'Research progress',
    };
  }

  if (input.hasSummary) {
    return {
      label: 'summary-only',
      exposePrivateChainOfThought: false,
      displayLabel: 'Progress summary',
    };
  }

  return {
    label: 'hidden',
    exposePrivateChainOfThought: false,
    displayLabel: 'No reasoning summary',
  };
}

export const INTEGRATION_PROVIDERS = ['make', 'google', 'notion', 'workflow'] as const;

export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export function getPillar(id: KavoraPillarId): KavoraPillar {
  const pillar = KAVORA_PILLARS.find((item) => item.id === id);
  if (!pillar) throw new Error(`Unknown Kavora pillar: ${id}`);
  return pillar;
}
