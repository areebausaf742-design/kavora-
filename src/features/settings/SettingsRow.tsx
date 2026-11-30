'use client';

import Link from 'next/link';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { Toggle } from './Toggle';

export interface SettingsRowProps {
  label: string;
  value?: string;
  icon?: LucideIcon;
  /** When set, a 24px avatar with these initials replaces the icon. */
  avatarInitials?: string;
  href?: string;
  onClick?: () => void;
  toggle?: { checked: boolean; onChange: (checked: boolean) => void };
  danger?: boolean;
  highlight?: boolean;
  ariaLabel?: string;
}

/**
 * One 52px settings row: 20px icon, 17px label, optional muted value and
 * chevron (or a switch). Renders as a link, a button, or a plain row for
 * switch rows so interactive elements never nest.
 */
export function SettingsRow({
  label,
  value,
  icon: Icon,
  avatarInitials,
  href,
  onClick,
  toggle,
  danger,
  highlight,
  ariaLabel,
}: SettingsRowProps) {
  const className = [
    'kv-settings-row',
    danger ? 'is-danger' : '',
    highlight ? 'is-highlight' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const accessibleLabel = ariaLabel ?? label;

  const content = (
    <>
      {avatarInitials ? (
        <span className="kv-settings-avatar" aria-hidden="true">
          {avatarInitials}
        </span>
      ) : Icon ? (
        <Icon className="kv-settings-row-icon" strokeWidth={1.75} aria-hidden="true" />
      ) : null}
      <span className="kv-settings-row-label">{label}</span>
      <span className="kv-settings-row-end">
        {value ? <span className="kv-settings-row-value">{value}</span> : null}
        {toggle ? (
          <Toggle checked={toggle.checked} onChange={toggle.onChange} label={accessibleLabel} />
        ) : href || onClick ? (
          <ChevronRight className="kv-settings-row-chevron" strokeWidth={2} aria-hidden="true" />
        ) : null}
      </span>
    </>
  );

  if (href) {
    return (
      <Link href={href} className={className} aria-label={accessibleLabel}>
        {content}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" className={className} onClick={onClick} aria-label={accessibleLabel}>
        {content}
      </button>
    );
  }
  return (
    <div className={className} aria-label={accessibleLabel}>
      {content}
    </div>
  );
}
