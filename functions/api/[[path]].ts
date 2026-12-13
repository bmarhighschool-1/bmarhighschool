interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}
 
export interface CloudflareEnv {
  SCHOOL_KV?: KVNamespaceLike;
  SUPER_ADMIN_EMAIL?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  CONFIG_ENCRYPTION_KEY?: string;
  FIREBASE_CONFIG_JSON?: string;
  FIREBASE_CONFIG?: string;
  VITE_FIREBASE_CONFIG?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_API_KEY?: string;
  FIREBASE_AUTH_DOMAIN?: string;
  FIREBASE_APP_ID?: string;
  FIREBASE_FIRESTORE_DATABASE_ID?: string;
  FIREBASE_STORAGE_BUCKET?: string;
  FIREBASE_MESSAGING_SENDER_ID?: string;
  FIREBASE_MEASUREMENT_ID?: string;
  CLOUDINARY_CLOUD_NAME?: string;
  CLOUDINARY_API_KEY?: string;
  CLOUDINARY_API_SECRET?: string;
  CLOUDINARY_UPLOAD_PRESET?: string;
  VITE_CLOUDINARY_CLOUD_NAME?: string;
  VITE_CLOUDINARY_UPLOAD_PRESET?: string;
  WHATSAPP_CLOUD_TOKEN?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
}
 
interface PagesContext {
  request: Request;
  env: CloudflareEnv;
  params: { path?: string | string[] };
}
 
interface FirebaseWebConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
}
 
interface IntegrationSecrets {
  cloudinaryCloudName?: string;
  cloudinaryApiKey?: string;
  cloudinaryApiSecret?: string;
  viteCloudinaryCloudName?: string;
  cloudinaryUploadPreset?: string;
  whatsappCloudToken?: string;
  whatsappPhoneNumberId?: string;
  updatedAt?: string;
  updatedBy?: string;
}
 
interface PortalCredentialRecord {
  userId: string;
  role: 'student' | 'teacher' | 'staff';
  recordId: string;
  displayName: string;
  className?: string;
  section?: string;
  subject?: string;
  salt: string;
  passwordHash: string;
  updatedAt: string;
  updatedBy: string;
}
 
interface PortalSessionPayload {
  uid: string;
  userId: string;
  role: 'student' | 'teacher' | 'staff';
  recordId: string;
  displayName: string;
  className?: string;
  section?: string;
  subject?: string;
  exp: number;
}
 
interface PortalSnapshot {
  settings?: Record<string, unknown>;
  notices?: Record<string, unknown>[];
  students?: Record<string, unknown>[];
  teachers?: Record<string, unknown>[];
  qrTokens?: Record<string, unknown>[];
  attendance?: Record<string, unknown>[];
  evaluations?: Record<string, unknown>[];
  examMarks?: Record<string, unknown>[];
  fees?: Record<string, unknown>[];
  messages?: Record<string, unknown>[];
  notifications?: Record<string, unknown>[];
  syncedAt?: string;
}
 
interface PendingPortalWrite {
  id: string;
  kind: 'evaluation' | 'message';
  docId: string;
  payload: Record<string, unknown>;
  createdAt: string;
}
 
const STAFF_ROLES = new Set([
  'super_admin',
  'school_admin',
  'head_teacher',
  'teacher',
  'accountant',
  'receptionist',
]);
 
function getSuperAdminEmail(env: CloudflareEnv): string {
  return (env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
}
 
const ALLOWED_CLOUDINARY_FOLDERS = new Set([
  'school/banners',
  'school/students',
  'school/teachers',
  'school/notices',
  'school/branding',
  'school/library',
  'school/marksheet',
]);
 
const KV_INTEGRATIONS_KEY = 'sms:integrations:enc';
const KV_PORTAL_CREDS_KEY = 'sms:portal_creds:enc';
const KV_PORTAL_SNAPSHOT_KEY = 'sms:portal_snapshot';
const KV_PORTAL_PENDING_KEY = 'sms:portal_pending';
const KV_FIREBASE_OVERRIDE_KEY = 'sms:firebase_config';
 
const encoder = new TextEncoder();
const decoder = new TextDecoder();
 
function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
 
function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
 
function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim();
  const out = new Uint8Array(new ArrayBuffer(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
 
function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
 
function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
 
function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}
 
function getSecretSeed(env: CloudflareEnv): string {
  const configured = env.CONFIG_ENCRYPTION_KEY?.trim();
  if (configured) return configured;
  return env.SUPER_ADMIN_EMAIL?.trim() || 'school-kv-encryption-fallback-seed';
}
 
async function deriveAesKey(env: CloudflareEnv): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`aes:${getSecretSeed(env)}`)
  );
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}
 
async function deriveHmacKey(env: CloudflareEnv): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`hmac:${getSecretSeed(env)}`)
  );
  return crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}
 
async function encryptJson(env: CloudflareEnv, value: unknown): Promise<string> {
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
 
async function decryptJson<T>(env: CloudflareEnv, raw: string | null, fallback: T): Promise<T> {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as { v?: number; iv?: string; data?: string };
    if (!parsed.iv || !parsed.data) return fallback;
    const key = await deriveAesKey(env);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromHex(parsed.iv) },
      key,
      fromHex(parsed.data)
    );
    return JSON.parse(decoder.decode(plainBuf)) as T;
  } catch {
    return fallback;
  }
}
 
function parseEnvFirebase(env: CloudflareEnv): FirebaseWebConfig | null {
  const rawJson =
    env.FIREBASE_CONFIG_JSON?.trim() ||
    env.FIREBASE_CONFIG?.trim() ||
    env.VITE_FIREBASE_CONFIG?.trim() ||
    '';
  if (rawJson) {
    try {
      const p = JSON.parse(rawJson) as Record<string, unknown>;
      const projectId = String(p.projectId || '').trim();
      const apiKey = String(p.apiKey || '').trim();
      const appId = String(p.appId || '').trim();
      const authDomain = String(
        p.authDomain || (projectId ? `${projectId}.firebaseapp.com` : '')
      ).trim();
      if (projectId && apiKey && appId && authDomain) {
        return {
          projectId,
          appId,
          apiKey,
          authDomain,
          firestoreDatabaseId:
            env.FIREBASE_FIRESTORE_DATABASE_ID?.trim() ||
            String(p.firestoreDatabaseId || '(default)').trim() ||
            '(default)',
          storageBucket:
            env.FIREBASE_STORAGE_BUCKET?.trim() || String(p.storageBucket || '').trim(),
          messagingSenderId:
            env.FIREBASE_MESSAGING_SENDER_ID?.trim() || String(p.messagingSenderId || '').trim(),
          measurementId:
            env.FIREBASE_MEASUREMENT_ID?.trim() || String(p.measurementId || '').trim(),
        };
      }
    } catch {
      // ignore invalid env JSON
    }
  }
 
  const projectId = env.FIREBASE_PROJECT_ID?.trim() || '';
  const apiKey = env.FIREBASE_API_KEY?.trim() || '';
  const appId = env.FIREBASE_APP_ID?.trim() || '';
  const authDomain =
    env.FIREBASE_AUTH_DOMAIN?.trim() || (projectId ? `${projectId}.firebaseapp.com` : '');
  if (projectId && apiKey && appId && authDomain) {
    return {
      projectId,
      appId,
      apiKey,
      authDomain,
      firestoreDatabaseId: env.FIREBASE_FIRESTORE_DATABASE_ID?.trim() || '(default)',
      storageBucket: env.FIREBASE_STORAGE_BUCKET?.trim() || '',
      messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID?.trim() || '',
      measurementId: env.FIREBASE_MEASUREMENT_ID?.trim() || '',
    };
  }
  return null;
}
 
async function getActiveFirebaseConfig(env: CloudflareEnv): Promise<{
  config: FirebaseWebConfig | null;
  configured: boolean;
  isCustom: boolean;
  source: 'ui_override' | 'env' | 'setup_required';
}> {
  if (env.SCHOOL_KV) {
    try {
      const kvRaw = await env.SCHOOL_KV.get(KV_FIREBASE_OVERRIDE_KEY);
      if (kvRaw) {
        const parsed = JSON.parse(kvRaw) as FirebaseWebConfig;
        if (parsed.projectId && parsed.apiKey && parsed.appId && parsed.authDomain) {
          return { config: parsed, configured: true, isCustom: true, source: 'ui_override' };
        }
      }
    } catch {
      // ignore invalid KV override
    }
  }
 
  const envCfg = parseEnvFirebase(env);
  if (envCfg) {
    return { config: envCfg, configured: true, isCustom: false, source: 'env' };
  }
 
  return { config: null, configured: false, isCustom: false, source: 'setup_required' };
}
 
async function readStoredIntegrations(env: CloudflareEnv): Promise<IntegrationSecrets> {
  if (!env.SCHOOL_KV) return {};
  const raw = await env.SCHOOL_KV.get(KV_INTEGRATIONS_KEY);
  return decryptJson<IntegrationSecrets>(env, raw, {});
}
 
async function getEffectiveIntegrations(env: CloudflareEnv): Promise<IntegrationSecrets> {
  const stored = await readStoredIntegrations(env);
  return {
    cloudinaryCloudName:
      stored.cloudinaryCloudName ||
      env.CLOUDINARY_CLOUD_NAME?.trim() ||
      env.VITE_CLOUDINARY_CLOUD_NAME?.trim() ||
      '',
    cloudinaryApiKey: stored.cloudinaryApiKey || env.CLOUDINARY_API_KEY?.trim() || '',
    cloudinaryApiSecret: env.CLOUDINARY_API_SECRET?.trim() || stored.cloudinaryApiSecret || '',
    viteCloudinaryCloudName:
      stored.viteCloudinaryCloudName ||
      env.VITE_CLOUDINARY_CLOUD_NAME?.trim() ||
      env.CLOUDINARY_CLOUD_NAME?.trim() ||
      '',
    cloudinaryUploadPreset:
      stored.cloudinaryUploadPreset ||
      env.CLOUDINARY_UPLOAD_PRESET?.trim() ||
      env.VITE_CLOUDINARY_UPLOAD_PRESET?.trim() ||
      '',
    whatsappCloudToken: env.WHATSAPP_CLOUD_TOKEN?.trim() || stored.whatsappCloudToken || '',
    whatsappPhoneNumberId:
      stored.whatsappPhoneNumberId || env.WHATSAPP_PHONE_NUMBER_ID?.trim() || '',
    updatedAt: stored.updatedAt,
    updatedBy: stored.updatedBy,
  };
}
 
function maskSecret(val?: string): string {
  if (!val) return '';
  if (val.length <= 4) return '••••';
  return `••••${val.slice(-4)}`;
}
 
async function verifyAuthenticatedUser(
  request: Request,
  env: CloudflareEnv
): Promise<{
  uid: string;
  email: string;
  emailVerified: boolean;
  idToken: string;
} | null> {
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ') || authHeader.length < 20) {
    return null;
  }
  const idToken = authHeader.slice(7).trim();
  const activeFb = await getActiveFirebaseConfig(env);
  if (!activeFb.configured || !activeFb.config?.apiKey) return null;
 
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
        activeFb.config.apiKey
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: { localId?: string; email?: string; emailVerified?: boolean }[];
    };
    const u = data.users?.[0];
    if (!u?.localId || !u?.email) return null;
    return {
      uid: u.localId,
      email: u.email,
      emailVerified: Boolean(u.emailVerified),
      idToken,
    };
  } catch {
    return null;
  }
}
 
async function fetchUserFirestoreRole(
  env: CloudflareEnv,
  uid: string,
  idToken: string
): Promise<string> {
  const activeFb = await getActiveFirebaseConfig(env);
  if (!activeFb.configured || !activeFb.config?.projectId) return '';
  const dbId = activeFb.config.firestoreDatabaseId || '(default)';
  try {
    const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      activeFb.config.projectId
    )}/databases/${encodeURIComponent(dbId)}/documents/users/${encodeURIComponent(uid)}`;
    const resp = await fetch(docUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!resp.ok) return '';
    const docJson = (await resp.json()) as {
      fields?: { role?: { stringValue?: string } };
    };
    return docJson.fields?.role?.stringValue || '';
  } catch {
    return '';
  }
}
 
async function verifySuperAdmin(
  request: Request,
  env: CloudflareEnv
): Promise<{ uid: string; email: string } | null> {
  const superAdminEmail = getSuperAdminEmail(env);
  if (!superAdminEmail) return null;
  const authUser = await verifyAuthenticatedUser(request, env);
  if (!authUser || !authUser.emailVerified) return null;
  if (authUser.email.toLowerCase() !== superAdminEmail) return null;
  return { uid: authUser.uid, email: authUser.email };
}
 
 
 
interface FirebaseServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}
 
interface FirebaseAuthDirectoryUser {
  localId: string;
  email?: string;
  displayName?: string;
  photoUrl?: string;
  emailVerified?: boolean;
  disabled?: boolean;
}
 
function pemPrivateKeyToBytes(pem: string): Uint8Array<ArrayBuffer> {
  const clean = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
 
async function getFirebaseServiceAccountAccessToken(
  env: CloudflareEnv,
  expectedProjectId: string
): Promise<{ token: string; account: FirebaseServiceAccount }> {
  const raw = env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON Secret is missing in Cloudflare.');
 
  let account: FirebaseServiceAccount;
  try {
    account = JSON.parse(raw) as FirebaseServiceAccount;
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.');
  }
  if (!account.project_id || !account.client_email || !account.private_key) {
    throw new Error('Service Account JSON is missing project_id, client_email, or private_key.');
  }
  if (account.project_id !== expectedProjectId) {
    throw new Error('Service Account Project ID does not match the active Firebase Project.');
  }
 
  const now = Math.floor(Date.now() / 1000);
  const header = toBase64Url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claim = toBase64Url(
    encoder.encode(
      JSON.stringify({
        iss: account.client_email,
        scope: 'https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/datastore',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
      })
    )
  );
  const unsigned = `${header}.${claim}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemPrivateKeyToBytes(account.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(unsigned));
  const assertion = `${unsigned}.${toBase64Url(new Uint8Array(signature))}`;
 
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  const tokenBody = (await tokenResponse.json().catch(() => ({}))) as {
    access_token?: string;
    error_description?: string;
    error?: string;
  };
  if (!tokenResponse.ok || !tokenBody.access_token) {
    throw new Error(tokenBody.error_description || tokenBody.error || 'Could not obtain Google service token.');
  }
  return { token: tokenBody.access_token, account };
}
 
async function listAllFirebaseAuthUsers(
  projectId: string,
  accessToken: string
): Promise<FirebaseAuthDirectoryUser[]> {
  const all: FirebaseAuthDirectoryUser[] = [];
  let pageToken = '';
  for (let page = 0; page < 100; page++) {
    const url = new URL(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:batchGet`
    );
    url.searchParams.set('maxResults', '1000');
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const body = (await response.json().catch(() => ({}))) as {
      users?: FirebaseAuthDirectoryUser[];
      nextPageToken?: string;
      error?: { message?: string };
    };
    if (!response.ok) {
      throw new Error(body.error?.message || `Firebase Authentication directory request failed (${response.status}).`);
    }
    all.push(...(body.users || []));
    pageToken = body.nextPageToken || '';
    if (!pageToken) return all;
  }
  throw new Error('Firebase Authentication directory exceeded the safe 100-page limit.');
}
 
function firestoreString(value: unknown): { stringValue: string } {
  return { stringValue: String(value ?? '') };
}
 
async function ensureFirebaseUserRegistry(
  projectId: string,
  databaseId: string,
  accessToken: string,
  authUser: FirebaseAuthDirectoryUser,
  primaryEmail: string
): Promise<Record<string, unknown>> {
  const documentUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(authUser.localId)}`;
  const readResponse = await fetch(documentUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  let existingFields: Record<string, any> = {};
  if (readResponse.ok) {
    const existing = (await readResponse.json()) as { fields?: Record<string, any> };
    existingFields = existing.fields || {};
  } else if (readResponse.status !== 404) {
    const detail = await readResponse.text();
    throw new Error(`Could not read users/${authUser.localId}: ${detail.slice(0, 220)}`);
  }
 
  const currentRole = existingFields.role?.stringValue || 'student';
  const email = (authUser.email || existingFields.email?.stringValue || '').trim();
  let role = currentRole;
  if (email.toLowerCase() === primaryEmail) role = 'super_admin';
  else if (currentRole === 'super_admin') role = 'school_admin';
 
  const fields: Record<string, unknown> = {
    uid: firestoreString(authUser.localId),
    id: firestoreString(authUser.localId),
    email: firestoreString(email),
    displayName: firestoreString(authUser.displayName || existingFields.displayName?.stringValue || email || 'Firebase User'),
    role: firestoreString(role),
    updatedAt: { timestampValue: new Date().toISOString() },
  };
  if (!existingFields.createdAt) fields.createdAt = { timestampValue: new Date().toISOString() };
  if (authUser.photoUrl && !existingFields.photoUrl) fields.photoUrl = firestoreString(authUser.photoUrl);
 
  const patchUrl = new URL(documentUrl);
  Object.keys(fields).forEach((field) => patchUrl.searchParams.append('updateMask.fieldPaths', field));
  const patchResponse = await fetch(patchUrl.toString(), {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!patchResponse.ok) {
    const detail = await patchResponse.text();
    throw new Error(`Could not create/update users/${authUser.localId}: ${detail.slice(0, 240)}`);
  }
  return {
    uid: authUser.localId,
    email,
    displayName: authUser.displayName || email || 'Firebase User',
    role,
    photoUrl: authUser.photoUrl || '',
  };
}
 
async function verifyStaffOrAdmin(
  request: Request,
  env: CloudflareEnv
): Promise<{ uid: string; email: string; role: string } | null> {
  const authUser = await verifyAuthenticatedUser(request, env);
  if (!authUser || !authUser.emailVerified) return null;
 
  const superAdminEmail = getSuperAdminEmail(env);
  if (superAdminEmail && authUser.email.toLowerCase() === superAdminEmail) {
    return { uid: authUser.uid, email: authUser.email, role: 'super_admin' };
  }
 
  const rawRole = await fetchUserFirestoreRole(env, authUser.uid, authUser.idToken);
  const role = rawRole === 'super_admin' ? 'school_admin' : rawRole;
  if (STAFF_ROLES.has(role)) {
    return { uid: authUser.uid, email: authUser.email, role };
  }
  return null;
}
 
async function verifyAdminOrSuper(
  request: Request,
  env: CloudflareEnv
): Promise<{ uid: string; email: string; role: string } | null> {
  const staff = await verifyStaffOrAdmin(request, env);
  if (!staff) return null;
  if (staff.role === 'super_admin' || staff.role === 'school_admin') return staff;
  return null;
}
 
async function hashPortalPassword(
  password: string,
  saltHex?: string
): Promise<{ salt: string; hash: string }> {
  const saltBytes = saltHex ? fromHex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return {
    salt: toHex(saltBytes),
    hash: `pbkdf2:${toHex(new Uint8Array(derived))}`,
  };
}
 
async function verifyPortalPassword(
  password: string,
  salt: string,
  storedHash: string
): Promise<boolean> {
  try {
    if (!storedHash.startsWith('pbkdf2:')) return false;
    const expectedHex = storedHash.slice(7);
    const { hash } = await hashPortalPassword(password, salt);
    const computedHex = hash.slice(7);
    return timingSafeEqualBytes(fromHex(computedHex), fromHex(expectedHex));
  } catch {
    return false;
  }
}
 
async function signPortalSession(
  env: CloudflareEnv,
  payload: Omit<PortalSessionPayload, 'exp'>
): Promise<string> {
  const full: PortalSessionPayload = {
    ...payload,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  };
  const body = toBase64Url(encoder.encode(JSON.stringify(full)));
  const hmacKey = await deriveHmacKey(env);
  const sigBuf = await crypto.subtle.sign('HMAC', hmacKey, encoder.encode(body));
  const sig = toBase64Url(new Uint8Array(sigBuf));
  return `ps1.${body}.${sig}`;
}
 
async function verifyPortalToken(
  request: Request,
  env: CloudflareEnv
): Promise<PortalSessionPayload | null> {
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ps1.')) return null;
  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'ps1') return null;
  const [, body, sig] = parts;
  if (!body || !sig) return null;
 
  try {
    const hmacKey = await deriveHmacKey(env);
    const expectedBuf = await crypto.subtle.sign('HMAC', hmacKey, encoder.encode(body));
    const expectedSig = toBase64Url(new Uint8Array(expectedBuf));
    if (!timingSafeEqualBytes(encoder.encode(sig), encoder.encode(expectedSig))) {
      return null;
    }
    const decoded = JSON.parse(decoder.decode(fromBase64Url(body))) as PortalSessionPayload;
    if (!decoded.exp || decoded.exp < Date.now() || !decoded.recordId) return null;
    return decoded;
  } catch {
    return null;
  }
}
 
async function readPortalCredentials(
  env: CloudflareEnv
): Promise<Record<string, PortalCredentialRecord>> {
  if (!env.SCHOOL_KV) return {};
  const raw = await env.SCHOOL_KV.get(KV_PORTAL_CREDS_KEY);
  return decryptJson<Record<string, PortalCredentialRecord>>(env, raw, {});
}
 
async function writePortalCredentials(
  env: CloudflareEnv,
  creds: Record<string, PortalCredentialRecord>
): Promise<void> {
  if (!env.SCHOOL_KV) return;
  const encrypted = await encryptJson(env, creds);
  await env.SCHOOL_KV.put(KV_PORTAL_CREDS_KEY, encrypted);
}
 
async function readPortalSnapshot(env: CloudflareEnv): Promise<PortalSnapshot> {
  if (!env.SCHOOL_KV) return {};
  try {
    const raw = await env.SCHOOL_KV.get(KV_PORTAL_SNAPSHOT_KEY);
    return raw ? (JSON.parse(raw) as PortalSnapshot) : {};
  } catch {
    return {};
  }
}
 
async function writePortalSnapshot(env: CloudflareEnv, snap: PortalSnapshot): Promise<void> {
  if (!env.SCHOOL_KV) return;
  await env.SCHOOL_KV.put(KV_PORTAL_SNAPSHOT_KEY, JSON.stringify(snap));
}
 
async function readPortalPending(env: CloudflareEnv): Promise<PendingPortalWrite[]> {
  if (!env.SCHOOL_KV) return [];
  try {
    const raw = await env.SCHOOL_KV.get(KV_PORTAL_PENDING_KEY);
    return raw ? (JSON.parse(raw) as PendingPortalWrite[]) : [];
  } catch {
    return [];
  }
}
 
async function writePortalPending(
  env: CloudflareEnv,
  items: PendingPortalWrite[]
): Promise<void> {
  if (!env.SCHOOL_KV) return;
  await env.SCHOOL_KV.put(KV_PORTAL_PENDING_KEY, JSON.stringify(items));
}
 
async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const text = await request.text();
    if (!text || text.length > 1024 * 1024) return {};
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}
 
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
 
function checkLoginRateLimit(key: string): boolean {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec || rec.resetAt < now) {
    loginAttempts.set(key, { count: 1, resetAt: now + 10 * 60 * 1000 });
    return true;
  }
  if (rec.count >= 8) return false;
  rec.count += 1;
  return true;
}
 
function kvMissingResponse(): Response {
  return jsonResponse(
    {
      error:
        'Cloudflare KV binding (SCHOOL_KV) is not configured. Add a KV namespace bound as SCHOOL_KV in Cloudflare Pages > Settings > Bindings.',
    },
    503
  );
}
 
export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  const url = new URL(request.url);
  const route = url.pathname.replace(/^\/api/, '') || '/';
  const method = request.method.toUpperCase();
 
  // 1. Health & public capabilities
  if (method === 'GET' && route === '/health') {
    const eff = await getEffectiveIntegrations(env);
    const cloudinarySignedReady = Boolean(
      eff.cloudinaryCloudName && eff.cloudinaryApiKey && eff.cloudinaryApiSecret
    );
    const whatsappReady = Boolean(eff.whatsappCloudToken && eff.whatsappPhoneNumberId);
    return jsonResponse({
      ok: true,
      runtime: 'cloudflare-pages',
      kvBound: Boolean(env.SCHOOL_KV),
      cloudinarySignedReady,
      whatsappReady,
      publicCloudName: eff.viteCloudinaryCloudName || eff.cloudinaryCloudName || '',
      publicUploadPreset: eff.cloudinaryUploadPreset || '',
    });
  }
 
  // 2. Active Firebase Web Config
  if (method === 'GET' && route === '/firebase-config') {
    const active = await getActiveFirebaseConfig(env);
    return jsonResponse({
      configured: active.configured,
      config: active.config,
      isCustom: active.isCustom,
      source: active.source,
    });
  }
 
 
  // Super Admin: import every Firebase Authentication account into the users registry.
  if (method === 'GET' && route === '/admin/firebase-users') {
    const admin = await verifySuperAdmin(request, env);
    if (!admin) return jsonResponse({ error: 'Verified Primary Super Admin authorization required.' }, 403);
 
    try {
      const activeFb = await getActiveFirebaseConfig(env);
      if (!activeFb.configured || !activeFb.config?.projectId) {
        return jsonResponse({ error: 'Firebase Web Config is not configured.' }, 503);
      }
      const primaryEmail = getSuperAdminEmail(env);
      const { token } = await getFirebaseServiceAccountAccessToken(env, activeFb.config.projectId);
      const authUsers = await listAllFirebaseAuthUsers(activeFb.config.projectId, token);
      const databaseId = activeFb.config.firestoreDatabaseId || '(default)';
      const syncedUsers: Record<string, unknown>[] = [];
      for (const authUser of authUsers) {
        if (!authUser.localId) continue;
        syncedUsers.push(
          await ensureFirebaseUserRegistry(
            activeFb.config.projectId,
            databaseId,
            token,
            authUser,
            primaryEmail
          )
        );
      }
      return jsonResponse({ ok: true, count: syncedUsers.length, users: syncedUsers });
    } catch (error) {
      return jsonResponse(
        { error: error instanceof Error ? error.message : 'Firebase User directory sync failed.' },
        500
      );
    }
  }
 
  // 3. Super Admin: Get integration status
  if (method === 'GET' && route === '/admin/integrations') {
    const admin = await verifySuperAdmin(request, env);
    if (!admin) return jsonResponse({ error: 'Super Admin authorization required.' }, 403);
    const eff = await getEffectiveIntegrations(env);
    return jsonResponse({
      cloudinaryCloudName: eff.cloudinaryCloudName || '',
      cloudinaryApiKey: eff.cloudinaryApiKey || '',
      hasCloudinaryApiSecret: Boolean(eff.cloudinaryApiSecret),
      cloudinaryApiSecretMasked: maskSecret(eff.cloudinaryApiSecret),
      viteCloudinaryCloudName: eff.viteCloudinaryCloudName || '',
      cloudinaryUploadPreset: eff.cloudinaryUploadPreset || '',
      hasWhatsappCloudToken: Boolean(eff.whatsappCloudToken),
      whatsappCloudTokenMasked: maskSecret(eff.whatsappCloudToken),
      whatsappPhoneNumberId: eff.whatsappPhoneNumberId || '',
      updatedAt: eff.updatedAt || null,
      updatedBy: eff.updatedBy || null,
    });
  }
 
  // 4. Super Admin: Save integration secrets to KV
  if (method === 'POST' && route === '/admin/integrations') {
    const admin = await verifySuperAdmin(request, env);
    if (!admin) return jsonResponse({ error: 'Super Admin authorization required.' }, 403);
    if (!env.SCHOOL_KV) return kvMissingResponse();
 
    const body = await parseJsonBody(request);
    const current = await readStoredIntegrations(env);
    const cleanStr = (v: unknown, max = 240) =>
      typeof v === 'string' ? v.trim().slice(0, max) : undefined;
 
    const next: IntegrationSecrets = {
      ...current,
      cloudinaryCloudName:
        cleanStr(body.cloudinaryCloudName, 120) ?? current.cloudinaryCloudName,
      cloudinaryApiKey:
        cleanStr(body.cloudinaryApiKey, 120) ?? current.cloudinaryApiKey,
      viteCloudinaryCloudName:
        cleanStr(body.viteCloudinaryCloudName, 120) ?? current.viteCloudinaryCloudName,
      cloudinaryUploadPreset:
        cleanStr(body.cloudinaryUploadPreset, 120) ?? current.cloudinaryUploadPreset,
      whatsappPhoneNumberId:
        cleanStr(body.whatsappPhoneNumberId, 120) ?? current.whatsappPhoneNumberId,
      updatedAt: new Date().toISOString(),
      updatedBy: admin.email,
    };
 
    if (body.clearCloudinaryApiSecret === true) {
      delete next.cloudinaryApiSecret;
    } else {
      const secretVal = cleanStr(body.cloudinaryApiSecret, 256);
      if (secretVal) next.cloudinaryApiSecret = secretVal;
    }
 
    if (body.clearWhatsappCloudToken === true) {
      delete next.whatsappCloudToken;
    } else {
      const tokenVal = cleanStr(body.whatsappCloudToken, 512);
      if (tokenVal) next.whatsappCloudToken = tokenVal;
    }
 
    await env.SCHOOL_KV.put(KV_INTEGRATIONS_KEY, await encryptJson(env, next));
 
    const eff = await getEffectiveIntegrations(env);
    return jsonResponse({
      ok: true,
      cloudinarySignedReady: Boolean(
        eff.cloudinaryCloudName && eff.cloudinaryApiKey && eff.cloudinaryApiSecret
      ),
      whatsappReady: Boolean(eff.whatsappCloudToken && eff.whatsappPhoneNumberId),
      hasCloudinaryApiSecret: Boolean(eff.cloudinaryApiSecret),
      cloudinaryApiSecretMasked: maskSecret(eff.cloudinaryApiSecret),
      hasWhatsappCloudToken: Boolean(eff.whatsappCloudToken),
      whatsappCloudTokenMasked: maskSecret(eff.whatsappCloudToken),
    });
  }
 
  // 5. Super Admin: Switch or reset active Firebase Web Config
  if (method === 'POST' && route === '/admin/firebase-config') {
    const admin = await verifySuperAdmin(request, env);
    if (!admin) return jsonResponse({ error: 'Super Admin authorization required.' }, 403);
    if (!env.SCHOOL_KV) return kvMissingResponse();
 
    const body = await parseJsonBody(request);
    if (body.reset === true) {
      await env.SCHOOL_KV.delete(KV_FIREBASE_OVERRIDE_KEY);
      const afterReset = await getActiveFirebaseConfig(env);
      return jsonResponse({
        ok: true,
        configured: afterReset.configured,
        isCustom: afterReset.isCustom,
        source: afterReset.source,
        config: afterReset.config,
      });
    }
 
    const reqStr = (k: string, max = 300) =>
      typeof body[k] === 'string' ? (body[k] as string).trim().slice(0, max) : '';
 
    const candidate: FirebaseWebConfig = {
      projectId: reqStr('projectId', 128),
      appId: reqStr('appId', 200),
      apiKey: reqStr('apiKey', 200),
      authDomain: reqStr('authDomain', 200),
      firestoreDatabaseId: reqStr('firestoreDatabaseId', 128) || '(default)',
      storageBucket: reqStr('storageBucket', 200),
      messagingSenderId: reqStr('messagingSenderId', 80),
      measurementId: reqStr('measurementId', 80),
    };
 
    if (!candidate.projectId || !candidate.appId || !candidate.apiKey || !candidate.authDomain) {
      return jsonResponse(
        { error: 'projectId, appId, apiKey, and authDomain are required.' },
        400
      );
    }
 
    await env.SCHOOL_KV.put(KV_FIREBASE_OVERRIDE_KEY, JSON.stringify(candidate));
    return jsonResponse({ ok: true, isCustom: true, config: candidate });
  }
 
  // 6. Cloudinary Upload Signature
  if (method === 'POST' && route === '/cloudinary/sign') {
    const authUser = await verifyAuthenticatedUser(request, env);
    if (!authUser) {
      return jsonResponse({ error: 'Authentication required for signed uploads.' }, 401);
    }
 
    const eff = await getEffectiveIntegrations(env);
    const cloudName = eff.cloudinaryCloudName || eff.viteCloudinaryCloudName;
    const apiKey = eff.cloudinaryApiKey;
    const apiSecret = eff.cloudinaryApiSecret;
 
    if (!cloudName || !apiKey || !apiSecret) {
      return jsonResponse({ signed: false });
    }
 
    const body = await parseJsonBody(request);
    const requestedFolder =
      typeof body.folder === 'string' ? body.folder : 'school/banners';
    const folder = ALLOWED_CLOUDINARY_FOLDERS.has(requestedFolder)
      ? requestedFolder
      : 'school/banners';
    const timestamp = Math.floor(Date.now() / 1000);
 
    const paramsToSign = `folder=${folder}&timestamp=${timestamp}${apiSecret}`;
    const digest = await crypto.subtle.digest('SHA-1', encoder.encode(paramsToSign));
    const signature = toHex(new Uint8Array(digest));
 
    return jsonResponse({
      signed: true,
      cloudName,
      apiKey,
      timestamp,
      folder,
      signature,
    });
  }
 
  // 6b. Admin: List Cloudinary assets under school/*
  if (method === 'GET' && route === '/cloudinary/assets') {
    const admin = await verifyAdminOrSuper(request, env);
    if (!admin) return jsonResponse({ error: 'Admin authorization required.' }, 403);
 
    const eff = await getEffectiveIntegrations(env);
    const cloudName = eff.cloudinaryCloudName || eff.viteCloudinaryCloudName;
    const apiKey = eff.cloudinaryApiKey;
    const apiSecret = eff.cloudinaryApiSecret;
 
    if (!cloudName || !apiKey || !apiSecret) {
      return jsonResponse({ available: false, assets: [] });
    }
 
    try {
      const auth = btoa(`${apiKey}:${apiSecret}`);
      const resp = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(
          cloudName
        )}/resources/image/upload?prefix=school/&max_results=100`,
        { headers: { Authorization: `Basic ${auth}` } }
      );
      if (!resp.ok) {
        const errBody = await resp.text();
        return jsonResponse({ available: true, assets: [], error: errBody.slice(0, 200) }, 502);
      }
      const data = (await resp.json()) as {
        resources?: {
          public_id?: string;
          secure_url?: string;
          format?: string;
          bytes?: number;
          created_at?: string;
          width?: number;
          height?: number;
        }[];
      };
      return jsonResponse({ available: true, assets: data.resources || [] });
    } catch (err) {
      return jsonResponse(
        {
          available: true,
          assets: [],
          error: err instanceof Error ? err.message : 'Failed to list Cloudinary assets',
        },
        500
      );
    }
  }
 
  // 6c. Admin: Delete a Cloudinary asset under school/*
  if (method === 'POST' && route === '/cloudinary/delete') {
    const admin = await verifyAdminOrSuper(request, env);
    if (!admin) return jsonResponse({ error: 'Admin authorization required.' }, 403);
 
    const body = await parseJsonBody(request);
    const publicId =
      typeof body.publicId === 'string' ? body.publicId.trim().slice(0, 300) : '';
    if (!publicId || !publicId.startsWith('school/') || !/^[a-zA-Z0-9/_-]+$/.test(publicId)) {
      return jsonResponse({ error: 'Valid school/* Cloudinary publicId is required.' }, 400);
    }
 
    const eff = await getEffectiveIntegrations(env);
    const cloudName = eff.cloudinaryCloudName || eff.viteCloudinaryCloudName;
    const apiKey = eff.cloudinaryApiKey;
    const apiSecret = eff.cloudinaryApiSecret;
 
    if (!cloudName || !apiKey || !apiSecret) {
      return jsonResponse({
        ok: false,
        skipped: true,
        reason: 'Signed Cloudinary credentials not configured.',
      });
    }
 
    const timestamp = Math.floor(Date.now() / 1000);
    const paramsToSign = `public_id=${publicId}&timestamp=${timestamp}${apiSecret}`;
    const digest = await crypto.subtle.digest('SHA-1', encoder.encode(paramsToSign));
    const signature = toHex(new Uint8Array(digest));
 
    try {
      const form = new URLSearchParams({
        public_id: publicId,
        api_key: apiKey,
        timestamp: String(timestamp),
        signature,
      });
      const resp = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/destroy`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form.toString(),
        }
      );
      const data = (await resp.json()) as { result?: string; error?: { message?: string } };
      return jsonResponse({
        ok: resp.ok && (data.result === 'ok' || data.result === 'not found'),
        result: data.result,
        error: data.error?.message,
      });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : 'Cloudinary delete error' },
        500
      );
    }
  }
 
  // 7. Meta WhatsApp Business Cloud API Dispatcher
  if (method === 'POST' && route === '/whatsapp/dispatch') {
    const authUser = await verifyAuthenticatedUser(request, env);
    if (!authUser) {
      return jsonResponse({ error: 'Authentication required to dispatch notifications.' }, 401);
    }
 
    const eff = await getEffectiveIntegrations(env);
    const token = eff.whatsappCloudToken;
    const phoneNumberId = eff.whatsappPhoneNumberId;
    const body = await parseJsonBody(request);
    const rawDigits = typeof body.to === 'string' ? body.to.replace(/[^0-9]/g, '') : '';
    const rawTo = rawDigits.startsWith('01') && rawDigits.length === 11 ? `88${rawDigits}` : rawDigits;
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 1000) : '';
 
    if (!rawTo || rawTo.length < 10 || rawTo.length > 15 || rawTo === '8801' || !message) {
      return jsonResponse(
        {
          dispatched: false,
          status: 'Failed',
          errorReason: 'Invalid phone number or empty message.',
        },
        400
      );
    }
 
    if (!token || !phoneNumberId) {
      return jsonResponse({
        dispatched: false,
        status: 'Pending',
        errorReason:
          'Meta WhatsApp Cloud API credentials not configured; queued in delivery log.',
      });
    }
 
    try {
      const response = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: rawTo,
            type: 'text',
            text: { body: message },
          }),
        }
      );
 
      const data = (await response.json()) as {
        messages?: { id?: string }[];
        error?: { message?: string };
      };
 
      if (!response.ok) {
        return jsonResponse({
          dispatched: false,
          status: 'Failed',
          errorReason: data.error?.message || `WhatsApp API HTTP ${response.status}`,
        });
      }
 
      return jsonResponse({
        dispatched: true,
        status: 'Sent',
        messageId: data.messages?.[0]?.id || '',
      });
    } catch (err) {
      return jsonResponse({
        dispatched: false,
        status: 'Failed',
        errorReason:
          err instanceof Error ? err.message : 'Network failure contacting WhatsApp API',
      });
    }
  }
 
  // 8. Staff/Admin: Portal Credentials Management
  if (method === 'POST' && route === '/admin/portal-credentials') {
    const staff = await verifyStaffOrAdmin(request, env);
    if (!staff) return jsonResponse({ error: 'Staff or Admin authorization required.' }, 403);
    if (!env.SCHOOL_KV) return kvMissingResponse();
 
    const body = await parseJsonBody(request);
    const rawUserId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const recordId = typeof body.recordId === 'string' ? body.recordId.trim() : '';
    const role = body.role === 'teacher' || body.role === 'staff' ? body.role : 'student';
    const displayName =
      typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 160) : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const remove = body.remove === true;
 
    if (!rawUserId || !recordId || rawUserId.length < 3 || rawUserId.length > 80) {
      return jsonResponse(
        { error: 'Valid User ID (3-80 characters) and recordId are required.' },
        400
      );
    }
 
    const normalizedKey = rawUserId.toLowerCase();
    const creds = await readPortalCredentials(env);
 
    if (remove) {
      if (creds[normalizedKey]?.recordId === recordId) {
        delete creds[normalizedKey];
        await writePortalCredentials(env, creds);
      }
      return jsonResponse({ ok: true });
    }
 
    const existingForKey = creds[normalizedKey];
    if (existingForKey && existingForKey.recordId !== recordId) {
      return jsonResponse({ error: 'This User ID is already assigned to another record.' }, 409);
    }
 
    for (const [k, v] of Object.entries(creds)) {
      if (v.recordId === recordId && k !== normalizedKey) {
        delete creds[k];
      }
    }
 
    if (!existingForKey && password.trim().length < 6) {
      return jsonResponse({ error: 'Password must be at least 6 characters.' }, 400);
    }
    if (password.trim().length > 0 && password.trim().length < 6) {
      return jsonResponse({ error: 'Password must be at least 6 characters.' }, 400);
    }
 
    const { salt, hash } =
      password.trim().length >= 6
        ? await hashPortalPassword(password.trim())
        : { salt: existingForKey.salt, hash: existingForKey.passwordHash };
 
    creds[normalizedKey] = {
      userId: rawUserId,
      role,
      recordId,
      displayName: displayName || existingForKey?.displayName || rawUserId,
      className:
        typeof body.className === 'string'
          ? body.className.trim().slice(0, 40)
          : existingForKey?.className,
      section:
        typeof body.section === 'string'
          ? body.section.trim().slice(0, 40)
          : existingForKey?.section,
      subject:
        typeof body.subject === 'string'
          ? body.subject.trim().slice(0, 120)
          : existingForKey?.subject,
      salt,
      passwordHash: hash,
      updatedAt: new Date().toISOString(),
      updatedBy: staff.email,
    };
 
    await writePortalCredentials(env, creds);
    return jsonResponse({ ok: true, userId: rawUserId });
  }
 
  // 9. Staff/Admin: Portal Sync & Pending Queue
  if (method === 'POST' && route === '/admin/portal-sync') {
    const staff = await verifyStaffOrAdmin(request, env);
    if (!staff) return jsonResponse({ error: 'Staff authorization required.' }, 403);
    if (!env.SCHOOL_KV) return jsonResponse({ ok: false, skipped: true });
 
    const body = (await parseJsonBody(request)) as PortalSnapshot;
    const prev = await readPortalSnapshot(env);
    await writePortalSnapshot(env, {
      settings: body.settings ?? prev.settings,
      notices: Array.isArray(body.notices) ? body.notices : prev.notices || [],
      students: Array.isArray(body.students) ? body.students : prev.students || [],
      teachers: Array.isArray(body.teachers) ? body.teachers : prev.teachers || [],
      qrTokens: Array.isArray(body.qrTokens) ? body.qrTokens : prev.qrTokens || [],
      attendance: Array.isArray(body.attendance) ? body.attendance : prev.attendance || [],
      evaluations: Array.isArray(body.evaluations) ? body.evaluations : prev.evaluations || [],
      examMarks: Array.isArray(body.examMarks) ? body.examMarks : prev.examMarks || [],
      fees: Array.isArray(body.fees) ? body.fees : prev.fees || [],
      messages: Array.isArray(body.messages) ? body.messages : prev.messages || [],
      notifications: Array.isArray(body.notifications) ? body.notifications : prev.notifications || [],
      syncedAt: new Date().toISOString(),
    });
    return jsonResponse({ ok: true });
  }
 
  if (method === 'GET' && route === '/admin/portal-pending') {
    const staff = await verifyStaffOrAdmin(request, env);
    if (!staff) return jsonResponse({ error: 'Staff authorization required.' }, 403);
    if (!env.SCHOOL_KV) return jsonResponse({ items: [] });
    return jsonResponse({ items: await readPortalPending(env) });
  }
 
  if (method === 'POST' && route === '/admin/portal-pending/ack') {
    const staff = await verifyStaffOrAdmin(request, env);
    if (!staff) return jsonResponse({ error: 'Staff authorization required.' }, 403);
    if (!env.SCHOOL_KV) return jsonResponse({ ok: true, remaining: 0 });
    const body = await parseJsonBody(request);
    const ids = Array.isArray(body.ids) ? new Set(body.ids as string[]) : null;
    if (!ids) return jsonResponse({ error: 'ids array required.' }, 400);
    const remaining = (await readPortalPending(env)).filter((item) => !ids.has(item.id));
    await writePortalPending(env, remaining);
    return jsonResponse({ ok: true, remaining: remaining.length });
  }
 
  // 10. Portal Login (User ID + Password)
  if (method === 'POST' && route === '/portal/login') {
    if (!env.SCHOOL_KV) return kvMissingResponse();
    const body = await parseJsonBody(request);
    const userIdRaw = typeof body.userId === 'string' ? body.userId.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const normalizedKey = userIdRaw.toLowerCase();
    const ip = request.headers.get('cf-connecting-ip') || 'edge';
    const rateKey = `${ip}:${normalizedKey}`;
 
    if (!checkLoginRateLimit(rateKey)) {
      return jsonResponse(
        { error: 'Too many login attempts. Please wait 10 minutes before trying again.' },
        429
      );
    }
 
    if (!userIdRaw || !password) {
      return jsonResponse({ error: 'User ID and password are required.' }, 400);
    }
 
    const creds = await readPortalCredentials(env);
    const rec = creds[normalizedKey];
    if (!rec || !(await verifyPortalPassword(password, rec.salt, rec.passwordHash))) {
      return jsonResponse({ error: 'Invalid User ID or password.' }, 401);
    }
 
    const uid = `cred_${rec.role}_${rec.recordId}`;
    const token = await signPortalSession(env, {
      uid,
      userId: rec.userId,
      role: rec.role,
      recordId: rec.recordId,
      displayName: rec.displayName,
      className: rec.className,
      section: rec.section,
      subject: rec.subject,
    });
 
    return jsonResponse({
      token,
      user: {
        uid,
        userId: rec.userId,
        displayName: rec.displayName,
        email: `${rec.userId}@portal.local`,
        role: rec.role,
        linkedStudentId: rec.role === 'student' ? rec.recordId : '',
        linkedTeacherId: rec.role !== 'student' ? rec.recordId : '',
      },
      recordId: rec.recordId,
    });
  }
 
  // 11. Portal Data
  if (method === 'GET' && route === '/portal/data') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Invalid or expired portal session.' }, 401);
 
    const snap = await readPortalSnapshot(env);
    const rid = session.recordId;
    const allNotices = (snap.notices || []).filter((n) => n.status === 'Published');
    const allMessages = snap.messages || [];
 
    if (session.role === 'student') {
      return jsonResponse({
        settings: snap.settings || null,
        students: (snap.students || []).filter((s) => s.id === rid),
        teachers: [],
        qrTokens: (snap.qrTokens || []).filter((q) => q.studentId === rid && q.active !== false),
        attendance: (snap.attendance || []).filter((a) => a.studentId === rid),
        evaluations: (snap.evaluations || []).filter((e) => e.studentId === rid),
        examMarks: (snap.examMarks || []).filter((m) => m.studentId === rid && m.published === true),
        fees: (snap.fees || []).filter((f) => f.studentId === rid),
        notices: allNotices.filter((n) =>
          ['All', 'Students', 'Guardians'].includes(String(n.audience || 'All'))
        ),
        messages: allMessages.filter(
          (m) => m.recipientId === rid || m.senderUid === session.uid || m.recipientUid === session.uid
        ),
        notifications: (snap.notifications || []).filter(
          (n) => n.studentId === rid || n.templateType === 'Notice'
        ),
      });
    }
 
    const myTeacher = (snap.teachers || []).filter((t) => t.id === rid);
    const activeStudents = session.role === 'teacher' ? snap.students || [] : [];
    const directoryTeachers = (snap.teachers || []).map((t) => ({
      id: t.id,
      teacherCode: t.teacherCode,
      roleType: t.roleType,
      nameBn: t.nameBn,
      nameEn: t.nameEn,
      designationBn: t.designationBn,
      designationEn: t.designationEn,
      subject: t.subject,
      phone: t.phone,
    }));
 
    return jsonResponse({
      settings: snap.settings || null,
      students: activeStudents,
      teachers: myTeacher,
      peerTeachers: directoryTeachers,
      qrTokens: (snap.qrTokens || []).filter((q) => q.studentId === rid),
      attendance: (snap.attendance || []).filter((a) => a.studentId === rid),
      evaluations: session.role === 'teacher' ? snap.evaluations || [] : [],
      examMarks: [],
      fees: [],
      notices: allNotices,
      messages: allMessages.filter(
        (m) =>
          m.recipientId === rid ||
          m.senderUid === session.uid ||
          m.recipientUid === session.uid ||
          m.recipientType === 'all_staff'
      ),
    });
  }
 
  // 12. Portal Teacher Daily Evaluation
  if (method === 'POST' && route === '/portal/teacher-eval') {
    const session = await verifyPortalToken(request, env);
    if (!session || session.role !== 'teacher') {
      return jsonResponse({ error: 'Teacher portal session required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();
 
    const body = await parseJsonBody(request);
    const items = Array.isArray(body.items)
      ? (body.items as { docId: string; payload: Record<string, unknown> }[])
      : [];
    if (items.length === 0) {
      return jsonResponse({ error: 'Evaluation items required.' }, 400);
    }
 
    const pending = await readPortalPending(env);
    const snap = await readPortalSnapshot(env);
    const evals = [...(snap.evaluations || [])];
 
    for (const item of items.slice(0, 80)) {
      const safeDocId = String(item.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      if (!safeDocId || !item.payload) continue;
      const sanitizedPayload = {
        ...item.payload,
        teacherUid: session.uid,
        teacherName: session.displayName,
      };
      pending.push({
        id: `peval_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        kind: 'evaluation',
        docId: safeDocId,
        payload: sanitizedPayload,
        createdAt: new Date().toISOString(),
      });
      const existingIdx = evals.findIndex((e) => e.id === safeDocId);
      const merged = { id: safeDocId, ...sanitizedPayload };
      if (existingIdx >= 0) evals[existingIdx] = merged;
      else evals.unshift(merged);
    }
 
    await writePortalPending(env, pending);
    await writePortalSnapshot(env, { ...snap, evaluations: evals });
    return jsonResponse({ ok: true, count: items.length });
  }
// 12b. Portal Teacher Attendance
if (method === 'POST' && route === '/portal/teacher-attendance') {
  const session = await verifyPortalToken(request, env);
  if (!session || (session.role !== 'teacher' && session.role !== 'staff')) {
    return jsonResponse({ error: 'Teacher or staff portal session required.' }, 403);
  }
  if (!env.SCHOOL_KV) return kvMissingResponse();
 
  const body = await parseJsonBody(request);
  const items = Array.isArray(body.items)
    ? (body.items as { docId?: string; id?: string; payload?: Record<string, unknown> }[])
    : [];
 
  if (items.length === 0) {
    return jsonResponse({ error: 'Attendance items required.' }, 400);
  }
 
  const snap = await readPortalSnapshot(env);
  const attendanceList = [...(snap.attendance || [])];
  let savedCount = 0;
 
  for (const item of items.slice(0, 150)) {
    const rawId = String(item.docId || item.id || '').trim();
    const safeId =
      rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) ||
      `tatt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
 
    const payloadObj = item.payload && typeof item.payload === 'object' ? item.payload : (item as Record<string, unknown>);
    const record: Record<string, unknown> = {
      ...payloadObj,
      id: safeId,
      recordedByUid: session.uid,
      recordedByName: session.displayName,
      updatedAt: new Date().toISOString(),
    };
 
    const existingIdx = attendanceList.findIndex((a) => a.id === safeId);
    if (existingIdx >= 0) {
      attendanceList[existingIdx] = record;
    } else {
      attendanceList.unshift(record);
    }
    savedCount += 1;
  }
 
  await writePortalSnapshot(env, {
    ...snap,
    attendance: attendanceList,
  });
 
  return jsonResponse({ ok: true, count: savedCount });
}
  // 13. Portal Messages
  if (method === 'POST' && route === '/portal/messages') {
    const session = await verifyPortalToken(request, env);
    if (!session || session.role === 'student') {
      return jsonResponse({ error: 'Teacher or staff portal session required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();
 
    const body = await parseJsonBody(request);
    const subject = typeof body.subject === 'string' ? body.subject.trim().slice(0, 160) : '';
    const messageBody = typeof body.body === 'string' ? body.body.trim().slice(0, 1500) : '';
    const recipientType =
      body.recipientType === 'teacher' ||
      body.recipientType === 'staff' ||
      body.recipientType === 'student' ||
      body.recipientType === 'all_staff'
        ? body.recipientType
        : 'teacher';
    const recipientId =
      typeof body.recipientId === 'string' ? body.recipientId.trim().slice(0, 128) : '';
    const recipientName =
      typeof body.recipientName === 'string' ? body.recipientName.trim().slice(0, 160) : '';
    const recipientPhone =
      typeof body.recipientPhone === 'string' ? body.recipientPhone.trim().slice(0, 40) : '';
    const recipientUid =
      typeof body.recipientUid === 'string' ? body.recipientUid.trim().slice(0, 128) : '';
    const sendWhatsapp = Boolean(body.sendWhatsapp);
 
    if (!subject || !messageBody || !recipientId || !recipientName) {
      return jsonResponse(
        { error: 'Recipient, subject, and message body are required.' },
        400
      );
    }
 
    let whatsappStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = sendWhatsapp ? 'Pending' : 'None';
    if (sendWhatsapp && recipientPhone) {
      const eff = await getEffectiveIntegrations(env);
      const digits = recipientPhone.replace(/[^0-9]/g, '');
      if (eff.whatsappCloudToken && eff.whatsappPhoneNumberId && digits.length >= 8) {
        try {
          const waResp = await fetch(
            `https://graph.facebook.com/v21.0/${encodeURIComponent(eff.whatsappPhoneNumberId)}/messages`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${eff.whatsappCloudToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                messaging_product: 'whatsapp',
                to: digits,
                type: 'text',
                text: { body: `[${subject}] ${messageBody} — ${session.displayName}` },
              }),
            }
          );
          whatsappStatus = waResp.ok ? 'Sent' : 'Failed';
        } catch {
          whatsappStatus = 'Failed';
        }
      }
    }
 
    const docId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const payload: Record<string, unknown> = {
      senderUid: session.uid,
      senderName: session.displayName,
      senderRole: session.role,
      recipientType,
      recipientId,
      recipientUid,
      recipientName,
      recipientPhone,
      subject,
      body: messageBody,
      sendWhatsapp,
      whatsappStatus,
      read: false,
    };
 
    const pending = await readPortalPending(env);
    pending.push({
      id: `pmsg_${Date.now()}`,
      kind: 'message',
      docId,
      payload,
      createdAt: new Date().toISOString(),
    });
    await writePortalPending(env, pending);
 
    const snap = await readPortalSnapshot(env);
    await writePortalSnapshot(env, {
      ...snap,
      messages: [
        { id: docId, ...payload, createdAt: new Date().toISOString() },
        ...(snap.messages || []),
      ],
    });
 
    return jsonResponse({ ok: true, id: docId, whatsappStatus });
  }
 
  return jsonResponse({ error: `API route not found: ${method} /api${route}` }, 404);
}
