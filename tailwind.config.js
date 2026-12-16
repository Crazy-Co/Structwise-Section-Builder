/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: '#022B3A',
        navy2: '#04384C',
        teal: '#1F7A8C',
        accent: '#BFDBF7',
        bg: '#F5F7FA',
        ink: '#172B3A',
        line: '#DCE3EC',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: { '2xs': ['10px', '13px'], '3xs': ['9px', '11px'] },
    },
  },
  plugins: [],
};
