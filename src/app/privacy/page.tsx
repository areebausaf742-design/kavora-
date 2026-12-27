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
 * Keep every statement aligned with behaviour that exists in this repository.
 * This is a factual product notice, not a lawyer-reviewed compliance policy.
 */
export default function PrivacyPage() {
  return (
    <main className="kv-legal">
      <h1>Privacy</h1>
      <p className="kv-legal-lead">
        This page describes what the deployed Kavora application does with your data. It is a
        factual description of the implementation, not a substitute for legal advice.
      </p>

      <section>
        <h2>What is stored</h2>
        <ul>
          <li>
            <strong>Chats and messages.</strong> Saved in your browser and, when the deployment
            has a database configured, synchronized to the workspace backend
            (<code>kavora_threads</code> and <code>kavora_messages</code>).
          </li>
          <li>
            <strong>Memory documents.</strong> Stored only when you add them to the Memory Vault.
            Server-side memory sync is off unless the deployment operator enables it.
          </li>
          <li>
            <strong>Settings.</strong> Theme, composer defaults, and other preferences are kept in
            browser storage. If you sign in, they may also be saved to your account.
          </li>
          <li>
            <strong>Anonymous workspace cookie.</strong> A signed, <code>HttpOnly</code> cookie
            identifies your workspace so one browser cannot read another workspace&apos;s chats. It
            contains a random identifier and an expiry time, not your prompt or email address.
          </li>
        </ul>
      </section>

      <section>
        <h2>Who processes your requests</h2>
        <p>
          Generating an answer requires sending the conversation content and selected mode to an AI
          provider configured by the Kavora deployment. When no provider key is configured and
          the built-in keyless fallback is enabled, Kavora sends the conversation content to
          Pollinations (gen.pollinations.ai), a third-party AI service. Without
          <code>POLLINATIONS_API_KEY</code>, that request is anonymous and is subject to
          Pollinations&apos; own terms and retention practices. Do not enter information you would
          not want processed by that service. The Kavora, Kavora Pro, and Kavora Light options are
          product modes; the upstream provider can change as routing and availability change.
        </p>
        <p>
          Turning on Web Search sends a derived search query to the configured search provider and
          retrieves result snippets. Deep Research may additionally retrieve the public pages it
          cites. Those services process requests under their own terms and retention policies.
        </p>
      </section>

      <section>
        <h2>What is deliberately avoided</h2>
        <ul>
          <li>
            Source favicons are rendered from a local monogram endpoint, so displaying results does
            not tell the destination site what you searched for.
          </li>
          <li>No advertising or cross-site tracking scripts are loaded by this application.</li>
          <li>
            Signed-in settings requests are sent to the configured Supabase project only; no
            third-party analytics endpoint receives their contents.
          </li>
        </ul>
      </section>

      <section>
        <h2>Exporting and deleting your data</h2>
        <p>
          Settings → Data controls can export a JSON archive containing chats, memories, and
          settings, or delete all chats. Settings → Privacy can delete chats, clear memory, or
          delete all application data for the current workspace. They request deletion from the
          configured workspace backend and clear the corresponding browser data only after that
          request succeeds. If the backend is not configured or a deletion request fails, the data
          remains. Kavora does not currently expose an account-authentication deletion control.
        </p>
      </section>

      <section>
        <h2>Retention and legal review</h2>
        <p>
          Chats persist until you delete them. Request logs and provider-side retention are
          controlled by the hosting, AI, search, and page-retrieval providers rather than this
          codebase. This notice has not been reviewed by a lawyer and makes no compliance claim,
          including GDPR or CCPA adequacy. Operators deploying Kavora publicly should complete that
          review before relying on this page as their privacy policy.
        </p>
      </section>

      <p className="kv-legal-foot">
        <Link href="/terms">Terms of use</Link>
        <Link href="/">Back to Kavora</Link>
      </p>
    </main>
  );
}
