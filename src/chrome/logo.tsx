export function Logo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 200 200"
      role="img"
      aria-label="n6k"
      className={className}
    >
      <defs>
        <linearGradient id="n6k-logo" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ff00ff" />
          <stop offset="100%" stopColor="#00ffff" />
        </linearGradient>
      </defs>
      <g stroke="url(#n6k-logo)" fill="none" strokeLinecap="round">
        <rect x="45" y="35" width="110" height="130" strokeWidth="10" />
        <line x1="65" y1="75" x2="135" y2="75" strokeWidth="6" />
        <line x1="65" y1="110" x2="135" y2="110" strokeWidth="6" />
        <line x1="65" y1="145" x2="135" y2="145" strokeWidth="6" />
      </g>
      <circle cx="100" cy="100" r="15" fill="url(#n6k-logo)" />
    </svg>
  );
}
