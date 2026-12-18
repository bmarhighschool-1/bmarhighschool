import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  inMemoryPersistence,
  initializeAuth,
  signOut,
  updateProfile,
  type Auth,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, type Firestore } from 'firebase/firestore';
import defaultFirebaseConfig from '../../firebase-applet-config.json';

export interface FirebaseRuntimeConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
}

export type FirebaseConfigSource = 'ui_override' | 'env' | 'setup_required';

const EMPTY_FIREBASE_CONFIG: FirebaseRuntimeConfig = {
  projectId: '',
  appId: '',
  apiKey: '',
  authDomain: '',
  firestoreDatabaseId: '(default)',
  storageBucket: '',
  messagingSenderId: '',
  measurementId: '',
};

export function isValidFirebaseConfig(
  cfg?: Partial<FirebaseRuntimeConfig> | null
): cfg is FirebaseRuntimeConfig {
  return Boolean(
    cfg &&
      typeof cfg.projectId === 'string' &&
      cfg.projectId.trim() &&
      typeof cfg.appId === 'string' &&
      cfg.appId.trim() &&
      typeof cfg.apiKey === 'string' &&
      cfg.apiKey.trim() &&
      typeof cfg.authDomain === 'string' &&
      cfg.authDomain.trim()
  );
}

export let activeFirebaseConfig: FirebaseRuntimeConfig = EMPTY_FIREBASE_CONFIG;
export let isCustomFirebaseConfig = false;
export let isFirebaseConfigured = false;
export let activeFirebaseSource: FirebaseConfigSource = 'setup_required';

let app: FirebaseApp | null = null;
export let db: Firestore = null as unknown as Firestore;
export let auth: Auth = null as unknown as Auth;
export const googleProvider = new GoogleAuthProvider();

function getBuildTimeEnvFirebaseConfig(): FirebaseRuntimeConfig | null {
  try {
    if (
      typeof __ENV_FIREBASE_CONFIG__ !== 'undefined' &&
      __ENV_FIREBASE_CONFIG__ &&
      __ENV_FIREBASE_CONFIG__.apiKey &&
      __ENV_FIREBASE_CONFIG__.projectId &&
      __ENV_FIREBASE_CONFIG__.appId
    ) {
      return {
        projectId: __ENV_FIREBASE_CONFIG__.projectId,
        appId: __ENV_FIREBASE_CONFIG__.appId,
        apiKey: __ENV_FIREBASE_CONFIG__.apiKey,
        authDomain:
          __ENV_FIREBASE_CONFIG__.authDomain ||
          `${__ENV_FIREBASE_CONFIG__.projectId}.firebaseapp.com`,
        firestoreDatabaseId: __ENV_FIREBASE_CONFIG__.firestoreDatabaseId || '(default)',
        storageBucket: __ENV_FIREBASE_CONFIG__.storageBucket || '',
        messagingSenderId: __ENV_FIREBASE_CONFIG__.messagingSenderId || '',
        measurementId: __ENV_FIREBASE_CONFIG__.measurementId || '',
      };
    }

    const metaEnv = import.meta.env as Record<string, string | undefined>;
    const rawJson = metaEnv.VITE_FIREBASE_CONFIG?.trim();
    if (rawJson) {
      const parsed = JSON.parse(rawJson) as Partial<FirebaseRuntimeConfig>;
      if (parsed.apiKey && parsed.projectId && parsed.appId) {
        return {
          projectId: parsed.projectId.trim(),
          appId: parsed.appId.trim(),
          apiKey: parsed.apiKey.trim(),
          authDomain:
            (parsed.authDomain || `${parsed.projectId}.firebaseapp.com`).trim(),
          firestoreDatabaseId: (parsed.firestoreDatabaseId || '(default)').trim(),
          storageBucket: (parsed.storageBucket || '').trim(),
          messagingSenderId: (parsed.messagingSenderId || '').trim(),
          measurementId: (parsed.measurementId || '').trim(),
        };
      }
    }

    const projectId = metaEnv.VITE_FIREBASE_PROJECT_ID?.trim() || '';
    const appId = metaEnv.VITE_FIREBASE_APP_ID?.trim() || '';
    const apiKey = metaEnv.VITE_FIREBASE_API_KEY?.trim() || '';
    if (projectId && appId && apiKey) {
      return {
        projectId,
        appId,
        apiKey,
        authDomain:
          metaEnv.VITE_FIREBASE_AUTH_DOMAIN?.trim() || `${projectId}.firebaseapp.com`,
        firestoreDatabaseId:
          metaEnv.VITE_FIREBASE_DATABASE_ID?.trim() ||
          metaEnv.VITE_FIREBASE_FIRESTORE_DATABASE_ID?.trim() ||
          '(default)',
        storageBucket: metaEnv.VITE_FIREBASE_STORAGE_BUCKET?.trim() || '',
        messagingSenderId: metaEnv.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || '',
        measurementId: metaEnv.VITE_FIREBASE_MEASUREMENT_ID?.trim() || '',
      };
    }
  } catch {
    // Ignore malformed build-time JSON
  }
  return null;
}

function initWithConfig(
  cfg: FirebaseRuntimeConfig,
  isCustom: boolean,
  source: FirebaseConfigSource
): void {
  activeFirebaseConfig = cfg;
  isCustomFirebaseConfig = isCustom;
  isFirebaseConfigured = true;
  activeFirebaseSource = source;
  app = initializeApp(cfg);
  db = cfg.firestoreDatabaseId
    ? getFirestore(app, cfg.firestoreDatabaseId)
    : getFirestore(app);
  auth = getAuth(app);
}

export async function initFirebaseRuntime(): Promise<void> {
  if (app) return;

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2000);
    const resp = await fetch('/api/firebase-config', { signal: controller.signal });
    window.clearTimeout(timer);
    if (resp.ok) {
      const contentType = resp.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const data = (await resp.json()) as {
          configured?: boolean;
          config?: FirebaseRuntimeConfig | null;
          isCustom?: boolean;
          source?: FirebaseConfigSource;
        };
        if (
          data.configured !== false &&
          data.source === 'ui_override' &&
          isValidFirebaseConfig(data.config)
        ) {
          initWithConfig(data.config, true, 'ui_override');
          void testConnection();
          return;
        }
        if (data.configured !== false && isValidFirebaseConfig(data.config)) {
          initWithConfig(data.config, Boolean(data.isCustom), data.source || 'env');
          void testConnection();
          return;
        }
      }
    }
  } catch {
    // Offline, static host, or timeout: check build-time env
  }

  const buildEnvConfig = getBuildTimeEnvFirebaseConfig();
  if (buildEnvConfig) {
    initWithConfig(buildEnvConfig, false, 'env');
    void testConnection();
    return;
  }

  if (isValidFirebaseConfig(defaultFirebaseConfig)) {
    initWithConfig(defaultFirebaseConfig, false, 'env');
    void testConnection();
    return;
  }

  activeFirebaseConfig = EMPTY_FIREBASE_CONFIG;
  isCustomFirebaseConfig = false;
  isFirebaseConfigured = false;
  activeFirebaseSource = 'setup_required';
}

export function normalizePortalIdentifierToEmail(rawIdentifier: string): {
  email: string;
  userId: string;
} {
  const trimmed = rawIdentifier.trim();
  if (trimmed.includes('@')) {
    const email = trimmed.toLowerCase();
    return { email, userId: trimmed };
  }
  const cleanLocal = trimmed.toLowerCase().replace(/[^a-z0-9._-]/g, '');
  return {
    email: cleanLocal ? `${cleanLocal}@provati.school` : '',
    userId: trimmed,
  };
}

export async function createSecondaryFirebaseUser(
  rawIdentifier: string,
  password: string,
  displayName?: string
): Promise<{ uid: string; email: string; userId: string }> {
  if (!isFirebaseConfigured || !isValidFirebaseConfig(activeFirebaseConfig)) {
    throw new Error('Firebase is not configured yet. Add FIREBASE_CONFIG_JSON or configure Firebase first.');
  }
  const { email, userId } = normalizePortalIdentifierToEmail(rawIdentifier);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Please enter a valid Email or User ID (e.g. teacher@school.com or TCH-105).');
  }
  if (!password || password.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }

  const secName = `user_creator_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  let secApp: FirebaseApp | null = null;
  let secAuth: Auth | null = null;
  try {
    secApp = initializeApp(activeFirebaseConfig, secName);
    secAuth = initializeAuth(secApp, { persistence: inMemoryPersistence });
    const cred = await createUserWithEmailAndPassword(secAuth, email, password);
    const cleanName = (displayName || userId || email.split('@')[0]).trim().slice(0, 160);
    if (cleanName) {
      await updateProfile(cred.user, { displayName: cleanName }).catch(() => {});
    }
    return {
      uid: cred.user.uid,
      email: cred.user.email || email,
      userId,
    };
  } finally {
    if (secAuth) {
      await signOut(secAuth).catch(() => {});
    }
    if (secApp) {
      await deleteApp(secApp).catch(() => {});
    }
  }
}

export async function testFirebaseConfigConnection(
  candidate: FirebaseRuntimeConfig
): Promise<{ ok: boolean; message: string }> {
  const probeName = `probe_${Date.now()}`;
  let tempApp: FirebaseApp | null = null;
  try {
    tempApp = initializeApp(candidate, probeName);
    const tempDb = candidate.firestoreDatabaseId
      ? getFirestore(tempApp, candidate.firestoreDatabaseId)
      : getFirestore(tempApp);
    await getDocFromServer(doc(tempDb, 'test', 'connection'));
    return { ok: true, message: `Connected to ${candidate.projectId}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('missing or insufficient')) {
      return { ok: true, message: `Connected to ${candidate.projectId} (Firestore reachable)` };
    }
    return { ok: false, message: msg };
  } finally {
    if (tempApp) {
      await deleteApp(tempApp).catch(() => {});
    }
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid,
      email: auth?.currentUser?.email,
      emailVerified: auth?.currentUser?.emailVerified,
      isAnonymous: auth?.currentUser?.isAnonymous,
      tenantId: auth?.currentUser?.tenantId,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    return true;
  }
}
