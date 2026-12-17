import { arrayRemove, arrayUnion, doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { getApp, getApps, initializeApp } from 'firebase/app';
import { getMessaging, getToken } from 'firebase/messaging';
import { auth, db } from './firebase';
import { getCategoryLabel } from './permissions';
import type {
  Language,
  MessageTypePolicyKey,
  MessengerCategory,
  NotificationQueueItem,
  SchoolMessage,
  SchoolSettings,
  TeacherPrivateRecord,
  UserAccount,
} from '../types/school';

export function cleanMessengerPageUsername(raw?: string): string {
  if (!raw) return '';
  let val = raw.trim();
  if (!val) return '';
  val = val
    .replace(/^https?:\/\/(www\.)?(m\.me|messenger\.com\/t|facebook\.com)\//i, '')
    .replace(/^@/, '')
    .split(/[?#]/)[0]
    .replace(/\/+$/, '')
    .trim();
  return val;
}

export function buildMessengerConnectUrl(
  pageUsername: string | undefined,
  code: string | undefined,
  name: string | undefined
): string {
  const cleanPage = cleanMessengerPageUsername(pageUsername);
  if (!cleanPage) return '';
  const safeCode = (code || '').trim();
  const safeName = (name || '').trim();
  const textPayload = [safeCode, safeName].filter(Boolean).join(' ');
  const params = new URLSearchParams();
  if (safeCode) params.set('ref', safeCode);
  if (textPayload) params.set('text', textPayload);
  const qs = params.toString().replace(/\+/g, '%20');
  return `https://m.me/${encodeURIComponent(cleanPage)}${qs ? `?${qs}` : ''}`;
}

export async function checkMessengerConnectionStatus(options: {
  portalToken?: string | null;
  studentId?: string;
  teacherId?: string;
}): Promise<{
  connected: boolean;
  pushConnected: boolean;
  pageUsername?: string;
} | null> {
  let bearer = options.portalToken || '';
  if (!bearer && auth?.currentUser) {
    try {
      bearer = await auth.currentUser.getIdToken();
    } catch {
      bearer = '';
    }
  }
  if (!bearer) return null;

  const params = new URLSearchParams();
  if (options.studentId) params.set('studentId', options.studentId);
  if (options.teacherId) params.set('teacherId', options.teacherId);
  const qs = params.toString();

  try {
    const resp = await fetch(`/api/portal/messenger-status${qs ? `?${qs}` : ''}`, {
      headers: { Authorization: `Bearer ${bearer}` },
    });
    if (!resp.ok) return null;
    return (await resp.json()) as {
      connected: boolean;
      pushConnected: boolean;
      pageUsername?: string;
    };
  } catch {
    return null;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function waitForSwActive(reg: ServiceWorkerRegistration, timeoutMs = 8000): Promise<void> {
  if (reg.active) return Promise.resolve();
  const worker = reg.installing || reg.waiting;
  if (!worker) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      worker.removeEventListener('statechange', onState);
      window.clearTimeout(timer);
      resolve();
    };
    const onState = () => {
      if (worker.state === 'activated' || worker.state === 'redundant') {
        done();
      }
    };
    const timer = window.setTimeout(done, timeoutMs);
    worker.addEventListener('statechange', onState);
  });
}

function sameApplicationServerKey(existingKeyBuf: ArrayBuffer | null | undefined, targetBytes: Uint8Array): boolean {
  if (!existingKeyBuf) return false;
  const existing = new Uint8Array(existingKeyBuf);
  if (existing.length !== targetBytes.length) return false;
  for (let i = 0; i < existing.length; i += 1) {
    if (existing[i] !== targetBytes[i]) return false;
  }
  return true;
}

export interface RegisterPushOptions {
  settings: SchoolSettings;
  user: UserAccount;
  portalToken?: string | null;
  studentId?: string;
  teacherId?: string;
  serverVapidPublicKey?: string;
  serverFirebasePushConfig?: SchoolSettings['pushConfig'];
}

export interface RegisterPushResult {
  ok: boolean;
  permission: NotificationPermission | 'unsupported';
  tokensCount: number;
  error?: string;
}

export async function registerPushForActiveUser({
  settings,
  user,
  portalToken,
  studentId,
  teacherId,
  serverVapidPublicKey,
  serverFirebasePushConfig,
}: RegisterPushOptions): Promise<RegisterPushResult> {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    !('serviceWorker' in navigator)
  ) {
    return { ok: false, permission: 'unsupported', tokensCount: 0, error: 'Browser push is not supported here.' };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    return {
      ok: false,
      permission,
      tokensCount: 0,
      error: permission === 'denied' ? 'Browser notification permission denied.' : 'Permission dismissed.',
    };
  }

  const collectedTokens: string[] = [];
  let registration: ServiceWorkerRegistration | null = null;
  try {
    registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
      scope: '/firebase-cloud-messaging-push-scope',
    });
    await waitForSwActive(registration);
  } catch (err) {
    return {
      ok: false,
      permission,
      tokensCount: 0,
      error: err instanceof Error ? err.message : 'Service worker registration failed.',
    };
  }

  const buildPushCfg =
    typeof __ENV_PUSH_CONFIG__ !== 'undefined' && __ENV_PUSH_CONFIG__
      ? __ENV_PUSH_CONFIG__
      : null;

  let healthVapidKey = '';
  let healthPushConfig: SchoolSettings['pushConfig'] | undefined = serverFirebasePushConfig;
  if (!serverVapidPublicKey || !healthPushConfig?.appId) {
    try {
      const h = await fetch('/api/health');
      if (h.ok) {
        const contentType = h.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const hj = (await h.json()) as {
            vapidPublicKey?: string;
            firebasePushConfig?: SchoolSettings['pushConfig'];
          };
          if (hj.vapidPublicKey) healthVapidKey = hj.vapidPublicKey;
          if (!healthPushConfig && hj.firebasePushConfig) {
            healthPushConfig = hj.firebasePushConfig;
          }
        }
      }
    } catch {
      // Ignore offline/static host error
    }
  }

  // 1. Standard Web Push subscription (works when browser is closed without needing GCP IAM/SA key)
  const vapidKeyToUse =
    (serverVapidPublicKey || '').trim() ||
    healthVapidKey.trim() ||
    (settings.pushConfig?.vapidKey || '').trim() ||
    (healthPushConfig?.vapidKey || '').trim() ||
    (buildPushCfg?.vapidKey || '').trim();

  let lastPushErr = '';
  if ('PushManager' in window && registration && vapidKeyToUse) {
    const candidateKeys = Array.from(
      new Set(
        [
          serverVapidPublicKey?.trim(),
          healthVapidKey.trim(),
          settings.pushConfig?.vapidKey?.trim(),
          healthPushConfig?.vapidKey?.trim(),
          buildPushCfg?.vapidKey?.trim(),
          vapidKeyToUse,
        ].filter(Boolean)
      )
    ) as string[];

    for (const key of candidateKeys) {
      try {
        const keyBytes = urlBase64ToUint8Array(key);
        let existingSub = await registration.pushManager.getSubscription();
        if (existingSub && !sameApplicationServerKey(existingSub.options?.applicationServerKey, keyBytes)) {
          await existingSub.unsubscribe().catch(() => {});
          existingSub = null;
        }
        if (!existingSub) {
          existingSub = await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: keyBytes as BufferSource,
          });
        }
        if (existingSub) {
          const jsonStr = JSON.stringify(existingSub.toJSON());
          if (jsonStr && jsonStr.length <= 1500) {
            collectedTokens.push(jsonStr);
            break;
          }
        }
      } catch (err) {
        lastPushErr = err instanceof Error ? err.message : String(err);
      }
    }
  }

  // 2. Optional Firebase Cloud Messaging token (from UI Push Config or Cloudflare env vars)
  const cfg = {
    apiKey:
      settings.pushConfig?.apiKey?.trim() ||
      healthPushConfig?.apiKey?.trim() ||
      buildPushCfg?.apiKey?.trim() ||
      '',
    projectId:
      settings.pushConfig?.projectId?.trim() ||
      healthPushConfig?.projectId?.trim() ||
      buildPushCfg?.projectId?.trim() ||
      '',
    messagingSenderId:
      settings.pushConfig?.messagingSenderId?.trim() ||
      healthPushConfig?.messagingSenderId?.trim() ||
      buildPushCfg?.messagingSenderId?.trim() ||
      '',
    appId:
      settings.pushConfig?.appId?.trim() ||
      healthPushConfig?.appId?.trim() ||
      buildPushCfg?.appId?.trim() ||
      '',
    vapidKey:
      settings.pushConfig?.vapidKey?.trim() ||
      serverVapidPublicKey?.trim() ||
      healthPushConfig?.vapidKey?.trim() ||
      buildPushCfg?.vapidKey?.trim() ||
      vapidKeyToUse,
  };
  if (cfg.apiKey && cfg.projectId && cfg.vapidKey && cfg.messagingSenderId && cfg.appId && registration) {
    try {
      const pushAppName = 'school_push_client';
      const existingApps = getApps();
      const pushApp =
        existingApps.find((a) => a.name === pushAppName) ||
        initializeApp(
          {
            apiKey: cfg.apiKey,
            projectId: cfg.projectId,
            messagingSenderId: cfg.messagingSenderId,
            appId: cfg.appId,
          },
          pushAppName
        ) ||
        getApp();
      const messaging = getMessaging(pushApp);
      const fcmToken = await getToken(messaging, {
        vapidKey: cfg.vapidKey,
        serviceWorkerRegistration: registration,
      });
      if (fcmToken && !collectedTokens.includes(fcmToken)) {
        collectedTokens.push(fcmToken);
      }
    } catch (err) {
      if (!lastPushErr) {
        lastPushErr = err instanceof Error ? err.message : String(err);
      }
    }
  }

  if (collectedTokens.length === 0) {
    const reason = !vapidKeyToUse
      ? 'No VAPID public key available from server (/api/health) or Settings.'
      : lastPushErr || 'check VAPID configuration';
    return {
      ok: false,
      permission,
      tokensCount: 0,
      error: `Push subscription could not be created (${reason}).`,
    };
  }

  // Persist to backend API (works for both Portal Token & Firebase Auth Token)
  let bearerToken = portalToken || '';
  if (!bearerToken && auth?.currentUser) {
    try {
      bearerToken = await auth.currentUser.getIdToken();
    } catch {
      bearerToken = '';
    }
  }

  if (bearerToken) {
    try {
      localStorage.setItem('provati_last_push_tokens', JSON.stringify(collectedTokens));
      await fetch('/api/portal/push-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearerToken}`,
        },
        body: JSON.stringify({
          tokens: collectedTokens,
          platform: 'web',
          studentId: studentId || user.linkedStudentId || user.linkedStudentIds?.[0] || undefined,
          teacherId: teacherId || user.linkedTeacherId || undefined,
        }),
      });
    } catch {
      // Non-fatal
    }
  } else {
    try {
      localStorage.setItem('provati_last_push_tokens', JSON.stringify(collectedTokens));
    } catch {
      // ignore storage quota
    }
  }

  // Also persist directly to Firestore for Firebase-authenticated sessions
  if (!portalToken && auth?.currentUser && db) {
    try {
      await updateDoc(doc(db, 'users', auth.currentUser.uid), {
        pushTokens: arrayUnion(...collectedTokens.slice(0, 3)),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Ignore if user doc doesn't exist yet
    }
    const targetStudentId = studentId || user.linkedStudentId || user.linkedStudentIds?.[0];
    if (targetStudentId) {
      try {
        await updateDoc(doc(db, 'students', targetStudentId), {
          pushTokens: arrayUnion(...collectedTokens.slice(0, 3)),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Ignore if student rule does not match current role
      }
    }
    const targetTeacherId = teacherId || user.linkedTeacherId;
    if (targetTeacherId) {
      try {
        await updateDoc(doc(db, 'teachers', targetTeacherId), {
          pushTokens: arrayUnion(...collectedTokens.slice(0, 3)),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Ignore if teacher rule does not match current role
      }
    }
  }

  return { ok: true, permission, tokensCount: collectedTokens.length };
}

export async function unregisterPushTokenOnLogout(options: {
  portalToken?: string | null;
  user?: Pick<UserAccount, 'uid' | 'linkedStudentId' | 'linkedStudentIds' | 'linkedTeacherId'> | null;
}): Promise<void> {
  let storedTokens: string[] = [];
  try {
    const raw = localStorage.getItem('provati_last_push_tokens');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) storedTokens = parsed.map((t) => String(t || '')).filter(Boolean);
    }
    localStorage.removeItem('provati_last_push_tokens');
  } catch {
    storedTokens = [];
  }

  if (storedTokens.length === 0) return;
  const bearer = await getActiveBearerToken(options.portalToken);
  if (bearer) {
    try {
      await fetch('/api/portal/push-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify({
          action: 'remove',
          tokens: storedTokens,
        }),
      });
    } catch {
      // non-fatal
    }
  }

  if (!options.portalToken && auth?.currentUser && db) {
    try {
      await updateDoc(doc(db, 'users', auth.currentUser.uid), {
        pushTokens: arrayRemove(...storedTokens),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // ignore
    }
    const stuId = options.user?.linkedStudentId || options.user?.linkedStudentIds?.[0];
    if (stuId) {
      try {
        await updateDoc(doc(db, 'students', stuId), {
          pushTokens: arrayRemove(...storedTokens),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // ignore
      }
    }
    if (options.user?.linkedTeacherId) {
      try {
        await updateDoc(doc(db, 'teachers', options.user.linkedTeacherId), {
          pushTokens: arrayRemove(...storedTokens),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // ignore
      }
    }
  }
}

export interface MultiChannelDispatchParams {
  settings: SchoolSettings;
  portalToken?: string | null;
  targetType: 'student' | 'teacher' | 'head_teacher' | 'all_staff' | 'all_students' | 'broadcast';
  studentId?: string;
  teacherId?: string;
  psid?: string;
  recipientName?: string;
  recipientPhone?: string;
  titleBn?: string;
  messageBn: string;
  url?: string;
  skipWhatsapp?: boolean;
  audience?: 'All' | 'Teachers' | 'Students' | 'Guardians';
  targetClass?: string;
  moduleType?: string;
  subject?: string;
  studentCode?: string;
  studentName?: string;
  guardianName?: string;
  sentByName?: string;
  sentByRole?: string;
  tag?: string;
  skipCentralAlert?: boolean;
  centralMessageType?: MessageTypePolicyKey;
  centralCategory?: MessengerCategory;
  eventId?: string;
  eventTime?: string;
  titleEn?: string;
  messageEn?: string;
}

export type DeliveryChannelStatus = 'None' | 'Pending' | 'Sent' | 'Failed';

export function resolveQueueChannelFromFlags(flags: {
  whatsapp?: boolean;
  messenger?: boolean;
  push?: boolean;
}): NotificationQueueItem['channel'] {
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

export function buildInitialQueueState(
  settings: SchoolSettings | undefined,
  options?: { allowWhatsapp?: boolean; hasPhone?: boolean }
): {
  channel: NotificationQueueItem['channel'];
  status: NotificationQueueItem['status'];
  messengerStatus: DeliveryChannelStatus;
  pushStatus: DeliveryChannelStatus;
  errorReason: string;
} {
  const waOn = Boolean(settings?.whatsappEnabled) && options?.allowWhatsapp !== false;
  const msOn = Boolean(settings?.messengerEnabled);
  const puOn = Boolean(settings?.pushEnabled);
  const hasPhone = options?.hasPhone ?? true;
  const channel = resolveQueueChannelFromFlags({
    whatsapp: waOn,
    messenger: msOn,
    push: puOn,
  });
  const waOnlyFailed = waOn && !hasPhone && !msOn && !puOn;
  return {
    channel,
    status: waOnlyFailed ? 'Failed' : 'Pending',
    messengerStatus: msOn ? 'Pending' : 'None',
    pushStatus: puOn ? 'Pending' : 'None',
    errorReason: waOn && !hasPhone ? 'Missing valid phone number' : '',
  };
}

export async function dispatchMultiChannelNotification(
  params: MultiChannelDispatchParams
): Promise<{
  whatsappSent?: boolean;
  messengerSent?: boolean;
  pushSent?: boolean;
  whatsappStatus?: DeliveryChannelStatus;
  messengerStatus?: DeliveryChannelStatus;
  pushStatus?: DeliveryChannelStatus;
  error?: string;
}> {
  const { settings, portalToken, ...rest } = params;

  if (!params.skipCentralAlert) {
    const inferred = inferCentralMetaFromMultiChannel(params);
    const msgTypeCfg = settings.notificationPolicy?.messageTypes?.[inferred.messageType];
    if (msgTypeCfg?.enabled !== false) {
      void triggerCentralNotificationAlert({
        portalToken,
        messageType: inferred.messageType,
        category: inferred.category,
        studentId: params.studentId,
        targetUid: undefined,
        targetRole: params.targetType === 'head_teacher' ? 'head_teacher' : undefined,
        recipientName: params.recipientName,
        titleBn: params.titleBn || inferred.defaultTitleBn,
        titleEn: params.titleEn || inferred.defaultTitleEn,
        messageBn: params.messageBn,
        messageEn: params.messageEn || params.messageBn,
        eventId: params.eventId,
        eventTime: params.eventTime || new Date().toISOString(),
        showPopup: msgTypeCfg?.showPopup,
        pushEnabled:
          msgTypeCfg?.pushEnabled !== undefined
            ? msgTypeCfg.pushEnabled
            : settings.pushEnabled !== false,
      });
    }
  }

  const anyEnabled = Boolean(
    settings.whatsappEnabled || settings.messengerEnabled || settings.pushEnabled
  );
  if (!anyEnabled) return {};

  // For Messenger / Push (or full multi-channel when requested), send through server
  if (!settings.messengerEnabled && !settings.pushEnabled && params.skipWhatsapp) {
    return {};
  }

  let bearer = portalToken || '';
  if (!bearer && auth?.currentUser) {
    try {
      bearer = await auth.currentUser.getIdToken();
    } catch {
      bearer = '';
    }
  }
  if (!bearer) return {};

  try {
    const resp = await fetch('/api/notifications/dispatch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({
        ...rest,
        whatsappEnabled: Boolean(settings.whatsappEnabled),
        messengerEnabled: Boolean(settings.messengerEnabled),
        pushEnabled: Boolean(settings.pushEnabled),
        headTeacherPhone: settings.headTeacherPhone || '',
        staffAlertPhones: settings.staffAlertPhones || '',
      }),
    });
    if (!resp.ok) {
      const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
      return { error: errJson.error || `HTTP ${resp.status}` };
    }
    return (await resp.json()) as {
      whatsappSent?: boolean;
      messengerSent?: boolean;
      pushSent?: boolean;
      whatsappStatus?: DeliveryChannelStatus;
      messengerStatus?: DeliveryChannelStatus;
      pushStatus?: DeliveryChannelStatus;
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Multi-channel dispatch failed' };
  }
}

const KNOWN_ROLE_CODES = new Set([
  'super_admin',
  'school_admin',
  'head_teacher',
  'teacher',
  'staff',
  'accountant',
  'receptionist',
  'parent',
  'scanner',
  'student',
]);

function findMatchingTeacherProfile(
  senderUid: string | undefined,
  senderName: string | undefined,
  teachers: TeacherPrivateRecord[] | undefined,
  linkedTeacherId?: string
): TeacherPrivateRecord | undefined {
  if (!teachers || teachers.length === 0) return undefined;
  const uid = (senderUid || '').trim();
  if (linkedTeacherId) {
    const byLink = teachers.find((t) => t.id === linkedTeacherId);
    if (byLink) return byLink;
  }
  if (uid) {
    const byUid = teachers.find(
      (t) =>
        (t.ownerUid && t.ownerUid === uid) ||
        t.id === uid ||
        (t.portalUserId && (t.portalUserId === uid || `portal_${t.portalUserId}` === uid))
    );
    if (byUid) return byUid;
  }
  const cleanName = (senderName || '').trim().toLowerCase();
  if (cleanName) {
    return teachers.find(
      (t) =>
        (t.nameBn && t.nameBn.trim().toLowerCase() === cleanName) ||
        (t.nameEn && t.nameEn.trim().toLowerCase() === cleanName) ||
        (t.portalUserId && t.portalUserId.trim().toLowerCase() === cleanName) ||
        (t.teacherCode && t.teacherCode.trim().toLowerCase() === cleanName)
    );
  }
  return undefined;
}

export function buildActorSenderProfile(options: {
  user: Pick<UserAccount, 'uid' | 'userId' | 'displayName' | 'role' | 'linkedTeacherId'>;
  teachers?: TeacherPrivateRecord[];
  lang: Language;
}): { senderName: string; senderRole: string } {
  const { user, teachers, lang } = options;
  const profile = findMatchingTeacherProfile(
    user.uid,
    user.displayName,
    teachers,
    user.linkedTeacherId
  );
  const nameRaw =
    (lang === 'bn' ? profile?.nameBn || profile?.nameEn : profile?.nameEn || profile?.nameBn) ||
    user.displayName ||
    'Teacher';
  const designationRaw =
    (lang === 'bn'
      ? profile?.designationBn || profile?.designationEn
      : profile?.designationEn || profile?.designationBn) ||
    getCategoryLabel(profile?.roleType || user.role, lang) ||
    user.role ||
    'teacher';

  return {
    senderName: nameRaw.trim().slice(0, 160) || 'Teacher',
    senderRole: designationRaw.trim().slice(0, 60) || 'teacher',
  };
}

export function resolveSenderProfileDisplay(options: {
  msg: Pick<SchoolMessage, 'senderUid' | 'senderName' | 'senderRole'>;
  teachers?: TeacherPrivateRecord[];
  user?: Pick<UserAccount, 'uid' | 'displayName' | 'role' | 'linkedTeacherId'> | null;
  lang: Language;
}): { name: string; designation: string } {
  const { msg, teachers, user, lang } = options;
  const isCurrentSender = Boolean(user && msg.senderUid && user.uid === msg.senderUid);
  const matched = findMatchingTeacherProfile(
    msg.senderUid,
    msg.senderName,
    teachers,
    isCurrentSender ? user?.linkedTeacherId : undefined
  );

  const name = (
    (lang === 'bn' ? matched?.nameBn || matched?.nameEn : matched?.nameEn || matched?.nameBn) ||
    (isCurrentSender ? user?.displayName : undefined) ||
    msg.senderName ||
    (lang === 'bn' ? 'প্রশাসন' : 'Administration')
  ).trim();

  const rawRole = (msg.senderRole || '').trim();
  const profileDesig = (
    lang === 'bn'
      ? matched?.designationBn || matched?.designationEn
      : matched?.designationEn || matched?.designationBn
  )?.trim();

  let designation = profileDesig || '';
  if (!designation) {
    if (matched?.roleType) {
      designation = getCategoryLabel(matched.roleType, lang);
    } else if (KNOWN_ROLE_CODES.has(rawRole)) {
      designation =
        rawRole === 'student'
          ? lang === 'bn'
            ? 'শিক্ষার্থী (Student)'
            : 'Student'
          : getCategoryLabel(rawRole, lang);
    } else if (rawRole) {
      designation = rawRole;
    } else if (isCurrentSender && user?.role) {
      designation = getCategoryLabel(user.role, lang);
    }
  }

  return { name, designation };
}

export function formatMessageDateTime(
  msg: Pick<SchoolMessage, 'id' | 'createdAt'>,
  lang: Language
): string {
  const raw = msg.createdAt as
    | { seconds?: number; _seconds?: number; toMillis?: () => number; toDate?: () => Date }
    | string
    | number
    | undefined;

  let dt: Date | null = null;
  let hasTime = true;

  if (raw && typeof raw === 'object') {
    if (typeof raw.toDate === 'function') dt = raw.toDate();
    else if (typeof raw.toMillis === 'function') dt = new Date(raw.toMillis());
    else if (typeof raw.seconds === 'number') dt = new Date(raw.seconds * 1000);
    else if (typeof raw._seconds === 'number') dt = new Date(raw._seconds * 1000);
  } else if (typeof raw === 'string' || typeof raw === 'number') {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) dt = d;
  }

  if (!dt || Number.isNaN(dt.getTime())) {
    const tsMatch = String(msg.id || '').match(/(\d{12,15})/);
    if (tsMatch) {
      const d = new Date(Number(tsMatch[1]));
      if (!Number.isNaN(d.getTime())) dt = d;
    }
  }

  if (!dt || Number.isNaN(dt.getTime())) {
    const ymdMatch = String(msg.id || '').match(/(\d{4}-\d{2}-\d{2})/);
    if (ymdMatch) {
      const d = new Date(`${ymdMatch[1]}T00:00:00`);
      if (!Number.isNaN(d.getTime())) {
        dt = d;
        hasTime = false;
      }
    }
  }

  if (!dt || Number.isNaN(dt.getTime())) return '';

  const locale = lang === 'bn' ? 'bn-BD' : 'en-GB';
  const datePart = dt.toLocaleDateString(locale, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  if (!hasTime) return datePart;
  const timePart = dt.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${datePart}, ${timePart}`;
}

export async function getActiveBearerToken(portalToken?: string | null): Promise<string> {
  if (portalToken) return portalToken;
  if (auth?.currentUser) {
    try {
      return await auth.currentUser.getIdToken();
    } catch {
      return '';
    }
  }
  return '';
}

export interface MessengerApiStatusResponse {
  ok: boolean;
  apiConnected?: boolean;
  pageId?: string;
  pageName?: string;
  pageUsername?: string;
  callbackUrl?: string;
  hasVerifyToken?: boolean;
  hasPageAccessToken?: boolean;
  hasAppSecret?: boolean;
  hasServiceAccount?: boolean;
  webhookVerified?: boolean;
  lastWebhookEventAt?: string | null;
  lastSuccessfulSendAt?: string | null;
  lastError?: string;
  error?: string;
}

export async function fetchMessengerApiStatus(
  portalToken?: string | null
): Promise<MessengerApiStatusResponse | null> {
  const bearer = await getActiveBearerToken(portalToken);
  if (!bearer) return null;
  try {
    const resp = await fetch('/api/messenger/status', {
      headers: { Authorization: `Bearer ${bearer}` },
    });
    if (!resp.ok) return null;
    return (await resp.json()) as MessengerApiStatusResponse;
  } catch {
    return null;
  }
}

export async function testMessengerApiConnection(
  portalToken?: string | null
): Promise<{
  ok: boolean;
  connected?: boolean;
  pageId?: string;
  pageName?: string;
  pageUsername?: string;
  error?: string;
}> {
  const bearer = await getActiveBearerToken(portalToken);
  if (!bearer) return { ok: false, error: 'Authentication required' };
  try {
    const resp = await fetch('/api/messenger/test-connection', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({}),
    });
    return (await resp.json()) as {
      ok: boolean;
      connected?: boolean;
      pageId?: string;
      pageName?: string;
      pageUsername?: string;
      error?: string;
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function sendMessengerApiTestMessage(params: {
  portalToken?: string | null;
  psid: string;
  messageText: string;
  studentId?: string;
  studentCode?: string;
  studentName?: string;
  tag?: string;
  bypassPolicy?: boolean;
}): Promise<{
  ok: boolean;
  status?: string;
  fbMessageId?: string;
  errorCode?: string;
  errorMessage?: string;
}> {
  const bearer = await getActiveBearerToken(params.portalToken);
  if (!bearer) return { ok: false, errorMessage: 'Authentication required' };
  try {
    const resp = await fetch('/api/messenger/test-message', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify(params),
    });
    return (await resp.json()) as {
      ok: boolean;
      status?: string;
      fbMessageId?: string;
      errorCode?: string;
      errorMessage?: string;
    };
  } catch (err) {
    return { ok: false, errorMessage: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function sendMessengerApiNotification(params: {
  portalToken?: string | null;
  psid: string;
  messageText: string;
  moduleType: string;
  subject?: string;
  studentId?: string;
  studentCode?: string;
  studentName?: string;
  guardianName?: string;
  sentByName?: string;
  sentByRole?: string;
  tag?: string;
}): Promise<{
  ok: boolean;
  status?: string;
  errorMessage?: string;
}> {
  const cleanPsid = (params.psid || '').trim();
  if (!cleanPsid || !/^\d{6,40}$/.test(cleanPsid)) {
    return { ok: false, status: 'Skipped', errorMessage: 'Missing valid numeric PSID' };
  }
  const bearer = await getActiveBearerToken(params.portalToken);
  if (!bearer) return { ok: false, status: 'Pending', errorMessage: 'Not authenticated' };
  try {
    const resp = await fetch('/api/messenger/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify(params),
    });
    return (await resp.json()) as { ok: boolean; status?: string; errorMessage?: string };
  } catch (err) {
    return {
      ok: false,
      status: 'Failed',
      errorMessage: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function linkGuardianMessengerMapping(params: {
  portalToken?: string | null;
  psid: string;
  guardianName?: string;
  studentIds: string[];
  studentNames: string[];
  consent: boolean;
  status: 'active' | 'disconnected' | 'blocked';
}): Promise<{ ok: boolean; error?: string }> {
  const bearer = await getActiveBearerToken(params.portalToken);
  if (!bearer) return { ok: false, error: 'Authentication required' };
  try {
    const resp = await fetch('/api/messenger/link', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify(params),
    });
    return (await resp.json()) as { ok: boolean; error?: string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}
export async function triggerCentralNotificationAlert(params: {
  portalToken?: string | null;
  messageType: string;
  category: string;
  studentId?: string;
  targetUid?: string;
  targetRole?: string;
  recipientName?: string;
  titleBn: string;
  titleEn?: string;
  messageBn: string;
  messageEn?: string;
  eventId?: string;
  eventTime?: string;
  showPopup?: boolean;
  pushEnabled?: boolean;
}): Promise<{ ok: boolean; skipped?: boolean; error?: string }> {
  const bearer = await getActiveBearerToken(params.portalToken);
  if (!bearer) return { ok: false, error: 'Not authenticated' };
  try {
    const resp = await fetch('/api/central-messenger/trigger-alert', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify(params),
    });
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: err.error || `HTTP ${resp.status}` };
    }
    return (await resp.json()) as { ok: boolean; skipped?: boolean };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

function inferCentralMetaFromMultiChannel(params: MultiChannelDispatchParams): {
  messageType: MessageTypePolicyKey;
  category: MessengerCategory;
  defaultTitleBn: string;
  defaultTitleEn: string;
} {
  if (params.centralMessageType && params.centralCategory) {
    return {
      messageType: params.centralMessageType,
      category: params.centralCategory,
      defaultTitleBn: params.titleBn || 'স্কুল এলার্ট',
      defaultTitleEn: params.titleEn || 'School Alert',
    };
  }
  const mod = (params.moduleType || '').toLowerCase();
  const title = (params.titleBn || '').toLowerCase();
  if (mod.includes('fee') || title.includes('ফি') || title.includes('বেতন')) {
    return {
      messageType: 'fee_update',
      category: 'fees',
      defaultTitleBn: 'ফি ও পেমেন্ট আপডেট',
      defaultTitleEn: 'Fee & Payment Update',
    };
  }
  if (mod.includes('exam') || mod.includes('result') || title.includes('ফলাফল')) {
    return {
      messageType: 'exam_result',
      category: 'results',
      defaultTitleBn: 'পরীক্ষার ফলাফল প্রকাশ',
      defaultTitleEn: 'Examination Result Published',
    };
  }
  if (title.includes('প্রধান শিক্ষক') || params.targetType === 'head_teacher') {
    return {
      messageType: 'class_absence_head',
      category: 'school_absence',
      defaultTitleBn: 'স্কুল/ক্লাস অনুপস্থিতি এলার্ট',
      defaultTitleEn: 'School/Class Absence Alert',
    };
  }
  if (title.includes('অনুপস্থিত')) {
    return {
      messageType: 'class_absence_guardian',
      category: 'class_absence',
      defaultTitleBn: 'ক্লাস অনুপস্থিতি এলার্ট',
      defaultTitleEn: 'Class Absence Alert',
    };
  }
  if (title.includes('বাড়ির কাজ') || title.includes('মূল্যায়ন')) {
    return {
      messageType: 'homework_incomplete',
      category: 'homework',
      defaultTitleBn: 'দৈনিক মূল্যায়ন ও বাড়ির কাজ',
      defaultTitleEn: 'Daily Evaluation & Homework',
    };
  }
  if (params.targetType === 'broadcast' || title.includes('নোটিশ')) {
    return {
      messageType: 'notice_alert',
      category: 'notice',
      defaultTitleBn: 'নতুন নোটিশ',
      defaultTitleEn: 'New Notice',
    };
  }
  return {
    messageType: 'direct_message',
    category: 'personal',
    defaultTitleBn: 'স্কুল বার্তা',
    defaultTitleEn: 'School Message',
  };
}
