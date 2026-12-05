import type { Thread } from '@/types/workspace';

/**
 * @deprecated Import from '@/config/models'. Re-exported only so older call
 * sites (ComposerDock, some tests) keep compiling during the migration.
 */
export { models } from '@/config/models';

// Local demo fixtures only. The shipped model lineup lives in
// `src/config/models.ts`; do not add product configuration to this file.
export const initialThreads: Thread[] = [
  ['1', 'Product launch roadmap', 'Pinned', 'pro'],
  ['2', 'Writing that sounds like me', 'Pinned', 'kavora'],
  ['3', 'Plan a calmer workweek', 'Today', 'kavora'],
  ['4', 'Review the API architecture', 'Today', 'pro'],
  ['5', 'Weekend in the mountains', 'Previous 7 Days', 'light'],
  ['6', 'Notes from customer interviews', 'Previous 7 Days', 'kavora'],
].map(([id, title, group, modelId]) => ({
  id,
  title,
  group: group as Thread['group'],
  modelId,
  updatedAt: '2026-11-28T06:00:00Z',
}));

// Local demo fixtures, not generated answers or model reasoning.
export const launchArtifact: import('@/types/workspace').Artifact = {
  id: 'launch-spec',
  title: 'launch-plan.ts',
  language: 'typescript',
  code: `type Milestone = {
  phase: string;
  outcome: string;
  weeks: number;
};

export const roadmap: Milestone[] = [
  { phase: 'Discover', outcome: 'Validate the core workflow', weeks: 1 },
  { phase: 'Craft', outcome: 'Ship a focused private beta', weeks: 2 },
  { phase: 'Learn', outcome: 'Measure return visits', weeks: 1 },
];`,
};
export const initialConversations: Record<string, import('@/types/workspace').Message[]> = {
  '1': [
    {
      id: 'launch-user',
      role: 'user',
      content: 'Help me turn our product launch into a focused, four-week roadmap.',
    },
    {
      id: 'launch-answer',
      role: 'assistant',
      content:
        '## Make the first release feel inevitable.\n\nThe strongest launch is not the one with the most features. It is the one that makes a single, valuable workflow feel complete.\n\n### A four-week rhythm\n\n1. **Discover.** Spend the first week with five prospective customers. Find the moment where their current process breaks.\n2. **Craft.** Protect two weeks for the smallest end-to-end experience. Keep the edges thoughtful: first use, recovery, and a clear next step.\n3. **Learn.** Invite a small cohort. Watch what they return to, not just what they compliment.\n\nKeep the plan executable. Here is a small, typed starting point for your team:',
      thoughts: [
        'Identify the launch constraint: four weeks, one core workflow.',
        'Separate discovery, delivery, and learning milestones.',
        'Turn the milestones into a small reusable specification.',
      ],
      artifact: launchArtifact,
      status: 'complete',
    },
    {
      id: 'launch-user-followup',
      role: 'user',
      content: 'What should we measure in the private beta?',
    },
    {
      id: 'launch-followup',
      role: 'assistant',
      content:
        '### Measure the return, not the arrival.\n\nStart with **weekly return-to-value**: how many people complete the core workflow again within seven days?\n\n- **Activation:** first meaningful outcome, not account creation.\n- **Reliability:** completed workflows without a workaround.\n- **Retention:** a second successful session in the following week.\n\nPair those signals with one open question: “What would you miss if this disappeared?” The answer will tell you where to invest next.',
      status: 'complete',
    },
  ],
  '2': [
    {
      id: 'voice-user',
      role: 'user',
      content: 'I want my project updates to sound clear and human, not corporate.',
    },
    {
      id: 'voice-answer',
      role: 'assistant',
      content:
        '## Write like you are speaking to one person.\n\nLead with what changed, explain why it matters, then name the next decision.\n\n- Replace “leverage” with **use**.\n- Replace vague progress with a specific observation.\n- End with a question someone can actually answer.\n\nA useful opening: “We tested the new flow with five people this week. Four finished without help. The fifth showed us exactly what to fix.”',
      status: 'complete',
    },
  ],
  '3': [
    { id: 'week-user', role: 'user', content: 'Help me plan a calmer workweek.' },
    {
      id: 'week-answer',
      role: 'assistant',
      content:
        '## Leave room for the work that matters.\n\nChoose three outcomes for the week. Give your best hours to the hardest one, and batch coordination into two short windows.\n\n1. Monday: define what “done” means.\n2. Tuesday–Thursday: protect a daily focus block.\n3. Friday: close loops and write a brief reflection.',
      status: 'complete',
    },
  ],
  '4': [
    { id: 'api-user', role: 'user', content: 'How should we structure our API review?' },
    {
      id: 'api-answer',
      role: 'assistant',
      content:
        '## Start with the contract.\n\nReview the consumer journey before discussing implementation. Make errors predictable, name resources consistently, and define how changes stay backward compatible.\n\n### Review checklist\n\n- Input validation and authorization boundaries.\n- Idempotency for retried writes.\n- Observable errors and explicit rate limits.',
      artifact: {
        id: 'api-spec',
        title: 'api-contract.ts',
        language: 'typescript',
        code: 'type Result<T> =\n  | { ok: true; data: T }\n  | { ok: false; error: { code: string; message: string } };\n\nexport type Response<T> = Result<T>;',
      },
      status: 'complete',
    },
  ],
  '5': [
    { id: 'trip-user', role: 'user', content: 'Plan a slow weekend in the mountains.' },
    {
      id: 'trip-answer',
      role: 'assistant',
      content:
        '## Less itinerary. More breathing room.\n\nArrive before sunset on Friday. Keep Saturday for one long walk and a late lunch. Leave Sunday morning unplanned.\n\nPack layers, check the local forecast, and choose a trail within your experience level. A good weekend is one you do not need to recover from.',
      status: 'complete',
    },
  ],
  '6': [
    {
      id: 'research-user',
      role: 'user',
      content: 'What is a useful structure for customer interview notes?',
    },
    {
      id: 'research-answer',
      role: 'assistant',
      content:
        '## Keep evidence separate from interpretation.\n\nFor each conversation, capture the situation, the exact words, and the workaround. Only then write your hypothesis.\n\n### A simple note structure\n\n1. **Context:** what were they trying to do?\n2. **Evidence:** what did they say or show?\n3. **Interpretation:** what might it mean?\n4. **Next question:** what would change your mind?',
      status: 'complete',
    },
  ],
};

export const starterPrompts = [
  { label: 'Shape an idea', prompt: 'Help me turn a rough product idea into a focused plan.' },
  { label: 'Build something', prompt: 'Write a typed roadmap for a small product launch.' },
  { label: 'Find the right words', prompt: 'Help me write a clear, human project update.' },
  { label: 'Think it through', prompt: 'Help me think through the trade-offs in my next project.' },
];

export function createDemoReply(
  prompt: string,
  extended: boolean,
): Omit<import('@/types/workspace').Message, 'id'> {
  const code = /code|build|typed|api|roadmap/i.test(prompt);
  return {
    role: 'assistant',
    content: code
      ? '## Begin with a clear contract.\n\nFor this local demonstration, here is a focused launch structure you can adapt. Start small, make each milestone observable, and leave room to learn.\n\n1. **Discover** the single workflow worth solving.\n2. **Craft** an end-to-end experience before adding breadth.\n3. **Learn** from the people who return.\n\nThe typed plan below keeps those decisions explicit. Treat it as a starting template, not a production recommendation.'
      : '## Make space for a clearer next step.\n\nThis is a local demo response, rather than a live AI answer. A useful way to approach your question is to separate the outcome you want from the assumptions you are making.\n\n1. **Name the outcome.** Describe what a good result would look like in one sentence.\n2. **Surface the constraint.** Identify the time, information, or resources you actually have.\n3. **Choose a small experiment.** Take the smallest step that will teach you something useful.\n\nWhat is the one decision you would most like to make easier?',
    thoughts: extended
      ? [
          'Clarify the intended outcome and practical constraints.',
          'Compare a small set of concrete next steps.',
          'Present a reusable starting point and invite refinement.',
        ]
      : undefined,
    artifact: code ? { ...launchArtifact, id: crypto.randomUUID() } : undefined,
    status: 'streaming',
  };
}
