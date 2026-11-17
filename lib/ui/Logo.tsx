type LogoProps = { size?: number; textClassName?: string };

/** FocusPilot mark + wordmark, as in every design file. */
export function Logo({ size = 28, textClassName = 'text-[17px]' }: LogoProps) {
  return (
    <div className="flex items-center gap-2.5">
      <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
        <rect width="28" height="28" rx="8" className="fill-primary" />
        <path
          d="M8 18l5-9 3 6 2-3 3 6"
          fill="none"
          className="stroke-surface"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className={`font-display font-bold ${textClassName}`}>FocusPilot</span>
    </div>
  );
}
