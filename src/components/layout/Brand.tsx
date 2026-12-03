export function Brand() {
  return (
    <span className="kv-brand" aria-label="Kavora workspace">
      <span className="kv-brand-mark" aria-hidden="true">
        <svg viewBox="0 0 28 28" fill="none" focusable="false">
          <path d="M8 6.5v15M9 14.5 18.5 6M9.5 14l9.5 8" />
          <path className="kv-brand-mark-cut" d="m15.5 10.5 4-4M15.5 18l4 4" />
        </svg>
      </span>
      <span className="kv-wordmark">Kavora</span>
    </span>
  );
}
