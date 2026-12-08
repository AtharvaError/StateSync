import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    react(),
    tailwind(),
    VitePWA({
      registerType: 'prompt',
      manifest: {
        name: 'StateSync',
        short_name: 'StateSync',
        display: 'standalone',
        start_url: '/',
        background_color: '#f6f4ef',
        theme_color: '#f6f4ef',
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        // The scanner's .wasm must be precached or Light Beam breaks offline.
        globPatterns: ['**/*.{js,css,html,svg,wasm,woff2}'],
        maximumFileSizeToCacheInBytes: 3_000_000,
        navigateFallbackDenylist: [/^\/api\//],
        // First visit: take control at once, so "works offline" is true without a reload.
        clientsClaim: true,
      },
    }),
  ],
})
