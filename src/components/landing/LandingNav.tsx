'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';

import { CHAT_HREF, NAV_LINKS } from './content';
import { ArrowIcon, KavoraMark } from './KavoraMark';

/** Floating navigation. Client-only for the scrolled state and the mobile menu. */
export function LandingNav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const menuId = useId();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onResize = () => {
      if (window.innerWidth > 760) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  return (
    <header className="kl-nav-wrap" data-scrolled={scrolled || open ? 'true' : 'false'}>
      <nav className="kl-nav" aria-label="Primary">
        <Link href="/" className="kl-brand" aria-label="Kavora home">
          <KavoraMark size={28} />
          <span>Kavora</span>
        </Link>

        <ul className="kl-nav-links">
          {NAV_LINKS.map((link) => (
            <li key={link.href}>
              <a href={link.href}>{link.label}</a>
            </li>
          ))}
        </ul>

        <div className="kl-nav-actions">
          <Link href={CHAT_HREF} className="kl-btn kl-btn-primary kl-btn-sm">
            Open Kavora
            <ArrowIcon />
          </Link>
          <button
            type="button"
            className="kl-menu-btn"
            aria-expanded={open}
            aria-controls={menuId}
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen((value) => !value)}
          >
            <span className="kl-menu-icon" data-open={open ? 'true' : 'false'} aria-hidden="true">
              <span />
              <span />
            </span>
          </button>
        </div>
      </nav>

      <div
        id={menuId}
        className="kl-mobile-menu"
        data-open={open ? 'true' : 'false'}
        hidden={!open}
      >
        <ul>
          {NAV_LINKS.map((link) => (
            <li key={link.href}>
              <a href={link.href} onClick={() => setOpen(false)}>
                {link.label}
              </a>
            </li>
          ))}
        </ul>
        <Link href={CHAT_HREF} className="kl-btn kl-btn-primary kl-btn-block">
          Open Kavora
          <ArrowIcon />
        </Link>
      </div>
    </header>
  );
}
