import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

function parseEnvFirebase(env: Record<string, string>) {
  const rawJson =
    env.FIREBASE_CONFIG?.trim() ||
    env.FIREBASE_CONFIG_JSON?.trim() ||
    env.VITE_FIREBASE_CONFIG?.trim() ||
    '';
  if (rawJson) {
    try {
      const p = JSON.parse(rawJson) as Record<string, unknown>;
      const projectId = String(p.projectId || '').trim();
      const apiKey = String(p.apiKey || '').trim();
      const appId = String(p.appId || '').trim();
      const authDomain = String(p.authDomain || (projectId ? `${projectId}.firebaseapp.com` : '')).trim();
      if (projectId && apiKey && appId && authDomain) {
        return {
          projectId,
          apiKey,
          appId,
          authDomain,
          firestoreDatabaseId:
            env.FIREBASE_FIRESTORE_DATABASE_ID?.trim() ||
            env.VITE_FIREBASE_FIRESTORE_DATABASE_ID?.trim() ||
            String(p.firestoreDatabaseId || '(default)').trim() ||
            '(default)',
          storageBucket:
            env.FIREBASE_STORAGE_BUCKET?.trim() ||
            env.VITE_FIREBASE_STORAGE_BUCKET?.trim() ||
            String(p.storageBucket || '').trim(),
          messagingSenderId:
            env.FIREBASE_MESSAGING_SENDER_ID?.trim() ||
            env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() ||
            String(p.messagingSenderId || '').trim(),
          measurementId:
            env.FIREBASE_MEASUREMENT_ID?.trim() ||
            env.VITE_FIREBASE_MEASUREMENT_ID?.trim() ||
            String(p.measurementId || '').trim(),
        };
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  const projectId = env.FIREBASE_PROJECT_ID?.trim() || env.VITE_FIREBASE_PROJECT_ID?.trim() || '';
  const apiKey = env.FIREBASE_API_KEY?.trim() || env.VITE_FIREBASE_API_KEY?.trim() || '';
  const appId = env.FIREBASE_APP_ID?.trim() || env.VITE_FIREBASE_APP_ID?.trim() || '';
  const authDomain =
    env.FIREBASE_AUTH_DOMAIN?.trim() ||
    env.VITE_FIREBASE_AUTH_DOMAIN?.trim() ||
    (projectId ? `${projectId}.firebaseapp.com` : '');

  if (projectId && apiKey && appId && authDomain) {
    return {
      projectId,
      apiKey,
      appId,
      authDomain,
      firestoreDatabaseId:
        env.FIREBASE_FIRESTORE_DATABASE_ID?.trim() ||
        env.VITE_FIREBASE_FIRESTORE_DATABASE_ID?.trim() ||
        '(default)',
      storageBucket:
        env.FIREBASE_STORAGE_BUCKET?.trim() || env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || '',
      messagingSenderId:
        env.FIREBASE_MESSAGING_SENDER_ID?.trim() ||
        env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() ||
        '',
      measurementId:
        env.FIREBASE_MEASUREMENT_ID?.trim() || env.VITE_FIREBASE_MEASUREMENT_ID?.trim() || '',
    };
  }
  return null;
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), '');
  const envFirebase = parseEnvFirebase(env);
  const envPushVapid =
    env.FIREBASE_PUSH_VAPID_KEY?.trim() ||
    env.VITE_FIREBASE_PUSH_VAPID_KEY?.trim() ||
    env.FIREBASE_VAPID_KEY?.trim() ||
    env.VITE_FIREBASE_VAPID_KEY?.trim() ||
    env.VAPID_PUBLIC_KEY?.trim() ||
    env.VITE_VAPID_PUBLIC_KEY?.trim() ||
    '';

  const envPushConfig = {
    apiKey:
      env.FIREBASE_PUSH_API_KEY?.trim() ||
      env.VITE_FIREBASE_PUSH_API_KEY?.trim() ||
      envFirebase?.apiKey ||
      '',
    projectId:
      env.FIREBASE_PUSH_PROJECT_ID?.trim() ||
      env.VITE_FIREBASE_PUSH_PROJECT_ID?.trim() ||
      envFirebase?.projectId ||
      '',
    messagingSenderId:
      env.FIREBASE_PUSH_MESSAGING_SENDER_ID?.trim() ||
      env.VITE_FIREBASE_PUSH_MESSAGING_SENDER_ID?.trim() ||
      envFirebase?.messagingSenderId ||
      '',
    appId:
      env.FIREBASE_PUSH_APP_ID?.trim() ||
      env.VITE_FIREBASE_PUSH_APP_ID?.trim() ||
      envFirebase?.appId ||
      '',
    vapidKey: envPushVapid,
  };

  const envCloudinaryPublic = {
    cloudName:
      env.VITE_CLOUDINARY_CLOUD_NAME?.trim() || env.CLOUDINARY_CLOUD_NAME?.trim() || '',
    uploadPreset:
      env.VITE_CLOUDINARY_UPLOAD_PRESET?.trim() || env.CLOUDINARY_UPLOAD_PRESET?.trim() || '',
  };

  return {
    define: {
      __ENV_FIREBASE_CONFIG__: JSON.stringify(envFirebase),
      __ENV_PUSH_CONFIG__: JSON.stringify(envPushConfig),
      __ENV_CLOUDINARY_PUBLIC__: JSON.stringify(envCloudinaryPublic),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        manifestFilename: 'manifest.json',
        includeAssets: [
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: 'School Management System',
          short_name: 'BMAR School',
          description:
            'Single-School Management Portal for Students, Guardians, Teachers & Administration',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          orientation: 'portrait',
          background_color: '#0B1120',
          theme_color: '#065F46',
          lang: 'bn',
          dir: 'ltr',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,jpg,svg,woff,woff2}'],
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
