'use client';

import { Search, X } from 'lucide-react';

/**
 * Settings search bar: 44px tall pill, 18px icon, 15px text.
 * Static in normal top page flow directly below the header on all
 * viewports (see settings.css), so it never overlaps content or the
 * virtual keyboard.
 */
export function SettingsSearch({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="kv-settings-search-wrap">
      <div className="kv-settings-search">
        <Search className="kv-settings-search-icon" strokeWidth={1.75} aria-hidden="true" />
        <input
          type="search"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="Search settings"
          aria-label="Search settings"
          className="kv-settings-search-input"
        />
        {value ? (
          <button
            type="button"
            className="kv-settings-search-clear"
            aria-label="Clear search"
            onClick={() => onChange('')}
          >
            <X className="kv-settings-search-clear-icon" strokeWidth={2} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
