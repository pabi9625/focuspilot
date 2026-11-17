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
        sans: ['Inter', 'system-ui', 'sans-serif'],
        display: ['"Space Grotesk"', 'Inter', 'sans-serif'],
      },
      borderRadius: {
        card: '14px',
        btn: '10px',
        input: '8px',
      },
      letterSpacing: {
        caps: '0.06em',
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
