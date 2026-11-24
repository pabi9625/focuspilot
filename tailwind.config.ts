import type { Config } from 'tailwindcss';
import { colors, hourLines, offStripes, offStripesSmall } from './lib/ui/tokens';

// Design tokens from docs/ui/README.md (defined once in lib/ui/tokens.ts).
// Use these everywhere — no ad-hoc hex values in components.
export default {
  content: ['./entrypoints/**/*.{html,ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors,
      backgroundImage: {
        'off-stripes': offStripes,
        'off-stripes-sm': offStripesSmall,
        'hour-lines': hourLines,
        'heat-scale': `linear-gradient(90deg, ${colors.fill}, ${colors.primary.DEFAULT})`,
      },
      fontFamily: {
        sans: ['Barlow', 'system-ui', 'sans-serif'],
        display: ['"Barlow Semi Condensed"', 'Barlow', 'sans-serif'],
      },
      borderRadius: {
        card: '12px',
        btn: '8px',
        input: '6px',
        strip: '6px',
        soft: '16px',
      },
      keyframes: {
        beacon: { '0%, 100%': { opacity: '1' }, '50%': { opacity: '0.45' } },
      },
      animation: {
        beacon: 'beacon 2.4s ease-in-out infinite',
      },
      minHeight: {
        touch: '44px',
      },
      height: {
        touch: '44px',
      },
      width: {
        touch: '44px',
      },
    },
  },
  plugins: [],
} satisfies Config;
