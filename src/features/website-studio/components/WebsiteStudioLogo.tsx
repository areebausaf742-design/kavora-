import '@/styles/website-studio-logo.css';

/** A restrained browser-window mark for Website Studio entry points. */
export function WebsiteStudioLogo({ className = '' }: { className?: string }) {
  return (
    <span className={`website-studio-logo ${className}`.trim()} aria-hidden="true">
      <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" focusable="false">
        <rect x="13" y="15" width="38" height="34" rx="5" stroke="currentColor" strokeWidth="2" />
        <path d="M13 25h38M21 33h12M21 40h20" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <circle cx="20" cy="20" r="1" fill="currentColor" />
        <circle cx="25" cy="20" r="1" fill="currentColor" />
      </svg>
    </span>
  );
}
