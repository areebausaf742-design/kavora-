/** Kavora logomark, drawn from the same strokes as `src/app/icon.svg`. */
export function KavoraMark({ size = 28, framed = true }: { size?: number; framed?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="kl-mark"
    >
      {framed ? (
        <rect
          x="0.5"
          y="0.5"
          width="31"
          height="31"
          rx="8"
          fill="#141416"
          stroke="rgba(255,255,255,0.10)"
        />
      ) : null}
      <g transform="translate(2 2)" stroke="#D9B98C" strokeWidth="2.1" strokeLinecap="round">
        <path d="M8 6.5v15M9 14.5 18.5 6M9.5 14l9.5 8" />
        <path d="m15.5 10.5 4-4M15.5 18l4 4" strokeOpacity="0.65" />
      </g>
    </svg>
  );
}

export function ArrowIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="kl-arrow"
    >
      <path
        d="M3.5 8h9M8.5 4l4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
