// Shared Firestore Document-Based Store, Schema Normalizers, RBAC & Migration Helpers
// Pure Web-Standard ES module (compatible with Cloudflare Pages Functions & Node.js 20+)

import {
  fsCommitWrites,
  fsDeleteDoc,
  fsGetDoc,
  fsListCollection,
  fsRunQuery,
  fsSetDoc,
} from './messengerCore.js';

export const SCHOOL_ADMIN_DESK = 'school_admin_desk';
export const HEAD_TEACHER_DESK = 'head_teacher_desk';

export const VALID_PREF_PRESETS = new Set([
  'default_chime',
  'soft_ping',
  'school_bell',
  'gentle_drop',
  'urgent_alert',
]);

export const VALID_THEME_MODES = new Set(['auto', 'light', 'dark']);
export const VALID_THEME_COLORS = new Set(['emerald', 'blue', 'indigo', 'teal', 'rose']);
export const VALID_FONT_SIZES = new Set(['sm', 'md', 'lg']);

export const VALID_ANNOUNCEMENT_AUDIENCES = new Set([
  'all_students',
  'all_parents',
  'all_teachers',
  'all_staff',
  'specific_class',
  'specific_section',
  'selected_students',
  'selected_parents',
]);

export function toFirestoreSafeId(raw, fallbackPrefix = 'id') {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
  return clean || `${fallbackPrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function sanitizePlainText(raw = '', maxLen = 3000) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/<\/?[a-zA-Z!/][^>]*>/g, '')
    .trim()
    .slice(0, maxLen);
}

export function toValidIsoDate(raw, fallbackIso = new Date().toISOString()) {
  const str = String(raw || '').trim();
  if (!str) return fallbackIso;
  const ms = Date.parse(str);
  if (Number.isFinite(ms)) return new Date(ms).toISOString();
  return str.slice(0, 40);
}

export function normalizePrefVolume(raw) {
  if (raw === undefined || raw === null || raw === '') return 75;
  const num = Number(raw);
  if (!Number.isFinite(num)) return 75;
  const scaled = num > 0 && num <= 1 ? Math.round(num * 100) : Math.round(num);
  return Math.max(0, Math.min(100, scaled));
}

export function deriveDeskScope(participantUids = []) {
  const list = Array.isArray(participantUids) ? participantUids.map((u) => String(u || '')) : [];
  const hasAdmin = list.includes(SCHOOL_ADMIN_DESK);
  const hasHead = list.includes(HEAD_TEACHER_DESK);
  if (hasAdmin && !hasHead) return SCHOOL_ADMIN_DESK;
  if (hasHead && !hasAdmin) return HEAD_TEACHER_DESK;
  return '';
}

export function isSchoolAdminActor(actor) {
  if (!actor) return false;
  const role = String(actor.role || '');
  return role === 'school_admin' || role === 'super_admin' || Boolean(actor.isPrimarySuperAdmin);
}

export function isHeadTeacherActor(actor) {
  if (!actor) return false;
  return String(actor.role || '') === 'head_teacher' && !actor.isPrimarySuperAdmin;
}

export function getActorDeskAliases(actor) {
  const set = new Set();
  if (!actor) return [];
  if (actor.uid) set.add(String(actor.uid));
  if (actor.recordId) set.add(String(actor.recordId));
  if (actor.userId) set.add(String(actor.userId));
  if (Array.isArray(actor.linkedStudentIds)) {
    for (const sid of actor.linkedStudentIds) {
      if (sid) set.add(String(sid));
    }
  }
  // Strict Inbox Isolation: School Admin/Super Admin ONLY sees school_admin_desk;
  // Head Teacher ONLY sees head_teacher_desk. Never cross-wire!
  if (isSchoolAdminActor(actor)) {
    set.add(SCHOOL_ADMIN_DESK);
  } else if (isHeadTeacherActor(actor)) {
    set.add(HEAD_TEACHER_DESK);
  }
  return Array.from(set);
}

export function canActorAccessConversation(conv, actor) {
  if (!conv || !actor) return false;
  const aliases = new Set(getActorDeskAliases(actor));
  const participants = Array.isArray(conv.participantUids) ? conv.participantUids.map(String) : [];

  if (conv.deskScope === SCHOOL_ADMIN_DESK && !isSchoolAdminActor(actor) && !participants.includes(String(actor.uid || ''))) {
    return false;
  }
  if (conv.deskScope === HEAD_TEACHER_DESK && !isHeadTeacherActor(actor) && !participants.includes(String(actor.uid || ''))) {
    return false;
  }
  for (const p of participants) {
    if (aliases.has(p)) return true;
  }
  if (String(conv.createdBy || '') && aliases.has(String(conv.createdBy))) {
    return true;
  }
  return false;
}

export function canActorAccessNotification(notif, actor) {
  if (!notif || !actor) return false;
  const rec = String(notif.recipientUid || '');
  if (!rec) return false;
  if (rec === SCHOOL_ADMIN_DESK) return isSchoolAdminActor(actor);
  if (rec === HEAD_TEACHER_DESK) return isHeadTeacherActor(actor);
  const aliases = new Set(getActorDeskAliases(actor));
  return aliases.has(rec);
}

export function isAutomaticInboxCategory(category = '') {
  const cat = String(category || '').trim().toLowerCase();
  if (!cat) return true;
  return cat !== 'personal' && cat !== 'group' && cat !== 'chat';
}

export function canCreateGroupChatCf(role, policy = {}) {
  const r = String(role || '');
  if (r === 'super_admin' || r === 'school_admin' || r === 'head_teacher') return true;
  if (r === 'teacher' || r === 'staff' || r === 'accountant' || r === 'receptionist') {
    return policy?.allowStaffGroupChat !== false;
  }
  if (r === 'student') {
    return policy?.allowStudentClassGroup === true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1:1 Firestore Schema Sanitizers (Exact Blueprint / Security Rules Parity)
// ---------------------------------------------------------------------------

export function toConversationDoc(c = {}) {
  const nowIso = new Date().toISOString();
  const type = c.type === 'group' || c.type === 'class_broadcast' ? c.type : 'direct';
  const participantUids = Array.from(
    new Set(
      (Array.isArray(c.participantUids) ? c.participantUids : [])
        .map((u) => toFirestoreSafeId(u, 'u'))
        .filter(Boolean)
    )
  ).slice(0, 100);
  if (participantUids.length === 0) {
    participantUids.push(toFirestoreSafeId(c.createdBy || 'system', 'u'));
  }

  const cleanNames = {};
  if (c.participantNames && typeof c.participantNames === 'object') {
    for (const [k, v] of Object.entries(c.participantNames).slice(0, 100)) {
      if (k) cleanNames[String(k)] = sanitizePlainText(String(v || k), 160) || String(k);
    }
  }
  const cleanRoles = {};
  if (c.participantRoles && typeof c.participantRoles === 'object') {
    for (const [k, v] of Object.entries(c.participantRoles).slice(0, 100)) {
      if (k) cleanRoles[String(k)] = String(v || 'user').slice(0, 60);
    }
  }
  const cleanUnread = {};
  if (c.unreadByUid && typeof c.unreadByUid === 'object') {
    for (const [k, v] of Object.entries(c.unreadByUid).slice(0, 100)) {
      if (k) cleanUnread[String(k)] = Math.max(0, Number(v) || 0);
    }
  }

  const fallbackTitle =
    type === 'class_broadcast'
      ? `Class ${String(c.className || '').trim() || 'Broadcast'}`
      : Object.values(cleanNames).filter(Boolean).slice(0, 2).join(' & ') || 'Direct Chat';
  const title = sanitizePlainText(c.title || fallbackTitle, 160) || 'Conversation';
  const deskScope = deriveDeskScope(participantUids);
  const createdAt = toValidIsoDate(c.createdAt, nowIso);
  const updatedAt = toValidIsoDate(c.updatedAt || c.lastMessageAt, createdAt);
  const serverSyncTime = toValidIsoDate(c.serverSyncTime || updatedAt, updatedAt);

  const out = {
    type,
    title,
    participantUids,
    participantNames: cleanNames,
    participantRoles: cleanRoles,
    unreadByUid: cleanUnread,
    version: Math.max(1, Number(c.version) || 1),
    serverSyncTime,
    createdBy: toFirestoreSafeId(c.createdBy || participantUids[0], 'u'),
    createdAt,
    updatedAt,
  };
  if (deskScope) out.deskScope = deskScope;
  if (Array.isArray(c.adminUids) && c.adminUids.length > 0) {
    out.adminUids = Array.from(new Set(c.adminUids.map((u) => toFirestoreSafeId(u, 'u')))).slice(0, 30);
  }
  if (c.className) out.className = String(c.className).trim().slice(0, 40);
  if (c.section) out.section = String(c.section).trim().slice(0, 40);
  if (c.includeParentsCopy !== undefined) out.includeParentsCopy = Boolean(c.includeParentsCopy);
  if (c.lastMessageText) out.lastMessageText = sanitizePlainText(c.lastMessageText, 300);
  if (c.lastMessageAt) out.lastMessageAt = toValidIsoDate(c.lastMessageAt, updatedAt);
  if (c.lastSenderUid) out.lastSenderUid = toFirestoreSafeId(c.lastSenderUid, 'u');
  if (c.lastSenderName) out.lastSenderName = sanitizePlainText(c.lastSenderName, 160);
  return out;
}

export function toGroupMemberDoc(g = {}) {
  const nowIso = new Date().toISOString();
  const convId = toFirestoreSafeId(g.conversationId || g.groupId, 'grp');
  const uid = toFirestoreSafeId(g.uid, 'u');
  const joinedAt = toValidIsoDate(g.joinedAt || g.createdAt, nowIso);
  const out = {
    conversationId: convId,
    groupId: convId,
    uid,
    name: sanitizePlainText(g.name || 'Member', 160) || 'Member',
    role: String(g.role || 'teacher').slice(0, 60),
    groupRole: g.groupRole === 'admin' ? 'admin' : 'member',
    addedBy: toFirestoreSafeId(g.addedBy || uid, 'u'),
    joinedAt,
    serverSyncTime: toValidIsoDate(g.serverSyncTime || joinedAt, joinedAt),
  };
  return out;
}

export function toMessageDoc(m = {}) {
  const nowIso = new Date().toISOString();
  const text = sanitizePlainText(m.text || m.body || 'Message', 3000) || 'Message';
  const wordCount = Math.max(1, Math.min(200, Number(m.wordCount) || text.split(/\s+/).filter(Boolean).length || 1));
  const conversationType =
    m.conversationType === 'group' || m.conversationType === 'class_broadcast'
      ? m.conversationType
      : 'direct';
  const createdAt = toValidIsoDate(m.createdAt || m.eventTime, nowIso);
  const eventTime = toValidIsoDate(m.eventTime || createdAt, createdAt);
  const serverSyncTime = toValidIsoDate(m.serverSyncTime || createdAt, createdAt);
  const senderUid = toFirestoreSafeId(m.senderUid, 'u');
  const readByUids = Array.from(
    new Set((Array.isArray(m.readByUids) ? m.readByUids : [senderUid]).map((u) => toFirestoreSafeId(u, 'u')))
  ).slice(0, 100);
  const deliveredToUids = Array.from(
    new Set(
      (Array.isArray(m.deliveredToUids) && m.deliveredToUids.length > 0 ? m.deliveredToUids : [senderUid]).map((u) =>
        toFirestoreSafeId(u, 'u')
      )
    )
  ).slice(0, 100);

  const hasRecipientRead = Boolean(m.read) || readByUids.some((u) => u && u !== senderUid);
  const hasRecipientDelivered = deliveredToUids.some((u) => u && u !== senderUid);
  let deliveryStatus = 'sent';
  if (m.deliveryStatus === 'pending' && !hasRecipientRead && !hasRecipientDelivered) {
    deliveryStatus = 'pending';
  } else if (hasRecipientRead || m.deliveryStatus === 'seen') {
    deliveryStatus = 'seen';
  } else if (hasRecipientDelivered || m.deliveryStatus === 'delivered') {
    deliveryStatus = 'delivered';
  } else if (m.deliveryStatus === 'sent') {
    deliveryStatus = 'sent';
  }

  const out = {
    conversationId: toFirestoreSafeId(m.conversationId, 'conv'),
    conversationType,
    senderUid,
    senderName: sanitizePlainText(m.senderName || 'User', 160) || 'User',
    senderRole: String(m.senderRole || 'student').slice(0, 60),
    text,
    wordCount,
    deliveryStatus,
    deliveredToUids,
    readByUids,
    read: Boolean(m.read || hasRecipientRead),
    eventTime,
    serverSyncTime,
    createdAt,
  };
  if (m.deliveredAt) out.deliveredAt = toValidIsoDate(m.deliveredAt, serverSyncTime);
  if (m.readAtByUid && typeof m.readAtByUid === 'object') {
    const cleanReadAt = {};
    for (const [rk, rv] of Object.entries(m.readAtByUid).slice(0, 100)) {
      if (rk && rv) cleanReadAt[toFirestoreSafeId(rk, 'u')] = toValidIsoDate(rv, nowIso);
    }
    if (Object.keys(cleanReadAt).length > 0) out.readAtByUid = cleanReadAt;
  }
  if (m.clientMessageId) out.clientMessageId = toFirestoreSafeId(m.clientMessageId, 'cmsg');
  if (m.category) out.category = String(m.category).slice(0, 40);
  if (m.clientCreatedAt) out.clientCreatedAt = toValidIsoDate(m.clientCreatedAt, eventTime);
  return out;
}

export function toClassBroadcastDoc(b = {}) {
  const nowIso = new Date().toISOString();
  const text = sanitizePlainText(b.text || 'Broadcast', 3000) || 'Broadcast';
  const wordCount = Math.max(1, Math.min(200, Number(b.wordCount) || text.split(/\s+/).filter(Boolean).length || 1));
  const recipientUids = Array.from(
    new Set((Array.isArray(b.recipientUids) ? b.recipientUids : []).map((u) => toFirestoreSafeId(u, 'u')))
  ).slice(0, 500);
  const recipientCount = Math.max(0, Number.isFinite(Number(b.recipientCount)) ? Number(b.recipientCount) : recipientUids.length);
  const createdAt = toValidIsoDate(b.createdAt || b.eventTime, nowIso);

  const out = {
    conversationId: toFirestoreSafeId(b.conversationId, 'conv'),
    className: String(b.className || 'Class').trim().slice(0, 40) || 'Class',
    senderUid: toFirestoreSafeId(b.senderUid || b.teacherUid, 'u'),
    senderName: sanitizePlainText(b.senderName || b.teacherName || 'Teacher', 160) || 'Teacher',
    senderRole: String(b.senderRole || 'teacher').slice(0, 60),
    text,
    wordCount,
    includeParentsCopy: Boolean(b.includeParentsCopy !== undefined ? b.includeParentsCopy : b.includeParents),
    recipientCount,
    recipientUids,
    eventTime: toValidIsoDate(b.eventTime || createdAt, createdAt),
    serverSyncTime: toValidIsoDate(b.serverSyncTime || createdAt, createdAt),
    createdAt,
  };
  if (b.clientMessageId) out.clientMessageId = toFirestoreSafeId(b.clientMessageId, 'cmsg');
  if (b.section) out.section = String(b.section).trim().slice(0, 40);
  return out;
}

export function toSchoolAnnouncementDoc(a = {}) {
  const nowIso = new Date().toISOString();
  const title = sanitizePlainText(a.title || a.titleBn || a.titleEn || 'School Announcement', 200) || 'School Announcement';
  const body = sanitizePlainText(a.body || a.bodyBn || a.bodyEn || title, 3000) || title;
  const wordCount = Math.max(1, Math.min(200, Number(a.wordCount) || body.split(/\s+/).filter(Boolean).length || 1));
  const rawAudience = String(a.audienceType || a.audience || 'all_students');
  const audienceType = VALID_ANNOUNCEMENT_AUDIENCES.has(rawAudience) ? rawAudience : 'all_students';
  const recipientUids = Array.from(
    new Set((Array.isArray(a.recipientUids) ? a.recipientUids : []).map((u) => toFirestoreSafeId(u, 'u')))
  ).slice(0, 500);
  const recipientCount = Math.max(0, Number.isFinite(Number(a.recipientCount)) ? Number(a.recipientCount) : recipientUids.length);
  const createdAt = toValidIsoDate(a.createdAt, nowIso);

  const out = {
    schoolNameBn: sanitizePlainText(a.schoolNameBn || a.senderSchoolNameBn || 'বিদ্যালয় প্রশাসন', 200) || 'বিদ্যালয় প্রশাসন',
    schoolNameEn: sanitizePlainText(a.schoolNameEn || a.senderSchoolNameEn || 'School Administration', 200) || 'School Administration',
    title,
    body,
    wordCount,
    audienceType,
    recipientUids,
    recipientCount,
    sendPush: Boolean(a.sendPush !== false),
    showPopup: Boolean(a.showPopup),
    createdByUid: toFirestoreSafeId(a.createdByUid, 'admin'),
    createdByRole: String(a.createdByRole || 'school_admin').slice(0, 60),
    serverSyncTime: toValidIsoDate(a.serverSyncTime || createdAt, createdAt),
    createdAt,
  };
  if (a.titleBn) out.titleBn = sanitizePlainText(a.titleBn, 200);
  if (a.titleEn) out.titleEn = sanitizePlainText(a.titleEn, 200);
  if (a.bodyBn) out.bodyBn = sanitizePlainText(a.bodyBn, 3000);
  if (a.bodyEn) out.bodyEn = sanitizePlainText(a.bodyEn, 3000);
  if (a.targetClass) out.targetClass = String(a.targetClass).trim().slice(0, 40);
  if (a.targetSection) out.targetSection = String(a.targetSection).trim().slice(0, 40);
  if (Array.isArray(a.targetStudentIds) && a.targetStudentIds.length > 0) {
    out.targetStudentIds = a.targetStudentIds.map((sid) => toFirestoreSafeId(sid, 'stu')).slice(0, 500);
  }
  return out;
}

export function toUserNotificationDoc(n = {}) {
  const nowIso = new Date().toISOString();
  const titleBn = sanitizePlainText(n.titleBn || n.titleEn || 'নোটিফিকেশন', 240) || 'নোটিফিকেশন';
  const titleEn = sanitizePlainText(n.titleEn || n.titleBn || 'Notification', 240) || 'Notification';
  const bodyBn = sanitizePlainText(n.bodyBn || n.bodyEn || titleBn, 3000) || titleBn;
  const bodyEn = sanitizePlainText(n.bodyEn || n.bodyBn || titleEn, 3000) || titleEn;
  const createdAt = toValidIsoDate(n.createdAt || n.eventTime, nowIso);
  const eventTime = toValidIsoDate(n.eventTime || createdAt, createdAt);
  const serverSyncTime = toValidIsoDate(n.serverSyncTime || createdAt, createdAt);
  const validStatus =
    n.deliveryStatus === 'Pending' || n.deliveryStatus === 'Delivered' || n.deliveryStatus === 'Failed'
      ? n.deliveryStatus
      : 'Sent';
  const validPush =
    n.pushStatus === 'Pending' || n.pushStatus === 'Sent' || n.pushStatus === 'Failed'
      ? n.pushStatus
      : 'None';

  const out = {
    recipientUid: toFirestoreSafeId(n.recipientUid, 'u'),
    category: String(n.category || 'system').slice(0, 60),
    titleBn,
    titleEn,
    bodyBn,
    bodyEn,
    senderName: sanitizePlainText(n.senderName || 'School System', 200) || 'School System',
    read: Boolean(n.read),
    deliveryStatus: validStatus,
    pushStatus: validPush,
    eventTime,
    serverSyncTime,
    createdAt,
  };
  if (n.recipientRole) out.recipientRole = String(n.recipientRole).slice(0, 60);
  if (n.studentId) out.studentId = toFirestoreSafeId(n.studentId, 'stu');
  if (n.studentCode) out.studentCode = String(n.studentCode).slice(0, 80);
  if (n.messageTypeKey) out.messageTypeKey = String(n.messageTypeKey).slice(0, 60);
  if (n.senderUid) out.senderUid = toFirestoreSafeId(n.senderUid, 'u');
  if (n.senderNameEn) out.senderNameEn = sanitizePlainText(n.senderNameEn, 200);
  if (n.senderRole) out.senderRole = String(n.senderRole).slice(0, 60);
  if (n.isOfficialSchoolMessage !== undefined) out.isOfficialSchoolMessage = Boolean(n.isOfficialSchoolMessage);
  if (n.showPopup !== undefined) out.showPopup = Boolean(n.showPopup);
  if (n.popupDismissed !== undefined) out.popupDismissed = Boolean(n.popupDismissed);
  if (n.readAt) out.readAt = toValidIsoDate(n.readAt, createdAt);
  if (n.errorReason) out.errorReason = sanitizePlainText(n.errorReason, 300);
  if (n.conversationId) out.conversationId = toFirestoreSafeId(n.conversationId, 'conv');
  const related = n.relatedDocId || n.broadcastId || n.announcementId || '';
  if (related) out.relatedDocId = toFirestoreSafeId(related, 'rel');
  if (n.dedupeKey) out.dedupeKey = String(n.dedupeKey).slice(0, 160);
  if (n.date) out.date = String(n.date).slice(0, 40);
  if (n.timeLabel) out.timeLabel = String(n.timeLabel).slice(0, 60);
  return out;
}

export function toPreferenceDoc(p = {}, uidOverride = '') {
  const nowIso = new Date().toISOString();
  const uid = toFirestoreSafeId(uidOverride || p.uid || p.id, 'u');
  const presetRaw = String(p.selectedPreset || p.soundPreset || 'default_chime');
  const selectedPreset = VALID_PREF_PRESETS.has(presetRaw) ? presetRaw : 'default_chime';
  const themeMode = VALID_THEME_MODES.has(String(p.themeMode || '')) ? String(p.themeMode) : 'auto';
  const themeColor = VALID_THEME_COLORS.has(String(p.themeColor || '')) ? String(p.themeColor) : 'emerald';
  const fontSize = VALID_FONT_SIZES.has(String(p.fontSize || '')) ? String(p.fontSize) : 'md';

  const out = {
    uid,
    soundEnabled: p.soundEnabled !== false,
    selectedPreset,
    volume: normalizePrefVolume(p.volume),
    muteAll: Boolean(p.muteAll),
    themeMode,
    themeColor,
    enterToSend: p.enterToSend !== undefined ? Boolean(p.enterToSend) : true,
    fontSize,
    showPopups: p.showPopups !== undefined ? Boolean(p.showPopups) : true,
    updatedAt: toValidIsoDate(p.updatedAt, nowIso),
  };
  if (p.muteAllUntil) out.muteAllUntil = toValidIsoDate(p.muteAllUntil, nowIso);
  if (p.categorySoundEnabled && typeof p.categorySoundEnabled === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(p.categorySoundEnabled).slice(0, 30)) {
      if (k) clean[String(k).slice(0, 60)] = Boolean(v);
    }
    out.categorySoundEnabled = clean;
  }
  if (Array.isArray(p.mutedCategories)) {
    out.mutedCategories = Array.from(new Set(p.mutedCategories.map((c) => String(c || '').slice(0, 60)).filter(Boolean))).slice(0, 30);
  }
  return out;
}

export function toBlockedUserDoc(b = {}) {
  const nowIso = new Date().toISOString();
  return {
    blockerUid: toFirestoreSafeId(b.blockerUid, 'u'),
    blockedUid: toFirestoreSafeId(b.blockedUid, 'u'),
    blockedName: sanitizePlainText(b.blockedName || 'User', 160) || 'User',
    blockedRole: String(b.blockedRole || 'user').slice(0, 60),
    reason: sanitizePlainText(b.reason || '', 240),
    createdAt: toValidIsoDate(b.createdAt, nowIso),
  };
}

export function toMuteSettingDoc(m = {}) {
  const nowIso = new Date().toISOString();
  const targetType =
    m.targetType === 'user' || m.targetType === 'category' ? m.targetType : 'conversation';
  const muted = m.muted !== undefined ? Boolean(m.muted) : m.soundEnabled === false;
  const out = {
    ownerUid: toFirestoreSafeId(m.ownerUid, 'u'),
    targetType,
    targetId: String(m.targetId || '').slice(0, 128) || 'default',
    muted,
    mutePush: Boolean(m.mutePush),
    updatedAt: toValidIsoDate(m.updatedAt, nowIso),
  };
  if (m.targetLabel) out.targetLabel = sanitizePlainText(m.targetLabel, 160);
  if (m.mutedUntil) out.mutedUntil = toValidIsoDate(m.mutedUntil, nowIso);
  return out;
}

export function toDeviceTokenDoc(d = {}) {
  const nowIso = new Date().toISOString();
  const platform = d.platform === 'android' || d.platform === 'ios' ? d.platform : 'web';
  const out = {
    uid: toFirestoreSafeId(d.uid, 'u'),
    role: String(d.role || 'student').slice(0, 60),
    token: String(d.token || '').slice(0, 1000),
    platform,
    active: d.active !== false,
    updatedAt: toValidIsoDate(d.updatedAt, nowIso),
  };
  if (d.deviceLabel) out.deviceLabel = sanitizePlainText(d.deviceLabel, 120);
  return out;
}

export function toDeliveryLogDoc(l = {}) {
  const nowIso = new Date().toISOString();
  const rawChannel = String(l.channel || 'in_app');
  const channel = ['in_app', 'web_push', 'fcm_v1', 'whatsapp', 'fb_messenger'].includes(rawChannel)
    ? rawChannel
    : 'in_app';
  const rawStatus = String(l.status || 'Sent');
  const status = ['Pending', 'Sent', 'Delivered', 'Failed', 'Skipped'].includes(rawStatus)
    ? rawStatus
    : 'Sent';
  const createdAt = toValidIsoDate(l.createdAt || l.eventTime, nowIso);
  const eventTime = toValidIsoDate(l.eventTime || createdAt, createdAt);
  const serverSyncTime = toValidIsoDate(l.serverSyncTime || createdAt, createdAt);
  const updatedAt = toValidIsoDate(l.updatedAt || serverSyncTime, serverSyncTime);

  const out = {
    messageTypeKey: String(l.messageTypeKey || l.messageType || l.category || 'system').slice(0, 60),
    category: String(l.category || 'system').slice(0, 60),
    channel,
    recipientName: sanitizePlainText(l.recipientName || 'Recipient', 160) || 'Recipient',
    bodyPreview: sanitizePlainText(l.bodyPreview || 'Notification dispatched', 400) || 'Notification dispatched',
    status,
    eventTime,
    serverSyncTime,
    retryCount: Math.max(0, Math.min(50, Number(l.retryCount) || 0)),
    createdAt,
    updatedAt,
  };
  if (l.recipientUid) out.recipientUid = toFirestoreSafeId(l.recipientUid, 'u');
  if (l.studentId) out.studentId = toFirestoreSafeId(l.studentId, 'stu');
  if (l.title) out.title = sanitizePlainText(l.title, 200);
  if (l.errorMessage) out.errorMessage = sanitizePlainText(l.errorMessage, 400);
  if (l.dedupeKey) out.dedupeKey = String(l.dedupeKey).slice(0, 160);
  if (l.retriedAt) out.retriedAt = toValidIsoDate(l.retriedAt, updatedAt);
  if (l.createdByUid) out.createdByUid = toFirestoreSafeId(l.createdByUid, 'u');
  return out;
}

// ---------------------------------------------------------------------------
// Authoritative Teacher Assigned Classes & Verified Parent-Student Resolvers
// ---------------------------------------------------------------------------

export function normalizeClassToken(val = '') {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/^class[\s_-]*/i, '')
    .replace(/\s+/g, '');
}

export function resolveAuthoritativeTeacherClasses(actor, snap = {}, fsUsers = []) {
  const fromActor = Array.isArray(actor?.assignedClasses) ? actor.assignedClasses : [];
  const uid = String(actor?.uid || '');
  const rid = String(actor?.recordId || '');
  const teachers = Array.isArray(snap.teachers) ? snap.teachers : [];
  const matchedTeacher = teachers.find(
    (t) =>
      (rid && String(t.id || '') === rid) ||
      (uid && (String(t.ownerUid || '') === uid || `cred_teacher_${t.id}` === uid || `cred_head_teacher_${t.id}` === uid))
  );
  const fromTeacher = Array.isArray(matchedTeacher?.assignedClasses) ? matchedTeacher.assignedClasses : [];
  const matchedUser = (Array.isArray(fsUsers) ? fsUsers : []).find((u) => String(u.uid || u.id) === uid);
  const fromUser = Array.isArray(matchedUser?.assignedClasses) ? matchedUser.assignedClasses : [];

  const combined = Array.from(
    new Set(
      [...fromActor, ...fromTeacher, ...fromUser]
        .map((c) => String(c || '').trim())
        .filter(Boolean)
    )
  );
  return combined;
}

export function resolveVerifiedParentsMap(snap = {}, fsUsers = []) {
  // Returns Map<studentId, Array<{ uid, name, email, source }>> and Map<parentUid, { uid, name, linkedStudentIds }>
  const byStudent = new Map();
  const byParentUid = new Map();

  const registerLink = (studentId, parentEntry) => {
    const sid = String(studentId || '').trim();
    const pUid = String(parentEntry?.uid || '').trim();
    if (!sid || !pUid) return;
    if (!byStudent.has(sid)) byStudent.set(sid, []);
    const list = byStudent.get(sid);
    if (!list.some((x) => x.uid === pUid)) list.push(parentEntry);

    if (!byParentUid.has(pUid)) {
      byParentUid.set(pUid, {
        uid: pUid,
        name: parentEntry.name,
        email: parentEntry.email || '',
        linkedStudentIds: [],
      });
    }
    const pRec = byParentUid.get(pUid);
    if (!pRec.linkedStudentIds.includes(sid)) pRec.linkedStudentIds.push(sid);
  };

  const validParentUserIds = new Set();

  // 1. Firestore users collection (verified parent accounts)
  for (const u of Array.isArray(fsUsers) ? fsUsers : []) {
    if (String(u.role || '') !== 'parent' || u.accountStatus === 'disabled' || u.active === false) continue;
    const pUid = String(u.uid || u.id || '').trim();
    if (!pUid) continue;
    validParentUserIds.add(pUid);
    const links = [
      ...(Array.isArray(u.linkedStudentIds) ? u.linkedStudentIds : []),
      ...(u.linkedStudentId ? [u.linkedStudentId] : []),
    ];
    for (const sid of links) {
      registerLink(sid, {
        uid: pUid,
        name: String(u.displayName || u.name || 'Guardian'),
        email: String(u.email || ''),
        source: 'firebase_user',
      });
    }
  }

  // 2. Portal parent credentials in teachers registry (roleType === 'parent')
  for (const t of Array.isArray(snap.teachers) ? snap.teachers : []) {
    if (String(t.roleType || '') !== 'parent' || t.status === 'Inactive') continue;
    const pUid = String(t.ownerUid || `cred_parent_${t.id}`).trim();
    validParentUserIds.add(pUid);
    const links = Array.isArray(t.linkedStudentIds) ? t.linkedStudentIds : [];
    for (const sid of links) {
      registerLink(sid, {
        uid: pUid,
        name: String(t.nameBn || t.nameEn || 'Guardian'),
        source: 'portal_parent',
      });
    }
  }

  // 3. Explicit student.parentUid ONLY if it points to an actual verified parent record (or legacy explicit non-synthetic UID when fsUsers unavailable)
  for (const s of Array.isArray(snap.students) ? snap.students : []) {
    if (s.status === 'Transferred' || s.status === 'Archived') continue;
    const explicitParentUid = String(s.parentUid || '').trim();
    if (!explicitParentUid) continue;
    // Ignore fake unverified cred_parent_parent_<id> placeholders unless present in validParentUserIds
    const isSyntheticGhost = explicitParentUid.startsWith('cred_parent_parent_');
    if (isSyntheticGhost && !validParentUserIds.has(explicitParentUid)) continue;
    if ((fsUsers && fsUsers.length > 0) && !validParentUserIds.has(explicitParentUid) && !explicitParentUid.startsWith('cred_parent_')) {
      continue;
    }
    registerLink(s.id, {
      uid: explicitParentUid,
      name: String(s.guardianName || `${s.nameBn || s.nameEn || 'Student'}-এর অভিভাবক`),
      source: 'student_parent_uid',
    });
  }

  return { byStudent, byParentUid, validParentUserIds };
}

export function resolveVerifiedRecipientsForStudents(studentsList = [], snap = {}, fsUsers = [], includeParents = false) {
  const { byStudent } = resolveVerifiedParentsMap(snap, fsUsers);
  const studentUids = [];
  const guardianUids = [];
  const seenRecipients = new Set();
  const seenParents = new Set();
  let skippedUnlinkedStudents = 0;

  for (const s of studentsList) {
    if (!s || s.status === 'Transferred' || s.status === 'Archived') continue;
    const sUid = String(s.ownerUid || `cred_student_${s.id}`).trim();
    if (sUid && !seenRecipients.has(sUid)) {
      seenRecipients.add(sUid);
      studentUids.push(sUid);
    }
    if (includeParents) {
      const linkedParents = byStudent.get(String(s.id)) || [];
      if (linkedParents.length === 0) {
        skippedUnlinkedStudents += 1;
      } else {
        for (const p of linkedParents) {
          if (!p.uid) continue;
          if (!seenParents.has(p.uid)) {
            seenParents.add(p.uid);
            guardianUids.push(p.uid);
          }
          seenRecipients.add(p.uid);
        }
      }
    }
  }

  const recipientUids = Array.from(seenRecipients);
  return {
    studentUids,
    guardianUids,
    recipientUids,
    recipientCount: recipientUids.length,
    skippedUnlinkedStudents,
  };
}

export function canTeacherDirectMessageTarget(actor, targetUid, targetRole, snap = {}, fsUsers = []) {
  if (!actor || String(actor.role || '') !== 'teacher') {
    return { allowed: true };
  }
  const staffRoles = new Set([
    'teacher',
    'head_teacher',
    'school_admin',
    'super_admin',
    'staff',
    'accountant',
    'receptionist',
  ]);
  if (
    targetUid === SCHOOL_ADMIN_DESK ||
    targetUid === HEAD_TEACHER_DESK ||
    staffRoles.has(String(targetRole || ''))
  ) {
    return { allowed: true };
  }

  const assignedClasses = resolveAuthoritativeTeacherClasses(actor, snap, fsUsers);
  if (assignedClasses.length === 0) {
    return {
      allowed: false,
      error: 'আপনার কোনো শ্রেণি বরাদ্দ (Assigned Class) নেই, তাই শিক্ষার্থী বা অভিভাবককে মেসেজ পাঠানো যাবে না।',
    };
  }
  const assignedNorm = new Set(assignedClasses.map((c) => normalizeClassToken(c)));
  const students = Array.isArray(snap.students) ? snap.students : [];

  if (String(targetRole || '') === 'student' || targetUid.startsWith('cred_student_')) {
    const stu = students.find(
      (s) =>
        String(s.ownerUid || '') === targetUid ||
        `cred_student_${s.id}` === targetUid ||
        String(s.id || '') === targetUid
    );
    if (!stu) {
      return { allowed: false, error: 'Student account not found.' };
    }
    if (!assignedNorm.has(normalizeClassToken(stu.className))) {
      return {
        allowed: false,
        error: `Teachers can only message students in their assigned classes (${assignedClasses.join(', ')}).`,
      };
    }
    return { allowed: true };
  }

  if (String(targetRole || '') === 'parent' || targetUid.startsWith('cred_parent_')) {
    const { byParentUid } = resolveVerifiedParentsMap(snap, fsUsers);
    const parentInfo = byParentUid.get(targetUid);
    const linkedIds = parentInfo?.linkedStudentIds || [];
    const linkedStudents = students.filter(
      (s) => linkedIds.includes(String(s.id)) || String(s.parentUid || '') === targetUid
    );
    const hasAssignedChild = linkedStudents.some((s) => assignedNorm.has(normalizeClassToken(s.className)));
    if (!hasAssignedChild) {
      return {
        allowed: false,
        error: `Teachers can only message guardians of students in their assigned classes (${assignedClasses.join(', ')}).`,
      };
    }
    return { allowed: true };
  }

  return { allowed: true };
}

export function hasDuplicateNotification(existingNotifs = [], duplicateKey = '', recipientUid = '') {
  if (!duplicateKey) return false;
  return existingNotifs.some((n) => {
    const dk = String(n?.dedupeKey || '');
    if (!dk) return false;
    const keyMatch =
      dk === duplicateKey ||
      dk === `${duplicateKey}_${recipientUid}` ||
      (!recipientUid && dk.startsWith(`${duplicateKey}_`));
    if (!keyMatch) return false;
    if (recipientUid) return String(n.recipientUid || '') === recipientUid;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Firestore Queries, Pagination, Delta Sync & Atomic Commits
// ---------------------------------------------------------------------------

export async function fetchAllFsUsersBestEffort(fsAuth) {
  if (!fsAuth) return [];
  try {
    return await fsListCollection(fsAuth, 'users', 1500);
  } catch {
    return [];
  }
}

export async function queryActorConversationsFromFs(fsAuth, actor) {
  if (!fsAuth) return { ok: false, docs: [] };
  const aliases = getActorDeskAliases(actor).slice(0, 10);
  if (aliases.length === 0) return { ok: true, docs: [] };

  const res = await fsRunQuery(fsAuth, {
    from: [{ collectionId: 'conversations' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'participantUids' },
        op: 'ARRAY_CONTAINS_ANY',
        value: { arrayValue: { values: aliases.map((a) => ({ stringValue: a })) } },
      },
    },
    limit: 200,
  });

  if (!res.ok) return res;
  const filtered = res.docs
    .filter((c) => canActorAccessConversation(c, actor))
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { ok: true, docs: filtered };
}

export async function queryConversationMessagesPaginated({
  fsAuth,
  snap = {},
  actor,
  conversationId,
  cursor = '',
  limit = 40,
}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 40));
  const convId = toFirestoreSafeId(conversationId, 'conv');

  let fsDocs = [];
  let hasMoreFs = false;

  if (fsAuth) {
    const filters = [
      {
        fieldFilter: {
          field: { fieldPath: 'conversationId' },
          op: 'EQUAL',
          value: { stringValue: convId },
        },
      },
    ];
    if (cursor) {
      filters.push({
        fieldFilter: {
          field: { fieldPath: 'createdAt' },
          op: 'LESS_THAN',
          value: { stringValue: String(cursor) },
        },
      });
    }
    const query = {
      from: [{ collectionId: 'messenger_messages' }],
      where:
        filters.length === 1
          ? filters[0]
          : { compositeFilter: { op: 'AND', filters } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: safeLimit + 1,
    };
    let res = await fsRunQuery(fsAuth, query);
    if (!res.ok && res.needsIndex) {
      // Fallback without orderBy so it never fails before composite index finishes building
      const simpleRes = await fsRunQuery(fsAuth, {
        from: [{ collectionId: 'messenger_messages' }],
        where: filters[0],
        limit: 500,
      });
      if (simpleRes.ok) {
        const sorted = simpleRes.docs
          .filter((d) => !cursor || String(d.createdAt || '') < cursor)
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        hasMoreFs = sorted.length > safeLimit;
        fsDocs = sorted.slice(0, safeLimit);
      }
    } else if (res.ok) {
      hasMoreFs = res.docs.length > safeLimit;
      fsDocs = res.docs.slice(0, safeLimit);
    }
  }

  // Merge snapshot messages for this conversation so unmigrated history is never lost
  const snapMsgsAll = (Array.isArray(snap.messengerMessages) ? snap.messengerMessages : [])
    .filter((m) => String(m.conversationId || '') === convId && (!cursor || String(m.createdAt || '') < cursor))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  const byId = new Map();
  for (const m of snapMsgsAll) byId.set(String(m.id || ''), m);
  for (const m of fsDocs) byId.set(String(m.id || ''), m);

  const combinedDesc = Array.from(byId.values()).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
  const pageDesc = combinedDesc.slice(0, safeLimit);
  const hasMore = hasMoreFs || combinedDesc.length > safeLimit;
  const nextCursor = hasMore && pageDesc.length > 0 ? String(pageDesc[pageDesc.length - 1].createdAt || '') : null;

  // Return chronologically ASC for chat rendering
  const messages = [...pageDesc].reverse();
  return {
    conversationId: convId,
    messages,
    hasMore,
    nextCursor,
    count: messages.length,
  };
}

export async function queryActorNotificationsPaginated({
  fsAuth,
  snap = {},
  actor,
  cursor = '',
  limit = 40,
  category = '',
}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 40));
  const aliases = getActorDeskAliases(actor).slice(0, 10);
  const aliasSet = new Set(aliases);
  const fsDocs = [];
  let hasMoreFs = false;

  if (fsAuth && aliases.length > 0) {
    const filters = [
      {
        fieldFilter: {
          field: { fieldPath: 'recipientUid' },
          op: 'IN',
          value: { arrayValue: { values: aliases.map((a) => ({ stringValue: a })) } },
        },
      },
    ];
    if (category && category !== 'all') {
      filters.push({
        fieldFilter: {
          field: { fieldPath: 'category' },
          op: 'EQUAL',
          value: { stringValue: String(category) },
        },
      });
    }
    if (cursor) {
      filters.push({
        fieldFilter: {
          field: { fieldPath: 'createdAt' },
          op: 'LESS_THAN',
          value: { stringValue: String(cursor) },
        },
      });
    }
    let res = await fsRunQuery(fsAuth, {
      from: [{ collectionId: 'user_notifications' }],
      where: filters.length === 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: safeLimit + 1,
    });
    if (!res.ok && res.needsIndex) {
      const simpleRes = await fsRunQuery(fsAuth, {
        from: [{ collectionId: 'user_notifications' }],
        where: filters[0],
        limit: 500,
      });
      if (simpleRes.ok) {
        const filtered = simpleRes.docs
          .filter(
            (n) =>
              canActorAccessNotification(n, actor) &&
              isAutomaticInboxCategory(n.category) &&
              (!category || category === 'all' || n.category === category) &&
              (!cursor || String(n.createdAt || '') < cursor)
          )
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        hasMoreFs = filtered.length > safeLimit;
        fsDocs.push(...filtered.slice(0, safeLimit));
      }
    } else if (res.ok) {
      const valid = res.docs.filter((n) => canActorAccessNotification(n, actor) && isAutomaticInboxCategory(n.category));
      hasMoreFs = res.docs.length > safeLimit;
      fsDocs.push(...valid.slice(0, safeLimit));
    }
  }

  const snapNotifs = (Array.isArray(snap.userNotifications) ? snap.userNotifications : []).filter(
    (n) =>
      canActorAccessNotification(n, actor) &&
      isAutomaticInboxCategory(n.category) &&
      (!category || category === 'all' || n.category === category) &&
      (!cursor || String(n.createdAt || '') < cursor) &&
      aliasSet.has(String(n.recipientUid || ''))
  );

  const byId = new Map();
  for (const n of snapNotifs) byId.set(String(n.id || ''), n);
  for (const n of fsDocs) byId.set(String(n.id || ''), n);

  const sortedDesc = Array.from(byId.values()).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
  const page = sortedDesc.slice(0, safeLimit);
  const hasMore = hasMoreFs || sortedDesc.length > safeLimit;
  const nextCursor = hasMore && page.length > 0 ? String(page[page.length - 1].createdAt || '') : null;

  return {
    notifications: page,
    hasMore,
    nextCursor,
  };
}

export async function stampDeliveredReceipts({
  fsAuth,
  snap = {},
  actor,
  messages = [],
}) {
  if (!actor || !Array.isArray(messages) || messages.length === 0) {
    return { messages, stampedIds: [], nextSnap: null };
  }
  const aliases = new Set(getActorDeskAliases(actor));
  const actorUid = toFirestoreSafeId(actor.uid, 'u');
  const nowIso = new Date().toISOString();
  const fsWrites = [];
  const stampedMap = new Map();

  const updatedMessages = messages.map((m) => {
    const senderUid = String(m?.senderUid || '');
    if (!m?.id || !senderUid || aliases.has(senderUid)) return m;

    const existingDelivered = Array.isArray(m.deliveredToUids)
      ? m.deliveredToUids.map((u) => toFirestoreSafeId(u, 'u'))
      : [toFirestoreSafeId(senderUid, 'u')];
    const alreadyDelivered = existingDelivered.includes(actorUid) || Array.from(aliases).some((a) => existingDelivered.includes(a));
    if (alreadyDelivered && (m.deliveryStatus === 'delivered' || m.deliveryStatus === 'seen')) {
      return m;
    }

    const nextDelivered = Array.from(new Set([...existingDelivered, actorUid])).slice(0, 100);
    const existingReadBy = Array.isArray(m.readByUids) ? m.readByUids.map((u) => String(u)) : [senderUid];
    const isSeen =
      Boolean(m.read) ||
      m.deliveryStatus === 'seen' ||
      existingReadBy.some((u) => u && u !== senderUid);
    const nextStatus = isSeen ? 'seen' : 'delivered';
    const nextDeliveredAt = m.deliveredAt || nowIso;

    const patch = {
      deliveredToUids: nextDelivered,
      deliveredAt: nextDeliveredAt,
      deliveryStatus: nextStatus,
      serverSyncTime: nowIso,
    };
    const nextMsg = { ...m, ...patch };
    stampedMap.set(String(m.id), patch);
    if (fsWrites.length < 40) {
      fsWrites.push({
        collection: 'messenger_messages',
        docId: toFirestoreSafeId(m.id, 'cm'),
        data: patch,
        updateMask: ['deliveredToUids', 'deliveredAt', 'deliveryStatus', 'serverSyncTime'],
      });
    }
    return nextMsg;
  });

  if (stampedMap.size === 0) {
    return { messages, stampedIds: [], nextSnap: null };
  }

  if (fsAuth && fsWrites.length > 0) {
    await syncMessengerWritesBestEffort(fsAuth, fsWrites).catch(() => {});
  }

  let nextSnap = null;
  if (Array.isArray(snap.messengerMessages)) {
    let snapTouched = false;
    const nextSnapMsgs = snap.messengerMessages.map((sm) => {
      const patch = stampedMap.get(String(sm?.id || ''));
      if (!patch) return sm;
      snapTouched = true;
      return { ...sm, ...patch };
    });
    if (snapTouched) {
      nextSnap = { ...snap, messengerMessages: nextSnapMsgs };
    }
  }

  return {
    messages: updatedMessages,
    stampedIds: Array.from(stampedMap.keys()),
    nextSnap,
  };
}

export async function markConversationMessagesSeen({
  fsAuth,
  snap = {},
  conversationId,
  actor,
  nowIso = new Date().toISOString(),
}) {
  const convId = toFirestoreSafeId(conversationId, 'conv');
  const aliases = new Set(getActorDeskAliases(actor));
  const actorUid = toFirestoreSafeId(actor.uid, 'u');

  const candidateById = new Map();
  for (const sm of Array.isArray(snap.messengerMessages) ? snap.messengerMessages : []) {
    if (String(sm?.conversationId || '') === convId && sm?.id) {
      candidateById.set(String(sm.id), sm);
    }
  }
  if (fsAuth) {
    const qRes = await fsRunQuery(fsAuth, {
      from: [{ collectionId: 'messenger_messages' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'conversationId' },
          op: 'EQUAL',
          value: { stringValue: convId },
        },
      },
      limit: 120,
    }).catch(() => ({ ok: false, docs: [] }));
    if (qRes.ok) {
      for (const fm of qRes.docs) {
        if (fm?.id) candidateById.set(String(fm.id), fm);
      }
    }
  }

  const seenPatches = new Map();
  const fsWrites = [];
  for (const m of candidateById.values()) {
    const senderUid = String(m?.senderUid || '');
    if (!senderUid || aliases.has(senderUid)) continue;

    const existingReadBy = Array.isArray(m.readByUids) ? m.readByUids.map((u) => toFirestoreSafeId(u, 'u')) : [toFirestoreSafeId(senderUid, 'u')];
    const alreadyRead = existingReadBy.includes(actorUid) || Array.from(aliases).some((a) => existingReadBy.includes(a));
    if (alreadyRead && m.deliveryStatus === 'seen' && m.read) continue;

    const nextReadBy = Array.from(new Set([...existingReadBy, actorUid])).slice(0, 100);
    const existingDelivered = Array.isArray(m.deliveredToUids)
      ? m.deliveredToUids.map((u) => toFirestoreSafeId(u, 'u'))
      : [toFirestoreSafeId(senderUid, 'u')];
    const nextDelivered = Array.from(new Set([...existingDelivered, actorUid])).slice(0, 100);
    const nextReadAtByUid = {
      ...(m.readAtByUid && typeof m.readAtByUid === 'object' ? m.readAtByUid : {}),
      [actorUid]: m.readAtByUid?.[actorUid] || nowIso,
    };

    const patch = {
      readByUids: nextReadBy,
      deliveredToUids: nextDelivered,
      readAtByUid: nextReadAtByUid,
      deliveredAt: m.deliveredAt || nowIso,
      read: true,
      deliveryStatus: 'seen',
      serverSyncTime: nowIso,
    };
    seenPatches.set(String(m.id), patch);
    fsWrites.push({
      collection: 'messenger_messages',
      docId: toFirestoreSafeId(m.id, 'cm'),
      data: patch,
      updateMask: ['readByUids', 'deliveredToUids', 'readAtByUid', 'deliveredAt', 'read', 'deliveryStatus', 'serverSyncTime'],
    });
  }

  return { seenPatches, fsWrites };
}

export async function queryMessengerDeltaSync({
  fsAuth,
  snap = {},
  actor,
  since = '',
}) {
  const sinceIso = String(since || '').trim();
  const syncTimestamp = new Date().toISOString();
  const aliases = getActorDeskAliases(actor).slice(0, 10);
  const aliasSet = new Set(aliases);

  // Merge conversations from Firestore + snapshot filtered by actor access
  const fsConvRes = fsAuth ? await queryActorConversationsFromFs(fsAuth, actor) : { ok: false, docs: [] };
  const convMap = new Map();
  for (const c of Array.isArray(snap.messengerConversations) ? snap.messengerConversations : []) {
    if (canActorAccessConversation(c, actor)) convMap.set(String(c.id), c);
  }
  if (fsConvRes.ok) {
    for (const c of fsConvRes.docs) convMap.set(String(c.id), c);
  }
  const allActorConvs = Array.from(convMap.values());
  const changedConversations = sinceIso
    ? allActorConvs.filter((c) => String(c.serverSyncTime || c.updatedAt || '') > sinceIso)
    : allActorConvs;

  const actorConvIds = new Set(allActorConvs.map((c) => String(c.id)));
  const changedMessages = [];
  const msgSeen = new Set();

  const targetConvs = sinceIso ? allActorConvs : changedConversations;
  if (fsAuth && targetConvs.length > 0) {
    for (const c of targetConvs.slice(0, 15)) {
      const filters = [
        {
          fieldFilter: {
            field: { fieldPath: 'conversationId' },
            op: 'EQUAL',
            value: { stringValue: String(c.id) },
          },
        },
      ];
      if (sinceIso) {
        filters.push({
          fieldFilter: {
            field: { fieldPath: 'serverSyncTime' },
            op: 'GREATER_THAN',
            value: { stringValue: sinceIso },
          },
        });
      }
      let qRes = await fsRunQuery(fsAuth, {
        from: [{ collectionId: 'messenger_messages' }],
        where: filters.length === 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } },
        limit: 80,
      });
      if (!qRes.ok && qRes.needsIndex && sinceIso) {
        const fallbackRes = await fsRunQuery(fsAuth, {
          from: [{ collectionId: 'messenger_messages' }],
          where: filters[0],
          limit: 80,
        });
        if (fallbackRes.ok) {
          qRes = {
            ok: true,
            docs: fallbackRes.docs.filter((d) => String(d.serverSyncTime || d.createdAt || '') > sinceIso),
          };
        }
      }
      if (qRes.ok) {
        for (const m of qRes.docs) {
          if (!msgSeen.has(String(m.id))) {
            msgSeen.add(String(m.id));
            changedMessages.push(m);
          }
        }
      }
    }
  }

  for (const m of Array.isArray(snap.messengerMessages) ? snap.messengerMessages : []) {
    if (!actorConvIds.has(String(m.conversationId || ''))) continue;
    const ts = String(m.serverSyncTime || m.createdAt || '');
    if (sinceIso && ts <= sinceIso) continue;
    if (!msgSeen.has(String(m.id))) {
      msgSeen.add(String(m.id));
      changedMessages.push(m);
    }
  }
  changedMessages.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

  // Stamp incoming messages as Delivered for this recipient & report stamped list
  let finalMessages = changedMessages;
  let stampedSnap = null;
  if (changedMessages.length > 0) {
    const stampRes = await stampDeliveredReceipts({
      fsAuth,
      snap,
      actor,
      messages: changedMessages,
    });
    finalMessages = stampRes.messages;
    stampedSnap = stampRes.nextSnap;
  }

  // Group members for actor's group conversations
  let groupMembers = (Array.isArray(snap.groupMembers) ? snap.groupMembers : []).filter((gm) =>
    actorConvIds.has(String(gm.conversationId || gm.groupId || ''))
  );
  if (fsAuth && allActorConvs.some((c) => c.type === 'group')) {
    const fsGm = await fsListCollection(fsAuth, 'group_members', 500).catch(() => []);
    const gmMap = new Map();
    for (const gm of groupMembers) gmMap.set(String(gm.id), gm);
    for (const gm of fsGm) {
      if (actorConvIds.has(String(gm.conversationId || gm.groupId || ''))) gmMap.set(String(gm.id), gm);
    }
    groupMembers = Array.from(gmMap.values());
  }

  // Delta notifications
  const notifRes = await queryActorNotificationsPaginated({
    fsAuth,
    snap,
    actor,
    limit: 60,
  });
  const changedNotifications = sinceIso
    ? notifRes.notifications.filter((n) => String(n.serverSyncTime || n.createdAt || '') > sinceIso)
    : notifRes.notifications;

  // Preferences, blocked users, mutes
  let prefDoc = null;
  if (fsAuth) {
    prefDoc = await fsGetDoc(fsAuth, 'notification_preferences', toFirestoreSafeId(actor.uid, 'u')).catch(() => null);
  }
  if (!prefDoc) {
    prefDoc = (snap.notificationPreferences || []).find((p) => p.uid === actor.uid || p.id === actor.uid) || null;
  }

  const blockMap = new Map();
  for (const b of Array.isArray(snap.blockedUsers) ? snap.blockedUsers : []) {
    if (b.active !== false && aliasSet.has(String(b.blockerUid || ''))) blockMap.set(String(b.id || `${b.blockerUid}_${b.blockedUid}`), b);
  }
  if (fsAuth) {
    const bRes = await fsRunQuery(fsAuth, {
      from: [{ collectionId: 'blocked_users' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'blockerUid' },
          op: 'EQUAL',
          value: { stringValue: String(actor.uid) },
        },
      },
      limit: 100,
    });
    if (bRes.ok) {
      blockMap.clear();
      for (const b of bRes.docs) blockMap.set(String(b.id), b);
    }
  }

  return {
    ok: true,
    since: sinceIso,
    syncTimestamp,
    conversations: changedConversations,
    messages: finalMessages,
    groupMembers,
    notifications: changedNotifications,
    blockedUsers: Array.from(blockMap.values()),
    preferences: prefDoc ? toPreferenceDoc(prefDoc, actor.uid) : null,
    _stampedSnap: stampedSnap,
  };
}

export async function runHistoricalBackfill({ fsAuth, snap = {}, writeSnap, dryRun = false }) {
  const report = {
    firestoreConfigured: Boolean(fsAuth),
    dryRun: Boolean(dryRun),
    scanned: {
      conversations: 0,
      messages: 0,
      legacyPortalMessages: 0,
      groupMembers: 0,
      classBroadcasts: 0,
      schoolAnnouncements: 0,
      userNotifications: 0,
      notificationPreferences: 0,
      blockedUsers: 0,
      messageMuteSettings: 0,
      deviceTokens: 0,
      deliveryLogs: 0,
    },
    written: 0,
    failed: 0,
    errors: [],
    completedAt: new Date().toISOString(),
  };

  const convs = Array.isArray(snap.messengerConversations) ? snap.messengerConversations : [];
  const msgs = Array.isArray(snap.messengerMessages) ? snap.messengerMessages : [];
  const legacyMsgs = Array.isArray(snap.messages) ? snap.messages : [];
  const groupMembers = Array.isArray(snap.groupMembers) ? snap.groupMembers : [];
  const broadcasts = Array.isArray(snap.classBroadcasts) ? snap.classBroadcasts : [];
  const announcements = Array.isArray(snap.schoolAnnouncements) ? snap.schoolAnnouncements : [];
  const notifs = Array.isArray(snap.userNotifications) ? snap.userNotifications : [];
  const prefs = Array.isArray(snap.notificationPreferences) ? snap.notificationPreferences : [];
  const blocks = Array.isArray(snap.blockedUsers) ? snap.blockedUsers : [];
  const mutes = Array.isArray(snap.messageMuteSettings) ? snap.messageMuteSettings : [];
  const tokens = Array.isArray(snap.deviceTokens) ? snap.deviceTokens : [];
  const logs = Array.isArray(snap.deliveryLogs) ? snap.deliveryLogs : [];

  report.scanned.conversations = convs.length;
  report.scanned.messages = msgs.length;
  report.scanned.legacyPortalMessages = legacyMsgs.length;
  report.scanned.groupMembers = groupMembers.length;
  report.scanned.classBroadcasts = broadcasts.length;
  report.scanned.schoolAnnouncements = announcements.length;
  report.scanned.userNotifications = notifs.length;
  report.scanned.notificationPreferences = prefs.length;
  report.scanned.blockedUsers = blocks.length;
  report.scanned.messageMuteSettings = mutes.length;
  report.scanned.deviceTokens = tokens.length;
  report.scanned.deliveryLogs = logs.length;

  // Migrate legacy internal portal `messages` collection records into archived conversations/messages if not yet in messengerMessages
  const extraConvs = [];
  const extraMsgs = [];
  const existingConvIds = new Set(convs.map((c) => String(c.id)));
  const existingMsgIds = new Set(msgs.map((m) => String(m.id)));

  for (const lm of legacyMsgs) {
    const senderUid = toFirestoreSafeId(lm.senderUid || 'school_admin_desk', 'u');
    const recUid = toFirestoreSafeId(lm.recipientUid || lm.recipientId || 'school_admin_desk', 'u');
    if (!lm.body && !lm.subject) continue;
    const convId = toFirestoreSafeId(`dm_${[senderUid, recUid].sort().join('__')}`, 'dm');
    const msgId = toFirestoreSafeId(`legacy_${lm.id || Date.now()}`, 'cm');
    if (!existingConvIds.has(convId)) {
      existingConvIds.add(convId);
      extraConvs.push({
        id: convId,
        type: 'direct',
        title: `${lm.senderName || 'Sender'} & ${lm.recipientName || 'Recipient'}`,
        participantUids: Array.from(new Set([senderUid, recUid])),
        participantNames: { [senderUid]: lm.senderName || senderUid, [recUid]: lm.recipientName || recUid },
        participantRoles: { [senderUid]: lm.senderRole || 'staff', [recUid]: lm.recipientType || 'user' },
        lastMessageText: String(lm.body || lm.subject || '').slice(0, 120),
        lastMessageAt: lm.createdAt || new Date().toISOString(),
        lastSenderUid: senderUid,
        lastSenderName: lm.senderName || 'User',
        unreadByUid: {},
        createdBy: senderUid,
        createdAt: lm.createdAt || new Date().toISOString(),
        updatedAt: lm.createdAt || new Date().toISOString(),
      });
    }
    if (!existingMsgIds.has(msgId)) {
      existingMsgIds.add(msgId);
      const bodyStr = sanitizePlainText(
        lm.subject ? `[${lm.subject}] ${lm.body || ''}` : lm.body || lm.subject || '',
        3000
      );
      if (bodyStr) {
        extraMsgs.push({
          id: msgId,
          conversationId: convId,
          conversationType: 'direct',
          senderUid,
          senderName: lm.senderName || 'User',
          senderRole: lm.senderRole || 'staff',
          text: bodyStr,
          wordCount: Math.max(1, Math.min(200, bodyStr.split(/\s+/).filter(Boolean).length)),
          readByUids: lm.read ? [senderUid, recUid] : [senderUid],
          read: Boolean(lm.read),
          createdAt: lm.createdAt || new Date().toISOString(),
        });
      }
    }
  }

  if (!dryRun && typeof writeSnap === 'function' && (extraConvs.length > 0 || extraMsgs.length > 0)) {
    writeSnap({
      ...snap,
      messengerConversations: [...convs, ...extraConvs],
      messengerMessages: [...msgs, ...extraMsgs],
    });
  }

  if (!fsAuth || dryRun) {
    return report;
  }

  const writes = [];
  for (const c of [...convs, ...extraConvs]) {
    writes.push({
      collection: 'conversations',
      docId: toFirestoreSafeId(c.id, 'conv'),
      data: toConversationDoc(c),
    });
  }
  for (const m of [...msgs, ...extraMsgs]) {
    writes.push({
      collection: 'messenger_messages',
      docId: toFirestoreSafeId(m.id, 'cm'),
      data: toMessageDoc(m),
    });
  }
  for (const b of broadcasts) {
    writes.push({
      collection: 'class_broadcasts',
      docId: toFirestoreSafeId(b.id, 'cb'),
      data: toClassBroadcastDoc(b),
    });
  }
  for (const a of announcements) {
    writes.push({
      collection: 'school_announcements',
      docId: toFirestoreSafeId(a.id, 'sa'),
      data: toSchoolAnnouncementDoc(a),
    });
  }
  for (const n of notifs) {
    writes.push({
      collection: 'user_notifications',
      docId: toFirestoreSafeId(n.id, 'un'),
      data: toUserNotificationDoc(n),
    });
  }
  for (const p of prefs) {
    const uid = toFirestoreSafeId(p.uid || p.id, 'u');
    writes.push({
      collection: 'notification_preferences',
      docId: uid,
      data: toPreferenceDoc(p, uid),
    });
  }
  for (const b of blocks) {
    if (b.active === false) continue;
    const id = toFirestoreSafeId(b.id || `blk_${b.blockerUid}_${b.blockedUid}`, 'blk');
    writes.push({
      collection: 'blocked_users',
      docId: id,
      data: toBlockedUserDoc(b),
    });
  }
  for (const mt of mutes) {
    const id = toFirestoreSafeId(mt.id || `mute_${mt.ownerUid}_${mt.targetType}_${mt.targetId}`, 'mute');
    writes.push({
      collection: 'message_mute_settings',
      docId: id,
      data: toMuteSettingDoc(mt),
    });
  }
  for (const dt of tokens) {
    const id = toFirestoreSafeId(dt.id || dt.recordId || `tok_${dt.uid}`, 'tok');
    if (dt.token && String(dt.token).length >= 10) {
      writes.push({
        collection: 'device_tokens',
        docId: id,
        data: toDeviceTokenDoc(dt),
      });
    }
  }
  for (const lg of logs) {
    const id = toFirestoreSafeId(lg.id, 'dlog');
    writes.push({
      collection: 'message_delivery_logs',
      docId: id,
      data: toDeliveryLogDoc(lg),
    });
  }
  for (const gm of groupMembers) {
    const convId = toFirestoreSafeId(gm.conversationId || gm.groupId, 'grp');
    const uid = toFirestoreSafeId(gm.uid, 'u');
    const id = toFirestoreSafeId(gm.id || `gm_${convId}_${uid}`, 'gm');
    writes.push({
      collection: 'group_members',
      docId: id,
      data: toGroupMemberDoc(gm),
    });
  }

  for (let i = 0; i < writes.length; i += 250) {
    const batch = writes.slice(i, i + 250);
    const res = await fsCommitWrites(fsAuth, batch);
    if (res.ok) {
      report.written += res.written;
    } else {
      // Fallback per-doc so one malformed legacy record never blocks the rest
      for (const w of batch) {
        try {
          await fsSetDoc(fsAuth, w.collection, w.docId, w.data);
          report.written += 1;
        } catch (err) {
          report.failed += 1;
          if (report.errors.length < 20) {
            report.errors.push(`${w.collection}/${w.docId}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    }
  }

  return report;
}

export async function syncMessengerWritesBestEffort(fsAuth, writes = []) {
  if (!fsAuth || !Array.isArray(writes) || writes.length === 0) return { ok: false, skipped: true };
  const normalizedWrites = writes.map((w) => {
    if (w.type === 'delete') return w;
    // Partial updateMask patches already carry exact fields; avoid inflating default fields
    if (Array.isArray(w.updateMask) && w.updateMask.length > 0) return w;
    let data = w.data;
    if (w.collection === 'conversations') data = toConversationDoc(data);
    else if (w.collection === 'messenger_messages') data = toMessageDoc(data);
    else if (w.collection === 'group_members') data = toGroupMemberDoc(data);
    else if (w.collection === 'class_broadcasts') data = toClassBroadcastDoc(data);
    else if (w.collection === 'school_announcements') data = toSchoolAnnouncementDoc(data);
    else if (w.collection === 'user_notifications') data = toUserNotificationDoc(data);
    else if (w.collection === 'notification_preferences') data = toPreferenceDoc(data, w.docId);
    else if (w.collection === 'blocked_users') data = toBlockedUserDoc(data);
    else if (w.collection === 'message_mute_settings') data = toMuteSettingDoc(data);
    else if (w.collection === 'device_tokens') data = toDeviceTokenDoc(data);
    else if (w.collection === 'message_delivery_logs') data = toDeliveryLogDoc(data);
    return { ...w, data };
  });

  const res = await fsCommitWrites(fsAuth, normalizedWrites);
  if (res.ok) return res;

  // Retry non-precondition items individually if batch had a duplicate precondition (409 / ALREADY_EXISTS)
  let written = 0;
  let duplicate = false;
  for (const w of normalizedWrites) {
    try {
      if (w.type === 'delete') {
        await fsDeleteDoc(fsAuth, w.collection, w.docId);
      } else {
        const single = await fsCommitWrites(fsAuth, [w]);
        if (!single.ok) {
          if (single.status === 409) duplicate = true;
          continue;
        }
      }
      written += 1;
    } catch {
      // ignore
    }
  }
  return { ok: written > 0, written, duplicate };
}
