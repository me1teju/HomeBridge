import tailwindcss from '@tailwindcss/vite';
import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import solid from 'vite-plugin-solid';
import pkg from './package.json' with { type: 'json' };

export default defineConfig(({ mode }) => {
  // In development the server is reached through this dev server (no CORS needed).
  const server = loadEnv(mode, process.cwd(), '').HB_SERVER || 'http://127.0.0.1:8080';
  const proxy = { '/v1': { target: server, ws: true } };
  return {
    define: { __APP_VERSION__: JSON.stringify(pkg.version) },
    server: { port: 5175, proxy, fs: { allow: ['../..'] } },
    preview: { port: 5175, proxy },
    plugins: [
      solid(),
      tailwindcss(),
      VitePWA({
        // A new version is switched to only while nobody is logged in (lib/updates.ts).
        registerType: 'prompt',
        injectRegister: false,
        workbox: {
          // The app itself is kept for bad network; answers from the server never are.
          globPatterns: ['**/*.{js,css,html,png,wav}'],
          navigateFallbackDenylist: [/^\/v1\//],
        },
        manifest: {
          name: 'Hello Bheta Kiosk',
          short_name: 'Hello Bheta',
          display: 'fullscreen',
          theme_color: '#1b2a41',
          background_color: '#f4f6f9',
          icons: [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          ],
        },
      }),
    ],
  };
});
