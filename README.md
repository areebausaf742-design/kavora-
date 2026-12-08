# Kavora

**Next-gen AI Agent Workspace** — a focused workspace for streaming AI conversations, grounded research, and secure tool integrations.

[**Live Demo**](https://kavora-lyart.vercel.app) · [Architecture](docs/ARCHITECTURE.md) · [Plugin orchestration](docs/plugins/ORCHESTRATION.md) · [Security](docs/plugins/CONNECTIONS.md)

Kavora brings model routing, research, and connected services into one workspace. Its server-side orchestration layer keeps credentials private, validates every tool call, and makes policy—not the model—the authority on what can run.

## Features

- **Connected tools, with control built in.** Use GitHub read tools, Supabase integrations, and grounded Web Search. The plugin system also supports Vercel, Linear, and Figma connections. Search uses Tavily and returns source-backed answers rather than silently falling back to ungrounded chat.
- **Human-in-the-loop policy.** Before a proposed tool step can execute, the Policy Layer verifies its owner, connection, declared schema, granted scopes, and risk. Read-only tools can run automatically; write or destructive steps are suspended as `awaiting-approval` until an authenticated user grants approval for that specific step. Model output and tool output can never approve an action. The automatic chat tool-call path is read-only.
- **A live, streaming workspace.** Chat streams through server-sent events (SSE), including answer deltas, tool activity, search status, citations, and usage metadata. Stop and retry controls keep the interface responsive while work is in progress.
- **Adaptive model routing.** Choose a Kavora response tier while the server routes to configured providers and can fail over when a lane is slow or unavailable.
- **Research and multimodal workflows.** Run multi-step Deep Research, work with supported file attachments, and dictate messages by voice. See the [voice guide](docs/VOICE-DICTATION.md) and [attachment guide](docs/MULTIMODAL-ATTACHMENTS.md).

## Technology

| Area                 | Stack                                                                                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web application      | Next.js App Router, React, TypeScript, Tailwind CSS                                                                                                       |
| AI providers         | NVIDIA NIM as the default server provider when configured; configured Groq and Gemini lanes can be used for failover, alongside other supported providers |
| Search               | Tavily Web Search                                                                                                                                         |
| Auth and persistence | Supabase Auth and PostgREST, with PostgreSQL Row Level Security                                                                                           |
| Hosting              | Vercel                                                                                                                                                    |

## Architecture and security

The browser talks to same-origin Next.js routes. `/api/chat` streams responses and progress to the workspace; `/api/tools` handles plugin actions; research runs through a dedicated server route. Server-side adapters connect to model, search, and plugin providers, while persistence is mediated through Supabase's HTTP APIs.

Plugin connections require a verified Supabase Auth account. OAuth uses PKCE and browser-bound, single-use state. Access tokens, refresh tokens, and PKCE verifiers are encrypted at rest with **AES-256-GCM**, using server-only key material and authenticated context bound to the owner, provider, and token purpose. Supabase policies and grants keep credential tables inaccessible to browser roles. The orchestration runtime also sanitizes tool results, applies timeouts and limits, and writes credential-free audit events.

> **Keep secrets server-side.** Never expose `SUPABASE_SERVICE_ROLE_KEY`, `KAVORA_OWNER_SECRET`, `KAVORA_PLUGIN_ENCRYPTION_KEY`, provider API keys, OAuth client secrets, or Redis tokens through a `NEXT_PUBLIC_*` variable. Only intentionally public values—such as the Supabase project URL and publishable/anon key—belong in browser configuration.

For the detailed design, see [Architecture](docs/ARCHITECTURE.md), [Plugin orchestration](docs/plugins/ORCHESTRATION.md), and [Secure plugin connections](docs/plugins/CONNECTIONS.md).

## Local development

### Requirements

- Node.js **24.x** (see `.nvmrc`)
- npm
- A Supabase project and provider credentials only for the services you want to enable

### 1. Clone and install

```bash
git clone https://github.com/areebausaf742-design/kavora-.git
cd kavora-
npm ci
```

### 2. Configure environment variables

Create a local environment file from the template:

```bash
cp .env.example .env.local
```

Add the credentials for the features you plan to use:

| Feature                                        | Variables to configure                                                                                                                                                                         |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model responses                                | `NVIDIA_API_KEY` for NVIDIA NIM, or the provider keys you use (for example `GROQ_API_KEY` or `GEMINI_API_KEY`). Set `KAVORA_PRIMARY_PROVIDER` only if you want to override provider selection. |
| Grounded Web Search                            | `TAVILY_SEARCH_API_KEY`                                                                                                                                                                        |
| Verified accounts and durable Supabase storage | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_URL`, and server-only `SUPABASE_SERVICE_ROLE_KEY`                                                                       |
| Plugin OAuth connections                       | `KAVORA_PLUGIN_ENCRYPTION_KEY`, `KAVORA_PLUGIN_OAUTH_BASE_URL`, and the OAuth client ID/secret for each provider you enable                                                                    |
| Production owner cookies                       | `KAVORA_OWNER_SECRET` (required in production; set a strong random value for local testing too)                                                                                                |

Generate strong secrets rather than reusing example values. For example, `openssl rand -hex 32` produces 32 random bytes in hex; use a separate value for `KAVORA_OWNER_SECRET` and `KAVORA_PLUGIN_ENCRYPTION_KEY`. OAuth credentials and all service-role/provider keys must stay server-only. Full variable descriptions and provider callback setup are in [`.env.example`](.env.example) and the [plugin connection guide](docs/plugins/CONNECTIONS.md).

Some optional services can remain unconfigured during local development. Web Search requires Tavily; verified accounts and durable persistence require Supabase; plugin connections additionally require encryption and provider OAuth configuration. Apply the relevant tracked Supabase migrations before using the corresponding production-backed feature.

### 3. Start the app

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Development checks

```bash
npm run typecheck  # TypeScript checks
npm run lint       # ESLint
npm run test       # Vitest suite
npm run build      # Production build
npm run check      # Typecheck, lint, tests, and build
```

## Project docs

- [System architecture](docs/ARCHITECTURE.md)
- [Plugin contracts](docs/plugins/CONTRACTS.md)
- [Plugin orchestration and policy](docs/plugins/ORCHESTRATION.md)
- [OAuth connections and key rotation](docs/plugins/CONNECTIONS.md)
- [Chat and plugin tool calling](docs/plugins/CHAT-TOOL-CALLING.md)
- [Voice dictation](docs/VOICE-DICTATION.md)
- [Multimodal attachments](docs/MULTIMODAL-ATTACHMENTS.md)
- [Deep Research and Autopilot notes](docs/AUTOPILOT.md)
