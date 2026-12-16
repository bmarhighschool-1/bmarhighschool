import {
  decryptKvJson,
  encryptKvJson,
  isSuperAdminEmailConfigured,
  readEnv,
  readKvStoredIntegrations,
  resolveActiveFirebaseConfigWithKV,
  resolveMessengerEnvWithKV,
} from './messengerCore.js';

const KV_AUTO_VAPID_KEY = 'sms:auto_vapid:enc';

function toBase64UrlBytes(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function ensureAutoVapidKeysWithKV(env = {}) {
  if (!env?.SCHOOL_KV) return null;
  try {
    const raw = await env.SCHOOL_KV.get(KV_AUTO_VAPID_KEY);
    const existing = await decryptKvJson(env, raw, null);
    if (
      existing &&
      typeof existing.publicKey === 'string' &&
      existing.publicKey.length >= 60 &&
      typeof existing.privateKey === 'string' &&
      existing.privateKey.length >= 30
    ) {
      return existing;
    }
  } catch {
    // Regenerate below
  }

  try {
    const keyPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
    const jwkPriv = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
    const publicKey = toBase64UrlBytes(rawPub);
    const privateKey = typeof jwkPriv?.d === 'string' ? jwkPriv.d.trim() : '';
    if (!publicKey || !privateKey) return null;
    const rec = {
      publicKey,
      privateKey,
      createdAt: new Date().toISOString(),
    };
    await env.SCHOOL_KV.put(KV_AUTO_VAPID_KEY, await encryptKvJson(env, rec));
    return rec;
  } catch {
    return null;
  }
}

export const ALLOWED_CLOUDINARY_FOLDERS = new Set([
  'school/banners',
  'school/notices',
  'school/students',
  'school/teachers',
  'school/settings',
  'school/branding',
  'school/library',
  'school/library/covers',
  'school/library/pdfs',
  'school/marksheet',
]);

export function maskSecret(val) {
  if (!val || typeof val !== 'string') return '';
  if (val.length <= 6) return '••••••';
  return `${val.slice(0, 3)}••••••${val.slice(-3)}`;
}

export async function resolvePlatformIntegrationsWithKV(env = {}) {
  const stored = await readKvStoredIntegrations(env);
  const msg = await resolveMessengerEnvWithKV(env);
  const activeFb = await resolveActiveFirebaseConfigWithKV(env);

  const envCloudName = readEnv(env, 'CLOUDINARY_CLOUD_NAME', 'VITE_CLOUDINARY_CLOUD_NAME');
  const envViteCloudName = readEnv(env, 'VITE_CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_CLOUD_NAME');
  const envCloudApiKey = readEnv(env, 'CLOUDINARY_API_KEY');
  const envCloudSecret = readEnv(env, 'CLOUDINARY_API_SECRET');
  const envCloudPreset = readEnv(env, 'CLOUDINARY_UPLOAD_PRESET', 'VITE_CLOUDINARY_UPLOAD_PRESET');

  const cloudinaryCloudName = stored.cloudinaryCloudName || envCloudName;
  const viteCloudinaryCloudName = stored.viteCloudinaryCloudName || envViteCloudName || cloudinaryCloudName;
  const cloudinaryApiKey = stored.cloudinaryApiKey || envCloudApiKey;
  // Server-side Cloudflare Secret takes precedence for security; KV encrypted secret is optional fallback
  const cloudinaryApiSecret = envCloudSecret || stored.cloudinaryApiSecret || '';
  const cloudinaryUploadPreset = stored.cloudinaryUploadPreset || envCloudPreset;

  const whatsappCloudToken = readEnv(env, 'WHATSAPP_CLOUD_TOKEN') || stored.whatsappCloudToken || '';
  const whatsappPhoneNumberId =
    stored.whatsappPhoneNumberId || readEnv(env, 'WHATSAPP_PHONE_NUMBER_ID');

  let vapidPublicKey =
    stored.vapidPublicKey ||
    readEnv(
      env,
      'VAPID_PUBLIC_KEY',
      'VITE_VAPID_PUBLIC_KEY',
      'FIREBASE_VAPID_KEY',
      'VITE_FIREBASE_VAPID_KEY',
      'FIREBASE_PUSH_VAPID_KEY',
      'VITE_FIREBASE_PUSH_VAPID_KEY'
    );
  let vapidPrivateKey = readEnv(env, 'VAPID_PRIVATE_KEY') || stored.vapidPrivateKey || '';
  if (!vapidPublicKey && !vapidPrivateKey && env?.SCHOOL_KV) {
    const autoVapid = await ensureAutoVapidKeysWithKV(env);
    if (autoVapid) {
      vapidPublicKey = autoVapid.publicKey;
      vapidPrivateKey = autoVapid.privateKey;
    }
  }
  const fcmServerKey = readEnv(env, 'FCM_SERVER_KEY') || stored.fcmServerKey || '';

  const fbCfg = activeFb.config || {
    apiKey: '',
    projectId: '',
    messagingSenderId: '',
    appId: '',
  };

  const firebasePushConfig = {
    apiKey: readEnv(env, 'FIREBASE_PUSH_API_KEY', 'VITE_FIREBASE_PUSH_API_KEY') || fbCfg.apiKey || '',
    projectId:
      readEnv(env, 'FIREBASE_PUSH_PROJECT_ID', 'VITE_FIREBASE_PUSH_PROJECT_ID') || fbCfg.projectId || '',
    messagingSenderId:
      readEnv(env, 'FIREBASE_PUSH_MESSAGING_SENDER_ID', 'VITE_FIREBASE_PUSH_MESSAGING_SENDER_ID') ||
      fbCfg.messagingSenderId ||
      '',
    appId: readEnv(env, 'FIREBASE_PUSH_APP_ID', 'VITE_FIREBASE_PUSH_APP_ID') || fbCfg.appId || '',
    vapidKey: vapidPublicKey,
  };

  const cloudinarySignedReady = Boolean(
    (cloudinaryCloudName || viteCloudinaryCloudName) && cloudinaryApiKey && cloudinaryApiSecret
  );
  const cloudinaryUnsignedReady = Boolean(
    (cloudinaryCloudName || viteCloudinaryCloudName) && cloudinaryUploadPreset
  );

  let cloudinaryStatus = 'not_configured';
  if (cloudinarySignedReady || cloudinaryUnsignedReady) {
    cloudinaryStatus = 'connected';
  } else if (
    cloudinaryCloudName ||
    viteCloudinaryCloudName ||
    cloudinaryApiKey ||
    cloudinaryApiSecret ||
    cloudinaryUploadPreset
  ) {
    cloudinaryStatus = 'configuration_error';
  }

  return {
    ...msg,
    activeFb,
    cloudinaryCloudName,
    viteCloudinaryCloudName,
    cloudinaryApiKey,
    cloudinaryApiSecret,
    cloudinaryApiSecretSource: envCloudSecret
      ? 'cloudflare_secret'
      : stored.cloudinaryApiSecret
        ? 'kv_encrypted'
        : 'unset',
    cloudinaryUploadPreset,
    cloudinarySignedReady,
    cloudinaryUnsignedReady,
    cloudinaryStatus,
    whatsappCloudToken,
    whatsappPhoneNumberId,
    vapidPublicKey,
    vapidPrivateKey,
    fcmServerKey,
    firebasePushConfig,
    updatedAt: stored.updatedAt || null,
    updatedBy: stored.updatedBy || null,
    kvBound: Boolean(env?.SCHOOL_KV),
    superAdminConfigured: isSuperAdminEmailConfigured(env),
    hasConfigEncryptionKey: Boolean(readEnv(env, 'CONFIG_ENCRYPTION_KEY')),
    envSources: {
      firebase: activeFb.source === 'env',
      cloudinary: Boolean(envCloudName || envCloudApiKey || envCloudSecret || envCloudPreset),
      push: Boolean(vapidPublicKey || vapidPrivateKey || fcmServerKey),
      whatsapp: Boolean(whatsappCloudToken || whatsappPhoneNumberId),
      messenger: Boolean(msg.pageAccessToken || msg.pageId || msg.verifyToken || msg.appSecret),
    },
    cloudflareChecklist: {
      vars: {
        FIREBASE_CONFIG_JSON: Boolean(readEnv(env, 'FIREBASE_CONFIG_JSON', 'FIREBASE_CONFIG', 'VITE_FIREBASE_CONFIG')),
        CLOUDINARY_CLOUD_NAME: Boolean(readEnv(env, 'CLOUDINARY_CLOUD_NAME', 'VITE_CLOUDINARY_CLOUD_NAME')),
        CLOUDINARY_API_KEY: Boolean(envCloudApiKey),
        CLOUDINARY_UPLOAD_PRESET: Boolean(envCloudPreset),
      },
      secrets: {
        SUPER_ADMIN_EMAIL: isSuperAdminEmailConfigured(env),
        CLOUDINARY_API_SECRET: Boolean(envCloudSecret),
        CONFIG_ENCRYPTION_KEY: Boolean(readEnv(env, 'CONFIG_ENCRYPTION_KEY')),
        FIREBASE_SERVICE_ACCOUNT_JSON: Boolean(readEnv(env, 'FIREBASE_SERVICE_ACCOUNT_JSON', 'GOOGLE_SERVICE_ACCOUNT_JSON')),
        WHATSAPP_CLOUD_TOKEN: Boolean(readEnv(env, 'WHATSAPP_CLOUD_TOKEN')),
        PAGE_ACCESS_TOKEN: Boolean(readEnv(env, 'PAGE_ACCESS_TOKEN', 'MESSENGER_PAGE_ACCESS_TOKEN', 'FB_PAGE_ACCESS_TOKEN')),
        APP_SECRET: Boolean(readEnv(env, 'APP_SECRET', 'MESSENGER_APP_SECRET', 'FB_APP_SECRET')),
      },
      bindings: {
        SCHOOL_KV: Boolean(env?.SCHOOL_KV),
      },
    },
  };
}

export async function sha1Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const hashBuf = await crypto.subtle.digest('SHA-1', bytes);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function normalizeWhatsappDigits(raw) {
  if (typeof raw !== 'string') return '';
  let digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('01') && digits.length === 11) {
    digits = `88${digits}`;
  } else if (digits.startsWith('8801') && digits.length === 13) {
    // valid BD number
  }
  return digits.length >= 10 && digits.length <= 15 ? digits : '';
}
