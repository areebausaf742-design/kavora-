# Self-hosting Kavora

This quickstart gets Kavora running on your own machine or server. It follows the setup in the [README](../README.md); if anything here and the README disagree, the README is the source of truth.

## Prerequisites

- Node.js 20 or newer and npm (check with `node --version` and `npm --version`)
- A Supabase project (database, auth and storage) with its project URL and anon key
- At least one AI provider API key

## 1. Clone and install

```bash
git clone https://github.com/areebausaf742-design/kavora-.git
cd kavora-
npm install
```

## 2. Configure environment variables

```bash
cp .env.example .env.local
```

Edit `.env.local` and fill in your own values. The variables Kavora expects are:

| Variable | Where to get it |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase dashboard → Project Settings → API → Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase dashboard → Project Settings → API → `anon` public key |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase dashboard → Project Settings → API → `service_role` key (server-only; never expose it in client code) |
| `OPENAI_API_KEY` | Your OpenAI account |
| `ANTHROPIC_API_KEY` | Your Anthropic account |
| `GEMINI_API_KEY` | Google AI Studio |
| `GROQ_API_KEY` | Your Groq account |
| `DEEPSEEK_API_KEY` | Your DeepSeek account |
| `TAVILY_API_KEY` | Your Tavily account (web search) |

Do not commit `.env.local` or paste real keys into issues, screenshots or chat.

## 3. Set up the database

In the Supabase dashboard, open **SQL Editor** and run the SQL files in [`supabase/`](../supabase/) in the order described in the README (schema and migrations first, then Row Level Security policies, then any seed data). Then enable the auth providers you want under **Authentication → Providers**.

## 4. Run it

For local development:

```bash
npm run dev
```

Then open http://localhost:3000.

For a production-style run on your own server:

```bash
npm run build
npm start
```

`npm start` serves the production build on port 3000 by default. Put it behind your usual reverse proxy or process manager if you expose it beyond your own machine, and serve it over HTTPS.

## Troubleshooting

- **The app starts but data does not load** — check that `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in `.env.local` match your Supabase project, and restart the dev server after changing them.
- **Auth redirects fail** — add your local URL (for example `http://localhost:3000`) to the redirect URLs in Supabase **Authentication → URL Configuration**.
- **A provider returns errors** — confirm that provider's API key is set in `.env.local` and that the key is valid; features backed by a provider without a key will not work.
- **Port 3000 is already in use** — stop the other process, or run `npm run dev -- --port 3001` and open that port instead.
