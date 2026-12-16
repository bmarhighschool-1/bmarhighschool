import { fsGetDoc, resolveFirestoreAuth } from '../_lib/messengerCore.js';
import {
  handleCentralMessengerCf,
  recordGateScanNotificationsCf,
  validateTextOnlyServer,
} from '../_lib/centralMessengerCf.js';
import { handleLocalBackupCf } from '../_lib/localBackupCf.js';

interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface CloudflareEnv {
  SCHOOL_KV?: KVNamespaceLike;
  SUPER_ADMIN_EMAIL?: string;
  SUPER_ADMIN_USERNAME?: string;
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

type SchoolSummaryPayload = {
  totalStudents: number;
  activeStudents: number;
  totalTeachers: number;
  activeTeachers: number;
  totalClasses: number;
  classList: string[];
  publishedNoticesCount: number;
  activeBannersCount: number;
  todayDate: string;
  todayAttendanceCount: number;
  todayEvaluationsCount: number;
  syncedAt: string;
};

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
  schoolSummary?: SchoolSummaryPayload;
  messengerIdsMap?: Record<string, string>;
  pushTokensMap?: Record<string, string[]>;
  conversations?: Record<string, unknown>[];
  messengerMessages?: Record<string, unknown>[];
  groupMembers?: Record<string, unknown>[];
  classBroadcasts?: Record<string, unknown>[];
  schoolAnnouncements?: Record<string, unknown>[];
  userNotifications?: Record<string, unknown>[];
  notificationPreferences?: Record<string, unknown>[];
  blockedUsers?: Record<string, unknown>[];
  messageMuteSettings?: Record<string, unknown>[];
  deviceTokens?: Record<string, unknown>[];
  deliveryLogs?: Record<string, unknown>[];
  syncedAt?: string;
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

const STAFF_ROLES = new Set([
  'super_admin',
  'school_admin',
  'head_teacher',
  'teacher',
  'staff',
  'accountant',
  'receptionist',
]);

const CF_DEFAULT_CLASSES = ['Class 6', 'Class 7', 'Class 8', 'Class 9', 'Class 10'];

const CF_DEFAULT_ROLE_PERMISSIONS: Record<PortalRole, string[]> = {
  super_admin: [
    'view_dashboard', 'students_view', 'students_admission', 'teachers_manage',
    'class_attendance', 'daily_eval', 'exams_marks', 'finance_fees', 'finance_ledger',
    'qr_scan', 'scanner_status', 'guardian_contact', 'notices_manage', 'library_access',
    'personal_portal', 'settings_manage', 'system_settings',
  ],
  school_admin: [
    'view_dashboard', 'students_view', 'students_admission', 'teachers_manage',
    'class_attendance', 'daily_eval', 'exams_marks', 'finance_fees', 'finance_ledger',
    'qr_scan', 'scanner_status', 'guardian_contact', 'notices_manage', 'library_access',
    'personal_portal', 'settings_manage',
  ],
  head_teacher: [
    'view_dashboard', 'students_view', 'students_admission', 'teachers_manage',
    'class_attendance', 'daily_eval', 'exams_marks', 'finance_fees', 'finance_ledger',
    'qr_scan', 'scanner_status', 'guardian_contact', 'notices_manage', 'library_access',
    'personal_portal', 'settings_manage',
  ],
  teacher: [
    'view_dashboard', 'students_view', 'class_attendance', 'daily_eval', 'exams_marks',
    'qr_scan', 'guardian_contact', 'library_access', 'personal_portal',
  ],
  staff: ['view_dashboard', 'students_view', 'qr_scan', 'library_access', 'personal_portal'],
  accountant: ['view_dashboard', 'students_view', 'finance_fees', 'finance_ledger', 'library_access', 'personal_portal'],
  receptionist: ['view_dashboard', 'students_view', 'students_admission', 'finance_fees', 'qr_scan', 'guardian_contact', 'library_access', 'personal_portal'],
  student: ['library_access', 'personal_portal'],
  parent: ['library_access', 'personal_portal'],
  scanner: ['qr_scan', 'scanner_status'],
};

function isCfRealFacultyOrStaff(record?: { roleType?: unknown } | null): boolean {
  if (!record) return false;
  const rt = String(record.roleType || 'teacher').trim().toLowerCase();
  return rt !== 'parent' && rt !== 'scanner';
}

function resolveCfPortalPermissions(
  user: { uid: string; userId?: string; role: PortalRole },
  settings?: Record<string, unknown> | null
): Set<string> {
  if (user.role === 'super_admin') {
    return new Set(CF_DEFAULT_ROLE_PERMISSIONS.super_admin.filter((k) => k !== 'system_settings'));
  }
  const roleMap = settings?.rolePermissions as Record<string, string[]> | undefined;
  const configured = Array.isArray(roleMap?.[user.role])
    ? roleMap[user.role]
    : CF_DEFAULT_ROLE_PERMISSIONS[user.role] || ['personal_portal'];
  const base = new Set(configured.filter((k) => k !== 'system_settings'));

  const overridesMap = settings?.userPermissionOverrides as
    | Record<string, { allow?: string[]; deny?: string[] }>
    | undefined;
  if (overridesMap) {
    for (const k of [user.userId, user.uid].filter((v): v is string => Boolean(v))) {
      const ov = overridesMap[k];
      if (!ov) continue;
      if (Array.isArray(ov.allow)) {
        ov.allow.forEach((p) => {
          if (p !== 'system_settings') base.add(p);
        });
      }
      if (Array.isArray(ov.deny)) {
        ov.deny.forEach((p) => base.delete(p));
      }
    }
  }
  base.delete('system_settings');
  return base;
}

let cfLiveSettingsCache: { value: Record<string, unknown> | null; fetchedAt: number } = {
  value: null,
  fetchedAt: 0,
};

async function getCfLivePortalSettings(
  env: CloudflareEnv,
  snap: PortalSnapshot,
  fallbackIdToken?: string
): Promise<Record<string, unknown> | null> {
  const now = Date.now();
  if (!cfLiveSettingsCache.value || now - cfLiveSettingsCache.fetchedAt > 10_000) {
    try {
      const fsAuth = await resolveFirestoreAuth(env, fallbackIdToken || '');
      if (fsAuth) {
        const doc = (await fsGetDoc(fsAuth, 'school_settings', 'main')) as Record<string, unknown> | null;
        if (doc) {
          cfLiveSettingsCache = { value: doc, fetchedAt: now };
        }
      }
    } catch {
      // fall back to KV snapshot settings
    }
  }
  if (!snap.settings && !cfLiveSettingsCache.value) return null;
  return {
    ...(snap.settings || {}),
    ...(cfLiveSettingsCache.value || {}),
  };
}

async function resolveCfPortalPermissionsLive(
  env: CloudflareEnv,
  user: { uid: string; userId?: string; role: PortalRole },
  snap: PortalSnapshot,
  fallbackIdToken?: string
): Promise<Set<string>> {
  const liveSettings = await getCfLivePortalSettings(env, snap, fallbackIdToken);
  return resolveCfPortalPermissions(user, liveSettings);
}

function buildCfSchoolSummary(
  snap: PortalSnapshot,
  fallback?: Partial<SchoolSummaryPayload>,
  options?: { authoritativeTeachers?: boolean; authoritativeBanners?: boolean }
): SchoolSummaryPayload {
  const todayDate = new Date().toISOString().slice(0, 10);
  const students = Array.isArray(snap.students) ? snap.students : [];
  const teachers = (Array.isArray(snap.teachers) ? snap.teachers : []).filter((t) =>
    isCfRealFacultyOrStaff(t as { roleType?: unknown })
  );
  const notices = Array.isArray(snap.notices) ? snap.notices : [];
  const banners = Array.isArray(snap.banners) ? snap.banners : [];
  const attendance = Array.isArray(snap.attendance) ? snap.attendance : [];
  const evaluations = Array.isArray(snap.evaluations) ? snap.evaluations : [];

  const classSet = new Set<string>(CF_DEFAULT_CLASSES);
  const classSubjects = snap.settings?.classSubjects as Record<string, unknown> | undefined;
  if (classSubjects && typeof classSubjects === 'object') {
    Object.keys(classSubjects).forEach((cls) => {
      const clean = cls.trim();
      if (clean) classSet.add(clean);
    });
  }
  students.forEach((s) => {
    const clean = String(s.className || '').trim();
    if (clean) classSet.add(clean);
  });
  if (Array.isArray(fallback?.classList)) {
    fallback.classList.forEach((c) => {
      const clean = String(c || '').trim();
      if (clean) classSet.add(clean);
    });
  }
  const classList = Array.from(classSet).slice(0, 40);

  const computedTotalTeachers = teachers.length;
  const computedActiveTeachers = teachers.filter((t) => String(t.status || 'Active') === 'Active').length;
  const computedActiveBanners = banners.filter((b) => b.active !== false).length;

  const hasTeachers = Boolean(options?.authoritativeTeachers) || (snap.teachers || []).length > 0;
  const hasBanners = Boolean(options?.authoritativeBanners) || (snap.banners || []).length > 0;
  const fallbackTeachers = Number(fallback?.totalTeachers ?? 0);
  const fallbackActiveTeachers = Number(fallback?.activeTeachers ?? fallbackTeachers);
  const fallbackBanners = Number(fallback?.activeBannersCount ?? 0);

  return {
    totalStudents: students.length,
    activeStudents: students.filter((s) => String(s.status || 'Active') === 'Active').length,
    totalTeachers: hasTeachers ? computedTotalTeachers : Math.max(computedTotalTeachers, fallbackTeachers),
    activeTeachers: hasTeachers ? computedActiveTeachers : Math.max(computedActiveTeachers, fallbackActiveTeachers),
    totalClasses: classList.length,
    classList,
    publishedNoticesCount: notices.filter((n) => String(n.status || 'Published') === 'Published').length,
    activeBannersCount: hasBanners ? computedActiveBanners : Math.max(computedActiveBanners, fallbackBanners),
    todayDate,
    todayAttendanceCount: attendance.filter(
      (a) =>
        a.date === todayDate &&
        (a.eventType === 'Entry' || a.eventType === 'Manual_Present' || a.eventType === 'Manual_Late')
    ).length,
    todayEvaluationsCount: evaluations.filter((e) => e.date === todayDate).length,
    syncedAt: new Date().toISOString(),
  };
}

function getSuperAdminEmail(env: CloudflareEnv): string {
  return (env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
}

function getSuperAdminUsername(env: CloudflareEnv): string {
  return (env.SUPER_ADMIN_USERNAME || '').trim().toLowerCase() || 'superadmin@sajibmulla';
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
  disabled: boolean;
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
      users?: { localId?: string; email?: string; emailVerified?: boolean; disabled?: boolean }[];
    };
    const u = data.users?.[0];
    if (!u?.localId || !u?.email) return null;
    return {
      uid: u.localId,
      email: u.email,
      emailVerified: Boolean(u.emailVerified),
      disabled: Boolean(u.disabled),
      idToken,
    };
  } catch {
    return null;
  }
}

async function fetchUserFirestoreProfile(
  env: CloudflareEnv,
  uid: string,
  idToken: string
): Promise<{
  role: string;
  accountStatus: 'active' | 'disabled';
  userId?: string;
} | null> {
  try {
    const fsAuth = await resolveFirestoreAuth(env, idToken);
    if (!fsAuth) return null;
    const userDoc = (await fsGetDoc(fsAuth, 'users', uid).catch(() => null)) as Record<string, unknown> | null;
    if (userDoc) {
      const accountStatus = userDoc.accountStatus === 'disabled' ? 'disabled' : 'active';
      const role = typeof userDoc.role === 'string' ? userDoc.role : '';
      const userId = typeof userDoc.userId === 'string' && userDoc.userId.trim() ? userDoc.userId.trim() : undefined;
      return { role, accountStatus, userId };
    }
    const adminDoc = (await fsGetDoc(fsAuth, 'admins', uid).catch(() => null)) as Record<string, unknown> | null;
    if (adminDoc && adminDoc.active !== false) {
      return {
        role: typeof adminDoc.role === 'string' ? adminDoc.role : '',
        accountStatus: 'active',
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function verifySuperAdmin(
  request: Request,
  env: CloudflareEnv
): Promise<{ uid: string; email: string } | null> {
  const superAdminEmail = getSuperAdminEmail(env);
  if (!superAdminEmail) return null;
  const authUser = await verifyAuthenticatedUser(request, env);
  if (!authUser) return null;
  if (authUser.email.toLowerCase() !== superAdminEmail) return null;
  return { uid: authUser.uid, email: authUser.email };
}

async function verifyStaffOrAdmin(
  request: Request,
  env: CloudflareEnv
): Promise<{ uid: string; email: string; role: string; isPrimarySuperAdmin: boolean } | null> {
  const authUser = await verifyAuthenticatedUser(request, env);
  if (!authUser) return null;

  const superAdminEmail = getSuperAdminEmail(env);
  if (superAdminEmail && authUser.email.toLowerCase() === superAdminEmail) {
    return { uid: authUser.uid, email: authUser.email, role: 'super_admin', isPrimarySuperAdmin: true };
  }

  if (authUser.disabled) return null;
  const profile = await fetchUserFirestoreProfile(env, authUser.uid, authUser.idToken);
  if (!profile || profile.accountStatus === 'disabled') return null;
  const role = profile.role;
  if (STAFF_ROLES.has(role)) {
    return { uid: authUser.uid, email: authUser.email, role, isPrimarySuperAdmin: false };
  }
  return null;
}

async function verifyAdminOrSuper(
  request: Request,
  env: CloudflareEnv
): Promise<{ uid: string; email: string; role: string; isPrimarySuperAdmin: boolean } | null> {
  const staff = await verifyStaffOrAdmin(request, env);
  if (!staff) return null;
  if (staff.isPrimarySuperAdmin || staff.role === 'super_admin' || staff.role === 'school_admin') return staff;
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

  // 2b. Super Admin Username + Password login via Firebase Identity Toolkit
  if (method === 'POST' && route === '/auth/username-login') {
    const body = await parseJsonBody(request);
    const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!rawUsername || !password) {
      return jsonResponse({ error: 'Username and password are required.' }, 400);
    }

    const clientIp = request.headers.get('cf-connecting-ip') || 'unknown';
    const normalizedInput = rawUsername.toLowerCase();
    if (!checkLoginRateLimit(`${clientIp}:${normalizedInput}`)) {
      return jsonResponse(
        { error: 'Too many login attempts. Please wait a few minutes and try again.' },
        429
      );
    }

    const superAdminUsername = getSuperAdminUsername(env);
    const superAdminEmail = getSuperAdminEmail(env);
    if (!superAdminEmail) {
      if (normalizedInput === superAdminUsername) {
        return jsonResponse(
          { error: 'SUPER_ADMIN_EMAIL is not configured in Cloudflare Pages Secrets.' },
          503
        );
      }
      return jsonResponse({ error: 'Invalid username or password.' }, 401);
    }

    if (normalizedInput !== superAdminUsername && normalizedInput !== superAdminEmail) {
      return jsonResponse({ error: 'Invalid username or password.' }, 401);
    }

    const activeFb = await getActiveFirebaseConfig(env);
    if (!activeFb.configured || !activeFb.config?.apiKey) {
      return jsonResponse({ error: 'Firebase is not configured yet.' }, 503);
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
        const code = String(data?.error?.message || '');
        if (code.includes('INVALID_EMAIL')) {
          return jsonResponse(
            {
              error:
                'Firebase Authentication requires an email with a domain dot (e.g. superadmin@sajibmulla.com) in both Firebase Users and SUPER_ADMIN_EMAIL.',
            },
            400
          );
        }
        return jsonResponse({ error: 'Invalid username or password.' }, 401);
      }
      if (data.email.trim().toLowerCase() !== superAdminEmail) {
        return jsonResponse({ error: 'Invalid username or password.' }, 401);
      }
      return jsonResponse({ ok: true, firebaseEmail: data.email.trim() });
    } catch {
      return jsonResponse({ error: 'Unable to reach Firebase Authentication service.' }, 502);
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
  if (method === 'GET' && route === '/admin/portal-credentials') {
    const staff = await verifyStaffOrAdmin(request, env);
    if (!staff) return jsonResponse({ error: 'Staff or Admin authorization required.' }, 403);
    if (!env.SCHOOL_KV) return jsonResponse({ items: [] });
    const creds = await readPortalCredentials(env);
    const items = Object.values(creds).map((c) => ({
      userId: c.userId,
      role: c.role,
      recordId: c.recordId,
      linkedStudentIds: c.linkedStudentIds || [],
      displayName: c.displayName,
      updatedAt: c.updatedAt,
    }));
    return jsonResponse({ items });
  }

  if (method === 'POST' && route === '/admin/portal-credentials') {
    const staff = await verifyStaffOrAdmin(request, env);
    if (!staff) return jsonResponse({ error: 'Staff or Admin authorization required.' }, 403);
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const rawUserId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const recordId = typeof body.recordId === 'string' ? body.recordId.trim() : '';
    const requestedRole = typeof body.role === 'string' ? body.role.trim() : 'student';
    const role: PortalRole = VALID_PORTAL_ROLES.has(requestedRole as PortalRole)
      ? (requestedRole as PortalRole)
      : 'student';
    if (role === 'super_admin' && !staff.isPrimarySuperAdmin) {
      return jsonResponse({ error: 'Only Primary Super Admin can assign Super Admin credentials.' }, 403);
    }
    const displayName =
      typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 160) : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const remove = body.remove === true;
    const linkedStudentIds = Array.isArray(body.linkedStudentIds)
      ? (body.linkedStudentIds as unknown[])
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim().slice(0, 128))
          .slice(0, 20)
      : undefined;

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
      if (v.recordId === recordId && v.role === role && k !== normalizedKey) {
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

    const classNameVal =
      typeof body.className === 'string'
        ? body.className.trim().slice(0, 40)
        : existingForKey?.className;
    const sectionVal =
      typeof body.section === 'string'
        ? body.section.trim().slice(0, 40)
        : existingForKey?.section;
    const subjectVal =
      typeof body.subject === 'string'
        ? body.subject.trim().slice(0, 120)
        : existingForKey?.subject;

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
      updatedBy: staff.email,
    };

    await writePortalCredentials(env, creds);

    const prevSnap = await readPortalSnapshot(env);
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
        await writePortalSnapshot(env, {
          ...nextSnap,
          schoolSummary: buildCfSchoolSummary(nextSnap, prevSnap.schoolSummary),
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
        await writePortalSnapshot(env, {
          ...nextSnap,
          schoolSummary: buildCfSchoolSummary(nextSnap, prevSnap.schoolSummary),
        });
      }
    }

    return jsonResponse({ ok: true, userId: rawUserId, role });
  }

  // 9. Staff/Admin: Portal Sync & Pending Queue
  if (method === 'POST' && route === '/admin/portal-sync') {
    const staff = await verifyStaffOrAdmin(request, env);
    if (!staff) return jsonResponse({ error: 'Staff authorization required.' }, 403);
    if (!env.SCHOOL_KV) return jsonResponse({ ok: false, skipped: true });

    const body = (await parseJsonBody(request)) as PortalSnapshot;
    const prev = await readPortalSnapshot(env);
    const pending = await readPortalPending(env);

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
      libraryBooks: Array.isArray(body.libraryBooks)
        ? body.libraryBooks
        : prev.libraryBooks || [],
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
        ? (body.schoolSummary as Partial<SchoolSummaryPayload>)
        : prev.schoolSummary;

    const nextSchoolSummary = buildCfSchoolSummary(nextSnapshotBase, incomingSummary, {
      authoritativeTeachers: Array.isArray(body.teachers),
      authoritativeBanners: Array.isArray(body.banners),
    });

    await writePortalSnapshot(env, {
      ...nextSnapshotBase,
      schoolSummary: nextSchoolSummary,
    });
    return jsonResponse({ ok: true, schoolSummary: nextSchoolSummary });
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

    const snap = await readPortalSnapshot(env);
    const matchedTeacherRec = (snap.teachers || []).find((t) => t.id === rec.recordId);
    let linkedStudentIds: string[] = [];
    if (rec.role === 'student') {
      linkedStudentIds = [rec.recordId];
    } else if (rec.role === 'parent') {
      if (Array.isArray(rec.linkedStudentIds) && rec.linkedStudentIds.length > 0) {
        linkedStudentIds = rec.linkedStudentIds;
      } else if (
        Array.isArray(matchedTeacherRec?.linkedStudentIds) &&
        matchedTeacherRec.linkedStudentIds.length > 0
      ) {
        linkedStudentIds = matchedTeacherRec.linkedStudentIds as string[];
      } else if (rec.recordId.startsWith('parent_')) {
        linkedStudentIds = [rec.recordId.slice('parent_'.length)];
      }
    }

    const uid = `cred_${rec.role}_${rec.recordId}`;
    const token = await signPortalSession(env, {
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

    return jsonResponse({
      token,
      user: {
        uid,
        userId: rec.userId,
        displayName: rec.displayName,
        email: `${rec.userId}@portal.local`,
        role: rec.role,
        linkedStudentId: linkedStudentIds[0] || '',
        linkedStudentIds,
        linkedTeacherId: rec.role !== 'student' && rec.role !== 'parent' ? rec.recordId : '',
      },
      recordId: rec.recordId,
    });
  }

  // 11. Portal Data
  if (method === 'GET' && route === '/portal/data') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Invalid or expired portal session.' }, 401);

    const snap = await readPortalSnapshot(env);
    const effectiveSettings = await getCfLivePortalSettings(env, snap);
    const rid = session.recordId;
    const effectiveRole: PortalRole = session.role === 'super_admin' ? 'school_admin' : session.role;
    const perms = resolveCfPortalPermissions(
      { uid: session.uid, userId: session.userId, role: effectiveRole },
      effectiveSettings
    );
    const allNotices = (snap.notices || []).filter((n) => n.status === 'Published');
    const allMessages = snap.messages || [];
    const allBooks = (snap.libraryBooks || []).filter((b) => b.published !== false);
    const resolvedSchoolSummary = snap.schoolSummary || buildCfSchoolSummary(snap);

    if (effectiveRole === 'scanner' && !perms.has('students_view')) {
      return jsonResponse({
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
    }

    if (effectiveRole === 'student') {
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
        const msgr =
          s.guardianMessengerId || snap.messengerIdsMap?.[sid] || snap.messengerIdsMap?.[`parent_${sid}`];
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
        .filter((t) => isCfRealFacultyOrStaff(t as { roleType?: unknown }))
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

      return jsonResponse({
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
        notifications: (snap.notifications || []).filter(
          (n) => n.studentId === rid || n.templateType === 'Notice'
        ),
        libraryBooks: visibleBooks,
      });
    }

    if (effectiveRole === 'parent') {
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
        const msgr =
          s.guardianMessengerId || snap.messengerIdsMap?.[sid] || snap.messengerIdsMap?.[`parent_${sid}`];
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
        .filter((t) => isCfRealFacultyOrStaff(t as { roleType?: unknown }))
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

      return jsonResponse({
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
        notifications: (snap.notifications || []).filter(
          (n) => linkedSet.has(String(n.studentId || '')) || n.templateType === 'Notice'
        ),
        libraryBooks: visibleParentBooks,
      });
    }

    const matchedTeacher = (snap.teachers || []).filter((t) => t.id === rid);
    const myTeacher =
      matchedTeacher.length > 0
        ? matchedTeacher
        : [
            {
              id: rid,
              teacherCode: session.userId,
              roleType: effectiveRole,
              nameBn: session.displayName,
              nameEn: session.displayName,
              designationBn: effectiveRole === 'teacher' ? 'শিক্ষক' : effectiveRole,
              designationEn: effectiveRole,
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
      .filter((t) => isCfRealFacultyOrStaff(t as { roleType?: unknown }))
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
      effectiveRole === 'head_teacher' ||
      effectiveRole === 'school_admin' ||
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

    return jsonResponse({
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
  }

  // 12. Portal Teacher Daily Evaluation
  if (method === 'POST' && route === '/portal/teacher-eval') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Authorized daily evaluation session required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('daily_eval') && !perms.has('class_attendance')) {
      return jsonResponse({ error: 'Authorized daily evaluation session required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const items = Array.isArray(body.items)
      ? (body.items as { docId: string; payload: Record<string, unknown> }[])
      : [];
    const attendanceItems = Array.isArray(body.attendanceItems)
      ? (body.attendanceItems as { docId: string; payload: Record<string, unknown> }[])
      : [];
    if (items.length === 0 && attendanceItems.length === 0) {
      return jsonResponse({ error: 'Evaluation or attendance items required.' }, 400);
    }

    const pending = await readPortalPending(env);
    const evals = [...(snap.evaluations || [])];
    const attArr = [...(snap.attendance || [])];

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

    for (const item of attendanceItems.slice(0, 150)) {
      const safeDocId = String(item.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      if (!safeDocId || !item.payload) continue;
      const sanitizedPayload = {
        ...item.payload,
        recordedBy: session.uid,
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

    await writePortalPending(env, pending);
    const nextSnap = { ...snap, evaluations: evals, attendance: attArr };
    await writePortalSnapshot(env, {
      ...nextSnap,
      schoolSummary: buildCfSchoolSummary(nextSnap, snap.schoolSummary),
    });
    return jsonResponse({ ok: true, count: items.length || attendanceItems.length });
  }

  // 12b. Portal Teacher Attendance
  if (method === 'POST' && route === '/portal/teacher-attendance') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Authorized class attendance session required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('class_attendance') && !perms.has('daily_eval')) {
      return jsonResponse({ error: 'Authorized class attendance session required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const items = Array.isArray(body.items)
      ? (body.items as { docId?: string; id?: string; payload?: Record<string, unknown> }[])
      : [];

    if (items.length === 0) {
      return jsonResponse({ error: 'Attendance items required.' }, 400);
    }

    const pending = await readPortalPending(env);
    const attendanceList = [...(snap.attendance || [])];
    let savedCount = 0;

    for (const item of items.slice(0, 150)) {
      const rawId = String(item.docId || item.id || '').trim();
      const safeId =
        rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) ||
        `tatt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      const payloadObj =
        item.payload && typeof item.payload === 'object'
          ? item.payload
          : (item as Record<string, unknown>);
      const record: Record<string, unknown> = {
        ...payloadObj,
        id: safeId,
        recordedBy: session.uid,
        recordedByUid: session.uid,
        recordedByName: session.displayName,
        updatedAt: new Date().toISOString(),
      };

      pending.push({
        id: `patt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        kind: 'attendance',
        docId: safeId,
        payload: record,
        createdAt: new Date().toISOString(),
      });

      const existingIdx = attendanceList.findIndex((a) => a.id === safeId);
      if (existingIdx >= 0) attendanceList[existingIdx] = record;
      else attendanceList.unshift(record);
      savedCount += 1;
    }

    await writePortalPending(env, pending);
    const nextSnap = { ...snap, attendance: attendanceList };
    await writePortalSnapshot(env, {
      ...nextSnap,
      schoolSummary: buildCfSchoolSummary(nextSnap, snap.schoolSummary),
    });

    return jsonResponse({ ok: true, count: savedCount });
  }

  // 13. Portal Messages
  if (method === 'POST' && route === '/portal/messages') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Authorized staff portal session required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (
      !perms.has('guardian_contact') &&
      !perms.has('class_attendance') &&
      !perms.has('daily_eval') &&
      !perms.has('teachers_manage') &&
      !perms.has('students_admission')
    ) {
      return jsonResponse({ error: 'Authorized staff portal session required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const subject = typeof body.subject === 'string' ? body.subject.trim().slice(0, 160) : '';
    const messageBody = typeof body.body === 'string' ? body.body.trim().slice(0, 2000) : '';
    if (!subject || !messageBody) {
      return jsonResponse({ error: 'Subject and message body are required.' }, 400);
    }
    const textCheck = validateTextOnlyServer(messageBody, body, 200);
    if (!textCheck.ok) {
      return jsonResponse({ error: textCheck.error, wordCount: textCheck.wordCount }, 400);
    }

    const normalizeRecipientType = (raw: unknown): 'teacher' | 'staff' | 'student' | 'all_staff' =>
      raw === 'teacher' || raw === 'staff' || raw === 'student' || raw === 'all_staff' ? raw : 'teacher';

    let targets: {
      recipientType: 'teacher' | 'staff' | 'student' | 'all_staff';
      recipientId: string;
      recipientUid: string;
      recipientName: string;
      recipientPhone: string;
    }[] = [];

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
      return jsonResponse({ error: 'At least one valid recipient is required.' }, 400);
    }

    const sendWhatsapp = Boolean(body.sendWhatsapp);
    const eff = await getEffectiveIntegrations(env);
    const pending = await readPortalPending(env);
    const newMsgs: Record<string, unknown>[] = [];
    let waSentCount = 0;
    let lastWhatsappStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = sendWhatsapp ? 'Pending' : 'None';

    for (let idx = 0; idx < targets.length; idx += 1) {
      const target = targets[idx];
      let whatsappStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = sendWhatsapp ? 'Pending' : 'None';
      if (sendWhatsapp && target.recipientPhone) {
        const rawDigits = target.recipientPhone.replace(/[^0-9]/g, '');
        const digits = rawDigits.startsWith('01') && rawDigits.length === 11 ? `88${rawDigits}` : rawDigits;
        if (eff.whatsappCloudToken && eff.whatsappPhoneNumberId && digits.length >= 10) {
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
      if (whatsappStatus === 'Sent') waSentCount += 1;
      lastWhatsappStatus = whatsappStatus;

      const docId = `msg_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
      const payload: Record<string, unknown> = {
        senderUid: session.uid,
        senderName: session.displayName,
        senderRole: session.role,
        recipientType: target.recipientType,
        recipientId: target.recipientId,
        recipientUid: target.recipientUid,
        recipientName: target.recipientName,
        recipientPhone: target.recipientPhone,
        subject,
        body: messageBody,
        sendWhatsapp,
        whatsappStatus,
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
    }

    await writePortalPending(env, pending);
    await writePortalSnapshot(env, {
      ...snap,
      messages: [...newMsgs, ...(snap.messages || [])],
    });

    return jsonResponse({
      ok: true,
      id: String(newMsgs[0]?.id || ''),
      count: newMsgs.length,
      waSentCount,
      whatsappStatus: lastWhatsappStatus,
    });
  }

  // 14. Portal Exam Marks
  if (method === 'POST' && route === '/portal/exam-marks') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Exam marks permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('exams_marks')) {
      return jsonResponse({ error: 'Exam marks permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const items = Array.isArray(body.items)
      ? (body.items as { docId: string; payload: Record<string, unknown> }[])
      : [];
    const deleteIds = Array.isArray(body.deleteIds) ? (body.deleteIds as string[]) : [];
    if (items.length === 0 && deleteIds.length === 0) {
      return jsonResponse({ error: 'Exam marks items or deleteIds required.' }, 400);
    }

    const pending = await readPortalPending(env);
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
      const payload = { ...item.payload, updatedBy: session.uid };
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

    await writePortalPending(env, pending);
    await writePortalSnapshot(env, { ...snap, examMarks: marksArr });
    return jsonResponse({ ok: true, count: items.length, deleted: deleteIds.length });
  }

  // 15. Portal Students Upsert
  if (method === 'POST' && route === '/portal/students') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Student admission permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('students_admission')) {
      return jsonResponse({ error: 'Student admission permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const docId = String(body.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const payload = (body.payload || {}) as Record<string, unknown>;
    if (!docId || !payload.nameBn) {
      return jsonResponse({ error: 'Student docId and payload required.' }, 400);
    }

    const pending = await readPortalPending(env);
    const studentsArr = [...(snap.students || [])];
    const qrTokensArr = [...(snap.qrTokens || [])];
    const merged = { id: docId, ...payload };
    const idx = studentsArr.findIndex((s) => s.id === docId);
    if (idx >= 0) studentsArr[idx] = merged;
    else studentsArr.unshift(merged);

    if (body.qrToken && typeof body.qrToken === 'object') {
      const qr = body.qrToken as Record<string, unknown>;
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

    await writePortalPending(env, pending);
    const nextSnap = { ...snap, students: studentsArr, qrTokens: qrTokensArr };
    await writePortalSnapshot(env, {
      ...nextSnap,
      schoolSummary: buildCfSchoolSummary(nextSnap, snap.schoolSummary),
    });
    return jsonResponse({ ok: true, id: docId });
  }

  // 16. Portal Teachers Upsert
  if (method === 'POST' && route === '/portal/teachers') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Teachers/staff management permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const effectiveRole = session.role === 'super_admin' ? 'school_admin' : session.role;
    const perms = await resolveCfPortalPermissionsLive(
      env,
      { uid: session.uid, userId: session.userId, role: effectiveRole },
      snap
    );
    if (!perms.has('teachers_manage') && !perms.has('system_settings')) {
      return jsonResponse({ error: 'Teachers/staff management permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const docId = String(body.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const payload = (body.payload || {}) as Record<string, unknown>;
    if (!docId || !payload.nameBn) {
      return jsonResponse({ error: 'Teacher docId and payload required.' }, 400);
    }
    if (String(payload.roleType || 'teacher') === 'super_admin' && session.role !== 'super_admin') {
      return jsonResponse({ error: 'Only Super Admin can create or edit Super Admin accounts.' }, 403);
    }

    const pending = await readPortalPending(env);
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

    const qrTokensArr = [...(snap.qrTokens || [])];
    if (body.qrToken && typeof body.qrToken === 'object') {
      const qr = body.qrToken as Record<string, unknown>;
      const qId = String(qr.id || qr.token || docId);
      const qrMerged = { ...qr, id: qId };
      const qIdx = qrTokensArr.findIndex((q) => q.id === qId || q.studentId === docId);
      if (qIdx >= 0 && !body.deactivatePreviousQr) qrTokensArr[qIdx] = qrMerged;
      else qrTokensArr.unshift(qrMerged);
      pending.push({
        id: `pqr_tch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'qr_token_upsert',
        docId: qId,
        payload: qrMerged,
        createdAt: new Date().toISOString(),
      });
    }

    await writePortalPending(env, pending);
    const nextSnap = { ...snap, teachers: teachersArr, qrTokens: qrTokensArr };
    await writePortalSnapshot(env, {
      ...nextSnap,
      schoolSummary: buildCfSchoolSummary(nextSnap, snap.schoolSummary),
    });
    return jsonResponse({ ok: true, id: docId });
  }

  // 17. Portal Fees
  if (method === 'POST' && route === '/portal/fees') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Fee management permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('finance_fees')) {
      return jsonResponse({ error: 'Fee management permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const action = body.action === 'delete' ? 'delete' : 'upsert';
    const docId = String(body.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    if (!docId) return jsonResponse({ error: 'Fee docId required.' }, 400);

    const pending = await readPortalPending(env);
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
      const payload = (body.payload || {}) as Record<string, unknown>;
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

    await writePortalPending(env, pending);
    await writePortalSnapshot(env, { ...snap, fees: feesArr });
    return jsonResponse({ ok: true, id: docId, whatsappStatus: 'None' });
  }

  // 18. Portal Ledger
  if (method === 'POST' && route === '/portal/ledger') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Finance ledger permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('finance_ledger')) {
      return jsonResponse({ error: 'Finance ledger permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const action = body.action === 'delete' ? 'delete' : 'upsert';
    const docId = String(body.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    if (!docId) return jsonResponse({ error: 'Ledger docId required.' }, 400);

    const pending = await readPortalPending(env);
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
      const payload = (body.payload || {}) as Record<string, unknown>;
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

    await writePortalPending(env, pending);
    await writePortalSnapshot(env, { ...snap, ledger: ledgerArr });
    return jsonResponse({ ok: true, id: docId });
  }

  // 19. Portal QR Scan
  if (method === 'POST' && route === '/portal/qr-scan') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'QR scan permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('qr_scan')) {
      return jsonResponse({ error: 'QR scan permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const qrValue =
      typeof body.qrValue === 'string'
        ? body.qrValue.trim()
        : typeof body.rawToken === 'string'
          ? body.rawToken.trim()
          : '';
    const directStudentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';

    let resolvedPersonId = directStudentId;
    let matchedQr: Record<string, unknown> | undefined;
    if (!resolvedPersonId && qrValue) {
      matchedQr = (snap.qrTokens || []).find(
        (q) =>
          q.active !== false &&
          (String(q.token || '').trim() === qrValue || String(q.tokenValue || '').trim() === qrValue)
      );
      if (matchedQr) resolvedPersonId = String(matchedQr.studentId || '');
    }
    if (!resolvedPersonId && qrValue) {
      const byCode = (snap.students || []).find(
        (s) => String(s.studentCode || '').trim().toLowerCase() === qrValue.toLowerCase() || String(s.id || '').trim() === qrValue
      );
      if (byCode) resolvedPersonId = String(byCode.id || '');
    }
    if (!resolvedPersonId && qrValue) {
      const byTch = (snap.teachers || []).find(
        (t) => String(t.teacherCode || '').trim().toLowerCase() === qrValue.toLowerCase() || String(t.id || '').trim() === qrValue
      );
      if (byTch) resolvedPersonId = String(byTch.id || '');
    }

    const student = (snap.students || []).find((s) => s.id === resolvedPersonId);
    const teacher = !student ? (snap.teachers || []).find((t) => t.id === resolvedPersonId) : undefined;
    const holderType = String(matchedQr?.holderType || (teacher ? teacher.roleType || 'teacher' : 'student'));
    if (!student && !teacher && !matchedQr) {
      return jsonResponse({ error: 'Valid student or staff QR code not found.' }, 404);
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
      return false;
    });
    if (recentDup) {
      return jsonResponse(
        {
          error: `ডুপ্লিকেট স্ক্যান: ${cooldownSec} সেকেন্ডের মধ্যে আবার স্ক্যান করা যাবে না।`,
          duplicate: true,
        },
        409
      );
    }

    const today =
      typeof body.date === 'string' && body.date ? body.date : new Date().toISOString().split('T')[0];
    const timeLabel =
      typeof body.timeLabel === 'string' && body.timeLabel
        ? body.timeLabel
        : new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const eventType =
      typeof body.eventType === 'string'
        ? body.eventType
        : typeof body.scanMode === 'string'
          ? body.scanMode
          : 'Entry';
    const operationId = `qr_${resolvedPersonId}_${eventType}_${nowMs}`;
    const docId = operationId;
    const personCode = String(student?.studentCode || teacher?.teacherCode || matchedQr?.studentCode || resolvedPersonId).slice(0, 40);
    const personNameBn = String(student?.nameBn || teacher?.nameBn || matchedQr?.nameBn || '').slice(0, 160);
    const personNameEn = String(student?.nameEn || teacher?.nameEn || matchedQr?.nameEn || '').slice(0, 160);
    const personClass = String(student?.className || matchedQr?.className || (teacher ? 'Faculty' : '')).slice(0, 40);
    const personSection = String(student?.section || matchedQr?.section || teacher?.designationBn || '').slice(0, 40);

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
      deviceId: typeof body.deviceId === 'string' ? body.deviceId : session.recordId || 'portal_scanner',
      deviceName: typeof body.deviceName === 'string' ? body.deviceName : 'Web Kiosk Scanner',
      qrToken: qrValue || String(matchedQr?.token || ''),
      operationId,
      isLate: Boolean(body.isLate),
      isEarlyExit: Boolean(body.isEarlyExit),
      recordedBy: session.uid,
    };

    const pending = await readPortalPending(env);
    const eventTimeIso = typeof body.eventTime === 'string' && body.eventTime ? body.eventTime : new Date().toISOString();
    const serverSyncTimeIso = new Date().toISOString();
    payload.eventTime = eventTimeIso;
    payload.serverSyncTime = serverSyncTimeIso;
    pending.push({
      id: `pqr_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'attendance',
      docId,
      payload,
      createdAt: serverSyncTimeIso,
    });
    attArr.unshift({ id: docId, ...payload });
    await writePortalPending(env, pending);

    const nextSnapBase = { ...snap, attendance: attArr };
    const defaultGateBn = `${personNameBn || personNameEn} (${today} ${timeLabel}) — ${eventType === 'Exit' ? 'গেট আউট (প্রস্থান)' : 'গেট ইন (প্রবেশ)'}`;
    const gateMsgBn =
      typeof body.whatsappMessage === 'string' && body.whatsappMessage.trim()
        ? body.whatsappMessage.trim()
        : defaultGateBn;
    const gateMsgEn =
      typeof body.messageEn === 'string' && body.messageEn.trim()
        ? body.messageEn.trim()
        : `${personNameEn || personNameBn} (${today} ${timeLabel}) — ${eventType === 'Exit' ? 'Gate Out' : 'Gate In'}`;

    const gateRes = body.sendAlerts !== false
      ? await recordGateScanNotificationsCf({
          env,
          snap: nextSnapBase,
          student,
          teacher,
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
          messageBn: gateMsgBn,
          messageEn: gateMsgEn,
        })
      : { snap: nextSnapBase, pushStatus: 'None' };

    await writePortalSnapshot(env, {
      ...gateRes.snap,
      schoolSummary: buildCfSchoolSummary(gateRes.snap, snap.schoolSummary),
    });

    return jsonResponse({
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
      whatsappStatus: 'None',
      pushStatus: gateRes.pushStatus,
    });
  }

  // 20. Portal Scanner Device
  if (method === 'POST' && route === '/portal/scanner-device') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Scanner status permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('scanner_status') && !perms.has('qr_scan')) {
      return jsonResponse({ error: 'Scanner status permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const docId = String(body.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const payload = (body.payload || {}) as Record<string, unknown>;
    if (!docId) return jsonResponse({ error: 'Scanner docId required.' }, 400);

    const pending = await readPortalPending(env);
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
    await writePortalPending(env, pending);
    await writePortalSnapshot(env, { ...snap, scanners: scannersArr });
    return jsonResponse({ ok: true, id: docId });
  }

  // 21. Portal Settings
  if (method === 'POST' && route === '/portal/settings') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Settings permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('settings_manage') && !perms.has('system_settings')) {
      return jsonResponse({ error: 'Settings permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const incoming = { ...((body.payload || {}) as Record<string, unknown>) };
    if (!perms.has('system_settings')) {
      delete incoming.rolePermissions;
      delete incoming.userPermissionOverrides;
    }

    const pending = await readPortalPending(env);
    const nextSettings = { ...(snap.settings || {}), ...incoming };
    pending.push({
      id: `pset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'settings_upsert',
      docId: 'main',
      payload: incoming,
      createdAt: new Date().toISOString(),
    });
    await writePortalPending(env, pending);
    const nextSnap = { ...snap, settings: nextSettings };
    await writePortalSnapshot(env, {
      ...nextSnap,
      schoolSummary: buildCfSchoolSummary(nextSnap, snap.schoolSummary),
    });
    cfLiveSettingsCache = { value: null, fetchedAt: 0 };
    return jsonResponse({ ok: true });
  }

  // 22. Portal Notices
  if (method === 'POST' && route === '/portal/notices') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Notices management permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('notices_manage')) {
      return jsonResponse({ error: 'Notices management permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const action = body.action === 'delete' ? 'delete' : 'upsert';
    const docId = String(body.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    if (!docId) return jsonResponse({ error: 'Notice docId required.' }, 400);

    const pending = await readPortalPending(env);
    const noticesArr = [...(snap.notices || [])];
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
      const payload = (body.payload || {}) as Record<string, unknown>;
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

    await writePortalPending(env, pending);
    const nextSnap = { ...snap, notices: noticesArr };
    await writePortalSnapshot(env, {
      ...nextSnap,
      schoolSummary: buildCfSchoolSummary(nextSnap, snap.schoolSummary),
    });
    return jsonResponse({ ok: true, id: docId });
  }

  // 23. Portal Notifications Queue
  if (method === 'POST' && route === '/portal/notifications') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Queue management permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('settings_manage') && !perms.has('system_settings')) {
      return jsonResponse({ error: 'Queue management permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const action = String(body.action || 'update');
    const pending = await readPortalPending(env);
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
      await writePortalPending(env, pending);
      await writePortalSnapshot(env, { ...snap, notifications: notifArr });
      return jsonResponse({ ok: true, count: 0 });
    }

    const docId = String(body.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
    if (!docId) return jsonResponse({ error: 'Notification docId required.' }, 400);

    if (action === 'delete') {
      notifArr = notifArr.filter((n) => n.id !== docId);
      pending.push({
        id: `pndel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'notification_delete',
        docId,
        payload: {},
        createdAt: new Date().toISOString(),
      });
      await writePortalPending(env, pending);
      await writePortalSnapshot(env, { ...snap, notifications: notifArr });
      return jsonResponse({ ok: true, id: docId });
    }

    const existing = notifArr.find((n) => n.id === docId);
    if (!existing) return jsonResponse({ error: 'Notification queue item not found.' }, 404);
    const updated = { ...existing, ...body, id: docId, updatedAt: new Date().toISOString() };
    notifArr = notifArr.map((n) => (n.id === docId ? updated : n));
    pending.push({
      id: `pnupd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'notification',
      docId,
      payload: updated,
      createdAt: new Date().toISOString(),
    });
    await writePortalPending(env, pending);
    await writePortalSnapshot(env, { ...snap, notifications: notifArr });
    return jsonResponse({ ok: true, id: docId, item: updated });
  }

  // 24. Portal Banners
  if (method === 'POST' && route === '/portal/banners') {
    const session = await verifyPortalToken(request, env);
    if (!session) return jsonResponse({ error: 'Banner management permission required.' }, 403);
    const snap = await readPortalSnapshot(env);
    const perms = await resolveCfPortalPermissionsLive(env, 
      { uid: session.uid, userId: session.userId, role: session.role === 'super_admin' ? 'school_admin' : session.role },
      snap
    );
    if (!perms.has('notices_manage')) {
      return jsonResponse({ error: 'Banner management permission required.' }, 403);
    }
    if (!env.SCHOOL_KV) return kvMissingResponse();

    const body = await parseJsonBody(request);
    const action = body.action === 'delete' ? 'delete' : 'upsert';
    const docId = String(body.docId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    if (!docId) return jsonResponse({ error: 'Banner docId required.' }, 400);

    const pending = await readPortalPending(env);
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
      const payload = (body.payload || {}) as Record<string, unknown>;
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

    await writePortalPending(env, pending);
    const nextSnap = { ...snap, banners: bannersArr };
    await writePortalSnapshot(env, {
      ...nextSnap,
      schoolSummary: buildCfSchoolSummary(nextSnap, snap.schoolSummary),
    });
    return jsonResponse({ ok: true, id: docId });
  }

  // 25. Local Computer Backup, Restore, and Year-Month Delete Routes
  if (route.startsWith('/admin/local-backup')) {
    const lbResp = await handleLocalBackupCf({
      request,
      env,
      route,
      method,
      snap: await readPortalSnapshot(env),
      writeSnap: (next: unknown) => writePortalSnapshot(env, next as PortalSnapshot),
      verifyPortalToken,
      verifyAdminOrSuper,
      readPortalCredentials,
      verifyPortalPassword,
    });
    if (lbResp) return lbResp;
  }

  // 26. Central Messenger & Unified Push Token Routes
  const cmResponse = await handleCentralMessengerCf({
    request,
    env,
    route,
    method,
    snap: await readPortalSnapshot(env),
    writeSnap: (next: unknown) => writePortalSnapshot(env, next as PortalSnapshot),
    readPending: () => readPortalPending(env),
    writePending: (items: unknown[]) => writePortalPending(env, items as PendingPortalWrite[]),
    verifyPortalToken,
    resolveCfPortalPermissionsLive,
  });
  if (cmResponse) return cmResponse;

  return jsonResponse({ error: `API route not found: ${method} /api${route}` }, 404);
}
