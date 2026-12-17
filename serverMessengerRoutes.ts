import type { Express, Request, Response } from 'express';
import * as webpushNs from 'web-push';
import {
  fsDeleteDoc,
  fsGetDoc,
  fsListCollection,
  fsRunQuery,
  resolveFirestoreAuth,
  sendFcmV1Message,
} from './functions/_lib/messengerCore.js';
import {
  canActorAccessConversation,
  canActorAccessNotification,
  canTeacherDirectMessageTarget,
  deriveDeskScope,
  fetchAllFsUsersBestEffort,
  getActorDeskAliases,
  hasDuplicateNotification,
  HEAD_TEACHER_DESK,
  isHeadTeacherActor,
  isSchoolAdminActor,
  markConversationMessagesSeen,
  normalizeClassToken,
  normalizePrefVolume,
  queryActorConversationsFromFs,
  queryActorNotificationsPaginated,
  queryConversationMessagesPaginated,
  queryMessengerDeltaSync,
  resolveAuthoritativeTeacherClasses,
  resolveVerifiedParentsMap,
  resolveVerifiedRecipientsForStudents,
  runHistoricalBackfill,
  SCHOOL_ADMIN_DESK,
  stampDeliveredReceipts,
  syncMessengerWritesBestEffort,
  toBlockedUserDoc,
  toClassBroadcastDoc,
  toConversationDoc,
  toDeliveryLogDoc,
  toGroupMemberDoc,
  toMessageDoc,
  toMuteSettingDoc,
  toPreferenceDoc,
  toSchoolAnnouncementDoc,
  toUserNotificationDoc,
} from './functions/_lib/messengerDocStore.js';
import {
  canCreateGroupChat,
  canInitiatePersonalChat,
  makeDirectConversationId,
  validateTextOnlyMessage,
} from './src/lib/messagePolicy.ts';
import { resolveUserPermissions, type PermissionKey } from './src/lib/permissions.ts';
import type { SchoolNotificationPolicy, SchoolSettings, UserRole } from './src/types/school.ts';

const webpush = (webpushNs as unknown as { default?: typeof webpushNs }).default || webpushNs;

export interface ServerMessengerDeps {
  app: Express;
  readPortalSnapshot: () => Record<string, any>;
  writePortalSnapshot: (snap: Record<string, any>) => void;
  verifyPortalToken: (req: Request) => {
    uid: string;
    userId: string;
    role: string;
    recordId: string;
    linkedStudentIds?: string[];
    displayName: string;
    className?: string;
    section?: string;
    subject?: string;
  } | null;
  verifyAuthenticatedUser: (req: Request) => Promise<{
    uid: string;
    email: string;
    displayName: string;
    disabled?: boolean;
    idToken: string;
  } | null>;
  getSuperAdminEmail: () => string;
  buildNodeRuntimeEnv: () => Record<string, unknown>;
  getEffectiveIntegrations: () => {
    fcmServerKey?: string;
    vapidPublicKey?: string;
    vapidPrivateKey?: string;
    vapidSubject?: string;
  };
  ensureServerVapidKeys: () => { publicKey: string; privateKey: string; subject: string };
}

interface MessengerActor {
  kind: 'portal' | 'firebase';
  uid: string;
  userId: string;
  email: string;
  role: UserRole;
  isPrimarySuperAdmin: boolean;
  displayName: string;
  recordId: string;
  linkedStudentIds: string[];
  assignedClasses: string[];
  perms: Set<PermissionKey>;
  idToken?: string;
}

const ADMIN_ROLES = new Set(['super_admin', 'school_admin']);
const STAFF_ROLES = new Set([
  'super_admin',
  'school_admin',
  'head_teacher',
  'teacher',
  'staff',
  'accountant',
  'receptionist',
]);

const FORBIDDEN_MEDIA_FIELDS = [
  'attachments',
  'attachment',
  'mediaUrl',
  'fileUrl',
  'imageUrl',
  'audioUrl',
  'videoUrl',
  'sticker',
  'gif',
  'files',
  'images',
  'media',
  'document',
  'voiceNote',
];

function safeId(raw: unknown, fallback = 'id'): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
  return clean || `${fallback}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function validateNodeTextOnlyPayload(
  rawText: unknown,
  bodyPayload: Record<string, unknown> | null = null,
  maxWords = 200
): { ok: boolean; error?: string; wordCount: number; text: string } {
  if (bodyPayload && typeof bodyPayload === 'object') {
    for (const key of FORBIDDEN_MEDIA_FIELDS) {
      const val = bodyPayload[key];
      if (
        val !== undefined &&
        val !== null &&
        val !== false &&
        (!Array.isArray(val) || val.length > 0) &&
        String(val).trim() !== ''
      ) {
        return {
          ok: false,
          error: 'Media, files, images, audio, stickers, or attachments are strictly prohibited. Text-only messaging is enabled.',
          wordCount: 0,
          text: '',
        };
      }
    }
  }
  const res = validateTextOnlyMessage(typeof rawText === 'string' ? rawText : '', maxWords);
  if (!res.ok) {
    return {
      ok: false,
      error: res.errorEn || 'Invalid message content.',
      wordCount: res.wordCount,
      text: res.text,
    };
  }
  return { ok: true, wordCount: res.wordCount, text: res.text };
}

function resolveSchoolPolicyNode(settings?: Record<string, any> | null): SchoolNotificationPolicy {
  const np = settings?.notificationPolicy && typeof settings.notificationPolicy === 'object'
    ? settings.notificationPolicy
    : {};
  return {
    allowStudentToStudent: np.allowStudentToStudent !== undefined ? Boolean(np.allowStudentToStudent) : true,
    allowStudentToTeacher: np.allowStudentToTeacher !== undefined ? Boolean(np.allowStudentToTeacher) : true,
    allowParentToTeacher: np.allowParentToTeacher !== undefined ? Boolean(np.allowParentToTeacher) : true,
    allowTeacherClassBroadcastParentCopy:
      np.allowTeacherClassBroadcastParentCopy !== undefined ? Boolean(np.allowTeacherClassBroadcastParentCopy) : true,
    allowStaffGroupChat: np.allowStaffGroupChat !== undefined ? Boolean(np.allowStaffGroupChat) : true,
    gateNotifyAdmin: np.gateNotifyAdmin !== undefined ? Boolean(np.gateNotifyAdmin) : false,
    messageTypes: np.messageTypes && typeof np.messageTypes === 'object' ? np.messageTypes : {},
  };
}

function getActorAliases(actor: MessengerActor): string[] {
  return getActorDeskAliases(actor as unknown as Record<string, any>);
}

export function collectNodeTargetPushTokens(
  snap: Record<string, any>,
  targetUids: string[] = [],
  linkedStudentIds: string[] = []
): string[] {
  const tokens = new Set<string>();
  const pushMap = snap.pushTokensMap && typeof snap.pushTokensMap === 'object' ? snap.pushTokensMap : {};
  const deviceTokens = Array.isArray(snap.deviceTokens) ? snap.deviceTokens : [];

  const keys = new Set([...targetUids, ...linkedStudentIds].map((x) => String(x || '').trim()).filter(Boolean));
  for (const k of keys) {
    const arr = pushMap[k];
    if (Array.isArray(arr)) arr.forEach((t: unknown) => t && tokens.add(String(t)));
    if (!k.startsWith('parent_')) {
      const pArr = pushMap[`parent_${k}`];
      if (Array.isArray(pArr)) pArr.forEach((t: unknown) => t && tokens.add(String(t)));
    }
  }
  for (const stu of snap.students || []) {
    const sid = String(stu.id || '');
    if (keys.has(sid) || keys.has(String(stu.ownerUid || '')) || keys.has(String(stu.parentUid || ''))) {
      if (Array.isArray(stu.pushTokens)) stu.pushTokens.forEach((t: unknown) => t && tokens.add(String(t)));
    }
  }
  for (const tch of snap.teachers || []) {
    const tid = String(tch.id || '');
    if (keys.has(tid) || keys.has(String(tch.ownerUid || ''))) {
      if (Array.isArray(tch.pushTokens)) tch.pushTokens.forEach((t: unknown) => t && tokens.add(String(t)));
    }
  }
  for (const dt of deviceTokens) {
    if (dt?.active !== false && (keys.has(String(dt.uid || '')) || keys.has(String(dt.recordId || '')))) {
      if (dt.token) tokens.add(String(dt.token));
    }
  }
  return Array.from(tokens).filter(Boolean);
}

export function pruneNodeTokensFromSnap(snap: Record<string, any>, tokensToRemove: string[]): Record<string, any> {
  if (!tokensToRemove || tokensToRemove.length === 0) return snap;
  const rmSet = new Set(tokensToRemove.map((t) => String(t || '').trim()).filter(Boolean));
  if (rmSet.size === 0) return snap;

  const nextPushMap: Record<string, string[]> = { ...(snap.pushTokensMap || {}) };
  for (const [k, arr] of Object.entries(nextPushMap)) {
    if (Array.isArray(arr)) {
      nextPushMap[k] = arr.filter((t) => !rmSet.has(String(t || '').trim()));
    }
  }
  const nextStudents = (snap.students || []).map((s: Record<string, any>) =>
    Array.isArray(s.pushTokens)
      ? { ...s, pushTokens: s.pushTokens.filter((t: unknown) => !rmSet.has(String(t || '').trim())) }
      : s
  );
  const nextTeachers = (snap.teachers || []).map((t: Record<string, any>) =>
    Array.isArray(t.pushTokens)
      ? { ...t, pushTokens: t.pushTokens.filter((tok: unknown) => !rmSet.has(String(tok || '').trim())) }
      : t
  );
  const nextDeviceTokens = (snap.deviceTokens || []).filter((d: Record<string, any>) => !rmSet.has(String(d.token || '').trim()));

  return {
    ...snap,
    pushTokensMap: nextPushMap,
    students: nextStudents,
    teachers: nextTeachers,
    deviceTokens: nextDeviceTokens,
  };
}

export async function dispatchNodePushDetailed(
  deps: ServerMessengerDeps,
  tokensRaw: string[],
  params: { title: string; bodyText: string; url?: string; data?: Record<string, string> }
): Promise<{ status: 'None' | 'Pending' | 'Sent' | 'Failed'; sentCount: number; failedCount: number; invalidTokens: string[] }> {
  const tokens = Array.from(new Set((tokensRaw || []).map((t) => String(t || '').trim()).filter(Boolean)));
  if (tokens.length === 0) return { status: 'None', sentCount: 0, failedCount: 0, invalidTokens: [] };

  const eff = deps.getEffectiveIntegrations();
  const vapid = deps.ensureServerVapidKeys();
  const safeTitle = String(params.title || 'স্কুল নোটিফিকেশন').trim().slice(0, 140) || 'স্কুল নোটিফিকেশন';
  const safeBody = String(params.bodyText || '').trim().slice(0, 600);
  const url = params.url || '/';
  const data = params.data || {};
  if (!safeBody) return { status: 'None', sentCount: 0, failedCount: 0, invalidTokens: [] };

  let sentCount = 0;
  let failedCount = 0;
  const invalidTokens: string[] = [];
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  const runtimeEnv = deps.buildNodeRuntimeEnv();

  for (const entry of tokens.slice(0, 40)) {
    if (entry.startsWith('{')) {
      try {
        const sub = JSON.parse(entry) as webpushNs.PushSubscription;
        if (sub && typeof sub.endpoint === 'string') {
          await webpush.sendNotification(
            sub,
            JSON.stringify({ title: safeTitle, body: safeBody, url, tag: 'school-alert', data: { url, ...data } })
          );
          sentCount += 1;
        } else {
          failedCount += 1;
        }
      } catch (err: unknown) {
        failedCount += 1;
        const code = (err as { statusCode?: number })?.statusCode;
        if (code === 404 || code === 410) invalidTokens.push(entry);
      }
    } else {
      const v1 = await sendFcmV1Message(runtimeEnv, entry, {
        title: safeTitle,
        bodyText: safeBody,
        url,
        data,
      });
      if (v1.ok) {
        sentCount += 1;
      } else {
        if (v1.removeToken) invalidTokens.push(entry);
        if (v1.skipped && eff.fcmServerKey) {
          try {
            const fcmResp = await fetch('https://fcm.googleapis.com/fcm/send', {
              method: 'POST',
              headers: { Authorization: `key=${eff.fcmServerKey}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                to: entry,
                notification: { title: safeTitle, body: safeBody },
                data: { title: safeTitle, body: safeBody, url, ...data },
              }),
            });
            if (fcmResp.ok) sentCount += 1;
            else failedCount += 1;
          } catch {
            failedCount += 1;
          }
        } else if (!v1.skipped) {
          failedCount += 1;
        }
      }
    }
  }

  return {
    status: sentCount > 0 ? 'Sent' : failedCount > 0 ? 'Failed' : 'Pending',
    sentCount,
    failedCount,
    invalidTokens,
  };
}

async function syncDocToFirestoreNode(
  deps: ServerMessengerDeps,
  collectionName: string,
  docId: string,
  dataObj: Record<string, unknown>,
  fallbackIdToken = ''
): Promise<boolean> {
  try {
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), fallbackIdToken);
    if (!fsAuth) return false;
    const res = await syncMessengerWritesBestEffort(fsAuth, [{ collection: collectionName, docId, data: dataObj }]);
    return Boolean(res.ok);
  } catch {
    return false;
  }
}

async function resolveMessengerActorNode(
  req: Request,
  deps: ServerMessengerDeps,
  snap: Record<string, any>
): Promise<MessengerActor | null> {
  const portalSess = deps.verifyPortalToken(req);
  if (portalSess) {
    const mappedRole = (portalSess.role === 'super_admin' ? 'school_admin' : portalSess.role) as UserRole;
    const matchedTeacher = (snap.teachers || []).find(
      (t: Record<string, any>) => String(t.id || '') === String(portalSess.recordId || '')
    );
    const assignedClasses = Array.isArray(matchedTeacher?.assignedClasses)
      ? matchedTeacher.assignedClasses.map((c: unknown) => String(c || '').trim()).filter(Boolean)
      : portalSess.className
        ? [String(portalSess.className)]
        : [];
    return {
      kind: 'portal',
      uid: portalSess.uid,
      userId: portalSess.userId,
      email: `${portalSess.userId}@portal.local`,
      role: mappedRole,
      isPrimarySuperAdmin: false,
      displayName: portalSess.displayName || portalSess.userId,
      recordId: portalSess.recordId,
      linkedStudentIds: portalSess.linkedStudentIds || [],
      assignedClasses,
      perms: resolveUserPermissions(
        { uid: portalSess.uid, userId: portalSess.userId, role: mappedRole },
        snap.settings as SchoolSettings | undefined
      ),
    };
  }

  const fbUser = await deps.verifyAuthenticatedUser(req);
  if (!fbUser || fbUser.disabled) return null;

  const superAdminEmail = deps.getSuperAdminEmail();
  const isPrimarySuper = Boolean(superAdminEmail && fbUser.email.trim().toLowerCase() === superAdminEmail);
  let userDoc: Record<string, any> | null = null;
  try {
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), fbUser.idToken);
    if (fsAuth) {
      userDoc = (await fsGetDoc(fsAuth, 'users', fbUser.uid).catch(() => null)) as Record<string, any> | null;
      if (!userDoc) {
        const adminDoc = (await fsGetDoc(fsAuth, 'admins', fbUser.uid).catch(() => null)) as Record<string, any> | null;
        if (adminDoc && adminDoc.active !== false) userDoc = adminDoc;
      }
    }
  } catch {
    // ignore
  }
  if (userDoc?.accountStatus === 'disabled') return null;

  const role = (isPrimarySuper ? 'super_admin' : String(userDoc?.role || 'student')) as UserRole;
  const linkedTeacherId = String(userDoc?.linkedTeacherId || '');
  const matchedTeacher = (snap.teachers || []).find(
    (t: Record<string, any>) =>
      (linkedTeacherId && String(t.id || '') === linkedTeacherId) || String(t.ownerUid || '') === fbUser.uid
  );
  const linkedByStu = (snap.students || [])
    .filter((s: Record<string, any>) => String(s.parentUid || '') === fbUser.uid || (role === 'student' && String(s.ownerUid || '') === fbUser.uid))
    .map((s: Record<string, any>) => String(s.id || ''));

  const linkedStudentIds = Array.from(
    new Set(
      [
        ...(Array.isArray(userDoc?.linkedStudentIds) ? userDoc.linkedStudentIds : []),
        ...(userDoc?.linkedStudentId ? [userDoc.linkedStudentId] : []),
        ...(Array.isArray(matchedTeacher?.linkedStudentIds) ? matchedTeacher.linkedStudentIds : []),
        ...linkedByStu,
      ]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    )
  );

  const assignedClasses = Array.isArray(matchedTeacher?.assignedClasses)
    ? matchedTeacher.assignedClasses.map((c: unknown) => String(c || '').trim()).filter(Boolean)
    : Array.isArray(userDoc?.assignedClasses)
      ? userDoc.assignedClasses.map((c: unknown) => String(c || '').trim()).filter(Boolean)
      : [];

  return {
    kind: 'firebase',
    uid: fbUser.uid,
    userId: String(userDoc?.userId || fbUser.email),
    email: fbUser.email,
    role,
    isPrimarySuperAdmin: isPrimarySuper,
    displayName: String(userDoc?.displayName || fbUser.displayName || fbUser.email),
    recordId: linkedTeacherId || linkedStudentIds[0] || fbUser.uid,
    linkedStudentIds,
    assignedClasses,
    perms: resolveUserPermissions(
      { uid: fbUser.uid, userId: String(userDoc?.userId || fbUser.email), role, isPrimarySuperAdmin: isPrimarySuper },
      snap.settings as SchoolSettings | undefined
    ),
    idToken: fbUser.idToken,
  };
}

function buildDirectoryNode(
  actor: MessengerActor,
  snap: Record<string, any>,
  policy: SchoolNotificationPolicy,
  fsUsers: Record<string, any>[] = []
) {
  const list: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const aliases = new Set(getActorAliases(actor));
  const assignedNorm = new Set(
    resolveAuthoritativeTeacherClasses(actor as unknown as Record<string, any>, snap, fsUsers).map((c) => normalizeClassToken(c))
  );

  const pushItem = (item: Record<string, any>) => {
    if (!item.uid || aliases.has(item.uid) || (item.recordId && aliases.has(item.recordId))) return;
    if (!canInitiatePersonalChat(actor.role, item.role, policy)) return;
    if (seen.has(item.uid)) return;
    seen.add(item.uid);
    list.push(item);
  };

  if (actor.role === 'parent' || actor.role === 'teacher' || actor.role === 'staff' || actor.role === 'head_teacher') {
    pushItem({
      uid: SCHOOL_ADMIN_DESK,
      recordId: SCHOOL_ADMIN_DESK,
      nameBn: String(snap.settings?.nameBn || 'স্কুল প্রশাসন'),
      nameEn: String(snap.settings?.nameEn || 'School Admin'),
      role: 'school_admin',
      designation: 'School Admin Desk',
    });
  }

  let hasExplicitHeadTeacher = false;
  for (const t of snap.teachers || []) {
    const rt = String(t.roleType || 'teacher');
    if (rt === 'scanner' || rt === 'parent' || t.status === 'Inactive') continue;
    if (rt === 'head_teacher') hasExplicitHeadTeacher = true;
    const uid = String(t.ownerUid || `cred_${rt}_${t.id}`);
    pushItem({
      uid,
      recordId: String(t.id || ''),
      nameBn: String(t.nameBn || t.nameEn || 'Staff'),
      nameEn: String(t.nameEn || t.nameBn || 'Staff'),
      role: rt,
      designation: String(t.designationBn || t.designationEn || rt),
      assignedClasses: Array.isArray(t.assignedClasses) ? t.assignedClasses : [],
    });
  }

  if (!hasExplicitHeadTeacher && ['parent', 'teacher', 'student', 'school_admin', 'super_admin'].includes(actor.role)) {
    pushItem({
      uid: HEAD_TEACHER_DESK,
      recordId: HEAD_TEACHER_DESK,
      nameBn: String(snap.settings?.headTeacherNameBn || 'প্রধান শিক্ষক'),
      nameEn: String(snap.settings?.headTeacherNameEn || 'Head Teacher'),
      role: 'head_teacher',
      designation: 'Head Teacher Desk',
    });
  }

  const { byStudent } = resolveVerifiedParentsMap(snap, fsUsers);

  for (const s of snap.students || []) {
    if (s.status === 'Transferred' || s.status === 'Archived') continue;
    if (actor.role === 'teacher') {
      if (assignedNorm.size === 0 || !assignedNorm.has(normalizeClassToken(s.className))) {
        continue;
      }
    }
    const stuUid = String(s.ownerUid || `cred_student_${s.id}`);
    pushItem({
      uid: stuUid,
      recordId: String(s.id || ''),
      nameBn: String(s.nameBn || s.nameEn || 'Student'),
      nameEn: String(s.nameEn || s.nameBn || 'Student'),
      role: 'student',
      className: String(s.className || ''),
      section: String(s.section || ''),
      roll: String(s.roll || ''),
      studentCode: String(s.studentCode || ''),
    });

    const verifiedParents = byStudent.get(String(s.id)) || [];
    const stuNameBn = String(s.nameBn || s.nameEn || 'শিক্ষার্থী');
    const stuNameEn = String(s.nameEn || s.nameBn || 'Student');
    for (const vp of verifiedParents) {
      pushItem({
        uid: vp.uid,
        recordId: vp.uid,
        nameBn: `${String(vp.name || s.guardianName || `${stuNameBn}-এর অভিভাবক`)} (${stuNameBn})`,
        nameEn: `${String(vp.name || s.guardianName || `${stuNameEn}'s Guardian`)} (${stuNameEn})`,
        role: 'parent',
        studentId: String(s.id || ''),
        studentNameBn: stuNameBn,
        studentNameEn: stuNameEn,
        className: String(s.className || ''),
        section: String(s.section || ''),
        roll: String(s.roll || ''),
      });
    }
  }

  return list;
}

function resolveNotificationTargetsMuteAndPushNode(
  snap: Record<string, any>,
  targetUid: string,
  senderUid: string,
  category: string,
  conversationId = ''
) {
  const blocks = Array.isArray(snap.blockedUsers) ? snap.blockedUsers : [];
  const isOfficial = ['official_announcement', 'system', 'gate_in', 'gate_out', 'notice'].includes(category);
  const blockedPersonal =
    !isOfficial &&
    blocks.some((b: Record<string, any>) => b.active !== false && b.blockerUid === targetUid && b.blockedUid === senderUid);
  if (blockedPersonal) return { blocked: true, suppressPush: true, suppressSound: true };

  const prefs = Array.isArray(snap.notificationPreferences) ? snap.notificationPreferences : [];
  const userPref = prefs.find((p: Record<string, any>) => p.uid === targetUid || p.id === targetUid);
  if (userPref?.muteAll) return { blocked: false, suppressPush: true, suppressSound: true };
  if (Array.isArray(userPref?.mutedCategories) && userPref.mutedCategories.includes(category)) {
    return { blocked: false, suppressPush: true, suppressSound: true };
  }

  const mutes = Array.isArray(snap.messageMuteSettings) ? snap.messageMuteSettings : [];
  const now = Date.now();
  const activeMute = mutes.find((m: Record<string, any>) => {
    const isMutedFlag = m.muted === true || m.soundEnabled === false;
    if (m.ownerUid !== targetUid || !isMutedFlag) return false;
    if (m.mutedUntil && new Date(m.mutedUntil).getTime() <= now) return false;
    if (conversationId && m.targetType === 'conversation' && m.targetId === conversationId) return true;
    if (senderUid && m.targetType === 'user' && m.targetId === senderUid) return true;
    if (m.targetType === 'category' && m.targetId === category) return true;
    return false;
  });

  return {
    blocked: false,
    suppressPush: Boolean(activeMute?.mutePush),
    suppressSound: Boolean(activeMute || userPref?.soundEnabled === false),
  };
}

export async function recordGateScanNotificationsNode(
  deps: ServerMessengerDeps,
  params: {
    snap: Record<string, any>;
    student?: Record<string, any> | null;
    teacher?: Record<string, any> | null;
    holderType: string;
    eventType: string;
    operationId: string;
    today: string;
    timeLabel: string;
    eventTimeIso: string;
    serverSyncTimeIso: string;
    personCode: string;
    personNameBn: string;
    personNameEn: string;
    messageBn: string;
    messageEn: string;
  }
): Promise<{ snap: Record<string, any>; pushStatus: string }> {
  const { snap, student, teacher, holderType, eventType, operationId, today, timeLabel, eventTimeIso, serverSyncTimeIso, personCode, personNameBn, personNameEn, messageBn, messageEn } = params;
  const policy = resolveSchoolPolicyNode(snap.settings);
  const category = eventType === 'Exit' ? 'gate_out' : 'gate_in';
  const cfgKey = holderType === 'student' ? (eventType === 'Exit' ? 'gate_out' : 'gate_in') : 'staff_scan';
  const typeCfg = (policy.messageTypes as Record<string, any>)?.[cfgKey];
  if (typeCfg && typeCfg.enabled === false) {
    return { snap, pushStatus: 'None' };
  }

  const pushEnabled = typeCfg ? typeCfg.pushEnabled !== false && snap.settings?.pushEnabled !== false : snap.settings?.pushEnabled !== false;
  const userNotifs = [...(snap.userNotifications || [])];
  const deliveryLogs = [...(snap.deliveryLogs || [])];
  const duplicateKey = `${operationId}_${category}`;
  if (hasDuplicateNotification(userNotifs, duplicateKey)) {
    return { snap, pushStatus: 'None' };
  }

  const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv()).catch(() => null);
  const fsUsers = await fetchAllFsUsersBestEffort(fsAuth);

  const schoolName = String(snap.settings?.nameBn || 'স্কুল অ্যালার্ট');
  const titleBn = eventType === 'Exit' ? `গেট আউট অ্যালার্ট — ${schoolName}` : `গেট ইন অ্যালার্ট — ${schoolName}`;
  const titleEn = eventType === 'Exit' ? 'Gate Out Alert' : 'Gate In Alert';
  const targetTokens = new Set<string>();
  const fsWrites: Array<Record<string, any>> = [];

  if (holderType === 'student' && student) {
    const { byStudent } = resolveVerifiedParentsMap(snap, fsUsers);
    const stuUid = String(student.ownerUid || `cred_student_${student.id}`);
    const verifiedParents = byStudent.get(String(student.id)) || [];

    const targets: { uid: string; role: string; studentId: string }[] = [
      { uid: stuUid, role: 'student', studentId: String(student.id) },
    ];
    for (const vp of verifiedParents) {
      if (vp.uid && vp.uid !== stuUid) {
        targets.push({ uid: vp.uid, role: 'parent', studentId: String(student.id) });
      }
    }

    for (const tgt of targets) {
      if (hasDuplicateNotification(userNotifs, duplicateKey, tgt.uid)) continue;
      const nId = safeId(`un_${operationId}_${tgt.role}_${tgt.uid}`, 'un');
      const item = toUserNotificationDoc({
        recipientUid: tgt.uid,
        recipientRole: tgt.role,
        studentId: tgt.studentId,
        studentCode: personCode,
        category,
        messageTypeKey: cfgKey,
        titleBn,
        titleEn,
        bodyBn: messageBn,
        bodyEn: messageEn || messageBn,
        senderName: schoolName,
        senderRole: 'school_system',
        isOfficialSchoolMessage: true,
        showPopup: Boolean(typeCfg?.showPopup),
        popupDismissed: !Boolean(typeCfg?.showPopup),
        read: false,
        deliveryStatus: 'Sent',
        dedupeKey: `${duplicateKey}_${tgt.uid}`,
        eventTime: eventTimeIso,
        serverSyncTime: serverSyncTimeIso,
        date: today,
        timeLabel,
        createdAt: serverSyncTimeIso,
      });
      userNotifs.unshift({ id: nId, ...item });
      fsWrites.push({ collection: 'user_notifications', docId: nId, data: item, currentDocument: { exists: false } });
    }
    collectNodeTargetPushTokens(snap, targets.map((t) => t.uid), [String(student.id)]).forEach((t) => targetTokens.add(t));
  } else if (teacher) {
    const tUid = String(teacher.ownerUid || `cred_${teacher.roleType || 'teacher'}_${teacher.id}`);
    const nId = safeId(`un_${operationId}_staff`, 'un');
    const item = toUserNotificationDoc({
      dedupeKey: `${duplicateKey}_${tUid}`,
      recipientUid: tUid,
      recipientRole: String(teacher.roleType || 'teacher'),
      category,
      messageTypeKey: cfgKey,
      titleBn,
      titleEn,
      bodyBn: messageBn,
      bodyEn: messageEn || messageBn,
      senderName: schoolName,
      senderRole: 'school_system',
      isOfficialSchoolMessage: true,
      showPopup: false,
      popupDismissed: true,
      read: false,
      deliveryStatus: 'Sent',
      eventTime: eventTimeIso,
      serverSyncTime: serverSyncTimeIso,
      date: today,
      timeLabel,
      createdAt: serverSyncTimeIso,
    });
    userNotifs.unshift({ id: nId, ...item });
    fsWrites.push({ collection: 'user_notifications', docId: nId, data: item, currentDocument: { exists: false } });
    collectNodeTargetPushTokens(snap, [tUid, String(teacher.id)]).forEach((t) => targetTokens.add(t));
  }

  if (policy.gateNotifyAdmin || typeCfg?.notifyAdminOnTrigger) {
    const adminNotifId = safeId(`un_${operationId}_admin`, 'un');
    const adminItem = toUserNotificationDoc({
      dedupeKey: `${duplicateKey}_${SCHOOL_ADMIN_DESK}`,
      recipientUid: SCHOOL_ADMIN_DESK,
      recipientRole: 'school_admin',
      studentId: student ? String(student.id) : '',
      category,
      messageTypeKey: cfgKey,
      titleBn: `[Admin] ${titleBn}`,
      titleEn: `[Admin] ${titleEn}`,
      bodyBn: `${personNameBn || personNameEn}: ${messageBn}`,
      bodyEn: `${personNameEn || personNameBn}: ${messageEn || messageBn}`,
      senderName: schoolName,
      senderRole: 'school_system',
      isOfficialSchoolMessage: true,
      showPopup: false,
      popupDismissed: true,
      read: false,
      deliveryStatus: 'Sent',
      eventTime: eventTimeIso,
      serverSyncTime: serverSyncTimeIso,
      createdAt: serverSyncTimeIso,
    });
    userNotifs.unshift({ id: adminNotifId, ...adminItem });
    fsWrites.push({ collection: 'user_notifications', docId: adminNotifId, data: adminItem, currentDocument: { exists: false } });
  }

  let pushStatus = 'None';
  let nextSnap: Record<string, any> = {
    ...snap,
    userNotifications: userNotifs,
    deliveryLogs,
  };

  if (pushEnabled && targetTokens.size > 0) {
    const res = await dispatchNodePushDetailed(deps, Array.from(targetTokens), {
      title: titleBn,
      bodyText: messageBn,
      url: `/?openMessenger=1&category=${encodeURIComponent(category)}`,
      data: { category, studentId: student ? String(student.id) : '', eventTime: eventTimeIso },
    });
    pushStatus = res.status;
    if (res.invalidTokens.length > 0) {
      nextSnap = pruneNodeTokensFromSnap(nextSnap, res.invalidTokens);
    }
  }

  const logId = safeId(`dlog_${operationId}`, 'dlog');
  const logItem = toDeliveryLogDoc({
    messageTypeKey: cfgKey,
    category,
    recipientUid: student ? String(student.ownerUid || student.id) : String(teacher?.id || ''),
    recipientName: personNameBn || personNameEn,
    channel: pushStatus === 'Sent' ? 'web_push' : 'in_app',
    status: pushStatus === 'Failed' ? 'Failed' : 'Sent',
    bodyPreview: messageBn.slice(0, 200),
    dedupeKey: duplicateKey,
    eventTime: eventTimeIso,
    serverSyncTime: serverSyncTimeIso,
    createdAt: serverSyncTimeIso,
    updatedAt: serverSyncTimeIso,
  });
  nextSnap.deliveryLogs = [{ id: logId, ...logItem }, ...(nextSnap.deliveryLogs || [])];
  fsWrites.push({ collection: 'message_delivery_logs', docId: logId, data: logItem });

  if (fsAuth && fsWrites.length > 0) {
    await syncMessengerWritesBestEffort(fsAuth, fsWrites);
  }

  return { snap: nextSnap, pushStatus };
}

export function registerCentralMessengerRoutes(deps: ServerMessengerDeps): void {
  const { app, readPortalSnapshot, writePortalSnapshot } = deps;

  // 1. Bootstrap Central Messenger (Firestore Document-Based First + Snapshot Merge, No Hard 1500/800 Truncation)
  app.get('/api/central-messenger/bootstrap', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required for Central Messenger.' });
      return;
    }

    const policy = resolveSchoolPolicyNode(snap.settings);
    const aliases = new Set(getActorAliases(actor));
    const actorRecord = actor as unknown as Record<string, any>;
    const isAdmin = isSchoolAdminActor(actorRecord);
    const isAdminOrHead = isAdmin || isHeadTeacherActor(actorRecord);
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const fsUsers = await fetchAllFsUsersBestEffort(fsAuth);

    const convMap = new Map<string, Record<string, any>>();
    for (const c of [...(snap.conversations || []), ...(snap.messengerConversations || [])]) {
      if (canActorAccessConversation(c, actorRecord)) convMap.set(String(c.id), c);
    }
    if (fsAuth) {
      const fsConvRes = await queryActorConversationsFromFs(fsAuth, actorRecord);
      if (fsConvRes.ok) {
        for (const c of fsConvRes.docs) convMap.set(String(c.id), c);
      }
    }
    const conversations = Array.from(convMap.values()).sort((a, b) =>
      String(b.updatedAt || b.lastMessageAt || '').localeCompare(String(a.updatedAt || a.lastMessageAt || ''))
    );
    const convIds = new Set(conversations.map((c) => String(c.id || '')));

    const messages: Record<string, any>[] = [];
    const msgSeen = new Set<string>();
    const conversationMessageMeta: Record<string, { hasMore: boolean; nextCursor: string | null }> = {};
    for (const c of conversations.slice(0, 25)) {
      const pageRes = await queryConversationMessagesPaginated({
        fsAuth,
        snap,
        actor: actorRecord,
        conversationId: String(c.id),
        limit: 40,
      });
      conversationMessageMeta[String(c.id)] = {
        hasMore: pageRes.hasMore,
        nextCursor: pageRes.nextCursor,
      };
      for (const m of pageRes.messages) {
        if (!msgSeen.has(String(m.id))) {
          msgSeen.add(String(m.id));
          messages.push(m);
        }
      }
    }
    for (const m of snap.messengerMessages || []) {
      if (convIds.has(String(m.conversationId || '')) && !msgSeen.has(String(m.id))) {
        msgSeen.add(String(m.id));
        messages.push(m);
      }
    }
    messages.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    const bootStamp = await stampDeliveredReceipts({
      fsAuth,
      snap,
      actor: actorRecord,
      messages,
    });
    const deliveredMessages = bootStamp.messages;
    if (bootStamp.nextSnap) {
      writePortalSnapshot(bootStamp.nextSnap);
    }

    let groupMembers: Record<string, any>[] = (snap.groupMembers || []).filter((gm: Record<string, any>) =>
      convIds.has(String(gm.groupId || gm.conversationId || ''))
    );
    if (fsAuth && conversations.some((c) => c.type === 'group')) {
      const fsGm = await fsListCollection(fsAuth, 'group_members', 500).catch(() => []);
      const gmMap = new Map<string, Record<string, any>>();
      for (const gm of groupMembers) gmMap.set(String(gm.id), gm);
      for (const gm of fsGm) {
        if (convIds.has(String(gm.conversationId || gm.groupId || ''))) gmMap.set(String(gm.id), gm);
      }
      groupMembers = Array.from(gmMap.values());
    }

    const teacherClassesNorm = new Set(
      resolveAuthoritativeTeacherClasses(actorRecord, snap, fsUsers).map((c) => normalizeClassToken(c))
    );
    const cbMap = new Map<string, Record<string, any>>();
    const cbSource = fsAuth
      ? [...(await fsListCollection(fsAuth, 'class_broadcasts', 500).catch(() => [])), ...(snap.classBroadcasts || [])]
      : snap.classBroadcasts || [];
    for (const cb of cbSource) {
      if (!cb?.id) continue;
      if (isAdmin) {
        cbMap.set(String(cb.id), cb);
      } else if (actor.role === 'teacher') {
        if (
          cb.senderUid === actor.uid ||
          cb.teacherUid === actor.uid ||
          teacherClassesNorm.has(normalizeClassToken(cb.className))
        ) {
          cbMap.set(String(cb.id), cb);
        }
      } else {
        const stu = (snap.students || []).find(
          (s: Record<string, any>) => aliases.has(String(s.id || '')) || aliases.has(String(s.ownerUid || ''))
        );
        if (
          (Array.isArray(cb.recipientUids) && cb.recipientUids.some((u: unknown) => aliases.has(String(u)))) ||
          (stu &&
            normalizeClassToken(stu.className) === normalizeClassToken(cb.className) &&
            (!cb.section || normalizeClassToken(stu.section) === normalizeClassToken(cb.section)))
        ) {
          cbMap.set(String(cb.id), cb);
        }
      }
    }
    const classBroadcasts = Array.from(cbMap.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );

    const blkMap = new Map<string, Record<string, any>>();
    for (const b of snap.blockedUsers || []) {
      if (b.active !== false && aliases.has(String(b.blockerUid || ''))) blkMap.set(String(b.id), b);
    }
    if (fsAuth) {
      const bRes = await fsRunQuery(fsAuth, {
        from: [{ collectionId: 'blocked_users' }],
        where: {
          fieldFilter: { field: { fieldPath: 'blockerUid' }, op: 'EQUAL', value: { stringValue: String(actor.uid) } },
        },
        limit: 100,
      });
      if (bRes.ok) {
        for (const b of bRes.docs) blkMap.set(String(b.id), b);
      }
    }
    const blockedUsers = Array.from(blkMap.values());
    const blockedSenderSet = new Set(
      blockedUsers.filter((b) => b.active !== false).map((b) => String(b.blockedUid || ''))
    );

    const notifPage = await queryActorNotificationsPaginated({
      fsAuth,
      snap,
      actor: actorRecord,
      limit: 60,
    });
    const userNotifications = notifPage.notifications.filter((n: Record<string, any>) => {
      const isOfficial =
        n.isOfficialSchoolMessage ||
        ['official_announcement', 'system', 'gate_in', 'gate_out', 'notice'].includes(String(n.category || ''));
      if (!isOfficial && blockedSenderSet.has(String(n.senderUid || ''))) return false;
      return canActorAccessNotification(n, actorRecord);
    });

    let fsPref: Record<string, any> | null = null;
    if (fsAuth) {
      fsPref = (await fsGetDoc(fsAuth, 'notification_preferences', safeId(actor.uid)).catch(() => null)) as Record<string, any> | null;
    }
    const rawPref = fsPref || (snap.notificationPreferences || []).find((p: Record<string, any>) =>
      aliases.has(String(p.uid || p.id || ''))
    ) || {
      uid: actor.uid,
      soundEnabled: true,
      selectedPreset: 'default_chime',
      volume: 75,
      muteAll: false,
      mutedCategories: [],
    };
    const notificationPreference = toPreferenceDoc(rawPref, actor.uid);

    const muteMap = new Map<string, Record<string, any>>();
    for (const m of snap.messageMuteSettings || []) {
      if (aliases.has(String(m.ownerUid || ''))) muteMap.set(String(m.id), m);
    }
    if (fsAuth) {
      const mRes = await fsRunQuery(fsAuth, {
        from: [{ collectionId: 'message_mute_settings' }],
        where: {
          fieldFilter: { field: { fieldPath: 'ownerUid' }, op: 'EQUAL', value: { stringValue: String(actor.uid) } },
        },
        limit: 100,
      });
      if (mRes.ok) {
        for (const m of mRes.docs) muteMap.set(String(m.id), m);
      }
    }
    const muteSettings = Array.from(muteMap.values());

    const categoryUnreadCounts: Record<string, number> = {};
    let totalUnread = 0;
    for (const c of conversations) {
      const uMap = c.unreadByUid && typeof c.unreadByUid === 'object' ? c.unreadByUid : {};
      let cUnread = 0;
      for (const alias of aliases) cUnread += Number(uMap[alias] || 0);
      if (cUnread > 0) {
        const cat = c.type === 'group' ? 'group' : c.type === 'class_broadcast' ? 'class_broadcast' : 'personal';
        categoryUnreadCounts[cat] = (categoryUnreadCounts[cat] || 0) + cUnread;
        totalUnread += cUnread;
      }
    }
    for (const n of userNotifications) {
      if (!n.read) {
        const cat = String(n.category || 'system');
        categoryUnreadCounts[cat] = (categoryUnreadCounts[cat] || 0) + 1;
        totalUnread += 1;
      }
    }

    const annSource = fsAuth
      ? [...(await fsListCollection(fsAuth, 'school_announcements', 300).catch(() => [])), ...(snap.schoolAnnouncements || [])]
      : snap.schoolAnnouncements || [];
    const annMap = new Map<string, Record<string, any>>();
    for (const a of annSource) if (a?.id) annMap.set(String(a.id), a);
    const allAnns = Array.from(annMap.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    const schoolAnnouncements = isAdminOrHead
      ? allAnns
      : allAnns.filter((a) =>
          userNotifications.some((un: Record<string, any>) => (un.relatedDocId || un.announcementId) === a.id)
        );

    const logsSource =
      isAdminOrHead || STAFF_ROLES.has(actor.role)
        ? fsAuth
          ? [...(await fsListCollection(fsAuth, 'message_delivery_logs', 300).catch(() => [])), ...(snap.deliveryLogs || [])]
          : snap.deliveryLogs || []
        : [];
    const dlogMap = new Map<string, Record<string, any>>();
    for (const lg of logsSource) if (lg?.id) dlogMap.set(String(lg.id), lg);
    const deliveryLogs = Array.from(dlogMap.values())
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 300);

    res.json({
      ok: true,
      storageMode: fsAuth ? 'firestore_documents' : 'snapshot',
      actor: {
        uid: actor.uid,
        role: actor.role,
        displayName: actor.displayName,
        recordId: actor.recordId,
        assignedClasses: resolveAuthoritativeTeacherClasses(actorRecord, snap, fsUsers),
      },
      schoolPolicy: policy,
      conversations,
      messages: deliveredMessages,
      conversationMessageMeta,
      notificationsMeta: { hasMore: notifPage.hasMore, nextCursor: notifPage.nextCursor },
      groupMembers,
      classBroadcasts,
      schoolAnnouncements,
      userNotifications,
      notificationPreference,
      blockedUsers,
      muteSettings,
      deliveryLogs,
      directory: buildDirectoryNode(actor, snap, policy, fsUsers),
      unreadCount: totalUnread,
      categoryUnreadCounts,
      syncedAt: new Date().toISOString(),
    });
  });

  // 1b. Cursor-Paginated Conversation Messages
  app.get('/api/central-messenger/messages', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const conversationId = String(req.query.conversationId || '').trim();
    const cursor = String(req.query.cursor || '').trim();
    const limit = Number(req.query.limit || 40);
    if (!conversationId) {
      res.status(400).json({ error: 'conversationId required.' });
      return;
    }
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    let conv: Record<string, any> | null = (snap.conversations || []).find((c: Record<string, any>) => c.id === conversationId) || null;
    if (!conv && fsAuth) {
      conv = (await fsGetDoc(fsAuth, 'conversations', conversationId).catch(() => null)) as Record<string, any> | null;
    }
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    if (!canActorAccessConversation(conv, actor as unknown as Record<string, any>)) {
      res.status(403).json({ error: 'Access denied to this conversation.' });
      return;
    }
    const page = await queryConversationMessagesPaginated({
      fsAuth,
      snap,
      actor: actor as unknown as Record<string, any>,
      conversationId,
      cursor,
      limit,
    });
    const stampRes = await stampDeliveredReceipts({
      fsAuth,
      snap,
      actor: actor as unknown as Record<string, any>,
      messages: page.messages,
    });
    if (stampRes.nextSnap) {
      writePortalSnapshot(stampRes.nextSnap);
    }
    res.json({ ok: true, ...page, messages: stampRes.messages });
  });

  // 1c. Cursor-Paginated Notifications
  app.get('/api/central-messenger/notifications', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const cursor = String(req.query.cursor || '').trim();
    const limit = Number(req.query.limit || 40);
    const category = String(req.query.category || '').trim();
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const page = await queryActorNotificationsPaginated({
      fsAuth,
      snap,
      actor: actor as unknown as Record<string, any>,
      cursor,
      limit,
      category,
    });
    res.json({ ok: true, ...page });
  });

  // 1d. Background Delta Sync
  app.get('/api/central-messenger/sync', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const since = String(req.query.since || '').trim();
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const delta = await queryMessengerDeltaSync({
      fsAuth,
      snap,
      actor: actor as unknown as Record<string, any>,
      since,
    });
    if (delta._stampedSnap) {
      writePortalSnapshot(delta._stampedSnap);
    }
    const { _stampedSnap, ...cleanDelta } = delta;
    res.json(cleanDelta);
  });

  // 1e. Historical Migration Status & Idempotent Backfill
  app.get('/api/central-messenger/migration-status', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const actorRec = actor as unknown as Record<string, any>;
    if (!isSchoolAdminActor(actorRec) && !isHeadTeacherActor(actorRec)) {
      res.status(403).json({ error: 'Admin or Head Teacher authorization required.' });
      return;
    }
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const dryReport = await runHistoricalBackfill({ fsAuth, snap, dryRun: true });
    let firestoreCounts = null;
    if (fsAuth) {
      const [cDocs, mDocs, nDocs, bDocs, aDocs] = await Promise.all([
        fsListCollection(fsAuth, 'conversations', 1500).catch(() => []),
        fsListCollection(fsAuth, 'messenger_messages', 1500).catch(() => []),
        fsListCollection(fsAuth, 'user_notifications', 1500).catch(() => []),
        fsListCollection(fsAuth, 'class_broadcasts', 1000).catch(() => []),
        fsListCollection(fsAuth, 'school_announcements', 500).catch(() => []),
      ]);
      firestoreCounts = {
        conversations: cDocs.length,
        messages: mDocs.length,
        userNotifications: nDocs.length,
        classBroadcasts: bDocs.length,
        schoolAnnouncements: aDocs.length,
      };
    }
    res.json({ ok: true, ...dryReport, firestoreCounts });
  });

  app.post('/api/central-messenger/migrate-backfill', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!isSchoolAdminActor(actor as unknown as Record<string, any>)) {
      res.status(403).json({ error: 'School Admin or Super Admin required to execute historical migration.' });
      return;
    }
    const body = (req.body || {}) as Record<string, any>;
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const report = await runHistoricalBackfill({
      fsAuth,
      snap,
      writeSnap: async (next: Record<string, any>) => writePortalSnapshot(next),
      dryRun: Boolean(body.dryRun),
    });
    res.json({ ok: true, report });
  });

  // 2. Create DM or Active Group Conversation
  app.post('/api/central-messenger/conversation', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required for Central Messenger.' });
      return;
    }
    const policy = resolveSchoolPolicyNode(snap.settings);
    const body = (req.body || {}) as Record<string, any>;
    const type = body.type === 'group' ? 'group' : 'direct';
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const fsUsers = await fetchAllFsUsersBestEffort(fsAuth);
    const nowIso = new Date().toISOString();
    const conversations = [...(snap.conversations || [])];

    if (type === 'group') {
      if (!canCreateGroupChat(actor.role as UserRole, policy)) {
        res.status(403).json({ error: 'আপনার রোলের জন্য নতুন গ্রুপ তৈরি করার অনুমতি নেই।' });
        return;
      }
      const titleCheck = validateNodeTextOnlyPayload(body.title || body.name || '', null, 25);
      if (!titleCheck.ok) {
        res.status(400).json({ error: `Group name: ${titleCheck.error}` });
        return;
      }
      const rawMembers: Array<Record<string, any>> = Array.isArray(body.members)
        ? body.members
        : Array.isArray(body.memberUids)
          ? body.memberUids.map((u: unknown) => ({ uid: String(u || '') }))
          : [];
      const participantUids: string[] = [actor.uid];
      const participantNames: Record<string, string> = { [actor.uid]: actor.displayName };
      const participantRoles: Record<string, string> = { [actor.uid]: actor.role };
      const unreadByUid: Record<string, number> = { [actor.uid]: 0 };

      for (const rm of rawMembers) {
        const mUid = String(rm?.uid || '').trim();
        if (!mUid || mUid === actor.uid || participantUids.includes(mUid)) continue;
        const mRole = String(rm?.role || 'teacher').trim();
        const mName = String(rm?.name || mUid).trim().slice(0, 120);
        const teacherCheck = canTeacherDirectMessageTarget(actor as unknown as Record<string, any>, mUid, mRole, snap, fsUsers);
        if (!teacherCheck.allowed) {
          res.status(403).json({ error: teacherCheck.error || `Cannot add ${mName}: outside assigned classes.` });
          return;
        }
        participantUids.push(mUid);
        participantNames[mUid] = mName;
        participantRoles[mUid] = mRole;
        unreadByUid[mUid] = 0;
      }

      if (participantUids.length < 2) {
        res.status(400).json({ error: 'গ্রুপ তৈরি করতে কমপক্ষে আরও একজন সদস্য নির্বাচন করুন।' });
        return;
      }

      const convId = safeId(`grp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'grp');
      const convPayload = toConversationDoc({
        type: 'group',
        title: titleCheck.text,
        participantUids,
        participantNames,
        participantRoles,
        adminUids: [actor.uid],
        unreadByUid,
        lastMessageText: '',
        lastMessageAt: nowIso,
        lastSenderUid: actor.uid,
        lastSenderName: actor.displayName,
        version: 1,
        serverSyncTime: nowIso,
        createdBy: actor.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      const newConv = { id: convId, ...convPayload };
      conversations.unshift(newConv);

      const fsWrites: Array<Record<string, any>> = [
        { collection: 'conversations', docId: convId, data: convPayload, currentDocument: { exists: false } },
      ];
      const newMembers: Array<Record<string, any>> = [];
      for (const pUid of participantUids) {
        const gmId = safeId(`gm_${convId}_${pUid}`, 'gm');
        const gmPayload = toGroupMemberDoc({
          conversationId: convId,
          groupId: convId,
          uid: pUid,
          name: participantNames[pUid] || pUid,
          role: participantRoles[pUid] || 'teacher',
          groupRole: pUid === actor.uid ? 'admin' : 'member',
          addedBy: actor.uid,
          joinedAt: nowIso,
          serverSyncTime: nowIso,
        });
        newMembers.push({ id: gmId, ...gmPayload });
        fsWrites.push({ collection: 'group_members', docId: gmId, data: gmPayload });
      }
      const nextGroupMembers = [...newMembers, ...(snap.groupMembers || [])];
      if (fsAuth) {
        await syncMessengerWritesBestEffort(fsAuth, fsWrites);
      }
      writePortalSnapshot({ ...snap, conversations, groupMembers: nextGroupMembers });
      res.json({ ok: true, conversation: newConv, groupMembers: newMembers });
      return;
    }

    const targetUid = String(body.targetUid || '').trim();
    const targetRole = String(body.targetRole || 'teacher').trim() as UserRole;
    const targetName = String(body.targetName || 'User').trim().slice(0, 120);
    if (!targetUid) {
      res.status(400).json({ error: 'targetUid required.' });
      return;
    }
    if (!canInitiatePersonalChat(actor.role, targetRole, policy)) {
      res.status(403).json({ error: 'Personal messaging between your role and this user is restricted by school policy.' });
      return;
    }

    const teacherCheck = canTeacherDirectMessageTarget(actor as unknown as Record<string, any>, targetUid, targetRole, snap, fsUsers);
    if (!teacherCheck.allowed) {
      res.status(403).json({ error: teacherCheck.error || 'Permission denied outside assigned classes.' });
      return;
    }

    const convId = makeDirectConversationId(actor.uid, targetUid);
    let existing: Record<string, any> | null = conversations.find((c: Record<string, any>) => c.id === convId) || null;
    if (!existing && fsAuth) {
      existing = (await fsGetDoc(fsAuth, 'conversations', convId).catch(() => null)) as Record<string, any> | null;
    }
    if (existing) {
      res.json({ ok: true, conversation: existing });
      return;
    }

    const participantUids = [actor.uid, targetUid];
    const newConv = {
      id: convId,
      ...toConversationDoc({
        type: 'direct',
        title: `${actor.displayName} & ${targetName}`,
        deskScope: deriveDeskScope(participantUids),
        participantUids,
        participantNames: { [actor.uid]: actor.displayName, [targetUid]: targetName },
        participantRoles: { [actor.uid]: actor.role, [targetUid]: targetRole },
        lastMessageText: '',
        lastMessageAt: nowIso,
        unreadByUid: { [actor.uid]: 0, [targetUid]: 0 },
        version: 1,
        serverSyncTime: nowIso,
        createdBy: actor.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      }),
    };
    conversations.unshift(newConv);
    writePortalSnapshot({ ...snap, conversations });
    await syncDocToFirestoreNode(deps, 'conversations', convId, newConv, actor.idToken);
    res.json({ ok: true, conversation: newConv });
  });

  // 3. Group Member Add / Remove / Role / Leave (Active Group Management)
  app.post('/api/central-messenger/group-member', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const actorRec = actor as unknown as Record<string, any>;
    const isAdminOrHead = isSchoolAdminActor(actorRec) || isHeadTeacherActor(actorRec);
    const body = (req.body || {}) as Record<string, any>;
    const conversationId = String(body.conversationId || body.groupId || '').trim();
    const action = ['add', 'remove', 'set_role', 'leave'].includes(String(body.action))
      ? String(body.action)
      : 'add';
    const targetUid = action === 'leave' ? actor.uid : String(body.targetUid || '').trim();
    if (!conversationId || !targetUid) {
      res.status(400).json({ error: 'conversationId and targetUid are required.' });
      return;
    }

    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const fsUsers = await fetchAllFsUsersBestEffort(fsAuth);
    const conversations = [...(snap.conversations || [])];
    const convIdx = conversations.findIndex((c: Record<string, any>) => c.id === conversationId);
    let conv: Record<string, any> | null = convIdx >= 0 ? { ...conversations[convIdx] } : null;
    if (!conv && fsAuth) {
      conv = (await fsGetDoc(fsAuth, 'conversations', conversationId).catch(() => null)) as Record<string, any> | null;
    }
    if (!conv || conv.type !== 'group') {
      res.status(404).json({ error: 'Group conversation not found.' });
      return;
    }

    const existingAdmins = new Set<string>(
      Array.isArray(conv.adminUids) && conv.adminUids.length > 0
        ? conv.adminUids.map(String)
        : conv.createdBy
          ? [String(conv.createdBy)]
          : []
    );
    const isGroupAdmin = existingAdmins.has(actor.uid) || isAdminOrHead;
    if (action !== 'leave' && !isGroupAdmin) {
      res.status(403).json({ error: 'শুধু গ্রুপ অ্যাডমিন বা স্কুল প্রধান সদস্য পরিবর্তন করতে পারবেন।' });
      return;
    }
    if (action === 'leave' && !canActorAccessConversation(conv, actorRec)) {
      res.status(403).json({ error: 'You are not a member of this group.' });
      return;
    }

    const nowIso = new Date().toISOString();
    let participantUids: string[] = Array.isArray(conv.participantUids) ? [...conv.participantUids.map(String)] : [];
    const participantNames: Record<string, string> = { ...(conv.participantNames || {}) };
    const participantRoles: Record<string, string> = { ...(conv.participantRoles || {}) };
    const unreadByUid: Record<string, number> = { ...(conv.unreadByUid || {}) };
    let groupMembers: Array<Record<string, any>> = [...(snap.groupMembers || [])];
    const fsWrites: Array<Record<string, any>> = [];
    const gmId = safeId(`gm_${conversationId}_${targetUid}`, 'gm');

    if (action === 'add') {
      const targetName = String(body.targetName || targetUid).trim().slice(0, 120);
      const targetRole = String(body.targetRole || 'teacher').trim();
      const teacherCheck = canTeacherDirectMessageTarget(actorRec, targetUid, targetRole, snap, fsUsers);
      if (!teacherCheck.allowed) {
        res.status(403).json({ error: teacherCheck.error || 'Cannot add member outside assigned classes.' });
        return;
      }
      if (!participantUids.includes(targetUid)) participantUids.push(targetUid);
      participantNames[targetUid] = targetName;
      participantRoles[targetUid] = targetRole;
      if (unreadByUid[targetUid] === undefined) unreadByUid[targetUid] = 0;

      const gmPayload = toGroupMemberDoc({
        conversationId,
        groupId: conversationId,
        uid: targetUid,
        name: targetName,
        role: targetRole,
        groupRole: body.groupRole === 'admin' ? 'admin' : 'member',
        addedBy: actor.uid,
        joinedAt: nowIso,
        serverSyncTime: nowIso,
      });
      if (body.groupRole === 'admin') existingAdmins.add(targetUid);
      groupMembers = [{ id: gmId, ...gmPayload }, ...groupMembers.filter((m) => m.id !== gmId)];
      fsWrites.push({ collection: 'group_members', docId: gmId, data: gmPayload });
    } else if (action === 'remove' || action === 'leave') {
      participantUids = participantUids.filter((u) => u !== targetUid);
      existingAdmins.delete(targetUid);
      delete unreadByUid[targetUid];
      groupMembers = groupMembers.filter((m) => !(String(m.conversationId || m.groupId) === conversationId && String(m.uid) === targetUid));
      fsWrites.push({ type: 'delete', collection: 'group_members', docId: gmId });
    } else if (action === 'set_role') {
      const nextRole = body.groupRole === 'admin' ? 'admin' : 'member';
      if (nextRole === 'admin') existingAdmins.add(targetUid);
      else existingAdmins.delete(targetUid);
      const gmPayload = toGroupMemberDoc({
        conversationId,
        groupId: conversationId,
        uid: targetUid,
        name: participantNames[targetUid] || targetUid,
        role: participantRoles[targetUid] || 'teacher',
        groupRole: nextRole,
        addedBy: actor.uid,
        joinedAt: nowIso,
        serverSyncTime: nowIso,
      });
      groupMembers = [{ id: gmId, ...gmPayload }, ...groupMembers.filter((m) => m.id !== gmId)];
      fsWrites.push({ collection: 'group_members', docId: gmId, data: gmPayload });
    }

    const updatedConvPayload = toConversationDoc({
      ...conv,
      participantUids: participantUids.length > 0 ? participantUids : [actor.uid],
      participantNames,
      participantRoles,
      adminUids: Array.from(existingAdmins),
      unreadByUid,
      version: Number(conv.version || 1) + 1,
      serverSyncTime: nowIso,
      updatedAt: nowIso,
    });
    const updatedConv = { id: conversationId, ...updatedConvPayload };
    if (convIdx >= 0) conversations[convIdx] = updatedConv;
    else conversations.unshift(updatedConv);
    fsWrites.push({ collection: 'conversations', docId: conversationId, data: updatedConvPayload });

    if (fsAuth) {
      await syncMessengerWritesBestEffort(fsAuth, fsWrites);
    }
    writePortalSnapshot({ ...snap, conversations, groupMembers });
    res.json({
      ok: true,
      conversation: updatedConv,
      groupMembers: groupMembers.filter((m) => String(m.conversationId || m.groupId) === conversationId),
    });
  });

  // 4. Send Personal / Active Group / Class Broadcast (TEXT-ONLY & <=200 WORDS ENFORCED)
  app.post('/api/central-messenger/send', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const body = (req.body || {}) as Record<string, any>;
    const kind = body.kind === 'class_broadcast' ? 'class_broadcast' : body.kind === 'group' ? 'group' : 'direct';

    const check = validateNodeTextOnlyPayload(body.text, body, 200);
    if (!check.ok) {
      res.status(400).json({ error: check.error, wordCount: check.wordCount });
      return;
    }

    const policy = resolveSchoolPolicyNode(snap.settings);
    const aliases = new Set(getActorAliases(actor));
    const actorRec = actor as unknown as Record<string, any>;
    const isAdmin = isSchoolAdminActor(actorRec);
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const fsUsers = await fetchAllFsUsersBestEffort(fsAuth);

    const nowIso = new Date().toISOString();
    const clientMessageId = safeId(body.clientMessageId || `cm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, 'cm');
    const eventTime = typeof body.clientCreatedAt === 'string' && body.clientCreatedAt ? body.clientCreatedAt : nowIso;
    const messages = [...(snap.messengerMessages || [])];

    let existingDup: Record<string, any> | null =
      messages.find((m: Record<string, any>) => m.clientMessageId === clientMessageId || m.id === clientMessageId) || null;
    if (!existingDup && fsAuth) {
      existingDup = (await fsGetDoc(fsAuth, 'messenger_messages', clientMessageId).catch(() => null)) as Record<string, any> | null;
    }
    if (existingDup) {
      res.json({ ok: true, deduplicated: true, message: existingDup });
      return;
    }

    const conversations = [...(snap.conversations || [])];
    const userNotifs = [...(snap.userNotifications || [])];
    const deliveryLogs = [...(snap.deliveryLogs || [])];
    const classBroadcasts = [...(snap.classBroadcasts || [])];

    if (kind === 'class_broadcast') {
      if (!isAdmin && actor.role !== 'teacher') {
        res.status(403).json({ error: 'Only assigned Teachers or School Admins can send Class Broadcasts.' });
        return;
      }
      const className = String(body.className || '').trim();
      const section = String(body.section || '').trim();
      const includeParents = Boolean(body.includeParents) && policy.allowTeacherClassBroadcastParentCopy !== false;
      if (!className) {
        res.status(400).json({ error: 'Class selection is required.' });
        return;
      }
      if (classBroadcasts.some((cb: Record<string, any>) => cb.clientMessageId === clientMessageId)) {
        res.json({ ok: true, deduplicated: true });
        return;
      }
      if (!isAdmin) {
        const assigned = resolveAuthoritativeTeacherClasses(actorRec, snap, fsUsers);
        const assignedNorm = new Set(assigned.map((c) => normalizeClassToken(c)));
        if (assignedNorm.size === 0 || !assignedNorm.has(normalizeClassToken(className))) {
          res.status(403).json({ error: `Permission denied: you are not assigned to ${className}.` });
          return;
        }
      }

      const matchingStudents = (snap.students || []).filter(
        (s: Record<string, any>) =>
          s.status !== 'Transferred' &&
          s.status !== 'Archived' &&
          normalizeClassToken(s.className) === normalizeClassToken(className) &&
          (!section || normalizeClassToken(s.section) === normalizeClassToken(section))
      );
      if (matchingStudents.length === 0) {
        res.status(400).json({ error: 'No active students found in the selected class/section.' });
        return;
      }

      const bcId = safeId(`bc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'bc');
      const bcConvId = safeId(`cb_${normalizeClassToken(className)}_${normalizeClassToken(section || 'all')}`, 'cb');
      const resolvedRec = resolveVerifiedRecipientsForStudents(matchingStudents, snap, fsUsers, includeParents);
      const tokenSet = new Set<string>();
      const fsWrites: Array<Record<string, any>> = [];

      const recipientRoleMap = new Map<string, string>();
      const studentIdByUid = new Map<string, string>();
      for (const sUid of resolvedRec.studentUids) recipientRoleMap.set(sUid, 'student');
      for (const gUid of resolvedRec.guardianUids) recipientRoleMap.set(gUid, 'parent');
      for (const stu of matchingStudents) {
        const sUid = String(stu.ownerUid || `cred_student_${stu.id}`);
        studentIdByUid.set(sUid, String(stu.id));
      }

      const broadcastPayload = toClassBroadcastDoc({
        clientMessageId,
        conversationId: bcConvId,
        className,
        section,
        senderUid: actor.uid,
        senderName: actor.displayName,
        senderRole: actor.role,
        text: check.text,
        wordCount: check.wordCount,
        includeParentsCopy: includeParents,
        recipientCount: resolvedRec.recipientCount,
        recipientUids: resolvedRec.recipientUids,
        eventTime,
        serverSyncTime: nowIso,
        createdAt: nowIso,
      });
      const broadcastRec = {
        id: bcId,
        teacherUid: actor.uid,
        teacherName: actor.displayName,
        includeParents,
        skippedUnlinkedStudents: resolvedRec.skippedUnlinkedStudents,
        ...broadcastPayload,
      };
      classBroadcasts.unshift(broadcastRec);
      fsWrites.push({ collection: 'class_broadcasts', docId: bcId, data: broadcastPayload, currentDocument: { exists: false } });

      for (const rUid of resolvedRec.recipientUids) {
        const unId = safeId(`un_${bcId}_${rUid}`, 'un');
        const rRole = recipientRoleMap.get(rUid) || 'student';
        const stuId = studentIdByUid.get(rUid) || '';
        const unPayload = toUserNotificationDoc({
          relatedDocId: bcId,
          recipientUid: rUid,
          recipientRole: rRole,
          studentId: stuId,
          category: 'class_broadcast',
          messageTypeKey: 'class_broadcast',
          titleBn: `শ্রেণি বার্তা (${className}${section ? ` - ${section}` : ''})`,
          titleEn: `Class Broadcast (${className}${section ? ` - ${section}` : ''})`,
          bodyBn: check.text,
          bodyEn: check.text,
          senderUid: actor.uid,
          senderName: actor.displayName,
          senderRole: actor.role,
          isOfficialSchoolMessage: false,
          showPopup: true,
          popupDismissed: false,
          read: false,
          deliveryStatus: 'Sent',
          dedupeKey: `${clientMessageId}_${rUid}`,
          eventTime,
          serverSyncTime: nowIso,
          createdAt: nowIso,
        });
        userNotifs.unshift({ id: unId, broadcastId: bcId, ...unPayload });
        fsWrites.push({ collection: 'user_notifications', docId: unId, data: unPayload, currentDocument: { exists: false } });

        const prefState = resolveNotificationTargetsMuteAndPushNode(snap, rUid, actor.uid, 'class_broadcast');
        if (!prefState.suppressPush) {
          collectNodeTargetPushTokens(snap, [rUid], stuId ? [stuId] : []).forEach((t) => tokenSet.add(t));
        }
      }

      let pushStatus = 'None';
      let workingSnap: Record<string, any> = { ...snap, classBroadcasts, userNotifications: userNotifs };
      if (tokenSet.size > 0 && snap.settings?.pushEnabled !== false) {
        const pushRes = await dispatchNodePushDetailed(deps, Array.from(tokenSet), {
          title: `${className} — ${actor.displayName}`,
          bodyText: check.text,
          url: '/?openMessenger=1&category=class_broadcast',
          data: { category: 'class_broadcast', broadcastId: bcId },
        });
        pushStatus = pushRes.status;
        if (pushRes.invalidTokens.length > 0) workingSnap = pruneNodeTokensFromSnap(workingSnap, pushRes.invalidTokens);
      }

      const dlogId = safeId(`dlog_${bcId}`, 'dlog');
      const dlogPayload = toDeliveryLogDoc({
        messageTypeKey: 'class_broadcast',
        category: 'class_broadcast',
        recipientName: `${className}${section ? ` (${section})` : ''} — ${resolvedRec.recipientCount} recipients`,
        channel: pushStatus === 'Sent' ? 'web_push' : 'in_app',
        status: pushStatus === 'Failed' ? 'Failed' : 'Sent',
        bodyPreview: check.text.slice(0, 200),
        dedupeKey: clientMessageId,
        eventTime,
        serverSyncTime: nowIso,
        createdByUid: actor.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      const dlog = { id: dlogId, ...dlogPayload };
      deliveryLogs.unshift(dlog);
      fsWrites.push({ collection: 'message_delivery_logs', docId: dlogId, data: dlogPayload });

      if (fsAuth) {
        await syncMessengerWritesBestEffort(fsAuth, fsWrites);
      }
      writePortalSnapshot({ ...workingSnap, deliveryLogs });

      res.json({
        ok: true,
        broadcast: broadcastRec,
        recipientCount: resolvedRec.recipientCount,
        skippedUnlinkedStudents: resolvedRec.skippedUnlinkedStudents,
        pushStatus,
      });
      return;
    }

    const conversationId = String(body.conversationId || '').trim();
    if (!conversationId) {
      res.status(400).json({ error: 'conversationId required.' });
      return;
    }
    const convIdx = conversations.findIndex((c: Record<string, any>) => c.id === conversationId);
    let conv: Record<string, any> | null = convIdx >= 0 ? { ...conversations[convIdx] } : null;
    if (!conv && fsAuth) {
      conv = (await fsGetDoc(fsAuth, 'conversations', conversationId).catch(() => null)) as Record<string, any> | null;
    }
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    if (!canActorAccessConversation(conv, actorRec)) {
      res.status(403).json({ error: 'You are not a member of this conversation.' });
      return;
    }

    const isGroupConv = conv.type === 'group';
    const participants: string[] = Array.isArray(conv.participantUids) ? conv.participantUids.map((x: unknown) => String(x)) : [];
    const otherRecipients = participants.filter((p) => !aliases.has(p));

    if (!isGroupConv) {
      const blocks = Array.isArray(snap.blockedUsers) ? snap.blockedUsers : [];
      for (const peerUid of otherRecipients) {
        const peerRole = String(conv.participantRoles?.[peerUid] || '');
        const tCheck = canTeacherDirectMessageTarget(actorRec, peerUid, peerRole, snap, fsUsers);
        if (!tCheck.allowed) {
          res.status(403).json({ error: tCheck.error || 'Teachers can only message students/guardians in their assigned classes.' });
          return;
        }
        const blk = blocks.find(
          (b: Record<string, any>) =>
            b.active !== false &&
            ((aliases.has(String(b.blockerUid || '')) && b.blockedUid === peerUid) ||
              (b.blockerUid === peerUid && aliases.has(String(b.blockedUid || ''))))
        );
        if (blk) {
          res.status(403).json({
            error: aliases.has(String(blk.blockerUid || ''))
              ? 'You have blocked this user. Unblock them to send personal messages.'
              : 'Cannot send message because this recipient has blocked personal messages.',
          });
          return;
        }
      }
    }

    const msgId = clientMessageId;
    const msgCategory = isGroupConv ? 'group' : 'personal';
    const msgPayload = toMessageDoc({
      clientMessageId,
      conversationId,
      conversationType: isGroupConv ? 'group' : 'direct',
      senderUid: actor.uid,
      senderName: actor.displayName,
      senderRole: actor.role,
      text: check.text,
      wordCount: check.wordCount,
      category: msgCategory,
      deliveryStatus: 'sent',
      deliveredToUids: [actor.uid],
      readByUids: [actor.uid],
      readAtByUid: { [actor.uid]: nowIso },
      read: false,
      clientCreatedAt: eventTime,
      eventTime,
      serverSyncTime: nowIso,
      createdAt: eventTime,
    });
    const msgObj = { id: msgId, ...msgPayload };

    if (fsAuth) {
      const msgWriteRes = await syncMessengerWritesBestEffort(fsAuth, [
        { collection: 'messenger_messages', docId: msgId, data: msgPayload, currentDocument: { exists: false } },
      ]);
      if (msgWriteRes.duplicate) {
        res.json({ ok: true, deduplicated: true, message: msgObj });
        return;
      }
    }

    const unreadByUid = { ...(conv.unreadByUid || {}) };
    const tokenSet = new Set<string>();
    for (const rUid of otherRecipients) {
      unreadByUid[rUid] = Number(unreadByUid[rUid] || 0) + 1;
      const prefState = resolveNotificationTargetsMuteAndPushNode(snap, rUid, actor.uid, msgCategory, conversationId);
      if (!prefState.blocked && !prefState.suppressPush) {
        collectNodeTargetPushTokens(snap, [rUid]).forEach((t) => tokenSet.add(t));
      }
    }

    const convPatch = toConversationDoc({
      ...conv,
      lastMessageText: check.text.slice(0, 160),
      lastMessageAt: nowIso,
      lastSenderUid: actor.uid,
      lastSenderName: actor.displayName,
      unreadByUid,
      version: Number(conv.version || 1) + 1,
      serverSyncTime: nowIso,
      updatedAt: nowIso,
    });
    const updatedConv = { id: conversationId, ...convPatch };
    if (fsAuth) {
      await syncMessengerWritesBestEffort(fsAuth, [{ collection: 'conversations', docId: conversationId, data: convPatch }]);
    }
    if (convIdx >= 0) conversations[convIdx] = updatedConv;
    else conversations.unshift(updatedConv);
    messages.push(msgObj);

    let workingSnap: Record<string, any> = {
      ...snap,
      conversations,
      messengerMessages: messages,
    };
    let pushStatus = 'None';
    if (tokenSet.size > 0 && snap.settings?.pushEnabled !== false) {
      const pushRes = await dispatchNodePushDetailed(deps, Array.from(tokenSet), {
        title: isGroupConv ? `${conv.title || 'Group'} — ${actor.displayName}` : actor.displayName,
        bodyText: check.text,
        url: `/?openMessenger=1&conversationId=${encodeURIComponent(conversationId)}&category=${msgCategory}`,
        data: { conversationId, category: msgCategory, messageId: msgId },
      });
      pushStatus = pushRes.status;
      if (pushRes.invalidTokens.length > 0) workingSnap = pruneNodeTokensFromSnap(workingSnap, pushRes.invalidTokens);
    }

    writePortalSnapshot(workingSnap);
    res.json({ ok: true, message: msgObj, conversation: updatedConv, pushStatus });
  });

  // 5. Official School Announcement Preview & Send (Admin / Head Teacher Only)
  const handleAnnouncement = async (req: Request, res: Response, isPreview: boolean) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const actorRec = actor as unknown as Record<string, any>;
    if (!isSchoolAdminActor(actorRec) && !isHeadTeacherActor(actorRec)) {
      res.status(403).json({ error: 'Only School Admin, Head Teacher or Super Admin can send Official School Announcements.' });
      return;
    }
    const body = (req.body || {}) as Record<string, any>;
    const audience = String(body.audience || 'all_students');
    const targetClass = String(body.targetClass || '').trim();
    const targetSection = String(body.targetSection || '').trim();
    const selectedIds = Array.isArray(body.selectedIds)
      ? new Set(body.selectedIds.map((x: unknown) => String(x || '').trim()))
      : new Set<string>();

    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const fsUsers = await fetchAllFsUsersBestEffort(fsAuth);
    const { byStudent } = resolveVerifiedParentsMap(snap, fsUsers);

    const recipients: { uid: string; role: string; name: string; studentId: string }[] = [];
    const seenUid = new Set<string>();
    const addRec = (uid: string, role: string, name: string, studentId = '') => {
      if (!uid || seenUid.has(uid)) return;
      seenUid.add(uid);
      recipients.push({ uid, role, name, studentId });
    };

    if (['all_students', 'specific_class', 'specific_section', 'selected_students'].includes(audience)) {
      for (const s of snap.students || []) {
        if (s.status === 'Transferred' || s.status === 'Archived') continue;
        if (audience === 'specific_class' && normalizeClassToken(s.className) !== normalizeClassToken(targetClass)) continue;
        if (
          audience === 'specific_section' &&
          (normalizeClassToken(s.className) !== normalizeClassToken(targetClass) ||
            normalizeClassToken(s.section) !== normalizeClassToken(targetSection))
        )
          continue;
        if (audience === 'selected_students' && !selectedIds.has(String(s.id || ''))) continue;
        addRec(String(s.ownerUid || `cred_student_${s.id}`), 'student', String(s.nameBn || s.nameEn || 'Student'), String(s.id || ''));
      }
    } else if (audience === 'all_parents' || audience === 'selected_parents') {
      for (const s of snap.students || []) {
        if (s.status === 'Transferred' || s.status === 'Archived') continue;
        if (targetClass && normalizeClassToken(s.className) !== normalizeClassToken(targetClass)) continue;
        if (targetSection && normalizeClassToken(s.section) !== normalizeClassToken(targetSection)) continue;
        const verifiedParents = byStudent.get(String(s.id)) || [];
        if (
          audience === 'selected_parents' &&
          !selectedIds.has(String(s.id || '')) &&
          !selectedIds.has(`parent_${s.id}`) &&
          !verifiedParents.some((p: { uid: string }) => selectedIds.has(p.uid))
        )
          continue;
        for (const vp of verifiedParents) {
          addRec(vp.uid, 'parent', String(vp.name || s.guardianName || s.nameBn || 'Guardian'), String(s.id || ''));
        }
      }
    } else if (audience === 'all_teachers' || audience === 'all_staff') {
      for (const t of snap.teachers || []) {
        const rt = String(t.roleType || 'teacher');
        if (rt === 'parent' || rt === 'scanner' || t.status === 'Inactive') continue;
        if (audience === 'all_teachers' && rt !== 'teacher' && rt !== 'head_teacher') continue;
        addRec(String(t.ownerUid || `cred_${rt}_${t.id}`), rt, String(t.nameBn || t.nameEn || 'Staff'));
      }
    }

    if (isPreview) {
      res.json({
        ok: true,
        recipientCount: recipients.length,
        previewNames: recipients.slice(0, 20).map((r) => ({ name: r.name, role: r.role })),
        schoolName: String(snap.settings?.nameBn || snap.settings?.nameEn || 'School Administration'),
      });
      return;
    }

    const titleCheck = validateNodeTextOnlyPayload(body.titleBn || body.titleEn || 'বিদ্যালয় ঘোষণা', null, 30);
    if (!titleCheck.ok) {
      res.status(400).json({ error: `Title: ${titleCheck.error}` });
      return;
    }
    const bodyCheck = validateNodeTextOnlyPayload(body.bodyBn || body.bodyEn || '', body, 200);
    if (!bodyCheck.ok) {
      res.status(400).json({ error: bodyCheck.error, wordCount: bodyCheck.wordCount });
      return;
    }
    if (recipients.length === 0) {
      res.status(400).json({ error: 'No verified recipients matched the selected audience.' });
      return;
    }

    const officialSchoolNameBn = String(snap.settings?.nameBn || snap.settings?.nameEn || 'বিদ্যালয় কর্তৃপক্ষ').trim();
    const officialSchoolNameEn = String(snap.settings?.nameEn || snap.settings?.nameBn || 'School Administration').trim();
    const nowIso = new Date().toISOString();
    const annId = safeId(`ann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'ann');
    const sendPush = body.sendPush !== false && snap.settings?.pushEnabled !== false;
    const showPopup = body.showPopup !== false;
    const enTitleRes = validateNodeTextOnlyPayload(body.titleEn || titleCheck.text, null, 30);
    const enBodyRes = validateNodeTextOnlyPayload(body.bodyEn || bodyCheck.text, null, 200);

    const annPayload = toSchoolAnnouncementDoc({
      schoolNameBn: officialSchoolNameBn,
      schoolNameEn: officialSchoolNameEn,
      title: titleCheck.text,
      titleBn: titleCheck.text,
      titleEn: enTitleRes.ok ? enTitleRes.text : titleCheck.text,
      body: bodyCheck.text,
      bodyBn: bodyCheck.text,
      bodyEn: enBodyRes.ok ? enBodyRes.text : bodyCheck.text,
      wordCount: bodyCheck.wordCount,
      audienceType: audience,
      targetClass,
      targetSection,
      recipientUids: recipients.map((r) => r.uid),
      recipientCount: recipients.length,
      sendPush,
      showPopup,
      createdByUid: actor.uid,
      createdByRole: actor.role,
      serverSyncTime: nowIso,
      createdAt: nowIso,
    });
    const annDoc: Record<string, any> = {
      id: annId,
      senderSchoolNameBn: officialSchoolNameBn,
      senderSchoolNameEn: officialSchoolNameEn,
      audience,
      ...annPayload,
    };

    const announcements = [annDoc, ...(snap.schoolAnnouncements || [])];
    const userNotifs = [...(snap.userNotifications || [])];
    const tokenSet = new Set<string>();
    const fsWrites: Array<Record<string, any>> = [
      { collection: 'school_announcements', docId: annId, data: annPayload, currentDocument: { exists: false } },
    ];

    for (const r of recipients) {
      const unId = safeId(`un_${annId}_${r.uid}`, 'un');
      const unPayload = toUserNotificationDoc({
        relatedDocId: annId,
        recipientUid: r.uid,
        recipientRole: r.role,
        studentId: r.studentId || '',
        category: 'official_announcement',
        messageTypeKey: 'official_announcement',
        titleBn: annDoc.titleBn,
        titleEn: annDoc.titleEn,
        bodyBn: annDoc.bodyBn,
        bodyEn: annDoc.bodyEn,
        senderUid: actor.uid,
        senderName: officialSchoolNameBn,
        senderNameEn: officialSchoolNameEn,
        senderRole: 'school_official',
        isOfficialSchoolMessage: true,
        showPopup,
        popupDismissed: false,
        read: false,
        deliveryStatus: 'Sent',
        eventTime: nowIso,
        serverSyncTime: nowIso,
        createdAt: nowIso,
      });
      userNotifs.unshift({ id: unId, announcementId: annId, ...unPayload });
      fsWrites.push({ collection: 'user_notifications', docId: unId, data: unPayload, currentDocument: { exists: false } });

      if (sendPush) {
        const prefState = resolveNotificationTargetsMuteAndPushNode(snap, r.uid, officialSchoolNameBn, 'official_announcement');
        if (!prefState.suppressPush) {
          collectNodeTargetPushTokens(snap, [r.uid], r.studentId ? [r.studentId] : []).forEach((t) => tokenSet.add(t));
        }
      }
    }

    let pushStatus = 'None';
    let pushSentCount = 0;
    let workingSnap: Record<string, any> = {
      ...snap,
      schoolAnnouncements: announcements,
      userNotifications: userNotifs,
    };
    if (sendPush && tokenSet.size > 0) {
      const pRes = await dispatchNodePushDetailed(deps, Array.from(tokenSet), {
        title: `${officialSchoolNameBn}: ${annDoc.titleBn}`,
        bodyText: annDoc.bodyBn,
        url: `/?openMessenger=1&category=official_announcement&announcementId=${encodeURIComponent(annId)}`,
        data: { category: 'official_announcement', announcementId: annId, isOfficialSchoolMessage: 'true' },
      });
      pushStatus = pRes.status;
      pushSentCount = pRes.sentCount;
      if (pRes.invalidTokens.length > 0) workingSnap = pruneNodeTokensFromSnap(workingSnap, pRes.invalidTokens);
    }

    const dlogId = safeId(`dlog_${annId}`, 'dlog');
    const dlogPayload = toDeliveryLogDoc({
      messageTypeKey: 'official_announcement',
      category: 'official_announcement',
      recipientName: `${audience} (${recipients.length} users)`,
      channel: pushStatus === 'Sent' ? 'web_push' : 'in_app',
      status: pushStatus === 'Failed' ? 'Failed' : 'Sent',
      bodyPreview: annDoc.bodyBn.slice(0, 200),
      eventTime: nowIso,
      serverSyncTime: nowIso,
      createdByUid: actor.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const deliveryLogs = [{ id: dlogId, ...dlogPayload }, ...(snap.deliveryLogs || [])];
    fsWrites.push({ collection: 'message_delivery_logs', docId: dlogId, data: dlogPayload });

    if (fsAuth) {
      await syncMessengerWritesBestEffort(fsAuth, fsWrites);
    }
    writePortalSnapshot({ ...workingSnap, deliveryLogs });

    res.json({ ok: true, announcement: annDoc, recipientCount: recipients.length, pushStatus, pushSentCount });
  };

  app.post('/api/central-messenger/announcement/preview', (req, res) => handleAnnouncement(req, res, true));
  app.post('/api/central-messenger/announcement', (req, res) => handleAnnouncement(req, res, false));

  // 6. Mark Read / Dismiss Popup
  app.post('/api/central-messenger/read', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const aliases = new Set(getActorAliases(actor));
    const actorRec = actor as unknown as Record<string, any>;
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);

    const body = (req.body || {}) as Record<string, any>;
    const nowIso = new Date().toISOString();
    const convId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    const notifIds = Array.isArray(body.notificationIds)
      ? new Set(body.notificationIds.map((x: unknown) => String(x)))
      : null;
    const dismissPopupOnly = Boolean(body.dismissPopupOnly);
    const fsWrites: Array<Record<string, any>> = [];

    const conversations = [...(snap.conversations || [])];
    let nextMessengerMessages = Array.isArray(snap.messengerMessages) ? [...snap.messengerMessages] : [];
    if (convId) {
      const idx = conversations.findIndex((c: Record<string, any>) => c.id === convId);
      let convObj: Record<string, any> | null = idx >= 0 ? { ...conversations[idx] } : null;
      if (!convObj && fsAuth) convObj = (await fsGetDoc(fsAuth, 'conversations', convId).catch(() => null)) as Record<string, any> | null;
      if (convObj && canActorAccessConversation(convObj, actorRec)) {
        const uMap = { ...(convObj.unreadByUid || {}) };
        for (const alias of aliases) uMap[alias] = 0;
        const cPatch = toConversationDoc({ ...convObj, unreadByUid: uMap, serverSyncTime: nowIso, updatedAt: nowIso });
        const updatedConv = { id: convId, ...cPatch };
        if (idx >= 0) conversations[idx] = updatedConv;
        else conversations.unshift(updatedConv);
        fsWrites.push({
          collection: 'conversations',
          docId: convId,
          data: { unreadByUid: uMap, serverSyncTime: nowIso, updatedAt: nowIso },
          updateMask: ['unreadByUid', 'serverSyncTime', 'updatedAt'],
        });

        if (!dismissPopupOnly) {
          const seenRes = await markConversationMessagesSeen({
            fsAuth,
            snap,
            conversationId: convId,
            actor: actorRec,
            nowIso,
          });
          if (seenRes.fsWrites.length > 0) {
            fsWrites.push(...seenRes.fsWrites);
            nextMessengerMessages = nextMessengerMessages.map((m: Record<string, any>) => {
              const patch = seenRes.seenPatches.get(String(m?.id || ''));
              return patch ? { ...m, ...patch } : m;
            });
          }
        }
      }
    }

    const updatedNotifIds = new Set<string>();
    const userNotifs = (snap.userNotifications || []).map((n: Record<string, any>) => {
      if (!canActorAccessNotification(n, actorRec)) return n;
      if (notifIds && !notifIds.has(String(n.id || ''))) return n;
      if (!convId && !notifIds && body.markAll !== true) return n;
      updatedNotifIds.add(String(n.id));
      const patch = {
        popupDismissed: true,
        serverSyncTime: nowIso,
        ...(dismissPopupOnly ? {} : { read: true, readAt: n.readAt || nowIso }),
      };
      fsWrites.push({
        collection: 'user_notifications',
        docId: String(n.id),
        data: patch,
        updateMask: Object.keys(patch),
      });
      return { ...n, ...patch };
    });

    if (fsAuth && notifIds && notifIds.size > 0) {
      for (const nid of notifIds) {
        if (updatedNotifIds.has(String(nid))) continue;
        const patch = {
          popupDismissed: true,
          serverSyncTime: nowIso,
          ...(dismissPopupOnly ? {} : { read: true, readAt: nowIso }),
        };
        fsWrites.push({
          collection: 'user_notifications',
          docId: String(nid),
          data: patch,
          updateMask: Object.keys(patch),
        });
      }
    }

    if (fsAuth && fsWrites.length > 0) {
      await syncMessengerWritesBestEffort(fsAuth, fsWrites);
    }
    writePortalSnapshot({ ...snap, conversations, messengerMessages: nextMessengerMessages, userNotifications: userNotifs });
    res.json({ ok: true });
  });

  // 7. Block / Unblock User
  app.post('/api/central-messenger/block', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const body = (req.body || {}) as Record<string, any>;
    const targetUid = String(body.targetUid || '').trim();
    const unblock = Boolean(body.unblock);
    if (!targetUid) {
      res.status(400).json({ error: 'targetUid required.' });
      return;
    }
    if (targetUid === SCHOOL_ADMIN_DESK || targetUid === HEAD_TEACHER_DESK || targetUid === 'school_system') {
      res.status(400).json({ error: 'Official School Admin, Head Teacher & System Alerts cannot be blocked.' });
      return;
    }
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const nowIso = new Date().toISOString();
    let blockedUsers = [...(snap.blockedUsers || [])];
    const blockId = safeId(`blk_${actor.uid}__${targetUid}`, 'blk');

    if (unblock) {
      blockedUsers = blockedUsers.filter((b: Record<string, any>) => !(b.blockerUid === actor.uid && b.blockedUid === targetUid));
      if (fsAuth) {
        await fsDeleteDoc(fsAuth, 'blocked_users', blockId).catch(() => false);
      }
    } else {
      const payload = toBlockedUserDoc({
        blockerUid: actor.uid,
        blockedUid: targetUid,
        blockedName: String(body.targetName || targetUid).slice(0, 120),
        blockedRole: String(body.targetRole || 'user'),
        reason: String(body.reason || ''),
        createdAt: nowIso,
      });
      const rec = { id: blockId, ...payload };
      blockedUsers = [rec, ...blockedUsers.filter((b: Record<string, any>) => !(b.blockerUid === actor.uid && b.blockedUid === targetUid))];
      if (fsAuth) {
        await syncMessengerWritesBestEffort(fsAuth, [{ collection: 'blocked_users', docId: blockId, data: payload }]);
      }
    }

    writePortalSnapshot({ ...snap, blockedUsers });
    res.json({ ok: true, blockedUsers: blockedUsers.filter((b: Record<string, any>) => b.blockerUid === actor.uid) });
  });

  // 8. Sound, Chat Settings, Theme & Mute Preferences
  app.post('/api/central-messenger/preferences', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const body = (req.body || {}) as Record<string, any>;
    const nowIso = new Date().toISOString();
    const prefs = [...(snap.notificationPreferences || [])];
    const existingPref = prefs.find((p: Record<string, any>) => p.uid === actor.uid || p.id === actor.uid) || {};
    const fsPref = toPreferenceDoc(
      {
        uid: actor.uid,
        soundEnabled: body.soundEnabled !== undefined ? Boolean(body.soundEnabled) : (existingPref.soundEnabled ?? true),
        selectedPreset: body.selectedPreset || body.soundPreset || existingPref.selectedPreset || existingPref.soundPreset || 'default_chime',
        volume: body.volume !== undefined ? normalizePrefVolume(body.volume) : normalizePrefVolume(existingPref.volume),
        muteAll: body.muteAll !== undefined ? Boolean(body.muteAll) : Boolean(existingPref.muteAll),
        mutedCategories: Array.isArray(body.mutedCategories)
          ? body.mutedCategories
          : (Array.isArray(existingPref.mutedCategories) ? existingPref.mutedCategories : []),
        themeMode: body.themeMode || existingPref.themeMode || 'auto',
        themeColor: body.themeColor || existingPref.themeColor || 'emerald',
        enterToSend: body.enterToSend !== undefined ? Boolean(body.enterToSend) : (existingPref.enterToSend ?? true),
        fontSize: body.fontSize || existingPref.fontSize || 'md',
        showPopups: body.showPopups !== undefined ? Boolean(body.showPopups) : (existingPref.showPopups ?? true),
        updatedAt: nowIso,
      },
      actor.uid
    );
    const prefDoc = { id: actor.uid, soundPreset: fsPref.selectedPreset, ...fsPref };

    const pIdx = prefs.findIndex((p: Record<string, any>) => p.uid === actor.uid || p.id === actor.uid);
    if (pIdx >= 0) prefs[pIdx] = prefDoc;
    else prefs.unshift(prefDoc);
    if (fsAuth) {
      await syncMessengerWritesBestEffort(fsAuth, [{ collection: 'notification_preferences', docId: safeId(actor.uid), data: fsPref }]);
    }

    let muteSettings = [...(snap.messageMuteSettings || [])];
    if (body.muteTarget && typeof body.muteTarget === 'object') {
      const mt = body.muteTarget;
      const targetType = ['conversation', 'user', 'category'].includes(String(mt.targetType)) ? String(mt.targetType) : 'conversation';
      const targetId = String(mt.targetId || '').trim();
      if (targetId) {
        const mId = safeId(`mute_${actor.uid}_${targetType}_${targetId}`, 'mute');
        if (mt.unmute) {
          muteSettings = muteSettings.filter(
            (m: Record<string, any>) => !(m.ownerUid === actor.uid && m.targetType === targetType && m.targetId === targetId)
          );
          if (fsAuth) await fsDeleteDoc(fsAuth, 'message_mute_settings', mId).catch(() => false);
        } else {
          const durationMinutes = Number(mt.durationMinutes || 0);
          const mutedUntil = durationMinutes > 0 ? new Date(Date.now() + durationMinutes * 60_000).toISOString() : '';
          const mPayload = toMuteSettingDoc({
            ownerUid: actor.uid,
            targetType,
            targetId,
            targetLabel: String(mt.targetLabel || targetId).slice(0, 120),
            muted: true,
            mutePush: Boolean(mt.mutePush),
            mutedUntil,
            updatedAt: nowIso,
          });
          const mDoc = { id: mId, soundEnabled: false, ...mPayload };
          muteSettings = [mDoc, ...muteSettings.filter((m: Record<string, any>) => m.id !== mId)];
          if (fsAuth) {
            await syncMessengerWritesBestEffort(fsAuth, [{ collection: 'message_mute_settings', docId: mId, data: mPayload }]);
          }
        }
      }
    }

    writePortalSnapshot({ ...snap, notificationPreferences: prefs, messageMuteSettings: muteSettings });
    res.json({
      ok: true,
      notificationPreference: prefDoc,
      muteSettings: muteSettings.filter((m: Record<string, any>) => m.ownerUid === actor.uid),
    });
  });

  // 9. Admin Retry Failed Delivery
  app.post('/api/central-messenger/retry', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const actorRec = actor as unknown as Record<string, any>;
    if (!isSchoolAdminActor(actorRec) && !isHeadTeacherActor(actorRec) && !actor.perms.has('settings_manage')) {
      res.status(403).json({ error: 'Admin permission required.' });
      return;
    }
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const body = (req.body || {}) as Record<string, any>;
    const logId = String(body.logId || '').trim();
    const logs = [...(snap.deliveryLogs || [])];
    const idx = logs.findIndex((l: Record<string, any>) => l.id === logId);
    let log: Record<string, any> | null = idx >= 0 ? logs[idx] : null;
    if (!log && fsAuth) log = (await fsGetDoc(fsAuth, 'message_delivery_logs', logId).catch(() => null)) as Record<string, any> | null;
    if (!log) {
      res.status(404).json({ error: 'Delivery log item not found.' });
      return;
    }
    const tokens = collectNodeTargetPushTokens(snap, [String(log.recipientUid || '')]);
    let workingSnap = snap;
    let status = 'Failed';
    if (tokens.length > 0) {
      const pRes = await dispatchNodePushDetailed(deps, tokens, {
        title: String(snap.settings?.nameBn || 'School Notification'),
        bodyText: String(log.bodyPreview || 'Notification retry'),
        url: `/?openMessenger=1&category=${encodeURIComponent(String(log.category || 'all'))}`,
      });
      status = pRes.status === 'Sent' ? 'Sent' : 'Failed';
      if (pRes.invalidTokens.length > 0) workingSnap = pruneNodeTokensFromSnap(workingSnap, pRes.invalidTokens);
    }
    const nowIso = new Date().toISOString();
    const updatedPayload = toDeliveryLogDoc({
      ...log,
      status,
      retryCount: Number(log.retryCount || 0) + 1,
      retriedAt: nowIso,
      updatedAt: nowIso,
    });
    const updatedLog = { id: logId, ...updatedPayload };
    if (idx >= 0) logs[idx] = updatedLog;
    else logs.unshift(updatedLog);

    if (fsAuth) {
      await syncMessengerWritesBestEffort(fsAuth, [{ collection: 'message_delivery_logs', docId: logId, data: updatedPayload }]);
    }
    writePortalSnapshot({ ...workingSnap, deliveryLogs: logs });
    res.json({ ok: true, log: updatedLog });
  });

  // 10. Gate In/Out Alert (Online or Offline Sync)
  app.post('/api/central-messenger/gate-alert', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const actorRec = actor as unknown as Record<string, any>;
    if (!isSchoolAdminActor(actorRec) && !isHeadTeacherActor(actorRec) && !STAFF_ROLES.has(actor.role) && actor.role !== 'scanner') {
      res.status(403).json({ error: 'Staff or scanner permission required.' });
      return;
    }
    const body = (req.body || {}) as Record<string, any>;
    const personId = String(body.personId || body.studentId || '').trim();
    const holderType = body.holderType === 'teacher' || body.holderType === 'staff' ? body.holderType : 'student';
    const eventType = body.eventType === 'Exit' ? 'Exit' : 'Entry';
    const operationId = safeId(body.operationId || `gate_${personId}_${eventType}_${Date.now()}`, 'gate');
    const eventTimeIso = typeof body.eventTime === 'string' && body.eventTime ? body.eventTime : new Date().toISOString();
    const serverSyncTimeIso = new Date().toISOString();
    const today = typeof body.date === 'string' && body.date ? body.date : eventTimeIso.slice(0, 10);
    const timeLabel = typeof body.timeLabel === 'string' && body.timeLabel ? body.timeLabel : eventTimeIso.slice(11, 16);

    const msgCheck = validateNodeTextOnlyPayload(body.messageBn || body.messageEn || 'গেট উপস্থিতি আপডেট', null, 200);
    if (!msgCheck.ok) {
      res.status(400).json({ error: msgCheck.error });
      return;
    }

    const student = holderType === 'student' ? (snap.students || []).find((s: Record<string, any>) => String(s.id || '') === personId) : null;
    const teacher = holderType !== 'student' ? (snap.teachers || []).find((t: Record<string, any>) => String(t.id || '') === personId) : null;

    const gateRes = await recordGateScanNotificationsNode(deps, {
      snap,
      student,
      teacher,
      holderType,
      eventType,
      operationId,
      today,
      timeLabel,
      eventTimeIso,
      serverSyncTimeIso,
      personCode: String(student?.studentCode || teacher?.teacherCode || personId),
      personNameBn: String(student?.nameBn || teacher?.nameBn || body.personNameBn || 'User'),
      personNameEn: String(student?.nameEn || teacher?.nameEn || body.personNameEn || 'User'),
      messageBn: msgCheck.text,
      messageEn: typeof body.messageEn === 'string' ? body.messageEn.trim() : msgCheck.text,
    });
    writePortalSnapshot(gateRes.snap);
    res.json({ ok: true, pushStatus: gateRes.pushStatus });
  });

  // 11. Trigger Alert (Honor Admin Settings & Verified Parent Deduplication on Server)
  app.post('/api/central-messenger/trigger-alert', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const actorRec = actor as unknown as Record<string, any>;
    if (!isSchoolAdminActor(actorRec) && !isHeadTeacherActor(actorRec) && !STAFF_ROLES.has(actor.role)) {
      res.status(403).json({ error: 'Staff or Admin permission required.' });
      return;
    }

    const body = (req.body || {}) as Record<string, any>;
    const policy = resolveSchoolPolicyNode(snap.settings);
    const messageType = String(body.messageType || 'system').trim();
    const category = String(body.category || 'system').trim();
    const typeCfg = (policy.messageTypes as Record<string, any>)?.[messageType];
    if (typeCfg && typeCfg.enabled === false) {
      res.json({ ok: true, skipped: true, reason: `Message type "${messageType}" disabled by School Admin.` });
      return;
    }

    const msgCheck = validateNodeTextOnlyPayload(body.messageBn || body.messageEn || '', body, 200);
    if (!msgCheck.ok) {
      res.status(400).json({ error: msgCheck.error });
      return;
    }

    const studentId = String(body.studentId || '').trim();
    const student = studentId ? (snap.students || []).find((s: Record<string, any>) => String(s.id || '') === studentId) : null;
    const nowIso = new Date().toISOString();
    const schoolName = String(snap.settings?.nameBn || 'স্কুল অ্যালার্ট');
    const titleBn = String(body.titleBn || schoolName).trim().slice(0, 120) || schoolName;
    const titleEn = String(body.titleEn || titleBn).trim().slice(0, 120) || titleBn;
    const eventKey = safeId(body.eventId || `trig_${messageType}_${studentId || 'all'}_${Date.now()}`, 'trig');

    const userNotifs = [...(snap.userNotifications || [])];
    if (hasDuplicateNotification(userNotifs, eventKey)) {
      res.json({ ok: true, deduplicated: true });
      return;
    }

    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '').catch(() => null);
    const fsUsers = await fetchAllFsUsersBestEffort(fsAuth);

    const recipients: { uid: string; role: string; studentId: string }[] = [];
    const targetRoles: string[] =
      Array.isArray(typeCfg?.recipientRoles) && typeCfg.recipientRoles.length > 0
        ? typeCfg.recipientRoles
        : ['student', 'parent'];

    if (student) {
      if (targetRoles.includes('student')) {
        recipients.push({ uid: String(student.ownerUid || `cred_student_${student.id}`), role: 'student', studentId: String(student.id) });
      }
      if (targetRoles.includes('parent')) {
        const { byStudent } = resolveVerifiedParentsMap(snap, fsUsers);
        const verifiedParents = byStudent.get(String(student.id)) || [];
        for (const vp of verifiedParents) {
          recipients.push({ uid: vp.uid, role: 'parent', studentId: String(student.id) });
        }
      }
    } else if (body.targetUid) {
      recipients.push({ uid: String(body.targetUid), role: String(body.targetRole || 'student'), studentId: '' });
    }

    if (typeCfg?.notifyAdminOnTrigger || targetRoles.includes('school_admin')) {
      recipients.push({ uid: SCHOOL_ADMIN_DESK, role: 'school_admin', studentId });
    }

    const tokenSet = new Set<string>();
    const wantPush = (typeCfg ? typeCfg.pushEnabled !== false : true) && snap.settings?.pushEnabled !== false && body.pushEnabled !== false;
    const showPopup = Boolean(typeCfg?.showPopup || body.showPopup);
    const fsWrites: Array<Record<string, any>> = [];

    for (const r of recipients) {
      if (hasDuplicateNotification(userNotifs, eventKey, r.uid)) continue;
      const unId = safeId(`un_${eventKey}_${r.uid}`, 'un');
      const itemPayload = toUserNotificationDoc({
        dedupeKey: `${eventKey}_${r.uid}`,
        recipientUid: r.uid,
        recipientRole: r.role,
        studentId: r.studentId || '',
        category,
        messageTypeKey: messageType,
        titleBn,
        titleEn,
        bodyBn: msgCheck.text,
        bodyEn: String(body.messageEn || msgCheck.text).trim().slice(0, 2000),
        senderName: schoolName,
        senderRole: 'school_system',
        isOfficialSchoolMessage: true,
        showPopup,
        popupDismissed: !showPopup,
        read: false,
        deliveryStatus: 'Sent',
        eventTime: typeof body.eventTime === 'string' && body.eventTime ? body.eventTime : nowIso,
        serverSyncTime: nowIso,
        createdAt: nowIso,
      });
      userNotifs.unshift({ id: unId, ...itemPayload });
      fsWrites.push({ collection: 'user_notifications', docId: unId, data: itemPayload, currentDocument: { exists: false } });
      if (wantPush) {
        const prefState = resolveNotificationTargetsMuteAndPushNode(snap, r.uid, 'school_system', category);
        if (!prefState.suppressPush) {
          collectNodeTargetPushTokens(snap, [r.uid], r.studentId ? [r.studentId] : []).forEach((t) => tokenSet.add(t));
        }
      }
    }

    let pushStatus = 'None';
    let workingSnap: Record<string, any> = { ...snap, userNotifications: userNotifs };
    if (wantPush && tokenSet.size > 0) {
      const pRes = await dispatchNodePushDetailed(deps, Array.from(tokenSet), {
        title: titleBn,
        bodyText: msgCheck.text,
        url: `/?openMessenger=1&category=${encodeURIComponent(category)}`,
        data: { category, messageType, studentId },
      });
      pushStatus = pRes.status;
      if (pRes.invalidTokens.length > 0) workingSnap = pruneNodeTokensFromSnap(workingSnap, pRes.invalidTokens);
    }

    const dlogId = safeId(`dlog_${eventKey}`, 'dlog');
    const dlogPayload = toDeliveryLogDoc({
      messageTypeKey: messageType,
      category,
      recipientUid: recipients[0]?.uid || '',
      recipientName: String(student?.nameBn || student?.nameEn || body.recipientName || messageType),
      channel: pushStatus === 'Sent' ? 'web_push' : 'in_app',
      status: pushStatus === 'Failed' ? 'Failed' : 'Sent',
      bodyPreview: msgCheck.text.slice(0, 200),
      dedupeKey: eventKey,
      eventTime: nowIso,
      serverSyncTime: nowIso,
      createdByUid: actor.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const deliveryLogs = [{ id: dlogId, ...dlogPayload }, ...(snap.deliveryLogs || [])];
    fsWrites.push({ collection: 'message_delivery_logs', docId: dlogId, data: dlogPayload });
    if (fsAuth && fsWrites.length > 0) {
      await syncMessengerWritesBestEffort(fsAuth, fsWrites);
    }
    writePortalSnapshot({ ...workingSnap, deliveryLogs });

    res.json({ ok: true, recipientsCount: recipients.length, pushStatus });
  });
}
