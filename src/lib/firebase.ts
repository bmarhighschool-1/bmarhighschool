import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  inMemoryPersistence,
  initializeAuth,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  type Auth,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  where,
  type Firestore,
} from 'firebase/firestore';
import defaultFirebaseConfig from '../../firebase-applet-config.json';
import type { UserAccount, UserRole } from '../types/school';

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

export function validatePortalUserId(
  rawIdentifier: string,
  lang: 'bn' | 'en' = 'bn'
): { ok: true; userId: string; email: string } | { ok: false; error: string } {
  const trimmed = String(rawIdentifier || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      error:
        lang === 'bn'
          ? 'পোর্টাল ইউজার আইডি (User ID) দিন (যেমন: TCH-101 বা user@school.com)।'
          : 'Please enter a Portal User ID (e.g. TCH-101 or user@school.com).',
    };
  }
  if (trimmed.length > 80) {
    return {
      ok: false,
      error:
        lang === 'bn'
          ? 'User ID সর্বোচ্চ ৮০ অক্ষরের হতে পারবে।'
          : 'User ID must be at most 80 characters.',
    };
  }
  if (trimmed.includes('@')) {
    const email = trimmed.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return {
        ok: false,
        error:
          lang === 'bn'
            ? 'সঠিক Email অথবা কেবল User ID দিন (যেমন: TCH-101, STD-2026-001)।'
            : 'Please enter a valid Email or plain User ID (e.g. TCH-101, STD-2026-001).',
      };
    }
    return { ok: true, userId: trimmed, email };
  }
  if (!/^[a-zA-Z0-9._-]{3,80}$/.test(trimmed)) {
    return {
      ok: false,
      error:
        lang === 'bn'
          ? 'User ID কমপক্ষে ৩ অক্ষরের হতে হবে এবং শুধু ইংরেজি অক্ষর, সংখ্যা, ".", "_" বা "-" ব্যবহার করা যাবে (ফাঁকা স্থান নয়)।'
          : 'User ID must be at least 3 characters and use only letters, numbers, ".", "_" or "-" (no spaces).',
    };
  }
  const { email, userId } = normalizePortalIdentifierToEmail(trimmed);
  return { ok: true, userId, email };
}

function mapFirebaseAuthCreationError(err: unknown, lang: 'bn' | 'en' = 'bn'): string {
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/email-already-in-use') {
    return lang === 'bn'
      ? 'এই User ID টি Firebase Auth-এ ইতিমধ্যে ব্যবহৃত হয়েছে। ভিন্ন User ID দিন।'
      : 'This User ID already exists in Firebase Authentication. Please use a different User ID.';
  }
  if (code === 'auth/operation-not-allowed') {
    return lang === 'bn'
      ? 'Firebase Console → Authentication → Sign-in method থেকে Email/Password চালু করুন।'
      : 'Please enable Email/Password sign-in provider in Firebase Console → Authentication.';
  }
  if (code === 'auth/weak-password') {
    return lang === 'bn'
      ? 'পাসওয়ার্ডটি খুবই দুর্বল; অন্তত ৬ অক্ষরের পাসওয়ার্ড দিন।'
      : 'Password is too weak; please use at least 6 characters.';
  }
  if (code === 'auth/network-request-failed') {
    return lang === 'bn'
      ? 'নেটওয়ার্ক সংযোগ না থাকায় Firebase Auth অ্যাকাউন্ট তৈরি করা যায়নি।'
      : 'Network error while creating Firebase Auth account. Check your internet connection.';
  }
  return err instanceof Error ? err.message : String(err);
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
    try {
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
    } catch (createErr) {
      const code = (createErr as { code?: string })?.code || '';
      if (code === 'auth/email-already-in-use') {
        try {
          const recovered = await signInWithEmailAndPassword(secAuth, email, password);
          const existingSnap = db ? await getDoc(doc(db, 'users', recovered.user.uid)).catch(() => null) : null;
          if (!existingSnap || !existingSnap.exists()) {
            const cleanName = (displayName || userId || email.split('@')[0]).trim().slice(0, 160);
            if (cleanName) {
              await updateProfile(recovered.user, { displayName: cleanName }).catch(() => {});
            }
            return {
              uid: recovered.user.uid,
              email: recovered.user.email || email,
              userId,
            };
          }
        } catch {
          // Password mismatch or account already claimed; fall through to duplicate error
        }
      }
      throw new Error(mapFirebaseAuthCreationError(createErr, 'en'));
    }
  } finally {
    if (secAuth) {
      await signOut(secAuth).catch(() => {});
    }
    if (secApp) {
      await deleteApp(secApp).catch(() => {});
    }
  }
}

export interface ProvisionPortalAccountParams {
  rawUserId: string;
  password?: string;
  displayName: string;
  role: UserRole;
  lang?: 'bn' | 'en';
  allowExistingParentReuse?: boolean;
  existingLinkedUid?: string;
  idToken?: string | null;
}

export interface ProvisionPortalAccountResult {
  uid: string;
  email: string;
  userId: string;
  alreadyExisted: boolean;
  needsClientUserDocWrite: boolean;
  existingUser?: UserAccount;
}

export async function provisionPortalFirebaseAccount({
  rawUserId,
  password = '',
  displayName,
  role,
  lang = 'bn',
  allowExistingParentReuse = false,
  existingLinkedUid = '',
  idToken,
}: ProvisionPortalAccountParams): Promise<ProvisionPortalAccountResult> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error(
      lang === 'bn'
        ? 'ইন্টারনেট সংযোগ ছাড়া Firebase Auth অ্যাকাউন্ট তৈরি বা আপডেট করা যাবে না। অনলাইনে এসে চেষ্টা করুন।'
        : 'Cannot create or update Firebase Auth accounts while offline. Please connect to the internet and try again.'
    );
  }
  if (!isFirebaseConfigured || !isValidFirebaseConfig(activeFirebaseConfig) || !db || !auth) {
    throw new Error(
      lang === 'bn'
        ? 'Firebase কনফিগার করা হয়নি। প্রথমে System Config থেকে Firebase সেটআপ করুন।'
        : 'Firebase is not configured yet. Please configure Firebase in System Config first.'
    );
  }

  const validation = validatePortalUserId(rawUserId, lang);
  if (!validation.ok) {
    throw new Error(validation.error);
  }
  const { userId, email } = validation;
  const cleanName = (displayName || userId || email.split('@')[0]).trim().slice(0, 160);
  const cleanPassword = String(password || '').trim();

  // Check Firestore users collection for existing account with this normalized email
  let existingFound: UserAccount | null = null;
  try {
    const snap = await getDocs(
      query(collection(db, 'users'), where('email', '==', email), limit(1))
    );
    if (!snap.empty) {
      const docSnap = snap.docs[0];
      const data = docSnap.data() as UserAccount;
      existingFound = { ...data, uid: data.uid || docSnap.id };
    }
  } catch {
    // Non-admin caller may lack list permission on /users; server or Auth checks will handle duplicates
  }

  if (existingFound) {
    if (existingLinkedUid && existingFound.uid === existingLinkedUid) {
      return {
        uid: existingFound.uid,
        email: existingFound.email || email,
        userId: existingFound.userId || userId,
        alreadyExisted: true,
        needsClientUserDocWrite: false,
        existingUser: existingFound,
      };
    }
    if (allowExistingParentReuse && role === 'parent') {
      if (existingFound.role !== 'parent') {
        throw new Error(
          lang === 'bn'
            ? `User ID "${userId}" ইতিমধ্যে "${existingFound.role}" অ্যাকাউন্টে ব্যবহৃত হয়েছে। অভিভাবকের জন্য আলাদা User ID দিন।`
            : `User ID "${userId}" already belongs to a "${existingFound.role}" account. Please use a different User ID for the guardian.`
        );
      }
      return {
        uid: existingFound.uid,
        email: existingFound.email || email,
        userId: existingFound.userId || userId,
        alreadyExisted: true,
        needsClientUserDocWrite: false,
        existingUser: existingFound,
      };
    }
    throw new Error(
      lang === 'bn'
        ? `User ID "${userId}" ইতিমধ্যে আরেকটি অ্যাকাউন্টে ব্যবহৃত হয়েছে। অনুগ্রহ করে ভিন্ন User ID দিন।`
        : `User ID "${userId}" is already registered to another account. Please choose a different User ID.`
    );
  }

  if (!cleanPassword || cleanPassword.length < 6) {
    throw new Error(
      lang === 'bn'
        ? `"${userId}" অ্যাকাউন্ট তৈরির জন্য কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।`
        : `A password of at least 6 characters is required to create account "${userId}".`
    );
  }

  const activeToken =
    idToken || (await auth.currentUser?.getIdToken().catch(() => null)) || null;

  if (activeToken) {
    const srvResp = await fetch('/api/admin/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({
        action: 'create_user',
        identifier: userId,
        password: cleanPassword,
        displayName: cleanName,
        role,
        linkSelection: 'none',
      }),
    }).catch(() => null);

    if (srvResp) {
      const rJson = (await srvResp.json().catch(() => ({}))) as {
        ok?: boolean;
        serverSynced?: boolean;
        fallbackToClientAuth?: boolean;
        error?: string;
        user?: UserAccount;
      };
      if (srvResp.ok && rJson.ok && rJson.user?.uid) {
        return {
          uid: rJson.user.uid,
          email: rJson.user.email || email,
          userId: rJson.user.userId || userId,
          alreadyExisted: false,
          needsClientUserDocWrite: false,
          existingUser: rJson.user,
        };
      }
      if (!srvResp.ok && [400, 403, 409].includes(srvResp.status)) {
        throw new Error(rJson.error || 'Failed to create Firebase Auth user.');
      }
    }
  }

  try {
    const created = await createSecondaryFirebaseUser(userId, cleanPassword, cleanName);
    return {
      uid: created.uid,
      email: created.email,
      userId: created.userId || userId,
      alreadyExisted: false,
      needsClientUserDocWrite: true,
    };
  } catch (err) {
    throw new Error(mapFirebaseAuthCreationError(err, lang));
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
