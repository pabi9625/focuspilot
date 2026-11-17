/**
 * Design tokens — the single source of truth for colours (docs/ui/README.md).
 * tailwind.config.ts builds its theme from this; charts (Recharts needs raw values) import it too.
 * The "design-derived" group are colours used in dashboard.dc.html / calendar.dc.html that the
 * README table doesn't name.
 */
export const colors = {
  ink: { DEFAULT: '#15171A', 2: '#2A2E35', 3: '#3D4250' },
  muted: '#4A4F57',
  subtle: '#5F6368',
  bg: '#F7F7F5',
  surface: '#FFFFFF',
  line: { DEFAULT: '#E6E6E1', 2: '#D9D9D3' },
  fill: '#F1F1EE',
  primary: { DEFAULT: '#2F5BEA', ink: '#1E3FAF', soft: '#EEF2FE' },
  planned: { DEFAULT: '#DCE4FD', line: '#B9C8FA' },
  partly: { DEFAULT: '#C9D4FA', line: '#A9BAF6' },
  warn: { DEFAULT: '#E8590C', ink: '#A63F06', soft: '#FFF4EC', line: '#F3C9AE' },
  free: { DEFAULT: '#D5EEF1', line: '#A9DCE3', ink: '#0B6E7D', soft: '#E6F4F6' },
  event: { DEFAULT: '#E9E9E4', line: '#D6D6CF' },
  off: { DEFAULT: '#EEEEEA', 2: '#F7F7F4', cell: '#E3E3DE' },
  // design-derived
  track: '#EDEDE9',
  divider: '#EFEFEB',
  gridline: '#F0F0EC',
  chart: { planned: '#C9CCD1' },
} as const;

export const offStripes = `repeating-linear-gradient(135deg, ${colors.off.DEFAULT} 0 6px, ${colors.off[2]} 6px 12px)`;
export const offStripesSmall = `repeating-linear-gradient(135deg, ${colors.off.cell} 0 3px, ${colors.off[2]} 3px 6px)`;
/** Calendar hour lines every 52px (calendar.dc.html). */
export const hourLines = `repeating-linear-gradient(to bottom, transparent 0, transparent 51px, ${colors.gridline} 51px, ${colors.gridline} 52px)`;

/** Heatmap cell colour for a completion rate 0–1 (dashboard.dc.html). */
export function heatColor(rate: number): string {
  const alpha = (0.08 + Math.max(0, Math.min(1, rate)) * 0.92).toFixed(2);
  return `rgba(47, 91, 234, ${alpha})`; // primary
}
