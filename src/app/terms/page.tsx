import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Terms',
  description:
    'The terms that apply to using Kavora, including acceptable use, model output limits, and provider responsibility.',
  alternates: { canonical: '/terms' },
};

/**
 * Terms of use. Describes the real behaviour and limits of the deployed app;
 * like the privacy page, it is not a lawyer-reviewed contract and says so.
 */
export default function TermsPage() {
  return (
    <main className="kv-legal">
      <h1>Terms of use</h1>
      <p className="kv-legal-lead">
        By using Kavora you agree to the terms below. They describe how the application behaves and
        what it does not promise.
      </p>

      <section>
        <h2>Answers can be wrong</h2>
        <p>
          Kavora generates text with large language models. Output may be incomplete, out of date, or
          incorrect, and it must not be treated as professional advice. Web Search and Deep Research
          results are labelled with their sources so you can check them; a citation means the source
          was retrieved, not that it agrees with the answer.
        </p>
      </section>

      <section>
        <h2>Acceptable use</h2>
        <ul>
          <li>Do not use Kavora to break the law or to infringe someone else&apos;s rights.</li>
          <li>
            Do not attempt to bypass rate limits, quotas, or authentication, or to use the service to
            attack other systems.
          </li>
          <li>
            Do not use the research features as a proxy to reach private networks or to scrape sites
            in violation of their terms.
          </li>
        </ul>
      </section>

      <section>
        <h2>Your keys and your account</h2>
        <p>
          If you or an API client you use supplies a provider API key with a request, you are
          responsible for that key and for the charges your provider bills you. Keys sent with a
          request are used only to authenticate that request and are not written to the database.
        </p>
      </section>

      <section>
        <h2>Availability and changes</h2>
        <p>
          The service is provided as-is, without warranty, and may change or be unavailable at any
          time — including when an upstream model or search provider fails. Requests are rate limited
          to keep the service usable for everyone.
        </p>
      </section>

      <section>
        <h2>Legal review</h2>
        <p>
          These terms have not been reviewed by a lawyer and make no compliance claim. Operators
          deploying Kavora publicly should obtain that review and adapt this page to their
          jurisdiction and business model.
        </p>
      </section>

      <p className="kv-legal-foot">
        <Link href="/privacy">Privacy</Link>
        <Link href="/">Back to Kavora</Link>
      </p>
    </main>
  );
}
