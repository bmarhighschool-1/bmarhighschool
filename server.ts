import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response } from 'express';
import * as webpushNs from 'web-push';
const webpush = (webpushNs as unknown as { default?: typeof webpushNs }).default || webpushNs;
import {
  resolveUserPermissions,
  type PermissionKey,
} from './src/lib/permissions.ts';
import {
  computeSchoolSummary,
  isRealFacultyOrStaff,
} from './src/lib/schoolSummary.ts';
import type { SchoolSettings, SchoolSummary, UserRole } from './src/types/school.ts';
import {
  createUserWithSync,
  deleteUserWithSync,
  fsGetDoc,
  fsPatchDoc,
  fsSetDoc,
  linkUserProfileWithSync,
  maskFirebaseApiKey,
  probeFirebaseWebApiKey,
  resolveFirestoreAuth,
  sendFcmV1Message,
  setUserPermissionsWithSync,
  setUserRoleWithSync,
  summarizeFirebaseHistory,
  syncAllFirebaseUsersToFirestore,
  updateFirebaseAuthUserDisabled,
  upsertSessionUserAndAdmin,
  validateFirebaseConfigInput,
  verifySuperAdminPassword,
} from './functions/_lib/messengerCore.js';
import {
  pruneNodeTokensFromSnap,
  recordGateScanNotificationsNode,
  registerCentralMessengerRoutes,
  validateNodeTextOnlyPayload,
} from './serverMessengerRoutes.ts';
import { registerLocalBackupRoutes } from './serverLocalBackupRoutes.ts';

dotenv.config();

const scryptAsync = promisify(crypto.scrypt);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const RUNTIME_DIR = path.resolve(__dirname, '.runtime-data');
const LIBRARY_PDF_DIR = path.join(RUNTIME_DIR, 'library-pdfs');
const INTEGRATIONS_FILE = path.join(RUNTIME_DIR, 'integrations.enc');
const PORTAL_CREDS_FILE = path.join(RUNTIME_DIR, 'portal-credentials.enc');
const SUPER_ADMIN_FINANCE_FILE = path.join(RUNTIME_DIR, 'super-admin-finance.enc');
const PORTAL_SNAPSHOT_FILE = path.join(RUNTIME_DIR, 'portal-snapshot.json');
const PORTAL_PENDING_FILE = path.join(RUNTIME_DIR, 'portal-pending.json');
const FIREBASE_OVERRIDE_FILE = path.join(RUNTIME_DIR, 'firebase-config.json');
const FIREBASE_HISTORY_FILE = path.join(RUNTIME_DIR, 'firebase-history.enc');
const CONFIG_AUDIT_FILE = path.join(RUNTIME_DIR, 'config-audit.enc');

function getSuperAdminEmail(): string {
  return String(process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
}

function getSuperAdminUsername(): string {
  return String(process.env.SUPER_ADMIN_USERNAME || '').trim().toLowerCase() || 'superadmin@sajibmulla';
}

function isSuperAdminEmailConfigured(): boolean {
  const email = getSuperAdminEmail();
  return Boolean(email && email.includes('@'));
}

const STAFF_ROLES = new Set([
  'super_admin',
  'school_admin',
  'head_teacher',
  'teacher',
  'staff',
  'accountant',
  'receptionist',
  'scanner',
]);

type PortalRole =
  | 'student'
  | 'teacher'
  | 'staff'
  | 'accountant'
  | 'receptionist'
  | 'parent'
  | 'scanner'
  | 'head_teacher'
  | 'school_admin'
  | 'super_admin';

const VALID_PORTAL_ROLES = new Set<PortalRole>([
  'student',
  'teacher',
  'staff',
  'accountant',
  'receptionist',
  'parent',
  'scanner',
  'head_teacher',
  'school_admin',
  'super_admin',
]);

function mapPortalRoleToUserRole(role: PortalRole): UserRole {
  return role;
}

const ALLOWED_CLOUDINARY_FOLDERS = new Set([
  'school/banners',
  'school/students',
  'school/teachers',
  'school/notices',
  'school/branding',
  'school/library',
]);

export interface IntegrationSecrets {
  cloudinaryCloudName?: string;
  cloudinaryApiKey?: string;
  cloudinaryApiSecret?: string;
  viteCloudinaryCloudName?: string;
  cloudinaryUploadPreset?: string;
  whatsappCloudToken?: string;
  whatsappPhoneNumberId?: string;
  messengerPageId?: string;
  messengerPageAccessToken?: string;
  messengerAppSecret?: string;
  messengerVerifyToken?: string;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject?: string;
  vapidSource?: 'auto' | 'manual';
  fcmServerKey?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface FirebaseWebConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
}

function readEnvStr(...names: string[]): string {
  for (const name of names) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }
  return '';
}

function parseFirebaseConfigFromEnv(): FirebaseWebConfig | null {
  const rawJson = readEnvStr('FIREBASE_CONFIG', 'FIREBASE_CONFIG_JSON', 'VITE_FIREBASE_CONFIG');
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
          apiKey,
          appId,
          authDomain,
          firestoreDatabaseId:
            readEnvStr('FIREBASE_FIRESTORE_DATABASE_ID', 'VITE_FIREBASE_FIRESTORE_DATABASE_ID') ||
            String(p.firestoreDatabaseId || '(default)').trim() ||
            '(default)',
          storageBucket:
            readEnvStr('FIREBASE_STORAGE_BUCKET', 'VITE_FIREBASE_STORAGE_BUCKET') ||
            String(p.storageBucket || '').trim(),
          messagingSenderId:
            readEnvStr('FIREBASE_MESSAGING_SENDER_ID', 'VITE_FIREBASE_MESSAGING_SENDER_ID') ||
            String(p.messagingSenderId || '').trim(),
          measurementId:
            readEnvStr('FIREBASE_MEASUREMENT_ID', 'VITE_FIREBASE_MEASUREMENT_ID') ||
            String(p.measurementId || '').trim(),
        };
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  const projectId = readEnvStr('FIREBASE_PROJECT_ID', 'VITE_FIREBASE_PROJECT_ID');
  const apiKey = readEnvStr('FIREBASE_API_KEY', 'VITE_FIREBASE_API_KEY');
  const appId = readEnvStr('FIREBASE_APP_ID', 'VITE_FIREBASE_APP_ID');
  const authDomain =
    readEnvStr('FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_AUTH_DOMAIN') ||
    (projectId ? `${projectId}.firebaseapp.com` : '');

  if (projectId && apiKey && appId && authDomain) {
    return {
      projectId,
      apiKey,
      appId,
      authDomain,
      firestoreDatabaseId:
        readEnvStr('FIREBASE_FIRESTORE_DATABASE_ID', 'VITE_FIREBASE_FIRESTORE_DATABASE_ID') ||
        '(default)',
      storageBucket: readEnvStr('FIREBASE_STORAGE_BUCKET', 'VITE_FIREBASE_STORAGE_BUCKET'),
      messagingSenderId: readEnvStr(
        'FIREBASE_MESSAGING_SENDER_ID',
        'VITE_FIREBASE_MESSAGING_SENDER_ID'
      ),
      measurementId: readEnvStr('FIREBASE_MEASUREMENT_ID', 'VITE_FIREBASE_MEASUREMENT_ID'),
    };
  }
  return null;
}

function getActiveFirebaseConfig(): {
  config: FirebaseWebConfig | null;
  configured: boolean;
  isCustom: boolean;
  source: 'ui_override' | 'env' | 'setup_required';
} {
  try {
    if (fs.existsSync(FIREBASE_OVERRIDE_FILE)) {
      const raw = fs.readFileSync(FIREBASE_OVERRIDE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as FirebaseWebConfig;
      if (parsed.projectId && parsed.apiKey && parsed.appId && parsed.authDomain) {
        return { config: parsed, configured: true, isCustom: true, source: 'ui_override' };
      }
    }
  } catch {
    // fallback to env
  }
  const envCfg = parseFirebaseConfigFromEnv();
  if (envCfg) {
    return { config: envCfg, configured: true, isCustom: false, source: 'env' };
  }
  return { config: null, configured: false, isCustom: false, source: 'setup_required' };
}

function getEncryptionKey(): Buffer {
  const secretSource =
    process.env.CONFIG_ENCRYPTION_KEY?.trim() ||
    getSuperAdminEmail() ||
    'school-local-encryption-fallback-seed';
  return crypto.scryptSync(secretSource, 'school-runtime-salt', 32);
}

function readStoredIntegrations(): IntegrationSecrets {
  try {
    if (!fs.existsSync(INTEGRATIONS_FILE)) return {};
    const raw = fs.readFileSync(INTEGRATIONS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as { iv: string; tag: string; data: string };
    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(parsed.iv, 'hex')
    );
    decipher.setAuthTag(Buffer.from(parsed.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(parsed.data, 'hex')),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(decrypted) as IntegrationSecrets;
  } catch {
    return {};
  }
}

function writeStoredIntegrations(data: IntegrationSecrets): void {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(data), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  fs.writeFileSync(
    INTEGRATIONS_FILE,
    JSON.stringify({
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      data: encrypted.toString('hex'),
    }),
    { mode: 0o600 }
  );
}

interface LocalFirebaseSnapshot {
  id: string;
  config: FirebaseWebConfig;
  source: string;
  savedAt: string;
  savedBy: string;
  reason: string;
}

interface LocalConfigAuditEntry {
  id: string;
  action: string;
  module: string;
  summary: string;
  actorUid?: string;
  actorEmail?: string;
  previousProjectId?: string;
  newProjectId?: string;
  source?: string;
  createdAt: string;
}

function readEncryptedRuntimeJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as { iv: string; tag: string; data: string };
    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(parsed.iv, 'hex')
    );
    decipher.setAuthTag(Buffer.from(parsed.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(parsed.data, 'hex')),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(decrypted) as T;
  } catch {
    return fallback;
  }
}

function writeEncryptedRuntimeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  fs.writeFileSync(
    filePath,
    JSON.stringify({
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      data: encrypted.toString('hex'),
    }),
    { mode: 0o600 }
  );
}

function readLocalFirebaseHistory(): LocalFirebaseSnapshot[] {
  const list = readEncryptedRuntimeJson<LocalFirebaseSnapshot[]>(FIREBASE_HISTORY_FILE, []);
  return Array.isArray(list) ? list : [];
}

function pushLocalFirebaseHistory(snapshot: {
  config: FirebaseWebConfig;
  source: string;
  savedBy: string;
  reason: string;
}): LocalFirebaseSnapshot[] {
  const existing = readLocalFirebaseHistory();
  const entry: LocalFirebaseSnapshot = {
    id: `fbh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    config: snapshot.config,
    source: snapshot.source,
    savedAt: new Date().toISOString(),
    savedBy: snapshot.savedBy,
    reason: snapshot.reason,
  };
  const top = existing[0];
  const sameAsTop =
    top?.config &&
    top.config.projectId === snapshot.config.projectId &&
    top.config.apiKey === snapshot.config.apiKey &&
    top.config.appId === snapshot.config.appId &&
    (top.config.firestoreDatabaseId || '(default)') ===
      (snapshot.config.firestoreDatabaseId || '(default)');
  const next = sameAsTop ? [entry, ...existing.slice(1)] : [entry, ...existing];
  if (next.length > 8) next.length = 8;
  writeEncryptedRuntimeJson(FIREBASE_HISTORY_FILE, next);
  return next;
}

function readLocalConfigAuditLogs(): LocalConfigAuditEntry[] {
  const list = readEncryptedRuntimeJson<LocalConfigAuditEntry[]>(CONFIG_AUDIT_FILE, []);
  return Array.isArray(list) ? list : [];
}

function appendLocalConfigAuditLog(entry: Omit<LocalConfigAuditEntry, 'id' | 'createdAt'>): void {
  try {
    const existing = readLocalConfigAuditLogs();
    const next: LocalConfigAuditEntry[] = [
      {
        id: `cfg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        action: String(entry.action || 'CONFIG_UPDATE').slice(0, 80),
        module: String(entry.module || 'system_config').slice(0, 60),
        summary: String(entry.summary || '').slice(0, 400),
        actorUid: entry.actorUid ? String(entry.actorUid).slice(0, 128) : undefined,
        actorEmail: entry.actorEmail ? String(entry.actorEmail).slice(0, 160) : undefined,
        previousProjectId: entry.previousProjectId
          ? String(entry.previousProjectId).slice(0, 128)
          : undefined,
        newProjectId: entry.newProjectId ? String(entry.newProjectId).slice(0, 128) : undefined,
        source: entry.source ? String(entry.source).slice(0, 40) : undefined,
        createdAt: new Date().toISOString(),
      },
      ...existing,
    ];
    if (next.length > 100) next.length = 100;
    writeEncryptedRuntimeJson(CONFIG_AUDIT_FILE, next);
  } catch {
    // non-fatal
  }
}

function getEffectiveIntegrations(): IntegrationSecrets {
  const stored = readStoredIntegrations();
  const envVapidPub = readEnvStr(
    'VAPID_PUBLIC_KEY',
    'VITE_VAPID_PUBLIC_KEY',
    'FIREBASE_VAPID_KEY',
    'VITE_FIREBASE_VAPID_KEY',
    'FIREBASE_PUSH_VAPID_KEY',
    'VITE_FIREBASE_PUSH_VAPID_KEY'
  );
  const envVapidPriv = readEnvStr('VAPID_PRIVATE_KEY');
  const useManualVapid = stored.vapidSource === 'manual';

  return {
    cloudinaryCloudName:
      stored.cloudinaryCloudName ||
      readEnvStr('CLOUDINARY_CLOUD_NAME', 'VITE_CLOUDINARY_CLOUD_NAME'),
    cloudinaryApiKey: stored.cloudinaryApiKey || readEnvStr('CLOUDINARY_API_KEY'),
    cloudinaryApiSecret: stored.cloudinaryApiSecret || readEnvStr('CLOUDINARY_API_SECRET'),
    viteCloudinaryCloudName:
      stored.viteCloudinaryCloudName ||
      readEnvStr('VITE_CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_CLOUD_NAME'),
    cloudinaryUploadPreset:
      stored.cloudinaryUploadPreset ||
      readEnvStr('VITE_CLOUDINARY_UPLOAD_PRESET', 'CLOUDINARY_UPLOAD_PRESET'),
    whatsappCloudToken: stored.whatsappCloudToken || readEnvStr('WHATSAPP_CLOUD_TOKEN'),
    whatsappPhoneNumberId: stored.whatsappPhoneNumberId || readEnvStr('WHATSAPP_PHONE_NUMBER_ID'),
    messengerPageId:
      stored.messengerPageId || readEnvStr('PAGE_ID', 'MESSENGER_PAGE_ID', 'FB_PAGE_ID'),
    messengerPageAccessToken:
      stored.messengerPageAccessToken ||
      readEnvStr('PAGE_ACCESS_TOKEN', 'MESSENGER_PAGE_ACCESS_TOKEN', 'FB_PAGE_ACCESS_TOKEN'),
    messengerAppSecret:
      stored.messengerAppSecret ||
      readEnvStr('APP_SECRET', 'MESSENGER_APP_SECRET', 'FB_APP_SECRET'),
    messengerVerifyToken:
      stored.messengerVerifyToken ||
      readEnvStr('VERIFY_TOKEN', 'MESSENGER_VERIFY_TOKEN', 'FB_VERIFY_TOKEN'),
    vapidPublicKey: useManualVapid
      ? stored.vapidPublicKey || envVapidPub
      : envVapidPub || stored.vapidPublicKey || '',
    vapidPrivateKey: useManualVapid
      ? stored.vapidPrivateKey || envVapidPriv
      : envVapidPriv || stored.vapidPrivateKey || '',
    vapidSubject:
      stored.vapidSubject || readEnvStr('VAPID_SUBJECT') || 'mailto:admin@school.local',
    vapidSource: stored.vapidSource,
    fcmServerKey: stored.fcmServerKey || readEnvStr('FCM_SERVER_KEY'),
    updatedAt: stored.updatedAt,
    updatedBy: stored.updatedBy,
  };
}

function getEnvFirebasePushConfig(activeFb: FirebaseWebConfig | null, vapidPublicKey: string) {
  const apiKey = readEnvStr(
    'FIREBASE_PUSH_API_KEY',
    'VITE_FIREBASE_PUSH_API_KEY',
    'FIREBASE_API_KEY',
    'VITE_FIREBASE_API_KEY'
  ) || activeFb?.apiKey || '';
  const projectId = readEnvStr(
    'FIREBASE_PUSH_PROJECT_ID',
    'VITE_FIREBASE_PUSH_PROJECT_ID',
    'FIREBASE_PROJECT_ID',
    'VITE_FIREBASE_PROJECT_ID'
  ) || activeFb?.projectId || '';
  const messagingSenderId = readEnvStr(
    'FIREBASE_PUSH_MESSAGING_SENDER_ID',
    'VITE_FIREBASE_PUSH_MESSAGING_SENDER_ID',
    'FIREBASE_MESSAGING_SENDER_ID',
    'VITE_FIREBASE_MESSAGING_SENDER_ID'
  ) || activeFb?.messagingSenderId || '';
  const appId = readEnvStr(
    'FIREBASE_PUSH_APP_ID',
    'VITE_FIREBASE_PUSH_APP_ID',
    'FIREBASE_APP_ID',
    'VITE_FIREBASE_APP_ID'
  ) || activeFb?.appId || '';
  const vapidKey = readEnvStr(
    'FIREBASE_PUSH_VAPID_KEY',
    'VITE_FIREBASE_PUSH_VAPID_KEY',
    'FIREBASE_VAPID_KEY',
    'VITE_FIREBASE_VAPID_KEY',
    'VAPID_PUBLIC_KEY',
    'VITE_VAPID_PUBLIC_KEY'
  ) || vapidPublicKey;

  const hasExplicitPushEnv = Boolean(
    readEnvStr(
      'FIREBASE_PUSH_API_KEY',
      'VITE_FIREBASE_PUSH_API_KEY',
      'FIREBASE_PUSH_MESSAGING_SENDER_ID',
      'VITE_FIREBASE_PUSH_MESSAGING_SENDER_ID',
      'FIREBASE_PUSH_VAPID_KEY',
      'VITE_FIREBASE_PUSH_VAPID_KEY',
      'FIREBASE_VAPID_KEY',
      'VITE_FIREBASE_VAPID_KEY',
      'VAPID_PUBLIC_KEY',
      'VITE_VAPID_PUBLIC_KEY'
    )
  );

  return {
    hasExplicitPushEnv,
    config: {
      apiKey,
      projectId,
      messagingSenderId,
      appId,
      vapidKey,
    },
  };
}

function getEnvSourcesSummary(activeFbSource: 'ui_override' | 'env' | 'setup_required') {
  return {
    firebase: activeFbSource === 'env',
    cloudinary: Boolean(
      readEnvStr(
        'CLOUDINARY_CLOUD_NAME',
        'VITE_CLOUDINARY_CLOUD_NAME',
        'CLOUDINARY_API_KEY',
        'CLOUDINARY_API_SECRET',
        'CLOUDINARY_UPLOAD_PRESET',
        'VITE_CLOUDINARY_UPLOAD_PRESET'
      )
    ),
    push: Boolean(
      readEnvStr(
        'VAPID_PUBLIC_KEY',
        'VITE_VAPID_PUBLIC_KEY',
        'VAPID_PRIVATE_KEY',
        'FCM_SERVER_KEY',
        'FIREBASE_VAPID_KEY',
        'VITE_FIREBASE_VAPID_KEY',
        'FIREBASE_PUSH_VAPID_KEY',
        'VITE_FIREBASE_PUSH_VAPID_KEY',
        'FIREBASE_PUSH_MESSAGING_SENDER_ID',
        'VITE_FIREBASE_PUSH_MESSAGING_SENDER_ID'
      )
    ),
    whatsapp: Boolean(readEnvStr('WHATSAPP_CLOUD_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID')),
    messenger: Boolean(
      readEnvStr(
        'PAGE_ACCESS_TOKEN',
        'MESSENGER_PAGE_ACCESS_TOKEN',
        'VERIFY_TOKEN',
        'MESSENGER_VERIFY_TOKEN',
        'PAGE_ID',
        'MESSENGER_PAGE_ID',
        'APP_SECRET',
        'MESSENGER_APP_SECRET'
      )
    ),
  };
}

function getCloudinaryStatusSummary(eff: IntegrationSecrets): {
  cloudinarySignedReady: boolean;
  cloudinaryUnsignedReady: boolean;
  cloudinaryStatus: 'connected' | 'not_configured' | 'configuration_error';
  cloudinaryApiSecretSource: 'cloudflare_secret' | 'kv_encrypted' | 'unset';
} {
  const cloudName = eff.cloudinaryCloudName || eff.viteCloudinaryCloudName || '';
  const cloudinarySignedReady = Boolean(cloudName && eff.cloudinaryApiKey && eff.cloudinaryApiSecret);
  const cloudinaryUnsignedReady = Boolean(cloudName && eff.cloudinaryUploadPreset);
  let cloudinaryStatus: 'connected' | 'not_configured' | 'configuration_error' = 'not_configured';
  if (cloudinarySignedReady || cloudinaryUnsignedReady) {
    cloudinaryStatus = 'connected';
  } else if (
    cloudName ||
    eff.cloudinaryApiKey ||
    eff.cloudinaryApiSecret ||
    eff.cloudinaryUploadPreset
  ) {
    cloudinaryStatus = 'configuration_error';
  }
  const envSecret = readEnvStr('CLOUDINARY_API_SECRET');
  const cloudinaryApiSecretSource = envSecret
    ? 'cloudflare_secret'
    : eff.cloudinaryApiSecret
      ? 'kv_encrypted'
      : 'unset';
  return {
    cloudinarySignedReady,
    cloudinaryUnsignedReady,
    cloudinaryStatus,
    cloudinaryApiSecretSource,
  };
}

function getCloudflareChecklist() {
  return {
    vars: {
      FIREBASE_CONFIG_JSON: Boolean(readEnvStr('FIREBASE_CONFIG_JSON', 'FIREBASE_CONFIG', 'VITE_FIREBASE_CONFIG')),
      CLOUDINARY_CLOUD_NAME: Boolean(readEnvStr('CLOUDINARY_CLOUD_NAME', 'VITE_CLOUDINARY_CLOUD_NAME')),
      CLOUDINARY_API_KEY: Boolean(readEnvStr('CLOUDINARY_API_KEY')),
      CLOUDINARY_UPLOAD_PRESET: Boolean(readEnvStr('CLOUDINARY_UPLOAD_PRESET', 'VITE_CLOUDINARY_UPLOAD_PRESET')),
    },
    secrets: {
      SUPER_ADMIN_EMAIL: isSuperAdminEmailConfigured(),
      CLOUDINARY_API_SECRET: Boolean(readEnvStr('CLOUDINARY_API_SECRET')),
      CONFIG_ENCRYPTION_KEY: Boolean(readEnvStr('CONFIG_ENCRYPTION_KEY')),
      FIREBASE_SERVICE_ACCOUNT_JSON: Boolean(readEnvStr('FIREBASE_SERVICE_ACCOUNT_JSON', 'GOOGLE_SERVICE_ACCOUNT_JSON')),
      WHATSAPP_CLOUD_TOKEN: Boolean(readEnvStr('WHATSAPP_CLOUD_TOKEN')),
      PAGE_ACCESS_TOKEN: Boolean(readEnvStr('PAGE_ACCESS_TOKEN', 'MESSENGER_PAGE_ACCESS_TOKEN', 'FB_PAGE_ACCESS_TOKEN')),
      APP_SECRET: Boolean(readEnvStr('APP_SECRET', 'MESSENGER_APP_SECRET', 'FB_APP_SECRET')),
    },
    bindings: {
      SCHOOL_KV: false,
    },
  };
}

function ensureServerVapidKeys(): { publicKey: string; privateKey: string; subject: string } {
  const eff = getEffectiveIntegrations();
  if (eff.vapidPublicKey && eff.vapidPrivateKey) {
    return {
      publicKey: eff.vapidPublicKey,
      privateKey: eff.vapidPrivateKey,
      subject: eff.vapidSubject || 'mailto:admin@school.local',
    };
  }
  const generated = webpush.generateVAPIDKeys();
  const stored = readStoredIntegrations();
  writeStoredIntegrations({
    ...stored,
    vapidPublicKey: generated.publicKey,
    vapidPrivateKey: generated.privateKey,
    vapidSubject: stored.vapidSubject || 'mailto:admin@school.local',
    vapidSource: 'auto',
  });
  return {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject: stored.vapidSubject || 'mailto:admin@school.local',
  };
}

function maskSecret(val?: string): string {
  if (!val) return '';
  if (val.length <= 4) return '••••';
  return `••••${val.slice(-4)}`;
}

function normalizeWhatsappDigits(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let digits = raw.replace(/[^0-9]/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('01')) {
    digits = `880${digits.slice(1)}`;
  } else if (digits.length === 10 && digits.startsWith('1')) {
    digits = `880${digits}`;
  }
  if (digits.length < 8 || digits.length > 15) {
    return '';
  }
  return digits;
}

async function verifyAuthenticatedUser(req: Request): Promise<{
  uid: string;
  email: string;
  emailVerified: boolean;
  disabled: boolean;
  providerId: string;
  lastLoginAt?: string;
  displayName: string;
  idToken: string;
} | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ') || authHeader.length < 20) {
    return null;
  }
  const idToken = authHeader.slice(7).trim();
  const { config, configured } = getActiveFirebaseConfig();
  if (!configured || !config?.apiKey) return null;

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(config.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: {
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        disabled?: boolean;
        displayName?: string;
        lastLoginAt?: string;
        providerUserInfo?: { providerId?: string }[];
      }[];
    };
    const u = data.users?.[0];
    if (!u?.localId || !u?.email) return null;
    return {
      uid: u.localId,
      email: u.email,
      emailVerified: Boolean(u.emailVerified),
      disabled: Boolean(u.disabled),
      providerId: String(u.providerUserInfo?.[0]?.providerId || 'password'),
      lastLoginAt: u.lastLoginAt ? new Date(Number(u.lastLoginAt)).toISOString() : undefined,
      displayName: String(u.displayName || u.email || u.localId).trim(),
      idToken,
    };
  } catch {
    return null;
  }
}

async function verifySuperAdmin(req: Request): Promise<{
  uid: string;
  email: string;
} | null> {
  const superAdminEmail = getSuperAdminEmail();
  if (!superAdminEmail || !superAdminEmail.includes('@')) {
    return null;
  }

  const authUser = await verifyAuthenticatedUser(req);
  if (!authUser) return null;

  if (authUser.email.trim().toLowerCase() === superAdminEmail) {
    return { uid: authUser.uid, email: authUser.email };
  }

  return null;
}

function buildNodeRuntimeEnv(): Record<string, unknown> {
  const activeFb = getActiveFirebaseConfig();
  return {
    ...process.env,
    ...(activeFb.configured && activeFb.config
      ? { FIREBASE_CONFIG_JSON: JSON.stringify(activeFb.config) }
      : {}),
  };
}

let liveSettingsCache: { value: Record<string, unknown> | null; fetchedAt: number } = {
  value: null,
  fetchedAt: 0,
};

function invalidateLiveSettingsCache(): void {
  liveSettingsCache = { value: null, fetchedAt: 0 };
}

async function getLivePortalSettings(
  snap: PortalSnapshot,
  fallbackIdToken?: string
): Promise<Record<string, unknown> | null> {
  const now = Date.now();
  if (!liveSettingsCache.value || now - liveSettingsCache.fetchedAt > 10_000) {
    try {
      const fsAuth = await resolveFirestoreAuth(buildNodeRuntimeEnv(), fallbackIdToken || '');
      if (fsAuth) {
        const doc = (await fsGetDoc(fsAuth, 'school_settings', 'main')) as Record<string, unknown> | null;
        if (doc) {
          liveSettingsCache = { value: doc, fetchedAt: now };
        }
      }
    } catch {
      // fall back to cached snapshot settings
    }
  }
  if (!snap.settings && !liveSettingsCache.value) return null;
  return {
    ...(snap.settings || {}),
    ...(liveSettingsCache.value || {}),
  };
}

async function verifyStaffOrAdmin(req: Request): Promise<{
  uid: string;
  email: string;
  role: string;
  userId?: string;
  linkedTeacherId?: string;
  linkedStudentIds?: string[];
  isPrimarySuperAdmin: boolean;
  accountStatus: 'active' | 'disabled';
  idToken: string;
} | null> {
  const authUser = await verifyAuthenticatedUser(req);
  if (!authUser) return null;

  const superAdminEmail = getSuperAdminEmail();
  const isPrimarySuperAdmin = Boolean(
    superAdminEmail && authUser.email.trim().toLowerCase() === superAdminEmail
  );
  if (isPrimarySuperAdmin) {
    return {
      uid: authUser.uid,
      email: authUser.email,
      role: 'super_admin',
      isPrimarySuperAdmin: true,
      accountStatus: 'active',
      idToken: authUser.idToken,
    };
  }

  if (authUser.disabled) return null;

  try {
    const fsAuth = await resolveFirestoreAuth(buildNodeRuntimeEnv(), authUser.idToken);
    if (!fsAuth) return null;
    const userDoc = (await fsGetDoc(fsAuth, 'users', authUser.uid).catch(() => null)) as Record<string, unknown> | null;
    if (userDoc) {
      const accountStatus = userDoc.accountStatus === 'disabled' ? 'disabled' : 'active';
      if (accountStatus === 'disabled') return null;
      const role = typeof userDoc.role === 'string' ? userDoc.role : '';
      if (!STAFF_ROLES.has(role)) return null;
      const linkedStudentIds = Array.isArray(userDoc.linkedStudentIds)
        ? (userDoc.linkedStudentIds as unknown[]).map((v) => String(v || '').trim()).filter(Boolean)
        : undefined;
      return {
        uid: authUser.uid,
        email: authUser.email,
        role,
        userId: typeof userDoc.userId === 'string' && userDoc.userId.trim() ? userDoc.userId.trim() : undefined,
        linkedTeacherId:
          typeof userDoc.linkedTeacherId === 'string' && userDoc.linkedTeacherId.trim()
            ? userDoc.linkedTeacherId.trim()
            : undefined,
        linkedStudentIds,
        isPrimarySuperAdmin: false,
        accountStatus,
        idToken: authUser.idToken,
      };
    }

    // Fallback: check legacy/secondary admins/{uid} doc if users/{uid} missing
    const adminDoc = (await fsGetDoc(fsAuth, 'admins', authUser.uid).catch(() => null)) as Record<string, unknown> | null;
    if (adminDoc && adminDoc.active !== false) {
      const adminRole = typeof adminDoc.role === 'string' ? adminDoc.role : '';
      if (STAFF_ROLES.has(adminRole)) {
        return {
          uid: authUser.uid,
          email: authUser.email,
          role: adminRole,
          isPrimarySuperAdmin: false,
          accountStatus: 'active',
          idToken: authUser.idToken,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

interface PortalCredentialRecord {
  userId: string;
  role: PortalRole;
  recordId: string;
  linkedStudentIds?: string[];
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
  role: PortalRole;
  recordId: string;
  linkedStudentIds?: string[];
  displayName: string;
  className?: string;
  section?: string;
  subject?: string;
  exp: number;
}

interface PortalSnapshot {
  settings?: Record<string, unknown>;
  banners?: Record<string, unknown>[];
  notices?: Record<string, unknown>[];
  students?: Record<string, unknown>[];
  teachers?: Record<string, unknown>[];
  qrTokens?: Record<string, unknown>[];
  scanners?: Record<string, unknown>[];
  attendance?: Record<string, unknown>[];
  evaluations?: Record<string, unknown>[];
  examMarks?: Record<string, unknown>[];
  fees?: Record<string, unknown>[];
  ledger?: Record<string, unknown>[];
  messages?: Record<string, unknown>[];
  notifications?: Record<string, unknown>[];
  libraryBooks?: Record<string, unknown>[];
  schoolSummary?: SchoolSummary;
  messengerIdsMap?: Record<string, string>;
  pushTokensMap?: Record<string, string[]>;
  conversations?: Record<string, any>[];
  messengerMessages?: Record<string, any>[];
  groupMembers?: Record<string, any>[];
  classBroadcasts?: Record<string, any>[];
  schoolAnnouncements?: Record<string, any>[];
  userNotifications?: Record<string, any>[];
  notificationPreferences?: Record<string, any>[];
  blockedUsers?: Record<string, any>[];
  messageMuteSettings?: Record<string, any>[];
  deviceTokens?: Record<string, any>[];
  deliveryLogs?: Record<string, any>[];
  syncedAt?: string;
}

function buildServerSchoolSummary(
  snap: PortalSnapshot,
  fallback?: Partial<SchoolSummary>,
  options?: { authoritativeTeachers?: boolean; authoritativeBanners?: boolean }
): SchoolSummary {
  const computed = computeSchoolSummary({
    settings: snap.settings as SchoolSettings | undefined,
    students: snap.students as Array<{ className?: string; status?: string }> | undefined,
    teachers: snap.teachers as Array<{ roleType?: string; status?: string }> | undefined,
    notices: snap.notices as Array<{ status?: string }> | undefined,
    banners: snap.banners as Array<{ active?: boolean }> | undefined,
    attendance: snap.attendance as Array<{ date?: string; eventType?: string; personType?: string }> | undefined,
    evaluations: snap.evaluations as Array<{ date?: string }> | undefined,
  });

  const hasTeachers = Boolean(options?.authoritativeTeachers) || (snap.teachers || []).length > 0;
  const hasBanners = Boolean(options?.authoritativeBanners) || (snap.banners || []).length > 0;
  const fallbackTeachers = Number(fallback?.totalTeachers ?? 0);
  const fallbackActiveTeachers = Number(fallback?.activeTeachers ?? fallbackTeachers);
  const fallbackBanners = Number(fallback?.activeBannersCount ?? 0);

  const classList = Array.from(
    new Set([
      ...computed.classList,
      ...(Array.isArray(fallback?.classList) ? fallback.classList : []),
    ])
  ).slice(0, 40);

  return {
    ...computed,
    totalTeachers: hasTeachers ? computed.totalTeachers : Math.max(computed.totalTeachers, fallbackTeachers),
    activeTeachers: hasTeachers
      ? computed.activeTeachers
      : Math.max(computed.activeTeachers, fallbackActiveTeachers),
    activeBannersCount: hasBanners
      ? computed.activeBannersCount
      : Math.max(computed.activeBannersCount, fallbackBanners),
    classList,
    totalClasses: Math.max(classList.length, computed.totalClasses),
  };
}

type PendingWriteKind =
  | 'evaluation'
  | 'message'
  | 'attendance'
  | 'exam_mark'
  | 'exam_mark_delete'
  | 'student_upsert'
  | 'teacher_upsert'
  | 'student_messenger_update'
  | 'teacher_messenger_update'
  | 'student_push_update'
  | 'teacher_push_update'
  | 'qr_token_upsert'
  | 'fee_upsert'
  | 'fee_delete'
  | 'ledger_upsert'
  | 'ledger_delete'
  | 'notification'
  | 'notification_delete'
  | 'scanner_upsert'
  | 'notice_upsert'
  | 'notice_delete'
  | 'banner_upsert'
  | 'banner_delete'
  | 'settings_upsert';

interface PendingPortalWrite {
  id: string;
  kind: PendingWriteKind;
  docId: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

let cachedEncryptionKey: Buffer | null = null;
function getCachedEncryptionKey(): Buffer {
  if (!cachedEncryptionKey) {
    cachedEncryptionKey = getEncryptionKey();
  }
  return cachedEncryptionKey;
}

function atomicWriteFileSync(targetPath: string, data: string | Buffer, mode = 0o600): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmpPath, data, { mode });
  fs.renameSync(tmpPath, targetPath);
}

let cachedPortalCredentials: Record<string, PortalCredentialRecord> | null = null;
let cachedPortalSnapshot: PortalSnapshot | null = null;
let cachedPortalPending: PendingPortalWrite[] | null = null;

function readPortalCredentials(): Record<string, PortalCredentialRecord> {
  if (cachedPortalCredentials) return cachedPortalCredentials;
  try {
    if (!fs.existsSync(PORTAL_CREDS_FILE)) {
      cachedPortalCredentials = {};
      return cachedPortalCredentials;
    }
    const raw = fs.readFileSync(PORTAL_CREDS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as { iv: string; tag: string; data: string };
    const key = getCachedEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(parsed.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(parsed.data, 'hex')),
      decipher.final(),
    ]).toString('utf8');
    cachedPortalCredentials = JSON.parse(decrypted) as Record<string, PortalCredentialRecord>;
    return cachedPortalCredentials;
  } catch {
    cachedPortalCredentials = {};
    return cachedPortalCredentials;
  }
}

function writePortalCredentials(creds: Record<string, PortalCredentialRecord>): void {
  cachedPortalCredentials = creds;
  const key = getCachedEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(creds), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  atomicWriteFileSync(
    PORTAL_CREDS_FILE,
    JSON.stringify({
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      data: encrypted.toString('hex'),
    }),
    0o600
  );
}

async function hashPortalPassword(
  password: string,
  salt?: string
): Promise<{ salt: string; hash: string }> {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, actualSalt, 64)) as Buffer;
  return { salt: actualSalt, hash: derived.toString('hex') };
}

async function verifyPortalPassword(
  password: string,
  salt: string,
  storedHash: string
): Promise<boolean> {
  try {
    const computed = (await scryptAsync(password, salt, 64)) as Buffer;
    const storedBuf = Buffer.from(storedHash, 'hex');
    if (computed.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(computed, storedBuf);
  } catch {
    return false;
  }
}

interface FinancePasswordRecord {
  salt: string;
  passwordHash: string;
  updatedAt: string;
  updatedBy: string;
}

function readSuperAdminFinanceRecord(): FinancePasswordRecord | null {
  try {
    if (!fs.existsSync(SUPER_ADMIN_FINANCE_FILE)) return null;
    const raw = fs.readFileSync(SUPER_ADMIN_FINANCE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as { iv: string; tag: string; data: string };
    const key = getCachedEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(parsed.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(parsed.data, 'hex')),
      decipher.final(),
    ]).toString('utf8');
    const record = JSON.parse(decrypted) as FinancePasswordRecord;
    return record?.salt && record?.passwordHash ? record : null;
  } catch {
    return null;
  }
}

function writeSuperAdminFinanceRecord(rec: FinancePasswordRecord): void {
  const key = getCachedEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(rec), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  atomicWriteFileSync(
    SUPER_ADMIN_FINANCE_FILE,
    JSON.stringify({
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      data: encrypted.toString('hex'),
    }),
    0o600
  );
}

function signPortalSession(payload: Omit<PortalSessionPayload, 'exp'>): string {
  const full: PortalSessionPayload = {
    ...payload,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  };
  const body = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getCachedEncryptionKey())
    .update(body)
    .digest('base64url');
  return `ps1.${body}.${sig}`;
}

function verifyPortalToken(req: Request): PortalSessionPayload | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ps1.')) return null;
  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'ps1') return null;
  const [, body, sig] = parts;
  if (!body || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getCachedEncryptionKey())
    .update(body)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PortalSessionPayload;
    if (!decoded.exp || decoded.exp < Date.now() || !decoded.recordId) return null;
    return decoded;
  } catch {
    return null;
  }
}

function readPortalSnapshot(): PortalSnapshot {
  if (cachedPortalSnapshot) return cachedPortalSnapshot;
  try {
    if (!fs.existsSync(PORTAL_SNAPSHOT_FILE)) {
      cachedPortalSnapshot = {};
      return cachedPortalSnapshot;
    }
    cachedPortalSnapshot = JSON.parse(fs.readFileSync(PORTAL_SNAPSHOT_FILE, 'utf8')) as PortalSnapshot;
    return cachedPortalSnapshot;
  } catch {
    cachedPortalSnapshot = {};
    return cachedPortalSnapshot;
  }
}

function writePortalSnapshot(snapshot: PortalSnapshot): void {
  cachedPortalSnapshot = snapshot;
  atomicWriteFileSync(PORTAL_SNAPSHOT_FILE, JSON.stringify(snapshot), 0o600);
}

function readPortalPending(): PendingPortalWrite[] {
  if (cachedPortalPending) return cachedPortalPending;
  try {
    if (!fs.existsSync(PORTAL_PENDING_FILE)) {
      cachedPortalPending = [];
      return cachedPortalPending;
    }
    cachedPortalPending = JSON.parse(
      fs.readFileSync(PORTAL_PENDING_FILE, 'utf8')
    ) as PendingPortalWrite[];
    return cachedPortalPending;
  } catch {
    cachedPortalPending = [];
    return cachedPortalPending;
  }
}

function writePortalPending(items: PendingPortalWrite[]): void {
  cachedPortalPending = items;
  atomicWriteFileSync(PORTAL_PENDING_FILE, JSON.stringify(items), 0o600);
}

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function isLoginRateLimited(key: string): boolean {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec) return false;
  if (rec.resetAt < now) {
    loginAttempts.delete(key);
    return false;
  }
  return rec.count >= 15;
}

function recordFailedLoginAttempt(key: string): void {
  const now = Date.now();
  if (loginAttempts.size > 500) {
    for (const [k, v] of loginAttempts.entries()) {
      if (v.resetAt < now) loginAttempts.delete(k);
    }
  }
  const rec = loginAttempts.get(key);
  if (!rec || rec.resetAt < now) {
    loginAttempts.set(key, { count: 1, resetAt: now + 10 * 60 * 1000 });
  } else {
    rec.count += 1;
  }
}

function clearFailedLoginAttempts(key: string): void {
  loginAttempts.delete(key);
}

interface ResolvedActor {
  kind: 'firebase' | 'portal';
  uid: string;
  email: string;
  userId?: string;
  role: UserRole;
  portalRole?: PortalRole;
  isPrimarySuperAdmin?: boolean;
  displayName: string;
  recordId?: string;
  linkedStudentIds?: string[];
  perms: Set<PermissionKey>;
}

function resolvePortalSessionPermissions(
  session: { uid: string; userId?: string; role: PortalRole },
  settings?: Record<string, unknown> | null
): Set<PermissionKey> {
  return resolveUserPermissions(
    {
      uid: session.uid,
      userId: session.userId,
      role: mapPortalRoleToUserRole(session.role),
    },
    (settings || undefined) as SchoolSettings | undefined
  );
}

async function resolveAnyActor(req: Request): Promise<ResolvedActor | null> {
  const snap = readPortalSnapshot();
  const portalSess = verifyPortalToken(req);
  if (portalSess) {
    const liveSettings = await getLivePortalSettings(snap);
    const rawMappedRole = mapPortalRoleToUserRole(portalSess.role);
    const mappedRole: UserRole = rawMappedRole === 'super_admin' ? 'school_admin' : rawMappedRole;
    return {
      kind: 'portal',
      uid: portalSess.uid,
      email: `${portalSess.userId}@portal.local`,
      userId: portalSess.userId,
      role: mappedRole,
      portalRole: portalSess.role === 'super_admin' ? 'school_admin' : portalSess.role,
      isPrimarySuperAdmin: false,
      displayName: portalSess.displayName,
      recordId: portalSess.recordId,
      linkedStudentIds: portalSess.linkedStudentIds,
      perms: resolvePortalSessionPermissions(
        { ...portalSess, role: portalSess.role === 'super_admin' ? 'school_admin' : portalSess.role },
        liveSettings
      ),
    };
  }

  const fbStaff = await verifyStaffOrAdmin(req);
  if (fbStaff) {
    const liveSettings = await getLivePortalSettings(snap, fbStaff.idToken);
    const fbRole = (fbStaff.role || 'teacher') as UserRole;
    const effectiveUserId = fbStaff.userId || fbStaff.email;
    return {
      kind: 'firebase',
      uid: fbStaff.uid,
      email: fbStaff.email,
      userId: effectiveUserId,
      role: fbRole,
      isPrimarySuperAdmin: fbStaff.isPrimarySuperAdmin,
      displayName: fbStaff.email,
      recordId: fbStaff.linkedTeacherId,
      linkedStudentIds: fbStaff.linkedStudentIds,
      perms: resolveUserPermissions(
        {
          uid: fbStaff.uid,
          userId: effectiveUserId,
          role: fbRole,
          isPrimarySuperAdmin: fbStaff.isPrimarySuperAdmin,
        },
        (liveSettings || undefined) as SchoolSettings | undefined
      ),
    };
  }

  return null;
}

function getServerRoleDesignation(role: string): string {
  switch (role) {
    case 'super_admin':
      return 'সুপার / সিস্টেম অ্যাডমিন (Super/System Admin)';
    case 'school_admin':
      return 'স্কুল অ্যাডমিন (School Admin)';
    case 'head_teacher':
      return 'প্রধান শিক্ষক (Head Teacher)';
    case 'accountant':
      return 'হিসাবরক্ষক (Accountant)';
    case 'receptionist':
      return 'রিসেপশনিস্ট (Receptionist)';
    case 'parent':
      return 'অভিভাবক (Parent/Guardian)';
    case 'scanner':
      return 'স্ক্যানার ডিভাইস (Scanner Device)';
    case 'teacher':
    default:
      return 'শিক্ষক (Teacher)';
  }
}

function resolvePortalSenderProfile(
  snap: PortalSnapshot,
  actor: ResolvedActor
): { senderName: string; senderRole: string } {
  const teachers = snap.teachers || [];
  const profile = teachers.find(
    (t) =>
      (actor.recordId && String(t.id || '') === actor.recordId) ||
      (actor.uid && String(t.ownerUid || '') === actor.uid) ||
      (actor.userId && String(t.portalUserId || '') === actor.userId)
  );
  const senderName =
    String(
      profile?.nameBn || profile?.nameEn || actor.displayName || 'Teacher'
    )
      .trim()
      .slice(0, 160) || 'Teacher';
  const senderRole =
    String(
      profile?.designationBn ||
        profile?.designationEn ||
        getServerRoleDesignation(String(profile?.roleType || actor.role || 'teacher'))
    )
      .trim()
      .slice(0, 60) || 'teacher';
  return { senderName, senderRole };
}

async function requireActorPermission(
  req: Request,
  allowedPerms: PermissionKey[]
): Promise<ResolvedActor | null> {
  const actor = await resolveAnyActor(req);
  if (!actor) return null;
  if (actor.isPrimarySuperAdmin) return actor;
  if (allowedPerms.length === 0 || allowedPerms.some((p) => actor.perms.has(p))) {
    return actor;
  }
  return null;
}

async function dispatchWhatsAppText(
  toRaw: unknown,
  messageText: string
): Promise<'None' | 'Pending' | 'Sent' | 'Failed'> {
  const msgText = messageText.trim().slice(0, 1500);
  const digits = typeof toRaw === 'string' ? normalizeWhatsappDigits(toRaw) : '';
  if (!msgText || !digits) return 'Failed';
  const eff = getEffectiveIntegrations();
  if (!eff.whatsappCloudToken || !eff.whatsappPhoneNumberId) return 'Pending';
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
          text: { body: msgText },
        }),
      }
    );
    return waResp.ok ? 'Sent' : 'Failed';
  } catch {
    return 'Failed';
  }
}

const SERVER_META_GRAPH_VERSION = 'v21.0';
const ALLOWED_SERVER_META_TAGS = new Set([
  'CONFIRMED_EVENT_UPDATE',
  'ACCOUNT_UPDATE',
  'POST_PURCHASE_UPDATE',
]);
const processedWebhookMids = new Set<string>();
const serverMessengerLogs: Record<string, unknown>[] = [];
const serverGuardianMessengerMap = new Map<string, Record<string, unknown>>();
let serverMessengerMetaState: {
  pageId?: string;
  pageName?: string;
  pageUsername?: string;
  webhookVerified?: boolean;
  lastWebhookEventAt?: string;
  lastSuccessfulSendAt?: string;
  lastError?: string;
} = {};

function isValidNumericPsid(val: string): boolean {
  const cleaned = val.trim();
  return /^\d{6,40}$/.test(cleaned) && !cleaned.startsWith('01');
}

function timingSafeStrEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function verifyServerMetaSignature(rawBody: Buffer | string, sigHeader: string, appSecret: string): boolean {
  if (!appSecret) return true;
  if (!sigHeader || !sigHeader.startsWith('sha256=')) return false;
  const expected =
    'sha256=' +
    crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return timingSafeStrEqual(expected.toLowerCase(), sigHeader.trim().toLowerCase());
}

function pushServerMessengerLog(entry: Record<string, unknown>): void {
  serverMessengerLogs.unshift({
    id: `mlog_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ...entry,
    createdAt: entry.createdAt || new Date().toISOString(),
  });
  if (serverMessengerLogs.length > 250) {
    serverMessengerLogs.length = 250;
  }
}

async function dispatchMessengerDetailed(params: {
  psid: string;
  messageText: string;
  moduleType?: string;
  subject?: string;
  studentId?: string;
  studentCode?: string;
  studentName?: string;
  guardianName?: string;
  sentByName?: string;
  sentByRole?: string;
  explicitTag?: string;
  bypassPolicy?: boolean;
}): Promise<{
  ok: boolean;
  status: 'None' | 'Pending' | 'Sent' | 'Failed' | 'Skipped';
  fbMessageId?: string;
  errorCode?: string;
  errorMessage?: string;
  messagingType?: string;
  tag?: string;
}> {
  const msgText = params.messageText.trim().slice(0, 1900);
  const psid = params.psid.trim();
  if (!msgText || !psid) return { ok: false, status: 'None', errorMessage: 'Missing recipient or text' };
  if (!isValidNumericPsid(psid)) {
    const errReason = 'Invalid PSID (must be a numeric Facebook PSID, not a phone number)';
    pushServerMessengerLog({
      studentId: params.studentId || '',
      studentCode: params.studentCode || '',
      studentName: params.studentName || '',
      guardianName: params.guardianName || '',
      psid,
      moduleType: params.moduleType || 'Direct Message',
      subject: params.subject || '',
      messageText: msgText,
      direction: 'outbound',
      status: 'Failed',
      errorMessage: errReason,
      sentByName: params.sentByName || '',
      sentByRole: params.sentByRole || '',
    });
    return { ok: false, status: 'Failed', errorMessage: errReason };
  }

  const eff = getEffectiveIntegrations();
  if (!eff.messengerPageAccessToken) {
    const errReason = 'PAGE_ACCESS_TOKEN is not configured';
    pushServerMessengerLog({
      studentId: params.studentId || '',
      studentCode: params.studentCode || '',
      studentName: params.studentName || '',
      guardianName: params.guardianName || '',
      psid,
      moduleType: params.moduleType || 'Direct Message',
      subject: params.subject || '',
      messageText: msgText,
      direction: 'outbound',
      status: 'Pending',
      errorMessage: errReason,
      sentByName: params.sentByName || '',
      sentByRole: params.sentByRole || '',
    });
    return { ok: false, status: 'Pending', errorMessage: errReason };
  }

  const snap = readPortalSnapshot();
  const guardianRec = serverGuardianMessengerMap.get(psid);
  const enforce24h = snap.settings?.messengerEnforce24hWindow !== false;
  const allowTagFallback = snap.settings?.messengerAllowTagFallback === true;
  const lastAtMs = guardianRec?.lastInteractionAt
    ? Date.parse(String(guardianRec.lastInteractionAt))
    : NaN;
  const within24h = Number.isFinite(lastAtMs) && Date.now() - lastAtMs <= 24 * 60 * 60 * 1000;

  if (!params.bypassPolicy && guardianRec) {
    if (guardianRec.status === 'disconnected' || guardianRec.status === 'blocked') {
      const reason = `Guardian Messenger status is "${String(guardianRec.status)}"`;
      pushServerMessengerLog({
        studentId: params.studentId || '',
        studentCode: params.studentCode || '',
        studentName: params.studentName || '',
        guardianName: params.guardianName || '',
        psid,
        moduleType: params.moduleType || 'Direct Message',
        subject: params.subject || '',
        messageText: msgText,
        direction: 'outbound',
        status: 'Skipped',
        errorMessage: reason,
        sentByName: params.sentByName || '',
        sentByRole: params.sentByRole || '',
      });
      return { ok: false, status: 'Skipped', errorMessage: reason };
    }
    if (guardianRec.consent === false) {
      const reason = 'Guardian opt-in consent is turned off';
      pushServerMessengerLog({
        studentId: params.studentId || '',
        studentCode: params.studentCode || '',
        studentName: params.studentName || '',
        guardianName: params.guardianName || '',
        psid,
        moduleType: params.moduleType || 'Direct Message',
        subject: params.subject || '',
        messageText: msgText,
        direction: 'outbound',
        status: 'Skipped',
        errorMessage: reason,
        sentByName: params.sentByName || '',
        sentByRole: params.sentByRole || '',
      });
      return { ok: false, status: 'Skipped', errorMessage: reason };
    }
  }

  let messagingType: 'RESPONSE' | 'MESSAGE_TAG' = 'RESPONSE';
  let tag: string | undefined;
  const candidateTag = String(params.explicitTag || snap.settings?.messengerDefaultTag || '').trim();

  if (!params.bypassPolicy && !within24h) {
    if (allowTagFallback && ALLOWED_SERVER_META_TAGS.has(candidateTag)) {
      messagingType = 'MESSAGE_TAG';
      tag = candidateTag;
    } else if (enforce24h && guardianRec) {
      const reason = '24-hour Meta messaging window expired (>24h since last guardian interaction)';
      pushServerMessengerLog({
        studentId: params.studentId || '',
        studentCode: params.studentCode || '',
        studentName: params.studentName || '',
        guardianName: params.guardianName || '',
        psid,
        moduleType: params.moduleType || 'Direct Message',
        subject: params.subject || '',
        messageText: msgText,
        direction: 'outbound',
        status: 'Skipped',
        errorMessage: reason,
        sentByName: params.sentByName || '',
        sentByRole: params.sentByRole || '',
      });
      return { ok: false, status: 'Skipped', errorMessage: reason };
    }
  }

  const endpointTarget = eff.messengerPageId ? encodeURIComponent(eff.messengerPageId) : 'me';
  try {
    const resp = await fetch(
      `https://graph.facebook.com/${SERVER_META_GRAPH_VERSION}/${endpointTarget}/messages?access_token=${encodeURIComponent(
        eff.messengerPageAccessToken || ''
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: { id: psid },
          messaging_type: messagingType,
          ...(tag ? { tag } : {}),
          message: { text: msgText },
        }),
      }
    );
    const data = (await resp.json().catch(() => ({}))) as {
      message_id?: string;
      error?: { code?: number; message?: string };
    };
    const nowIso = new Date().toISOString();
    if (!resp.ok || data.error) {
      const code = data.error?.code ? String(data.error.code) : String(resp.status);
      const errMsg = data.error?.message || `Meta Graph API HTTP ${resp.status}`;
      serverMessengerMetaState = {
        ...serverMessengerMetaState,
        lastError: `[${code}] ${errMsg}`.slice(0, 400),
      };
      pushServerMessengerLog({
        studentId: params.studentId || '',
        studentCode: params.studentCode || '',
        studentName: params.studentName || '',
        guardianName: params.guardianName || '',
        psid,
        moduleType: params.moduleType || 'Direct Message',
        subject: params.subject || '',
        messageText: msgText,
        direction: 'outbound',
        status: 'Failed',
        messagingType,
        tag: tag || '',
        errorCode: code,
        errorMessage: errMsg,
        sentByName: params.sentByName || '',
        sentByRole: params.sentByRole || '',
      });
      return { ok: false, status: 'Failed', errorCode: code, errorMessage: errMsg };
    }
    serverMessengerMetaState = {
      ...serverMessengerMetaState,
      lastSuccessfulSendAt: nowIso,
      lastError: '',
    };
    pushServerMessengerLog({
      studentId: params.studentId || '',
      studentCode: params.studentCode || '',
      studentName: params.studentName || '',
      guardianName: params.guardianName || '',
      psid,
      moduleType: params.moduleType || 'Direct Message',
      subject: params.subject || '',
      messageText: msgText,
      direction: 'outbound',
      status: 'Sent',
      messagingType,
      tag: tag || '',
      fbMessageId: String(data.message_id || ''),
      sentByName: params.sentByName || '',
      sentByRole: params.sentByRole || '',
    });
    return {
      ok: true,
      status: 'Sent',
      fbMessageId: String(data.message_id || ''),
      messagingType,
      tag,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Network error sending Messenger message';
    serverMessengerMetaState = { ...serverMessengerMetaState, lastError: errMsg };
    pushServerMessengerLog({
      studentId: params.studentId || '',
      studentCode: params.studentCode || '',
      studentName: params.studentName || '',
      guardianName: params.guardianName || '',
      psid,
      moduleType: params.moduleType || 'Direct Message',
      subject: params.subject || '',
      messageText: msgText,
      direction: 'outbound',
      status: 'Failed',
      errorMessage: errMsg,
      sentByName: params.sentByName || '',
      sentByRole: params.sentByRole || '',
    });
    return { ok: false, status: 'Failed', errorMessage: errMsg };
  }
}

async function dispatchMessengerText(
  psidRaw: unknown,
  messageText: string
): Promise<'None' | 'Pending' | 'Sent' | 'Failed'> {
  const psid = typeof psidRaw === 'string' ? psidRaw.trim() : '';
  if (!psid || !messageText.trim()) return 'None';
  const res = await dispatchMessengerDetailed({ psid, messageText });
  if (res.status === 'Skipped') return 'Failed';
  return res.status;
}

async function dispatchPushToTokens(
  tokensRaw: string[] | undefined,
  title: string,
  bodyText: string,
  url = '/'
): Promise<'None' | 'Pending' | 'Sent' | 'Failed'> {
  const tokens = Array.from(new Set((tokensRaw || []).map((t) => String(t || '').trim()).filter(Boolean)));
  if (tokens.length === 0) return 'None';
  const eff = getEffectiveIntegrations();
  const vapid = ensureServerVapidKeys();
  const safeTitle = title.trim().slice(0, 140) || 'স্কুল নোটিফিকেশন';
  const safeBody = bodyText.trim().slice(0, 600);
  if (!safeBody) return 'None';

  let sentAny = false;
  let hadFailure = false;

  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  const runtimeEnv = buildNodeRuntimeEnv();

  for (const entry of tokens.slice(0, 25)) {
    if (entry.startsWith('{')) {
      try {
        const sub = JSON.parse(entry) as webpushNs.PushSubscription;
        if (sub && typeof sub.endpoint === 'string') {
          await webpush.sendNotification(
            sub,
            JSON.stringify({
              title: safeTitle,
              body: safeBody,
              url,
              tag: 'school-alert',
              data: { url },
            })
          );
          sentAny = true;
        }
      } catch {
        hadFailure = true;
      }
    } else {
      const v1 = await sendFcmV1Message(runtimeEnv, entry, {
        title: safeTitle,
        bodyText: safeBody,
        url,
      });
      if (v1.ok) {
        sentAny = true;
      } else if (v1.skipped && eff.fcmServerKey) {
        try {
          const fcmResp = await fetch('https://fcm.googleapis.com/fcm/send', {
            method: 'POST',
            headers: {
              Authorization: `key=${eff.fcmServerKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              to: entry,
              notification: { title: safeTitle, body: safeBody },
              data: { title: safeTitle, body: safeBody, url },
            }),
          });
          if (fcmResp.ok) sentAny = true;
          else hadFailure = true;
        } catch {
          hadFailure = true;
        }
      } else if (!v1.skipped) {
        hadFailure = true;
      }
    }
  }

  if (sentAny) return 'Sent';
  return hadFailure ? 'Failed' : 'Pending';
}

function collectStudentNotificationTargets(
  snap: PortalSnapshot,
  studentId: string
): { phone: string; messengerId: string; pushTokens: string[]; name: string; uid: string } {
  const stu = (snap.students || []).find((s) => String(s.id || '') === studentId);
  const phone = String(stu?.guardianWhatsapp || stu?.guardianPhone || '').trim();
  const messengerId = String(
    stu?.guardianMessengerId || snap.messengerIdsMap?.[studentId] || snap.messengerIdsMap?.[`parent_${studentId}`] || ''
  ).trim();
  const pushSet = new Set<string>([
    ...((Array.isArray(stu?.pushTokens) ? stu.pushTokens : []) as string[]),
    ...(snap.pushTokensMap?.[studentId] || []),
    ...(snap.pushTokensMap?.[`parent_${studentId}`] || []),
  ]);
  return {
    phone,
    messengerId,
    pushTokens: Array.from(pushSet).filter(Boolean),
    name: String(stu?.nameBn || stu?.nameEn || 'Student'),
    uid: String(stu?.ownerUid || stu?.parentUid || ''),
  };
}

function collectTeacherNotificationTargets(
  snap: PortalSnapshot,
  teacherId: string
): { phone: string; messengerId: string; pushTokens: string[]; name: string; uid: string } {
  const tch = (snap.teachers || []).find((t) => String(t.id || '') === teacherId);
  const phone = String(tch?.phone || '').trim();
  const messengerId = String(tch?.messengerId || snap.messengerIdsMap?.[teacherId] || '').trim();
  const pushSet = new Set<string>([
    ...((Array.isArray(tch?.pushTokens) ? tch.pushTokens : []) as string[]),
    ...(snap.pushTokensMap?.[teacherId] || []),
  ]);
  return {
    phone,
    messengerId,
    pushTokens: Array.from(pushSet).filter(Boolean),
    name: String(tch?.nameBn || tch?.nameEn || 'Staff'),
    uid: String(tch?.ownerUid || ''),
  };
}

async function dispatchAllEnabledChannels(params: {
  snap: PortalSnapshot;
  phone?: string;
  messengerId?: string;
  pushTokens?: string[];
  title?: string;
  messageBn: string;
  wantWhatsapp?: boolean;
  wantMessenger?: boolean;
  wantPush?: boolean;
  studentId?: string;
  studentCode?: string;
  studentName?: string;
  guardianName?: string;
  moduleType?: string;
  subject?: string;
  sentByName?: string;
  sentByRole?: string;
  explicitTag?: string;
  skip24hCheck?: boolean;
}): Promise<{
  whatsappStatus: 'None' | 'Pending' | 'Sent' | 'Failed';
  messengerStatus: 'None' | 'Pending' | 'Sent' | 'Failed';
  pushStatus: 'None' | 'Pending' | 'Sent' | 'Failed';
}> {
  const schoolName = String(params.snap.settings?.nameBn || 'স্কুল অ্যালার্ট');
  const title = params.title || schoolName;
  const [waRes, msgRes, pushRes] = await Promise.all([
    params.wantWhatsapp && params.phone
      ? dispatchWhatsAppText(params.phone, params.messageBn)
      : Promise.resolve<'None'>('None'),
    params.wantMessenger && params.messengerId
      ? dispatchMessengerDetailed({
          psid: params.messengerId,
          messageText: params.messageBn,
          studentId: params.studentId,
          studentCode: params.studentCode,
          studentName: params.studentName,
          guardianName: params.guardianName,
          moduleType: params.moduleType || params.title || 'School Notification',
          subject: params.subject || params.title,
          sentByName: params.sentByName,
          sentByRole: params.sentByRole,
          explicitTag: params.explicitTag,
          bypassPolicy: params.skip24hCheck,
        }).then((r) => (r.status === 'Skipped' ? 'Failed' : r.status))
      : Promise.resolve<'None'>('None'),
    params.wantPush && params.pushTokens && params.pushTokens.length > 0
      ? dispatchPushToTokens(params.pushTokens, title, params.messageBn)
      : Promise.resolve<'None'>('None'),
  ]);
  return {
    whatsappStatus: waRes,
    messengerStatus: msgRes,
    pushStatus: pushRes,
  };
}

type QueueChannelStatus = 'None' | 'Pending' | 'Sent' | 'Failed';
type QueueChannelType = 'WhatsApp' | 'Messenger' | 'Push' | 'Both' | 'All';
type QueueTemplateType =
  | 'Attendance_Entry'
  | 'Attendance_Exit_Evaluation'
  | 'Daily_Evaluation'
  | 'Absent'
  | 'Exam_Result'
  | 'Notice'
  | 'Fee_Update'
  | 'Direct_Message';

function resolveServerQueueChannel(flags: {
  whatsapp?: boolean;
  messenger?: boolean;
  push?: boolean;
}): QueueChannelType {
  const wa = Boolean(flags.whatsapp);
  const ms = Boolean(flags.messenger);
  const pu = Boolean(flags.push);
  const count = (wa ? 1 : 0) + (ms ? 1 : 0) + (pu ? 1 : 0);
  if (count >= 3) return 'All';
  if (count === 2) return 'Both';
  if (ms) return 'Messenger';
  if (pu) return 'Push';
  return 'WhatsApp';
}

function enqueueServerQueueItem(params: {
  notificationsArr: Record<string, unknown>[];
  pending: PendingPortalWrite[];
  docId: string;
  eventId?: string;
  recipientName: string;
  recipientPhone?: string;
  studentId?: string;
  templateType: QueueTemplateType;
  messageBn: string;
  messageEn?: string;
  whatsappEnabled: boolean;
  messengerEnabled: boolean;
  pushEnabled: boolean;
  whatsappStatus: QueueChannelStatus;
  messengerStatus: QueueChannelStatus;
  pushStatus: QueueChannelStatus;
  errorReason?: string;
  ownerUid?: string;
  parentUid?: string;
  createdBy: string;
}): void {
  const waActive = params.whatsappEnabled || params.whatsappStatus !== 'None';
  const msActive = params.messengerEnabled || params.messengerStatus !== 'None';
  const puActive = params.pushEnabled || params.pushStatus !== 'None';
  if (!waActive && !msActive && !puActive) return;

  const channel = resolveServerQueueChannel({
    whatsapp: waActive,
    messenger: msActive,
    push: puActive,
  });

  const effectiveStatus: 'Pending' | 'Sent' | 'Failed' = (() => {
    if (waActive && params.whatsappStatus !== 'None') {
      return params.whatsappStatus;
    }
    const statuses = [msActive ? params.messengerStatus : 'None', puActive ? params.pushStatus : 'None'];
    if (statuses.includes('Sent')) return 'Sent';
    if (statuses.includes('Pending')) return 'Pending';
    if (statuses.includes('Failed')) return 'Failed';
    return 'Pending';
  })();

  const safeDocId =
    String(params.docId || `notif_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 128) || `notif_${Date.now()}`;
  const safeBn = String(params.messageBn || '').trim().slice(0, 1000) || 'School alert';
  const safeEn = String(params.messageEn || safeBn).trim().slice(0, 1000) || safeBn;
  const safeStudentId = String(params.studentId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  const nowIso = new Date().toISOString();

  const payload: Record<string, unknown> = {
    eventId: String(params.eventId || safeDocId).slice(0, 128),
    recipientName: String(params.recipientName || 'Recipient').trim().slice(0, 160) || 'Recipient',
    recipientPhone: String(params.recipientPhone || '').trim().slice(0, 40),
    ...(safeStudentId ? { studentId: safeStudentId } : {}),
    channel,
    templateType: params.templateType,
    messageBn: safeBn,
    messageEn: safeEn,
    status: effectiveStatus,
    messengerStatus: msActive
      ? params.messengerStatus === 'None'
        ? 'Pending'
        : params.messengerStatus
      : 'None',
    pushStatus: puActive ? (params.pushStatus === 'None' ? 'Pending' : params.pushStatus) : 'None',
    errorReason: String(params.errorReason || '').trim().slice(0, 300),
    ...(params.ownerUid ? { ownerUid: String(params.ownerUid).slice(0, 128) } : {}),
    ...(params.parentUid ? { parentUid: String(params.parentUid).slice(0, 128) } : {}),
  };

  params.pending.push({
    id: `pnotif_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    kind: 'notification',
    docId: safeDocId,
    payload,
    createdAt: nowIso,
  });

  const snapshotEntry: Record<string, unknown> = {
    id: safeDocId,
    ...payload,
    createdBy: params.createdBy,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const existingIdx = params.notificationsArr.findIndex((n) => n.id === safeDocId);
  if (existingIdx >= 0) {
    params.notificationsArr[existingIdx] = snapshotEntry;
  } else {
    params.notificationsArr.unshift(snapshotEntry);
  }
  if (params.notificationsArr.length > 200) {
    params.notificationsArr.length = 200;
  }
}

async function startServer(): Promise<void> {
  const app = express();
  const port = 3000;

  app.set('trust proxy', 1);
  app.use(
    express.json({
      limit: '5mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  // Public health & non-secret client capability probe
  app.get('/api/health', (_req: Request, res: Response) => {
    const eff = getEffectiveIntegrations();
    const vapid = ensureServerVapidKeys();
    const activeFb = getActiveFirebaseConfig();
    const pushEnv = getEnvFirebasePushConfig(activeFb.config, vapid.publicKey);
    const cloudInfo = getCloudinaryStatusSummary(eff);
    const whatsappReady = Boolean(eff.whatsappCloudToken && eff.whatsappPhoneNumberId);
    const messengerReady = Boolean(eff.messengerPageAccessToken);
    const pushReady = Boolean(vapid.publicKey && vapid.privateKey);
    res.json({
      ok: true,
      runtime: 'node-express',
      kvBound: false,
      superAdminConfigured: isSuperAdminEmailConfigured(),
      firebaseConfigured: activeFb.configured,
      firebaseSource: activeFb.source,
      cloudinarySignedReady: cloudInfo.cloudinarySignedReady,
      cloudinaryUnsignedReady: cloudInfo.cloudinaryUnsignedReady,
      cloudinaryStatus: cloudInfo.cloudinaryStatus,
      whatsappReady,
      messengerReady,
      pushReady,
      vapidPublicKey: vapid.publicKey,
      publicCloudName: eff.viteCloudinaryCloudName || eff.cloudinaryCloudName || '',
      publicUploadPreset: eff.cloudinaryUploadPreset || '',
      firebasePushConfig: pushEnv.config,
      envSources: getEnvSourcesSummary(activeFb.source),
    });
  });

  // Public active Firebase web config (non-secret browser client configuration)
  app.get('/api/firebase-config', (_req: Request, res: Response) => {
    const active = getActiveFirebaseConfig();
    res.json({
      configured: active.configured,
      config: active.config,
      isCustom: active.isCustom,
      source: active.source,
    });
  });

  // Authenticated caller session & server-side Super Admin authorization check
  app.get('/api/auth/session', async (req: Request, res: Response) => {
    const superAdminConfigured = isSuperAdminEmailConfigured();
    const activeFb = getActiveFirebaseConfig();
    const authUser = await verifyAuthenticatedUser(req);
    if (!authUser) {
      res.json({
        authenticated: false,
        emailVerified: false,
        isSuperAdmin: false,
        isPrimarySuperAdmin: false,
        accountStatus: 'active',
        superAdminConfigured,
        firebaseConfigured: activeFb.configured,
        firebaseSource: activeFb.source,
      });
      return;
    }
    const staffInfo = await verifyStaffOrAdmin(req);
    const superAdminEmail = getSuperAdminEmail();
    const isPrimarySuperAdmin = Boolean(
      superAdminEmail &&
        authUser.email.trim().toLowerCase() === superAdminEmail
    );

    const nodeEnv = buildNodeRuntimeEnv();
    const firestoreSynced = await upsertSessionUserAndAdmin(nodeEnv, {
      uid: authUser.uid,
      email: authUser.email,
      displayName: authUser.displayName,
      emailVerified: authUser.emailVerified,
      disabled: authUser.disabled,
      providerId: authUser.providerId,
      lastLoginAt: authUser.lastLoginAt,
      role: isPrimarySuperAdmin ? 'super_admin' : staffInfo?.role || 'student',
      isPrimarySuperAdmin,
      idToken: authUser.idToken,
    }).catch(() => false);

    res.json({
      authenticated: true,
      uid: authUser.uid,
      emailVerified: authUser.emailVerified,
      accountStatus: isPrimarySuperAdmin ? 'active' : authUser.disabled ? 'disabled' : staffInfo?.accountStatus || 'active',
      providerId: authUser.providerId,
      role: isPrimarySuperAdmin ? 'super_admin' : staffInfo?.role || 'student',
      isSuperAdmin: isPrimarySuperAdmin,
      isPrimarySuperAdmin,
      superAdminConfigured,
      firebaseConfigured: activeFb.configured,
      firebaseSource: activeFb.source,
      firestoreSynced,
    });
  });

  // Admin & Super Admin: List/sync Firebase Auth users & manage account status
    // Admin & Super Admin: List/sync Firebase Auth users & manage account status
  app.get(['/api/admin/users', '/api/admin/firebase-users'], async (req: Request, res: Response) => {
    const staff = await verifyStaffOrAdmin(req);
    const canView =
      staff &&
      (staff.isPrimarySuperAdmin ||
        ['super_admin', 'school_admin', 'head_teacher'].includes(staff.role));
    if (!canView) {
      res.status(403).json({ error: 'Admin authorization required.' });
      return;
    }
    const authUser = await verifyAuthenticatedUser(req);
    const result = await syncAllFirebaseUsersToFirestore(
      buildNodeRuntimeEnv(),
      authUser?.idToken || ''
    );
    res.json({ ok: true, ...result });
  });

  app.post(['/api/admin/users', '/api/admin/firebase-users'], async (req: Request, res: Response) => {
    const staff = await verifyStaffOrAdmin(req);
    const canManage =
      staff &&
      (staff.isPrimarySuperAdmin || ['super_admin', 'school_admin'].includes(staff.role));
    if (!canManage) {
      res.status(403).json({ error: 'Admin authorization required.' });
      return;
    }

    const authUser = await verifyAuthenticatedUser(req);
    const nodeEnv = buildNodeRuntimeEnv();
    const caller = {
      uid: staff.uid,
      email: staff.email,
      role: staff.role,
      isPrimarySuperAdmin: staff.isPrimarySuperAdmin,
      idToken: authUser?.idToken || '',
    };
    const action = typeof req.body?.action === 'string' ? req.body.action : '';

    if (action === 'sync') {
      const result = await syncAllFirebaseUsersToFirestore(nodeEnv, caller.idToken);
      res.json({ ok: true, ...result });
      return;
    }

    if (action === 'create_user') {
      const result = await createUserWithSync(nodeEnv, caller, {
        identifier:
          typeof req.body?.identifier === 'string'
            ? req.body.identifier
            : typeof req.body?.email === 'string'
              ? req.body.email
              : '',
        password: typeof req.body?.password === 'string' ? req.body.password : '',
        displayName: typeof req.body?.displayName === 'string' ? req.body.displayName : '',
        role: typeof req.body?.role === 'string' ? req.body.role : 'teacher',
        linkSelection:
          typeof req.body?.linkSelection === 'string'
            ? req.body.linkSelection
            : typeof req.body?.selection === 'string'
              ? req.body.selection
              : 'none',
        uid: typeof req.body?.uid === 'string' ? req.body.uid : '',
      });
      res.status(result.status).json(result.body);
      return;
    }

    if (action === 'set_role') {
      const result = await setUserRoleWithSync(nodeEnv, caller, {
        uid: req.body?.uid,
        role: req.body?.role,
        emailHint: typeof req.body?.email === 'string' ? req.body.email : '',
        displayNameHint: typeof req.body?.displayName === 'string' ? req.body.displayName : '',
      });
      res.status(result.status).json(result.body);
      return;
    }

    if (action === 'link_profile') {
      const result = await linkUserProfileWithSync(nodeEnv, caller, {
        uid: req.body?.uid,
        selection: typeof req.body?.selection === 'string' ? req.body.selection : 'none',
        role:
          typeof req.body?.role === 'string'
            ? req.body.role
            : typeof req.body?.expectedRole === 'string'
              ? req.body.expectedRole
              : '',
        emailHint: typeof req.body?.email === 'string' ? req.body.email : '',
        displayNameHint: typeof req.body?.displayName === 'string' ? req.body.displayName : '',
      });
      res.status(result.status).json(result.body);
      return;
    }

    if (action === 'set_permissions') {
      const result = await setUserPermissionsWithSync(nodeEnv, caller, {
        targetUid:
          typeof req.body?.targetUid === 'string'
            ? req.body.targetUid
            : typeof req.body?.uid === 'string'
              ? req.body.uid
              : '',
        allow: Array.isArray(req.body?.allow) ? req.body.allow : [],
        deny: Array.isArray(req.body?.deny) ? req.body.deny : [],
      });
      if (result.status < 300) invalidateLiveSettingsCache();
      res.status(result.status).json(result.body);
      return;
    }

    if (action === 'delete_user') {
      const result = await deleteUserWithSync(nodeEnv, caller, {
        uid: req.body?.uid,
        deleteAuth: req.body?.deleteAuth !== false,
      });
      if (result.status < 300) invalidateLiveSettingsCache();
      res.status(result.status).json(result.body);
      return;
    }

    if (action === 'set_status') {
      const uid = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
      const accountStatus = req.body?.accountStatus === 'disabled' ? 'disabled' : 'active';
      if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
        res.status(400).json({ error: 'Valid user UID is required.' });
        return;
      }
      if (uid === staff.uid) {
        res.status(400).json({ error: 'You cannot change your own account status.' });
        return;
      }
      const fsAuth = await resolveFirestoreAuth(nodeEnv, caller.idToken);
      if (!fsAuth) {
        res.status(503).json({ error: 'Firestore service is not configured.' });
        return;
      }
      const targetUser = (await fsGetDoc(fsAuth, 'users', uid).catch(() => null)) as Record<string, unknown> | null;
      const superAdminEmail = getSuperAdminEmail();
      const targetIsPrimary = Boolean(
        targetUser?.isPrimarySuperAdmin ||
          (superAdminEmail && String(targetUser?.email || '').toLowerCase() === superAdminEmail)
      );
      if (targetIsPrimary) {
        res.status(403).json({ error: 'Primary Super Admin account status cannot be modified.' });
        return;
      }
      if (targetUser?.role === 'super_admin' && !staff.isPrimarySuperAdmin) {
        res.status(403).json({ error: 'Only Primary Super Admin can modify a Super Admin account.' });
        return;
      }

      const nowDate = new Date();
      await fsPatchDoc(fsAuth, 'users', uid, {
        accountStatus,
        updatedAt: nowDate,
      });
      const authRes = await updateFirebaseAuthUserDisabled(
        nodeEnv,
        uid,
        accountStatus === 'disabled'
      );
      res.json({
        ok: true,
        uid,
        accountStatus,
        authSynced: Boolean(authRes.ok),
      });
      return;
    }

    res.status(400).json({ error: 'Unsupported action.' });
  });

  // Super Admin Username + Password login via Firebase Identity Toolkit
  app.post('/api/auth/username-login', async (req: Request, res: Response) => {
    const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!rawUsername || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    const normalizedInput = rawUsername.toLowerCase();
    const rateKey = `username:${req.ip || 'local'}:${normalizedInput}`;
    if (isLoginRateLimited(rateKey)) {
      res.status(429).json({
        error: 'Too many failed login attempts. Please wait 10 minutes before trying again.',
      });
      return;
    }

    const superAdminUsername = getSuperAdminUsername();
    const superAdminEmail = getSuperAdminEmail();

    if (!superAdminEmail) {
      if (normalizedInput === superAdminUsername) {
        res.status(503).json({
          error: 'SUPER_ADMIN_EMAIL is not configured in server environment.',
        });
        return;
      }
      recordFailedLoginAttempt(rateKey);
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    if (normalizedInput !== superAdminUsername && normalizedInput !== superAdminEmail) {
      recordFailedLoginAttempt(rateKey);
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    const activeFb = getActiveFirebaseConfig();
    if (!activeFb.configured || !activeFb.config?.apiKey) {
      res.status(503).json({ error: 'Firebase is not configured yet.' });
      return;
    }

    try {
      const resp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(
          activeFb.config.apiKey
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: superAdminEmail,
            password,
            returnSecureToken: true,
          }),
        }
      );
      const data = (await resp.json().catch(() => ({}))) as {
        idToken?: string;
        email?: string;
        error?: { message?: string };
      };

      if (!resp.ok || !data?.idToken || !data?.email) {
        recordFailedLoginAttempt(rateKey);
        const code = String(data?.error?.message || '');
        if (code.includes('INVALID_EMAIL')) {
          res.status(400).json({
            error:
              'Firebase Authentication requires an email with a domain dot (e.g. superadmin@sajibmulla.com) in both Firebase Users and SUPER_ADMIN_EMAIL.',
          });
          return;
        }
        if (code.includes('TOO_MANY_ATTEMPTS')) {
          res.status(429).json({ error: 'Too many login attempts. Please wait and try again.' });
          return;
        }
        if (code.includes('USER_DISABLED')) {
          res.status(403).json({ error: 'This Super Admin account is disabled.' });
          return;
        }
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      if (data.email.trim().toLowerCase() !== superAdminEmail) {
        recordFailedLoginAttempt(rateKey);
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      res.json({
        ok: true,
        firebaseEmail: data.email.trim(),
      });
    } catch {
      res.status(502).json({ error: 'Unable to reach Firebase Authentication service.' });
    }
  });

  // Super Admin: Get masked integration configuration
  app.get('/api/admin/integrations', async (req: Request, res: Response) => {
    const admin = await verifySuperAdmin(req);
    if (!admin) {
      res.status(403).json({
        error: isSuperAdminEmailConfigured()
          ? 'Super Admin authorization required (must match SUPER_ADMIN_EMAIL).'
          : 'SUPER_ADMIN_EMAIL is not configured in server environment.',
        superAdminConfigured: isSuperAdminEmailConfigured(),
      });
      return;
    }
    const eff = getEffectiveIntegrations();
    const vapid = ensureServerVapidKeys();
    const activeFb = getActiveFirebaseConfig();
    const cloudInfo = getCloudinaryStatusSummary(eff);
    res.json({
      cloudinaryCloudName: eff.cloudinaryCloudName || '',
      cloudinaryApiKey: eff.cloudinaryApiKey || '',
      hasCloudinaryApiSecret: Boolean(eff.cloudinaryApiSecret),
      cloudinaryApiSecretMasked: maskSecret(eff.cloudinaryApiSecret),
      cloudinaryApiSecretSource: cloudInfo.cloudinaryApiSecretSource,
      cloudinarySignedReady: cloudInfo.cloudinarySignedReady,
      cloudinaryUnsignedReady: cloudInfo.cloudinaryUnsignedReady,
      cloudinaryStatus: cloudInfo.cloudinaryStatus,
      viteCloudinaryCloudName: eff.viteCloudinaryCloudName || '',
      cloudinaryUploadPreset: eff.cloudinaryUploadPreset || '',
      hasWhatsappCloudToken: Boolean(eff.whatsappCloudToken),
      whatsappCloudTokenMasked: maskSecret(eff.whatsappCloudToken),
      whatsappPhoneNumberId: eff.whatsappPhoneNumberId || '',
      messengerPageId: eff.messengerPageId || '',
      hasMessengerPageAccessToken: Boolean(eff.messengerPageAccessToken),
      messengerPageAccessTokenMasked: maskSecret(eff.messengerPageAccessToken),
      hasMessengerAppSecret: Boolean(eff.messengerAppSecret),
      messengerAppSecretMasked: maskSecret(eff.messengerAppSecret),
      messengerVerifyToken: eff.messengerVerifyToken || '',
      vapidPublicKey: eff.vapidPublicKey || vapid.publicKey || '',
      hasVapidPrivateKey: Boolean(eff.vapidPrivateKey || vapid.privateKey),
      vapidPrivateKeyMasked: maskSecret(eff.vapidPrivateKey || vapid.privateKey),
      hasFcmServerKey: Boolean(eff.fcmServerKey),
      fcmServerKeyMasked: maskSecret(eff.fcmServerKey),
      kvBound: false,
      superAdminConfigured: isSuperAdminEmailConfigured(),
      hasConfigEncryptionKey: Boolean(readEnvStr('CONFIG_ENCRYPTION_KEY')),
      envSources: getEnvSourcesSummary(activeFb.source),
      cloudflareChecklist: getCloudflareChecklist(),
      updatedAt: eff.updatedAt || null,
      updatedBy: eff.updatedBy || null,
    });
  });

  // Super Admin: Update Cloudinary, WhatsApp, Messenger & Push credentials (stored encrypted on server)
  app.post('/api/admin/integrations', async (req: Request, res: Response) => {
    const admin = await verifySuperAdmin(req);
    if (!admin) {
      res.status(403).json({
        error: isSuperAdminEmailConfigured()
          ? 'Super Admin authorization required (must match SUPER_ADMIN_EMAIL).'
          : 'SUPER_ADMIN_EMAIL is not configured in server environment.',
      });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const activeFbBefore = getActiveFirebaseConfig();
    const envCfgBefore = parseFirebaseConfigFromEnv();
    const historyKeys = readLocalFirebaseHistory()
      .map((h) => h.config?.apiKey || '')
      .filter(Boolean);
    const reauthCheck = await verifySuperAdminPassword(
      process.env,
      typeof body.reauthPassword === 'string' ? body.reauthPassword : '',
      [activeFbBefore.config?.apiKey || '', envCfgBefore?.apiKey || '', ...historyKeys].filter(Boolean),
      `${req.ip || 'local'}:${admin.email.toLowerCase()}`
    );
    if (!reauthCheck.ok) {
      appendLocalConfigAuditLog({
        action: 'FAILED_PASSWORD_REAUTH',
        module: 'integrations',
        summary: `Rejected integration secret update (${reauthCheck.error})`,
        actorUid: admin.uid,
        actorEmail: admin.email,
      });
      res.status(reauthCheck.status || 401).json({ ok: false, error: reauthCheck.error });
      return;
    }

    const current = readStoredIntegrations();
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
      messengerPageId:
        cleanStr(body.messengerPageId, 120) ?? current.messengerPageId,
      messengerVerifyToken:
        cleanStr(body.messengerVerifyToken, 120) ?? current.messengerVerifyToken,
      vapidPublicKey:
        cleanStr(body.vapidPublicKey, 240) ?? current.vapidPublicKey,
      updatedAt: new Date().toISOString(),
      updatedBy: admin.email,
    };

    if (
      cleanStr(body.vapidPublicKey, 240) &&
      cleanStr(body.vapidPublicKey, 240) !== current.vapidPublicKey
    ) {
      next.vapidSource = 'manual';
    }

    // Write-only secret updates (keep existing if blank unless clear flag passed)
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

    if (body.clearMessengerPageAccessToken === true) {
      delete next.messengerPageAccessToken;
    } else {
      const msgTok = cleanStr(body.messengerPageAccessToken, 512);
      if (msgTok) next.messengerPageAccessToken = msgTok;
    }

    if (body.clearMessengerAppSecret === true) {
      delete next.messengerAppSecret;
    } else {
      const appSec = cleanStr(body.messengerAppSecret, 256);
      if (appSec) next.messengerAppSecret = appSec;
    }

    if (body.clearVapidPrivateKey === true) {
      delete next.vapidPrivateKey;
      delete next.vapidSource;
    } else {
      const vPriv = cleanStr(body.vapidPrivateKey, 256);
      if (vPriv) {
        next.vapidPrivateKey = vPriv;
        next.vapidSource = 'manual';
      }
    }

    if (body.clearFcmServerKey === true) {
      delete next.fcmServerKey;
    } else {
      const fcmVal = cleanStr(body.fcmServerKey, 512);
      if (fcmVal) next.fcmServerKey = fcmVal;
    }

    if (body.generateVapidKeys === true) {
      const generated = webpush.generateVAPIDKeys();
      next.vapidPublicKey = generated.publicKey;
      next.vapidPrivateKey = generated.privateKey;
      next.vapidSource = 'manual';
    }

    writeStoredIntegrations(next);
    appendLocalConfigAuditLog({
      action: 'UPDATE_INTEGRATION_CONFIG',
      module: 'integrations',
      summary: `Updated integrations (Cloudinary: ${next.cloudinaryCloudName || 'unset'})`,
      actorUid: admin.uid,
      actorEmail: admin.email,
    });

    const eff = getEffectiveIntegrations();
    const vapid = ensureServerVapidKeys();
    const activeFb = getActiveFirebaseConfig();
    const cloudInfo = getCloudinaryStatusSummary(eff);
    res.json({
      ok: true,
      cloudinarySignedReady: cloudInfo.cloudinarySignedReady,
      cloudinaryUnsignedReady: cloudInfo.cloudinaryUnsignedReady,
      cloudinaryStatus: cloudInfo.cloudinaryStatus,
      cloudinaryApiSecretSource: cloudInfo.cloudinaryApiSecretSource,
      whatsappReady: Boolean(eff.whatsappCloudToken && eff.whatsappPhoneNumberId),
      messengerReady: Boolean(eff.messengerPageAccessToken),
      pushReady: Boolean(vapid.publicKey && vapid.privateKey),
      vapidPublicKey: vapid.publicKey,
      hasCloudinaryApiSecret: Boolean(eff.cloudinaryApiSecret),
      cloudinaryApiSecretMasked: maskSecret(eff.cloudinaryApiSecret),
      hasWhatsappCloudToken: Boolean(eff.whatsappCloudToken),
      whatsappCloudTokenMasked: maskSecret(eff.whatsappCloudToken),
      messengerPageId: eff.messengerPageId || '',
      hasMessengerPageAccessToken: Boolean(eff.messengerPageAccessToken),
      messengerPageAccessTokenMasked: maskSecret(eff.messengerPageAccessToken),
      hasMessengerAppSecret: Boolean(eff.messengerAppSecret),
      messengerAppSecretMasked: maskSecret(eff.messengerAppSecret),
      messengerVerifyToken: eff.messengerVerifyToken || '',
      hasVapidPrivateKey: Boolean(eff.vapidPrivateKey || vapid.privateKey),
      vapidPrivateKeyMasked: maskSecret(eff.vapidPrivateKey || vapid.privateKey),
      hasFcmServerKey: Boolean(eff.fcmServerKey),
      fcmServerKeyMasked: maskSecret(eff.fcmServerKey),
      envSources: getEnvSourcesSummary(activeFb.source),
      cloudflareChecklist: getCloudflareChecklist(),
    });
  });

  // Super Admin: Get Firebase config status, rollback history, and audit log
  app.get('/api/admin/firebase-config', async (req: Request, res: Response) => {
    const admin = await verifySuperAdmin(req);
    if (!admin) {
      res.status(403).json({
        error: isSuperAdminEmailConfigured()
          ? 'Super Admin authorization required (must match SUPER_ADMIN_EMAIL).'
          : 'SUPER_ADMIN_EMAIL is not configured in server environment.',
        superAdminConfigured: isSuperAdminEmailConfigured(),
      });
      return;
    }

    const active = getActiveFirebaseConfig();
    const envCfg = parseFirebaseConfigFromEnv();
    const history = readLocalFirebaseHistory();
    const auditLogs = readLocalConfigAuditLogs();

    res.json({
      ok: true,
      configured: active.configured,
      isCustom: active.isCustom,
      source: active.source,
      config: active.config,
      activeMaskedApiKey: maskFirebaseApiKey(active.config?.apiKey || ''),
      envConfigured: Boolean(envCfg),
      envProjectId: envCfg?.projectId || '',
      envFirestoreDatabaseId: envCfg?.firestoreDatabaseId || '(default)',
      kvBound: false,
      hasConfigEncryptionKey: Boolean(readEnvStr('CONFIG_ENCRYPTION_KEY')),
      hasServiceAccount: Boolean(
        readEnvStr('FIREBASE_SERVICE_ACCOUNT_JSON', 'GOOGLE_SERVICE_ACCOUNT_JSON')
      ),
      history: summarizeFirebaseHistory(history),
      auditLogs: auditLogs.slice(0, 60),
    });
  });

  // Super Admin: Switch, rollback, or reset active Firebase Web Config (requires password re-verification)
  app.post('/api/admin/firebase-config', async (req: Request, res: Response) => {
    const admin = await verifySuperAdmin(req);
    if (!admin) {
      res.status(403).json({
        error: isSuperAdminEmailConfigured()
          ? 'Super Admin authorization required (must match SUPER_ADMIN_EMAIL).'
          : 'SUPER_ADMIN_EMAIL is not configured in server environment.',
      });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const reauthPassword =
      typeof body.reauthPassword === 'string' ? body.reauthPassword : '';
    const action =
      body.reset === true || body.action === 'reset'
        ? 'reset'
        : body.action === 'rollback'
          ? 'rollback'
          : 'save';

    const currentActive = getActiveFirebaseConfig();
    const envCfg = parseFirebaseConfigFromEnv();
    const existingHistory = readLocalFirebaseHistory();
    const reauthCheck = await verifySuperAdminPassword(
      process.env,
      reauthPassword,
      [
        currentActive.config?.apiKey || '',
        envCfg?.apiKey || '',
        ...existingHistory.map((h) => h.config?.apiKey || ''),
      ].filter(Boolean),
      `${req.ip || 'local'}:${admin.email.toLowerCase()}`
    );
    if (!reauthCheck.ok) {
      appendLocalConfigAuditLog({
        action: 'FAILED_PASSWORD_REAUTH',
        module: 'firebase_config',
        summary: `Rejected ${action} Firebase config change (${reauthCheck.error})`,
        actorUid: admin.uid,
        actorEmail: admin.email,
        previousProjectId: currentActive.config?.projectId || '',
        source: currentActive.source,
      });
      res.status(reauthCheck.status || 401).json({ ok: false, error: reauthCheck.error });
      return;
    }

    if (action === 'reset') {
      if (currentActive.isCustom && currentActive.config) {
        pushLocalFirebaseHistory({
          config: currentActive.config,
          source: 'ui_override',
          savedBy: admin.email,
          reason: 'Backup before Reset to Env',
        });
      }
      if (fs.existsSync(FIREBASE_OVERRIDE_FILE)) {
        fs.unlinkSync(FIREBASE_OVERRIDE_FILE);
      }
      const afterReset = getActiveFirebaseConfig();
      appendLocalConfigAuditLog({
        action: 'RESET_FIREBASE_CONFIG',
        module: 'firebase_config',
        summary: `Cleared custom Firebase override (${currentActive.config?.projectId || 'none'}) → restored ${afterReset.config?.projectId || 'setup_required'} (${afterReset.source})`,
        actorUid: admin.uid,
        actorEmail: admin.email,
        previousProjectId: currentActive.config?.projectId || '',
        newProjectId: afterReset.config?.projectId || '',
        source: afterReset.source,
      });
      res.json({
        ok: true,
        configured: afterReset.configured,
        isCustom: afterReset.isCustom,
        source: afterReset.source,
        config: afterReset.config,
        history: summarizeFirebaseHistory(readLocalFirebaseHistory()),
        auditLogs: readLocalConfigAuditLogs().slice(0, 60),
      });
      return;
    }

    if (action === 'rollback') {
      if (existingHistory.length === 0) {
        res.status(404).json({
          ok: false,
          error: 'No previous Firebase configuration snapshot is available for rollback.',
        });
        return;
      }
      const requestedId = typeof body.snapshotId === 'string' ? body.snapshotId.trim() : '';
      const targetSnapshot = requestedId
        ? existingHistory.find((h) => h.id === requestedId)
        : existingHistory[0];
      if (!targetSnapshot?.config) {
        res.status(404).json({ ok: false, error: 'Selected rollback snapshot was not found.' });
        return;
      }
      const valid = validateFirebaseConfigInput(targetSnapshot.config);
      if (!valid.ok || !valid.config) {
        res.status(400).json({ ok: false, error: valid.error || 'Invalid snapshot config.' });
        return;
      }
      const restoredConfig = valid.config;
      if (currentActive.config) {
        pushLocalFirebaseHistory({
          config: currentActive.config,
          source: currentActive.source,
          savedBy: admin.email,
          reason: `Backup before Rollback to ${restoredConfig.projectId}`,
        });
      }
      fs.mkdirSync(RUNTIME_DIR, { recursive: true });
      fs.writeFileSync(FIREBASE_OVERRIDE_FILE, JSON.stringify(restoredConfig, null, 2), {
        mode: 0o600,
      });
      appendLocalConfigAuditLog({
        action: 'ROLLBACK_FIREBASE_CONFIG',
        module: 'firebase_config',
        summary: `Rolled back Firebase configuration from ${currentActive.config?.projectId || 'unset'} to ${restoredConfig.projectId} (DB: ${restoredConfig.firestoreDatabaseId})`,
        actorUid: admin.uid,
        actorEmail: admin.email,
        previousProjectId: currentActive.config?.projectId || '',
        newProjectId: restoredConfig.projectId,
        source: 'ui_override',
      });
      res.json({
        ok: true,
        configured: true,
        isCustom: true,
        source: 'ui_override',
        config: restoredConfig,
        history: summarizeFirebaseHistory(readLocalFirebaseHistory()),
        auditLogs: readLocalConfigAuditLogs().slice(0, 60),
      });
      return;
    }

    const validation = validateFirebaseConfigInput({
      projectId: body.projectId,
      appId: body.appId,
      apiKey: body.apiKey,
      authDomain: body.authDomain,
      firestoreDatabaseId: body.firestoreDatabaseId || '(default)',
      storageBucket: body.storageBucket || '',
      messagingSenderId: body.messagingSenderId || '',
      measurementId: body.measurementId || '',
    });

    if (!validation.ok || !validation.config) {
      res.status(400).json({ ok: false, error: validation.error || 'Invalid Firebase configuration.' });
      return;
    }

    const candidate = validation.config;
    const probe = await probeFirebaseWebApiKey(candidate);
    if (!probe.ok) {
      appendLocalConfigAuditLog({
        action: 'REJECTED_FIREBASE_CONFIG',
        module: 'firebase_config',
        summary: `Blocked invalid Firebase configuration for ${candidate.projectId}: ${probe.error}`,
        actorUid: admin.uid,
        actorEmail: admin.email,
        previousProjectId: currentActive.config?.projectId || '',
        newProjectId: candidate.projectId,
        source: currentActive.source,
      });
      res.status(400).json({ ok: false, error: probe.error });
      return;
    }

    if (currentActive.config) {
      pushLocalFirebaseHistory({
        config: currentActive.config,
        source: currentActive.source,
        savedBy: admin.email,
        reason: `Backup before switching to ${candidate.projectId}`,
      });
    }

    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    fs.writeFileSync(FIREBASE_OVERRIDE_FILE, JSON.stringify(candidate, null, 2), {
      mode: 0o600,
    });
    appendLocalConfigAuditLog({
      action: 'SAVE_FIREBASE_CONFIG',
      module: 'firebase_config',
      summary: `Switched Firebase configuration from ${currentActive.config?.projectId || 'unset'} to ${candidate.projectId} (DB: ${candidate.firestoreDatabaseId})`,
      actorUid: admin.uid,
      actorEmail: admin.email,
      previousProjectId: currentActive.config?.projectId || '',
      newProjectId: candidate.projectId,
      source: 'ui_override',
    });

    res.json({
      ok: true,
      configured: true,
      isCustom: true,
      source: 'ui_override',
      config: candidate,
      history: summarizeFirebaseHistory(readLocalFirebaseHistory()),
      auditLogs: readLocalConfigAuditLogs().slice(0, 60),
    });
  });

  // Super Admin Emergency Firebase Rollback (for lockout recovery if custom override is invalid)
  app.post('/api/admin/firebase-config/rollback', async (req: Request, res: Response) => {
    const active = getActiveFirebaseConfig();
    if (!active.isCustom || active.source !== 'ui_override') {
      res.status(400).json({
        ok: false,
        error: 'Emergency rollback is only available when a custom Firebase override is active.',
      });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const identifier =
      typeof body.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const mode = body.mode === 'reset_to_env' ? 'reset_to_env' : 'rollback';

    const superAdminEmail = getSuperAdminEmail();
    const superAdminUsername = getSuperAdminUsername();
    if (!superAdminEmail) {
      res.status(503).json({
        ok: false,
        error: 'SUPER_ADMIN_EMAIL is not configured in server environment.',
      });
      return;
    }

    if (!identifier || (identifier !== superAdminEmail && identifier !== superAdminUsername)) {
      res.status(403).json({
        ok: false,
        error: 'Emergency rollback is restricted to Primary Super Admin credentials.',
      });
      return;
    }

    const envCfg = parseFirebaseConfigFromEnv();
    const history = readLocalFirebaseHistory();
    const trustedKeys = [
      envCfg?.apiKey || '',
      ...history.map((h) => h.config?.apiKey || ''),
    ].filter(Boolean);

    if (trustedKeys.length === 0) {
      res.status(503).json({
        ok: false,
        error:
          'No trusted previous Firebase snapshot or Env Firebase configuration exists to verify against.',
      });
      return;
    }

    const authCheck = await verifySuperAdminPassword(
      process.env,
      password,
      trustedKeys,
      `emergency:${req.ip || 'local'}:${superAdminEmail}`
    );
    if (!authCheck.ok) {
      appendLocalConfigAuditLog({
        action: 'FAILED_EMERGENCY_ROLLBACK',
        module: 'firebase_config',
        summary: `Rejected emergency rollback attempt (${authCheck.error})`,
        actorEmail: superAdminEmail,
        previousProjectId: active.config?.projectId || '',
        source: active.source,
      });
      res.status(authCheck.status || 401).json({ ok: false, error: authCheck.error });
      return;
    }

    if (mode === 'rollback' && history.length > 0 && history[0]?.config) {
      const valid = validateFirebaseConfigInput(history[0].config);
      if (valid.ok && valid.config) {
        const emergencyConfig = valid.config;
        if (active.config) {
          pushLocalFirebaseHistory({
            config: active.config,
            source: active.source,
            savedBy: superAdminEmail,
            reason: 'Broken/previous config before Emergency Rollback',
          });
        }
        fs.mkdirSync(RUNTIME_DIR, { recursive: true });
        fs.writeFileSync(FIREBASE_OVERRIDE_FILE, JSON.stringify(emergencyConfig, null, 2), {
          mode: 0o600,
        });
        appendLocalConfigAuditLog({
          action: 'EMERGENCY_ROLLBACK_FIREBASE_CONFIG',
          module: 'firebase_config',
          summary: `Emergency rollback from ${active.config?.projectId || 'broken'} to previous snapshot ${emergencyConfig.projectId}`,
          actorEmail: superAdminEmail,
          previousProjectId: active.config?.projectId || '',
          newProjectId: emergencyConfig.projectId,
          source: 'ui_override',
        });
        res.json({
          ok: true,
          restoredSource: 'history_snapshot',
          projectId: emergencyConfig.projectId,
        });
        return;
      }
    }

    if (!envCfg) {
      res.status(404).json({
        ok: false,
        error: 'No Env Firebase configuration or valid previous snapshot found to restore.',
      });
      return;
    }

    if (active.config) {
      pushLocalFirebaseHistory({
        config: active.config,
        source: active.source,
        savedBy: superAdminEmail,
        reason: 'Backup before Emergency Reset to Env',
      });
    }
    if (fs.existsSync(FIREBASE_OVERRIDE_FILE)) {
      fs.unlinkSync(FIREBASE_OVERRIDE_FILE);
    }
    appendLocalConfigAuditLog({
      action: 'EMERGENCY_RESET_FIREBASE_CONFIG',
      module: 'firebase_config',
      summary: `Emergency reset custom Firebase override (${active.config?.projectId || 'broken'}) back to Env (${envCfg.projectId})`,
      actorEmail: superAdminEmail,
      previousProjectId: active.config?.projectId || '',
      newProjectId: envCfg.projectId,
      source: 'env',
    });
    res.json({
      ok: true,
      restoredSource: 'env',
      projectId: envCfg.projectId,
    });
  });

  // Super Admin: Test Cloudinary connectivity cleanly from server
  app.post('/api/cloudinary/test', async (req: Request, res: Response) => {
    const admin = await verifySuperAdmin(req);
    if (!admin) {
      res.status(403).json({ error: 'Super Admin authorization required.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const eff = getEffectiveIntegrations();
    const cloudName =
      (typeof body.cloudinaryCloudName === 'string' && body.cloudinaryCloudName.trim()) ||
      eff.cloudinaryCloudName ||
      eff.viteCloudinaryCloudName ||
      '';
    const apiKey =
      (typeof body.cloudinaryApiKey === 'string' && body.cloudinaryApiKey.trim()) ||
      eff.cloudinaryApiKey ||
      '';
    const apiSecret =
      (typeof body.cloudinaryApiSecret === 'string' && body.cloudinaryApiSecret.trim()) ||
      eff.cloudinaryApiSecret ||
      '';
    const uploadPreset =
      (typeof body.cloudinaryUploadPreset === 'string' && body.cloudinaryUploadPreset.trim()) ||
      eff.cloudinaryUploadPreset ||
      '';

    if (!cloudName) {
      res.json({
        ok: false,
        status: 'not_configured',
        mode: 'none',
        message: 'CLOUDINARY_CLOUD_NAME is not configured.',
      });
      return;
    }

    if (apiKey && apiSecret) {
      try {
        const basicAuth = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');
        const pingResp = await fetch(
          `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/ping`,
          { headers: { Authorization: `Basic ${basicAuth}` } }
        );
        if (pingResp.ok) {
          res.json({
            ok: true,
            status: 'connected',
            mode: 'signed',
            message: `Connected to Cloudinary (${cloudName}) with signed API credentials.`,
          });
          return;
        }
        const errTxt = await pingResp.text().catch(() => '');
        res.json({
          ok: false,
          status: 'configuration_error',
          mode: 'signed',
          message: `Cloudinary verification failed (${pingResp.status}): ${errTxt.slice(0, 160)}`,
        });
        return;
      } catch (err) {
        res.json({
          ok: false,
          status: 'configuration_error',
          mode: 'signed',
          message: err instanceof Error ? err.message : 'Network error reaching Cloudinary API.',
        });
        return;
      }
    }

    if (uploadPreset) {
      res.json({
        ok: true,
        status: 'connected',
        mode: 'unsigned',
        message: `Cloudinary Cloud Name (${cloudName}) and Upload Preset (${uploadPreset}) are configured for unsigned uploads.`,
      });
      return;
    }

    res.json({
      ok: false,
      status: 'configuration_error',
      mode: 'none',
      message:
        'CLOUDINARY_CLOUD_NAME is set, but neither signed API credentials nor CLOUDINARY_UPLOAD_PRESET are configured.',
    });
  });

  // Server-side Cloudinary upload signature generator
  app.post('/api/cloudinary/sign', async (req: Request, res: Response) => {
    const portalSess = verifyPortalToken(req);
    const authUser = portalSess ? null : await verifyAuthenticatedUser(req);
    if (!portalSess && !authUser) {
      res.status(401).json({ error: 'Authentication required for signed uploads.' });
      return;
    }

    const eff = getEffectiveIntegrations();
    const cloudName = eff.cloudinaryCloudName || eff.viteCloudinaryCloudName;
    const apiKey = eff.cloudinaryApiKey;
    const apiSecret = eff.cloudinaryApiSecret;

    if (!cloudName || !apiKey || !apiSecret) {
      res.json({ signed: false });
      return;
    }

    const requestedFolder = typeof req.body?.folder === 'string' ? req.body.folder : 'school/banners';
    const folder = ALLOWED_CLOUDINARY_FOLDERS.has(requestedFolder)
      ? requestedFolder
      : 'school/banners';
    const timestamp = Math.floor(Date.now() / 1000);

    const paramsToSign = `folder=${folder}&timestamp=${timestamp}${apiSecret}`;
    const signature = crypto.createHash('sha1').update(paramsToSign).digest('hex');

    res.json({
      signed: true,
      cloudName,
      apiKey,
      timestamp,
      folder,
      signature,
    });
  });

  // Server-side Meta WhatsApp Business Cloud API dispatcher
  app.post('/api/whatsapp/dispatch', async (req: Request, res: Response) => {
    const portalSess = verifyPortalToken(req);
    const authUser = portalSess ? null : await verifyAuthenticatedUser(req);
    if (!portalSess && !authUser) {
      res.status(401).json({ error: 'Authentication required to dispatch notifications.' });
      return;
    }

    const eff = getEffectiveIntegrations();
    const token = eff.whatsappCloudToken;
    const phoneNumberId = eff.whatsappPhoneNumberId;
    const normalizedTo = normalizeWhatsappDigits(req.body?.to);
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 1000) : '';

    if (!normalizedTo || !message) {
      res.status(400).json({
        dispatched: false,
        status: 'Failed',
        errorReason: 'Invalid phone number (use full mobile number e.g. +88017XXXXXXXX) or empty message.',
      });
      return;
    }

    if (!token || !phoneNumberId) {
      res.json({
        dispatched: false,
        status: 'Pending',
        normalizedTo,
        errorReason:
          'Meta WhatsApp Cloud API credentials not configured; queued in delivery log.',
      });
      return;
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
            to: normalizedTo,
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
        res.json({
          dispatched: false,
          status: 'Failed',
          normalizedTo,
          errorReason: data.error?.message || `WhatsApp API HTTP ${response.status}`,
        });
        return;
      }

      res.json({
        dispatched: true,
        status: 'Sent',
        normalizedTo,
        messageId: data.messages?.[0]?.id || '',
      });
    } catch (err) {
      res.json({
        dispatched: false,
        status: 'Failed',
        normalizedTo,
        errorReason: err instanceof Error ? err.message : 'Network failure contacting WhatsApp API',
      });
    }
  });

  // Meta Facebook Messenger Webhook Verification (GET) & Incoming Message / PSID Auto-Connect (POST)
  app.get('/api/webhooks/messenger', (req: Request, res: Response) => {
    const mode = typeof req.query['hub.mode'] === 'string' ? req.query['hub.mode'] : '';
    const token = typeof req.query['hub.verify_token'] === 'string' ? req.query['hub.verify_token'] : '';
    const challenge = typeof req.query['hub.challenge'] === 'string' ? req.query['hub.challenge'] : '';
    const eff = getEffectiveIntegrations();
    const expectedToken = eff.messengerVerifyToken || '';
    if (!expectedToken) {
      res.status(403).type('text/plain').send('VERIFY_TOKEN is not configured');
      return;
    }
    if (
      mode === 'subscribe' &&
      timingSafeStrEqual(token, expectedToken) &&
      challenge.length > 0
    ) {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    res.status(403).type('text/plain').send('Forbidden');
  });

  app.post('/api/webhooks/messenger', async (req: Request, res: Response) => {
    const eff = getEffectiveIntegrations();
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody || JSON.stringify(req.body || {});
    const sigHeader = String(req.headers['x-hub-signature-256'] || '');
    if (eff.messengerAppSecret && !verifyServerMetaSignature(rawBody, sigHeader, eff.messengerAppSecret)) {
      res.status(403).type('text/plain').send('Invalid X-Hub-Signature-256');
      return;
    }

    const body = req.body as {
      object?: string;
      entry?: {
        messaging?: {
          sender?: { id?: string };
          timestamp?: number;
          referral?: { ref?: string };
          postback?: { referral?: { ref?: string }; payload?: string; mid?: string };
          message?: { text?: string; mid?: string; is_echo?: boolean };
        }[];
      }[];
    };

    if (body?.object !== 'page' && !Array.isArray(body?.entry)) {
      res.status(200).type('text/plain').send('EVENT_RECEIVED');
      return;
    }

    const snap = readPortalSnapshot();
    const pending = readPortalPending();
    const studentsArr = [...(snap.students || [])];
    const teachersArr = [...(snap.teachers || [])];
    const messengerIdsMap = { ...(snap.messengerIdsMap || {}) };
    let changed = false;

    const findMatch = (rawCandidate: string): { kind: 'student' | 'teacher'; index: number; id: string; code: string; name: string; guardianName: string } | null => {
      const cleaned = rawCandidate.trim();
      if (!cleaned) return null;
      const sanitizedTokens = cleaned
        .replace(/[\[\]"'():,;!?<>]/g, ' ')
        .split(/\s+/)
        .map((tok) => tok.trim().toLowerCase())
        .filter(Boolean);
      const firstToken = sanitizedTokens[0] || cleaned.toLowerCase();
      const candidates = Array.from(
        new Set([cleaned.toLowerCase(), firstToken, ...sanitizedTokens])
      );

      for (let i = 0; i < studentsArr.length; i += 1) {
        const s = studentsArr[i];
        const fields = [
          s.studentCode,
          s.id,
          s.admissionNo,
          s.portalUserId,
          s.parentPortalUserId,
        ]
          .map((v) => String(v || '').trim().toLowerCase())
          .filter(Boolean);
        if (
          candidates.some((c) => fields.includes(c)) ||
          fields.some((f) => f.length >= 3 && cleaned.toLowerCase().startsWith(`${f} `))
        ) {
          return {
            kind: 'student',
            index: i,
            id: String(s.id || ''),
            code: String(s.studentCode || s.id || ''),
            name: String(s.nameBn || s.nameEn || s.studentCode || 'Student'),
            guardianName: String(s.guardianNameBn || s.fatherNameBn || 'Guardian'),
          };
        }
      }

      for (let i = 0; i < teachersArr.length; i += 1) {
        const t = teachersArr[i];
        const fields = [t.teacherCode, t.id, t.portalUserId]
          .map((v) => String(v || '').trim().toLowerCase())
          .filter(Boolean);
        if (
          candidates.some((c) => fields.includes(c)) ||
          fields.some((f) => f.length >= 3 && cleaned.toLowerCase().startsWith(`${f} `))
        ) {
          return {
            kind: 'teacher',
            index: i,
            id: String(t.id || ''),
            code: String(t.teacherCode || t.id || ''),
            name: String(t.nameBn || t.nameEn || t.teacherCode || 'Teacher'),
            guardianName: String(t.nameBn || t.nameEn || 'Teacher'),
          };
        }
      }
      return null;
    };

    const nowIso = new Date().toISOString();
    for (const entry of body.entry || []) {
      for (const ev of entry.messaging || []) {
        if (ev.message?.is_echo) continue;
        const psid = String(ev.sender?.id || '').trim();
        if (!isValidNumericPsid(psid)) continue;

        const dedupKey = ev.message?.mid || ev.postback?.mid || `${psid}_${ev.timestamp || ''}_${ev.referral?.ref || ''}`;
        if (dedupKey && processedWebhookMids.has(dedupKey)) {
          continue;
        }
        if (dedupKey) {
          processedWebhookMids.add(dedupKey);
          if (processedWebhookMids.size > 500) {
            const first = processedWebhookMids.values().next().value;
            if (first) processedWebhookMids.delete(first);
          }
        }

        const refVal =
          ev.referral?.ref ||
          ev.postback?.referral?.ref ||
          ev.postback?.payload ||
          ev.message?.text ||
          '';

        const matched = findMatch(String(refVal || ''));
        const existingMapRec = serverGuardianMessengerMap.get(psid);
        const existingStuIds = Array.isArray(existingMapRec?.studentIds)
          ? (existingMapRec.studentIds as string[])
          : [];
        const existingStuNames = Array.isArray(existingMapRec?.studentNames)
          ? (existingMapRec.studentNames as string[])
          : [];

        serverGuardianMessengerMap.set(psid, {
          id: psid,
          psid,
          guardianName: matched?.guardianName || existingMapRec?.guardianName || 'Guardian',
          studentIds:
            matched?.kind === 'student'
              ? Array.from(new Set([...existingStuIds, matched.id]))
              : existingStuIds,
          studentNames:
            matched?.kind === 'student'
              ? Array.from(new Set([...existingStuNames, matched.name]))
              : existingStuNames,
          teacherId: matched?.kind === 'teacher' ? matched.id : existingMapRec?.teacherId || '',
          consent: true,
          status: 'active',
          lastInteractionAt: nowIso,
          lastMessagePreview: String(refVal || '').slice(0, 200),
          updatedAt: nowIso,
        });
        serverMessengerMetaState = {
          ...serverMessengerMetaState,
          webhookVerified: true,
          lastWebhookEventAt: nowIso,
        };

        pushServerMessengerLog({
          studentId: matched?.kind === 'student' ? matched.id : '',
          studentCode: matched?.code || '',
          studentName: matched?.name || '',
          guardianName: matched?.guardianName || String(existingMapRec?.guardianName || ''),
          psid,
          moduleType: matched ? 'Auto Connect' : 'Inbound Message',
          subject: matched ? 'Messenger Linked' : 'Guardian Interaction',
          messageText: String(refVal || '[Webhook Event]'),
          direction: 'inbound',
          status: 'Sent',
          createdAt: nowIso,
        });

        if (matched && matched.id) {
          messengerIdsMap[matched.id] = psid;
          if (matched.kind === 'student') {
            messengerIdsMap[`parent_${matched.id}`] = psid;
            studentsArr[matched.index] = {
              ...studentsArr[matched.index],
              guardianMessengerId: psid,
            };
            pending.push({
              id: `pmsg_stu_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              kind: 'student_messenger_update',
              docId: matched.id,
              payload: { guardianMessengerId: psid },
              createdAt: nowIso,
            });
          } else {
            teachersArr[matched.index] = {
              ...teachersArr[matched.index],
              messengerId: psid,
            };
            pending.push({
              id: `pmsg_tch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              kind: 'teacher_messenger_update',
              docId: matched.id,
              payload: { messengerId: psid },
              createdAt: nowIso,
            });
          }
          changed = true;
          await dispatchMessengerDetailed({
            psid,
            messageText: `ধন্যবাদ! ${matched.name}-এর সাথে আপনার Facebook Messenger সফলভাবে সংযুক্ত হয়েছে। এখন থেকে স্কুলের সকল গুরুত্বপূর্ণ বার্তা এখানে পাবেন।`,
            moduleType: 'Auto Connect',
            subject: 'Confirmation Reply',
            studentId: matched.kind === 'student' ? matched.id : '',
            studentCode: matched.code,
            studentName: matched.name,
            bypassPolicy: true,
          });
        } else if (ev.message?.text) {
          await dispatchMessengerDetailed({
            psid,
            messageText:
              'স্কুল নোটিফিকেশন চালু করতে অনুগ্রহ করে আপনার পোর্টালে থাকা "Facebook Messenger এ মেসেজ পেতে Connect করুন" বাটনে ক্লিক করুন অথবা আপনার আইডি ও নাম (যেমন: ST-101 Rahim) লিখুন।',
            moduleType: 'Auto Connect',
            subject: 'Onboarding Help',
            bypassPolicy: true,
          });
        }
      }
    }

    if (changed) {
      writePortalPending(pending);
      writePortalSnapshot({
        ...snap,
        students: studentsArr,
        teachers: teachersArr,
        messengerIdsMap,
      });
    }
    res.status(200).type('text/plain').send('EVENT_RECEIVED');
  });

  // Protected Meta Messenger Management Endpoints (Dev/Express Parity with Cloudflare Pages Functions)
  app.get('/api/messenger/status', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, []);
    if (!actor || !STAFF_ROLES.has(actor.role)) {
      res.status(actor ? 403 : 401).json({ error: 'Staff or Admin authorization required.' });
      return;
    }
    const eff = getEffectiveIntegrations();
    const snap = readPortalSnapshot();
    const origin = `${req.protocol}://${req.get('host')}`;
    let pageName = serverMessengerMetaState.pageName || '';
    let pageId = eff.messengerPageId || serverMessengerMetaState.pageId || '';
    let pageUsername = String(snap.settings?.messengerPageUsername || serverMessengerMetaState.pageUsername || '');
    let apiConnected = false;
    let lastError = serverMessengerMetaState.lastError || '';

    if (eff.messengerPageAccessToken) {
      try {
        const target = eff.messengerPageId ? encodeURIComponent(eff.messengerPageId) : 'me';
        const gResp = await fetch(
          `https://graph.facebook.com/${SERVER_META_GRAPH_VERSION}/${target}?fields=id,name,username&access_token=${encodeURIComponent(
            eff.messengerPageAccessToken
          )}`
        );
        const gJson = (await gResp.json().catch(() => ({}))) as {
          id?: string;
          name?: string;
          username?: string;
          error?: { message?: string };
        };
        if (gResp.ok && !gJson.error) {
          apiConnected = true;
          pageId = String(gJson.id || pageId);
          pageName = String(gJson.name || pageName);
          pageUsername = String(gJson.username || pageUsername);
        } else {
          lastError = gJson.error?.message || `Graph API HTTP ${gResp.status}`;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Network error';
      }
    } else if (!lastError) {
      lastError = 'PAGE_ACCESS_TOKEN not configured';
    }

    res.json({
      ok: true,
      apiConnected,
      pageId,
      pageName,
      pageUsername,
      callbackUrl: `${origin}/api/webhooks/messenger`,
      hasVerifyToken: Boolean(eff.messengerVerifyToken),
      hasPageAccessToken: Boolean(eff.messengerPageAccessToken),
      hasAppSecret: Boolean(eff.messengerAppSecret),
      hasServiceAccount: Boolean(
        readEnvStr('FIREBASE_SERVICE_ACCOUNT_JSON') ||
          (readEnvStr('FIREBASE_CLIENT_EMAIL') && readEnvStr('FIREBASE_PRIVATE_KEY'))
      ),
      webhookVerified: Boolean(serverMessengerMetaState.webhookVerified || serverMessengerMetaState.lastWebhookEventAt),
      lastWebhookEventAt: serverMessengerMetaState.lastWebhookEventAt || null,
      lastSuccessfulSendAt: serverMessengerMetaState.lastSuccessfulSendAt || null,
      lastError,
    });
  });

  app.get('/api/messenger/history', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, []);
    if (!actor || !STAFF_ROLES.has(actor.role)) {
      res.status(actor ? 403 : 401).json({ error: 'Staff or Admin authorization required.' });
      return;
    }
    res.json({ ok: true, logs: serverMessengerLogs });
  });

  app.get('/api/messenger/mappings', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, []);
    if (!actor || !STAFF_ROLES.has(actor.role)) {
      res.status(actor ? 403 : 401).json({ error: 'Staff or Admin authorization required.' });
      return;
    }
    res.json({ ok: true, mappings: Array.from(serverGuardianMessengerMap.values()) });
  });

  app.post('/api/messenger/test-connection', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['settings_manage', 'system_settings']);
    if (!actor) {
      res.status(403).json({ error: 'Admin authorization required.' });
      return;
    }
    const eff = getEffectiveIntegrations();
    if (!eff.messengerPageAccessToken) {
      res.json({
        ok: false,
        connected: false,
        pageId: eff.messengerPageId || '',
        pageName: '',
        error: 'PAGE_ACCESS_TOKEN is not configured.',
        hasVerifyToken: Boolean(eff.messengerVerifyToken),
        hasAppSecret: Boolean(eff.messengerAppSecret),
      });
      return;
    }
    const target = eff.messengerPageId ? encodeURIComponent(eff.messengerPageId) : 'me';
    try {
      const gResp = await fetch(
        `https://graph.facebook.com/${SERVER_META_GRAPH_VERSION}/${target}?fields=id,name,username&access_token=${encodeURIComponent(
          eff.messengerPageAccessToken
        )}`
      );
      const gJson = (await gResp.json().catch(() => ({}))) as {
        id?: string;
        name?: string;
        username?: string;
        error?: { code?: number; message?: string };
      };
      if (!gResp.ok || gJson.error) {
        const errMsg = gJson.error?.message || `Graph API HTTP ${gResp.status}`;
        serverMessengerMetaState = { ...serverMessengerMetaState, lastError: errMsg };
        res.json({ ok: false, connected: false, error: errMsg, errorCode: gJson.error?.code });
        return;
      }
      serverMessengerMetaState = {
        ...serverMessengerMetaState,
        pageId: String(gJson.id || eff.messengerPageId || ''),
        pageName: String(gJson.name || ''),
        pageUsername: String(gJson.username || ''),
        lastError: '',
      };
      res.json({
        ok: true,
        connected: true,
        pageId: serverMessengerMetaState.pageId,
        pageName: serverMessengerMetaState.pageName,
        pageUsername: serverMessengerMetaState.pageUsername,
        hasVerifyToken: Boolean(eff.messengerVerifyToken),
        hasAppSecret: Boolean(eff.messengerAppSecret),
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Network error';
      res.json({ ok: false, connected: false, error: errMsg });
    }
  });

  app.post('/api/messenger/test-message', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['settings_manage', 'system_settings']);
    if (!actor) {
      res.status(403).json({ error: 'Admin authorization required.' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const psid = typeof body.psid === 'string' ? body.psid.trim() : '';
    const messageText =
      typeof body.messageText === 'string' && body.messageText.trim()
        ? body.messageText.trim()
        : 'এটি আপনার স্কুল ম্যানেজমেন্ট সফটওয়্যারের Facebook Messenger API টেস্ট মেসেজ।';
    const result = await dispatchMessengerDetailed({
      psid,
      messageText,
      moduleType: 'Admin Test',
      subject: 'Test Message',
      studentId: typeof body.studentId === 'string' ? body.studentId : '',
      studentCode: typeof body.studentCode === 'string' ? body.studentCode : '',
      studentName: typeof body.studentName === 'string' ? body.studentName : '',
      sentByName: actor.displayName,
      sentByRole: actor.role,
      explicitTag: typeof body.tag === 'string' ? body.tag : '',
      bypassPolicy: body.bypassPolicy !== false,
    });
    res.json(result);
  });

  app.post('/api/messenger/send', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, []);
    if (!actor || !STAFF_ROLES.has(actor.role)) {
      res.status(actor ? 403 : 401).json({ error: 'Staff or Admin authorization required.' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const psid = typeof body.psid === 'string' ? body.psid.trim() : '';
    const messageText = typeof body.messageText === 'string' ? body.messageText.trim() : '';
    const result = await dispatchMessengerDetailed({
      psid,
      messageText,
      moduleType: typeof body.moduleType === 'string' ? body.moduleType : 'Direct Message',
      subject: typeof body.subject === 'string' ? body.subject : '',
      studentId: typeof body.studentId === 'string' ? body.studentId : '',
      studentCode: typeof body.studentCode === 'string' ? body.studentCode : '',
      studentName: typeof body.studentName === 'string' ? body.studentName : '',
      guardianName: typeof body.guardianName === 'string' ? body.guardianName : '',
      sentByName: typeof body.sentByName === 'string' ? body.sentByName : actor.displayName,
      sentByRole: typeof body.sentByRole === 'string' ? body.sentByRole : actor.role,
      explicitTag: typeof body.tag === 'string' ? body.tag : '',
      bypassPolicy: body.bypassPolicy === true && ['super_admin', 'school_admin', 'head_teacher'].includes(actor.role),
    });
    res.json(result);
  });

  app.post('/api/messenger/link', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['settings_manage', 'system_settings']);
    if (!actor) {
      res.status(403).json({ error: 'Admin authorization required.' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const psid = typeof body.psid === 'string' ? body.psid.trim() : '';
    if (!isValidNumericPsid(psid)) {
      res.status(400).json({ error: 'Valid numeric Facebook PSID is required.' });
      return;
    }
    const snap = readPortalSnapshot();
    const pending = readPortalPending();
    const studentsArr = [...(snap.students || [])];
    const messengerIdsMap = { ...(snap.messengerIdsMap || {}) };
    const existing = serverGuardianMessengerMap.get(psid);
    const studentIds = Array.isArray(body.studentIds)
      ? Array.from(new Set((body.studentIds as unknown[]).map((v) => String(v || '').trim()).filter(Boolean)))
      : Array.isArray(existing?.studentIds)
        ? (existing.studentIds as string[])
        : [];
    const studentNames = Array.isArray(body.studentNames)
      ? Array.from(new Set((body.studentNames as unknown[]).map((v) => String(v || '').trim()).filter(Boolean)))
      : Array.isArray(existing?.studentNames)
        ? (existing.studentNames as string[])
        : [];
    const status = ['active', 'disconnected', 'blocked'].includes(String(body.status || ''))
      ? String(body.status)
      : String(existing?.status || 'active');
    const nowIso = new Date().toISOString();
    const nextDoc = {
      id: psid,
      psid,
      guardianName: String(body.guardianName || existing?.guardianName || 'Guardian').slice(0, 160),
      studentIds,
      studentNames,
      consent: body.consent !== undefined ? Boolean(body.consent) : existing?.consent !== false,
      status,
      lastInteractionAt: String(existing?.lastInteractionAt || nowIso),
      linkedSource: 'admin_manual',
      updatedAt: nowIso,
    };
    serverGuardianMessengerMap.set(psid, nextDoc);

    studentIds.forEach((sid) => {
      const nextVal = status === 'active' ? psid : '';
      messengerIdsMap[sid] = nextVal;
      messengerIdsMap[`parent_${sid}`] = nextVal;
      const idx = studentsArr.findIndex((s) => String(s.id || '') === sid);
      if (idx >= 0) {
        studentsArr[idx] = { ...studentsArr[idx], guardianMessengerId: nextVal };
        pending.push({
          id: `pmsg_link_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'student_messenger_update',
          docId: sid,
          payload: { guardianMessengerId: nextVal },
          createdAt: nowIso,
        });
      }
    });
    writePortalPending(pending);
    writePortalSnapshot({ ...snap, students: studentsArr, messengerIdsMap });
    res.json({ ok: true, mapping: nextDoc });
  });


  // Check live Messenger & Push connection status for a student, teacher, or active portal user
  app.get('/api/portal/messenger-status', async (req: Request, res: Response) => {
    const portalSess = verifyPortalToken(req);
    const fbUser = portalSess ? null : await verifyAuthenticatedUser(req);
    if (!portalSess && !fbUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const snap = readPortalSnapshot();
    const reqStuId = typeof req.query?.studentId === 'string' ? req.query.studentId.trim() : '';
    const reqTchId = typeof req.query?.teacherId === 'string' ? req.query.teacherId.trim() : '';
    const actorRecordId = portalSess?.recordId || fbUser?.uid || '';

    let messengerId = '';
    let pushCount = 0;

    if (reqStuId) {
      const stu = (snap.students || []).find((s) => String(s.id || '') === reqStuId);
      messengerId = String(
        stu?.guardianMessengerId ||
          snap.messengerIdsMap?.[reqStuId] ||
          snap.messengerIdsMap?.[`parent_${reqStuId}`] ||
          ''
      ).trim();
      const pts = new Set<string>([
        ...((Array.isArray(stu?.pushTokens) ? stu.pushTokens : []) as string[]),
        ...(snap.pushTokensMap?.[reqStuId] || []),
        ...(snap.pushTokensMap?.[`parent_${reqStuId}`] || []),
      ]);
      pushCount = pts.size;
    } else if (reqTchId) {
      const tch = (snap.teachers || []).find((t) => String(t.id || '') === reqTchId);
      messengerId = String(tch?.messengerId || snap.messengerIdsMap?.[reqTchId] || '').trim();
      const pts = new Set<string>([
        ...((Array.isArray(tch?.pushTokens) ? tch.pushTokens : []) as string[]),
        ...(snap.pushTokensMap?.[reqTchId] || []),
      ]);
      pushCount = pts.size;
    } else if (actorRecordId) {
      messengerId = String(snap.messengerIdsMap?.[actorRecordId] || '').trim();
      pushCount = (snap.pushTokensMap?.[actorRecordId] || []).length;
    }

    res.json({
      connected: Boolean(messengerId),
      messengerId: messengerId ? 'linked' : '',
      pushConnected: pushCount > 0,
      pageUsername: String(snap.settings?.messengerPageUsername || ''),
    });
  });

  // Register Browser Web Push subscription or FCM token for current logged-in user (Portal OR Firebase Auth)
  app.post('/api/portal/push-token', async (req: Request, res: Response) => {
    const portalSess = verifyPortalToken(req);
    const fbUser = portalSess ? null : await verifyAuthenticatedUser(req);
    if (!portalSess && !fbUser) {
      res.status(401).json({ error: 'Authentication required to register push notifications.' });
      return;
    }

    const action = req.body?.action === 'remove' ? 'remove' : 'register';
    const incomingTokens = Array.isArray(req.body?.tokens)
      ? (req.body.tokens as unknown[])
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0 && t.trim().length <= 1500)
          .map((t) => t.trim())
          .slice(0, 8)
      : typeof req.body?.token === 'string' && req.body.token.trim()
        ? [req.body.token.trim().slice(0, 1500)]
        : [];

    if (incomingTokens.length === 0) {
      res.status(400).json({ error: 'At least one valid push token or subscription is required.' });
      return;
    }

    const snap = readPortalSnapshot();
    if (action === 'remove') {
      const cleaned = pruneNodeTokensFromSnap(snap, incomingTokens);
      writePortalSnapshot(cleaned as PortalSnapshot);
      res.json({ ok: true, removed: incomingTokens.length });
      return;
    }

    const pending = readPortalPending();
    const studentsArr = [...(snap.students || [])];
    const teachersArr = [...(snap.teachers || [])];
    const pushTokensMap = { ...(snap.pushTokensMap || {}) };
    const deviceTokens = [...(snap.deviceTokens || [])];

    const targetIds = new Set<string>();
    const reqStuId = typeof req.body?.studentId === 'string' ? req.body.studentId.trim() : '';
    const reqTchId = typeof req.body?.teacherId === 'string' ? req.body.teacherId.trim() : '';
    if (reqStuId) targetIds.add(reqStuId);
    if (reqTchId) targetIds.add(reqTchId);
    if (portalSess) {
      targetIds.add(portalSess.uid);
      targetIds.add(portalSess.recordId);
      (portalSess.linkedStudentIds || []).forEach((sid) => targetIds.add(sid));
    }
    if (fbUser) {
      targetIds.add(fbUser.uid);
      studentsArr.forEach((s) => {
        if (s.ownerUid === fbUser.uid || s.parentUid === fbUser.uid) {
          if (s.id) targetIds.add(String(s.id));
        }
      });
      teachersArr.forEach((t) => {
        if (t.ownerUid === fbUser.uid && t.id) {
          targetIds.add(String(t.id));
        }
      });
    }

    const mergeTokens = (existing: unknown) => {
      const arr = Array.isArray(existing) ? existing.map((v) => String(v || '')) : [];
      return Array.from(new Set([...incomingTokens, ...arr].filter(Boolean))).slice(0, 12);
    };

    targetIds.forEach((tid) => {
      if (!tid) return;
      pushTokensMap[tid] = mergeTokens(pushTokensMap[tid]);
      const sIdx = studentsArr.findIndex((s) => String(s.id || '') === tid);
      if (sIdx >= 0) {
        const nextTokens = mergeTokens(studentsArr[sIdx].pushTokens);
        studentsArr[sIdx] = { ...studentsArr[sIdx], pushTokens: nextTokens };
        if (portalSess) {
          pending.push({
            id: `ppush_stu_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: 'student_push_update',
            docId: tid,
            payload: { pushTokens: nextTokens },
            createdAt: new Date().toISOString(),
          });
        }
      }
      const tIdx = teachersArr.findIndex((t) => String(t.id || '') === tid);
      if (tIdx >= 0) {
        const nextTokens = mergeTokens(teachersArr[tIdx].pushTokens);
        teachersArr[tIdx] = { ...teachersArr[tIdx], pushTokens: nextTokens };
        if (portalSess) {
          pending.push({
            id: `ppush_tch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: 'teacher_push_update',
            docId: tid,
            payload: { pushTokens: nextTokens },
            createdAt: new Date().toISOString(),
          });
        }
      }
    });

    const ownerUid = portalSess?.uid || fbUser?.uid || '';
    const nowIso = new Date().toISOString();
    for (const tok of incomingTokens) {
      const dtId = `dt_${ownerUid}_${tok.slice(-16)}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      const rec = {
        id: dtId,
        uid: ownerUid,
        recordId: portalSess?.recordId || '',
        role: portalSess?.role || 'user',
        token: tok,
        platform: req.body?.platform === 'android' || req.body?.platform === 'ios' ? req.body.platform : 'web',
        tokenType: tok.startsWith('{') ? 'webpush_vapid' : 'fcm_v1',
        active: true,
        updatedAt: nowIso,
      };
      const idx = deviceTokens.findIndex((d) => d.id === dtId || d.token === tok);
      if (idx >= 0) deviceTokens[idx] = rec;
      else deviceTokens.unshift(rec);
      try {
        const fsAuth = await resolveFirestoreAuth(buildNodeRuntimeEnv(), fbUser?.idToken || '');
        if (fsAuth) await fsSetDoc(fsAuth, 'device_tokens', dtId, rec);
      } catch {
        // non-fatal
      }
    }

    writePortalSnapshot({
      ...snap,
      students: studentsArr,
      teachers: teachersArr,
      pushTokensMap,
      deviceTokens: deviceTokens.slice(0, 500),
    });
    if (portalSess) writePortalPending(pending);
    res.json({ ok: true, targetCount: targetIds.size });
  });

  // Multi-channel Simultaneous Notification Dispatch (WhatsApp + Facebook Messenger + Web Push)
  app.post('/api/notifications/dispatch', async (req: Request, res: Response) => {
    const portalSess = verifyPortalToken(req);
    const fbUser = portalSess ? null : await verifyAuthenticatedUser(req);
    if (!portalSess && !fbUser) {
      res.status(401).json({ error: 'Authentication required to dispatch notifications.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const messageBn = typeof body.messageBn === 'string' ? body.messageBn.trim().slice(0, 1500) : '';
    if (!messageBn) {
      res.status(400).json({ error: 'Message content is required.' });
      return;
    }

    const snap = readPortalSnapshot();
    const settingsObj = snap.settings || {};
    const wantWhatsapp =
      body.skipWhatsapp !== true &&
      (body.whatsappEnabled !== undefined ? Boolean(body.whatsappEnabled) : Boolean(settingsObj.whatsappEnabled));
    const wantMessenger =
      body.messengerEnabled !== undefined ? Boolean(body.messengerEnabled) : Boolean(settingsObj.messengerEnabled);
    const wantPush =
      body.pushEnabled !== undefined ? Boolean(body.pushEnabled) : Boolean(settingsObj.pushEnabled);

    const targetType = String(body.targetType || 'student');
    const titleBn =
      typeof body.titleBn === 'string' && body.titleBn.trim()
        ? body.titleBn.trim()
        : String(settingsObj.nameBn || 'স্কুল অ্যালার্ট');
    const moduleType =
      typeof body.moduleType === 'string' && body.moduleType.trim()
        ? body.moduleType.trim().slice(0, 80)
        : titleBn;
    const subjectText =
      typeof body.subject === 'string' && body.subject.trim()
        ? body.subject.trim().slice(0, 120)
        : titleBn;
    const explicitTag =
      typeof body.tag === 'string' && body.tag.trim() ? body.tag.trim().slice(0, 80) : undefined;
    const actorName =
      (typeof body.sentByName === 'string' && body.sentByName.trim()) ||
      portalSess?.displayName ||
      fbUser?.email ||
      'School Staff';
    const actorRole =
      (typeof body.sentByRole === 'string' && body.sentByRole.trim()) ||
      portalSess?.role ||
      'staff';

    let whatsappStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = 'None';
    let messengerStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = 'None';
    let pushStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = 'None';

    if (targetType === 'student' && typeof body.studentId === 'string' && body.studentId.trim()) {
      const targetStuId = body.studentId.trim();
      const target = collectStudentNotificationTargets(snap, targetStuId);
      const stuObj = (snap.students || []).find((s) => String(s.id || '') === targetStuId);
      const resolvedPsid =
        typeof body.psid === 'string' && /^\d{5,30}$/.test(body.psid.trim())
          ? body.psid.trim()
          : target.messengerId;
      const resChannels = await dispatchAllEnabledChannels({
        snap,
        phone: typeof body.recipientPhone === 'string' && body.recipientPhone.trim() ? body.recipientPhone : target.phone,
        messengerId: resolvedPsid,
        pushTokens: target.pushTokens,
        title: titleBn,
        messageBn,
        wantWhatsapp,
        wantMessenger,
        wantPush,
        studentId: targetStuId,
        studentCode:
          (typeof body.studentCode === 'string' && body.studentCode.trim()) ||
          String(stuObj?.studentCode || ''),
        studentName:
          (typeof body.studentName === 'string' && body.studentName.trim()) || target.name,
        guardianName:
          (typeof body.guardianName === 'string' && body.guardianName.trim()) ||
          String(stuObj?.guardianNameBn || stuObj?.guardianNameEn || ''),
        moduleType,
        subject: subjectText,
        sentByName: actorName,
        sentByRole: actorRole,
        explicitTag,
      });
      whatsappStatus = resChannels.whatsappStatus;
      messengerStatus = resChannels.messengerStatus;
      pushStatus = resChannels.pushStatus;
    } else if (targetType === 'teacher' && typeof body.teacherId === 'string' && body.teacherId.trim()) {
      const target = collectTeacherNotificationTargets(snap, body.teacherId.trim());
      const resChannels = await dispatchAllEnabledChannels({
        snap,
        phone: typeof body.recipientPhone === 'string' && body.recipientPhone.trim() ? body.recipientPhone : target.phone,
        messengerId: target.messengerId,
        pushTokens: target.pushTokens,
        title: titleBn,
        messageBn,
        wantWhatsapp,
        wantMessenger,
        wantPush,
        studentName: target.name,
        moduleType,
        subject: subjectText,
        sentByName: actorName,
        sentByRole: actorRole,
        explicitTag,
      });
      whatsappStatus = resChannels.whatsappStatus;
      messengerStatus = resChannels.messengerStatus;
      pushStatus = resChannels.pushStatus;
    } else if (targetType === 'head_teacher') {
      const headTeachers = (snap.teachers || []).filter(
        (t) =>
          t.roleType === 'head_teacher' ||
          /head|principal|প্রধান/i.test(`${String(t.designationEn || '')} ${String(t.designationBn || '')}`)
      );
      const phone = String(body.recipientPhone || body.headTeacherPhone || settingsObj.headTeacherPhone || headTeachers[0]?.phone || '');
      const messengerId = headTeachers.map((h) => String(h.messengerId || snap.messengerIdsMap?.[String(h.id || '')] || '')).find(Boolean) || '';
      const pushTokens = headTeachers.flatMap((h) => [
        ...((Array.isArray(h.pushTokens) ? h.pushTokens : []) as string[]),
        ...(snap.pushTokensMap?.[String(h.id || '')] || []),
      ]);
      const resChannels = await dispatchAllEnabledChannels({
        snap,
        phone,
        messengerId,
        pushTokens,
        title: titleBn,
        messageBn,
        wantWhatsapp,
        wantMessenger,
        wantPush,
        studentName: String(headTeachers[0]?.nameBn || headTeachers[0]?.nameEn || 'Head Teacher'),
        moduleType,
        subject: subjectText,
        sentByName: actorName,
        sentByRole: actorRole,
        explicitTag,
      });
      whatsappStatus = resChannels.whatsappStatus;
      messengerStatus = resChannels.messengerStatus;
      pushStatus = resChannels.pushStatus;
    } else if (targetType === 'broadcast' || targetType === 'all_students' || targetType === 'all_staff') {
      const audience = String(body.audience || 'All');
      const targetClass = typeof body.targetClass === 'string' ? body.targetClass.trim() : '';
      const pushSet = new Set<string>();
      const psidTargets = new Map<
        string,
        { studentId?: string; studentCode?: string; studentName?: string; guardianName?: string }
      >();

      const includeTeachers = targetType === 'all_staff' || audience === 'All' || audience === 'Teachers';
      const includeStudents = targetType === 'all_students' || audience === 'All' || audience === 'Students' || audience === 'Guardians';

      if (includeTeachers) {
        (snap.teachers || []).forEach((t) => {
          const tid = String(t.id || '');
          const psid = String(t.messengerId || snap.messengerIdsMap?.[tid] || '').trim();
          if (psid && !psidTargets.has(psid)) {
            psidTargets.set(psid, {
              studentName: String(t.nameBn || t.nameEn || 'Teacher'),
              studentCode: String(t.teacherCode || ''),
            });
          }
          ((Array.isArray(t.pushTokens) ? t.pushTokens : []) as string[]).forEach((tk) => tk && pushSet.add(tk));
          (snap.pushTokensMap?.[tid] || []).forEach((tk) => tk && pushSet.add(tk));
        });
      }
      if (includeStudents) {
        (snap.students || []).forEach((s) => {
          if (s.status === 'Transferred') return;
          if (targetClass && String(s.className || '') !== targetClass) return;
          const sid = String(s.id || '');
          const psid = String(s.guardianMessengerId || snap.messengerIdsMap?.[sid] || snap.messengerIdsMap?.[`parent_${sid}`] || '').trim();
          if (psid && !psidTargets.has(psid)) {
            psidTargets.set(psid, {
              studentId: sid,
              studentCode: String(s.studentCode || ''),
              studentName: String(s.nameBn || s.nameEn || 'Student'),
              guardianName: String(s.guardianNameBn || s.guardianNameEn || ''),
            });
          }
          ((Array.isArray(s.pushTokens) ? s.pushTokens : []) as string[]).forEach((tk) => tk && pushSet.add(tk));
          (snap.pushTokensMap?.[sid] || []).forEach((tk) => tk && pushSet.add(tk));
        });
      }

      if (wantPush && pushSet.size > 0) {
        pushStatus = await dispatchPushToTokens(Array.from(pushSet), titleBn, messageBn);
      }
      if (wantMessenger && psidTargets.size > 0) {
        let anyMsgSent = false;
        for (const [psid, meta] of Array.from(psidTargets.entries()).slice(0, 60)) {
          const stRes = await dispatchMessengerDetailed({
            psid,
            messageText: messageBn,
            studentId: meta.studentId,
            studentCode: meta.studentCode,
            studentName: meta.studentName,
            guardianName: meta.guardianName,
            moduleType,
            subject: subjectText,
            sentByName: actorName,
            sentByRole: actorRole,
            explicitTag,
          });
          if (stRes.status === 'Sent') anyMsgSent = true;
          else if (messengerStatus === 'None') messengerStatus = stRes.status === 'Skipped' ? 'Failed' : stRes.status;
        }
        if (anyMsgSent) messengerStatus = 'Sent';
      }
    }

    res.json({
      ok: true,
      whatsappSent: whatsappStatus === 'Sent',
      messengerSent: messengerStatus === 'Sent',
      pushSent: pushStatus === 'Sent',
      whatsappStatus,
      messengerStatus,
      pushStatus,
    });
  });

  // Super Admin: Finance Account Purge Password Status / Setup / Verification
  app.get('/api/admin/finance-password/status', async (req: Request, res: Response) => {
    const admin = await verifySuperAdmin(req);
    if (!admin) {
      res.status(403).json({ error: 'Super Admin authorization required.' });
      return;
    }
    const envPass = process.env.SUPER_ADMIN_FINANCE_PASSWORD?.trim();
    if (envPass) {
      res.json({ configured: true, source: 'env' });
      return;
    }
    const stored = readSuperAdminFinanceRecord();
    if (stored) {
      res.json({ configured: true, source: 'stored', updatedAt: stored.updatedAt });
      return;
    }
    res.json({ configured: false, source: 'unset' });
  });

  app.post('/api/admin/finance-password/setup', async (req: Request, res: Response) => {
    const admin = await verifySuperAdmin(req);
    if (!admin) {
      res.status(403).json({ error: 'Super Admin authorization required.' });
      return;
    }
    if (process.env.SUPER_ADMIN_FINANCE_PASSWORD?.trim()) {
      res.status(400).json({ error: 'Finance password is managed by server environment variable.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword.trim() : '';
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword.trim() : '';
    if (newPassword.length < 6 || newPassword.length > 128) {
      res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
      return;
    }

    const existing = readSuperAdminFinanceRecord();
    const rateKey = `finsetup:${admin.uid}:${req.ip || 'local'}`;
    if (existing) {
      if (isLoginRateLimited(rateKey)) {
        res.status(429).json({ error: 'Too many attempts. Please wait 10 minutes.' });
        return;
      }
      if (!currentPassword || !(await verifyPortalPassword(currentPassword, existing.salt, existing.passwordHash))) {
        recordFailedLoginAttempt(rateKey);
        res.status(401).json({ error: 'Current finance password is incorrect.' });
        return;
      }
      clearFailedLoginAttempts(rateKey);
    }

    const { salt, hash } = await hashPortalPassword(newPassword);
    writeSuperAdminFinanceRecord({
      salt,
      passwordHash: hash,
      updatedAt: new Date().toISOString(),
      updatedBy: admin.email,
    });
    res.json({ ok: true, configured: true, source: 'stored' });
  });

  app.post('/api/admin/finance-password/verify', async (req: Request, res: Response) => {
    const admin = await verifySuperAdmin(req);
    if (!admin) {
      res.status(403).json({ error: 'Super Admin authorization required.' });
      return;
    }
    const rateKey = `finverify:${admin.uid}:${req.ip || 'local'}`;
    if (isLoginRateLimited(rateKey)) {
      res.status(429).json({ error: 'Too many failed password attempts. Please wait 10 minutes.' });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    if (!password) {
      res.status(400).json({ error: 'Password is required.' });
      return;
    }

    const envPass = process.env.SUPER_ADMIN_FINANCE_PASSWORD?.trim();
    if (envPass) {
      const a = crypto.createHash('sha256').update(password).digest();
      const b = crypto.createHash('sha256').update(envPass).digest();
      if (!crypto.timingSafeEqual(a, b)) {
        recordFailedLoginAttempt(rateKey);
        res.status(401).json({ error: 'Incorrect Super Admin finance password.' });
        return;
      }
      clearFailedLoginAttempts(rateKey);
      res.json({ ok: true, verified: true });
      return;
    }

    const stored = readSuperAdminFinanceRecord();
    if (!stored) {
      res.status(400).json({
        error: 'Super Admin finance password is not configured yet.',
        code: 'UNCONFIGURED',
      });
      return;
    }

    const valid = await verifyPortalPassword(password, stored.salt, stored.passwordHash);
    if (!valid) {
      recordFailedLoginAttempt(rateKey);
      res.status(401).json({ error: 'Incorrect Super Admin finance password.' });
      return;
    }
    clearFailedLoginAttempts(rateKey);
    res.json({ ok: true, verified: true });
  });

  // Staff/Admin: Manage Portal Login Credentials across all school roles (salted scrypt hashed on server)
  app.get('/api/admin/portal-credentials', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, [
      'teachers_manage',
      'students_admission',
      'settings_manage',
      'system_settings',
    ]);
    if (!actor) {
      res.status(403).json({ error: 'Staff or Admin authorization required.' });
      return;
    }
    const creds = readPortalCredentials();
    const items = Object.values(creds).map((c) => ({
      userId: c.userId,
      role: c.role,
      recordId: c.recordId,
      linkedStudentIds: c.linkedStudentIds || [],
      displayName: c.displayName,
      updatedAt: c.updatedAt,
    }));
    res.json({ items });
  });

  app.post('/api/admin/portal-credentials', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, [
      'teachers_manage',
      'students_admission',
      'system_settings',
    ]);
    if (!actor) {
      res.status(403).json({ error: 'Staff or Admin authorization required.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const rawUserId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const recordId = typeof body.recordId === 'string' ? body.recordId.trim() : '';
    const requestedRole = typeof body.role === 'string' ? body.role.trim() : 'student';
    const role: PortalRole = VALID_PORTAL_ROLES.has(requestedRole as PortalRole)
      ? (requestedRole as PortalRole)
      : 'student';
    if (role === 'super_admin' && actor.role !== 'super_admin') {
      res.status(403).json({ error: 'Only Super Admin can assign Super Admin credentials.' });
      return;
    }
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 160) : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const remove = body.remove === true;
    const linkedStudentIds = Array.isArray(body.linkedStudentIds)
      ? (body.linkedStudentIds as unknown[])
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim().slice(0, 128))
          .slice(0, 20)
      : undefined;

    if (!rawUserId || !recordId || rawUserId.length < 3 || rawUserId.length > 80) {
      res.status(400).json({ error: 'Valid User ID (3-80 characters) and recordId are required.' });
      return;
    }

    const normalizedKey = rawUserId.toLowerCase();
    const creds = readPortalCredentials();

    if (remove) {
      if (creds[normalizedKey]?.recordId === recordId) {
        delete creds[normalizedKey];
        writePortalCredentials(creds);
      }
      res.json({ ok: true });
      return;
    }

    const existingForKey = creds[normalizedKey];
    if (existingForKey && existingForKey.recordId !== recordId) {
      res.status(409).json({ error: 'This User ID is already assigned to another record.' });
      return;
    }

    // Remove previous old userId for the same recordId if renamed
    for (const [k, v] of Object.entries(creds)) {
      if (v.recordId === recordId && v.role === role && k !== normalizedKey) {
        delete creds[k];
      }
    }

    if (!existingForKey && password.trim().length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }

    if (password.trim().length > 0 && password.trim().length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }

    const { salt, hash } =
      password.trim().length >= 6
        ? await hashPortalPassword(password.trim())
        : { salt: existingForKey.salt, hash: existingForKey.passwordHash };

    const classNameVal =
      typeof body.className === 'string' ? body.className.trim().slice(0, 40) : existingForKey?.className;
    const sectionVal =
      typeof body.section === 'string' ? body.section.trim().slice(0, 40) : existingForKey?.section;
    const subjectVal =
      typeof body.subject === 'string' ? body.subject.trim().slice(0, 120) : existingForKey?.subject;

    creds[normalizedKey] = {
      userId: rawUserId,
      role,
      recordId,
      linkedStudentIds: linkedStudentIds ?? existingForKey?.linkedStudentIds,
      displayName: displayName || existingForKey?.displayName || rawUserId,
      className: classNameVal,
      section: sectionVal,
      subject: subjectVal,
      salt,
      passwordHash: hash,
      updatedAt: new Date().toISOString(),
      updatedBy: actor.email,
    };

    writePortalCredentials(creds);

    // Ensure portal snapshot immediately reflects newly credentialed profile for instant login
    const prevSnap = readPortalSnapshot();
    if (role === 'student') {
      const studentsArr = [...(prevSnap.students || [])];
      if (!studentsArr.some((s) => s.id === recordId)) {
        studentsArr.unshift({
          id: recordId,
          studentCode: rawUserId,
          admissionNo: rawUserId,
          nameBn: displayName || rawUserId,
          nameEn: displayName || rawUserId,
          className: classNameVal || 'Class 9',
          section: sectionVal || 'A',
          roll: '01',
          academicYear: new Date().getFullYear().toString(),
          guardianName: '',
          guardianPhone: '',
          guardianOptIn: false,
          portalUserId: rawUserId,
          status: 'Active',
        });
        const nextSnap = { ...prevSnap, students: studentsArr };
        writePortalSnapshot({
          ...nextSnap,
          schoolSummary: buildServerSchoolSummary(nextSnap, prevSnap.schoolSummary),
        });
      }
    } else if (role !== 'parent') {
      const teachersArr = [...(prevSnap.teachers || [])];
      if (!teachersArr.some((t) => t.id === recordId)) {
        teachersArr.unshift({
          id: recordId,
          teacherCode: rawUserId,
          roleType: role,
          nameBn: displayName || rawUserId,
          nameEn: displayName || rawUserId,
          designationBn: role === 'teacher' ? 'শিক্ষক' : role,
          designationEn: role,
          subject: subjectVal || 'General',
          portalUserId: rawUserId,
          linkedStudentIds: linkedStudentIds ?? [],
          phone: '',
          status: 'Active',
        });
        const nextSnap = { ...prevSnap, teachers: teachersArr };
        writePortalSnapshot({
          ...nextSnap,
          schoolSummary: buildServerSchoolSummary(nextSnap, prevSnap.schoolSummary),
        });
      }
    }

    res.json({ ok: true, userId: rawUserId, role });
  });

  // Staff/Admin: Sync school snapshot for ID+Password portal sessions
  app.post('/api/admin/portal-sync', async (req: Request, res: Response) => {
    const actor = await resolveAnyActor(req);
    if (!actor || actor.role === 'student' || actor.role === 'parent' || actor.role === 'scanner') {
      res.status(403).json({ error: 'Staff authorization required.' });
      return;
    }
    const body = req.body as PortalSnapshot;
    const prev = readPortalSnapshot();
    const pending = readPortalPending();

    let nextSettings = body.settings ? { ...(prev.settings || {}), ...body.settings } : prev.settings;
    const nextBanners = Array.isArray(body.banners) ? [...body.banners] : [...(prev.banners || [])];
    const nextNotices = Array.isArray(body.notices) ? [...body.notices] : [...(prev.notices || [])];
    const nextStudents = Array.isArray(body.students)
      ? body.students.map((s) => {
          const sid = String(s.id || '');
          const prevStu = (prev.students || []).find((ps) => String(ps.id || '') === sid);
          const mergedMsgr = s.guardianMessengerId || prev.messengerIdsMap?.[sid] || prevStu?.guardianMessengerId;
          const mergedPush = Array.from(
            new Set([
              ...((Array.isArray(s.pushTokens) ? s.pushTokens : []) as string[]),
              ...(prev.pushTokensMap?.[sid] || []),
              ...((Array.isArray(prevStu?.pushTokens) ? prevStu.pushTokens : []) as string[]),
            ].filter(Boolean))
          ).slice(0, 10);
          return {
            ...s,
            ...(mergedMsgr ? { guardianMessengerId: mergedMsgr } : {}),
            ...(mergedPush.length > 0 ? { pushTokens: mergedPush } : {}),
          };
        })
      : [...(prev.students || [])];
    const nextTeachers = Array.isArray(body.teachers)
      ? body.teachers.map((t) => {
          const tid = String(t.id || '');
          const prevTch = (prev.teachers || []).find((pt) => String(pt.id || '') === tid);
          const mergedMsgr = t.messengerId || prev.messengerIdsMap?.[tid] || prevTch?.messengerId;
          const mergedPush = Array.from(
            new Set([
              ...((Array.isArray(t.pushTokens) ? t.pushTokens : []) as string[]),
              ...(prev.pushTokensMap?.[tid] || []),
              ...((Array.isArray(prevTch?.pushTokens) ? prevTch.pushTokens : []) as string[]),
            ].filter(Boolean))
          ).slice(0, 10);
          return {
            ...t,
            ...(mergedMsgr ? { messengerId: mergedMsgr } : {}),
            ...(mergedPush.length > 0 ? { pushTokens: mergedPush } : {}),
          };
        })
      : [...(prev.teachers || [])];
    const nextQrTokens = Array.isArray(body.qrTokens) ? [...body.qrTokens] : [...(prev.qrTokens || [])];
    const nextScanners = Array.isArray(body.scanners) ? [...body.scanners] : [...(prev.scanners || [])];
    const nextAttendance = Array.isArray(body.attendance) ? [...body.attendance] : [...(prev.attendance || [])];
    const nextEvaluations = Array.isArray(body.evaluations) ? [...body.evaluations] : [...(prev.evaluations || [])];
    const nextExamMarks = Array.isArray(body.examMarks) ? [...body.examMarks] : [...(prev.examMarks || [])];
    const nextFees = Array.isArray(body.fees) ? [...body.fees] : [...(prev.fees || [])];
    const nextLedger = Array.isArray(body.ledger) ? [...body.ledger] : [...(prev.ledger || [])];
    const nextMessages = Array.isArray(body.messages) ? [...body.messages] : [...(prev.messages || [])];
    const nextNotifications = Array.isArray(body.notifications)
      ? [...body.notifications]
      : [...(prev.notifications || [])];

    const upsertById = (arr: Record<string, unknown>[], docId: string, merged: Record<string, unknown>) => {
      const idx = arr.findIndex((item) => item.id === docId);
      if (idx >= 0) arr[idx] = merged;
      else arr.unshift(merged);
    };
    const patchById = (arr: Record<string, unknown>[], docId: string, patch: Record<string, unknown>) => {
      const idx = arr.findIndex((item) => item.id === docId);
      if (idx >= 0) arr[idx] = { ...arr[idx], ...patch };
    };
    const removeById = (arr: Record<string, unknown>[], docId: string) => {
      const idx = arr.findIndex((item) => item.id === docId);
      if (idx >= 0) arr.splice(idx, 1);
    };

    // Preserve un-flushed portal-pending items so admin sync never erases recent portal actions
    for (const p of pending) {
      const merged = { id: p.docId, ...p.payload, createdAt: p.payload.createdAt || p.createdAt };
      if (p.kind === 'attendance') upsertById(nextAttendance, p.docId, merged);
      else if (p.kind === 'evaluation') upsertById(nextEvaluations, p.docId, merged);
      else if (p.kind === 'message') {
        if (!nextMessages.some((m) => m.id === p.docId)) nextMessages.unshift(merged);
      } else if (p.kind === 'notification') upsertById(nextNotifications, p.docId, merged);
      else if (p.kind === 'notification_delete') removeById(nextNotifications, p.docId);
      else if (p.kind === 'exam_mark') upsertById(nextExamMarks, p.docId, merged);
      else if (p.kind === 'exam_mark_delete') removeById(nextExamMarks, p.docId);
      else if (p.kind === 'student_upsert') upsertById(nextStudents, p.docId, merged);
      else if (p.kind === 'teacher_upsert') upsertById(nextTeachers, p.docId, merged);
      else if (p.kind === 'student_messenger_update' || p.kind === 'student_push_update') {
        patchById(nextStudents, p.docId, p.payload);
      } else if (p.kind === 'teacher_messenger_update' || p.kind === 'teacher_push_update') {
        patchById(nextTeachers, p.docId, p.payload);
      } else if (p.kind === 'qr_token_upsert') upsertById(nextQrTokens, p.docId, merged);
      else if (p.kind === 'fee_upsert') upsertById(nextFees, p.docId, merged);
      else if (p.kind === 'fee_delete') removeById(nextFees, p.docId);
      else if (p.kind === 'ledger_upsert') upsertById(nextLedger, p.docId, merged);
      else if (p.kind === 'ledger_delete') removeById(nextLedger, p.docId);
      else if (p.kind === 'scanner_upsert') upsertById(nextScanners, p.docId, merged);
      else if (p.kind === 'notice_upsert') upsertById(nextNotices, p.docId, merged);
      else if (p.kind === 'notice_delete') removeById(nextNotices, p.docId);
      else if (p.kind === 'banner_upsert') upsertById(nextBanners, p.docId, merged);
      else if (p.kind === 'banner_delete') removeById(nextBanners, p.docId);
      else if (p.kind === 'settings_upsert') {
        nextSettings = { ...(nextSettings || {}), ...p.payload };
      }
    }

    const nextLibraryBooks = Array.isArray(body.libraryBooks)
      ? body.libraryBooks
      : prev.libraryBooks || [];

    const nextSnapshotBase: PortalSnapshot = {
      settings: nextSettings,
      banners: nextBanners,
      notices: nextNotices,
      students: nextStudents,
      teachers: nextTeachers,
      qrTokens: nextQrTokens,
      scanners: nextScanners,
      attendance: nextAttendance,
      evaluations: nextEvaluations,
      examMarks: nextExamMarks,
      fees: nextFees,
      ledger: nextLedger,
      messages: nextMessages,
      notifications: nextNotifications.slice(0, 200),
      libraryBooks: nextLibraryBooks,
      messengerIdsMap: prev.messengerIdsMap || {},
      pushTokensMap: prev.pushTokensMap || {},
      conversations: prev.conversations || [],
      messengerMessages: prev.messengerMessages || [],
      groupMembers: prev.groupMembers || [],
      classBroadcasts: prev.classBroadcasts || [],
      schoolAnnouncements: prev.schoolAnnouncements || [],
      userNotifications: prev.userNotifications || [],
      notificationPreferences: prev.notificationPreferences || [],
      blockedUsers: prev.blockedUsers || [],
      messageMuteSettings: prev.messageMuteSettings || [],
      deviceTokens: prev.deviceTokens || [],
      deliveryLogs: prev.deliveryLogs || [],
      syncedAt: new Date().toISOString(),
    };

    const incomingSummary =
      body.schoolSummary && typeof body.schoolSummary === 'object'
        ? (body.schoolSummary as Partial<SchoolSummary>)
        : prev.schoolSummary;

    const nextSchoolSummary = buildServerSchoolSummary(nextSnapshotBase, incomingSummary, {
      authoritativeTeachers: Array.isArray(body.teachers),
      authoritativeBanners: Array.isArray(body.banners),
    });

    writePortalSnapshot({
      ...nextSnapshotBase,
      schoolSummary: nextSchoolSummary,
    });
    res.json({ ok: true, schoolSummary: nextSchoolSummary });
  });

  // Staff/Admin: Fetch & Acknowledge pending writes submitted from ID+Password portal sessions
  app.get('/api/admin/portal-pending', async (req: Request, res: Response) => {
    const actor = await resolveAnyActor(req);
    if (!actor || actor.role === 'student' || actor.role === 'parent' || actor.role === 'scanner') {
      res.status(403).json({ error: 'Staff authorization required.' });
      return;
    }
    res.json({ items: readPortalPending() });
  });

  app.post('/api/admin/portal-pending/ack', async (req: Request, res: Response) => {
    const actor = await resolveAnyActor(req);
    if (!actor || actor.role === 'student' || actor.role === 'parent' || actor.role === 'scanner') {
      res.status(403).json({ error: 'Staff authorization required.' });
      return;
    }
    const ids = Array.isArray(req.body?.ids) ? new Set(req.body.ids as string[]) : null;
    if (!ids) {
      res.status(400).json({ error: 'ids array required.' });
      return;
    }
    const remaining = readPortalPending().filter((item) => !ids.has(item.id));
    writePortalPending(remaining);
    res.json({ ok: true, remaining: remaining.length });
  });

  // All Portal Roles Login using User ID + Password (no Firebase Auth required)
  app.post('/api/portal/login', async (req: Request, res: Response) => {
    const userIdRaw = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const normalizedKey = userIdRaw.toLowerCase();
    const rateKey = `${req.ip || 'local'}:${normalizedKey}`;

    if (isLoginRateLimited(rateKey)) {
      res.status(429).json({
        error: 'Too many failed login attempts. Please wait 10 minutes before trying again.',
      });
      return;
    }

    if (!userIdRaw || !password) {
      res.status(400).json({ error: 'User ID and password are required.' });
      return;
    }

    const creds = readPortalCredentials();
    const rec = creds[normalizedKey];
    if (!rec || !(await verifyPortalPassword(password, rec.salt, rec.passwordHash))) {
      recordFailedLoginAttempt(rateKey);
      res.status(401).json({ error: 'Invalid User ID or password.' });
      return;
    }

    clearFailedLoginAttempts(rateKey);

    const snap = readPortalSnapshot();
    const matchedTeacherRec = (snap.teachers || []).find((t) => t.id === rec.recordId);
    let linkedStudentIds: string[] = [];
    if (rec.role === 'student') {
      linkedStudentIds = [rec.recordId];
    } else if (rec.role === 'parent') {
      if (Array.isArray(rec.linkedStudentIds) && rec.linkedStudentIds.length > 0) {
        linkedStudentIds = rec.linkedStudentIds;
      } else if (Array.isArray(matchedTeacherRec?.linkedStudentIds) && matchedTeacherRec.linkedStudentIds.length > 0) {
        linkedStudentIds = matchedTeacherRec.linkedStudentIds as string[];
      } else if (rec.recordId.startsWith('parent_')) {
        linkedStudentIds = [rec.recordId.slice('parent_'.length)];
      }
    }

    const mappedUserRole = mapPortalRoleToUserRole(rec.role);
    const uid = `cred_${rec.role}_${rec.recordId}`;
    const token = signPortalSession({
      uid,
      userId: rec.userId,
      role: rec.role,
      recordId: rec.recordId,
      linkedStudentIds,
      displayName: rec.displayName,
      className: rec.className,
      section: rec.section,
      subject: rec.subject,
    });

    res.json({
      token,
      user: {
        uid,
        userId: rec.userId,
        displayName: rec.displayName,
        email: `${rec.userId}@portal.local`,
        role: mappedUserRole,
        linkedStudentId: linkedStudentIds[0] || '',
        linkedStudentIds,
        linkedTeacherId: rec.role !== 'student' && rec.role !== 'parent' ? rec.recordId : '',
      },
      recordId: rec.recordId,
    });
  });

  // Portal Data endpoint (strictly ownership/role & dynamic-permission filtered by signed HMAC token)
  app.get('/api/portal/data', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = verifyPortalToken(req);
    if (!session) {
      res.status(401).json({ error: 'Invalid or expired portal session.' });
      return;
    }

    const snap = readPortalSnapshot();
    const effectiveSettings = await getLivePortalSettings(snap);
    const rid = session.recordId;
    const perms = resolvePortalSessionPermissions(session, effectiveSettings);
    const allNotices = (snap.notices || []).filter((n) => n.status === 'Published');
    const allMessages = snap.messages || [];
    const allBooks = (snap.libraryBooks || []).filter((b) => b.published !== false);

    const resolvedSchoolSummary = snap.schoolSummary || buildServerSchoolSummary(snap);

    if (session.role === 'scanner' && !perms.has('students_view')) {
      res.json({
        settings: effectiveSettings || null,
        schoolSummary: resolvedSchoolSummary,
        students: [],
        teachers: [],
        peerTeachers: [],
        qrTokens: (snap.qrTokens || [])
          .filter((q) => q.active !== false)
          .map((q) => ({
            id: q.id,
            token: q.token || q.tokenValue || q.id,
            tokenValue: q.tokenValue || q.token || q.id,
            holderType: q.holderType || 'student',
            studentId: q.studentId,
            studentCode: q.studentCode,
            nameBn: q.nameBn,
            nameEn: q.nameEn,
            className: q.className,
            section: q.section,
            roll: q.roll,
            active: q.active !== false,
          })),
        scanners: snap.scanners || [],
        attendance: (snap.attendance || []).slice(0, 80).map((a) => ({
          id: a.id,
          personType: a.personType || 'student',
          studentId: a.studentId,
          studentCode: a.studentCode || '',
          studentNameBn: a.studentNameBn || '',
          studentNameEn: a.studentNameEn || '',
          className: a.className || '',
          section: a.section || '',
          date: a.date,
          timeLabel: a.timeLabel || '',
          eventType: a.eventType,
          timestamp: a.timestamp,
          status: a.status,
          source: a.source,
          deviceId: a.deviceId,
          deviceName: a.deviceName,
        })),
        evaluations: [],
        examMarks: [],
        fees: [],
        ledger: [],
        banners: [],
        notices: [],
        messages: [],
        libraryBooks: [],
      });
      return;
    }

    if (session.role === 'student') {
      const matchedStudents = (snap.students || []).filter((s) => s.id === rid);
      const stuProfile =
        matchedStudents.length > 0
          ? matchedStudents
          : [
              {
                id: rid,
                studentCode: session.userId,
                admissionNo: session.userId,
                nameBn: session.displayName,
                nameEn: session.displayName,
                className: session.className || 'Class 9',
                section: session.section || 'A',
                roll: '-',
                academicYear: new Date().getFullYear().toString(),
                guardianName: '',
                guardianPhone: '',
                guardianOptIn: false,
                portalUserId: session.userId,
                status: 'Active',
              },
            ];
      const studentClassName = String(stuProfile[0]?.className || session.className || '');
      const visibleBooks = perms.has('library_access')
        ? allBooks.filter((b) => {
            const vis = String(b.visibility || 'All');
            if (vis === 'Public' || vis === 'All' || vis === 'Students') return true;
            if (vis === 'Specific_Class') {
              return Boolean(studentClassName) && String(b.targetClass || '') === studentClassName;
            }
            return false;
          })
        : [];

      const enrichedStu = stuProfile.map((s) => {
        const sid = String(s.id || rid);
        const msgr = s.guardianMessengerId || snap.messengerIdsMap?.[sid] || snap.messengerIdsMap?.[`parent_${sid}`];
        const pts = Array.from(
          new Set([
            ...((Array.isArray(s.pushTokens) ? s.pushTokens : []) as string[]),
            ...(snap.pushTokensMap?.[sid] || []),
            ...(snap.pushTokensMap?.[`parent_${sid}`] || []),
          ].filter(Boolean))
        );
        return {
          ...s,
          ...(msgr ? { guardianMessengerId: msgr } : {}),
          ...(pts.length > 0 ? { pushTokens: pts } : {}),
        };
      });

      const publicDirTeachers = (snap.teachers || [])
        .filter((t) => isRealFacultyOrStaff(t as { roleType?: string }))
        .map((t) => ({
          id: t.id,
          teacherCode: t.teacherCode,
          roleType: t.roleType,
          nameBn: t.nameBn,
          nameEn: t.nameEn,
          designationBn: t.designationBn,
          designationEn: t.designationEn,
          subject: t.subject,
          ownerUid: t.ownerUid,
        }));

      res.json({
        settings: effectiveSettings || null,
        schoolSummary: resolvedSchoolSummary,
        students: enrichedStu,
        teachers: [],
        peerTeachers: publicDirTeachers,
        scanners: [],
        qrTokens: (snap.qrTokens || []).filter((q) => q.studentId === rid && q.active !== false),
        attendance: (snap.attendance || []).filter((a) => a.studentId === rid),
        evaluations: (snap.evaluations || []).filter((e) => e.studentId === rid),
        examMarks: (snap.examMarks || []).filter((m) => m.studentId === rid && m.published === true),
        fees: (snap.fees || []).filter((f) => f.studentId === rid),
        ledger: [],
        notices: allNotices.filter((n) =>
          ['All', 'Students', 'Guardians'].includes(String(n.audience || 'All'))
        ),
        messages: allMessages.filter(
          (m) => m.recipientId === rid || m.senderUid === session.uid || m.recipientUid === session.uid
        ),
        libraryBooks: visibleBooks,
      });
      return;
    }

    if (session.role === 'parent') {
      const matchedParentRec = (snap.teachers || []).find((t) => t.id === rid);
      const linkedIds = Array.from(
        new Set([
          ...(session.linkedStudentIds || []),
          ...(Array.isArray(matchedParentRec?.linkedStudentIds)
            ? (matchedParentRec.linkedStudentIds as string[])
            : []),
          ...(rid.startsWith('parent_') ? [rid.slice('parent_'.length)] : []),
        ])
      ).filter(Boolean);
      const linkedSet = new Set(linkedIds);
      const myChildren = (snap.students || []).filter((s) => linkedSet.has(String(s.id || '')));
      const childClasses = new Set(myChildren.map((s) => String(s.className || '')).filter(Boolean));
      const visibleParentBooks = perms.has('library_access')
        ? allBooks.filter((b) => {
            const vis = String(b.visibility || 'All');
            if (vis === 'Public' || vis === 'All' || vis === 'Students') return true;
            if (vis === 'Specific_Class') return childClasses.has(String(b.targetClass || ''));
            return false;
          })
        : [];

      const enrichedChildren = myChildren.map((s) => {
        const sid = String(s.id || '');
        const msgr = s.guardianMessengerId || snap.messengerIdsMap?.[sid] || snap.messengerIdsMap?.[`parent_${sid}`];
        const pts = Array.from(
          new Set([
            ...((Array.isArray(s.pushTokens) ? s.pushTokens : []) as string[]),
            ...(snap.pushTokensMap?.[sid] || []),
            ...(snap.pushTokensMap?.[`parent_${sid}`] || []),
          ].filter(Boolean))
        );
        return {
          ...s,
          ...(msgr ? { guardianMessengerId: msgr } : {}),
          ...(pts.length > 0 ? { pushTokens: pts } : {}),
        };
      });

      const publicDirTeachers = (snap.teachers || [])
        .filter((t) => isRealFacultyOrStaff(t as { roleType?: string }))
        .map((t) => ({
          id: t.id,
          teacherCode: t.teacherCode,
          roleType: t.roleType,
          nameBn: t.nameBn,
          nameEn: t.nameEn,
          designationBn: t.designationBn,
          designationEn: t.designationEn,
          subject: t.subject,
          ownerUid: t.ownerUid,
        }));

      res.json({
        settings: effectiveSettings || null,
        schoolSummary: resolvedSchoolSummary,
        students: enrichedChildren,
        teachers: [],
        peerTeachers: publicDirTeachers,
        scanners: [],
        qrTokens: (snap.qrTokens || []).filter(
          (q) => linkedSet.has(String(q.studentId || '')) && q.active !== false
        ),
        attendance: (snap.attendance || []).filter((a) => linkedSet.has(String(a.studentId || ''))),
        evaluations: (snap.evaluations || []).filter((e) => linkedSet.has(String(e.studentId || ''))),
        examMarks: (snap.examMarks || []).filter(
          (m) => linkedSet.has(String(m.studentId || '')) && m.published === true
        ),
        fees: (snap.fees || []).filter((f) => linkedSet.has(String(f.studentId || ''))),
        ledger: [],
        notices: allNotices.filter((n) =>
          ['All', 'Guardians', 'Students'].includes(String(n.audience || 'All'))
        ),
        messages: allMessages.filter(
          (m) =>
            m.recipientId === rid ||
            linkedSet.has(String(m.recipientId || '')) ||
            m.senderUid === session.uid ||
            m.recipientUid === session.uid
        ),
        libraryBooks: visibleParentBooks,
      });
      return;
    }

    // Teacher, Staff, Accountant, Receptionist, Head Teacher, School Admin, Super/System Admin
    const matchedTeacher = (snap.teachers || []).filter((t) => t.id === rid);
    const myTeacher =
      matchedTeacher.length > 0
        ? matchedTeacher
        : [
            {
              id: rid,
              teacherCode: session.userId,
              roleType: session.role,
              nameBn: session.displayName,
              nameEn: session.displayName,
              designationBn: session.role === 'teacher' ? 'শিক্ষক' : session.role,
              designationEn: session.role,
              subject: session.subject || 'General',
              portalUserId: session.userId,
              phone: '',
              status: 'Active',
            },
          ];

    const canViewStudents =
      perms.has('students_view') ||
      perms.has('students_admission') ||
      perms.has('class_attendance') ||
      perms.has('daily_eval') ||
      perms.has('exams_marks') ||
      perms.has('finance_fees') ||
      perms.has('qr_scan') ||
      perms.has('guardian_contact');

    const canManageTeachers =
      perms.has('teachers_manage') ||
      perms.has('view_dashboard') ||
      perms.has('settings_manage') ||
      perms.has('system_settings');

    const activeStudents = canViewStudents ? snap.students || [] : [];
    const directoryTeachers = (snap.teachers || [])
      .filter((t) => isRealFacultyOrStaff(t as { roleType?: string }))
      .map((t) => ({
        id: t.id,
        teacherCode: t.teacherCode,
        roleType: t.roleType,
        nameBn: t.nameBn,
        nameEn: t.nameEn,
        designationBn: t.designationBn,
        designationEn: t.designationEn,
        subject: t.subject,
        phone: t.phone,
        ownerUid: t.ownerUid,
        portalUserId: t.portalUserId,
      }));

    const visibleTeacherBooks = perms.has('library_access')
      ? allBooks.filter((b) => {
          const vis = String(b.visibility || 'All');
          return vis === 'Public' || vis === 'All' || vis === 'Teachers' || vis === 'Specific_Class';
        })
      : [];

    const isPortalHead =
      session.role === 'head_teacher' ||
      session.role === 'school_admin' ||
      session.role === 'super_admin' ||
      myTeacher.some((t) =>
        /head|principal|প্রধান/i.test(`${String(t.designationEn || '')} ${String(t.designationBn || '')}`)
      );

    const enrichedMyTeacher = myTeacher.map((t) => {
      const tid = String(t.id || rid);
      const msgr = t.messengerId || snap.messengerIdsMap?.[tid];
      const pts = Array.from(
        new Set([
          ...((Array.isArray(t.pushTokens) ? t.pushTokens : []) as string[]),
          ...(snap.pushTokensMap?.[tid] || []),
        ].filter(Boolean))
      );
      return {
        ...t,
        ...(msgr ? { messengerId: msgr } : {}),
        ...(pts.length > 0 ? { pushTokens: pts } : {}),
      };
    });

    res.json({
      settings: effectiveSettings || null,
      schoolSummary: resolvedSchoolSummary,
      students: activeStudents,
      teachers: canManageTeachers ? snap.teachers || [] : enrichedMyTeacher,
      peerTeachers:
        perms.has('guardian_contact') || canManageTeachers ? directoryTeachers : [],
      qrTokens:
        perms.has('qr_scan') || canViewStudents
          ? snap.qrTokens || []
          : (snap.qrTokens || []).filter((q) => q.studentId === rid),
      scanners:
        perms.has('scanner_status') || perms.has('qr_scan') ? snap.scanners || [] : [],
      attendance:
        perms.has('class_attendance') ||
        perms.has('view_dashboard') ||
        perms.has('qr_scan') ||
        perms.has('daily_eval')
          ? snap.attendance || []
          : [],
      evaluations:
        perms.has('daily_eval') || perms.has('view_dashboard')
          ? snap.evaluations || []
          : [],
      examMarks:
        perms.has('exams_marks') || perms.has('view_dashboard')
          ? snap.examMarks || []
          : [],
      fees:
        perms.has('finance_fees') || perms.has('view_dashboard')
          ? snap.fees || []
          : [],
      ledger:
        perms.has('finance_ledger') || perms.has('view_dashboard')
          ? snap.ledger || []
          : [],
      banners: perms.has('notices_manage') ? snap.banners || [] : undefined,
      notices: perms.has('notices_manage') ? snap.notices || [] : allNotices,
      notifications:
        perms.has('settings_manage') || perms.has('system_settings')
          ? snap.notifications || []
          : [],
      messages: allMessages.filter(
        (m) =>
          m.recipientId === rid ||
          (isPortalHead && m.recipientId === 'head_teacher') ||
          m.senderUid === session.uid ||
          m.recipientUid === session.uid ||
          m.recipientType === 'all_staff'
      ),
      libraryBooks: visibleTeacherBooks,
    });
  });

  function isServerWhatsappTemplateEnabled(
    settingsObj: Record<string, unknown> | undefined,
    key: string
  ): boolean {
    if (!settingsObj?.whatsappEnabled) return false;
    const disabledMap = settingsObj.whatsappTemplatesDisabled as Record<string, boolean> | undefined;
    return !disabledMap?.[key];
  }

  function isServerTemplateAllowed(
    settingsObj: Record<string, unknown> | undefined,
    key: string
  ): boolean {
    if (!settingsObj?.whatsappEnabled && !settingsObj?.messengerEnabled && !settingsObj?.pushEnabled) {
      return false;
    }
    const disabledMap = settingsObj?.whatsappTemplatesDisabled as Record<string, boolean> | undefined;
    return !disabledMap?.[key];
  }

  // Credential-authenticated Teacher or Staff submits daily evaluation (with optional attendance fallback)
  app.post('/api/portal/teacher-eval', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['daily_eval', 'class_attendance']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Authorized daily evaluation session required.' });
      return;
    }
    const items = Array.isArray(req.body?.items)
      ? (req.body.items as { docId: string; payload: Record<string, unknown> }[])
      : [];
    const attendanceItems = Array.isArray(req.body?.attendanceItems)
      ? (req.body.attendanceItems as { docId: string; payload: Record<string, unknown> }[])
      : [];
    const absentAlerts = Array.isArray(req.body?.absentAlerts)
      ? (req.body.absentAlerts as {
          studentId: string;
          recipientName: string;
          recipientPhone?: string;
          recipientUid?: string;
          subject: string;
          messageBn: string;
          sendWhatsapp?: boolean;
        }[])
      : [];
    const headAlerts = Array.isArray(req.body?.headAlerts)
      ? (req.body.headAlerts as {
          docId?: string;
          studentId: string;
          recipientId?: string;
          recipientUid?: string;
          recipientName: string;
          recipientPhone?: string;
          subject: string;
          messageBn: string;
          sendWhatsapp?: boolean;
        }[])
      : [];

    if (items.length === 0 && attendanceItems.length === 0 && headAlerts.length === 0) {
      res.status(400).json({ error: 'Evaluation or attendance items required.' });
      return;
    }

    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const evals = [...(snap.evaluations || [])];
    const attArr = [...(snap.attendance || [])];
    const msgArr = [...(snap.messages || [])];
    const notifArr = [...(snap.notifications || [])];

    for (const item of items.slice(0, 80)) {
      const safeDocId = String(item.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      if (!safeDocId || !item.payload) continue;
      const sanitizedPayload = {
        ...item.payload,
        teacherUid: actor.uid,
        teacherName: actor.displayName,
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

    for (const item of attendanceItems.slice(0, 150)) {
      const safeDocId = String(item.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      if (!safeDocId || !item.payload) continue;
      const sanitizedPayload = {
        ...item.payload,
        recordedBy: actor.uid,
      };
      pending.push({
        id: `patt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        kind: 'attendance',
        docId: safeDocId,
        payload: sanitizedPayload,
        createdAt: new Date().toISOString(),
      });
      const existingIdx = attArr.findIndex((a) => a.id === safeDocId);
      const merged = { id: safeDocId, ...sanitizedPayload };
      if (existingIdx >= 0) attArr[existingIdx] = merged;
      else attArr.unshift(merged);
    }

    const evalAbsentGuardianAllowed = isServerTemplateAllowed(snap.settings, 'classAbsentGuardianBn');
    const evalAbsentGuardianWaOn = isServerWhatsappTemplateEnabled(snap.settings, 'classAbsentGuardianBn');
    const evalMessengerOn = Boolean(snap.settings?.messengerEnabled);
    const evalPushOn = Boolean(snap.settings?.pushEnabled);
    for (const alert of absentAlerts.slice(0, 150)) {
      const msgText = String(alert.messageBn || '').trim().slice(0, 1500);
      if (!alert.studentId || !msgText) continue;
      const shouldSendWa = Boolean(alert.sendWhatsapp && evalAbsentGuardianWaOn);
      const stuTargets = collectStudentNotificationTargets(snap, String(alert.studentId));
      const resolvedPhone = alert.recipientPhone || stuTargets.phone;
      const { whatsappStatus, messengerStatus, pushStatus } = evalAbsentGuardianAllowed
        ? await dispatchAllEnabledChannels({
            snap,
            phone: resolvedPhone,
            messengerId: stuTargets.messengerId,
            pushTokens: stuTargets.pushTokens,
            messageBn: msgText,
            wantWhatsapp: shouldSendWa,
            wantMessenger: evalMessengerOn,
            wantPush: evalPushOn,
          })
        : { whatsappStatus: 'None' as const, messengerStatus: 'None' as const, pushStatus: 'None' as const };
      const senderProf = resolvePortalSenderProfile(snap, actor);
      const msgDocId = `msg_abs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const msgPayload: Record<string, unknown> = {
        senderUid: actor.uid,
        senderName: senderProf.senderName,
        senderRole: senderProf.senderRole,
        recipientType: 'student',
        recipientId: String(alert.studentId).slice(0, 128),
        recipientUid: String(alert.recipientUid || '').slice(0, 128),
        recipientName: String(alert.recipientName || 'Student').slice(0, 160),
        recipientPhone: String(resolvedPhone || '').slice(0, 40),
        subject: `${String(alert.subject || 'Class').slice(0, 80)} — অনুপস্থিতির বার্তা`,
        body: msgText,
        sendWhatsapp: shouldSendWa,
        whatsappStatus,
        messengerStatus,
        pushStatus,
        read: false,
      };
      pending.push({
        id: `pmsg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'message',
        docId: msgDocId,
        payload: msgPayload,
        createdAt: new Date().toISOString(),
      });
      msgArr.unshift({ id: msgDocId, ...msgPayload, createdAt: new Date().toISOString() });

      if (evalAbsentGuardianAllowed && (shouldSendWa || evalMessengerOn || evalPushOn)) {
        enqueueServerQueueItem({
          notificationsArr: notifArr,
          pending,
          docId: `notif_${msgDocId}`,
          eventId: msgDocId,
          recipientName: String(alert.recipientName || 'Student'),
          recipientPhone: resolvedPhone,
          studentId: String(alert.studentId),
          templateType: 'Absent',
          messageBn: msgText,
          messageEn: msgText,
          whatsappEnabled: shouldSendWa,
          messengerEnabled: evalMessengerOn,
          pushEnabled: evalPushOn,
          whatsappStatus,
          messengerStatus,
          pushStatus,
          errorReason: shouldSendWa && !resolvedPhone ? 'Missing valid phone number' : '',
          createdBy: actor.uid,
        });
      }
    }

    const evalHeadAlertAllowed = isServerTemplateAllowed(snap.settings, 'classAbsentHeadBn');
    const evalHeadAlertWaOn = isServerWhatsappTemplateEnabled(snap.settings, 'classAbsentHeadBn');
    for (const alert of headAlerts.slice(0, 80)) {
      const msgText = String(alert.messageBn || '').trim().slice(0, 1500);
      if (!alert.studentId || !msgText) continue;
      const safeDocId = String(alert.docId || `msg_htabs_${alert.studentId}_${Date.now()}`)
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 120);
      if (msgArr.some((m) => m.id === safeDocId) || pending.some((p) => p.docId === safeDocId)) {
        continue;
      }

      const shouldSendWa = Boolean(alert.sendWhatsapp && evalHeadAlertWaOn);
      const headTeachers = (snap.teachers || []).filter(
        (t) => t.roleType === 'head_teacher' || /head|principal|প্রধান/i.test(`${String(t.designationEn || '')} ${String(t.designationBn || '')}`)
      );
      const headTargets = alert.recipientId && alert.recipientId !== 'head_teacher'
        ? collectTeacherNotificationTargets(snap, String(alert.recipientId))
        : {
            phone: String(alert.recipientPhone || ''),
            messengerId: headTeachers.map((h) => String(h.messengerId || snap.messengerIdsMap?.[String(h.id || '')] || '')).find(Boolean) || '',
            pushTokens: headTeachers.flatMap((h) => [
              ...((Array.isArray(h.pushTokens) ? h.pushTokens : []) as string[]),
              ...(snap.pushTokensMap?.[String(h.id || '')] || []),
            ]),
          };
      const resolvedPhone = alert.recipientPhone || headTargets.phone;
      const { whatsappStatus, messengerStatus, pushStatus } = evalHeadAlertAllowed
        ? await dispatchAllEnabledChannels({
            snap,
            phone: resolvedPhone,
            messengerId: headTargets.messengerId,
            pushTokens: headTargets.pushTokens,
            messageBn: msgText,
            wantWhatsapp: shouldSendWa,
            wantMessenger: evalMessengerOn,
            wantPush: evalPushOn,
          })
        : { whatsappStatus: 'None' as const, messengerStatus: 'None' as const, pushStatus: 'None' as const };

      const headSenderProf = resolvePortalSenderProfile(snap, actor);
      const msgPayload: Record<string, unknown> = {
        senderUid: actor.uid,
        senderName: headSenderProf.senderName,
        senderRole: headSenderProf.senderRole,
        recipientType: 'teacher',
        recipientId: String(alert.recipientId || 'head_teacher').slice(0, 128),
        recipientUid: String(alert.recipientUid || '').slice(0, 128),
        recipientName: String(alert.recipientName || 'Head Teacher').slice(0, 160),
        recipientPhone: String(resolvedPhone || '').slice(0, 40),
        subject: String(alert.subject || 'ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)').slice(0, 160),
        body: msgText,
        sendWhatsapp: shouldSendWa,
        whatsappStatus,
        messengerStatus,
        pushStatus,
        read: false,
      };
      pending.push({
        id: `pmsg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'message',
        docId: safeDocId,
        payload: msgPayload,
        createdAt: new Date().toISOString(),
      });
      msgArr.unshift({ id: safeDocId, ...msgPayload, createdAt: new Date().toISOString() });

      if (evalHeadAlertAllowed && (shouldSendWa || evalMessengerOn || evalPushOn)) {
        enqueueServerQueueItem({
          notificationsArr: notifArr,
          pending,
          docId: `notif_${safeDocId}`,
          eventId: safeDocId,
          recipientName: String(alert.recipientName || 'Head Teacher'),
          recipientPhone: resolvedPhone,
          studentId: String(alert.studentId),
          templateType: 'Absent',
          messageBn: msgText,
          messageEn: msgText,
          whatsappEnabled: shouldSendWa,
          messengerEnabled: evalMessengerOn,
          pushEnabled: evalPushOn,
          whatsappStatus,
          messengerStatus,
          pushStatus,
          errorReason: shouldSendWa && !resolvedPhone ? 'Missing valid phone number' : '',
          createdBy: actor.uid,
        });
      }
    }

    writePortalPending(pending);
    const updatedSnap = {
      ...snap,
      evaluations: evals,
      attendance: attArr,
      messages: msgArr,
      notifications: notifArr,
    };
    writePortalSnapshot({
      ...updatedSnap,
      schoolSummary: buildServerSchoolSummary(updatedSnap, snap.schoolSummary),
    });
    res.json({ ok: true, count: items.length || attendanceItems.length });
  });

  // Credential-authenticated Teacher or Staff confirms class attendance & triggers absent guardian alerts
  app.post('/api/portal/teacher-attendance', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['class_attendance', 'daily_eval']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Authorized class attendance session required.' });
      return;
    }

    const items = Array.isArray(req.body?.items)
      ? (req.body.items as { docId: string; payload: Record<string, unknown> }[])
      : [];
    const absentAlerts = Array.isArray(req.body?.absentAlerts)
      ? (req.body.absentAlerts as {
          studentId: string;
          recipientName: string;
          recipientPhone?: string;
          recipientUid?: string;
          subject: string;
          messageBn: string;
          sendWhatsapp?: boolean;
        }[])
      : [];
    const headAlerts = Array.isArray(req.body?.headAlerts)
      ? (req.body.headAlerts as {
          docId?: string;
          studentId: string;
          recipientId?: string;
          recipientUid?: string;
          recipientName: string;
          recipientPhone?: string;
          subject: string;
          messageBn: string;
          sendWhatsapp?: boolean;
        }[])
      : [];

    if (items.length === 0) {
      res.status(400).json({ error: 'Attendance items required.' });
      return;
    }

    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const attArr = [...(snap.attendance || [])];
    const msgArr = [...(snap.messages || [])];
    const notifArr = [...(snap.notifications || [])];

    for (const item of items.slice(0, 150)) {
      const safeDocId = String(item.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      if (!safeDocId || !item.payload) continue;
      const sanitizedPayload = {
        ...item.payload,
        recordedBy: actor.uid,
      };
      pending.push({
        id: `patt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        kind: 'attendance',
        docId: safeDocId,
        payload: sanitizedPayload,
        createdAt: new Date().toISOString(),
      });
      const existingIdx = attArr.findIndex((a) => a.id === safeDocId);
      const merged = { id: safeDocId, ...sanitizedPayload };
      if (existingIdx >= 0) attArr[existingIdx] = merged;
      else attArr.unshift(merged);
    }

    let waSentCount = 0;
    const attAbsentGuardianAllowed = isServerTemplateAllowed(snap.settings, 'classAbsentGuardianBn');
    const attAbsentGuardianWaOn = isServerWhatsappTemplateEnabled(snap.settings, 'classAbsentGuardianBn');
    const attMessengerOn = Boolean(snap.settings?.messengerEnabled);
    const attPushOn = Boolean(snap.settings?.pushEnabled);
    for (const alert of absentAlerts.slice(0, 150)) {
      const msgText = String(alert.messageBn || '').trim().slice(0, 1500);
      if (!alert.studentId || !msgText) continue;
      const shouldSendWa = Boolean(alert.sendWhatsapp && attAbsentGuardianWaOn);
      const stuTargets = collectStudentNotificationTargets(snap, String(alert.studentId));
      const resolvedPhone = alert.recipientPhone || stuTargets.phone;
      const { whatsappStatus, messengerStatus, pushStatus } = attAbsentGuardianAllowed
        ? await dispatchAllEnabledChannels({
            snap,
            phone: resolvedPhone,
            messengerId: stuTargets.messengerId,
            pushTokens: stuTargets.pushTokens,
            messageBn: msgText,
            wantWhatsapp: shouldSendWa,
            wantMessenger: attMessengerOn,
            wantPush: attPushOn,
          })
        : { whatsappStatus: 'None' as const, messengerStatus: 'None' as const, pushStatus: 'None' as const };
      if (whatsappStatus === 'Sent') waSentCount += 1;

      const attSenderProf = resolvePortalSenderProfile(snap, actor);
      const msgDocId = `msg_abs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const msgPayload: Record<string, unknown> = {
        senderUid: actor.uid,
        senderName: attSenderProf.senderName,
        senderRole: attSenderProf.senderRole,
        recipientType: 'student',
        recipientId: String(alert.studentId).slice(0, 128),
        recipientUid: String(alert.recipientUid || '').slice(0, 128),
        recipientName: String(alert.recipientName || 'Student').slice(0, 160),
        recipientPhone: String(resolvedPhone || '').slice(0, 40),
        subject: `${String(alert.subject || 'Class').slice(0, 80)} — অনুপস্থিতির বার্তা`,
        body: msgText,
        sendWhatsapp: shouldSendWa,
        whatsappStatus,
        messengerStatus,
        pushStatus,
        read: false,
      };
      pending.push({
        id: `pmsg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'message',
        docId: msgDocId,
        payload: msgPayload,
        createdAt: new Date().toISOString(),
      });
      msgArr.unshift({ id: msgDocId, ...msgPayload, createdAt: new Date().toISOString() });

      if (attAbsentGuardianAllowed && (shouldSendWa || attMessengerOn || attPushOn)) {
        enqueueServerQueueItem({
          notificationsArr: notifArr,
          pending,
          docId: `notif_${msgDocId}`,
          eventId: msgDocId,
          recipientName: String(alert.recipientName || 'Student'),
          recipientPhone: resolvedPhone,
          studentId: String(alert.studentId),
          templateType: 'Absent',
          messageBn: msgText,
          messageEn: msgText,
          whatsappEnabled: shouldSendWa,
          messengerEnabled: attMessengerOn,
          pushEnabled: attPushOn,
          whatsappStatus,
          messengerStatus,
          pushStatus,
          errorReason: shouldSendWa && !resolvedPhone ? 'Missing valid phone number' : '',
          createdBy: actor.uid,
        });
      }
    }

    const attHeadAlertAllowed = isServerTemplateAllowed(snap.settings, 'classAbsentHeadBn');
    const attHeadAlertWaOn = isServerWhatsappTemplateEnabled(snap.settings, 'classAbsentHeadBn');
    for (const alert of headAlerts.slice(0, 150)) {
      const msgText = String(alert.messageBn || '').trim().slice(0, 1500);
      if (!alert.studentId || !msgText) continue;
      const safeDocId = String(alert.docId || `msg_htabs_${alert.studentId}_${Date.now()}`)
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 120);
      if (msgArr.some((m) => m.id === safeDocId) || pending.some((p) => p.docId === safeDocId)) {
        continue;
      }

      const shouldSendWa = Boolean(alert.sendWhatsapp && attHeadAlertWaOn);
      const headTeachers = (snap.teachers || []).filter(
        (t) => t.roleType === 'head_teacher' || /head|principal|প্রধান/i.test(`${String(t.designationEn || '')} ${String(t.designationBn || '')}`)
      );
      const headTargets = alert.recipientId && alert.recipientId !== 'head_teacher'
        ? collectTeacherNotificationTargets(snap, String(alert.recipientId))
        : {
            phone: String(alert.recipientPhone || ''),
            messengerId: headTeachers.map((h) => String(h.messengerId || snap.messengerIdsMap?.[String(h.id || '')] || '')).find(Boolean) || '',
            pushTokens: headTeachers.flatMap((h) => [
              ...((Array.isArray(h.pushTokens) ? h.pushTokens : []) as string[]),
              ...(snap.pushTokensMap?.[String(h.id || '')] || []),
            ]),
          };
      const resolvedPhone = alert.recipientPhone || headTargets.phone;
      const { whatsappStatus, messengerStatus, pushStatus } = attHeadAlertAllowed
        ? await dispatchAllEnabledChannels({
            snap,
            phone: resolvedPhone,
            messengerId: headTargets.messengerId,
            pushTokens: headTargets.pushTokens,
            messageBn: msgText,
            wantWhatsapp: shouldSendWa,
            wantMessenger: attMessengerOn,
            wantPush: attPushOn,
          })
        : { whatsappStatus: 'None' as const, messengerStatus: 'None' as const, pushStatus: 'None' as const };
      if (whatsappStatus === 'Sent') waSentCount += 1;

      const attHeadSenderProf = resolvePortalSenderProfile(snap, actor);
      const msgPayload: Record<string, unknown> = {
        senderUid: actor.uid,
        senderName: attHeadSenderProf.senderName,
        senderRole: attHeadSenderProf.senderRole,
        recipientType: 'teacher',
        recipientId: String(alert.recipientId || 'head_teacher').slice(0, 128),
        recipientUid: String(alert.recipientUid || '').slice(0, 128),
        recipientName: String(alert.recipientName || 'Head Teacher').slice(0, 160),
        recipientPhone: String(resolvedPhone || '').slice(0, 40),
        subject: String(alert.subject || 'ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)').slice(0, 160),
        body: msgText,
        sendWhatsapp: shouldSendWa,
        whatsappStatus,
        messengerStatus,
        pushStatus,
        read: false,
      };
      pending.push({
        id: `pmsg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'message',
        docId: safeDocId,
        payload: msgPayload,
        createdAt: new Date().toISOString(),
      });
      msgArr.unshift({ id: safeDocId, ...msgPayload, createdAt: new Date().toISOString() });

      if (attHeadAlertAllowed && (shouldSendWa || attMessengerOn || attPushOn)) {
        enqueueServerQueueItem({
          notificationsArr: notifArr,
          pending,
          docId: `notif_${safeDocId}`,
          eventId: safeDocId,
          recipientName: String(alert.recipientName || 'Head Teacher'),
          recipientPhone: resolvedPhone,
          studentId: String(alert.studentId),
          templateType: 'Absent',
          messageBn: msgText,
          messageEn: msgText,
          whatsappEnabled: shouldSendWa,
          messengerEnabled: attMessengerOn,
          pushEnabled: attPushOn,
          whatsappStatus,
          messengerStatus,
          pushStatus,
          errorReason: shouldSendWa && !resolvedPhone ? 'Missing valid phone number' : '',
          createdBy: actor.uid,
        });
      }
    }

    writePortalPending(pending);
    const updatedSnap = {
      ...snap,
      attendance: attArr,
      messages: msgArr,
      notifications: notifArr,
    };
    writePortalSnapshot({
      ...updatedSnap,
      schoolSummary: buildServerSchoolSummary(updatedSnap, snap.schoolSummary),
    });
    res.json({
      ok: true,
      count: items.length,
      absentCount: absentAlerts.length,
      headAlertCount: headAlerts.length,
      waSentCount,
    });
  });

  // Credential-authenticated Portal User sends message (supports single, recipients[], or class_students fallback)
  app.post('/api/portal/messages', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, [
      'guardian_contact',
      'class_attendance',
      'daily_eval',
      'teachers_manage',
      'students_admission',
    ]);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Authorized staff portal session required.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const subject = typeof body.subject === 'string' ? body.subject.trim().slice(0, 160) : '';
    const messageBody = typeof body.body === 'string' ? body.body.trim().slice(0, 2000) : '';
    const sendWhatsapp = Boolean(body.sendWhatsapp);
    const sendAlerts = body.sendAlerts !== undefined ? Boolean(body.sendAlerts) : sendWhatsapp;

    if (!subject || !messageBody) {
      res.status(400).json({ error: 'Subject and message body are required.' });
      return;
    }
    const textCheck = validateNodeTextOnlyPayload(messageBody, body, 200);
    if (!textCheck.ok) {
      res.status(400).json({ error: textCheck.error, wordCount: textCheck.wordCount });
      return;
    }

    type TargetRecipient = {
      recipientType: 'teacher' | 'staff' | 'student' | 'all_staff';
      recipientId: string;
      recipientUid: string;
      recipientName: string;
      recipientPhone: string;
    };

    const normalizeRecipientType = (raw: unknown): TargetRecipient['recipientType'] =>
      raw === 'teacher' || raw === 'staff' || raw === 'student' || raw === 'all_staff' ? raw : 'teacher';

    const snap = readPortalSnapshot();
    let targets: TargetRecipient[] = [];
    if (Array.isArray(body.recipients) && body.recipients.length > 0) {
      targets = (body.recipients as Record<string, unknown>[])
        .slice(0, 400)
        .map((r) => ({
          recipientType: normalizeRecipientType(r.recipientType),
          recipientId: typeof r.recipientId === 'string' ? r.recipientId.trim().slice(0, 128) : '',
          recipientUid: typeof r.recipientUid === 'string' ? r.recipientUid.trim().slice(0, 128) : '',
          recipientName:
            (typeof r.recipientName === 'string' ? r.recipientName.trim().slice(0, 160) : '') || 'Student',
          recipientPhone: typeof r.recipientPhone === 'string' ? r.recipientPhone.trim().slice(0, 40) : '',
        }))
        .filter((r) => Boolean(r.recipientId));
    } else if (body.targetMode === 'class_students') {
      const targetClass = typeof body.className === 'string' ? body.className.trim() : '';
      const activeStudents = (snap.students || []).filter(
        (s) => s.status !== 'Archived' && (!targetClass || String(s.className || '') === targetClass)
      );
      targets = activeStudents.slice(0, 400).map((s) => ({
        recipientType: 'student',
        recipientId: String(s.id || ''),
        recipientUid: String(s.linkedUserId || ''),
        recipientName: String(s.nameBn || s.nameEn || 'Student').slice(0, 160),
        recipientPhone: String(s.guardianPhone || ''),
      }));
    } else {
      const recipientId = typeof body.recipientId === 'string' ? body.recipientId.trim().slice(0, 128) : '';
      const recipientName = typeof body.recipientName === 'string' ? body.recipientName.trim().slice(0, 160) : '';
      if (recipientId && recipientName) {
        targets = [
          {
            recipientType: normalizeRecipientType(body.recipientType),
            recipientId,
            recipientUid: typeof body.recipientUid === 'string' ? body.recipientUid.trim().slice(0, 128) : '',
            recipientName,
            recipientPhone: typeof body.recipientPhone === 'string' ? body.recipientPhone.trim().slice(0, 40) : '',
          },
        ];
      }
    }

    if (targets.length === 0) {
      res.status(400).json({ error: 'At least one valid recipient is required.' });
      return;
    }

    const pending = readPortalPending();
    const newMsgs: Record<string, unknown>[] = [];
    const notifArr = [...(snap.notifications || [])];
    const directMsgAllowed = isServerTemplateAllowed(snap.settings, 'directMessageBn');
    const directMsgWaEnabled = isServerWhatsappTemplateEnabled(snap.settings, 'directMessageBn');
    const directMsgMessengerOn = Boolean(sendAlerts && snap.settings?.messengerEnabled && directMsgAllowed);
    const directMsgPushOn = Boolean(sendAlerts && snap.settings?.pushEnabled && directMsgAllowed);
    const allowWaDispatch = Boolean((sendWhatsapp || sendAlerts) && directMsgWaEnabled);
    let lastWhatsappStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = allowWaDispatch ? 'Pending' : 'None';

    const directTplRaw =
      (snap.settings?.whatsappTemplates as Record<string, string> | undefined)?.directMessageBn ||
      '[{subject}] {body} — {sender}';
    const schoolName = String(snap.settings?.nameBn || '');

    const portalSenderProf = resolvePortalSenderProfile(snap, actor);
    let waSentCount = 0;
    for (let idx = 0; idx < targets.length; idx += 1) {
      const target = targets[idx];
      const waVars: Record<string, string> = {
        subject,
        body: messageBody,
        sender: portalSenderProf.senderName,
        recipient: target.recipientName,
        school: schoolName,
      };
      const formattedText =
        directTplRaw
          .replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, tok: string) => waVars[tok] ?? '')
          .replace(/\s{2,}/g, ' ')
          .trim() || `[${subject}] ${messageBody} — ${portalSenderProf.senderName}`;

      let whatsappStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = 'None';
      let messengerStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = 'None';
      let pushStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = 'None';
      let resolvedPhone = target.recipientPhone;

      if (target.recipientType === 'all_staff') {
        const staffList = (snap.teachers || []).filter((t) => String(t.status || 'Active') !== 'Inactive');
        for (const staff of staffList) {
          const staffTargets = collectTeacherNotificationTargets(snap, String(staff.id || ''));
          const multiRes = await dispatchAllEnabledChannels({
            snap,
            messengerId: staffTargets.messengerId,
            pushTokens: staffTargets.pushTokens,
            title: subject,
            messageBn: formattedText,
            wantWhatsapp: false,
            wantMessenger: directMsgMessengerOn,
            wantPush: directMsgPushOn,
          });
          if (multiRes.messengerStatus === 'Sent') messengerStatus = 'Sent';
          else if (messengerStatus === 'None' && multiRes.messengerStatus !== 'None') {
            messengerStatus = multiRes.messengerStatus;
          }
          if (multiRes.pushStatus === 'Sent') pushStatus = 'Sent';
          else if (pushStatus === 'None' && multiRes.pushStatus !== 'None') {
            pushStatus = multiRes.pushStatus;
          }
        }
      } else {
        const personChannels =
          target.recipientType === 'student'
            ? collectStudentNotificationTargets(snap, target.recipientId)
            : collectTeacherNotificationTargets(snap, target.recipientId);
        resolvedPhone = target.recipientPhone || personChannels.phone;

        const multiRes = await dispatchAllEnabledChannels({
          snap,
          phone: allowWaDispatch ? resolvedPhone : '',
          messengerId: personChannels.messengerId,
          pushTokens: personChannels.pushTokens,
          title: subject,
          messageBn: formattedText,
          wantWhatsapp: allowWaDispatch && Boolean(resolvedPhone),
          wantMessenger: directMsgMessengerOn,
          wantPush: directMsgPushOn,
        });
        whatsappStatus = multiRes.whatsappStatus;
        messengerStatus = multiRes.messengerStatus;
        pushStatus = multiRes.pushStatus;
      }
      if (whatsappStatus === 'Sent') waSentCount += 1;
      lastWhatsappStatus = whatsappStatus;

      const docId = `msg_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
      const payload: Record<string, unknown> = {
        senderUid: actor.uid,
        senderName: portalSenderProf.senderName,
        senderRole: portalSenderProf.senderRole,
        recipientType: target.recipientType,
        recipientId: target.recipientId,
        recipientUid: target.recipientUid,
        recipientName: target.recipientName,
        recipientPhone: resolvedPhone,
        subject,
        body: messageBody,
        sendWhatsapp: allowWaDispatch,
        whatsappStatus,
        messengerStatus,
        pushStatus,
        read: false,
      };

      pending.push({
        id: `pmsg_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'message',
        docId,
        payload,
        createdAt: new Date().toISOString(),
      });
      newMsgs.push({ id: docId, ...payload, createdAt: new Date().toISOString() });

      if (sendAlerts && directMsgAllowed && (allowWaDispatch || directMsgMessengerOn || directMsgPushOn)) {
        enqueueServerQueueItem({
          notificationsArr: notifArr,
          pending,
          docId: `notif_${docId}`,
          eventId: docId,
          recipientName: target.recipientName,
          recipientPhone: resolvedPhone,
          studentId: target.recipientType === 'student' ? target.recipientId : '',
          templateType: 'Direct_Message',
          messageBn: formattedText,
          messageEn: formattedText,
          whatsappEnabled: allowWaDispatch,
          messengerEnabled: directMsgMessengerOn,
          pushEnabled: directMsgPushOn,
          whatsappStatus: allowWaDispatch ? (resolvedPhone ? whatsappStatus : 'Failed') : 'None',
          messengerStatus,
          pushStatus,
          errorReason: allowWaDispatch && !resolvedPhone ? 'Missing valid phone number' : '',
          createdBy: actor.uid,
        });
      }
    }

    writePortalPending(pending);
    writePortalSnapshot({
      ...snap,
      messages: [...newMsgs, ...(snap.messages || [])],
      notifications: notifArr,
    });

    res.json({ ok: true, count: newMsgs.length, waSentCount, whatsappStatus: lastWhatsappStatus });
  });

  // Portal Exam Marks Upsert/Delete (Teachers, Head Teacher, School Admin, Super Admin)
  app.post('/api/portal/exam-marks', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['exams_marks']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Exam marks permission required.' });
      return;
    }
    const items = Array.isArray(req.body?.items)
      ? (req.body.items as { docId: string; payload: Record<string, unknown> }[])
      : [];
    const deleteIds = Array.isArray(req.body?.deleteIds)
      ? (req.body.deleteIds as string[])
      : [];
    if (items.length === 0 && deleteIds.length === 0) {
      res.status(400).json({ error: 'Exam marks items or deleteIds required.' });
      return;
    }

    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const marksArr = [...(snap.examMarks || [])];

    for (const delId of deleteIds.slice(0, 100)) {
      const safeId = String(delId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      if (!safeId) continue;
      pending.push({
        id: `pemdel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'exam_mark_delete',
        docId: safeId,
        payload: {},
        createdAt: new Date().toISOString(),
      });
      const idx = marksArr.findIndex((m) => m.id === safeId);
      if (idx >= 0) marksArr.splice(idx, 1);
    }

    for (const item of items.slice(0, 200)) {
      const safeId = String(item.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      if (!safeId || !item.payload) continue;
      const payload = { ...item.payload, updatedBy: actor.uid };
      pending.push({
        id: `pem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'exam_mark',
        docId: safeId,
        payload,
        createdAt: new Date().toISOString(),
      });
      const idx = marksArr.findIndex((m) => m.id === safeId);
      const merged = { id: safeId, ...payload };
      if (idx >= 0) marksArr[idx] = merged;
      else marksArr.unshift(merged);
    }

    writePortalPending(pending);
    writePortalSnapshot({ ...snap, examMarks: marksArr });
    res.json({ ok: true, count: items.length, deleted: deleteIds.length });
  });

  // Portal Students Upsert (Receptionist, Head Teacher, School Admin, Super Admin)
  app.post('/api/portal/students', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['students_admission']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Student admission permission required.' });
      return;
    }
    const docId = String(req.body?.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const payload = (req.body?.payload || {}) as Record<string, unknown>;
    if (!docId || !payload.nameBn) {
      res.status(400).json({ error: 'Student docId and payload required.' });
      return;
    }

    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const studentsArr = [...(snap.students || [])];
    const qrTokensArr = [...(snap.qrTokens || [])];

    const merged = { id: docId, ...payload };
    const idx = studentsArr.findIndex((s) => s.id === docId);
    if (idx >= 0) studentsArr[idx] = merged;
    else studentsArr.unshift(merged);

    if (req.body?.qrToken && typeof req.body.qrToken === 'object') {
      const qr = req.body.qrToken as Record<string, unknown>;
      const qId = String(qr.id || qr.token || docId);
      const qrMerged = { ...qr, id: qId };
      const qIdx = qrTokensArr.findIndex((q) => q.id === qId || q.studentId === docId);
      if (qIdx >= 0) qrTokensArr[qIdx] = qrMerged;
      else qrTokensArr.unshift(qrMerged);
      pending.push({
        id: `pqr_tok_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'qr_token_upsert',
        docId: qId,
        payload: qrMerged,
        createdAt: new Date().toISOString(),
      });
    }

    pending.push({
      id: `pstu_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'student_upsert',
      docId,
      payload,
      createdAt: new Date().toISOString(),
    });

    const creds = readPortalCredentials();
    let credsChanged = false;
    const stuCred = req.body?.portalCredential as
      | { userId?: string; password?: string; displayName?: string }
      | undefined;
    if (stuCred?.userId && stuCred.userId.trim().length >= 3) {
      const uidRaw = stuCred.userId.trim().slice(0, 80);
      const key = uidRaw.toLowerCase();
      const existing = creds[key];
      if (!existing || existing.recordId === docId) {
        for (const [k, v] of Object.entries(creds)) {
          if (v.recordId === docId && v.role === 'student' && k !== key) delete creds[k];
        }
        const passTrim = (stuCred.password || '').trim();
        if (passTrim.length >= 6 || existing) {
          const { salt, hash } =
            passTrim.length >= 6
              ? await hashPortalPassword(passTrim)
              : { salt: existing.salt, hash: existing.passwordHash };
          creds[key] = {
            userId: uidRaw,
            role: 'student',
            recordId: docId,
            linkedStudentIds: [docId],
            displayName: stuCred.displayName || String(payload.nameBn || uidRaw),
            className: String(payload.className || ''),
            section: String(payload.section || ''),
            salt,
            passwordHash: hash,
            updatedAt: new Date().toISOString(),
            updatedBy: actor.email,
          };
          credsChanged = true;
        }
      }
    }

    const parCred = req.body?.parentCredential as
      | { userId?: string; password?: string; displayName?: string }
      | undefined;
    if (parCred?.userId && parCred.userId.trim().length >= 3) {
      const uidRaw = parCred.userId.trim().slice(0, 80);
      const key = uidRaw.toLowerCase();
      const parentRecId = `parent_${docId}`;
      const existing = creds[key];
      if (!existing || existing.recordId === parentRecId) {
        for (const [k, v] of Object.entries(creds)) {
          if (v.recordId === parentRecId && v.role === 'parent' && k !== key) delete creds[k];
        }
        const passTrim = (parCred.password || '').trim();
        if (passTrim.length >= 6 || existing) {
          const { salt, hash } =
            passTrim.length >= 6
              ? await hashPortalPassword(passTrim)
              : { salt: existing.salt, hash: existing.passwordHash };
          creds[key] = {
            userId: uidRaw,
            role: 'parent',
            recordId: parentRecId,
            linkedStudentIds: [docId],
            displayName: parCred.displayName || String(payload.guardianName || uidRaw),
            salt,
            passwordHash: hash,
            updatedAt: new Date().toISOString(),
            updatedBy: actor.email,
          };
          credsChanged = true;
        }
      }
    }
    if (credsChanged) writePortalCredentials(creds);

    writePortalPending(pending);
    const updatedSnap = { ...snap, students: studentsArr, qrTokens: qrTokensArr };
    writePortalSnapshot({
      ...updatedSnap,
      schoolSummary: buildServerSchoolSummary(updatedSnap, snap.schoolSummary),
    });
    res.json({ ok: true, id: docId });
  });

  // Portal Teachers/Staff Upsert (Head Teacher, School Admin, Super Admin)
  app.post('/api/portal/teachers', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['teachers_manage', 'system_settings']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Teachers/staff management permission required.' });
      return;
    }
    const docId = String(req.body?.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const payload = (req.body?.payload || {}) as Record<string, unknown>;
    if (!docId || !payload.nameBn) {
      res.status(400).json({ error: 'Teacher docId and payload required.' });
      return;
    }

    const reqRole = String(payload.roleType || 'teacher');
    if (reqRole === 'super_admin' && actor.role !== 'super_admin') {
      res.status(403).json({ error: 'Only Super Admin can create or edit Super Admin accounts.' });
      return;
    }

    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const teachersArr = [...(snap.teachers || [])];
    const merged = { id: docId, ...payload };
    const idx = teachersArr.findIndex((t) => t.id === docId);
    if (idx >= 0) teachersArr[idx] = merged;
    else teachersArr.unshift(merged);

    pending.push({
      id: `ptch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'teacher_upsert',
      docId,
      payload,
      createdAt: new Date().toISOString(),
    });

    const cred = req.body?.portalCredential as
      | { userId?: string; password?: string; role?: string; displayName?: string; linkedStudentIds?: string[] }
      | undefined;
    if (cred?.userId && cred.userId.trim().length >= 3) {
      const uidRaw = cred.userId.trim().slice(0, 80);
      const key = uidRaw.toLowerCase();
      const targetRole: PortalRole = VALID_PORTAL_ROLES.has((cred.role || reqRole) as PortalRole)
        ? ((cred.role || reqRole) as PortalRole)
        : 'teacher';
      if (targetRole === 'super_admin' && actor.role !== 'super_admin') {
        res.status(403).json({ error: 'Only Super Admin can assign Super Admin credentials.' });
        return;
      }
      const creds = readPortalCredentials();
      const existing = creds[key];
      if (existing && existing.recordId !== docId) {
        res.status(409).json({ error: 'This User ID is already assigned to another record.' });
        return;
      }
      for (const [k, v] of Object.entries(creds)) {
        if (v.recordId === docId && k !== key) delete creds[k];
      }
      const passTrim = (cred.password || '').trim();
      if (passTrim.length >= 6 || existing) {
        const { salt, hash } =
          passTrim.length >= 6
            ? await hashPortalPassword(passTrim)
            : { salt: existing.salt, hash: existing.passwordHash };
        creds[key] = {
          userId: uidRaw,
          role: targetRole,
          recordId: docId,
          linkedStudentIds: Array.isArray(cred.linkedStudentIds)
            ? cred.linkedStudentIds
            : (payload.linkedStudentIds as string[] | undefined) || existing?.linkedStudentIds,
          displayName: cred.displayName || String(payload.nameBn || uidRaw),
          subject: String(payload.subject || ''),
          salt,
          passwordHash: hash,
          updatedAt: new Date().toISOString(),
          updatedBy: actor.email,
        };
        writePortalCredentials(creds);
      }
    }

    const qrTokensArr = [...(snap.qrTokens || [])];
    if (req.body?.qrToken && typeof req.body.qrToken === 'object') {
      const qr = req.body.qrToken as Record<string, unknown>;
      const qId = String(qr.id || qr.token || docId);
      if (req.body?.deactivatePreviousQr) {
        for (let qi = 0; qi < qrTokensArr.length; qi += 1) {
          const prevQr = qrTokensArr[qi] as Record<string, unknown>;
          if (prevQr.studentId === docId && prevQr.active !== false) {
            const oldId = String(prevQr.id || prevQr.token || '');
            const updatedOld: Record<string, unknown> = { ...prevQr, id: oldId, active: false };
            qrTokensArr[qi] = updatedOld;
            if (oldId) {
              pending.push({
                id: `pqr_old_${Date.now()}_${qi}`,
                kind: 'qr_token_upsert',
                docId: oldId,
                payload: updatedOld,
                createdAt: new Date().toISOString(),
              });
            }
          }
        }
      }
      const qrMerged = { ...qr, id: qId };
      const qIdx = qrTokensArr.findIndex((q) => q.id === qId || q.studentId === docId);
      if (qIdx >= 0 && !req.body?.deactivatePreviousQr) qrTokensArr[qIdx] = qrMerged;
      else qrTokensArr.unshift(qrMerged);
      pending.push({
        id: `pqr_tch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'qr_token_upsert',
        docId: qId,
        payload: qrMerged,
        createdAt: new Date().toISOString(),
      });
    }

    writePortalPending(pending);
    const updatedSnap = { ...snap, teachers: teachersArr, qrTokens: qrTokensArr };
    writePortalSnapshot({
      ...updatedSnap,
      schoolSummary: buildServerSchoolSummary(updatedSnap, snap.schoolSummary),
    });
    res.json({ ok: true, id: docId });
  });

  // Portal Fees Collect/Update/Delete (Accountant, Receptionist, Head Teacher, School Admin, Super Admin)
  app.post('/api/portal/fees', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['finance_fees']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Fee management permission required.' });
      return;
    }
    const action = req.body?.action === 'delete' ? 'delete' : 'upsert';
    const docId = String(req.body?.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    if (!docId) {
      res.status(400).json({ error: 'Fee docId required.' });
      return;
    }
    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const feesArr = [...(snap.fees || [])];

    if (action === 'delete') {
      const idx = feesArr.findIndex((f) => f.id === docId);
      if (idx >= 0) feesArr.splice(idx, 1);
      pending.push({
        id: `pfeedel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'fee_delete',
        docId,
        payload: {},
        createdAt: new Date().toISOString(),
      });
    } else {
      const payload = (req.body?.payload || {}) as Record<string, unknown>;
      const merged = { id: docId, ...payload };
      const idx = feesArr.findIndex((f) => f.id === docId);
      if (idx >= 0) feesArr[idx] = merged;
      else feesArr.unshift(merged);
      pending.push({
        id: `pfee_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'fee_upsert',
        docId,
        payload,
        createdAt: new Date().toISOString(),
      });
    }

    let waStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = 'None';
    if (req.body?.sendWhatsapp && req.body?.messageBn && req.body?.phone) {
      waStatus = await dispatchWhatsAppText(req.body.phone, String(req.body.messageBn));
    }

    writePortalPending(pending);
    writePortalSnapshot({ ...snap, fees: feesArr });
    res.json({ ok: true, id: docId, whatsappStatus: waStatus });
  });

  // Portal Finance Ledger Add/Update/Delete (Accountant, Head Teacher, School Admin, Super Admin)
  app.post('/api/portal/ledger', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['finance_ledger']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Finance ledger permission required.' });
      return;
    }
    const action = req.body?.action === 'delete' ? 'delete' : 'upsert';
    const docId = String(req.body?.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    if (!docId) {
      res.status(400).json({ error: 'Ledger docId required.' });
      return;
    }
    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const ledgerArr = [...(snap.ledger || [])];

    if (action === 'delete') {
      const idx = ledgerArr.findIndex((l) => l.id === docId);
      if (idx >= 0) ledgerArr.splice(idx, 1);
      pending.push({
        id: `pldgdel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'ledger_delete',
        docId,
        payload: {},
        createdAt: new Date().toISOString(),
      });
    } else {
      const payload = (req.body?.payload || {}) as Record<string, unknown>;
      const merged = { id: docId, ...payload };
      const idx = ledgerArr.findIndex((l) => l.id === docId);
      if (idx >= 0) ledgerArr[idx] = merged;
      else ledgerArr.unshift(merged);
      pending.push({
        id: `pldg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'ledger_upsert',
        docId,
        payload,
        createdAt: new Date().toISOString(),
      });
    }

    writePortalPending(pending);
    writePortalSnapshot({ ...snap, ledger: ledgerArr });
    res.json({ ok: true, id: docId });
  });

  // Portal QR Scan Event Creator (Scanner Device, Teacher, Receptionist, Admins)
  app.post('/api/portal/qr-scan', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['qr_scan']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'QR scan permission required.' });
      return;
    }
    const qrValue =
      typeof req.body?.qrValue === 'string'
        ? req.body.qrValue.trim()
        : typeof req.body?.rawToken === 'string'
          ? req.body.rawToken.trim()
          : '';
    const directStudentId = typeof req.body?.studentId === 'string' ? req.body.studentId.trim() : '';
    const snap = readPortalSnapshot();

    let resolvedPersonId = directStudentId;
    let matchedQr: Record<string, unknown> | undefined;
    if (!resolvedPersonId && qrValue) {
      matchedQr = (snap.qrTokens || []).find(
        (q) =>
          q.active !== false &&
          (String(q.token || '').trim() === qrValue ||
            String(q.tokenValue || '').trim() === qrValue)
      );
      if (matchedQr) resolvedPersonId = String(matchedQr.studentId || '');
    }
    if (!resolvedPersonId && qrValue) {
      const byCode = (snap.students || []).find(
        (s) =>
          String(s.studentCode || '').trim().toLowerCase() === qrValue.toLowerCase() ||
          String(s.id || '').trim() === qrValue
      );
      if (byCode) resolvedPersonId = String(byCode.id || '');
    }
    if (!resolvedPersonId && qrValue) {
      const byTchCode = (snap.teachers || []).find(
        (t) =>
          String(t.teacherCode || '').trim().toLowerCase() === qrValue.toLowerCase() ||
          String(t.id || '').trim() === qrValue
      );
      if (byTchCode) resolvedPersonId = String(byTchCode.id || '');
    }

    const student = (snap.students || []).find((s) => s.id === resolvedPersonId);
    const teacher = !student
      ? (snap.teachers || []).find((t) => t.id === resolvedPersonId)
      : undefined;
    const holderType = String(
      matchedQr?.holderType || (teacher ? teacher.roleType || 'teacher' : 'student')
    );

    if (!student && !teacher && !matchedQr) {
      res.status(404).json({ error: 'Valid student or staff QR code not found.' });
      return;
    }

    const cooldownSec = Math.max(
      5,
      Number(snap.settings?.duplicateScanWindowSec || snap.settings?.duplicateScanCooldownSec || 120)
    );
    const nowMs = Date.now();
    const attArr = [...(snap.attendance || [])];
    const recentDup = attArr.find((a) => {
      if (a.studentId !== resolvedPersonId) return false;
      if (typeof a.timestamp === 'string') {
        const diff = nowMs - new Date(a.timestamp).getTime();
        if (diff >= 0 && diff < cooldownSec * 1000) return true;
      }
      const opSuffix = Number(String(a.operationId || '').split('_').pop() || 0);
      if (Number.isFinite(opSuffix) && opSuffix > 1_000_000_000_000) {
        const diff = nowMs - opSuffix;
        if (diff >= 0 && diff < cooldownSec * 1000) return true;
      }
      return false;
    });
    if (recentDup) {
      res.status(409).json({
        error: `ডুপ্লিকেট স্ক্যান: ${cooldownSec} সেকেন্ডের মধ্যে আবার স্ক্যান করা যাবে না।`,
        duplicate: true,
        student: {
          id: resolvedPersonId,
          nameBn: student?.nameBn || teacher?.nameBn || matchedQr?.nameBn || '',
          className: student?.className || matchedQr?.className || '',
          section: student?.section || matchedQr?.section || '',
          roll: student?.roll || matchedQr?.roll || '',
        },
      });
      return;
    }

    const today =
      typeof req.body?.date === 'string' && req.body.date
        ? req.body.date
        : new Date().toISOString().split('T')[0];
    const timeLabel =
      typeof req.body?.timeLabel === 'string' && req.body.timeLabel
        ? req.body.timeLabel
        : new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const eventType =
      typeof req.body?.eventType === 'string'
        ? req.body.eventType
        : typeof req.body?.scanMode === 'string'
          ? req.body.scanMode
          : 'Entry';
    const operationId = `qr_${resolvedPersonId}_${eventType}_${nowMs}`;
    const docId = operationId;
    const scannerId =
      typeof req.body?.scannerId === 'string'
        ? req.body.scannerId
        : typeof req.body?.deviceId === 'string'
          ? req.body.deviceId
          : actor.recordId || 'portal_scanner';
    const scannerName =
      typeof req.body?.deviceName === 'string' ? req.body.deviceName : 'Web Kiosk Scanner';

    const personCode = String(
      student?.studentCode || teacher?.teacherCode || matchedQr?.studentCode || resolvedPersonId
    ).slice(0, 40);
    const personNameBn = String(
      student?.nameBn || teacher?.nameBn || matchedQr?.nameBn || ''
    ).slice(0, 160);
    const personNameEn = String(
      student?.nameEn || teacher?.nameEn || matchedQr?.nameEn || ''
    ).slice(0, 160);
    const personClass = String(
      student?.className || matchedQr?.className || (teacher ? 'Faculty' : '')
    ).slice(0, 40);
    const personSection = String(
      student?.section || matchedQr?.section || teacher?.designationBn || ''
    ).slice(0, 40);

    const payload: Record<string, unknown> = {
      personType: holderType,
      studentId: resolvedPersonId,
      studentCode: personCode,
      studentNameBn: personNameBn,
      studentNameEn: personNameEn,
      className: personClass,
      section: personSection,
      date: today,
      timeLabel,
      eventType,
      timestamp: new Date().toISOString(),
      status: 'Present',
      source: 'QR_Scan',
      deviceId: scannerId,
      deviceName: scannerName,
      qrToken: qrValue || String(matchedQr?.token || ''),
      operationId,
      isLate: Boolean(req.body?.isLate),
      isEarlyExit: Boolean(req.body?.isEarlyExit),
      recordedBy: actor.uid,
    };

    const eventTimeIso = typeof req.body?.eventTime === 'string' && req.body.eventTime ? req.body.eventTime : new Date().toISOString();
    const serverSyncTimeIso = new Date().toISOString();
    payload.eventTime = eventTimeIso;
    payload.serverSyncTime = serverSyncTimeIso;

    const pending = readPortalPending();
    pending.push({
      id: `pqr_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'attendance',
      docId,
      payload,
      createdAt: serverSyncTimeIso,
    });
    attArr.unshift({ id: docId, ...payload });

    const scannersArr = [...(snap.scanners || [])];
    const scIdx = scannersArr.findIndex((sc) => sc.id === scannerId);
    if (scIdx >= 0) {
      scannersArr[scIdx] = { ...scannersArr[scIdx], online: true, lastSeenAt: serverSyncTimeIso };
      pending.push({
        id: `psc_${nowMs}`,
        kind: 'scanner_upsert',
        docId: scannerId,
        payload: scannersArr[scIdx],
        createdAt: serverSyncTimeIso,
      });
    }

    const qrTplKey =
      holderType === 'student'
        ? eventType === 'Exit'
          ? 'studentExitBn'
          : 'studentEntryBn'
        : 'staffScanBn';
    const qrTplAllowed = isServerTemplateAllowed(snap.settings, qrTplKey);
    const qrWaAllowed = isServerWhatsappTemplateEnabled(snap.settings, qrTplKey);
    const qrMessengerOn = Boolean(snap.settings?.messengerEnabled);
    const qrPushOn = Boolean(snap.settings?.pushEnabled);
    const shouldSendAlerts = req.body?.sendAlerts !== false;
    const notifArr = [...(snap.notifications || [])];
    let waStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = 'None';
    let messengerStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = 'None';
    let pushStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = 'None';
    const defaultMsg = `${personNameBn} (${today}) — উপস্থিতি নিশ্চিত (${eventType === 'Exit' ? 'প্রস্থান' : 'প্রবেশ'})`;
    const msg =
      typeof req.body?.whatsappMessage === 'string' && req.body.whatsappMessage.trim()
        ? req.body.whatsappMessage.trim()
        : defaultMsg;
    const msgEn =
      typeof req.body?.messageEn === 'string' && req.body.messageEn.trim()
        ? req.body.messageEn.trim()
        : `${personNameEn || personNameBn} (${today} ${timeLabel}) — ${eventType === 'Exit' ? 'Gate Out' : 'Gate In'}`;

    if (qrTplAllowed && shouldSendAlerts) {
      const targets =
        holderType === 'student'
          ? collectStudentNotificationTargets(snap, resolvedPersonId)
          : collectTeacherNotificationTargets(snap, resolvedPersonId);
      const wantWa = Boolean(
        req.body?.sendWhatsapp !== false &&
          qrWaAllowed &&
          (holderType === 'student'
            ? Boolean(student && student.guardianOptIn && targets.phone)
            : Boolean(targets.phone))
      );
      const multiRes = await dispatchAllEnabledChannels({
        snap,
        phone: targets.phone,
        messengerId: targets.messengerId,
        pushTokens: targets.pushTokens,
        messageBn: msg,
        wantWhatsapp: wantWa,
        wantMessenger: qrMessengerOn,
        wantPush: qrPushOn,
      });
      waStatus = multiRes.whatsappStatus;
      messengerStatus = multiRes.messengerStatus;
      pushStatus = multiRes.pushStatus;

      const waQueued = Boolean(qrWaAllowed && (holderType !== 'student' || !student || student.guardianOptIn !== false));
      if (waQueued || qrMessengerOn || qrPushOn) {
        enqueueServerQueueItem({
          notificationsArr: notifArr,
          pending,
          docId: `notif_${operationId}`,
          eventId: operationId,
          recipientName:
            holderType === 'student'
              ? String(student?.guardianName || personNameBn || 'Guardian')
              : String(personNameBn || 'Staff'),
          recipientPhone: targets.phone,
          studentId: holderType === 'student' ? resolvedPersonId : '',
          templateType: eventType === 'Exit' ? 'Attendance_Exit_Evaluation' : 'Attendance_Entry',
          messageBn: msg,
          messageEn: msgEn,
          whatsappEnabled: waQueued,
          messengerEnabled: qrMessengerOn,
          pushEnabled: qrPushOn,
          whatsappStatus: waQueued ? (wantWa ? waStatus : targets.phone ? 'Pending' : 'Failed') : 'None',
          messengerStatus,
          pushStatus,
          errorReason: waQueued && !targets.phone ? 'Missing valid phone number' : '',
          createdBy: actor.uid,
        });
      }
    }

    writePortalPending(pending);
    let updatedSnap: Record<string, any> = {
      ...snap,
      attendance: attArr,
      scanners: scannersArr,
      notifications: notifArr,
    };

    if (shouldSendAlerts) {
      const gateAlertRes = await recordGateScanNotificationsNode(
        {
          app,
          readPortalSnapshot: () => readPortalSnapshot() as Record<string, any>,
          writePortalSnapshot: (next) => writePortalSnapshot(next as PortalSnapshot),
          verifyPortalToken,
          verifyAuthenticatedUser,
          getSuperAdminEmail,
          buildNodeRuntimeEnv,
          getEffectiveIntegrations,
          ensureServerVapidKeys,
        },
        {
          snap: updatedSnap,
          student: student || null,
          teacher: teacher || null,
          holderType,
          eventType,
          operationId,
          today,
          timeLabel,
          eventTimeIso,
          serverSyncTimeIso,
          personCode,
          personNameBn,
          personNameEn,
          messageBn: msg,
          messageEn: msgEn,
        }
      );
      updatedSnap = gateAlertRes.snap;
      if (gateAlertRes.pushStatus !== 'None') pushStatus = gateAlertRes.pushStatus as 'None' | 'Pending' | 'Sent' | 'Failed';
    }

    writePortalSnapshot({
      ...(updatedSnap as PortalSnapshot),
      schoolSummary: buildServerSchoolSummary(updatedSnap as PortalSnapshot, snap.schoolSummary),
    });
    res.json({
      ok: true,
      event: { id: docId, ...payload },
      student: {
        id: resolvedPersonId,
        nameBn: personNameBn,
        nameEn: personNameEn,
        className: personClass,
        section: personSection,
        roll: student?.roll || matchedQr?.roll || '',
        studentCode: personCode,
      },
      whatsappStatus: waStatus,
      messengerStatus,
      pushStatus,
    });
  });

  // Portal Scanner Device Registration / Status Update (Scanner Device, Admins)
  app.post('/api/portal/scanner-device', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['scanner_status', 'qr_scan']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Scanner status permission required.' });
      return;
    }
    const docId = String(req.body?.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const payload = (req.body?.payload || {}) as Record<string, unknown>;
    if (!docId) {
      res.status(400).json({ error: 'Scanner docId required.' });
      return;
    }
    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const scannersArr = [...(snap.scanners || [])];
    const merged = { id: docId, ...payload };
    const idx = scannersArr.findIndex((s) => s.id === docId);
    if (idx >= 0) scannersArr[idx] = merged;
    else scannersArr.unshift(merged);

    pending.push({
      id: `psc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'scanner_upsert',
      docId,
      payload,
      createdAt: new Date().toISOString(),
    });
    writePortalPending(pending);
    writePortalSnapshot({ ...snap, scanners: scannersArr });
    res.json({ ok: true, id: docId });
  });

  // Portal School / System Settings Update (enforces system_settings for rolePermissions/userPermissionOverrides)
  app.post('/api/portal/settings', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['settings_manage', 'system_settings']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Settings permission required.' });
      return;
    }
    const incoming = { ...((req.body?.payload || {}) as Record<string, unknown>) };
    const canManageSystem = Boolean(actor.isPrimarySuperAdmin || actor.perms.has('system_settings'));
    if (!canManageSystem) {
      delete incoming.rolePermissions;
      delete incoming.userPermissionOverrides;
    }

    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const nextSettings = { ...(snap.settings || {}), ...incoming };
    pending.push({
      id: `pset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'settings_upsert',
      docId: 'main',
      payload: incoming,
      createdAt: new Date().toISOString(),
    });
    writePortalPending(pending);
    const updatedSnap = { ...snap, settings: nextSettings };
    writePortalSnapshot({
      ...updatedSnap,
      schoolSummary: buildServerSchoolSummary(updatedSnap, snap.schoolSummary),
    });
    invalidateLiveSettingsCache();
    res.json({ ok: true });
  });

  // Portal Notices & Banners Upsert/Delete (Head Teacher, School Admin, Super Admin)
  app.post('/api/portal/notices', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['notices_manage']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Notices management permission required.' });
      return;
    }
    const action = req.body?.action === 'delete' ? 'delete' : 'upsert';
    const docId = String(req.body?.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    if (!docId) {
      res.status(400).json({ error: 'Notice docId required.' });
      return;
    }
    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const noticesArr = [...(snap.notices || [])];
    const notifArr = [...(snap.notifications || [])];
    if (action === 'delete') {
      const idx = noticesArr.findIndex((n) => n.id === docId);
      if (idx >= 0) noticesArr.splice(idx, 1);
      pending.push({
        id: `pntdel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'notice_delete',
        docId,
        payload: {},
        createdAt: new Date().toISOString(),
      });
    } else {
      const payload = (req.body?.payload || {}) as Record<string, unknown>;
      const merged = { id: docId, ...payload };
      const idx = noticesArr.findIndex((n) => n.id === docId);
      if (idx >= 0) noticesArr[idx] = merged;
      else noticesArr.unshift(merged);
      pending.push({
        id: `pnt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'notice_upsert',
        docId,
        payload,
        createdAt: new Date().toISOString(),
      });
    }

    if (
      action !== 'delete' &&
      req.body?.payload?.status === 'Published' &&
      isServerTemplateAllowed(snap.settings, 'noticeAlertBn')
    ) {
      const p = req.body.payload as Record<string, unknown>;
      const tplRaw =
        (snap.settings?.whatsappTemplates as Record<string, string> | undefined)?.noticeAlertBn ||
        'নতুন নোটিশ: {title}। প্রকাশের তারিখ: {date}।';
      const vars: Record<string, string> = {
        title: String(p.titleBn || p.titleEn || ''),
        date: String(p.publishDate || ''),
        category: String(p.category || ''),
        audience: String(p.audience || 'All'),
        school: String(snap.settings?.nameBn || ''),
      };
      const noticeText = tplRaw
        .replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, tok: string) => vars[tok] ?? '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      if (noticeText) {
        const audience = String(p.audience || 'All');
        const targetClass = String(p.targetClass || '').trim();
        const pushSet = new Set<string>();
        const psidSet = new Set<string>();
        if (audience === 'All' || audience === 'Teachers') {
          (snap.teachers || []).forEach((t) => {
            const tid = String(t.id || '');
            const psid = String(t.messengerId || snap.messengerIdsMap?.[tid] || '').trim();
            if (psid) psidSet.add(psid);
            ((Array.isArray(t.pushTokens) ? t.pushTokens : []) as string[]).forEach((tk) => tk && pushSet.add(tk));
            (snap.pushTokensMap?.[tid] || []).forEach((tk) => tk && pushSet.add(tk));
          });
        }
        if (audience === 'All' || audience === 'Students' || audience === 'Guardians') {
          (snap.students || []).forEach((s) => {
            if (s.status === 'Transferred') return;
            if (targetClass && String(s.className || '') !== targetClass) return;
            const sid = String(s.id || '');
            const psid = String(s.guardianMessengerId || snap.messengerIdsMap?.[sid] || snap.messengerIdsMap?.[`parent_${sid}`] || '').trim();
            if (psid) psidSet.add(psid);
            ((Array.isArray(s.pushTokens) ? s.pushTokens : []) as string[]).forEach((tk) => tk && pushSet.add(tk));
            (snap.pushTokensMap?.[sid] || []).forEach((tk) => tk && pushSet.add(tk));
          });
        }

        const waOn = isServerWhatsappTemplateEnabled(snap.settings, 'noticeAlertBn');
        const msOn = Boolean(snap.settings?.messengerEnabled);
        const puOn = Boolean(snap.settings?.pushEnabled);
        let noticePushStatus: QueueChannelStatus = puOn ? (pushSet.size > 0 ? 'Pending' : 'None') : 'None';
        let noticeMessengerStatus: QueueChannelStatus = msOn ? (psidSet.size > 0 ? 'Pending' : 'None') : 'None';

        if (puOn && pushSet.size > 0) {
          noticePushStatus = await dispatchPushToTokens(
            Array.from(pushSet),
            String(p.titleBn || 'নতুন নোটিশ'),
            noticeText
          );
        }
        if (msOn && psidSet.size > 0) {
          let anySent = false;
          for (const psid of Array.from(psidSet).slice(0, 60)) {
            const st = await dispatchMessengerText(psid, noticeText);
            if (st === 'Sent') anySent = true;
            else if (noticeMessengerStatus === 'Pending' || noticeMessengerStatus === 'None') {
              noticeMessengerStatus = st;
            }
          }
          if (anySent) noticeMessengerStatus = 'Sent';
        }

        if (waOn || msOn || puOn) {
          enqueueServerQueueItem({
            notificationsArr: notifArr,
            pending,
            docId: `notif_notice_${docId}`,
            eventId: `notice_${docId}`,
            recipientName: `${audience}${targetClass ? ` (${targetClass})` : ''}`,
            recipientPhone: '',
            templateType: 'Notice',
            messageBn: noticeText,
            messageEn: String(p.titleEn || p.titleBn || noticeText),
            whatsappEnabled: waOn,
            messengerEnabled: msOn,
            pushEnabled: puOn,
            whatsappStatus: waOn ? 'Pending' : 'None',
            messengerStatus: noticeMessengerStatus,
            pushStatus: noticePushStatus,
            createdBy: actor.uid,
          });
        }
      }
    }

    writePortalPending(pending);
    const updatedSnap = { ...snap, notices: noticesArr, notifications: notifArr };
    writePortalSnapshot({
      ...updatedSnap,
      schoolSummary: buildServerSchoolSummary(updatedSnap, snap.schoolSummary),
    });

    res.json({ ok: true, id: docId });
  });

  // Portal Notification Queue management (delete single item, clear all, or update delivery status)
  app.post('/api/portal/notifications', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['settings_manage', 'system_settings']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Queue management permission required.' });
      return;
    }

    const action = String(req.body?.action || 'update');
    const snap = readPortalSnapshot();
    const pending = readPortalPending();
    let notifArr = [...(snap.notifications || [])];

    if (action === 'clear') {
      const nowIso = new Date().toISOString();
      for (const item of notifArr) {
        const nid = String(item.id || '').trim();
        if (!nid) continue;
        pending.push({
          id: `pndel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: 'notification_delete',
          docId: nid,
          payload: {},
          createdAt: nowIso,
        });
      }
      notifArr = [];
      writePortalPending(pending);
      writePortalSnapshot({ ...snap, notifications: notifArr });
      res.json({ ok: true, count: 0 });
      return;
    }

    const docId = String(req.body?.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
    if (!docId) {
      res.status(400).json({ error: 'Notification docId required.' });
      return;
    }

    if (action === 'delete') {
      notifArr = notifArr.filter((n) => n.id !== docId);
      pending.push({
        id: `pndel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'notification_delete',
        docId,
        payload: {},
        createdAt: new Date().toISOString(),
      });
      writePortalPending(pending);
      writePortalSnapshot({ ...snap, notifications: notifArr });
      res.json({ ok: true, id: docId });
      return;
    }

    const existing = notifArr.find((n) => n.id === docId);
    if (!existing) {
      res.status(404).json({ error: 'Notification queue item not found.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const validStatus = (v: unknown, fallback: string) =>
      v === 'Pending' || v === 'Sent' || v === 'Delivered' || v === 'Failed' ? v : fallback;
    const validSubStatus = (v: unknown, fallback: string) =>
      v === 'None' || v === 'Pending' || v === 'Sent' || v === 'Failed' ? v : fallback;

    const nowIso = new Date().toISOString();
    const safeStudentId = String(existing.studentId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
    const updatedPayload: Record<string, unknown> = {
      eventId: String(existing.eventId || docId).slice(0, 128),
      recipientName: String(existing.recipientName || 'Recipient').slice(0, 160) || 'Recipient',
      recipientPhone: String(
        body.recipientPhone !== undefined ? body.recipientPhone : existing.recipientPhone || ''
      ).slice(0, 40),
      ...(safeStudentId ? { studentId: safeStudentId } : {}),
      channel: existing.channel || 'WhatsApp',
      templateType: existing.templateType || 'Direct_Message',
      messageBn:
        String(body.messageBn !== undefined ? body.messageBn : existing.messageBn || '')
          .trim()
          .slice(0, 1000) || 'School alert',
      messageEn:
        String(body.messageEn !== undefined ? body.messageEn : existing.messageEn || '')
          .trim()
          .slice(0, 1000) || 'School alert',
      status: validStatus(body.status, String(existing.status || 'Pending')),
      messengerStatus: validSubStatus(body.messengerStatus, String(existing.messengerStatus || 'None')),
      pushStatus: validSubStatus(body.pushStatus, String(existing.pushStatus || 'None')),
      errorReason: String(
        body.errorReason !== undefined ? body.errorReason : existing.errorReason || ''
      ).slice(0, 300),
      ...(existing.ownerUid ? { ownerUid: String(existing.ownerUid).slice(0, 128) } : {}),
      ...(existing.parentUid ? { parentUid: String(existing.parentUid).slice(0, 128) } : {}),
    };

    const mergedSnap = {
      ...existing,
      ...updatedPayload,
      id: docId,
      updatedAt: nowIso,
    };
    notifArr = notifArr.map((n) => (n.id === docId ? mergedSnap : n));
    pending.push({
      id: `pnupd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'notification',
      docId,
      payload: updatedPayload,
      createdAt: nowIso,
    });
    writePortalPending(pending);
    writePortalSnapshot({ ...snap, notifications: notifArr });
    res.json({ ok: true, id: docId, item: mergedSnap });
  });

  // Portal Banners Upsert/Toggle/Delete (Head Teacher, School Admin, Super Admin)
  app.post('/api/portal/banners', async (req: Request, res: Response) => {
    const actor = await requireActorPermission(req, ['notices_manage']);
    if (!actor || actor.kind !== 'portal') {
      res.status(403).json({ error: 'Banner management permission required.' });
      return;
    }
    const action = req.body?.action === 'delete' ? 'delete' : 'upsert';
    const docId = String(req.body?.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    if (!docId) {
      res.status(400).json({ error: 'Banner docId required.' });
      return;
    }
    const pending = readPortalPending();
    const snap = readPortalSnapshot();
    const bannersArr = [...(snap.banners || [])];
    if (action === 'delete') {
      const idx = bannersArr.findIndex((b) => b.id === docId);
      if (idx >= 0) bannersArr.splice(idx, 1);
      pending.push({
        id: `pbndel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'banner_delete',
        docId,
        payload: {},
        createdAt: new Date().toISOString(),
      });
    } else {
      const payload = (req.body?.payload || {}) as Record<string, unknown>;
      const existing = bannersArr.find((b) => b.id === docId) || {};
      const merged = { ...existing, ...payload, id: docId };
      const idx = bannersArr.findIndex((b) => b.id === docId);
      if (idx >= 0) bannersArr[idx] = merged;
      else bannersArr.unshift(merged);
      pending.push({
        id: `pbn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'banner_upsert',
        docId,
        payload,
        createdAt: new Date().toISOString(),
      });
    }
    writePortalPending(pending);
    const updatedSnap = { ...snap, banners: bannersArr };
    writePortalSnapshot({
      ...updatedSnap,
      schoolSummary: buildServerSchoolSummary(updatedSnap, snap.schoolSummary),
    });
    res.json({ ok: true, id: docId });
  });

  // Library PDF Upload (Staff/Teacher/Admin only, magic-byte verified, path confined)
  app.post(
    '/api/library/upload-pdf',
    express.raw({ type: 'application/pdf', limit: '20mb' }),
    async (req: Request, res: Response) => {
      const actor = await resolveAnyActor(req);
      if (!actor || actor.role === 'student' || actor.role === 'parent' || actor.role === 'scanner') {
        res.status(403).json({ error: 'Teacher or Admin authorization required to upload PDFs.' });
        return;
      }

      const buf = req.body as Buffer;
      if (!Buffer.isBuffer(buf) || buf.length < 16 || buf.length > 20 * 1024 * 1024) {
        res.status(400).json({ error: 'Valid PDF file (up to 20 MB) is required.' });
        return;
      }

      if (buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
        res.status(400).json({ error: 'Invalid PDF file signature.' });
        return;
      }

      const rawOriginal =
        typeof req.headers['x-file-name'] === 'string'
          ? decodeURIComponent(req.headers['x-file-name'])
          : 'book.pdf';
      const sanitizedDisplay =
        path.basename(rawOriginal).replace(/[^\w.\-\s()]/g, '_').slice(0, 180) || 'book.pdf';

      // Prefer uploading directly to Cloudinary if configured
      const eff = getEffectiveIntegrations();
      const cloudName = eff.cloudinaryCloudName || eff.viteCloudinaryCloudName;
      if (
        cloudName &&
        ((eff.cloudinaryApiKey && eff.cloudinaryApiSecret) || eff.cloudinaryUploadPreset)
      ) {
        try {
          const folder = 'school/library';
          const fd = new FormData();
          fd.append('file', new Blob([new Uint8Array(buf)], { type: 'application/pdf' }), sanitizedDisplay);
          if (eff.cloudinaryApiKey && eff.cloudinaryApiSecret) {
            const timestamp = Math.floor(Date.now() / 1000);
            const paramsToSign = `folder=${folder}&timestamp=${timestamp}${eff.cloudinaryApiSecret}`;
            const signature = crypto.createHash('sha1').update(paramsToSign).digest('hex');
            fd.append('api_key', eff.cloudinaryApiKey);
            fd.append('timestamp', String(timestamp));
            fd.append('folder', folder);
            fd.append('signature', signature);
          } else if (eff.cloudinaryUploadPreset) {
            fd.append('upload_preset', eff.cloudinaryUploadPreset);
            fd.append('folder', folder);
          }

          const cldResp = await fetch(
            `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/raw/upload`,
            { method: 'POST', body: fd }
          );
          if (cldResp.ok) {
            const cldJson = (await cldResp.json()) as {
              secure_url?: string;
              public_id?: string;
              bytes?: number;
            };
            if (cldJson.secure_url) {
              res.json({
                ok: true,
                pdfUrl: cldJson.secure_url,
                publicId: cldJson.public_id || '',
                fileName: sanitizedDisplay,
                sizeBytes: cldJson.bytes || buf.length,
                storage: 'cloudinary',
              });
              return;
            }
          }
        } catch {
          // Fall back to local server storage if Cloudinary upload fails
        }
      }

      const safeFileName = `lib_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.pdf`;

      fs.mkdirSync(LIBRARY_PDF_DIR, { recursive: true });
      const targetPath = path.resolve(LIBRARY_PDF_DIR, safeFileName);
      if (!targetPath.startsWith(LIBRARY_PDF_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid storage path.' });
        return;
      }

      atomicWriteFileSync(targetPath, buf, 0o600);
      res.json({
        ok: true,
        pdfUrl: `/api/library/pdf/${safeFileName}`,
        fileName: sanitizedDisplay,
        sizeBytes: buf.length,
        storage: 'local',
      });
    }
  );

  // Authenticated Library PDF Download/Stream
  app.get('/api/library/pdf/:fileName', async (req: Request, res: Response) => {
    const portalSess = verifyPortalToken(req);
    const fbUser = portalSess ? null : await verifyAuthenticatedUser(req);
    if (!portalSess && !fbUser) {
      res.status(401).json({ error: 'Authentication required to access library PDF files.' });
      return;
    }

    const fileName = String(req.params.fileName || '');
    if (!/^[a-zA-Z0-9_-]+\.pdf$/.test(fileName)) {
      res.status(400).json({ error: 'Invalid PDF filename.' });
      return;
    }

    const targetPath = path.resolve(LIBRARY_PDF_DIR, fileName);
    if (!targetPath.startsWith(LIBRARY_PDF_DIR + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Library PDF not found.' });
      return;
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    res.sendFile(targetPath);
  });

  registerCentralMessengerRoutes({
    app,
    readPortalSnapshot: () => readPortalSnapshot() as Record<string, any>,
    writePortalSnapshot: (next) => writePortalSnapshot(next as PortalSnapshot),
    verifyPortalToken,
    verifyAuthenticatedUser,
    getSuperAdminEmail,
    buildNodeRuntimeEnv,
    getEffectiveIntegrations,
    ensureServerVapidKeys,
  });

  registerLocalBackupRoutes({
    app,
    runtimeDir: RUNTIME_DIR,
    readPortalSnapshot: () => readPortalSnapshot() as Record<string, any>,
    writePortalSnapshot: (next) => writePortalSnapshot(next as PortalSnapshot),
    verifyPortalToken,
    verifyStaffOrAdmin,
    readPortalCredentials,
    verifyPortalPassword,
    buildNodeRuntimeEnv,
  });

  app.all('/api/*', (req: Request, res: Response) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`School Management System server running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
