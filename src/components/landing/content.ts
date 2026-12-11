/**
 * Landing-page copy and data.
 *
 * Every capability named here exists in this repository. Keep it that way:
 * check the implementation before adding a line (see the PR description for
 * the file each claim was verified against).
 */

export const CHAT_HREF = '/chat';

export const NAV_LINKS = [
  { href: '#product', label: 'Product' },
  { href: '#features', label: 'Features' },
  { href: '#prompts', label: 'Prompts' },
  { href: '#faq', label: 'FAQ' },
] as const;

/** Starter ideas for the prompt gallery. They open the workspace; nothing is sent. */
export const PROMPT_ROWS: readonly (readonly { title: string; hint: string }[])[] = [
  [
    { title: 'Explain a difficult technical concept', hint: 'Consensus algorithms, step by step' },
    { title: 'Investigate a research question', hint: 'With sources you can check' },
    { title: 'Debug a code issue', hint: 'Paste the stack trace and the file' },
    { title: 'Design a software architecture', hint: 'Trade-offs, not just boxes' },
  ],
  [
    { title: 'Analyze a document', hint: 'PDF, Word, Excel or PowerPoint' },
    { title: 'Develop a project roadmap', hint: 'Milestones you can actually ship' },
    { title: 'Compare technical approaches', hint: 'SSE or WebSockets? REST or RPC?' },
    { title: 'Create a structured learning plan', hint: 'From first principles to practice' },
  ],
];

export const FAQ_ITEMS: readonly { q: string; a: string }[] = [
  {
    q: 'What is Kavora?',
    a: 'Kavora is an AI workspace for conversations, research and connected tools. Answers stream as they are written, and you can turn on extended thinking, Web Search or Deep Research for a turn from the composer.',
  },
  {
    q: 'What makes Kavora different?',
    a: 'It shows its work. Reasoning appears in a Thought Process panel you can open, Web Search answers carry their sources, and Deep Research includes a claim-verification pass. When search is not configured, Kavora says so instead of quietly answering without sources.',
  },
  {
    q: 'Does Kavora support Deep Research?',
    a: 'Yes. Deep Research breaks a question into sub-queries, reads sources across domains and verifies claims before writing the final report. You can watch each stage while it runs.',
  },
  {
    q: 'Can I connect my own API key?',
    a: 'The chat API accepts a per-request provider key, which is then used as the only provider lane for that turn. The app does not yet have a screen for entering one, so this is currently an integration-level option rather than an in-app setting.',
  },
  {
    q: 'How do plugins work?',
    a: 'Plugins connect services such as GitHub, Supabase, Linear, Vercel, Figma or a custom MCP server. Connections need a verified account and use OAuth or an access token, and tokens are encrypted on the server. Read-only tools can run automatically; any write or destructive step waits until you approve it.',
  },
  {
    q: 'What happens to my data?',
    a: 'Chats are saved in your browser and, when the deployment has a database configured, synchronized to its backend. Memory stays in your browser unless the operator turns on server sync. Attachments are processed for the request and are not stored by default. You can export your data as JSON or delete all chats from Settings. The Privacy page has the details.',
  },
  {
    q: 'Which models are supported?',
    a: 'You choose a Kavora tier: Kavora for everyday answers, Kavora Pro for deeper reasoning, or Kavora Light for the lowest latency. The server maps each tier to a configured provider, such as NVIDIA NIM, Groq or Gemini, and can fail over when a lane is slow or unavailable.',
  },
  {
    q: 'Is Kavora free?',
    a: 'This page does not list pricing. You can open the workspace and start chatting as a guest; connecting plugins requires a verified account.',
  },
];
