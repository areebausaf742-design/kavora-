import Link from 'next/link';

import { CHAT_HREF, NAV_LINKS } from './content';
import { KavoraMark } from './KavoraMark';

export function LandingFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="kl-footer">
      <div className="kl-container kl-footer-inner">
        <div className="kl-footer-brand">
          <Link href="/" className="kl-brand" aria-label="Kavora home">
            <KavoraMark size={26} />
            <span>Kavora</span>
          </Link>
          <p>An AI workspace for research, reasoning and building.</p>
        </div>
        <nav aria-label="Footer" className="kl-footer-nav">
          <ul>
            {NAV_LINKS.map((link) => (
              <li key={link.href}>
                <a href={link.href}>{link.label}</a>
              </li>
            ))}
            <li>
              <Link href={CHAT_HREF}>Open Kavora</Link>
            </li>
          </ul>
          <ul>
            <li>
              <Link href="/privacy">Privacy</Link>
            </li>
            <li>
              <Link href="/terms">Terms</Link>
            </li>
          </ul>
        </nav>
      </div>
      <div className="kl-container kl-footer-base">
        <span>© {year} Kavora</span>
      </div>
    </footer>
  );
}
