type LogoProps = { size?: number; textClassName?: string };

/** FocusPilot mark (a heading line climbing to an amber beacon) + condensed wordmark. */
export function Logo({ size = 28, textClassName = 'text-[19px]' }: LogoProps) {
  return (
    <div className="flex items-center gap-2">
      <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
        <rect width="28" height="28" rx="7" className="fill-primary" />
        <path d="M6.5 20.5 L13 14 L16 17 L20 13" fill="none" className="stroke-surface" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="21.5" cy="8.5" r="2.6" className="fill-beacon" />
      </svg>
      <span className={`font-display font-bold tracking-tight ${textClassName}`}>FocusPilot</span>
    </div>
  );
}
