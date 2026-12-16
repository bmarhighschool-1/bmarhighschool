import type { Express, Request, Response } from 'express';
import * as webpushNs from 'web-push';
import {
  fsDeleteDoc,
  fsGetDoc,
  fsSetDoc,
  resolveFirestoreAuth,
  sendFcmV1Message,
} from './functions/_lib/messengerCore.js';
import {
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

const ADMIN_ROLES = new Set(['super_admin', 'school_admin', 'head_teacher']);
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
  const set = new Set<string>();
  if (actor.uid) set.add(actor.uid);
  if (actor.recordId) set.add(actor.recordId);
  if (actor.userId) set.add(actor.userId);
  actor.linkedStudentIds.forEach((sid) => sid && set.add(sid));
  return Array.from(set);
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
): Promise<void> {
  try {
    const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), fallbackIdToken);
    if (!fsAuth) return;
    await fsSetDoc(fsAuth, collectionName, docId, dataObj);
  } catch {
    // non-fatal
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
  const linkedStudentIds = Array.isArray(userDoc?.linkedStudentIds)
    ? userDoc.linkedStudentIds.map((v: unknown) => String(v || '').trim()).filter(Boolean)
    : userDoc?.linkedStudentId
      ? [String(userDoc.linkedStudentId)]
      : [];
  const linkedTeacherId = String(userDoc?.linkedTeacherId || '');
  const matchedTeacher = (snap.teachers || []).find(
    (t: Record<string, any>) =>
      (linkedTeacherId && String(t.id || '') === linkedTeacherId) || String(t.ownerUid || '') === fbUser.uid
  );
  const assignedClasses = Array.isArray(matchedTeacher?.assignedClasses)
    ? matchedTeacher.assignedClasses.map((c: unknown) => String(c || '').trim()).filter(Boolean)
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

function buildDirectoryNode(actor: MessengerActor, snap: Record<string, any>, policy: SchoolNotificationPolicy) {
  const list: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const aliases = new Set(getActorAliases(actor));

  const pushItem = (item: Record<string, any>) => {
    if (!item.uid || aliases.has(item.uid) || (item.recordId && aliases.has(item.recordId))) return;
    if (!canInitiatePersonalChat(actor.role, item.role, policy)) return;
    if (seen.has(item.uid)) return;
    seen.add(item.uid);
    list.push(item);
  };

  if (actor.role === 'parent' || actor.role === 'teacher' || actor.role === 'staff' || actor.role === 'head_teacher') {
    pushItem({
      uid: 'school_admin_desk',
      recordId: 'school_admin_desk',
      nameBn: String(snap.settings?.nameBn || 'স্কুল প্রশাসন'),
      nameEn: String(snap.settings?.nameEn || 'School Admin'),
      role: 'school_admin',
      designation: 'School Admin Desk',
    });
  }

  let hasExplicitHeadTeacher = false;
  for (const t of snap.teachers || []) {
    const rt = String(t.roleType || 'teacher');
    if (rt === 'scanner') continue;
    if (rt === 'head_teacher') hasExplicitHeadTeacher = true;
    const uid = String(t.ownerUid || (rt === 'parent' ? `cred_parent_${t.id}` : `cred_${rt}_${t.id}`));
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
      uid: 'head_teacher_desk',
      recordId: 'head_teacher_desk',
      nameBn: String(snap.settings?.headTeacherNameBn || 'প্রধান শিক্ষক'),
      nameEn: String(snap.settings?.headTeacherNameEn || 'Head Teacher'),
      role: 'head_teacher',
      designation: 'Head Teacher Desk',
    });
  }

  for (const s of snap.students || []) {
    if (s.status === 'Transferred' || s.status === 'Archived') continue;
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
    if (s.parentUid || s.guardianName || s.guardianPhone || s.id) {
      const parUid = String(s.parentUid || `cred_parent_parent_${s.id}`);
      const stuNameBn = String(s.nameBn || s.nameEn || 'শিক্ষার্থী');
      const stuNameEn = String(s.nameEn || s.nameBn || 'Student');
      pushItem({
        uid: parUid,
        recordId: `parent_${s.id}`,
        nameBn: `${String(s.guardianName || `${stuNameBn}-এর অভিভাবক`)} (${stuNameBn})`,
        nameEn: `${String(s.guardianName || `${stuNameEn}'s Guardian`)} (${stuNameEn})`,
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
    if (m.ownerUid !== targetUid || m.soundEnabled !== false) return false;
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
  if (userNotifs.some((n: Record<string, any>) => n.dedupeKey === duplicateKey)) {
    return { snap, pushStatus: 'None' };
  }

  const schoolName = String(snap.settings?.nameBn || 'স্কুল অ্যালার্ট');
  const titleBn = eventType === 'Exit' ? `গেট আউট অ্যালার্ট — ${schoolName}` : `গেট ইন অ্যালার্ট — ${schoolName}`;
  const titleEn = eventType === 'Exit' ? 'Gate Out Alert' : 'Gate In Alert';
  const targetTokens = new Set<string>();

  if (holderType === 'student' && student) {
    const stuUid = String(student.ownerUid || `cred_student_${student.id}`);
    const parentUid = String(student.parentUid || `cred_parent_parent_${student.id}`);
    const targets = [
      { uid: stuUid, role: 'student', studentId: String(student.id) },
      { uid: parentUid, role: 'parent', studentId: String(student.id) },
    ];
    for (const tgt of targets) {
      const nId = safeId(`un_${operationId}_${tgt.role}`, 'un');
      const item = {
        id: nId,
        dedupeKey: `${duplicateKey}_${tgt.uid}`,
        recipientUid: tgt.uid,
        recipientRole: tgt.role,
        studentId: tgt.studentId,
        studentCode: personCode,
        category,
        titleBn,
        titleEn,
        bodyBn: messageBn,
        bodyEn: messageEn || messageBn,
        senderName: schoolName,
        senderRole: 'school_system',
        isOfficialSchoolMessage: true,
        showPopup: Boolean(typeCfg?.showPopup),
        popupDismissed: false,
        read: false,
        deliveryStatus: 'Sent',
        eventTime: eventTimeIso,
        serverSyncTime: serverSyncTimeIso,
        date: today,
        timeLabel,
        createdAt: serverSyncTimeIso,
      };
      userNotifs.unshift(item);
      await syncDocToFirestoreNode(deps, 'user_notifications', nId, item);
    }
    collectNodeTargetPushTokens(snap, [stuUid, parentUid], [String(student.id)]).forEach((t) => targetTokens.add(t));
  } else if (teacher) {
    const tUid = String(teacher.ownerUid || `cred_${teacher.roleType || 'teacher'}_${teacher.id}`);
    const nId = safeId(`un_${operationId}_staff`, 'un');
    const item = {
      id: nId,
      dedupeKey: `${duplicateKey}_${tUid}`,
      recipientUid: tUid,
      recipientRole: String(teacher.roleType || 'teacher'),
      category,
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
    };
    userNotifs.unshift(item);
    await syncDocToFirestoreNode(deps, 'user_notifications', nId, item);
    collectNodeTargetPushTokens(snap, [tUid, String(teacher.id)]).forEach((t) => targetTokens.add(t));
  }

  if (policy.gateNotifyAdmin || typeCfg?.notifyAdminOnTrigger) {
    const adminNotifId = safeId(`un_${operationId}_admin`, 'un');
    const adminItem = {
      id: adminNotifId,
      dedupeKey: `${duplicateKey}_school_admin_desk`,
      recipientUid: 'school_admin_desk',
      recipientRole: 'school_admin',
      studentId: student ? String(student.id) : '',
      category,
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
    };
    userNotifs.unshift(adminItem);
    await syncDocToFirestoreNode(deps, 'user_notifications', adminNotifId, adminItem);
  }

  let pushStatus = 'None';
  let nextSnap: Record<string, any> = {
    ...snap,
    userNotifications: userNotifs.slice(0, 800),
    deliveryLogs: deliveryLogs.slice(0, 500),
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
  const logItem = {
    id: logId,
    messageType: cfgKey,
    category,
    recipientUid: student ? String(student.ownerUid || student.id) : String(teacher?.id || ''),
    recipientName: personNameBn || personNameEn,
    channel: 'in_app_push',
    status: pushStatus === 'Failed' ? 'Failed' : 'Sent',
    bodyPreview: messageBn.slice(0, 200),
    eventTime: eventTimeIso,
    serverSyncTime: serverSyncTimeIso,
    createdAt: serverSyncTimeIso,
  };
  nextSnap.deliveryLogs = [logItem, ...(nextSnap.deliveryLogs || [])].slice(0, 500);
  await syncDocToFirestoreNode(deps, 'message_delivery_logs', logId, logItem);

  return { snap: nextSnap, pushStatus };
}

export function registerCentralMessengerRoutes(deps: ServerMessengerDeps): void {
  const { app, readPortalSnapshot, writePortalSnapshot } = deps;

  // 1. Bootstrap Central Messenger
  app.get('/api/central-messenger/bootstrap', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required for Central Messenger.' });
      return;
    }
    const policy = resolveSchoolPolicyNode(snap.settings);
    const aliases = new Set(getActorAliases(actor));
    const isAdmin = ADMIN_ROLES.has(actor.role) || actor.isPrimarySuperAdmin;
    if (actor.role === 'school_admin' || actor.role === 'super_admin' || actor.role === 'head_teacher') {
      aliases.add('school_admin_desk');
    }
    if (actor.role === 'head_teacher' || actor.role === 'super_admin') {
      aliases.add('head_teacher_desk');
    }

    const conversations = (snap.conversations || []).filter((c: Record<string, any>) => {
      const parts = Array.isArray(c.participantUids) ? c.participantUids : [];
      return parts.some((p: unknown) => aliases.has(String(p))) || c.createdBy === actor.uid;
    });
    const convIds = new Set(conversations.map((c: Record<string, any>) => String(c.id || '')));

    const messages = (snap.messengerMessages || []).filter(
      (m: Record<string, any>) => convIds.has(String(m.conversationId || '')) || aliases.has(String(m.senderUid || ''))
    );
    const groupMembers = (snap.groupMembers || []).filter((gm: Record<string, any>) => convIds.has(String(gm.groupId || '')));
    const classBroadcasts = (snap.classBroadcasts || []).filter((cb: Record<string, any>) => {
      if (isAdmin || cb.teacherUid === actor.uid) return true;
      const stu = (snap.students || []).find(
        (s: Record<string, any>) => aliases.has(String(s.id || '')) || aliases.has(String(s.ownerUid || ''))
      );
      if (stu && String(stu.className || '') === String(cb.className || '')) {
        if (!cb.section || String(stu.section || '') === String(cb.section || '')) return true;
      }
      return false;
    });

    const blockedUsers = (snap.blockedUsers || []).filter((b: Record<string, any>) => aliases.has(String(b.blockerUid || '')));
    const blockedSenderSet = new Set(
      blockedUsers.filter((b: Record<string, any>) => b.active !== false).map((b: Record<string, any>) => String(b.blockedUid || ''))
    );

    const userNotifications = (snap.userNotifications || []).filter((n: Record<string, any>) => {
      const matchRecipient =
        aliases.has(String(n.recipientUid || '')) ||
        (n.studentId && actor.linkedStudentIds.includes(String(n.studentId)));
      if (!matchRecipient) return false;
      const isOfficial =
        n.isOfficialSchoolMessage ||
        ['official_announcement', 'system', 'gate_in', 'gate_out', 'notice'].includes(String(n.category || ''));
      if (!isOfficial && blockedSenderSet.has(String(n.senderUid || ''))) return false;
      return true;
    });

    const userPref = (snap.notificationPreferences || []).find((p: Record<string, any>) =>
      aliases.has(String(p.uid || p.id || ''))
    ) || {
      uid: actor.uid,
      soundEnabled: true,
      soundPreset: 'default_chime',
      volume: 0.75,
      muteAll: false,
      mutedCategories: [],
    };
    const muteSettings = (snap.messageMuteSettings || []).filter((m: Record<string, any>) =>
      aliases.has(String(m.ownerUid || ''))
    );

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

    const schoolAnnouncements = isAdmin
      ? snap.schoolAnnouncements || []
      : (snap.schoolAnnouncements || []).filter((a: Record<string, any>) =>
          userNotifications.some((un: Record<string, any>) => un.announcementId === a.id)
        );

    res.json({
      ok: true,
      actor: {
        uid: actor.uid,
        role: actor.role,
        displayName: actor.displayName,
        recordId: actor.recordId,
        assignedClasses: actor.assignedClasses,
      },
      schoolPolicy: policy,
      conversations,
      messages,
      groupMembers,
      classBroadcasts,
      schoolAnnouncements,
      userNotifications,
      notificationPreference: userPref,
      blockedUsers,
      muteSettings,
      deliveryLogs: STAFF_ROLES.has(actor.role) || isAdmin ? (snap.deliveryLogs || []).slice(0, 250) : [],
      directory: buildDirectoryNode(actor, snap, policy),
      unreadCount: totalUnread,
      categoryUnreadCounts,
      syncedAt: new Date().toISOString(),
    });
  });

  // 2. Create DM or Group Conversation
  app.post('/api/central-messenger/conversation', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required for Central Messenger.' });
      return;
    }
    const policy = resolveSchoolPolicyNode(snap.settings);
    const isAdmin = ADMIN_ROLES.has(actor.role) || actor.isPrimarySuperAdmin;
    const body = (req.body || {}) as Record<string, any>;
    const type = body.type === 'group' ? 'group' : 'direct';
    const nowIso = new Date().toISOString();
    const conversations = [...(snap.conversations || [])];
    const groupMembers = [...(snap.groupMembers || [])];

    if (type === 'direct') {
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
      const convId = makeDirectConversationId(actor.uid, targetUid);
      const existing = conversations.find((c: Record<string, any>) => c.id === convId);
      if (existing) {
        res.json({ ok: true, conversation: existing });
        return;
      }
      const newConv = {
        id: convId,
        type: 'direct',
        participantUids: [actor.uid, targetUid],
        participantNames: { [actor.uid]: actor.displayName, [targetUid]: targetName },
        participantRoles: { [actor.uid]: actor.role, [targetUid]: targetRole },
        lastMessageText: '',
        lastMessageAt: nowIso,
        unreadByUid: { [actor.uid]: 0, [targetUid]: 0 },
        createdBy: actor.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      conversations.unshift(newConv);
      writePortalSnapshot({ ...snap, conversations });
      await syncDocToFirestoreNode(deps, 'conversations', convId, newConv, actor.idToken);
      res.json({ ok: true, conversation: newConv });
      return;
    }

    if (!isAdmin && !STAFF_ROLES.has(actor.role)) {
      res.status(403).json({ error: 'Only authorized staff or admins can create groups.' });
      return;
    }
    if (!isAdmin && policy.allowStaffGroupChat === false) {
      res.status(403).json({ error: 'Group messaging is disabled by School Admin.' });
      return;
    }
    const titleCheck = validateNodeTextOnlyPayload(body.title || '', null, 20);
    if (!titleCheck.ok) {
      res.status(400).json({ error: `Group name: ${titleCheck.error}` });
      return;
    }

    const memberIdsRaw = Array.isArray(body.memberUids)
      ? body.memberUids.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    const participantUids = Array.from(new Set([actor.uid, ...memberIdsRaw])).slice(0, 100);
    const groupId = safeId(`group_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'group');
    const participantNames =
      body.participantNames && typeof body.participantNames === 'object'
        ? { ...body.participantNames, [actor.uid]: actor.displayName }
        : { [actor.uid]: actor.displayName };

    const newGroup = {
      id: groupId,
      type: 'group',
      title: titleCheck.text.slice(0, 80),
      participantUids,
      adminUids: [actor.uid],
      moderatorUids: [],
      participantNames,
      lastMessageText: '',
      lastMessageAt: nowIso,
      unreadByUid: {},
      createdBy: actor.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    for (const mUid of participantUids) {
      const gmId = safeId(`${groupId}__${mUid}`, 'gm');
      const gm = {
        id: gmId,
        groupId,
        uid: mUid,
        displayName: String(participantNames[mUid] || mUid),
        role: mUid === actor.uid ? 'admin' : 'member',
        addedBy: actor.uid,
        joinedAt: nowIso,
      };
      groupMembers.unshift(gm);
      await syncDocToFirestoreNode(deps, 'group_members', gmId, gm, actor.idToken);
    }

    conversations.unshift(newGroup);
    writePortalSnapshot({ ...snap, conversations, groupMembers });
    await syncDocToFirestoreNode(deps, 'conversations', groupId, newGroup, actor.idToken);
    res.json({ ok: true, conversation: newGroup });
  });

  // 3. Group Member Add/Remove/Moderator
  app.post('/api/central-messenger/group-member', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const isAdmin = ADMIN_ROLES.has(actor.role) || actor.isPrimarySuperAdmin;
    const body = (req.body || {}) as Record<string, any>;
    const groupId = String(body.groupId || '').trim();
    const targetUid = String(body.targetUid || '').trim();
    const action = String(body.action || 'add');
    if (!groupId || !targetUid) {
      res.status(400).json({ error: 'groupId and targetUid required.' });
      return;
    }

    const conversations = [...(snap.conversations || [])];
    const gIdx = conversations.findIndex((c: Record<string, any>) => c.id === groupId && c.type === 'group');
    if (gIdx < 0) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }

    const group = { ...conversations[gIdx] };
    const adminSet = new Set(Array.isArray(group.adminUids) ? group.adminUids : [group.createdBy]);
    const modSet = new Set(Array.isArray(group.moderatorUids) ? group.moderatorUids : []);
    if (!isAdmin && !adminSet.has(actor.uid) && !modSet.has(actor.uid)) {
      res.status(403).json({ error: 'Group admin/moderator permission required.' });
      return;
    }

    const parts = new Set(Array.isArray(group.participantUids) ? group.participantUids : []);
    const pNames = { ...(group.participantNames || {}) };
    let groupMembers = [...(snap.groupMembers || [])];
    const nowIso = new Date().toISOString();

    if (action === 'remove') {
      parts.delete(targetUid);
      adminSet.delete(targetUid);
      modSet.delete(targetUid);
      groupMembers = groupMembers.filter((gm: Record<string, any>) => !(gm.groupId === groupId && gm.uid === targetUid));
    } else if (action === 'set_moderator') {
      if (!isAdmin && !adminSet.has(actor.uid)) {
        res.status(403).json({ error: 'Only group admin can promote moderators.' });
        return;
      }
      if (body.isModerator) modSet.add(targetUid);
      else modSet.delete(targetUid);
      groupMembers = groupMembers.map((gm: Record<string, any>) =>
        gm.groupId === groupId && gm.uid === targetUid ? { ...gm, role: body.isModerator ? 'moderator' : 'member' } : gm
      );
    } else {
      parts.add(targetUid);
      if (body.targetName) pNames[targetUid] = String(body.targetName).slice(0, 120);
      const gmId = safeId(`${groupId}__${targetUid}`, 'gm');
      if (!groupMembers.some((gm: Record<string, any>) => gm.groupId === groupId && gm.uid === targetUid)) {
        const gm = {
          id: gmId,
          groupId,
          uid: targetUid,
          displayName: String(body.targetName || targetUid),
          role: 'member',
          addedBy: actor.uid,
          joinedAt: nowIso,
        };
        groupMembers.unshift(gm);
        await syncDocToFirestoreNode(deps, 'group_members', gmId, gm, actor.idToken);
      }
    }

    group.participantUids = Array.from(parts);
    group.adminUids = Array.from(adminSet);
    group.moderatorUids = Array.from(modSet);
    group.participantNames = pNames;
    group.updatedAt = nowIso;
    conversations[gIdx] = group;

    writePortalSnapshot({ ...snap, conversations, groupMembers });
    await syncDocToFirestoreNode(deps, 'conversations', groupId, group, actor.idToken);
    res.json({ ok: true, group });
  });

  // 4. Send Personal / Group / Class Broadcast (TEXT-ONLY & <=200 WORDS ENFORCED)
  app.post('/api/central-messenger/send', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const body = (req.body || {}) as Record<string, any>;
    const check = validateNodeTextOnlyPayload(body.text, body, 200);
    if (!check.ok) {
      res.status(400).json({ error: check.error, wordCount: check.wordCount });
      return;
    }

    const policy = resolveSchoolPolicyNode(snap.settings);
    const aliases = new Set(getActorAliases(actor));
    const isAdmin = ADMIN_ROLES.has(actor.role) || actor.isPrimarySuperAdmin;
    if (actor.role === 'school_admin' || actor.role === 'super_admin' || actor.role === 'head_teacher') {
      aliases.add('school_admin_desk');
    }
    if (actor.role === 'head_teacher' || actor.role === 'super_admin') {
      aliases.add('head_teacher_desk');
    }
    const nowIso = new Date().toISOString();
    const clientMessageId = safeId(body.clientMessageId || `cm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, 'cm');
    const eventTime = typeof body.clientCreatedAt === 'string' && body.clientCreatedAt ? body.clientCreatedAt : nowIso;
    const messages = [...(snap.messengerMessages || [])];

    const existingDup = messages.find(
      (m: Record<string, any>) => m.clientMessageId === clientMessageId || m.id === clientMessageId
    );
    if (existingDup) {
      res.json({ ok: true, deduplicated: true, message: existingDup });
      return;
    }

    const kind = body.kind === 'class_broadcast' ? 'class_broadcast' : body.kind === 'group' ? 'group' : 'direct';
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
      if (!isAdmin && actor.assignedClasses.length > 0 && !actor.assignedClasses.includes(className)) {
        res.status(403).json({ error: `Permission denied: you are not assigned to ${className}.` });
        return;
      }

      const matchingStudents = (snap.students || []).filter(
        (s: Record<string, any>) =>
          s.status !== 'Transferred' &&
          s.status !== 'Archived' &&
          String(s.className || '') === className &&
          (!section || String(s.section || '') === section)
      );
      if (matchingStudents.length === 0) {
        res.status(400).json({ error: 'No active students found in the selected class/section.' });
        return;
      }

      const bcId = safeId(`bc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'bc');
      const recipientUids: { uid: string; role: string; studentId: string }[] = [];
      const tokenSet = new Set<string>();

      for (const stu of matchingStudents) {
        recipientUids.push({
          uid: String(stu.ownerUid || `cred_student_${stu.id}`),
          role: 'student',
          studentId: String(stu.id),
        });
        if (includeParents && (stu.parentUid || stu.guardianName)) {
          recipientUids.push({
            uid: String(stu.parentUid || `cred_parent_parent_${stu.id}`),
            role: 'parent',
            studentId: String(stu.id),
          });
        }
      }

      const broadcastRec = {
        id: bcId,
        teacherUid: actor.uid,
        teacherName: actor.displayName,
        className,
        section,
        includeParents,
        recipientCount: recipientUids.length,
        text: check.text,
        wordCount: check.wordCount,
        clientMessageId,
        eventTime,
        serverSyncTime: nowIso,
        createdAt: nowIso,
      };
      classBroadcasts.unshift(broadcastRec);
      await syncDocToFirestoreNode(deps, 'class_broadcasts', bcId, broadcastRec, actor.idToken);

      for (const r of recipientUids) {
        const unId = safeId(`un_${bcId}_${r.uid}`, 'un');
        const unItem = {
          id: unId,
          broadcastId: bcId,
          recipientUid: r.uid,
          recipientRole: r.role,
          studentId: r.studentId,
          category: 'class_broadcast',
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
          eventTime,
          serverSyncTime: nowIso,
          createdAt: nowIso,
        };
        userNotifs.unshift(unItem);
        await syncDocToFirestoreNode(deps, 'user_notifications', unId, unItem, actor.idToken);

        const prefState = resolveNotificationTargetsMuteAndPushNode(snap, r.uid, actor.uid, 'class_broadcast');
        if (!prefState.suppressPush) {
          collectNodeTargetPushTokens(snap, [r.uid], [r.studentId]).forEach((t) => tokenSet.add(t));
        }
      }

      let pushStatus = 'None';
      let workingSnap: Record<string, any> = { ...snap, classBroadcasts, userNotifications: userNotifs.slice(0, 800) };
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
      const dlog = {
        id: dlogId,
        messageType: 'class_broadcast',
        category: 'class_broadcast',
        recipientName: `${className}${section ? ` (${section})` : ''} — ${recipientUids.length} recipients`,
        channel: 'in_app_push',
        status: pushStatus === 'Failed' ? 'Failed' : 'Sent',
        bodyPreview: check.text.slice(0, 200),
        eventTime,
        serverSyncTime: nowIso,
        createdAt: nowIso,
      };
      deliveryLogs.unshift(dlog);
      await syncDocToFirestoreNode(deps, 'message_delivery_logs', dlogId, dlog, actor.idToken);
      writePortalSnapshot({ ...workingSnap, deliveryLogs: deliveryLogs.slice(0, 500) });

      res.json({ ok: true, broadcast: broadcastRec, recipientCount: recipientUids.length, pushStatus });
      return;
    }

    const conversationId = String(body.conversationId || '').trim();
    if (!conversationId) {
      res.status(400).json({ error: 'conversationId required.' });
      return;
    }
    const convIdx = conversations.findIndex((c: Record<string, any>) => c.id === conversationId);
    if (convIdx < 0) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    const conv = { ...conversations[convIdx] };
    const participants: string[] = Array.isArray(conv.participantUids) ? conv.participantUids.map((x: unknown) => String(x)) : [];

    if (!participants.some((p) => aliases.has(p)) && !isAdmin) {
      res.status(403).json({ error: 'You are not a member of this conversation.' });
      return;
    }

    const otherRecipients = participants.filter((p) => !aliases.has(p));
    if (conv.type === 'direct') {
      const blocks = Array.isArray(snap.blockedUsers) ? snap.blockedUsers : [];
      for (const peerUid of otherRecipients) {
        const blk = blocks.find(
          (b: Record<string, any>) =>
            b.active !== false &&
            ((b.blockerUid === actor.uid && b.blockedUid === peerUid) ||
              (b.blockerUid === peerUid && b.blockedUid === actor.uid))
        );
        if (blk) {
          res.status(403).json({
            error:
              blk.blockerUid === actor.uid
                ? 'You have blocked this user. Unblock them to send personal messages.'
                : 'Cannot send message because this recipient has blocked personal messages.',
          });
          return;
        }
      }
    }

    const msgId = clientMessageId;
    const msgObj = {
      id: msgId,
      clientMessageId,
      conversationId,
      category: conv.type === 'group' ? 'group' : 'personal',
      senderUid: actor.uid,
      senderName: actor.displayName,
      senderRole: actor.role,
      text: check.text,
      wordCount: check.wordCount,
      contentType: 'text',
      readByUids: [actor.uid],
      eventTime,
      serverSyncTime: nowIso,
      createdAt: eventTime,
    };
    messages.push(msgObj);
    await syncDocToFirestoreNode(deps, 'messenger_messages', msgId, msgObj, actor.idToken);

    const unreadByUid = { ...(conv.unreadByUid || {}) };
    const tokenSet = new Set<string>();
    for (const rUid of otherRecipients) {
      unreadByUid[rUid] = Number(unreadByUid[rUid] || 0) + 1;
      const prefState = resolveNotificationTargetsMuteAndPushNode(snap, rUid, actor.uid, msgObj.category, conversationId);
      if (!prefState.blocked && !prefState.suppressPush) {
        collectNodeTargetPushTokens(snap, [rUid]).forEach((t) => tokenSet.add(t));
      }
    }

    conv.lastMessageText = check.text.slice(0, 160);
    conv.lastMessageAt = nowIso;
    conv.lastSenderUid = actor.uid;
    conv.unreadByUid = unreadByUid;
    conv.updatedAt = nowIso;
    conversations[convIdx] = conv;
    await syncDocToFirestoreNode(deps, 'conversations', conversationId, conv, actor.idToken);

    let workingSnap: Record<string, any> = {
      ...snap,
      conversations,
      messengerMessages: messages.slice(-1500),
    };
    let pushStatus = 'None';
    if (tokenSet.size > 0 && snap.settings?.pushEnabled !== false) {
      const pushRes = await dispatchNodePushDetailed(deps, Array.from(tokenSet), {
        title: conv.type === 'group' ? `${conv.title} — ${actor.displayName}` : actor.displayName,
        bodyText: check.text,
        url: `/?openMessenger=1&conversationId=${encodeURIComponent(conversationId)}&category=${msgObj.category}`,
        data: { conversationId, category: msgObj.category, messageId: msgId },
      });
      pushStatus = pushRes.status;
      if (pushRes.invalidTokens.length > 0) workingSnap = pruneNodeTokensFromSnap(workingSnap, pushRes.invalidTokens);
    }

    writePortalSnapshot(workingSnap);
    res.json({ ok: true, message: msgObj, conversation: conv, pushStatus });
  });

  // 5. Official School Announcement Preview & Send (Admin Only, Backend Forces School Name)
  const handleAnnouncement = async (req: Request, res: Response, isPreview: boolean) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const isAdmin = ADMIN_ROLES.has(actor.role) || actor.isPrimarySuperAdmin;
    if (!isAdmin) {
      res.status(403).json({ error: 'Only School Admin or Super Admin can send Official School Announcements.' });
      return;
    }
    const body = (req.body || {}) as Record<string, any>;
    const audience = String(body.audience || 'all_students');
    const targetClass = String(body.targetClass || '').trim();
    const targetSection = String(body.targetSection || '').trim();
    const selectedIds = Array.isArray(body.selectedIds)
      ? new Set(body.selectedIds.map((x: unknown) => String(x || '').trim()))
      : new Set<string>();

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
        if (audience === 'specific_class' && String(s.className || '') !== targetClass) continue;
        if (audience === 'specific_section' && (String(s.className || '') !== targetClass || String(s.section || '') !== targetSection)) continue;
        if (audience === 'selected_students' && !selectedIds.has(String(s.id || ''))) continue;
        addRec(String(s.ownerUid || `cred_student_${s.id}`), 'student', String(s.nameBn || s.nameEn || 'Student'), String(s.id || ''));
      }
    } else if (audience === 'all_parents' || audience === 'selected_parents') {
      for (const s of snap.students || []) {
        if (s.status === 'Transferred' || s.status === 'Archived') continue;
        if (targetClass && String(s.className || '') !== targetClass) continue;
        if (targetSection && String(s.section || '') !== targetSection) continue;
        if (audience === 'selected_parents' && !selectedIds.has(String(s.id || '')) && !selectedIds.has(`parent_${s.id}`)) continue;
        addRec(String(s.parentUid || `cred_parent_parent_${s.id}`), 'parent', String(s.guardianName || s.nameBn || 'Guardian'), String(s.id || ''));
      }
    } else if (audience === 'all_teachers' || audience === 'all_staff') {
      for (const t of snap.teachers || []) {
        const rt = String(t.roleType || 'teacher');
        if (rt === 'parent' || rt === 'scanner') continue;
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
      res.status(400).json({ error: 'No recipients matched the selected audience.' });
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

    const annDoc = {
      id: annId,
      senderSchoolNameBn: officialSchoolNameBn,
      senderSchoolNameEn: officialSchoolNameEn,
      createdByUid: actor.uid,
      audience,
      targetClass,
      targetSection,
      recipientCount: recipients.length,
      titleBn: titleCheck.text,
      titleEn: enTitleRes.ok ? enTitleRes.text : titleCheck.text,
      bodyBn: bodyCheck.text,
      bodyEn: enBodyRes.ok ? enBodyRes.text : bodyCheck.text,
      wordCount: bodyCheck.wordCount,
      sendPush,
      showPopup,
      createdAt: nowIso,
    };

    const announcements = [annDoc, ...(snap.schoolAnnouncements || [])].slice(0, 200);
    const userNotifs = [...(snap.userNotifications || [])];
    const tokenSet = new Set<string>();

    for (const r of recipients) {
      const unId = safeId(`un_${annId}_${r.uid}`, 'un');
      const item = {
        id: unId,
        announcementId: annId,
        recipientUid: r.uid,
        recipientRole: r.role,
        studentId: r.studentId || '',
        category: 'official_announcement',
        titleBn: annDoc.titleBn,
        titleEn: annDoc.titleEn,
        bodyBn: annDoc.bodyBn,
        bodyEn: annDoc.bodyEn,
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
      };
      userNotifs.unshift(item);
      await syncDocToFirestoreNode(deps, 'user_notifications', unId, item, actor.idToken);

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
      userNotifications: userNotifs.slice(0, 800),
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
    const dlog = {
      id: dlogId,
      messageType: 'official_announcement',
      category: 'official_announcement',
      recipientName: `${audience} (${recipients.length} users)`,
      channel: 'in_app_push',
      status: pushStatus === 'Failed' ? 'Failed' : 'Sent',
      bodyPreview: annDoc.bodyBn.slice(0, 200),
      eventTime: nowIso,
      serverSyncTime: nowIso,
      createdAt: nowIso,
    };
    const deliveryLogs = [dlog, ...(snap.deliveryLogs || [])].slice(0, 500);
    await syncDocToFirestoreNode(deps, 'school_announcements', annId, annDoc, actor.idToken);
    await syncDocToFirestoreNode(deps, 'message_delivery_logs', dlogId, dlog, actor.idToken);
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
    if (ADMIN_ROLES.has(actor.role) || actor.isPrimarySuperAdmin) aliases.add('school_admin_desk');

    const body = (req.body || {}) as Record<string, any>;
    const nowIso = new Date().toISOString();
    const convId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    const notifIds = Array.isArray(body.notificationIds)
      ? new Set(body.notificationIds.map((x: unknown) => String(x)))
      : null;
    const dismissPopupOnly = Boolean(body.dismissPopupOnly);

    const conversations = [...(snap.conversations || [])];
    if (convId) {
      const idx = conversations.findIndex((c: Record<string, any>) => c.id === convId);
      if (idx >= 0) {
        const c = { ...conversations[idx] };
        const uMap = { ...(c.unreadByUid || {}) };
        for (const alias of aliases) uMap[alias] = 0;
        c.unreadByUid = uMap;
        c.updatedAt = nowIso;
        conversations[idx] = c;
        await syncDocToFirestoreNode(deps, 'conversations', convId, c, actor.idToken);
      }
    }

    const userNotifs = (snap.userNotifications || []).map((n: Record<string, any>) => {
      const mine =
        aliases.has(String(n.recipientUid || '')) ||
        (n.studentId && actor.linkedStudentIds.includes(String(n.studentId)));
      if (!mine) return n;
      if (notifIds && !notifIds.has(String(n.id || ''))) return n;
      if (!convId && !notifIds && body.markAll !== true) return n;
      return {
        ...n,
        popupDismissed: true,
        ...(dismissPopupOnly ? {} : { read: true, readAt: n.readAt || nowIso }),
      };
    });

    writePortalSnapshot({ ...snap, conversations, userNotifications: userNotifs });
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
    if (targetUid === 'school_admin_desk' || targetUid === 'head_teacher_desk' || targetUid === 'school_system') {
      res.status(400).json({ error: 'Official School Admin, Head Teacher & System Alerts cannot be blocked.' });
      return;
    }
    const nowIso = new Date().toISOString();
    let blockedUsers = [...(snap.blockedUsers || [])];
    const blockId = safeId(`blk_${actor.uid}__${targetUid}`, 'blk');

    if (unblock) {
      blockedUsers = blockedUsers.filter((b: Record<string, any>) => !(b.blockerUid === actor.uid && b.blockedUid === targetUid));
      try {
        const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '');
        if (fsAuth) await fsDeleteDoc(fsAuth, 'blocked_users', blockId);
      } catch {
        // non-fatal
      }
    } else {
      const rec = {
        id: blockId,
        blockerUid: actor.uid,
        blockedUid: targetUid,
        blockedName: String(body.targetName || targetUid).slice(0, 120),
        blockedRole: String(body.targetRole || ''),
        active: true,
        createdAt: nowIso,
      };
      blockedUsers = [rec, ...blockedUsers.filter((b: Record<string, any>) => !(b.blockerUid === actor.uid && b.blockedUid === targetUid))];
      await syncDocToFirestoreNode(deps, 'blocked_users', blockId, rec, actor.idToken);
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
    const body = (req.body || {}) as Record<string, any>;
    const nowIso = new Date().toISOString();
    const prefs = [...(snap.notificationPreferences || [])];
    const existingPref = prefs.find((p: Record<string, any>) => p.uid === actor.uid || p.id === actor.uid) || {};
    const prefDoc = {
      id: actor.uid,
      uid: actor.uid,
      soundEnabled: body.soundEnabled !== undefined ? Boolean(body.soundEnabled) : (existingPref.soundEnabled ?? true),
      soundPreset: ['default_chime', 'soft_ping', 'school_bell', 'gentle_drop', 'urgent_alert'].includes(String(body.soundPreset))
        ? String(body.soundPreset)
        : (existingPref.soundPreset || 'default_chime'),
      volume: Math.max(0, Math.min(1, Number(body.volume ?? existingPref.volume ?? 0.75))),
      muteAll: body.muteAll !== undefined ? Boolean(body.muteAll) : Boolean(existingPref.muteAll),
      mutedCategories: Array.isArray(body.mutedCategories)
        ? body.mutedCategories.map((c: unknown) => String(c)).slice(0, 30)
        : (Array.isArray(existingPref.mutedCategories) ? existingPref.mutedCategories : []),
      themeMode: ['auto', 'light', 'dark'].includes(String(body.themeMode)) ? String(body.themeMode) : (existingPref.themeMode || 'auto'),
      themeColor: ['emerald', 'blue', 'indigo', 'teal', 'rose'].includes(String(body.themeColor)) ? String(body.themeColor) : (existingPref.themeColor || 'emerald'),
      enterToSend: body.enterToSend !== undefined ? Boolean(body.enterToSend) : (existingPref.enterToSend ?? false),
      fontSize: ['sm', 'md', 'lg'].includes(String(body.fontSize)) ? String(body.fontSize) : (existingPref.fontSize || 'md'),
      showPopups: body.showPopups !== undefined ? Boolean(body.showPopups) : (existingPref.showPopups ?? true),
      updatedAt: nowIso,
    };
    const pIdx = prefs.findIndex((p: Record<string, any>) => p.uid === actor.uid || p.id === actor.uid);
    if (pIdx >= 0) prefs[pIdx] = prefDoc;
    else prefs.unshift(prefDoc);
    await syncDocToFirestoreNode(deps, 'notification_preferences', safeId(actor.uid), prefDoc, actor.idToken);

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
          try {
            const fsAuth = await resolveFirestoreAuth(deps.buildNodeRuntimeEnv(), actor.idToken || '');
            if (fsAuth) await fsDeleteDoc(fsAuth, 'message_mute_settings', mId);
          } catch {
            // non-fatal
          }
        } else {
          const durationMinutes = Number(mt.durationMinutes || 0);
          const mutedUntil = durationMinutes > 0 ? new Date(Date.now() + durationMinutes * 60_000).toISOString() : '';
          const mDoc = {
            id: mId,
            ownerUid: actor.uid,
            targetType,
            targetId,
            targetLabel: String(mt.targetLabel || targetId).slice(0, 120),
            soundEnabled: false,
            mutePush: Boolean(mt.mutePush),
            mutedUntil,
            updatedAt: nowIso,
          };
          muteSettings = [mDoc, ...muteSettings.filter((m: Record<string, any>) => m.id !== mId)];
          await syncDocToFirestoreNode(deps, 'message_mute_settings', mId, mDoc, actor.idToken);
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
    const isAdmin = ADMIN_ROLES.has(actor.role) || actor.isPrimarySuperAdmin;
    if (!isAdmin && !actor.perms.has('settings_manage')) {
      res.status(403).json({ error: 'Admin permission required.' });
      return;
    }
    const body = (req.body || {}) as Record<string, any>;
    const logId = String(body.logId || '').trim();
    const logs = [...(snap.deliveryLogs || [])];
    const idx = logs.findIndex((l: Record<string, any>) => l.id === logId);
    if (idx < 0) {
      res.status(404).json({ error: 'Delivery log item not found.' });
      return;
    }
    const log = logs[idx];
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
    logs[idx] = { ...log, status, retriedAt: new Date().toISOString() };
    await syncDocToFirestoreNode(deps, 'message_delivery_logs', logId, logs[idx], actor.idToken);
    writePortalSnapshot({ ...workingSnap, deliveryLogs: logs });
    res.json({ ok: true, log: logs[idx] });
  });

  // 10. Gate In/Out Alert (Online or Offline Sync)
  app.post('/api/central-messenger/gate-alert', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const isAdmin = ADMIN_ROLES.has(actor.role) || actor.isPrimarySuperAdmin;
    if (!isAdmin && !STAFF_ROLES.has(actor.role) && actor.role !== 'scanner') {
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

  // 11. Trigger Alert (Honor Admin Settings on Server)
  app.post('/api/central-messenger/trigger-alert', async (req: Request, res: Response) => {
    const snap = readPortalSnapshot();
    const actor = await resolveMessengerActorNode(req, deps, snap);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const isAdmin = ADMIN_ROLES.has(actor.role) || actor.isPrimarySuperAdmin;
    if (!isAdmin && !STAFF_ROLES.has(actor.role)) {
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
    if (userNotifs.some((n: Record<string, any>) => n.dedupeKey === eventKey)) {
      res.json({ ok: true, deduplicated: true });
      return;
    }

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
        recipients.push({ uid: String(student.parentUid || `cred_parent_parent_${student.id}`), role: 'parent', studentId: String(student.id) });
      }
    } else if (body.targetUid) {
      recipients.push({ uid: String(body.targetUid), role: String(body.targetRole || 'student'), studentId: '' });
    }

    if (typeCfg?.notifyAdminOnTrigger || targetRoles.includes('school_admin')) {
      recipients.push({ uid: 'school_admin_desk', role: 'school_admin', studentId });
    }

    const tokenSet = new Set<string>();
    const wantPush = (typeCfg ? typeCfg.pushEnabled !== false : true) && snap.settings?.pushEnabled !== false && body.pushEnabled !== false;
    const showPopup = Boolean(typeCfg?.showPopup || body.showPopup);

    for (const r of recipients) {
      const unId = safeId(`un_${eventKey}_${r.uid}`, 'un');
      const item = {
        id: unId,
        dedupeKey: `${eventKey}_${r.uid}`,
        recipientUid: r.uid,
        recipientRole: r.role,
        studentId: r.studentId || '',
        category,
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
      };
      userNotifs.unshift(item);
      await syncDocToFirestoreNode(deps, 'user_notifications', unId, item, actor.idToken);
      if (wantPush) {
        const prefState = resolveNotificationTargetsMuteAndPushNode(snap, r.uid, 'school_system', category);
        if (!prefState.suppressPush) {
          collectNodeTargetPushTokens(snap, [r.uid], r.studentId ? [r.studentId] : []).forEach((t) => tokenSet.add(t));
        }
      }
    }

    let pushStatus = 'None';
    let workingSnap: Record<string, any> = { ...snap, userNotifications: userNotifs.slice(0, 800) };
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
    const dlog = {
      id: dlogId,
      messageType,
      category,
      recipientUid: recipients[0]?.uid || '',
      recipientName: String(student?.nameBn || student?.nameEn || body.recipientName || messageType),
      channel: 'in_app_push',
      status: pushStatus === 'Failed' ? 'Failed' : 'Sent',
      bodyPreview: msgCheck.text.slice(0, 200),
      eventTime: nowIso,
      serverSyncTime: nowIso,
      createdAt: nowIso,
    };
    const deliveryLogs = [dlog, ...(snap.deliveryLogs || [])].slice(0, 500);
    await syncDocToFirestoreNode(deps, 'message_delivery_logs', dlogId, dlog, actor.idToken);
    writePortalSnapshot({ ...workingSnap, deliveryLogs });

    res.json({ ok: true, recipientsCount: recipients.length, pushStatus });
  });
}
