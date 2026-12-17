// Pure Web-Standard ES Module for Cloudflare Pages Functions
// Zero Node.js built-ins (no node:crypto, no node:fs, no express).
// Supports Meta Facebook Messenger Graph API v21.0 + Firestore REST API + Firebase Auth + SUPER_ADMIN_EMAIL verification.

export const META_GRAPH_VERSION = 'v21.0';
export const KV_FIREBASE_OVERRIDE_KEY = 'sms:firebase_config';
export const KV_FIREBASE_HISTORY_KEY = 'sms:firebase_history:enc';
export const KV_INTEGRATIONS_KEY = 'sms:integrations:enc';
export const KV_CONFIG_AUDIT_KEY = 'sms:config_audit_logs';

export const ALLOWED_META_TAGS = new Set([
  'CONFIRMED_EVENT_UPDATE',
  'ACCOUNT_UPDATE',
  'POST_PURCHASE_UPDATE',
]);
export const STAFF_ADMIN_ROLES = new Set([
  'super_admin',
  'school_admin',
  'head_teacher',
  'teacher',
  'staff',
  'accountant',
  'receptionist',
]);
export const ALLOWED_USER_ROLES = new Set([
  'super_admin',
  'school_admin',
  'head_teacher',
  'teacher',
  'staff',
  'accountant',
  'receptionist',
  'student',
  'parent',
  'scanner',
]);

export const ALL_MANAGEABLE_PERMISSIONS = new Set([
  'view_dashboard',
  'students_view',
  'students_admission',
  'teachers_manage',
  'class_attendance',
  'daily_eval',
  'exams_marks',
  'finance_fees',
  'finance_ledger',
  'qr_scan',
  'scanner_status',
  'guardian_contact',
  'notices_manage',
  'library_access',
  'personal_portal',
  'settings_manage',
]);

const DEFAULT_ROLE_PERMS_SERVER = {
  super_admin: [...ALL_MANAGEABLE_PERMISSIONS, 'system_settings'],
  school_admin: [...ALL_MANAGEABLE_PERMISSIONS],
  head_teacher: [...ALL_MANAGEABLE_PERMISSIONS],
  teacher: ['view_dashboard', 'students_view', 'class_attendance', 'daily_eval', 'exams_marks', 'qr_scan', 'guardian_contact', 'library_access', 'personal_portal'],
  staff: ['view_dashboard', 'students_view', 'qr_scan', 'library_access', 'personal_portal'],
  accountant: ['view_dashboard', 'students_view', 'finance_fees', 'finance_ledger', 'library_access', 'personal_portal'],
  receptionist: ['view_dashboard', 'students_view', 'students_admission', 'finance_fees', 'qr_scan', 'guardian_contact', 'library_access', 'personal_portal'],
  student: ['library_access', 'personal_portal'],
  parent: ['library_access', 'personal_portal'],
  scanner: ['qr_scan', 'scanner_status'],
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function corsHeaders(origin = '*') {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Hub-Signature-256',
    'Cache-Control': 'no-store',
  };
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(),
      ...extraHeaders,
    },
  });
}

export function textResponse(text, status = 200, extraHeaders = {}) {
  return new Response(String(text ?? ''), {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      ...corsHeaders(),
      ...extraHeaders,
    },
  });
}

export function readEnv(env, ...keys) {
  for (const k of keys) {
    const val = env && typeof env[k] === 'string' ? env[k].trim() : '';
    if (val) return val;
  }
  return '';
}

export function getSuperAdminEmail(env = {}) {
  return readEnv(env, 'SUPER_ADMIN_EMAIL').toLowerCase();
}

export function getSuperAdminUsername(env = {}) {
  return readEnv(env, 'SUPER_ADMIN_USERNAME').toLowerCase() || 'superadmin@sajibmulla';
}

export function isSuperAdminEmailConfigured(env = {}) {
  return Boolean(getSuperAdminEmail(env));
}

function toHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex) {
  const clean = String(hex || '').trim();
  const out = new Uint8Array(new ArrayBuffer(Math.floor(clean.length / 2)));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function getEncryptionSeed(env = {}) {
  return (
    readEnv(env, 'CONFIG_ENCRYPTION_KEY') ||
    readEnv(env, 'SUPER_ADMIN_EMAIL') ||
    'school-kv-encryption-fallback-seed'
  );
}

async function deriveAesKey(env = {}) {
  const raw = await crypto.subtle.digest('SHA-256', encoder.encode(`aes:${getEncryptionSeed(env)}`));
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptKvJson(env, value) {
  const key = await deriveAesKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify(value));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return JSON.stringify({
    v: 2,
    iv: toHex(iv),
    data: toHex(new Uint8Array(cipherBuf)),
  });
}

export async function decryptKvJson(env, raw, fallback) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed?.iv || !parsed?.data) return fallback;
    const key = await deriveAesKey(env);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromHex(parsed.iv) },
      key,
      fromHex(parsed.data)
    );
    return JSON.parse(decoder.decode(plainBuf));
  } catch {
    return fallback;
  }
}

export async function readKvConfigAuditLogs(env) {
  if (!env?.SCHOOL_KV) return [];
  try {
    const raw = await env.SCHOOL_KV.get(KV_CONFIG_AUDIT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object' && parsed.iv && parsed.data) {
      const dec = await decryptKvJson(env, raw, []);
      return Array.isArray(dec) ? dec : [];
    }
    return [];
  } catch {
    return [];
  }
}

export async function appendKvConfigAuditLog(env, entry) {
  if (!env?.SCHOOL_KV) return;
  try {
    const list = await readKvConfigAuditLogs(env);
    const next = Array.isArray(list) ? [...list] : [];
    next.unshift({
      id: `cfg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      action: String(entry.action || 'CONFIG_UPDATE').slice(0, 80),
      module: String(entry.module || 'system_config').slice(0, 60),
      summary: String(entry.summary || '').slice(0, 400),
      actorUid: String(entry.actorUid || '').slice(0, 128),
      actorEmail: String(entry.actorEmail || '').slice(0, 160),
      previousProjectId: entry.previousProjectId ? String(entry.previousProjectId).slice(0, 128) : undefined,
      newProjectId: entry.newProjectId ? String(entry.newProjectId).slice(0, 128) : undefined,
      source: entry.source ? String(entry.source).slice(0, 40) : undefined,
      createdAt: new Date().toISOString(),
    });
    if (next.length > 100) next.length = 100;
    await env.SCHOOL_KV.put(KV_CONFIG_AUDIT_KEY, await encryptKvJson(env, next));
  } catch {
    // non-fatal
  }
}

export function maskFirebaseApiKey(apiKey = '') {
  const clean = String(apiKey || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function validateFirebaseConfigInput(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Firebase configuration payload must be an object.' };
  }
  const projectId = String(raw.projectId || '').trim();
  const apiKey = String(raw.apiKey || '').trim();
  const appId = String(raw.appId || '').trim();
  const authDomain = String(
    raw.authDomain || (projectId ? `${projectId}.firebaseapp.com` : '')
  ).trim();
  const firestoreDatabaseId = String(raw.firestoreDatabaseId || '(default)').trim() || '(default)';
  const storageBucket = String(raw.storageBucket || '').trim();
  const messagingSenderId = String(raw.messagingSenderId || '').trim();
  const measurementId = String(raw.measurementId || '').trim();

  if (!projectId || !apiKey || !appId || !authDomain) {
    return { ok: false, error: 'projectId, appId, apiKey, and authDomain are required.' };
  }
  if (!/^[a-z0-9-]{4,64}$/.test(projectId)) {
    return {
      ok: false,
      error: 'Invalid projectId format (lowercase letters, digits, hyphens, 4–64 chars).',
    };
  }
  if (apiKey.length < 16 || apiKey.length > 200 || /\s/.test(apiKey)) {
    return { ok: false, error: 'Invalid Firebase Web apiKey format.' };
  }
  if (appId.length < 5 || appId.length > 200 || /\s/.test(appId)) {
    return { ok: false, error: 'Invalid Firebase appId format.' };
  }
  if (
    authDomain.length > 200 ||
    !/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(authDomain)
  ) {
    return {
      ok: false,
      error: 'Invalid authDomain hostname (expected e.g. my-project.firebaseapp.com).',
    };
  }
  if (
    firestoreDatabaseId !== '(default)' &&
    !/^[a-z0-9-]{3,64}$/.test(firestoreDatabaseId)
  ) {
    return { ok: false, error: 'Invalid firestoreDatabaseId format.' };
  }
  if (storageBucket && (storageBucket.length > 200 || /\s/.test(storageBucket))) {
    return { ok: false, error: 'Invalid storageBucket format.' };
  }
  if (messagingSenderId && (messagingSenderId.length > 80 || /\s/.test(messagingSenderId))) {
    return { ok: false, error: 'Invalid messagingSenderId format.' };
  }
  if (measurementId && (measurementId.length > 80 || /\s/.test(measurementId))) {
    return { ok: false, error: 'Invalid measurementId format.' };
  }

  return {
    ok: true,
    config: {
      projectId,
      appId,
      apiKey,
      authDomain,
      firestoreDatabaseId,
      storageBucket,
      messagingSenderId,
      measurementId,
    },
  };
}

export function normalizeFirebaseConfigObj(raw) {
  const res = validateFirebaseConfigInput(raw);
  return res.ok ? res.config : null;
}

export async function probeFirebaseWebApiKey(config) {
  const valid = validateFirebaseConfigInput(config);
  if (!valid.ok) return { ok: false, error: valid.error };
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
        valid.config.apiKey
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'connectivity-probe-token' }),
      }
    );
    if (resp.ok) return { ok: true };
    const data = await resp.json().catch(() => ({}));
    const msg = String(data?.error?.message || '');
    if (msg.includes('INVALID_ID_TOKEN') || msg.includes('USER_NOT_FOUND')) {
      return { ok: true };
    }
    if (msg.includes('API_KEY_INVALID') || msg.includes('API key not valid')) {
      return {
        ok: false,
        error: 'The provided Firebase Web API Key is invalid or rejected by Google Identity Toolkit.',
      };
    }
    if (msg.includes('IP_REFERER_BLOCKED') || resp.status === 403) {
      return {
        ok: false,
        error: `Firebase API Key rejected (${msg || `HTTP ${resp.status}`}). Check Google Cloud API key restrictions.`,
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: 'Unable to reach Google Identity Toolkit to verify the Firebase API Key.',
    };
  }
}

export async function readKvFirebaseHistory(env = {}) {
  if (!env?.SCHOOL_KV) return [];
  try {
    const raw = await env.SCHOOL_KV.get(KV_FIREBASE_HISTORY_KEY);
    const list = await decryptKvJson(env, raw, []);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function pushKvFirebaseHistory(env, snapshot) {
  if (!env?.SCHOOL_KV || !snapshot?.config) return [];
  const norm = normalizeFirebaseConfigObj(snapshot.config);
  if (!norm) return await readKvFirebaseHistory(env);
  const existing = await readKvFirebaseHistory(env);
  const entry = {
    id: `fbh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    config: norm,
    source: String(snapshot.source || 'ui_override').slice(0, 40),
    savedAt: snapshot.savedAt || new Date().toISOString(),
    savedBy: String(snapshot.savedBy || '').slice(0, 160),
    reason: String(snapshot.reason || 'Before configuration change').slice(0, 200),
  };
  const top = existing[0];
  const sameAsTop =
    top?.config &&
    top.config.projectId === norm.projectId &&
    top.config.apiKey === norm.apiKey &&
    top.config.appId === norm.appId &&
    (top.config.firestoreDatabaseId || '(default)') === (norm.firestoreDatabaseId || '(default)');
  const next = sameAsTop ? [entry, ...existing.slice(1)] : [entry, ...existing];
  if (next.length > 8) next.length = 8;
  await env.SCHOOL_KV.put(KV_FIREBASE_HISTORY_KEY, await encryptKvJson(env, next));
  return next;
}

export function summarizeFirebaseHistory(history = []) {
  return (Array.isArray(history) ? history : []).map((item) => ({
    id: String(item.id || ''),
    projectId: String(item.config?.projectId || ''),
    authDomain: String(item.config?.authDomain || ''),
    appId: String(item.config?.appId || ''),
    firestoreDatabaseId: String(item.config?.firestoreDatabaseId || '(default)'),
    storageBucket: String(item.config?.storageBucket || ''),
    apiKeyMasked: maskFirebaseApiKey(item.config?.apiKey || ''),
    source: String(item.source || 'ui_override'),
    savedAt: String(item.savedAt || ''),
    savedBy: String(item.savedBy || ''),
    reason: String(item.reason || ''),
  }));
}

const reauthAttempts = new Map();

function checkReauthRateLimit(key) {
  const now = Date.now();
  const rec = reauthAttempts.get(key);
  if (!rec || rec.resetAt < now) {
    reauthAttempts.set(key, { count: 0, resetAt: now + 10 * 60 * 1000 });
    return { allowed: true, record: reauthAttempts.get(key) };
  }
  if (rec.count >= 5) {
    return { allowed: false, record: rec };
  }
  return { allowed: true, record: rec };
}

export async function verifySuperAdminPassword(
  env = {},
  password = '',
  preferredApiKeys = [],
  rateKey = ''
) {
  const superAdminEmail = getSuperAdminEmail(env);
  if (!superAdminEmail) {
    return {
      ok: false,
      status: 503,
      error: 'SUPER_ADMIN_EMAIL is not configured in Cloudflare Pages Secrets.',
    };
  }
  const cleanPassword = typeof password === 'string' ? password : '';
  if (!cleanPassword) {
    return {
      ok: false,
      status: 400,
      error: 'Super Admin password re-verification is required.',
    };
  }

  const rk = rateKey || superAdminEmail;
  const limitState = checkReauthRateLimit(rk);
  if (!limitState.allowed) {
    return {
      ok: false,
      status: 429,
      error: 'Too many failed password verification attempts. Wait 10 minutes and try again.',
    };
  }

  const candidateKeys = [];
  const pushKey = (k) => {
    const clean = typeof k === 'string' ? k.trim() : '';
    if (clean && !candidateKeys.includes(clean)) candidateKeys.push(clean);
  };
  for (const k of Array.isArray(preferredApiKeys) ? preferredApiKeys : []) {
    pushKey(k);
  }
  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  pushKey(activeFb.config?.apiKey);
  const envFb = resolveEnvFirebaseConfig(env);
  pushKey(envFb?.apiKey);
  const history = await readKvFirebaseHistory(env);
  for (const h of history) {
    pushKey(h?.config?.apiKey);
  }

  if (candidateKeys.length === 0) {
    return {
      ok: false,
      status: 503,
      error: 'No valid Firebase API Key available to verify Super Admin password.',
    };
  }

  let sawNetworkError = false;
  for (const apiKey of candidateKeys) {
    try {
      const resp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(
          apiKey
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: superAdminEmail,
            password: cleanPassword,
            returnSecureToken: false,
          }),
        }
      );
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && String(data?.email || '').trim().toLowerCase() === superAdminEmail) {
        reauthAttempts.delete(rk);
        return { ok: true, email: String(data.email).trim(), verifiedAgainstApiKey: apiKey };
      }
      const code = String(data?.error?.message || '');
      if (code.includes('API_KEY_INVALID') || code.includes('PROJECT_NOT_FOUND')) {
        continue;
      }
      if (code.includes('TOO_MANY_ATTEMPTS')) {
        return {
          ok: false,
          status: 429,
          error: 'Too many attempts reported by Firebase Auth. Please wait and try again.',
        };
      }
      if (code.includes('USER_DISABLED')) {
        return { ok: false, status: 403, error: 'This Super Admin account is disabled.' };
      }
      if (
        code.includes('INVALID_PASSWORD') ||
        code.includes('INVALID_LOGIN_CREDENTIALS') ||
        code.includes('EMAIL_NOT_FOUND')
      ) {
        limitState.record.count += 1;
        return { ok: false, status: 401, error: 'Incorrect Super Admin password.' };
      }
    } catch {
      sawNetworkError = true;
    }
  }

  limitState.record.count += 1;
  return {
    ok: false,
    status: sawNetworkError ? 502 : 401,
    error: sawNetworkError
      ? 'Unable to reach Firebase Authentication to verify Super Admin password.'
      : 'Super Admin password verification failed.',
  };
}

export function resolveEnvFirebaseConfig(env = {}) {
  const rawJson = readEnv(env, 'FIREBASE_CONFIG_JSON', 'FIREBASE_CONFIG', 'VITE_FIREBASE_CONFIG');
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      const normalized = normalizeFirebaseConfigObj({
        ...parsed,
        firestoreDatabaseId:
          readEnv(env, 'FIREBASE_FIRESTORE_DATABASE_ID', 'VITE_FIREBASE_FIRESTORE_DATABASE_ID') ||
          parsed.firestoreDatabaseId ||
          '(default)',
        storageBucket:
          readEnv(env, 'FIREBASE_STORAGE_BUCKET', 'VITE_FIREBASE_STORAGE_BUCKET') ||
          parsed.storageBucket ||
          '',
        messagingSenderId:
          readEnv(env, 'FIREBASE_MESSAGING_SENDER_ID', 'VITE_FIREBASE_MESSAGING_SENDER_ID') ||
          parsed.messagingSenderId ||
          '',
        measurementId:
          readEnv(env, 'FIREBASE_MEASUREMENT_ID', 'VITE_FIREBASE_MEASUREMENT_ID') ||
          parsed.measurementId ||
          '',
      });
      if (normalized) return normalized;
    } catch {
      // ignore malformed JSON
    }
  }

  const projectId = readEnv(env, 'FIREBASE_PROJECT_ID', 'VITE_FIREBASE_PROJECT_ID');
  const apiKey = readEnv(env, 'FIREBASE_API_KEY', 'VITE_FIREBASE_API_KEY');
  const appId = readEnv(env, 'FIREBASE_APP_ID', 'VITE_FIREBASE_APP_ID');
  const authDomain =
    readEnv(env, 'FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_AUTH_DOMAIN') ||
    (projectId ? `${projectId}.firebaseapp.com` : '');

  if (projectId && apiKey && appId && authDomain) {
    return {
      projectId,
      appId,
      apiKey,
      authDomain,
      firestoreDatabaseId:
        readEnv(env, 'FIREBASE_FIRESTORE_DATABASE_ID', 'VITE_FIREBASE_FIRESTORE_DATABASE_ID') ||
        '(default)',
      storageBucket: readEnv(env, 'FIREBASE_STORAGE_BUCKET', 'VITE_FIREBASE_STORAGE_BUCKET'),
      messagingSenderId: readEnv(
        env,
        'FIREBASE_MESSAGING_SENDER_ID',
        'VITE_FIREBASE_MESSAGING_SENDER_ID'
      ),
      measurementId: readEnv(env, 'FIREBASE_MEASUREMENT_ID', 'VITE_FIREBASE_MEASUREMENT_ID'),
    };
  }
  return null;
}

export async function resolveActiveFirebaseConfigWithKV(env = {}) {
  if (env?.SCHOOL_KV) {
    try {
      const kvRaw = await env.SCHOOL_KV.get(KV_FIREBASE_OVERRIDE_KEY);
      if (kvRaw) {
        const parsed = normalizeFirebaseConfigObj(JSON.parse(kvRaw));
        if (parsed) {
          return {
            config: parsed,
            configured: true,
            isCustom: true,
            source: 'ui_override',
          };
        }
      }
    } catch {
      // ignore invalid KV override
    }
  }

  const envCfg = resolveEnvFirebaseConfig(env);
  if (envCfg) {
    return {
      config: envCfg,
      configured: true,
      isCustom: false,
      source: 'env',
    };
  }

  return {
    config: null,
    configured: false,
    isCustom: false,
    source: 'setup_required',
  };
}

export async function readKvStoredIntegrations(env = {}) {
  if (!env?.SCHOOL_KV) return {};
  try {
    const raw = await env.SCHOOL_KV.get(KV_INTEGRATIONS_KEY);
    return await decryptKvJson(env, raw, {});
  } catch {
    return {};
  }
}

export async function resolveMessengerEnvWithKV(env = {}) {
  const stored = await readKvStoredIntegrations(env);
  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  return {
    pageId: stored.messengerPageId || readEnv(env, 'PAGE_ID', 'MESSENGER_PAGE_ID', 'FB_PAGE_ID'),
    pageAccessToken:
      readEnv(env, 'PAGE_ACCESS_TOKEN', 'MESSENGER_PAGE_ACCESS_TOKEN', 'FB_PAGE_ACCESS_TOKEN') ||
      stored.messengerPageAccessToken ||
      '',
    appSecret:
      readEnv(env, 'APP_SECRET', 'MESSENGER_APP_SECRET', 'FB_APP_SECRET') ||
      stored.messengerAppSecret ||
      '',
    verifyToken:
      stored.messengerVerifyToken ||
      readEnv(env, 'VERIFY_TOKEN', 'MESSENGER_VERIFY_TOKEN', 'FB_VERIFY_TOKEN'),
    projectId: activeFb.config?.projectId || '',
    databaseId: activeFb.config?.firestoreDatabaseId || '(default)',
    apiKey: activeFb.config?.apiKey || '',
    firebaseConfigured: activeFb.configured,
    firebaseSource: activeFb.source,
  };
}

export function resolveMessengerEnv(env = {}) {
  const pageId = readEnv(env, 'PAGE_ID', 'MESSENGER_PAGE_ID', 'FB_PAGE_ID');
  const pageAccessToken = readEnv(
    env,
    'PAGE_ACCESS_TOKEN',
    'MESSENGER_PAGE_ACCESS_TOKEN',
    'FB_PAGE_ACCESS_TOKEN'
  );
  const appSecret = readEnv(env, 'APP_SECRET', 'MESSENGER_APP_SECRET', 'FB_APP_SECRET');
  const verifyToken = readEnv(env, 'VERIFY_TOKEN', 'MESSENGER_VERIFY_TOKEN', 'FB_VERIFY_TOKEN');
  const envFb = resolveEnvFirebaseConfig(env);
  return {
    pageId,
    pageAccessToken,
    appSecret,
    verifyToken,
    projectId: envFb?.projectId || '',
    databaseId: envFb?.firestoreDatabaseId || '(default)',
    apiKey: envFb?.apiKey || '',
  };
}

export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

export async function verifyMetaSignature(rawBodyText, signatureHeader, appSecret) {
  if (!appSecret) {
    return { valid: true, skipped: true };
  }
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return { valid: false, skipped: false, reason: 'Missing sha256 signature header' };
  }
  try {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(appSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(rawBodyText));
    const expectedHex =
      'sha256=' +
      Array.from(new Uint8Array(sigBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    const ok = timingSafeEqualStr(expectedHex, signatureHeader.trim().toLowerCase());
    return { valid: ok, skipped: false, reason: ok ? undefined : 'Signature mismatch' };
  } catch (err) {
    return {
      valid: false,
      skipped: false,
      reason: err instanceof Error ? err.message : 'Signature verification failed',
    };
  }
}

export function isValidPsid(val) {
  if (typeof val !== 'string') return false;
  const cleaned = val.trim();
  return /^\d{6,40}$/.test(cleaned) && !cleaned.startsWith('01');
}

export function sanitizeDocId(raw, fallbackPrefix = 'doc') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
  return cleaned || `${fallbackPrefix}_${Date.now()}`;
}

// ---------------------------------------------------------------------------
// Google Service Account JWT & Firestore REST Client (Web Crypto RS256)
// ---------------------------------------------------------------------------

function base64UrlEncode(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToArrayBuffer(pem) {
  const clean = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function parseServiceAccountEnv(env = {}) {
  const rawJson = readEnv(env, 'FIREBASE_SERVICE_ACCOUNT_JSON', 'GOOGLE_SERVICE_ACCOUNT_JSON');
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed.client_email && parsed.private_key) {
        return {
          projectId: String(parsed.project_id || '').trim(),
          clientEmail: String(parsed.client_email).trim(),
          privateKey: String(parsed.private_key).replace(/\\n/g, '\n'),
        };
      }
    } catch {
      // Ignore invalid JSON
    }
  }
  const clientEmail = readEnv(env, 'FIREBASE_CLIENT_EMAIL', 'GOOGLE_CLIENT_EMAIL');
  const privateKey = readEnv(env, 'FIREBASE_PRIVATE_KEY', 'GOOGLE_PRIVATE_KEY');
  if (clientEmail && privateKey) {
    return {
      projectId: readEnv(env, 'FIREBASE_PROJECT_ID', 'VITE_FIREBASE_PROJECT_ID'),
      clientEmail,
      privateKey: privateKey.replace(/\\n/g, '\n'),
    };
  }
  return null;
}

const cachedSaTokens = new Map();

export async function getGoogleServiceAccessToken(
  env = {},
  scopes = ['https://www.googleapis.com/auth/datastore']
) {
  const sa = parseServiceAccountEnv(env);
  if (!sa) return null;
  const scopeList = Array.isArray(scopes) && scopes.length > 0
    ? scopes
    : ['https://www.googleapis.com/auth/datastore'];
  const scopeStr = scopeList.join(' ');
  const cacheKey = `${sa.clientEmail}::${scopeStr}`;
  const cached = cachedSaTokens.get(cacheKey);
  const nowSec = Math.floor(Date.now() / 1000);
  if (cached && cached.token && cached.expMs > Date.now() + 60_000) {
    return { accessToken: cached.token, projectId: sa.projectId };
  }

  try {
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        iss: sa.clientEmail,
        scope: scopeStr,
        aud: 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600,
      })
    );
    const signingInput = `${header}.${payload}`;
    const key = await crypto.subtle.importKey(
      'pkcs8',
      pemToArrayBuffer(sa.privateKey),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      key,
      new TextEncoder().encode(signingInput)
    );
    const jwt = `${signingInput}.${base64UrlEncode(sig)}`;

    const resp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      }),
    });
    if (!resp.ok) return null;
    const json = await resp.json();
    if (!json.access_token) return null;
    cachedSaTokens.set(cacheKey, {
      token: json.access_token,
      expMs: Date.now() + (Number(json.expires_in || 3500) - 60) * 1000,
    });
    return { accessToken: json.access_token, projectId: sa.projectId };
  } catch {
    return null;
  }
}

export function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((v) => toFirestoreValue(v)) } };
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function fromFirestoreValue(val) {
  if (!val || typeof val !== 'object') return undefined;
  if ('nullValue' in val) return null;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    return (val.arrayValue?.values || []).map((v) => fromFirestoreValue(v));
  }
  if ('mapValue' in val) {
    const out = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

export function fromFirestoreDoc(doc) {
  if (!doc || !doc.name) return null;
  const parts = String(doc.name).split('/');
  const id = parts[parts.length - 1];
  const out = { id };
  const fields = doc.fields || {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

function getFirestoreBaseUrl(cfg, saProjectId) {
  const pid = cfg.projectId || saProjectId || '';
  if (!pid) return '';
  const dbId = cfg.databaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    pid
  )}/databases/${encodeURIComponent(dbId)}/documents`;
}

export async function resolveFirestoreAuth(env, callerIdToken = '') {
  const cfg = await resolveMessengerEnvWithKV(env);
  const saAuth = await getGoogleServiceAccessToken(env);
  if (saAuth?.accessToken) {
    const baseUrl = getFirestoreBaseUrl(cfg, saAuth.projectId);
    if (!baseUrl) return null;
    return {
      mode: 'service_account',
      bearerToken: saAuth.accessToken,
      baseUrl,
    };
  }
  if (callerIdToken) {
    const baseUrl = getFirestoreBaseUrl(cfg, '');
    if (!baseUrl) return null;
    return {
      mode: 'user_token',
      bearerToken: callerIdToken,
      baseUrl,
    };
  }
  return null;
}

export async function fsGetDoc(fsAuth, collectionPath, docId) {
  if (!fsAuth || !fsAuth.baseUrl) return null;
  const url = `${fsAuth.baseUrl}/${collectionPath}/${encodeURIComponent(docId)}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${fsAuth.bearerToken}` },
  });
  if (resp.status === 404) return null;
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`Firestore GET ${collectionPath}/${docId} (${resp.status}): ${txt.slice(0, 180)}`);
  }
  const doc = await resp.json();
  return fromFirestoreDoc(doc);
}

export async function fsSetDoc(fsAuth, collectionPath, docId, dataObj) {
  if (!fsAuth || !fsAuth.baseUrl) return null;
  const url = `${fsAuth.baseUrl}/${collectionPath}/${encodeURIComponent(docId)}`;
  const fields = {};
  for (const [k, v] of Object.entries(dataObj)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  const resp = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${fsAuth.bearerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`Firestore SET ${collectionPath}/${docId} (${resp.status}): ${txt.slice(0, 200)}`);
  }
  return fromFirestoreDoc(await resp.json());
}

export async function fsPatchDoc(fsAuth, collectionPath, docId, patchObj) {
  if (!fsAuth || !fsAuth.baseUrl) return null;
  const keys = Object.keys(patchObj).filter((k) => patchObj[k] !== undefined);
  if (keys.length === 0) return null;
  const params = new URLSearchParams();
  keys.forEach((k) => params.append('updateMask.fieldPaths', k));
  const url = `${fsAuth.baseUrl}/${collectionPath}/${encodeURIComponent(docId)}?${params.toString()}`;
  const fields = {};
  keys.forEach((k) => {
    fields[k] = toFirestoreValue(patchObj[k]);
  });
  const resp = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${fsAuth.bearerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`Firestore PATCH ${collectionPath}/${docId} (${resp.status}): ${txt.slice(0, 200)}`);
  }
  return fromFirestoreDoc(await resp.json());
}

export async function fsListCollection(fsAuth, collectionPath, maxTotal = 1000) {
  if (!fsAuth || !fsAuth.baseUrl) return [];
  const allDocs = [];
  let pageToken = '';
  const targetMax = Math.max(1, Math.min(Number(maxTotal) || 1000, 3000));
  for (let page = 0; page < 15 && allDocs.length < targetMax; page += 1) {
    const pageSize = Math.min(300, targetMax - allDocs.length);
    const qs = new URLSearchParams({ pageSize: String(pageSize) });
    if (pageToken) qs.set('pageToken', pageToken);
    const url = `${fsAuth.baseUrl}/${collectionPath}?${qs.toString()}`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${fsAuth.bearerToken}` },
    });
    if (!resp.ok) break;
    const json = await resp.json().catch(() => ({}));
    const docs = Array.isArray(json.documents)
      ? json.documents.map((d) => fromFirestoreDoc(d)).filter(Boolean)
      : [];
    allDocs.push(...docs);
    if (!json.nextPageToken || docs.length === 0) break;
    pageToken = String(json.nextPageToken);
  }
  return allDocs;
}

export async function fsDeleteDoc(fsAuth, collectionPath, docId) {
  if (!fsAuth || !fsAuth.baseUrl) return false;
  const url = `${fsAuth.baseUrl}/${collectionPath}/${encodeURIComponent(docId)}`;
  const resp = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${fsAuth.bearerToken}` },
  });
  if (resp.status === 404) return true;
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`Firestore DELETE ${collectionPath}/${docId} (${resp.status}): ${txt.slice(0, 180)}`);
  }
  return true;
}

export function getFirestoreDocumentPath(fsAuth, collectionPath, docId) {
  const base = String(fsAuth?.baseUrl || '');
  const marker = '/v1/';
  const idx = base.indexOf(marker);
  const relBase = idx >= 0 ? base.slice(idx + marker.length) : '';
  return `${relBase}/${collectionPath}/${docId}`;
}

export async function fsCommitWrites(fsAuth, writes = []) {
  if (!fsAuth || !fsAuth.baseUrl) return { ok: false, skipped: true, written: 0 };
  if (!Array.isArray(writes) || writes.length === 0) return { ok: true, written: 0, results: [] };

  const commitUrl = `${fsAuth.baseUrl}:commit`;
  const allResults = [];
  let written = 0;

  for (let i = 0; i < writes.length; i += 350) {
    const chunk = writes.slice(i, i + 350).map((w) => {
      if (w.type === 'delete') {
        return {
          delete: getFirestoreDocumentPath(fsAuth, w.collection, w.docId),
          ...(w.currentDocument ? { currentDocument: w.currentDocument } : {}),
        };
      }
      const fields = {};
      const dataObj = w.data || {};
      for (const [k, v] of Object.entries(dataObj)) {
        if (v !== undefined) fields[k] = toFirestoreValue(v);
      }
      const out = {
        update: {
          name: getFirestoreDocumentPath(fsAuth, w.collection, w.docId),
          fields,
        },
      };
      if (Array.isArray(w.updateMask) && w.updateMask.length > 0) {
        out.updateMask = { fieldPaths: w.updateMask };
      }
      if (w.currentDocument) {
        out.currentDocument = w.currentDocument;
      }
      return out;
    });

    const resp = await fetch(commitUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${fsAuth.bearerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes: chunk }),
    });

    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return {
        ok: false,
        status: resp.status,
        written,
        error: `Firestore COMMIT (${resp.status}): ${txt.slice(0, 240)}`,
      };
    }

    const json = await resp.json().catch(() => ({}));
    const results = Array.isArray(json.writeResults) ? json.writeResults : [];
    allResults.push(...results);
    written += chunk.length;
  }

  return { ok: true, written, results: allResults };
}

export async function fsBatchGetDocs(fsAuth, docRefs = []) {
  if (!fsAuth || !fsAuth.baseUrl || !Array.isArray(docRefs) || docRefs.length === 0) return [];
  const batchUrl = `${fsAuth.baseUrl}:batchGet`;
  const docs = [];
  for (let i = 0; i < docRefs.length; i += 100) {
    const chunk = docRefs
      .slice(i, i + 100)
      .map((r) => getFirestoreDocumentPath(fsAuth, r.collection, r.docId));
    const resp = await fetch(batchUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${fsAuth.bearerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ documents: chunk }),
    });
    if (!resp.ok) continue;
    const rows = await resp.json().catch(() => []);
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (row?.found) {
          const parsed = fromFirestoreDoc(row.found);
          if (parsed) docs.push(parsed);
        }
      }
    }
  }
  return docs;
}

export async function fsRunQuery(fsAuth, structuredQuery) {
  if (!fsAuth || !fsAuth.baseUrl || !structuredQuery) {
    return { ok: false, skipped: true, docs: [] };
  }
  const queryUrl = `${fsAuth.baseUrl}:runQuery`;
  const resp = await fetch(queryUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${fsAuth.bearerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ structuredQuery }),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    return {
      ok: false,
      status: resp.status,
      needsIndex: resp.status === 400 && txt.includes('index'),
      error: `Firestore RUN_QUERY (${resp.status}): ${txt.slice(0, 240)}`,
      docs: [],
    };
  }
  const rows = await resp.json().catch(() => []);
  const docs = [];
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (row && row.document) {
        const parsed = fromFirestoreDoc(row.document);
        if (parsed) docs.push(parsed);
      }
    }
  }
  return { ok: true, docs };
}

// ---------------------------------------------------------------------------
// Firebase ID Token + Strict SUPER_ADMIN_EMAIL & Staff Role Verification
// ---------------------------------------------------------------------------

export async function verifyFirebaseCaller(request, env = {}) {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) return null;
  const idToken = match[1].trim();
  if (!idToken || idToken.startsWith('ps1.')) return null;

  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  if (!activeFb.configured || !activeFb.config?.apiKey) {
    return null;
  }

  try {
    const lookupResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
        activeFb.config.apiKey
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!lookupResp.ok) return null;
    const lookupJson = await lookupResp.json();
    const user = Array.isArray(lookupJson.users) ? lookupJson.users[0] : null;
    if (!user || !user.localId) return null;

    const uid = String(user.localId);
    const email = String(user.email || '').trim();
    const emailVerified = Boolean(user.emailVerified);
    const disabled = Boolean(user.disabled);
    const providerId = String(user.providerUserInfo?.[0]?.providerId || 'password');
    const lastLoginAt = user.lastLoginAt
      ? new Date(Number(user.lastLoginAt)).toISOString()
      : undefined;
    const displayName = String(user.displayName || email || uid).trim();

    const superAdminEmail = getSuperAdminEmail(env);
    const isPrimarySuperAdmin = Boolean(
      superAdminEmail &&
        email &&
        email.toLowerCase() === superAdminEmail
    );

    const fsAuth = await resolveFirestoreAuth(env, idToken);
    let role = '';
    let accountStatus = disabled ? 'disabled' : 'active';
    if (isPrimarySuperAdmin) {
      role = 'super_admin';
      accountStatus = 'active';
    } else if (fsAuth) {
      const userDoc = await fsGetDoc(fsAuth, 'users', uid).catch(() => null);
      if (userDoc) {
        if (userDoc.accountStatus === 'disabled') {
          accountStatus = 'disabled';
        }
        if (accountStatus === 'active' && userDoc.active !== false) {
          role = String(userDoc.role || '');
        }
      } else {
        const adminDoc = await fsGetDoc(fsAuth, 'admins', uid).catch(() => null);
        if (adminDoc && accountStatus === 'active') {
          const rawRole = String(adminDoc.role || 'school_admin');
          role = rawRole === 'super_admin' ? 'school_admin' : rawRole;
        }
      }
    }

    const active = accountStatus !== 'disabled';
    return {
      uid,
      email,
      emailVerified,
      disabled,
      accountStatus,
      providerId,
      lastLoginAt,
      displayName,
      role,
      isPrimarySuperAdmin,
      isSuperAdmin: isPrimarySuperAdmin,
      idToken,
      isStaffOrAdmin: active && STAFF_ADMIN_ROLES.has(role),
      isAdmin: active && ['super_admin', 'school_admin', 'head_teacher'].includes(role),
    };
  } catch {
    return null;
  }
}

export async function verifySuperAdmin(request, env = {}) {
  const superAdminEmail = getSuperAdminEmail(env);
  if (!superAdminEmail) return null;
  const caller = await verifyFirebaseCaller(request, env);
  if (!caller || !caller.isPrimarySuperAdmin) {
    return null;
  }
  return caller;
}

export async function listFirebaseAuthUsers(env = {}, explicitProjectId = '') {
  const sa = await getGoogleServiceAccessToken(env, [
    'https://www.googleapis.com/auth/datastore',
    'https://www.googleapis.com/auth/identitytoolkit',
  ]);
  if (!sa?.accessToken) {
    return { available: false, users: [], reason: 'service_account_not_configured' };
  }
  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  const projectId = explicitProjectId || activeFb.config?.projectId || sa.projectId;
  if (!projectId) {
    return { available: false, users: [], reason: 'firebase_project_not_configured' };
  }

  const allUsers = [];
  let nextPageToken = '';
  for (let page = 0; page < 5; page += 1) {
    const qs = new URLSearchParams({ maxResults: '500' });
    if (nextPageToken) qs.set('nextPageToken', nextPageToken);
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
        projectId
      )}/accounts:batchGet?${qs.toString()}`,
      {
        headers: { Authorization: `Bearer ${sa.accessToken}` },
      }
    );
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return {
        available: false,
        users: allUsers,
        reason: `identitytoolkit_http_${resp.status}`,
        error: errText.slice(0, 240),
      };
    }
    const data = await resp.json().catch(() => ({}));
    if (Array.isArray(data.users)) {
      allUsers.push(...data.users);
    }
    if (!data.nextPageToken) break;
    nextPageToken = String(data.nextPageToken);
  }
  return { available: true, users: allUsers, projectId };
}

export async function updateFirebaseAuthUserDisabled(env = {}, uid, disabled, explicitProjectId = '') {
  const sa = await getGoogleServiceAccessToken(env, [
    'https://www.googleapis.com/auth/identitytoolkit',
  ]);
  if (!sa?.accessToken) {
    return { ok: false, skipped: true, reason: 'service_account_not_configured' };
  }
  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  const projectId = explicitProjectId || activeFb.config?.projectId || sa.projectId;
  if (!projectId) {
    return { ok: false, skipped: true, reason: 'firebase_project_not_configured' };
  }
  const resp = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/accounts:update`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sa.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        localId: uid,
        disableUser: Boolean(disabled),
      }),
    }
  );
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    return { ok: false, error: errText.slice(0, 240) };
  }
  return { ok: true };
}

export async function createFirebaseAuthUser(
  env = {},
  { email, password, displayName = '' },
  explicitProjectId = ''
) {
  const sa = await getGoogleServiceAccessToken(env, [
    'https://www.googleapis.com/auth/identitytoolkit',
  ]);
  if (!sa?.accessToken) {
    return { ok: false, skipped: true, reason: 'service_account_not_configured' };
  }
  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  const projectId = explicitProjectId || activeFb.config?.projectId || sa.projectId;
  if (!projectId) {
    return { ok: false, skipped: true, reason: 'firebase_project_not_configured' };
  }
  const resp = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/accounts`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sa.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: String(email || '').trim().toLowerCase(),
        password: String(password || ''),
        displayName: String(displayName || '').trim().slice(0, 160),
        emailVerified: false,
      }),
    }
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data?.localId) {
    const msg = String(data?.error?.message || `identitytoolkit_http_${resp.status}`);
    return { ok: false, skipped: false, error: msg };
  }
  return {
    ok: true,
    uid: String(data.localId),
    email: String(data.email || email).trim(),
    displayName: String(data.displayName || displayName || '').trim(),
  };
}

export async function deleteFirebaseAuthUser(env = {}, uid, explicitProjectId = '') {
  const sa = await getGoogleServiceAccessToken(env, [
    'https://www.googleapis.com/auth/identitytoolkit',
  ]);
  if (!sa?.accessToken) {
    return { ok: false, skipped: true, reason: 'service_account_not_configured' };
  }
  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  const projectId = explicitProjectId || activeFb.config?.projectId || sa.projectId;
  if (!projectId) {
    return { ok: false, skipped: true, reason: 'firebase_project_not_configured' };
  }
  const resp = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/accounts:delete`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sa.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ localId: uid }),
    }
  );
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    return { ok: false, error: errText.slice(0, 240) };
  }
  return { ok: true };
}

function toIsoMaybe(msOrIso) {
  if (!msOrIso) return '';
  if (msOrIso instanceof Date) {
    return Number.isFinite(msOrIso.getTime()) ? msOrIso.toISOString() : '';
  }
  if (typeof msOrIso === 'string' && msOrIso.includes('-')) return msOrIso;
  const num = Number(msOrIso);
  if (Number.isFinite(num) && num > 0) return new Date(num).toISOString();
  return '';
}

function toFirestoreTimestampDate(val, fallback = new Date()) {
  if (val instanceof Date && Number.isFinite(val.getTime())) return val;
  if (typeof val === 'string' && val.trim().length >= 8) {
    const parsed = new Date(val);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return new Date(val);
  }
  return fallback;
}

function sanitizeOptionalPhotoUrl(val) {
  const s = typeof val === 'string' ? val.trim().slice(0, 900) : '';
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || s.startsWith('/src/assets/')) return s;
  return '';
}

export function normalizePortalIdentifierEmail(rawIdentifier = '') {
  const trimmed = String(rawIdentifier || '').trim();
  if (trimmed.includes('@')) {
    return { email: trimmed.toLowerCase(), userId: trimmed };
  }
  const cleanLocal = trimmed.toLowerCase().replace(/[^a-z0-9._-]/g, '');
  return {
    email: cleanLocal ? `${cleanLocal}@provati.school` : '',
    userId: trimmed,
  };
}

export function computeUserAssignmentStatus(userLike = null, isPrimary = false) {
  if (!userLike || typeof userLike !== 'object') return isPrimary ? 'assigned' : 'pending';
  const hasLinkedTeacher = Boolean(String(userLike.linkedTeacherId || '').trim());
  const hasLinkedStudent =
    Boolean(String(userLike.linkedStudentId || '').trim()) ||
    (Array.isArray(userLike.linkedStudentIds) && userLike.linkedStudentIds.some((v) => Boolean(String(v || '').trim())));
  if (hasLinkedTeacher || hasLinkedStudent) return 'linked';
  const role = String(userLike.role || 'student').trim();
  if (isPrimary || userLike.isPrimarySuperAdmin || role === 'super_admin' || role === 'school_admin') {
    return 'assigned';
  }
  if (userLike.assignmentStatus === 'pending') return 'pending';
  if (userLike.assignmentStatus === 'assigned') return 'assigned';
  return role === 'student' ? 'pending' : 'assigned';
}

export function buildCleanUserDoc(existingDoc = null, overrides = {}) {
  const src = existingDoc && typeof existingDoc === 'object' ? existingDoc : {};
  const merged = { ...src, ...overrides };
  const uid = String(merged.uid || src.id || '').trim().slice(0, 128);
  const emailRaw = String(merged.email || '').trim().slice(0, 200);
  const email = emailRaw.length >= 3 ? emailRaw : `${uid || 'user'}@portal.local`;
  const displayRaw = String(merged.displayName || '').trim().slice(0, 160);
  const displayName = displayRaw || email.split('@')[0] || 'School User';
  const roleCandidate = String(merged.role || 'student').trim();
  const role = ALLOWED_USER_ROLES.has(roleCandidate) ? roleCandidate : 'student';
  const nowDate = new Date();
  const createdAtDate = toFirestoreTimestampDate(merged.createdAt, nowDate);
  const updatedAtDate = toFirestoreTimestampDate(merged.updatedAt, nowDate);
  const lastLoginIso = toIsoMaybe(merged.lastLoginAt);
  const linkedStudentIds = Array.isArray(merged.linkedStudentIds)
    ? Array.from(
        new Set(
          merged.linkedStudentIds
            .map((v) => String(v || '').trim())
            .filter((v) => /^[a-zA-Z0-9_-]{1,128}$/.test(v))
        )
      ).slice(0, 20)
    : [];
  const pushTokens = Array.isArray(merged.pushTokens)
    ? merged.pushTokens
        .map((v) => String(v || '').trim().slice(0, 900))
        .filter(Boolean)
        .slice(0, 10)
    : [];
  const assignmentStatus = computeUserAssignmentStatus(
    {
      ...merged,
      role,
      linkedStudentIds,
    },
    Boolean(merged.isPrimarySuperAdmin)
  );

  const clean = {
    uid,
    ...(typeof merged.userId === 'string' && merged.userId.trim()
      ? { userId: merged.userId.trim().slice(0, 80) }
      : {}),
    displayName,
    email,
    role,
    assignmentStatus,
    isPrimarySuperAdmin: Boolean(merged.isPrimarySuperAdmin),
    accountStatus: merged.accountStatus === 'disabled' ? 'disabled' : 'active',
    emailVerified: Boolean(merged.emailVerified),
    providerId: String(merged.providerId || 'password').trim().slice(0, 60) || 'password',
    ...(lastLoginIso && lastLoginIso.length >= 8 ? { lastLoginAt: lastLoginIso } : {}),
    linkedStudentId: String(merged.linkedStudentId || '').trim().slice(0, 128),
    linkedStudentIds,
    linkedTeacherId: String(merged.linkedTeacherId || '').trim().slice(0, 128),
    photoUrl: sanitizeOptionalPhotoUrl(merged.photoUrl),
    ...(typeof merged.messengerId === 'string' && merged.messengerId.trim()
      ? { messengerId: merged.messengerId.trim().slice(0, 128) }
      : {}),
    ...(pushTokens.length > 0 ? { pushTokens } : {}),
    createdAt: createdAtDate,
    updatedAt: updatedAtDate,
  };
  return clean;
}

export async function getFirebaseAuthUserByUid(env = {}, uid, explicitProjectId = '') {
  if (!uid) return null;
  const sa = await getGoogleServiceAccessToken(env, [
    'https://www.googleapis.com/auth/identitytoolkit',
  ]);
  if (!sa?.accessToken) return null;
  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  const projectId = explicitProjectId || activeFb.config?.projectId || sa.projectId;
  if (!projectId) return null;
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
        projectId
      )}/accounts:lookup`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sa.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ localId: [uid] }),
      }
    );
    if (!resp.ok) return null;
    const json = await resp.json().catch(() => ({}));
    return Array.isArray(json.users) ? json.users[0] || null : null;
  } catch {
    return null;
  }
}

export async function upsertSessionUserAndAdmin(env = {}, caller) {
  if (!caller || !caller.uid) return false;
  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
  if (!fsAuth || fsAuth.mode !== 'service_account') return false;
  const nowDate = new Date();
  const existingUser = await fsGetDoc(fsAuth, 'users', caller.uid).catch(() => null);
  if (caller.isPrimarySuperAdmin) {
    const cleanUser = buildCleanUserDoc(existingUser, {
      uid: caller.uid,
      displayName: caller.displayName || existingUser?.displayName || 'Super Admin',
      email: caller.email,
      role: 'super_admin',
      isPrimarySuperAdmin: true,
      accountStatus: 'active',
      emailVerified: caller.emailVerified,
      providerId: caller.providerId || existingUser?.providerId || 'password',
      lastLoginAt: caller.lastLoginAt || nowDate.toISOString(),
      createdAt: existingUser?.createdAt || nowDate,
      updatedAt: nowDate,
    });
    await fsSetDoc(fsAuth, 'users', caller.uid, cleanUser).catch(() => {});
    const existingAdmin = await fsGetDoc(fsAuth, 'admins', caller.uid).catch(() => null);
    await fsSetDoc(fsAuth, 'admins', caller.uid, {
      uid: caller.uid,
      email: cleanUser.email,
      role: 'super_admin',
      createdAt: toFirestoreTimestampDate(existingAdmin?.createdAt || existingUser?.createdAt, nowDate),
    }).catch(() => {});
    return true;
  }

  const nextStatus = caller.disabled
    ? 'disabled'
    : existingUser?.accountStatus === 'disabled'
      ? 'disabled'
      : 'active';
  const cleanUser = buildCleanUserDoc(existingUser, {
    uid: caller.uid,
    displayName:
      existingUser?.displayName ||
      caller.displayName ||
      (caller.email ? caller.email.split('@')[0] : 'School User'),
    email: caller.email,
    role: existingUser?.role || caller.role || 'student',
    isPrimarySuperAdmin: false,
    accountStatus: nextStatus,
    emailVerified: caller.emailVerified,
    providerId: caller.providerId || existingUser?.providerId || 'password',
    lastLoginAt: caller.lastLoginAt || nowDate.toISOString(),
    createdAt: existingUser?.createdAt || nowDate,
    updatedAt: nowDate,
  });
  await fsSetDoc(fsAuth, 'users', caller.uid, cleanUser).catch(() => {});
  return true;
}

export async function setUserRoleWithSync(env = {}, caller, { uid, role, emailHint = '', displayNameHint = '' }) {
  const cleanUid = String(uid || '').trim();
  const cleanRole = String(role || '').trim();
  if (!cleanUid || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanUid)) {
    return { status: 400, body: { error: 'Valid user UID is required.' } };
  }
  if (!ALLOWED_USER_ROLES.has(cleanRole)) {
    return { status: 400, body: { error: 'Invalid role selected.' } };
  }
  if (cleanUid === caller.uid && !caller.isPrimarySuperAdmin) {
    return { status: 403, body: { error: 'Users cannot change their own role.' } };
  }
  if (cleanUid === caller.uid && !['super_admin', 'school_admin'].includes(cleanRole)) {
    return { status: 400, body: { error: 'You cannot remove your own admin role.' } };
  }
  if (cleanRole === 'super_admin' && !caller.isPrimarySuperAdmin) {
    return {
      status: 403,
      body: { error: 'Only Primary Super Admin can assign or modify the Super Admin role.' },
    };
  }

  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
  if (!fsAuth || fsAuth.mode !== 'service_account') {
    return {
      status: 200,
      body: {
        ok: false,
        fallbackToClient: true,
        reason: 'service_account_not_configured',
      },
    };
  }

  const existingUser = await fsGetDoc(fsAuth, 'users', cleanUid).catch(() => null);
  let authUser = null;
  if (!existingUser) {
    authUser = await getFirebaseAuthUserByUid(env, cleanUid);
    if (!authUser && !emailHint) {
      return { status: 404, body: { error: 'User record not found in Firestore or Firebase Auth.' } };
    }
  }

  const superAdminEmail = getSuperAdminEmail(env);
  const resolvedEmail = String(
    existingUser?.email || authUser?.email || emailHint || `${cleanUid}@portal.local`
  ).trim();
  const targetIsPrimary = Boolean(
    existingUser?.isPrimarySuperAdmin ||
      (superAdminEmail && resolvedEmail.toLowerCase() === superAdminEmail)
  );
  if (targetIsPrimary) {
    return {
      status: 403,
      body: { error: 'Primary Super Admin role cannot be modified.' },
    };
  }

  if ((existingUser?.role === 'super_admin' || cleanRole === 'super_admin') && !caller.isPrimarySuperAdmin) {
    return {
      status: 403,
      body: { error: 'Only Primary Super Admin can assign or modify the Super Admin role.' },
    };
  }

  const nowDate = new Date();
  const hasExistingLink = Boolean(
    existingUser?.linkedTeacherId ||
      existingUser?.linkedStudentId ||
      (Array.isArray(existingUser?.linkedStudentIds) && existingUser.linkedStudentIds.length > 0)
  );
  const cleanUser = buildCleanUserDoc(existingUser, {
    uid: cleanUid,
    displayName:
      existingUser?.displayName ||
      authUser?.displayName ||
      displayNameHint ||
      (resolvedEmail ? resolvedEmail.split('@')[0] : 'School User'),
    email: resolvedEmail,
    role: cleanRole,
    assignmentStatus: hasExistingLink ? 'linked' : 'assigned',
    isPrimarySuperAdmin: false,
    accountStatus: authUser?.disabled
      ? 'disabled'
      : existingUser?.accountStatus === 'disabled'
        ? 'disabled'
        : 'active',
    emailVerified:
      typeof authUser?.emailVerified === 'boolean'
        ? authUser.emailVerified
        : Boolean(existingUser?.emailVerified),
    providerId: String(
      authUser?.providerUserInfo?.[0]?.providerId || existingUser?.providerId || 'password'
    ),
    lastLoginAt: existingUser?.lastLoginAt || toIsoMaybe(authUser?.lastLoginAt) || '',
    createdAt: existingUser?.createdAt || toIsoMaybe(authUser?.createdAt) || nowDate,
    updatedAt: nowDate,
  });

  await fsSetDoc(fsAuth, 'users', cleanUid, cleanUser);

  const willBeAdmin = cleanRole === 'school_admin' || cleanRole === 'super_admin';
  if (willBeAdmin) {
    const existingAdmin = await fsGetDoc(fsAuth, 'admins', cleanUid).catch(() => null);
    await fsSetDoc(fsAuth, 'admins', cleanUid, {
      uid: cleanUid,
      email: cleanUser.email,
      role: cleanRole,
      createdAt: toFirestoreTimestampDate(existingAdmin?.createdAt || cleanUser.createdAt, nowDate),
    });
  } else {
    await fsDeleteDoc(fsAuth, 'admins', cleanUid).catch(() => {});
  }

  await fsSetDoc(fsAuth, 'audit_logs', `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, {
    action: 'UPDATE_USER_ROLE',
    module: 'users',
    targetId: cleanUid,
    summary: `Changed role of ${cleanUser.email} to ${cleanRole}`.slice(0, 500),
    actorUid: caller.uid,
    actorEmail: caller.email || '',
    actorRole: caller.role || 'super_admin',
    createdAt: nowDate,
  }).catch(() => {});

  return {
    status: 200,
    body: {
      ok: true,
      serverSynced: true,
      uid: cleanUid,
      role: cleanRole,
      user: {
        ...cleanUser,
        createdAt: cleanUser.createdAt.toISOString(),
        updatedAt: cleanUser.updatedAt.toISOString(),
      },
    },
  };
}

function isProfileSelectionCompatibleWithRole(role, selection) {
  const sel = String(selection || 'none').trim();
  if (!sel || sel === 'none') return true;
  if (sel.startsWith('unlink_stu:')) return role === 'parent';
  if (sel.startsWith('stu:')) return role === 'student' || role === 'parent';
  if (sel.startsWith('tch:')) {
    return [
      'super_admin',
      'school_admin',
      'head_teacher',
      'teacher',
      'staff',
      'accountant',
      'receptionist',
      'scanner',
    ].includes(role);
  }
  return false;
}

export async function linkUserProfileWithSync(
  env = {},
  caller,
  { uid, selection = 'none', role = '', emailHint = '', displayNameHint = '' }
) {
  const cleanUid = String(uid || '').trim();
  const cleanSelection = String(selection || 'none').trim();
  const cleanRequestedRole = String(role || '').trim();
  if (!cleanUid || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanUid)) {
    return { status: 400, body: { error: 'Valid user UID is required.' } };
  }
  if (cleanRequestedRole && !ALLOWED_USER_ROLES.has(cleanRequestedRole)) {
    return { status: 400, body: { error: 'Invalid role selected.' } };
  }

  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
  if (!fsAuth || fsAuth.mode !== 'service_account') {
    return {
      status: 200,
      body: { ok: false, fallbackToClient: true, reason: 'service_account_not_configured' },
    };
  }

  const existingUser = await fsGetDoc(fsAuth, 'users', cleanUid).catch(() => null);
  const authUser = existingUser ? null : await getFirebaseAuthUserByUid(env, cleanUid);
  if (!existingUser && !authUser && !emailHint) {
    return { status: 404, body: { error: 'User not found in Firestore or Firebase Auth.' } };
  }

  const superAdminEmail = getSuperAdminEmail(env);
  const resolvedEmail = String(
    existingUser?.email || authUser?.email || emailHint || `${cleanUid}@portal.local`
  ).trim();
  const targetIsPrimary = Boolean(
    existingUser?.isPrimarySuperAdmin ||
      (superAdminEmail && resolvedEmail.toLowerCase() === superAdminEmail)
  );
  if (targetIsPrimary && cleanRequestedRole && cleanRequestedRole !== 'super_admin') {
    return { status: 403, body: { error: 'Primary Super Admin role cannot be modified.' } };
  }
  if (
    !caller.isPrimarySuperAdmin &&
    (existingUser?.role === 'super_admin' || cleanRequestedRole === 'super_admin')
  ) {
    return { status: 403, body: { error: 'Only Primary Super Admin can modify a Super Admin user.' } };
  }
  if (
    cleanRequestedRole &&
    cleanUid === caller.uid &&
    !caller.isPrimarySuperAdmin &&
    cleanRequestedRole !== existingUser?.role
  ) {
    return { status: 403, body: { error: 'Users cannot change their own role.' } };
  }

  const targetRole = targetIsPrimary
    ? 'super_admin'
    : cleanRequestedRole || String(existingUser?.role || 'student');

  if (!isProfileSelectionCompatibleWithRole(targetRole, cleanSelection)) {
    return {
      status: 400,
      body: { error: `Selected profile type is incompatible with role "${targetRole}".` },
    };
  }

  const nowDate = new Date();
  const allStudents = await fsListCollection(fsAuth, 'students', 1500).catch(() => []);
  const allTeachers = await fsListCollection(fsAuth, 'teachers', 1000).catch(() => []);
  const allUsers = await fsListCollection(fsAuth, 'users', 1500).catch(() => []);
  const allQrTokens = await fsListCollection(fsAuth, 'qr_tokens', 2000).catch(() => []);

  const existingLinkedChildIds = Array.from(
    new Set(
      [
        String(existingUser?.linkedStudentId || '').trim(),
        ...(Array.isArray(existingUser?.linkedStudentIds) ? existingUser.linkedStudentIds : []),
      ].filter(Boolean)
    )
  );

  let nextStudentId = '';
  let nextStudentIds = [];
  let nextTeacherId = '';
  let summaryLabel = 'Disconnected profile link';

  if (targetRole === 'parent' && cleanSelection.startsWith('unlink_stu:')) {
    const removeId = cleanSelection.slice('unlink_stu:'.length);
    nextStudentIds = existingLinkedChildIds.filter((sid) => sid !== removeId);
    nextStudentId = nextStudentIds[0] || '';
    const stu = allStudents.find((s) => s.id === removeId);
    summaryLabel = stu ? `Unlinked child ${stu.nameEn || stu.nameBn} (${stu.studentCode || removeId})` : `Unlinked child ${removeId}`;
    if (stu && stu.parentUid === cleanUid) {
      await fsPatchDoc(fsAuth, 'students', stu.id, { parentUid: '', updatedAt: nowDate });
    }
  } else if (targetRole === 'parent' && cleanSelection.startsWith('stu:')) {
    const addId = cleanSelection.slice(4);
    const stu = allStudents.find((s) => s.id === addId);
    if (!stu) {
      return { status: 404, body: { error: 'Selected student profile was not found.' } };
    }
    nextStudentIds = Array.from(new Set([...existingLinkedChildIds, addId])).slice(0, 20);
    nextStudentId = nextStudentIds[0] || '';
    summaryLabel = `Linked parent to child ${stu.nameEn || stu.nameBn} (${stu.studentCode || stu.id})`;
    await fsPatchDoc(fsAuth, 'students', stu.id, { parentUid: cleanUid, updatedAt: nowDate });
    for (const tch of allTeachers) {
      if (tch.id === existingUser?.linkedTeacherId || tch.ownerUid === cleanUid) {
        await fsPatchDoc(fsAuth, 'teachers', tch.id, { ownerUid: '', updatedAt: nowDate });
      }
    }
  } else {
    // Clear previous links held by this user
    for (const stu of allStudents) {
      if (
        stu.id === existingUser?.linkedStudentId ||
        existingLinkedChildIds.includes(stu.id) ||
        stu.ownerUid === cleanUid ||
        stu.parentUid === cleanUid
      ) {
        const patch = { updatedAt: nowDate };
        if (stu.ownerUid === cleanUid) patch.ownerUid = '';
        if (stu.parentUid === cleanUid) patch.parentUid = '';
        await fsPatchDoc(fsAuth, 'students', stu.id, patch);
      }
    }
    for (const tch of allTeachers) {
      if (tch.id === existingUser?.linkedTeacherId || tch.ownerUid === cleanUid) {
        await fsPatchDoc(fsAuth, 'teachers', tch.id, { ownerUid: '', updatedAt: nowDate });
      }
    }
    for (const qr of allQrTokens) {
      if (qr.ownerUid === cleanUid) {
        await fsPatchDoc(fsAuth, 'qr_tokens', qr.id, { ownerUid: '', updatedAt: nowDate });
      }
    }

    if (cleanSelection.startsWith('stu:')) {
      const sid = cleanSelection.slice(4);
      const stu = allStudents.find((s) => s.id === sid);
      if (!stu) {
        return { status: 404, body: { error: 'Selected student profile was not found.' } };
      }
      // Prevent duplicate single-owner student profile links by cleanly detaching stale owner user
      const prevOwnerUid = String(stu.ownerUid || '').trim();
      if (prevOwnerUid && prevOwnerUid !== cleanUid) {
        const prevUser = allUsers.find((u) => (u.uid || u.id) === prevOwnerUid);
        if (prevUser) {
          const prevKids = (Array.isArray(prevUser.linkedStudentIds) ? prevUser.linkedStudentIds : []).filter(
            (id) => id !== sid
          );
          await fsPatchDoc(fsAuth, 'users', prevOwnerUid, {
            linkedStudentId: prevKids[0] || '',
            linkedStudentIds: prevKids,
            assignmentStatus: prevKids.length > 0 ? 'linked' : 'assigned',
            updatedAt: nowDate,
          }).catch(() => {});
        }
      }
      nextStudentId = sid;
      nextStudentIds = [sid];
      summaryLabel = `Linked student ${stu.nameEn || stu.nameBn} (${stu.studentCode || sid})`;
      await fsPatchDoc(fsAuth, 'students', stu.id, { ownerUid: cleanUid, updatedAt: nowDate });
      for (const qr of allQrTokens.filter((q) => q.studentId === stu.id && q.active !== false)) {
        await fsPatchDoc(fsAuth, 'qr_tokens', qr.id, { ownerUid: cleanUid, updatedAt: nowDate });
      }
    } else if (cleanSelection.startsWith('tch:')) {
      const tid = cleanSelection.slice(4);
      const tch = allTeachers.find((t) => t.id === tid);
      if (!tch) {
        return { status: 404, body: { error: 'Selected teacher/staff profile was not found.' } };
      }
      const prevOwnerUid = String(tch.ownerUid || '').trim();
      if (prevOwnerUid && prevOwnerUid !== cleanUid) {
        const prevUser = allUsers.find((u) => (u.uid || u.id) === prevOwnerUid);
        if (prevUser) {
          await fsPatchDoc(fsAuth, 'users', prevOwnerUid, {
            linkedTeacherId: '',
            assignmentStatus:
              prevUser.linkedStudentId ||
              (Array.isArray(prevUser.linkedStudentIds) && prevUser.linkedStudentIds.length > 0)
                ? 'linked'
                : 'assigned',
            updatedAt: nowDate,
          }).catch(() => {});
        }
      }
      nextTeacherId = tid;
      summaryLabel = `Linked ${tch.roleType || 'teacher'} ${tch.nameEn || tch.nameBn} (${tch.teacherCode || tid})`;
      await fsPatchDoc(fsAuth, 'teachers', tch.id, { ownerUid: cleanUid, updatedAt: nowDate });
      for (const qr of allQrTokens.filter((q) => q.studentId === tch.id && q.active !== false)) {
        await fsPatchDoc(fsAuth, 'qr_tokens', qr.id, { ownerUid: cleanUid, updatedAt: nowDate });
      }
    }
  }

  const hasAnyLink = Boolean(nextTeacherId || nextStudentId || nextStudentIds.length > 0);
  const nextAssignmentStatus = hasAnyLink
    ? 'linked'
    : cleanRequestedRole ||
        existingUser?.assignmentStatus === 'assigned' ||
        ['super_admin', 'school_admin'].includes(targetRole) ||
        targetRole !== 'student'
      ? 'assigned'
      : 'pending';

  const cleanUser = buildCleanUserDoc(existingUser, {
    uid: cleanUid,
    displayName:
      existingUser?.displayName ||
      authUser?.displayName ||
      displayNameHint ||
      (resolvedEmail ? resolvedEmail.split('@')[0] : 'School User'),
    email: resolvedEmail,
    role: targetRole,
    assignmentStatus: nextAssignmentStatus,
    isPrimarySuperAdmin: targetIsPrimary,
    accountStatus: targetIsPrimary
      ? 'active'
      : authUser?.disabled
        ? 'disabled'
        : existingUser?.accountStatus === 'disabled'
          ? 'disabled'
          : 'active',
    emailVerified:
      typeof authUser?.emailVerified === 'boolean'
        ? authUser.emailVerified
        : Boolean(existingUser?.emailVerified),
    providerId: String(
      authUser?.providerUserInfo?.[0]?.providerId || existingUser?.providerId || 'password'
    ),
    lastLoginAt: existingUser?.lastLoginAt || toIsoMaybe(authUser?.lastLoginAt) || '',
    linkedStudentId: nextStudentId,
    linkedStudentIds: nextStudentIds,
    linkedTeacherId: nextTeacherId,
    createdAt: existingUser?.createdAt || toIsoMaybe(authUser?.createdAt) || nowDate,
    updatedAt: nowDate,
  });

  await fsSetDoc(fsAuth, 'users', cleanUid, cleanUser);

  const willBeAdmin = cleanUser.role === 'school_admin' || cleanUser.role === 'super_admin';
  if (willBeAdmin) {
    const existingAdmin = await fsGetDoc(fsAuth, 'admins', cleanUid).catch(() => null);
    await fsSetDoc(fsAuth, 'admins', cleanUid, {
      uid: cleanUid,
      email: cleanUser.email,
      role: cleanUser.role,
      createdAt: toFirestoreTimestampDate(existingAdmin?.createdAt || cleanUser.createdAt, nowDate),
    });
  } else {
    await fsDeleteDoc(fsAuth, 'admins', cleanUid).catch(() => {});
  }

  await fsSetDoc(fsAuth, 'audit_logs', `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, {
    action:
      cleanSelection === 'none' || cleanSelection.startsWith('unlink_stu:')
        ? 'DISCONNECT_USER_PROFILE'
        : 'LINK_USER_PROFILE',
    module: 'users',
    targetId: cleanUid,
    summary: `${cleanUser.email}: ${summaryLabel}`.slice(0, 500),
    actorUid: caller.uid,
    actorEmail: caller.email || '',
    actorRole: caller.role || 'school_admin',
    createdAt: nowDate,
  }).catch(() => {});

  return {
    status: 200,
    body: {
      ok: true,
      serverSynced: true,
      user: {
        ...cleanUser,
        createdAt: cleanUser.createdAt.toISOString(),
        updatedAt: cleanUser.updatedAt.toISOString(),
      },
    },
  };
}

export async function createUserWithSync(
  env = {},
  caller,
  { identifier = '', password = '', displayName = '', role = 'teacher', linkSelection = 'none', uid: providedUid = '' }
) {
  const cleanRole = String(role || 'teacher').trim();
  if (!ALLOWED_USER_ROLES.has(cleanRole)) {
    return { status: 400, body: { error: 'Invalid role selected.' } };
  }
  if (cleanRole === 'super_admin' && !caller.isPrimarySuperAdmin) {
    return { status: 403, body: { error: 'Only Primary Super Admin can create a Super Admin user.' } };
  }

  const { email, userId } = normalizePortalIdentifierEmail(identifier);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { status: 400, body: { error: 'Valid Email or User ID is required.' } };
  }
  if (!isProfileSelectionCompatibleWithRole(cleanRole, linkSelection)) {
    return { status: 400, body: { error: `Selected profile type is incompatible with role "${cleanRole}".` } };
  }

  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
  if (!fsAuth || fsAuth.mode !== 'service_account') {
    return {
      status: 200,
      body: { ok: false, fallbackToClientAuth: true, reason: 'service_account_not_configured' },
    };
  }

  const existingUsers = await fsListCollection(fsAuth, 'users', 1500).catch(() => []);
  const dupEmailUser = existingUsers.find(
    (u) => String(u.email || '').trim().toLowerCase() === email.toLowerCase() && (u.uid || u.id) !== providedUid
  );
  if (dupEmailUser) {
    return { status: 409, body: { error: 'An account with this Email / User ID already exists.' } };
  }

  let uid = String(providedUid || '').trim();
  const cleanName = String(displayName || userId || email.split('@')[0] || 'School User').trim().slice(0, 160);

  if (!uid) {
    if (!password || String(password).length < 6) {
      return { status: 400, body: { error: 'Password must be at least 6 characters.' } };
    }
    const createdAuth = await createFirebaseAuthUser(env, {
      email,
      password,
      displayName: cleanName,
    });
    if (!createdAuth.ok) {
      if (createdAuth.skipped) {
        return {
          status: 200,
          body: { ok: false, fallbackToClientAuth: true, reason: createdAuth.reason },
        };
      }
      const errCode = String(createdAuth.error || '');
      const status = errCode.includes('EMAIL_EXISTS') ? 409 : 400;
      return { status, body: { error: errCode } };
    }
    uid = createdAuth.uid;
  }

  const nowDate = new Date();
  const baseUser = buildCleanUserDoc(null, {
    uid,
    userId: userId.slice(0, 80),
    displayName: cleanName,
    email,
    role: cleanRole,
    assignmentStatus: 'assigned',
    isPrimarySuperAdmin: false,
    accountStatus: 'active',
    emailVerified: false,
    providerId: 'password',
    createdAt: nowDate,
    updatedAt: nowDate,
  });
  await fsSetDoc(fsAuth, 'users', uid, baseUser);

  if (cleanRole === 'school_admin' || cleanRole === 'super_admin') {
    await fsSetDoc(fsAuth, 'admins', uid, {
      uid,
      email: baseUser.email,
      role: cleanRole,
      createdAt: nowDate,
    });
  }

  await fsSetDoc(fsAuth, 'audit_logs', `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, {
    action: 'CREATE_FIREBASE_USER',
    module: 'users',
    targetId: uid,
    summary: `Created Firebase user ${baseUser.email} (${cleanRole})`.slice(0, 500),
    actorUid: caller.uid,
    actorEmail: caller.email || '',
    actorRole: caller.role || 'school_admin',
    createdAt: nowDate,
  }).catch(() => {});

  if (linkSelection && linkSelection !== 'none') {
    return linkUserProfileWithSync(env, caller, {
      uid,
      selection: linkSelection,
      role: cleanRole,
      emailHint: email,
      displayNameHint: cleanName,
    });
  }

  return {
    status: 200,
    body: {
      ok: true,
      serverSynced: true,
      user: {
        ...baseUser,
        createdAt: baseUser.createdAt.toISOString(),
        updatedAt: baseUser.updatedAt.toISOString(),
      },
    },
  };
}

export async function setUserPermissionsWithSync(
  env = {},
  caller,
  { targetUid, allow = [], deny = [] }
) {
  const cleanTargetUid = String(targetUid || '').trim();
  if (!cleanTargetUid) {
    return { status: 400, body: { error: 'Valid target user ID is required.' } };
  }
  if (cleanTargetUid === caller.uid) {
    return { status: 403, body: { error: 'Users cannot modify their own permissions.' } };
  }
  if (Array.isArray(allow) && allow.some((k) => String(k || '').trim() === 'system_settings')) {
    return { status: 403, body: { error: 'system_settings is reserved strictly for Primary Super Admin.' } };
  }

  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
  if (!fsAuth || fsAuth.mode !== 'service_account') {
    return {
      status: 200,
      body: { ok: false, fallbackToClient: true, reason: 'service_account_not_configured' },
    };
  }

  const [targetUser, settingsDoc] = await Promise.all([
    fsGetDoc(fsAuth, 'users', cleanTargetUid).catch(() => null),
    fsGetDoc(fsAuth, 'school_settings', 'main').catch(() => null),
  ]);

  const superAdminEmail = getSuperAdminEmail(env);
  const targetIsPrimary = Boolean(
    targetUser?.isPrimarySuperAdmin ||
      (superAdminEmail && String(targetUser?.email || '').toLowerCase() === superAdminEmail)
  );
  if (targetIsPrimary) {
    return { status: 403, body: { error: 'Primary Super Admin permissions cannot be modified.' } };
  }
  if (targetUser?.role === 'super_admin' && !caller.isPrimarySuperAdmin) {
    return { status: 403, body: { error: 'Only Primary Super Admin can modify Super Admin permissions.' } };
  }

  const cleanAllow = Array.from(
    new Set(
      (Array.isArray(allow) ? allow : [])
        .map((k) => String(k || '').trim())
        .filter((k) => k !== 'system_settings' && ALL_MANAGEABLE_PERMISSIONS.has(k))
    )
  );
  const cleanDeny = Array.from(
    new Set(
      (Array.isArray(deny) ? deny : [])
        .map((k) => String(k || '').trim())
        .filter((k) => k !== 'system_settings' && ALL_MANAGEABLE_PERMISSIONS.has(k) && !cleanAllow.includes(k))
    )
  );

  // School Admin can never grant a permission they don't hold themselves
  if (!caller.isPrimarySuperAdmin) {
    const callerRolePerms = Array.isArray(settingsDoc?.rolePermissions?.[caller.role])
      ? settingsDoc.rolePermissions[caller.role]
      : DEFAULT_ROLE_PERMS_SERVER[caller.role] || [];
    const callerOverrides = settingsDoc?.userPermissionOverrides?.[caller.uid] || {};
    const callerSet = new Set(callerRolePerms.filter((k) => k !== 'system_settings'));
    if (Array.isArray(callerOverrides.allow)) {
      callerOverrides.allow.forEach((k) => {
        if (k !== 'system_settings') callerSet.add(k);
      });
    }
    if (Array.isArray(callerOverrides.deny)) {
      callerOverrides.deny.forEach((k) => callerSet.delete(k));
    }
    const unauthorized = cleanAllow.filter((k) => !callerSet.has(k));
    if (unauthorized.length > 0) {
      return {
        status: 403,
        body: { error: `School Admin cannot grant unheld permission(s): ${unauthorized.join(', ')}` },
      };
    }
  }

  const currentOverrides =
    settingsDoc?.userPermissionOverrides && typeof settingsDoc.userPermissionOverrides === 'object'
      ? { ...settingsDoc.userPermissionOverrides }
      : {};
  if (cleanAllow.length === 0 && cleanDeny.length === 0) {
    delete currentOverrides[cleanTargetUid];
  } else {
    currentOverrides[cleanTargetUid] = { allow: cleanAllow, deny: cleanDeny };
  }

  const nowDate = new Date();
  await fsPatchDoc(fsAuth, 'school_settings', 'main', {
    userPermissionOverrides: currentOverrides,
    updatedBy: caller.uid,
    updatedAt: nowDate,
  });

  await fsSetDoc(fsAuth, 'audit_logs', `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, {
    action: 'UPDATE_USER_PERMISSIONS',
    module: 'users',
    targetId: cleanTargetUid,
    summary: `Updated permissions for ${targetUser?.email || cleanTargetUid}: +[${cleanAllow.join(',')}] -[${cleanDeny.join(',')}]`.slice(0, 500),
    actorUid: caller.uid,
    actorEmail: caller.email || '',
    actorRole: caller.role || 'school_admin',
    createdAt: nowDate,
  }).catch(() => {});

  return {
    status: 200,
    body: {
      ok: true,
      serverSynced: true,
      targetUid: cleanTargetUid,
      userPermissionOverrides: currentOverrides,
    },
  };
}

export async function deleteUserWithSync(env = {}, caller, { uid, deleteAuth = false }) {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanUid)) {
    return { status: 400, body: { error: 'Valid user UID is required.' } };
  }
  if (cleanUid === caller.uid) {
    return { status: 400, body: { error: 'You cannot delete your own account.' } };
  }

  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
  if (!fsAuth || fsAuth.mode !== 'service_account') {
    return {
      status: 200,
      body: { ok: false, fallbackToClient: true, reason: 'service_account_not_configured' },
    };
  }

  const targetUser = await fsGetDoc(fsAuth, 'users', cleanUid).catch(() => null);
  const superAdminEmail = getSuperAdminEmail(env);
  const targetIsPrimary = Boolean(
    targetUser?.isPrimarySuperAdmin ||
      (superAdminEmail && String(targetUser?.email || '').toLowerCase() === superAdminEmail)
  );
  if (targetIsPrimary || targetUser?.role === 'super_admin') {
    return { status: 403, body: { error: 'Super Admin accounts cannot be deleted.' } };
  }

  const nowDate = new Date();
  const [allStudents, allTeachers, allQrTokens, settingsDoc] = await Promise.all([
    fsListCollection(fsAuth, 'students', 1500).catch(() => []),
    fsListCollection(fsAuth, 'teachers', 1000).catch(() => []),
    fsListCollection(fsAuth, 'qr_tokens', 2000).catch(() => []),
    fsGetDoc(fsAuth, 'school_settings', 'main').catch(() => null),
  ]);

  for (const stu of allStudents) {
    if (
      stu.id === targetUser?.linkedStudentId ||
      (Array.isArray(targetUser?.linkedStudentIds) && targetUser.linkedStudentIds.includes(stu.id)) ||
      stu.ownerUid === cleanUid ||
      stu.parentUid === cleanUid
    ) {
      const patch = { updatedAt: nowDate };
      if (stu.ownerUid === cleanUid) patch.ownerUid = '';
      if (stu.parentUid === cleanUid) patch.parentUid = '';
      await fsPatchDoc(fsAuth, 'students', stu.id, patch).catch(() => {});
    }
  }
  for (const tch of allTeachers) {
    if (tch.id === targetUser?.linkedTeacherId || tch.ownerUid === cleanUid) {
      await fsPatchDoc(fsAuth, 'teachers', tch.id, { ownerUid: '', updatedAt: nowDate }).catch(() => {});
    }
  }
  for (const qr of allQrTokens) {
    if (qr.ownerUid === cleanUid) {
      await fsPatchDoc(fsAuth, 'qr_tokens', qr.id, { ownerUid: '', updatedAt: nowDate }).catch(() => {});
    }
  }

  if (settingsDoc?.userPermissionOverrides && settingsDoc.userPermissionOverrides[cleanUid]) {
    const nextOverrides = { ...settingsDoc.userPermissionOverrides };
    delete nextOverrides[cleanUid];
    await fsPatchDoc(fsAuth, 'school_settings', 'main', {
      userPermissionOverrides: nextOverrides,
      updatedBy: caller.uid,
      updatedAt: nowDate,
    }).catch(() => {});
  }

  await fsDeleteDoc(fsAuth, 'admins', cleanUid).catch(() => {});
  await fsDeleteDoc(fsAuth, 'users', cleanUid).catch(() => {});

  let authDeleted = false;
  if (deleteAuth) {
    const authDel = await deleteFirebaseAuthUser(env, cleanUid);
    authDeleted = Boolean(authDel.ok);
  }

  await fsSetDoc(fsAuth, 'audit_logs', `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, {
    action: 'DELETE_USER',
    module: 'users',
    targetId: cleanUid,
    summary: `Deleted user ${targetUser?.email || cleanUid} (${targetUser?.role || 'unknown'})`.slice(0, 500),
    actorUid: caller.uid,
    actorEmail: caller.email || '',
    actorRole: caller.role || 'school_admin',
    createdAt: nowDate,
  }).catch(() => {});

  return {
    status: 200,
    body: {
      ok: true,
      serverSynced: true,
      uid: cleanUid,
      authDeleted,
    },
  };
}

export async function syncAllFirebaseUsersToFirestore(env = {}, callerIdToken = '') {
  const fsAuth = await resolveFirestoreAuth(env, callerIdToken);
  const superAdminEmail = getSuperAdminEmail(env);
  const fsUsers = fsAuth ? await fsListCollection(fsAuth, 'users', 1500).catch(() => []) : [];
  const authRes = await listFirebaseAuthUsers(env);

  const byUid = new Map();
  fsUsers.forEach((docItem) => {
    const uid = String(docItem.uid || docItem.id || '').trim();
    if (!uid) return;
    const email = String(docItem.email || '').trim();
    const isPrimary = Boolean(
      docItem.isPrimarySuperAdmin || (superAdminEmail && email.toLowerCase() === superAdminEmail)
    );
    byUid.set(uid, {
      ...docItem,
      uid,
      firestoreSynced: true,
      assignmentStatus: computeUserAssignmentStatus(docItem, isPrimary),
    });
  });

  let syncedCount = 0;
  if (authRes.available) {
    const nowDate = new Date();
    for (const au of authRes.users) {
      const uid = String(au.localId || '').trim();
      if (!uid) continue;
      const email = String(au.email || '').trim();
      const isPrimary = Boolean(superAdminEmail && email.toLowerCase() === superAdminEmail);
      const existing = byUid.get(uid);
      const providerId = String(au.providerUserInfo?.[0]?.providerId || existing?.providerId || 'password');
      const emailVerified = Boolean(au.emailVerified);
      const accountStatus = isPrimary
        ? 'active'
        : au.disabled
          ? 'disabled'
          : existing?.accountStatus === 'disabled'
            ? 'disabled'
            : 'active';
      const lastLoginAt = toIsoMaybe(au.lastLoginAt) || existing?.lastLoginAt || '';
      const createdAt = existing?.createdAt || toIsoMaybe(au.createdAt) || nowDate;
      const displayName = String(
        existing?.displayName || au.displayName || (email ? email.split('@')[0] : uid)
      ).slice(0, 160);
      // Security: Never auto-grant super_admin/school_admin from Auth presence alone
      const role = isPrimary
        ? 'super_admin'
        : String(existing?.role || 'student');
      const assignmentStatus = existing
        ? computeUserAssignmentStatus({ ...existing, role }, isPrimary)
        : isPrimary
          ? 'assigned'
          : 'pending';

      const needsCreate = !existing;
      const needsSync =
        needsCreate ||
        existing.email !== email ||
        existing.emailVerified !== emailVerified ||
        existing.accountStatus !== accountStatus ||
        Boolean(existing.isPrimarySuperAdmin) !== isPrimary ||
        (lastLoginAt && existing.lastLoginAt !== lastLoginAt) ||
        (isPrimary && existing.role !== 'super_admin') ||
        existing.assignmentStatus !== assignmentStatus;

      if (fsAuth && fsAuth.mode === 'service_account' && needsSync) {
        const nextDoc = buildCleanUserDoc(existing, {
          uid,
          displayName: displayName || 'School User',
          email: email || `${uid}@portal.local`,
          role,
          assignmentStatus,
          isPrimarySuperAdmin: isPrimary,
          accountStatus,
          emailVerified,
          providerId,
          lastLoginAt,
          createdAt,
          updatedAt: nowDate,
        });
        await fsSetDoc(fsAuth, 'users', uid, nextDoc).catch(() => {});
        if (isPrimary) {
          await fsSetDoc(fsAuth, 'admins', uid, {
            uid,
            email: nextDoc.email,
            role: 'super_admin',
            createdAt: toFirestoreTimestampDate(existing?.createdAt, nowDate),
          }).catch(() => {});
        }
        byUid.set(uid, {
          ...nextDoc,
          firestoreSynced: true,
          createdAt: nextDoc.createdAt.toISOString(),
          updatedAt: nextDoc.updatedAt.toISOString(),
        });
        syncedCount += 1;
      } else if (needsCreate) {
        byUid.set(uid, {
          uid,
          displayName: displayName || 'Pending User',
          email: email || `${uid}@portal.local`,
          role,
          assignmentStatus,
          isPrimarySuperAdmin: isPrimary,
          accountStatus,
          emailVerified,
          providerId,
          lastLoginAt,
          linkedStudentId: '',
          linkedStudentIds: [],
          linkedTeacherId: '',
          firestoreSynced: false,
          createdAt: toIsoMaybe(au.createdAt) || nowDate.toISOString(),
          updatedAt: nowDate.toISOString(),
        });
      }
    }
  }

  const users = Array.from(byUid.values()).sort((a, b) => {
    const aPrim = a.isPrimarySuperAdmin ? 1 : 0;
    const bPrim = b.isPrimarySuperAdmin ? 1 : 0;
    if (aPrim !== bPrim) return bPrim - aPrim;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });

  return {
    authSyncAvailable: authRes.available,
    authSyncReason: authRes.available ? undefined : authRes.reason,
    authSyncError: authRes.error,
    syncedCount,
    totalAuthUsers: authRes.available ? authRes.users.length : users.length,
    users,
  };
}

// ---------------------------------------------------------------------------
// Meta Graph API Integration & 24h Standard Messaging Window Policy
// ---------------------------------------------------------------------------

export async function fetchFacebookPageProfile(env = {}) {
  const cfg = await resolveMessengerEnvWithKV(env);
  if (!cfg.pageAccessToken) {
    return {
      connected: false,
      pageId: cfg.pageId || '',
      pageName: '',
      error: 'PAGE_ACCESS_TOKEN not configured on server',
    };
  }
  const target = cfg.pageId ? encodeURIComponent(cfg.pageId) : 'me';
  try {
    const resp = await fetch(
      `https://graph.facebook.com/${META_GRAPH_VERSION}/${target}?fields=id,name,username&access_token=${encodeURIComponent(
        cfg.pageAccessToken
      )}`
    );
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.error) {
      const errMsg = data?.error?.message || `Graph API HTTP ${resp.status}`;
      return {
        connected: false,
        pageId: cfg.pageId || '',
        pageName: '',
        error: errMsg,
        errorCode: data?.error?.code,
      };
    }
    return {
      connected: true,
      pageId: String(data.id || cfg.pageId || ''),
      pageName: String(data.name || ''),
      pageUsername: String(data.username || ''),
    };
  } catch (err) {
    return {
      connected: false,
      pageId: cfg.pageId || '',
      pageName: '',
      error: err instanceof Error ? err.message : 'Network error reaching Meta Graph API',
    };
  }
}

export function evaluateMessagingPolicy({ guardianDoc, settingsDoc, explicitTag }) {
  if (guardianDoc) {
    if (guardianDoc.status === 'disconnected' || guardianDoc.status === 'blocked') {
      return {
        allowed: false,
        reason: `Guardian Messenger status is "${guardianDoc.status}"`,
      };
    }
    if (guardianDoc.consent === false) {
      return {
        allowed: false,
        reason: 'Guardian opt-in consent is turned off',
      };
    }
  }

  const lastAt = guardianDoc?.lastInteractionAt ? Date.parse(String(guardianDoc.lastInteractionAt)) : NaN;
  const within24h = Number.isFinite(lastAt) && Date.now() - lastAt <= 24 * 60 * 60 * 1000;

  if (within24h) {
    return {
      allowed: true,
      messagingType: 'RESPONSE',
      tag: undefined,
      within24h: true,
    };
  }

  const allowTagFallback = settingsDoc?.allowMessageTagFallback === true;
  const candidateTag = String(explicitTag || settingsDoc?.defaultMessageTag || '').trim();
  if (allowTagFallback && ALLOWED_META_TAGS.has(candidateTag)) {
    return {
      allowed: true,
      messagingType: 'MESSAGE_TAG',
      tag: candidateTag,
      within24h: false,
    };
  }

  const enforceWindow = settingsDoc?.enforce24hWindow !== false;
  if (!enforceWindow) {
    return {
      allowed: true,
      messagingType: 'RESPONSE',
      tag: undefined,
      within24h: false,
    };
  }

  return {
    allowed: false,
    within24h: false,
    reason: Number.isFinite(lastAt)
      ? '24-hour Meta messaging window expired (>24h since last guardian interaction)'
      : 'No recent guardian interaction timestamp within 24 hours',
  };
}

export async function recordMessengerLog(fsAuth, entry) {
  if (!fsAuth) return;
  const nowIso = new Date().toISOString();
  const docId = sanitizeDocId(
    `mlog_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    'mlog'
  );
  await fsSetDoc(fsAuth, 'messenger_logs', docId, {
    studentId: String(entry.studentId || '').slice(0, 120),
    studentCode: String(entry.studentCode || '').slice(0, 40),
    studentName: String(entry.studentName || '').slice(0, 160),
    guardianName: String(entry.guardianName || '').slice(0, 160),
    psid: String(entry.psid || '').slice(0, 80),
    moduleType: String(entry.moduleType || 'Direct Message').slice(0, 60),
    subject: String(entry.subject || '').slice(0, 160),
    messageText: String(entry.messageText || '').slice(0, 1500),
    direction: entry.direction === 'inbound' ? 'inbound' : 'outbound',
    status: String(entry.status || 'Pending').slice(0, 30),
    messagingType: String(entry.messagingType || '').slice(0, 40),
    tag: String(entry.tag || '').slice(0, 60),
    fbMessageId: String(entry.fbMessageId || '').slice(0, 140),
    errorCode: entry.errorCode !== undefined && entry.errorCode !== null ? String(entry.errorCode) : '',
    errorMessage: String(entry.errorMessage || '').slice(0, 500),
    sentByName: String(entry.sentByName || '').slice(0, 160),
    sentByRole: String(entry.sentByRole || '').slice(0, 60),
    createdAt: nowIso,
  }).catch(() => {});
}

export async function sendMessengerGraphMessage({
  env,
  fsAuth,
  psid,
  text,
  moduleType = 'Direct Message',
  subject = '',
  studentId = '',
  studentCode = '',
  studentName = '',
  guardianName = '',
  sentByName = '',
  sentByRole = '',
  explicitTag = '',
  bypassPolicy = false,
}) {
  const cfg = await resolveMessengerEnvWithKV(env);
  const cleanPsid = String(psid || '').trim();
  const cleanText = String(text || '').trim().slice(0, 1900);

  if (!isValidPsid(cleanPsid)) {
    const errReason = 'Invalid PSID (must be a numeric Facebook Page-Scoped ID, not a phone number)';
    await recordMessengerLog(fsAuth, {
      studentId,
      studentCode,
      studentName,
      guardianName,
      psid: cleanPsid,
      moduleType,
      subject,
      messageText: cleanText,
      status: 'Failed',
      errorMessage: errReason,
      sentByName,
      sentByRole,
    });
    return { ok: false, status: 'Failed', errorMessage: errReason };
  }

  if (!cleanText) {
    return { ok: false, status: 'Failed', errorMessage: 'Message text is empty' };
  }

  if (!cfg.pageAccessToken) {
    const errReason = 'PAGE_ACCESS_TOKEN is not configured';
    await recordMessengerLog(fsAuth, {
      studentId,
      studentCode,
      studentName,
      guardianName,
      psid: cleanPsid,
      moduleType,
      subject,
      messageText: cleanText,
      status: 'Pending',
      errorMessage: errReason,
      sentByName,
      sentByRole,
    });
    return { ok: false, status: 'Pending', errorMessage: errReason };
  }

  const settingsDoc = fsAuth
    ? await fsGetDoc(fsAuth, 'messenger_settings', 'main').catch(() => null)
    : null;
  const guardianDoc = fsAuth
    ? await fsGetDoc(fsAuth, 'guardian_messenger', cleanPsid).catch(() => null)
    : null;

  let messagingType = 'RESPONSE';
  let tag = undefined;

  if (!bypassPolicy) {
    const policy = evaluateMessagingPolicy({ guardianDoc, settingsDoc, explicitTag });
    if (!policy.allowed) {
      await recordMessengerLog(fsAuth, {
        studentId,
        studentCode,
        studentName,
        guardianName: guardianName || guardianDoc?.guardianName || '',
        psid: cleanPsid,
        moduleType,
        subject,
        messageText: cleanText,
        status: 'Skipped',
        errorMessage: policy.reason || 'Blocked by Messenger 24-hour policy',
        sentByName,
        sentByRole,
      });
      return {
        ok: false,
        status: 'Skipped',
        errorMessage: policy.reason || 'Blocked by Messenger 24-hour policy',
      };
    }
    messagingType = policy.messagingType;
    tag = policy.tag;
  }

  const endpointTarget = cfg.pageId ? encodeURIComponent(cfg.pageId) : 'me';
  const payload = {
    recipient: { id: cleanPsid },
    messaging_type: messagingType,
    ...(tag ? { tag } : {}),
    message: { text: cleanText },
  };

  try {
    const resp = await fetch(
      `https://graph.facebook.com/${META_GRAPH_VERSION}/${endpointTarget}/messages?access_token=${encodeURIComponent(
        cfg.pageAccessToken
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    );
    const data = await resp.json().catch(() => ({}));
    const nowIso = new Date().toISOString();

    if (!resp.ok || data.error) {
      const code = data?.error?.code ? String(data.error.code) : String(resp.status);
      const errMsg = data?.error?.message || `Meta Graph API HTTP ${resp.status}`;
      await recordMessengerLog(fsAuth, {
        studentId,
        studentCode,
        studentName,
        guardianName: guardianName || guardianDoc?.guardianName || '',
        psid: cleanPsid,
        moduleType,
        subject,
        messageText: cleanText,
        status: 'Failed',
        messagingType,
        tag: tag || '',
        errorCode: code,
        errorMessage: errMsg,
        sentByName,
        sentByRole,
      });
      if (fsAuth) {
        await fsSetDoc(fsAuth, 'messenger_settings', 'main', {
          ...(settingsDoc || {}),
          lastError: `${code ? `[${code}] ` : ''}${errMsg}`.slice(0, 400),
          lastErrorAt: nowIso,
          updatedAt: nowIso,
        }).catch(() => {});
      }
      return { ok: false, status: 'Failed', errorCode: code, errorMessage: errMsg };
    }

    const fbMessageId = String(data.message_id || '');
    await recordMessengerLog(fsAuth, {
      studentId,
      studentCode,
      studentName,
      guardianName: guardianName || guardianDoc?.guardianName || '',
      psid: cleanPsid,
      moduleType,
      subject,
      messageText: cleanText,
      status: 'Sent',
      messagingType,
      tag: tag || '',
      fbMessageId,
      sentByName,
      sentByRole,
    });
    if (fsAuth) {
      await fsSetDoc(fsAuth, 'messenger_settings', 'main', {
        ...(settingsDoc || {}),
        lastSuccessfulSendAt: nowIso,
        lastError: '',
        updatedAt: nowIso,
      }).catch(() => {});
    }
    return { ok: true, status: 'Sent', fbMessageId, messagingType, tag: tag || '' };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Network error sending Messenger message';
    await recordMessengerLog(fsAuth, {
      studentId,
      studentCode,
      studentName,
      guardianName: guardianName || guardianDoc?.guardianName || '',
      psid: cleanPsid,
      moduleType,
      subject,
      messageText: cleanText,
      status: 'Failed',
      messagingType,
      tag: tag || '',
      errorMessage: errMsg,
      sentByName,
      sentByRole,
    });
    return { ok: false, status: 'Failed', errorMessage: errMsg };
  }
}

// ---------------------------------------------------------------------------
// Incoming Webhook Event Processor (Idempotent + Multi-Student PSID Support)
// ---------------------------------------------------------------------------

function extractStudentCandidates(text) {
  const cleaned = String(text || '').trim();
  if (!cleaned) return [];
  const tokens = cleaned
    .replace(/[\[\]"'():,;!?<>]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set([cleaned.toLowerCase(), tokens[0] || '', ...tokens].filter(Boolean)));
}

export async function processMetaWebhookPayload(payload, env = {}) {
  if (!payload || payload.object !== 'page' || !Array.isArray(payload.entry)) {
    return { processed: 0, skipped: 0 };
  }

  const fsAuth = await resolveFirestoreAuth(env, '');
  const nowIso = new Date().toISOString();
  let studentsCache = null;
  let teachersCache = null;

  const ensureRosterLoaded = async () => {
    if (!fsAuth) return;
    if (studentsCache === null) {
      studentsCache = await fsListCollection(fsAuth, 'students', 300).catch(() => []);
    }
    if (teachersCache === null) {
      teachersCache = await fsListCollection(fsAuth, 'teachers', 200).catch(() => []);
    }
  };

  let processed = 0;
  let skipped = 0;

  for (const entry of payload.entry) {
    const messaging = Array.isArray(entry.messaging) ? entry.messaging : [];
    for (const ev of messaging) {
      const psid = String(ev?.sender?.id || '').trim();
      if (!isValidPsid(psid)) {
        skipped += 1;
        continue;
      }

      if (ev?.message?.is_echo) {
        skipped += 1;
        continue;
      }

      const rawMid =
        ev?.message?.mid ||
        ev?.postback?.mid ||
        `${psid}_${ev?.timestamp || Date.now()}_${ev?.referral?.ref || 'ev'}`;
      const dedupId = sanitizeDocId(`wh_${rawMid}`, 'wh');

      if (fsAuth) {
        const existingEvt = await fsGetDoc(fsAuth, 'messenger_queue', dedupId).catch(() => null);
        if (existingEvt) {
          skipped += 1;
          continue;
        }
        await fsSetDoc(fsAuth, 'messenger_queue', dedupId, {
          psid,
          eventType: ev?.postback ? 'postback' : ev?.referral ? 'referral' : 'message',
          rawMid: String(rawMid).slice(0, 140),
          status: 'processed',
          receivedAt: nowIso,
        }).catch(() => {});
      }

      const rawRefOrText = String(
        ev?.referral?.ref ||
          ev?.postback?.referral?.ref ||
          ev?.postback?.payload ||
          ev?.message?.text ||
          ''
      ).trim();

      const existingGuardian = fsAuth
        ? await fsGetDoc(fsAuth, 'guardian_messenger', psid).catch(() => null)
        : null;

      let matchedStudent = null;
      let matchedTeacher = null;

      if (rawRefOrText && fsAuth) {
        await ensureRosterLoaded();
        const candidates = extractStudentCandidates(rawRefOrText);
        for (const s of studentsCache || []) {
          const fields = [s.studentCode, s.id, s.admissionNo, s.portalUserId, s.parentPortalUserId]
            .map((v) => String(v || '').trim().toLowerCase())
            .filter(Boolean);
          if (
            candidates.some((c) => fields.includes(c)) ||
            fields.some((f) => f.length >= 3 && rawRefOrText.toLowerCase().startsWith(`${f} `))
          ) {
            matchedStudent = s;
            break;
          }
        }
        if (!matchedStudent) {
          for (const t of teachersCache || []) {
            const fields = [t.teacherCode, t.id, t.portalUserId]
              .map((v) => String(v || '').trim().toLowerCase())
              .filter(Boolean);
            if (
              candidates.some((c) => fields.includes(c)) ||
              fields.some((f) => f.length >= 3 && rawRefOrText.toLowerCase().startsWith(`${f} `))
            ) {
              matchedTeacher = t;
              break;
            }
          }
        }
      }

      const nextStudentIds = Array.from(
        new Set([
          ...(Array.isArray(existingGuardian?.studentIds) ? existingGuardian.studentIds : []),
          ...(matchedStudent?.id ? [String(matchedStudent.id)] : []),
        ])
      );
      const nextStudentNames = Array.from(
        new Set([
          ...(Array.isArray(existingGuardian?.studentNames) ? existingGuardian.studentNames : []),
          ...(matchedStudent
            ? [String(matchedStudent.nameBn || matchedStudent.nameEn || matchedStudent.studentCode)]
            : []),
        ])
      );

      if (fsAuth) {
        await fsSetDoc(fsAuth, 'guardian_messenger', psid, {
          psid,
          guardianName: String(
            matchedStudent?.guardianNameBn ||
              matchedStudent?.fatherNameBn ||
              existingGuardian?.guardianName ||
              matchedTeacher?.nameBn ||
              'Guardian'
          ).slice(0, 160),
          studentIds: nextStudentIds,
          studentNames: nextStudentNames,
          teacherId: matchedTeacher?.id ? String(matchedTeacher.id) : existingGuardian?.teacherId || '',
          consent: true,
          status: 'active',
          lastInteractionAt: nowIso,
          lastMessagePreview: rawRefOrText.slice(0, 200),
          linkedSource: matchedStudent || matchedTeacher ? 'webhook_auto' : existingGuardian?.linkedSource || 'webhook_inbound',
          updatedAt: nowIso,
          createdAt: existingGuardian?.createdAt || nowIso,
        }).catch(() => {});

        if (matchedStudent?.id) {
          await fsPatchDoc(fsAuth, 'students', String(matchedStudent.id), {
            guardianMessengerId: psid,
            updatedAt: nowIso,
          }).catch(() => {});
        } else if (matchedTeacher?.id) {
          await fsPatchDoc(fsAuth, 'teachers', String(matchedTeacher.id), {
            messengerId: psid,
            updatedAt: nowIso,
          }).catch(() => {});
        }

        await recordMessengerLog(fsAuth, {
          studentId: matchedStudent?.id ? String(matchedStudent.id) : '',
          studentCode: matchedStudent?.studentCode ? String(matchedStudent.studentCode) : '',
          studentName: matchedStudent
            ? String(matchedStudent.nameBn || matchedStudent.nameEn || '')
            : matchedTeacher
              ? String(matchedTeacher.nameBn || matchedTeacher.nameEn || '')
              : '',
          guardianName: String(
            matchedStudent?.guardianNameBn || existingGuardian?.guardianName || ''
          ),
          psid,
          moduleType: matchedStudent || matchedTeacher ? 'Auto Connect' : 'Inbound Message',
          subject: matchedStudent ? 'Messenger Linked' : 'Guardian Interaction',
          messageText: rawRefOrText || '[Webhook Event]',
          direction: 'inbound',
          status: 'Sent',
        });

        await fsPatchDoc(fsAuth, 'messenger_settings', 'main', {
          lastWebhookEventAt: nowIso,
          webhookVerified: true,
          updatedAt: nowIso,
        }).catch(() => {});
      }

      if (matchedStudent) {
        const sName = String(matchedStudent.nameBn || matchedStudent.nameEn || matchedStudent.studentCode);
        await sendMessengerGraphMessage({
          env,
          fsAuth,
          psid,
          text: `ধন্যবাদ! ${sName} (${matchedStudent.studentCode || matchedStudent.id})-এর সাথে আপনার Facebook Messenger সফলভাবে সংযুক্ত হয়েছে। এখন থেকে স্কুলের সকল গুরুত্বপূর্ণ বার্তা এখানে পাবেন।`,
          moduleType: 'Auto Connect',
          subject: 'Confirmation Reply',
          studentId: String(matchedStudent.id),
          studentCode: String(matchedStudent.studentCode || ''),
          studentName: sName,
          bypassPolicy: true,
        });
      } else if (matchedTeacher) {
        const tName = String(matchedTeacher.nameBn || matchedTeacher.nameEn || matchedTeacher.teacherCode);
        await sendMessengerGraphMessage({
          env,
          fsAuth,
          psid,
          text: `ধন্যবাদ! ${tName}-এর প্রোফাইলের সাথে Facebook Messenger সংযুক্ত হয়েছে।`,
          moduleType: 'Auto Connect',
          subject: 'Teacher Confirmation',
          studentId: String(matchedTeacher.id),
          studentName: tName,
          bypassPolicy: true,
        });
      } else if (ev?.message?.text) {
        await sendMessengerGraphMessage({
          env,
          fsAuth,
          psid,
          text: 'স্কুল নোটিফিকেশন চালু করতে আপনার সন্তানের আইডি ও নাম লিখুন (যেমন: ST-101 Rahim) অথবা পোর্টালে থাকা "Facebook Messenger এ মেসেজ পেতে Connect করুন" বাটনে ক্লিক করুন।',
          moduleType: 'Auto Connect',
          subject: 'Onboarding Help',
          bypassPolicy: true,
        });
      }

      processed += 1;
    }
  }

  return { processed, skipped };
}

export async function sendFcmV1Message(
  env = {},
  token = '',
  { title = 'স্কুল নোটিফিকেশন', bodyText = '', url = '/', data = {} } = {}
) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken || cleanToken.startsWith('{')) {
    return { ok: false, skipped: true, removeToken: false, error: 'Invalid FCM registration token' };
  }
  const saAuth = await getGoogleServiceAccessToken(env, [
    'https://www.googleapis.com/auth/firebase.messaging',
  ]);
  const activeFb = await resolveActiveFirebaseConfigWithKV(env).catch(() => ({ config: null }));
  const projectId = saAuth?.projectId || activeFb?.config?.projectId || readEnv(env, 'FIREBASE_PROJECT_ID', 'VITE_FIREBASE_PROJECT_ID');
  if (!saAuth?.accessToken || !projectId) {
    return { ok: false, skipped: true, removeToken: false, error: 'FCM HTTP v1 service account not configured' };
  }

  const safeTitle = String(title || 'স্কুল নোটিফিকেশন').trim().slice(0, 140) || 'স্কুল নোটিফিকেশন';
  const safeBody = String(bodyText || '').trim().slice(0, 600);
  const safeUrl = String(url || '/').trim() || '/';
  const stringData = {
    title: safeTitle,
    body: safeBody,
    url: safeUrl,
  };
  if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data)) {
      if (v !== undefined && v !== null) {
        stringData[String(k).slice(0, 40)] = String(v).slice(0, 500);
      }
    }
  }

  try {
    const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`;
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${saAuth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token: cleanToken,
          notification: {
            title: safeTitle,
            body: safeBody,
          },
          data: stringData,
          android: {
            priority: 'HIGH',
            notification: {
              channel_id: 'school_messenger_alerts',
              click_action: 'FLUTTER_NOTIFICATION_CLICK',
            },
          },
          webpush: {
            headers: {
              Urgency: 'high',
            },
            fcm_options: {
              link: safeUrl,
            },
          },
        },
      }),
    });
    if (resp.ok) {
      return { ok: true, skipped: false, removeToken: false };
    }
    const errJson = await resp.json().catch(() => ({}));
    const errStatus = String(errJson?.error?.status || '');
    const errMsg = String(errJson?.error?.message || `FCM HTTP v1 ${resp.status}`);
    const fcmCode = Array.isArray(errJson?.error?.details)
      ? String(errJson.error.details.find((d) => d?.errorCode)?.errorCode || '')
      : '';
    const removeToken =
      resp.status === 404 ||
      resp.status === 410 ||
      errStatus === 'NOT_FOUND' ||
      fcmCode === 'UNREGISTERED' ||
      errMsg.includes('UNREGISTERED') ||
      errMsg.includes('Requested entity was not found');
    return { ok: false, skipped: false, removeToken, error: errMsg };
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      removeToken: false,
      error: err instanceof Error ? err.message : 'FCM v1 network failure',
    };
  }
}

