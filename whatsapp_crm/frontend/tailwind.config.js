/** @type {import('tailwindcss').Config} */
export default {
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    theme: {
        extend: {
            colors: {
                'neu-base': '#2a2a2e',
                'neu-surface': '#303035',
                'neu-surface-2': '#353539',
                'neu-surface-3': '#3a3a3f',
                'accent': '#00c2ff',
                'accent-hover': '#33d1ff',
                'accent-2': '#6c5ce7',
                'neu-text': '#f0f0f0',
                'neu-muted': '#a0a0a8',
                'neu-dim': '#6a6a72',
            },
            borderRadius: {
                'neu': '16px',
                'neu-sm': '12px',
                'neu-lg': '20px',
                'neu-xl': '24px',
            },
            boxShadow: {
                'neu-raised': '6px 6px 12px rgba(0,0,0,0.50), -6px -6px 12px rgba(255,255,255,0.05)',
                'neu-raised-sm': '3px 3px 6px rgba(0,0,0,0.50), -3px -3px 6px rgba(255,255,255,0.05)',
                'neu-raised-lg': '10px 10px 20px rgba(0,0,0,0.50), -10px -10px 20px rgba(255,255,255,0.05)',
                'neu-inset': 'inset 3px 3px 6px rgba(0,0,0,0.50), inset -3px -3px 6px rgba(255,255,255,0.05)',
                'neu-inset-sm': 'inset 2px 2px 4px rgba(0,0,0,0.50), inset -2px -2px 4px rgba(255,255,255,0.05)',
                'neu-hover': '8px 8px 16px rgba(0,0,0,0.65), -8px -8px 16px rgba(255,255,255,0.08)',
                'neu-pressed': 'inset 4px 4px 8px rgba(0,0,0,0.50), inset -4px -4px 8px rgba(255,255,255,0.05)',
                'accent-glow': '0 0 15px rgba(0, 194, 255, 0.25)',
            },
            fontFamily: {
                sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
            },
        },
    },
    plugins: [],
}
