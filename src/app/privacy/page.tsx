import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Privacy',
  description:
    'What Kavora stores, where it is stored, which third parties process requests, and how to delete your data.',
  alternates: { canonical: '/privacy' },
};

/**
 * Privacy notice.
 *
 * Every statement below describes behaviour that exists in this repository
 * today (see the referenced modules). It is deliberately factual and short:
 * it is NOT a lawyer-reviewed policy, and the final section says so. Adding a
 * claim here that the code does not implement would make the page false.
 */
export default function PrivacyPage() {
  return (
    <main className="kv-legal">
      <h1>Privacy</h1>
      <p className="kv-legal-lead">
        This page describes what the deployed Kavora application actually does with your data.
        It is a factual description of the implementation, not a substitute for legal advice.
      </p>

      <section>
        <h2>What is stored</h2>
        <ul>
          <li>
            <strong>Chats, messages, and artifacts.</strong> Saved in your browser and, when the
            deployment has a database configured, synchronized to the workspace backend
            (<code>kavora_threads</code>, <code>kavora_messages</code>, <code>kavora_artifacts</code>).
          </li>
          <li>
            <strong>Memory documents.</strong> Only if you add them to the Memory Vault. Server-side
            memory sync is off unless the operator enables it.
          </li>
          <li>
            <strong>Settings.</strong> Theme, composer defaults, and other preferences are kept in
            browser storage. If you sign in, they are also saved to your account.
          </li>
          <li>
            <strong>Anonymous workspace cookie.</strong> A signed, <code>HttpOnly</code> cookie that
            identifies your workspace so one browser cannot read another workspace&apos;s chats. It
            contains no personal information.
          </li>
          <li>
            <strong>Provider keys you enter.</strong> API keys you paste into the Provider Hub stay
            in your browser session storage by default and are sent only with the request that uses
            them. They are not written to the database.
          </li>
        </ul>
      </section>

      <section>
        <h2>Who processes your requests</h2>
        <p>
          Generating an answer requires sending your prompt to the model provider selected for that
          turn (for example Google Gemini, OpenAI, Anthropic, Groq, OpenRouter, or the keyless
          built-in lane). Turning on Web Search sends your query to the search provider (Tavily) and
          retrieves result snippets; Deep Research additionally fetches the pages it cites.
        </p>
        <p>
          If you use your own provider key, the request goes to that provider under your account. If
          the operator&apos;s key is used, it goes to the same provider under the operator&apos;s
          account. Each provider processes the request under its own terms.
        </p>
      </section>

      <section>
        <h2>What is deliberately avoided</h2>
        <ul>
          <li>
            Source favicons are rendered from a local monogram endpoint, so viewing results does not
            tell the destination site what you searched for.
          </li>
          <li>No advertising or cross-site tracking scripts are loaded by this application.</li>
          <li>
            Signed-in settings requests are sent to the configured Supabase project only; no
            third-party analytics endpoint receives them.
          </li>
        </ul>
      </section>

      <section>
        <h2>Deleting your data</h2>
        <p>
          Settings → Data controls can export a conversation, delete all chats, delete memory
          documents, or delete everything. Password-protected accounts can also delete their account
          data there. Deleting is immediate and does not keep a recoverable copy in the application
          database.
        </p>
      </section>

      <section>
        <h2>Retention and legal review</h2>
        <p>
          Chats persist until you delete them. Request logs and provider-side retention are
          controlled by the hosting and model providers, not by this codebase. This notice has not
          been reviewed by a lawyer, and it makes no compliance claim (for example GDPR or CCPA
          adequacy). Operators deploying Kavora publicly should complete that review before relying
          on this page as their privacy policy.
        </p>
      </section>

      <p className="kv-legal-foot">
        <Link href="/terms">Terms of use</Link>
        <Link href="/">Back to Kavora</Link>
      </p>
    </main>
  );
}
