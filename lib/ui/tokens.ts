/**
 * Design tokens — the single source of truth for colours (docs/ui/README.md, "Flight plan" theme).
 * tailwind.config.ts builds its theme from this; charts (Recharts needs raw values) import it too.
 * `beacon` is reserved for "now": the now-line, the live strip edge and the active check-in.
 */
export const colors = {
  ink: { DEFAULT: '#16203A', 2: '#2B3550', 3: '#46506A' },
  muted: '#4F5872',
  subtle: '#5E6680',
  bg: '#EDF0F3',
  surface: '#FFFFFF',
  line: { DEFAULT: '#DCE1E8', 2: '#C9D0DB' },
  fill: '#E6EAF0',
  primary: { DEFAULT: '#1F3A8A', ink: '#162B66', soft: '#E4E9F7' },
  planned: { DEFAULT: '#DDE4F6', line: '#B7C4EA' },
  partly: { DEFAULT: '#C3CFF0', line: '#9DB0E6' },
  beacon: { DEFAULT: '#F2A516', ink: '#6B4500', soft: '#FFF3D6', line: '#F5CF7A' },
  warn: { DEFAULT: '#D2461C', ink: '#9A2F10', soft: '#FDEEE8', line: '#F1C2B1' },
  free: { DEFAULT: '#DCEEE3', line: '#B2D9C1', ink: '#23663F', soft: '#ECF6F0' },
  event: { DEFAULT: '#E7EAEE', line: '#D3D8DF' },
  off: { DEFAULT: '#E4E8ED', 2: '#F1F3F6', cell: '#DDE2E8' },
  track: '#E1E6ED',
  divider: '#E8ECF1',
  gridline: '#EEF1F5',
  chart: { planned: '#B9C1CF' },
} as const;

export const offStripes = `repeating-linear-gradient(135deg, ${colors.off.DEFAULT} 0 6px, ${colors.off[2]} 6px 12px)`;
export const offStripesSmall = `repeating-linear-gradient(135deg, ${colors.off.cell} 0 3px, ${colors.off[2]} 3px 6px)`;
/** Calendar hour lines every 52px. */
export const hourLines = `repeating-linear-gradient(to bottom, transparent 0, transparent 51px, ${colors.gridline} 51px, ${colors.gridline} 52px)`;

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Heatmap cell colour for a completion rate 0–1: alpha ramp on `primary`. */
export function heatColor(rate: number): string {
  const alpha = (0.08 + Math.max(0, Math.min(1, rate)) * 0.92).toFixed(2);
  const [r, g, b] = hexToRgb(colors.primary.DEFAULT);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
