import type { Config } from 'tailwindcss';

// Design tokens from docs/ui/README.md. Use these everywhere — no ad-hoc hex values in components.
export default {
  content: ['./entrypoints/**/*.{html,ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: { DEFAULT: '#15171A', 2: '#2A2E35', 3: '#3D4250' },
        muted: '#4A4F57',
        subtle: '#5F6368',
        bg: '#F7F7F5',
        surface: '#FFFFFF',
        line: { DEFAULT: '#E6E6E1', 2: '#D9D9D3' },
        fill: '#F1F1EE',
        primary: { DEFAULT: '#2F5BEA', ink: '#1E3FAF', soft: '#EEF2FE' },
        planned: { DEFAULT: '#DCE4FD', line: '#B9C8FA' },
        partly: '#C9D4FA',
        warn: { DEFAULT: '#E8590C', ink: '#A63F06', soft: '#FFF4EC', line: '#F3C9AE' },
        free: { DEFAULT: '#D5EEF1', line: '#A9DCE3', ink: '#0B6E7D' },
        event: { DEFAULT: '#E9E9E4', line: '#D6D6CF' },
        off: { DEFAULT: '#EEEEEA', 2: '#F7F7F4' },
      },
      backgroundImage: {
        'off-stripes':
          'repeating-linear-gradient(135deg, #EEEEEA 0 6px, #F7F7F4 6px 12px)',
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
