import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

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
