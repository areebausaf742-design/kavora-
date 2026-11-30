'use client';

/**
 * Settings switch: 46x28 track, 24px thumb, 2px inset, 18px travel.
 * The on color is the text color. The tap target is 44px tall.
 */
export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="kv-settings-toggle"
      data-checked={checked ? 'true' : 'false'}
      onClick={() => onChange(!checked)}
    >
      <span className="kv-settings-toggle-track" aria-hidden="true">
        <span className="kv-settings-toggle-thumb" />
      </span>
    </button>
  );
}
