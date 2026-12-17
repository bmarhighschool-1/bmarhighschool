// Pure Web-Standard Central Messenger & Notification Handler for Cloudflare Pages Functions
import {
  fsDeleteDoc,
  fsGetDoc,
  fsListCollection,
  fsRunQuery,
  fsSetDoc,
  readEnv,
  resolveActiveFirebaseConfigWithKV,
  resolveFirestoreAuth,
  sendFcmV1Message,
} from './messengerCore.js';
import {
  canActorAccessConversation,
  canActorAccessNotification,
  canCreateGroupChatCf,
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
  toDeviceTokenDoc,
  toGroupMemberDoc,
  toMessageDoc,
  toMuteSettingDoc,
  toPreferenceDoc,
  toSchoolAnnouncementDoc,
  toUserNotificationDoc,
} from './messengerDocStore.js';
import { resolvePlatformIntegrationsWithKV } from './platformConfig.js';

const encoder = new TextEncoder();

export const STAFF_ROLES_SET = new Set([
  'super_admin',
  'school_admin',
  'head_teacher',
  'teacher',
  'staff',
  'accountant',
  'receptionist',
]);

export const ADMIN_ROLES_SET = new Set(['super_admin', 'school_admin']);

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

export function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Cache-Control': 'no-store',
    },
  });
}

export function normalizeWhitespaceServer(raw = '') {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[\t\u00A0\u200B\u200C\u200D ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function countWordsUnicodeServer(text = '') {
  const clean = normalizeWhitespaceServer(text);
  if (!clean) return 0;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      const segmenter = new Intl.Segmenter('bn', { granularity: 'word' });
      let count = 0;
      for (const seg of segmenter.segment(clean)) {
        if (seg.isWordLike) count += 1;
      }
      if (count > 0) return count;
    }
  } catch {
    // fallback below
  }
  const matches = clean.match(/[\p{L}\p{N}\p{M}]+(?:['’-][\p{L}\p{N}\p{M}]+)*/gu);
  return matches ? matches.length : 0;
}

/**
 * @param {unknown} rawText
 * @param {Record<string, unknown> | null | undefined} [bodyPayload]
 * @param {number} [maxWords]
 */
export function validateTextOnlyServer(rawText, bodyPayload = null, maxWords = 200) {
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

  const normalized = normalizeWhitespaceServer(rawText);
  if (!normalized) {
    return { ok: false, error: 'Message text cannot be empty.', wordCount: 0, text: '' };
  }

  if (
    /<\/?[a-zA-Z][^>]*>/i.test(normalized) ||
    /(?:javascript:|data:text\/html|vbscript:|<script|<iframe|<object|<embed|\bon[a-z]+\s*=)/i.test(normalized)
  ) {
    return {
      ok: false,
      error: 'HTML tags, scripts, or executable content are not allowed in messages.',
      wordCount: 0,
      text: '',
    };
  }

  const wordCount = countWordsUnicodeServer(normalized);
  if (wordCount === 0) {
    return { ok: false, error: 'Message must contain at least 1 word.', wordCount: 0, text: '' };
  }
  if (wordCount > maxWords) {
    return {
      ok: false,
      error: `Message exceeds the strict ${maxWords}-word limit (${wordCount}/${maxWords} words).`,
      wordCount,
      text: normalized,
    };
  }
  if (normalized.length > 4000) {
    return { ok: false, error: 'Message character length exceeds maximum allowed.', wordCount, text: normalized };
  }

  return { ok: true, wordCount, text: normalized };
}

function safeId(raw, fallbackPrefix = 'id') {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
  return clean || `${fallbackPrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function makeDirectConversationId(uidA, uidB) {
  const sorted = [String(uidA || '').trim(), String(uidB || '').trim()].sort();
  return safeId(`dm_${sorted[0]}__${sorted[1]}`, 'dm');
}

function resolveSchoolPolicy(settings = {}) {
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

function canInitiatePersonalChatCf(senderRole, targetRole, policy) {
  const s = String(senderRole || 'student');
  const t = String(targetRole || 'student');
  if (s === 'super_admin') return true;
  if (s === 'school_admin' || s === 'head_teacher') {
    return ['teacher', 'student', 'parent', 'staff', 'accountant', 'receptionist', 'school_admin', 'head_teacher'].includes(t);
  }
  if (s === 'teacher' || s === 'staff' || s === 'accountant' || s === 'receptionist') {
    return ['student', 'teacher', 'parent', 'school_admin', 'head_teacher', 'staff', 'accountant', 'receptionist', 'super_admin'].includes(t);
  }
  if (s === 'parent') {
    if (t === 'school_admin' || t === 'head_teacher') return true;
    if (t === 'teacher') return policy.allowParentToTeacher !== false;
    return false;
  }
  if (s === 'student') {
    if (t === 'teacher') return policy.allowStudentToTeacher !== false;
    if (t === 'student') return policy.allowStudentToStudent === true;
    return false;
  }
  return false;
}

function getActorAliases(actor) {
  return getActorDeskAliases(actor);
}

export function collectTargetPushTokens(snap, targetUids = [], linkedStudentIds = []) {
  const tokens = new Set();
  const pushMap = snap.pushTokensMap && typeof snap.pushTokensMap === 'object' ? snap.pushTokensMap : {};
  const deviceTokens = Array.isArray(snap.deviceTokens) ? snap.deviceTokens : [];

  const keys = new Set([...targetUids, ...linkedStudentIds].map((x) => String(x || '').trim()).filter(Boolean));
  for (const k of keys) {
    const arr = pushMap[k];
    if (Array.isArray(arr)) arr.forEach((t) => t && tokens.add(String(t)));
    if (!k.startsWith('parent_')) {
      const pArr = pushMap[`parent_${k}`];
      if (Array.isArray(pArr)) pArr.forEach((t) => t && tokens.add(String(t)));
    }
  }
  for (const stu of snap.students || []) {
    const sid = String(stu.id || '');
    if (keys.has(sid) || keys.has(String(stu.ownerUid || '')) || keys.has(String(stu.parentUid || ''))) {
      if (Array.isArray(stu.pushTokens)) {
        stu.pushTokens.forEach((t) => t && tokens.add(String(t)));
      }
    }
  }
  for (const tch of snap.teachers || []) {
    const tid = String(tch.id || '');
    if (keys.has(tid) || keys.has(String(tch.ownerUid || ''))) {
      if (Array.isArray(tch.pushTokens)) {
        tch.pushTokens.forEach((t) => t && tokens.add(String(t)));
      }
    }
  }
  for (const dt of deviceTokens) {
    if (dt?.active !== false && (keys.has(String(dt.uid || '')) || keys.has(String(dt.recordId || '')))) {
      if (dt.token) tokens.add(String(dt.token));
    }
  }
  return Array.from(tokens).filter(Boolean);
}

// WebPush VAPID crypto helpers
function base64UrlToUint8Array(base64UrlStr) {
  const clean = String(base64UrlStr || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = '='.repeat((4 - (clean.length % 4)) % 4);
  const raw = atob(clean + pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function uint8ArrayToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function wrapRawP256PrivateKeyToPkcs8(raw32) {
  const prefix = new Uint8Array([
    0x30, 0x81, 0x87, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02,
    0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x04, 0x6d, 0x30, 0x6b, 0x02,
    0x01, 0x01, 0x04, 0x20,
  ]);
  const out = new Uint8Array(prefix.length + raw32.length);
  out.set(prefix, 0);
  out.set(raw32, prefix.length);
  return out;
}

async function createVapidJwt(audienceOrigin, subject, vapidPrivateKeyBase64Url, vapidPublicKeyBase64Url = '') {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = uint8ArrayToBase64Url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = uint8ArrayToBase64Url(
    encoder.encode(
      JSON.stringify({
        aud: audienceOrigin,
        exp: nowSec + 12 * 3600,
        sub: subject && (subject.startsWith('mailto:') || subject.startsWith('https://')) ? subject : 'mailto:admin@school.local',
      })
    )
  );
  const signingInput = `${header}.${payload}`;
  const rawKey = base64UrlToUint8Array(vapidPrivateKeyBase64Url);
  let cryptoKey;
  if (rawKey.length === 32 && vapidPublicKeyBase64Url) {
    const pubRaw = base64UrlToUint8Array(vapidPublicKeyBase64Url);
    if (pubRaw.length === 65 && pubRaw[0] === 4) {
      cryptoKey = await crypto.subtle.importKey(
        'jwk',
        {
          kty: 'EC',
          crv: 'P-256',
          x: uint8ArrayToBase64Url(pubRaw.slice(1, 33)),
          y: uint8ArrayToBase64Url(pubRaw.slice(33, 65)),
          d: uint8ArrayToBase64Url(rawKey),
          ext: true,
        },
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['sign']
      );
    }
  }
  if (!cryptoKey) {
    cryptoKey = await crypto.subtle.importKey(
      'pkcs8',
      rawKey.length === 32 ? wrapRawP256PrivateKeyToPkcs8(rawKey) : rawKey,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign']
    );
  }
  const sigBuf = await crypto.subtle.sign({ name: 'ECDSA', hash: { name: 'SHA-256' } }, cryptoKey, encoder.encode(signingInput));
  return `${signingInput}.${uint8ArrayToBase64Url(new Uint8Array(sigBuf))}`;
}

async function encryptWebPushPayload(subscriptionJson, plaintext) {
  const endpoint = subscriptionJson.endpoint;
  const p256dhBytes = base64UrlToUint8Array(subscriptionJson.keys?.p256dh || '');
  const authSecret = base64UrlToUint8Array(subscriptionJson.keys?.auth || '');
  const receiverKey = await crypto.subtle.importKey('raw', p256dhBytes, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ephemeralPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ephemeralPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeralPair.publicKey));
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: receiverKey }, ephemeralPair.privateKey, 256)
  );
  // RFC 8291 Section 3.3 & 3.4: PRK_key = HMAC(auth_secret, ecdh_secret)
  const authKey = await crypto.subtle.importKey('raw', authSecret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const prkKeyBytes = new Uint8Array(await crypto.subtle.sign('HMAC', authKey, sharedSecret));
  const prkKey = await crypto.subtle.importKey('raw', prkKeyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const keyInfo = new Uint8Array([
    ...encoder.encode('WebPush: info\0'),
    ...p256dhBytes,
    ...ephemeralPubRaw,
    1,
  ]);
  const ikm = new Uint8Array(await crypto.subtle.sign('HMAC', prkKey, keyInfo));

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const saltKey = await crypto.subtle.importKey('raw', salt, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const prkBytes = new Uint8Array(await crypto.subtle.sign('HMAC', saltKey, ikm));
  const prk = await crypto.subtle.importKey('raw', prkBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const cek = new Uint8Array(
    await crypto.subtle.sign('HMAC', prk, new Uint8Array([...encoder.encode('Content-Encoding: aes128gcm\0'), 1]))
  ).slice(0, 16);
  const nonce = new Uint8Array(
    await crypto.subtle.sign('HMAC', prk, new Uint8Array([...encoder.encode('Content-Encoding: nonce\0'), 1]))
  ).slice(0, 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, new Uint8Array([...encoder.encode(plaintext), 2]))
  );
  const header = new Uint8Array(16 + 4 + 1 + ephemeralPubRaw.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = ephemeralPubRaw.length;
  header.set(ephemeralPubRaw, 21);
  const body = new Uint8Array(header.length + ciphertext.length);
  body.set(header, 0);
  body.set(ciphertext, header.length);
  return { endpoint, body };
}

export async function dispatchPushDetailedCf(env, tokensRaw, { title, bodyText, url = '/', data = {} }) {
  const tokens = Array.from(new Set((tokensRaw || []).map((t) => String(t || '').trim()).filter(Boolean)));
  if (tokens.length === 0) return { status: 'None', sentCount: 0, failedCount: 0, invalidTokens: [] };

  const info = await resolvePlatformIntegrationsWithKV(env);
  const vapidPublicKey = String(info.vapidPublicKey || '').trim();
  const vapidPrivateKey = String(info.vapidPrivateKey || '').trim();
  const vapidSubject = String(readEnv(env, 'VAPID_SUBJECT') || 'mailto:admin@school.local').trim();
  const safeTitle = String(title || 'স্কুল নোটিফিকেশন').trim().slice(0, 140) || 'স্কুল নোটিফিকেশন';
  const safeBody = String(bodyText || '').trim().slice(0, 600);
  if (!safeBody) return { status: 'None', sentCount: 0, failedCount: 0, invalidTokens: [] };

  let sentCount = 0;
  let failedCount = 0;
  const invalidTokens = [];

  for (const entry of tokens.slice(0, 40)) {
    if (entry.startsWith('{')) {
      if (!vapidPublicKey || !vapidPrivateKey) {
        failedCount += 1;
        continue;
      }
      try {
        const sub = JSON.parse(entry);
        if (sub && typeof sub.endpoint === 'string' && sub.keys?.p256dh && sub.keys?.auth) {
          const origin = new URL(sub.endpoint).origin;
          const jwt = await createVapidJwt(origin, vapidSubject, vapidPrivateKey, vapidPublicKey);
          const { endpoint, body } = await encryptWebPushPayload(
            sub,
            JSON.stringify({ title: safeTitle, body: safeBody, url, tag: 'school-alert', data: { url, ...data } })
          );
          const resp = await fetch(endpoint, {
            method: 'POST',
            headers: {
              Authorization: `vapid t=${jwt}, k=${vapidPublicKey}`,
              'Content-Encoding': 'aes128gcm',
              'Content-Type': 'application/octet-stream',
              TTL: '86400',
            },
            body,
          });
          if (resp.ok || resp.status === 201) {
            sentCount += 1;
          } else {
            failedCount += 1;
            if (resp.status === 404 || resp.status === 410) invalidTokens.push(entry);
          }
        } else {
          failedCount += 1;
        }
      } catch {
        failedCount += 1;
      }
    } else {
      const v1 = await sendFcmV1Message(env, entry, { title: safeTitle, bodyText: safeBody, url, data });
      if (v1.ok) {
        sentCount += 1;
      } else {
        if (v1.removeToken) invalidTokens.push(entry);
        if (v1.skipped && info.fcmServerKey) {
          try {
            const fcmResp = await fetch('https://fcm.googleapis.com/fcm/send', {
              method: 'POST',
              headers: { Authorization: `key=${info.fcmServerKey}`, 'Content-Type': 'application/json' },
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

export function pruneTokensFromSnap(snap, tokensToRemove = []) {
  if (!tokensToRemove || tokensToRemove.length === 0) return snap;
  const rmSet = new Set(tokensToRemove.map((t) => String(t || '').trim()).filter(Boolean));
  if (rmSet.size === 0) return snap;

  const nextPushMap = { ...(snap.pushTokensMap || {}) };
  for (const [k, arr] of Object.entries(nextPushMap)) {
    if (Array.isArray(arr)) {
      nextPushMap[k] = arr.filter((t) => !rmSet.has(String(t || '').trim()));
    }
  }
  const nextStudents = (snap.students || []).map((s) =>
    Array.isArray(s.pushTokens)
      ? { ...s, pushTokens: s.pushTokens.filter((t) => !rmSet.has(String(t || '').trim())) }
      : s
  );
  const nextTeachers = (snap.teachers || []).map((t) =>
    Array.isArray(t.pushTokens)
      ? { ...t, pushTokens: t.pushTokens.filter((tok) => !rmSet.has(String(tok || '').trim())) }
      : t
  );
  const nextDeviceTokens = (snap.deviceTokens || []).filter((d) => !rmSet.has(String(d.token || '').trim()));

  return {
    ...snap,
    pushTokensMap: nextPushMap,
    students: nextStudents,
    teachers: nextTeachers,
    deviceTokens: nextDeviceTokens,
  };
}

async function resolveMessengerActorCf(request, env, snap, verifyPortalToken, resolveCfPortalPermissionsLive) {
  const portalSess = await verifyPortalToken(request, env);
  if (portalSess) {
    const rawRole = String(portalSess.role || 'student');
    const permRole = rawRole === 'super_admin' ? 'school_admin' : rawRole;
    const perms = await resolveCfPortalPermissionsLive(
      env,
      { uid: portalSess.uid, userId: portalSess.userId, role: permRole },
      snap
    );
    const matchedTeacher = (snap.teachers || []).find(
      (t) => String(t.id || '') === String(portalSess.recordId || '')
    );
    const assignedClasses = matchedTeacher
      ? Array.isArray(matchedTeacher.assignedClasses)
        ? matchedTeacher.assignedClasses.map((c) => String(c || '').trim()).filter(Boolean)
        : []
      : portalSess.className
        ? [String(portalSess.className).trim()].filter(Boolean)
        : [];
    const linkedStudentIds = Array.from(
      new Set([
        ...(Array.isArray(portalSess.linkedStudentIds) ? portalSess.linkedStudentIds : []),
        ...(Array.isArray(matchedTeacher?.linkedStudentIds) ? matchedTeacher.linkedStudentIds : []),
      ].map((v) => String(v || '').trim()).filter(Boolean))
    );
    return {
      kind: 'portal',
      uid: portalSess.uid,
      userId: portalSess.userId,
      email: `${portalSess.userId}@portal.local`,
      role: rawRole,
      isPrimarySuperAdmin: rawRole === 'super_admin',
      displayName: portalSess.displayName || portalSess.userId,
      recordId: portalSess.recordId,
      linkedStudentIds,
      assignedClasses,
      perms,
    };
  }

  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ') || authHeader.length < 20) return null;
  const idToken = authHeader.slice(7).trim();
  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  if (!activeFb.configured || !activeFb.config?.apiKey) return null;

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(activeFb.config.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    const u = data.users?.[0];
    if (!u?.localId) return null;

    const uid = String(u.localId);
    const email = String(u.email || '').trim();
    const superAdminEmail = String(env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
    const isPrimarySuper = Boolean(superAdminEmail && email.toLowerCase() === superAdminEmail);

    const fsAuth = await resolveFirestoreAuth(env, idToken);
    let userDoc = null;
    if (fsAuth) {
      userDoc = await fsGetDoc(fsAuth, 'users', uid).catch(() => null);
      if (!userDoc) {
        const adminDoc = await fsGetDoc(fsAuth, 'admins', uid).catch(() => null);
        if (adminDoc && adminDoc.active !== false) userDoc = adminDoc;
      }
    }
    if (userDoc?.accountStatus === 'disabled' || u.disabled) return null;

    const role = isPrimarySuper ? 'super_admin' : String(userDoc?.role || 'student');
    const linkedTeacherId = String(userDoc?.linkedTeacherId || '');
    const matchedTeacher = (snap.teachers || []).find(
      (t) => (linkedTeacherId && String(t.id || '') === linkedTeacherId) || String(t.ownerUid || '') === uid
    );
    const linkedByStu = (snap.students || [])
      .filter((s) => String(s.parentUid || '') === uid || (role === 'student' && String(s.ownerUid || '') === uid))
      .map((s) => String(s.id || ''));

    const linkedStudentIds = Array.from(
      new Set([
        ...(Array.isArray(userDoc?.linkedStudentIds) ? userDoc.linkedStudentIds : []),
        ...(userDoc?.linkedStudentId ? [userDoc.linkedStudentId] : []),
        ...(Array.isArray(matchedTeacher?.linkedStudentIds) ? matchedTeacher.linkedStudentIds : []),
        ...linkedByStu,
      ].map((v) => String(v || '').trim()).filter(Boolean))
    );

    const assignedClasses = Array.isArray(matchedTeacher?.assignedClasses)
      ? matchedTeacher.assignedClasses.map((c) => String(c || '').trim()).filter(Boolean)
      : Array.isArray(userDoc?.assignedClasses)
        ? userDoc.assignedClasses.map((c) => String(c || '').trim()).filter(Boolean)
        : [];

    const perms = await resolveCfPortalPermissionsLive(
      env,
      { uid, userId: String(userDoc?.userId || email), role: role === 'super_admin' ? 'school_admin' : role },
      snap,
      idToken
    );

    return {
      kind: 'firebase',
      uid,
      userId: String(userDoc?.userId || email),
      email,
      role,
      isPrimarySuperAdmin: isPrimarySuper,
      displayName: String(userDoc?.displayName || u.displayName || email || uid),
      recordId: linkedTeacherId || linkedStudentIds[0] || uid,
      linkedStudentIds,
      assignedClasses,
      perms,
      idToken,
    };
  } catch {
    return null;
  }
}

function buildDirectoryCf(actor, snap, policy, fsUsers = []) {
  const list = [];
  const seen = new Set();
  const actorAliases = new Set(getActorAliases(actor));
  const assignedNorm = new Set(
    resolveAuthoritativeTeacherClasses(actor, snap, fsUsers).map((c) => normalizeClassToken(c))
  );

  const pushEntry = (item) => {
    if (!item || !item.uid || actorAliases.has(item.uid) || (item.recordId && actorAliases.has(item.recordId))) return;
    if (!canInitiatePersonalChatCf(actor.role, item.role, policy)) return;
    if (seen.has(item.uid)) return;
    seen.add(item.uid);
    list.push(item);
  };

  // School Admin virtual desk (distinct from Head Teacher desk)
  if (actor.role === 'parent' || actor.role === 'teacher' || actor.role === 'staff' || actor.role === 'head_teacher') {
    pushEntry({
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
    const rType = String(t.roleType || 'teacher');
    if (rType === 'scanner' || rType === 'parent' || t.status === 'Inactive') continue;
    if (rType === 'head_teacher') hasExplicitHeadTeacher = true;
    const uid = String(t.ownerUid || `cred_${rType}_${t.id}`);
    pushEntry({
      uid,
      recordId: String(t.id || ''),
      nameBn: String(t.nameBn || t.nameEn || 'Staff'),
      nameEn: String(t.nameEn || t.nameBn || 'Staff'),
      role: rType,
      designation: String(t.designationBn || t.designationEn || rType),
      assignedClasses: Array.isArray(t.assignedClasses) ? t.assignedClasses : [],
    });
  }

  // Head Teacher virtual desk (completely isolated from School Admin Inbox)
  if (!hasExplicitHeadTeacher && ['parent', 'teacher', 'student', 'school_admin', 'super_admin'].includes(actor.role)) {
    pushEntry({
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
    // Enforce assignedClass filter on directory for Teachers
    if (actor.role === 'teacher') {
      if (assignedNorm.size === 0 || !assignedNorm.has(normalizeClassToken(s.className))) {
        continue;
      }
    }
    const stuUid = String(s.ownerUid || `cred_student_${s.id}`);
    pushEntry({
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

    // Emit ONLY verified linked parent accounts (no ghost synthetic cred_parent_parent_<id> fabrication)
    const verifiedParents = byStudent.get(String(s.id)) || [];
    const stuNameBn = String(s.nameBn || s.nameEn || 'শিক্ষার্থী');
    const stuNameEn = String(s.nameEn || s.nameBn || 'Student');
    for (const vp of verifiedParents) {
      pushEntry({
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

function getBlockedSetForPair(snap, actorAliasesSet, peerUid) {
  const blocks = Array.isArray(snap.blockedUsers) ? snap.blockedUsers : [];
  return blocks.find(
    (b) =>
      b.active !== false &&
      ((actorAliasesSet.has(String(b.blockerUid || '')) && b.blockedUid === peerUid) ||
        (b.blockerUid === peerUid && actorAliasesSet.has(String(b.blockedUid || ''))))
  );
}

function resolveNotificationTargetsMuteAndPush(snap, targetUid, senderUid, category, conversationId = '') {
  const blocks = Array.isArray(snap.blockedUsers) ? snap.blockedUsers : [];
  const isOfficial = category === 'official_announcement' || category === 'system' || category === 'gate_in' || category === 'gate_out' || category === 'notice';
  const blockedPersonal = !isOfficial && blocks.some(
    (b) => b.active !== false && b.blockerUid === targetUid && b.blockedUid === senderUid
  );
  if (blockedPersonal) {
    return { blocked: true, suppressPush: true, suppressSound: true };
  }

  const prefs = Array.isArray(snap.notificationPreferences) ? snap.notificationPreferences : [];
  const userPref = prefs.find((p) => p.uid === targetUid || p.id === targetUid);
  if (userPref?.muteAll) return { blocked: false, suppressPush: true, suppressSound: true };
  if (Array.isArray(userPref?.mutedCategories) && userPref.mutedCategories.includes(category)) {
    return { blocked: false, suppressPush: true, suppressSound: true };
  }

  const mutes = Array.isArray(snap.messageMuteSettings) ? snap.messageMuteSettings : [];
  const now = Date.now();
  const activeMute = mutes.find((m) => {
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

async function syncDocToFirestoreBestEffort(env, collectionName, docId, dataObj, fallbackIdToken = '') {
  try {
    const fsAuth = await resolveFirestoreAuth(env, fallbackIdToken);
    if (!fsAuth) return false;
    const res = await syncMessengerWritesBestEffort(fsAuth, [{ collection: collectionName, docId, data: dataObj }]);
    return Boolean(res.ok);
  } catch {
    return false;
  }
}

export async function recordGateScanNotificationsCf({
  env,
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
  personCode,
  personNameBn,
  personNameEn,
  messageBn,
  messageEn,
}) {
  const policy = resolveSchoolPolicy(snap.settings);
  const category = eventType === 'Exit' ? 'gate_out' : 'gate_in';
  const cfgKey = holderType === 'student' ? (eventType === 'Exit' ? 'gate_out' : 'gate_in') : 'staff_scan';
  const typeCfg = policy.messageTypes?.[cfgKey];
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

  const schoolName = String(snap.settings?.nameBn || 'স্কুল অ্যালার্ট');
  const titleBn = eventType === 'Exit' ? `গেট আউট অ্যালার্ট — ${schoolName}` : `গেট ইন অ্যালার্ট — ${schoolName}`;
  const titleEn = eventType === 'Exit' ? `Gate Out Alert` : `Gate In Alert`;
  const targetTokens = new Set();
  const fsWrites = [];

  if (holderType === 'student' && student) {
    const fsAuth = await resolveFirestoreAuth(env).catch(() => null);
    const fsUsers = await fetchAllFsUsersBestEffort(fsAuth);
    const { byStudent } = resolveVerifiedParentsMap(snap, fsUsers);
    const stuUid = String(student.ownerUid || `cred_student_${student.id}`);
    const verifiedParents = byStudent.get(String(student.id)) || [];

    const targets = [{ uid: stuUid, role: 'student', studentId: String(student.id) }];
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
    collectTargetPushTokens(snap, targets.map((t) => t.uid), [String(student.id)]).forEach((t) => targetTokens.add(t));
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
    collectTargetPushTokens(snap, [tUid, String(teacher.id)]).forEach((t) => targetTokens.add(t));
  }

  // Optional School Admin notification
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
  let nextSnap = {
    ...snap,
    userNotifications: userNotifs,
    deliveryLogs,
  };

  if (pushEnabled && targetTokens.size > 0) {
    const res = await dispatchPushDetailedCf(env, Array.from(targetTokens), {
      title: titleBn,
      bodyText: messageBn,
      url: `/?openMessenger=1&category=${encodeURIComponent(category)}`,
      data: { category, studentId: student ? String(student.id) : '', eventTime: eventTimeIso },
    });
    pushStatus = res.status;
    if (res.invalidTokens.length > 0) {
      nextSnap = pruneTokensFromSnap(nextSnap, res.invalidTokens);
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

  const fsAuth = await resolveFirestoreAuth(env).catch(() => null);
  if (fsAuth && fsWrites.length > 0) {
    await syncMessengerWritesBestEffort(fsAuth, fsWrites);
  }

  return { snap: nextSnap, pushStatus };
}

/**
 * @param {{
 *   request: Request;
 *   env: any;
 *   route: string;
 *   method: string;
 *   snap: any;
 *   writeSnap: (next: any) => Promise<void>;
 *   readPending?: () => Promise<any[]>;
 *   writePending?: (items: any[]) => Promise<void>;
 *   verifyPortalToken: (...args: any[]) => any;
 *   resolveCfPortalPermissionsLive: (...args: any[]) => Promise<any>;
 * }} ctx
 */
export async function handleCentralMessengerCf({
  request,
  env,
  route,
  method,
  snap,
  writeSnap,
  readPending,
  writePending,
  verifyPortalToken,
  resolveCfPortalPermissionsLive,
}) {
  // 0. Unified Push Token Register OR Logout Remove (/portal/push-token)
  if (route === '/portal/push-token' && (method === 'POST' || method === 'DELETE')) {
    const actor = await resolveMessengerActorCf(request, env, snap, verifyPortalToken, resolveCfPortalPermissionsLive);
    if (!actor) return jsonResp({ error: 'Authentication required to manage push tokens.' }, 401);

    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    const action = method === 'DELETE' || body.action === 'remove' ? 'remove' : 'register';
    const rawTokens = Array.isArray(body.tokens)
      ? body.tokens.map((t) => String(t || '').trim()).filter((t) => t && t.length <= 1500)
      : typeof body.token === 'string' && body.token.trim()
        ? [body.token.trim().slice(0, 1500)]
        : [];
    if (rawTokens.length === 0) return jsonResp({ error: 'Push token required.' }, 400);

    const nowIso = new Date().toISOString();
    if (action === 'remove') {
      const cleanedSnap = pruneTokensFromSnap(snap, rawTokens);
      await writeSnap(cleanedSnap);
      return jsonResp({ ok: true, removed: rawTokens.length });
    }

    const targetIds = new Set(getActorAliases(actor));
    if (typeof body.studentId === 'string' && body.studentId.trim()) targetIds.add(body.studentId.trim());
    if (typeof body.teacherId === 'string' && body.teacherId.trim()) targetIds.add(body.teacherId.trim());

    const nextPushMap = { ...(snap.pushTokensMap || {}) };
    const nextStudents = [...(snap.students || [])];
    const nextTeachers = [...(snap.teachers || [])];
    const nextDeviceTokens = [...(snap.deviceTokens || [])];

    const mergeArr = (arr) => Array.from(new Set([...rawTokens, ...(Array.isArray(arr) ? arr : [])].filter(Boolean))).slice(0, 12);

    for (const tid of targetIds) {
      nextPushMap[tid] = mergeArr(nextPushMap[tid]);
      const sIdx = nextStudents.findIndex((s) => String(s.id || '') === tid);
      if (sIdx >= 0) nextStudents[sIdx] = { ...nextStudents[sIdx], pushTokens: mergeArr(nextStudents[sIdx].pushTokens) };
      const tIdx = nextTeachers.findIndex((t) => String(t.id || '') === tid);
      if (tIdx >= 0) nextTeachers[tIdx] = { ...nextTeachers[tIdx], pushTokens: mergeArr(nextTeachers[tIdx].pushTokens) };
    }

    for (const tok of rawTokens) {
      const dtId = safeId(`dt_${actor.uid}_${tok.slice(-16)}`, 'dt');
      const rec = {
        id: dtId,
        uid: actor.uid,
        recordId: actor.recordId || '',
        role: actor.role,
        token: tok,
        platform: body.platform === 'android' || body.platform === 'ios' ? body.platform : 'web',
        tokenType: tok.startsWith('{') ? 'webpush_vapid' : 'fcm_v1',
        active: true,
        updatedAt: nowIso,
      };
      const idx = nextDeviceTokens.findIndex((d) => d.id === dtId || d.token === tok);
      if (idx >= 0) nextDeviceTokens[idx] = rec;
      else nextDeviceTokens.unshift(rec);
      await syncDocToFirestoreBestEffort(env, 'device_tokens', dtId, rec, actor.idToken);
    }

    await writeSnap({
      ...snap,
      pushTokensMap: nextPushMap,
      students: nextStudents,
      teachers: nextTeachers,
      deviceTokens: nextDeviceTokens.slice(0, 500),
    });
    return jsonResp({ ok: true, registered: rawTokens.length });
  }

  if (!route.startsWith('/central-messenger/')) {
    return null;
  }

  const actor = await resolveMessengerActorCf(request, env, snap, verifyPortalToken, resolveCfPortalPermissionsLive);
  if (!actor) {
    return jsonResp({ error: 'Authentication required for Central Messenger.' }, 401);
  }

  const policy = resolveSchoolPolicy(snap.settings);
  const actorAliases = new Set(getActorAliases(actor));
  const isAdmin = isSchoolAdminActor(actor);
  const isAdminOrHead = isAdmin || isHeadTeacherActor(actor);

  const fsAuth = await resolveFirestoreAuth(env, actor.idToken || '').catch(() => null);
  const fsUsers = await fetchAllFsUsersBestEffort(fsAuth);

  let body = {};
  if (method === 'POST' || method === 'DELETE') {
    try {
      body = await request.json();
    } catch {
      body = {};
    }
  }

  // 1. GET /central-messenger/bootstrap (Firestore Document-Based First + Snapshot Merge, No Hard 1500/800 Truncation)
  if (method === 'GET' && route === '/central-messenger/bootstrap') {
    const convMap = new Map();
    for (const c of [...(snap.conversations || []), ...(snap.messengerConversations || [])]) {
      if (canActorAccessConversation(c, actor)) convMap.set(String(c.id), c);
    }
    if (fsAuth) {
      const fsConvRes = await queryActorConversationsFromFs(fsAuth, actor);
      if (fsConvRes.ok) {
        for (const c of fsConvRes.docs) convMap.set(String(c.id), c);
      }
    }
    const conversations = Array.from(convMap.values()).sort((a, b) =>
      String(b.updatedAt || b.lastMessageAt || '').localeCompare(String(a.updatedAt || a.lastMessageAt || ''))
    );
    const convIds = new Set(conversations.map((c) => String(c.id || '')));

    // Load latest page per active conversation so historical threads never get clipped by a global 1500 limit
    const messages = [];
    const msgSeen = new Set();
    const conversationMessageMeta = {};
    for (const c of conversations.slice(0, 25)) {
      const pageRes = await queryConversationMessagesPaginated({
        fsAuth,
        snap,
        actor,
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
    // Include any snapshot messages for conversations beyond top 25
    for (const m of snap.messengerMessages || []) {
      if (convIds.has(String(m.conversationId || '')) && !msgSeen.has(String(m.id))) {
        msgSeen.add(String(m.id));
        messages.push(m);
      }
    }
    messages.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    const bootStamp = await stampDeliveredReceipts({ fsAuth, snap, actor, messages });
    const deliveredMessages = bootStamp.messages;
    if (bootStamp.nextSnap) {
      await writeSnap(bootStamp.nextSnap);
    }

    // Active group members for actor's group conversations
    let groupMembers = (snap.groupMembers || []).filter(
      (gm) => convIds.has(String(gm.groupId || gm.conversationId || ''))
    );
    if (fsAuth && conversations.some((c) => c.type === 'group')) {
      const fsGm = await fsListCollection(fsAuth, 'group_members', 500).catch(() => []);
      const gmMap = new Map();
      for (const gm of groupMembers) gmMap.set(String(gm.id), gm);
      for (const gm of fsGm) {
        if (convIds.has(String(gm.conversationId || gm.groupId || ''))) gmMap.set(String(gm.id), gm);
      }
      groupMembers = Array.from(gmMap.values());
    }

    // Class Broadcasts scoped strictly to assignedClasses for Teachers
    const teacherClassesNorm = new Set(
      resolveAuthoritativeTeacherClasses(actor, snap, fsUsers).map((c) => normalizeClassToken(c))
    );
    const cbMap = new Map();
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
          (s) => actorAliases.has(String(s.id || '')) || actorAliases.has(String(s.ownerUid || ''))
        );
        if (
          (Array.isArray(cb.recipientUids) && cb.recipientUids.some((u) => actorAliases.has(String(u)))) ||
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

    const blkMap = new Map();
    for (const b of snap.blockedUsers || []) {
      if (b.active !== false && actorAliases.has(String(b.blockerUid || ''))) blkMap.set(String(b.id), b);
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
    const blockedSenderSet = new Set(blockedUsers.filter((b) => b.active !== false).map((b) => String(b.blockedUid || '')));

    const notifPage = await queryActorNotificationsPaginated({
      fsAuth,
      snap,
      actor,
      limit: 60,
    });
    const userNotifications = notifPage.notifications.filter((n) => {
      const isOfficial = n.isOfficialSchoolMessage || ['official_announcement', 'system', 'gate_in', 'gate_out', 'notice'].includes(String(n.category || ''));
      if (!isOfficial && blockedSenderSet.has(String(n.senderUid || ''))) return false;
      return canActorAccessNotification(n, actor);
    });

    let fsPref = null;
    if (fsAuth) {
      fsPref = await fsGetDoc(fsAuth, 'notification_preferences', String(actor.uid).replace(/[^a-zA-Z0-9_-]/g, '_')).catch(() => null);
    }
    const rawPref = fsPref || (snap.notificationPreferences || []).find((p) => actorAliases.has(String(p.uid || p.id || ''))) || {
      uid: actor.uid,
      soundEnabled: true,
      selectedPreset: 'default_chime',
      volume: 75,
      muteAll: false,
      mutedCategories: [],
    };
    const notificationPreference = toPreferenceDoc(rawPref, actor.uid);

    const muteMap = new Map();
    for (const m of snap.messageMuteSettings || []) {
      if (actorAliases.has(String(m.ownerUid || ''))) muteMap.set(String(m.id), m);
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

    const categoryUnreadCounts = {};
    let totalUnread = 0;
    for (const c of conversations) {
      const uMap = c.unreadByUid && typeof c.unreadByUid === 'object' ? c.unreadByUid : {};
      let cUnread = 0;
      for (const alias of actorAliases) cUnread += Number(uMap[alias] || 0);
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
    const annMap = new Map();
    for (const a of annSource) if (a?.id) annMap.set(String(a.id), a);
    const allAnns = Array.from(annMap.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    const schoolAnnouncements = isAdminOrHead
      ? allAnns
      : allAnns.filter((a) => userNotifications.some((un) => (un.relatedDocId || un.announcementId) === a.id));

    const logsSource = isAdminOrHead || STAFF_ROLES_SET.has(actor.role)
      ? fsAuth
        ? [...(await fsListCollection(fsAuth, 'message_delivery_logs', 300).catch(() => [])), ...(snap.deliveryLogs || [])]
        : snap.deliveryLogs || []
      : [];
    const dlogMap = new Map();
    for (const lg of logsSource) if (lg?.id) dlogMap.set(String(lg.id), lg);
    const deliveryLogs = Array.from(dlogMap.values())
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 300);

    return jsonResp({
      ok: true,
      storageMode: fsAuth ? 'firestore_documents' : 'kv_snapshot',
      actor: {
        uid: actor.uid,
        role: actor.role,
        displayName: actor.displayName,
        recordId: actor.recordId,
        assignedClasses: resolveAuthoritativeTeacherClasses(actor, snap, fsUsers),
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
      directory: buildDirectoryCf(actor, snap, policy, fsUsers),
      unreadCount: totalUnread,
      categoryUnreadCounts,
      syncedAt: new Date().toISOString(),
    });
  }

  // 1b. GET /central-messenger/messages?conversationId=...&cursor=...&limit=40 (Cursor Pagination)
  if (method === 'GET' && route === '/central-messenger/messages') {
    const url = new URL(request.url);
    const conversationId = String(url.searchParams.get('conversationId') || '').trim();
    const cursor = String(url.searchParams.get('cursor') || '').trim();
    const limit = Number(url.searchParams.get('limit') || 40);
    if (!conversationId) return jsonResp({ error: 'conversationId required.' }, 400);

    let conv = (snap.conversations || []).find((c) => c.id === conversationId) || null;
    if (!conv && fsAuth) {
      conv = await fsGetDoc(fsAuth, 'conversations', conversationId).catch(() => null);
    }
    if (!conv) return jsonResp({ error: 'Conversation not found.' }, 404);
    if (!canActorAccessConversation(conv, actor)) {
      return jsonResp({ error: 'Access denied to this conversation.' }, 403);
    }

    const page = await queryConversationMessagesPaginated({
      fsAuth,
      snap,
      actor,
      conversationId,
      cursor,
      limit,
    });
    const stampRes = await stampDeliveredReceipts({ fsAuth, snap, actor, messages: page.messages });
    if (stampRes.nextSnap) {
      await writeSnap(stampRes.nextSnap);
    }
    return jsonResp({ ok: true, ...page, messages: stampRes.messages });
  }

  // 1c. GET /central-messenger/notifications?cursor=...&limit=40&category=...
  if (method === 'GET' && route === '/central-messenger/notifications') {
    const url = new URL(request.url);
    const cursor = String(url.searchParams.get('cursor') || '').trim();
    const limit = Number(url.searchParams.get('limit') || 40);
    const category = String(url.searchParams.get('category') || '').trim();
    const page = await queryActorNotificationsPaginated({
      fsAuth,
      snap,
      actor,
      cursor,
      limit,
      category,
    });
    return jsonResp({ ok: true, ...page });
  }

  // 1d. GET /central-messenger/sync?since=... (Incremental Background Delta Sync)
  if (method === 'GET' && route === '/central-messenger/sync') {
    const url = new URL(request.url);
    const since = String(url.searchParams.get('since') || '').trim();
    const delta = await queryMessengerDeltaSync({ fsAuth, snap, actor, since });
    if (delta._stampedSnap) {
      await writeSnap(delta._stampedSnap);
    }
    const { _stampedSnap, ...cleanDelta } = delta;
    return jsonResp(cleanDelta);
  }

  // 1e. GET /central-messenger/migration-status & POST /central-messenger/migrate-backfill
  if (method === 'GET' && route === '/central-messenger/migration-status') {
    if (!isAdminOrHead) {
      return jsonResp({ error: 'Admin or Head Teacher authorization required.' }, 403);
    }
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
    return jsonResp({ ok: true, ...dryReport, firestoreCounts });
  }

  if (method === 'POST' && route === '/central-messenger/migrate-backfill') {
    if (!isAdmin) {
      return jsonResp({ error: 'School Admin or Super Admin required to execute historical migration.' }, 403);
    }
    const report = await runHistoricalBackfill({
      fsAuth,
      snap,
      writeSnap,
      dryRun: Boolean(body.dryRun),
    });
    return jsonResp({ ok: true, report });
  }

  // 2. POST /central-messenger/conversation (Direct & Active Group Chat Creation)
  if (method === 'POST' && route === '/central-messenger/conversation') {
    const type = body.type === 'group' ? 'group' : 'direct';
    const nowIso = new Date().toISOString();
    const conversations = [...(snap.conversations || [])];

    if (type === 'group') {
      if (!canCreateGroupChatCf(actor.role, policy)) {
        return jsonResp({ error: 'আপনার রোলের জন্য নতুন গ্রুপ তৈরি করার অনুমতি নেই।' }, 403);
      }
      const titleCheck = validateTextOnlyServer(body.title || body.name || '', null, 25);
      if (!titleCheck.ok) {
        return jsonResp({ error: `Group name: ${titleCheck.error}` }, 400);
      }
      const rawMembers = Array.isArray(body.members)
        ? body.members
        : Array.isArray(body.memberUids)
          ? body.memberUids.map((u) => ({ uid: String(u || '') }))
          : [];
      const participantUids = [actor.uid];
      const participantNames = { [actor.uid]: actor.displayName };
      const participantRoles = { [actor.uid]: actor.role };
      const unreadByUid = { [actor.uid]: 0 };

      for (const rm of rawMembers) {
        const mUid = String(rm?.uid || '').trim();
        if (!mUid || mUid === actor.uid || participantUids.includes(mUid)) continue;
        const mRole = String(rm?.role || 'teacher').trim();
        const mName = String(rm?.name || mUid).trim().slice(0, 120);
        const teacherCheck = canTeacherDirectMessageTarget(actor, mUid, mRole, snap, fsUsers);
        if (!teacherCheck.allowed) {
          return jsonResp({ error: teacherCheck.error || `Cannot add ${mName}: outside your assigned classes.` }, 403);
        }
        participantUids.push(mUid);
        participantNames[mUid] = mName;
        participantRoles[mUid] = mRole;
        unreadByUid[mUid] = 0;
      }

      if (participantUids.length < 2) {
        return jsonResp({ error: 'গ্রুপ তৈরি করতে কমপক্ষে আরও একজন সদস্য নির্বাচন করুন।' }, 400);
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

      const fsWrites = [{ collection: 'conversations', docId: convId, data: convPayload, currentDocument: { exists: false } }];
      const newMembers = [];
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
      await writeSnap({ ...snap, conversations, groupMembers: nextGroupMembers });
      return jsonResp({ ok: true, conversation: newConv, groupMembers: newMembers });
    }

    const targetUid = String(body.targetUid || '').trim();
    const targetRole = String(body.targetRole || 'teacher').trim();
    const targetName = String(body.targetName || 'User').trim().slice(0, 120);
    if (!targetUid) return jsonResp({ error: 'targetUid required.' }, 400);
    if (!canInitiatePersonalChatCf(actor.role, targetRole, policy)) {
      return jsonResp({ error: 'Personal messaging between your role and this user is restricted by school policy.' }, 403);
    }

    // Enforce Teacher assignedClass restriction on direct chats with students/parents
    const teacherCheck = canTeacherDirectMessageTarget(actor, targetUid, targetRole, snap, fsUsers);
    if (!teacherCheck.allowed) {
      return jsonResp({ error: teacherCheck.error || 'Permission denied outside assigned classes.' }, 403);
    }

    const convId = makeDirectConversationId(actor.uid, targetUid);
    let existing = conversations.find((c) => c.id === convId);
    if (!existing && fsAuth) {
      existing = await fsGetDoc(fsAuth, 'conversations', convId).catch(() => null);
    }
    if (existing) {
      return jsonResp({ ok: true, conversation: existing });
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
    await writeSnap({ ...snap, conversations });
    await syncDocToFirestoreBestEffort(env, 'conversations', convId, newConv, actor.idToken);
    return jsonResp({ ok: true, conversation: newConv });
  }

  // 3. POST /central-messenger/group-member (Add/Remove/Set Role/Leave Active Group)
  if (method === 'POST' && route === '/central-messenger/group-member') {
    const conversationId = String(body.conversationId || body.groupId || '').trim();
    const action = ['add', 'remove', 'set_role', 'leave'].includes(String(body.action))
      ? String(body.action)
      : 'add';
    const targetUid = action === 'leave' ? actor.uid : String(body.targetUid || '').trim();
    if (!conversationId || !targetUid) {
      return jsonResp({ error: 'conversationId and targetUid are required.' }, 400);
    }

    const conversations = [...(snap.conversations || [])];
    const convIdx = conversations.findIndex((c) => c.id === conversationId);
    let conv = convIdx >= 0 ? { ...conversations[convIdx] } : null;
    if (!conv && fsAuth) {
      conv = await fsGetDoc(fsAuth, 'conversations', conversationId).catch(() => null);
    }
    if (!conv || conv.type !== 'group') {
      return jsonResp({ error: 'Group conversation not found.' }, 404);
    }

    const existingAdmins = new Set(
      Array.isArray(conv.adminUids) && conv.adminUids.length > 0
        ? conv.adminUids.map(String)
        : conv.createdBy
          ? [String(conv.createdBy)]
          : []
    );
    const isGroupAdmin = existingAdmins.has(actor.uid) || isAdminOrHead;
    if (action !== 'leave' && !isGroupAdmin) {
      return jsonResp({ error: 'শুধু গ্রুপ অ্যাডমিন বা স্কুল প্রধান সদস্য পরিবর্তন করতে পারবেন।' }, 403);
    }
    if (action === 'leave' && !canActorAccessConversation(conv, actor)) {
      return jsonResp({ error: 'You are not a member of this group.' }, 403);
    }

    const nowIso = new Date().toISOString();
    let participantUids = Array.isArray(conv.participantUids) ? [...conv.participantUids.map(String)] : [];
    const participantNames = { ...(conv.participantNames || {}) };
    const participantRoles = { ...(conv.participantRoles || {}) };
    const unreadByUid = { ...(conv.unreadByUid || {}) };
    let groupMembers = [...(snap.groupMembers || [])];
    const fsWrites = [];
    const gmId = safeId(`gm_${conversationId}_${targetUid}`, 'gm');

    if (action === 'add') {
      const targetName = String(body.targetName || targetUid).trim().slice(0, 120);
      const targetRole = String(body.targetRole || 'teacher').trim();
      const teacherCheck = canTeacherDirectMessageTarget(actor, targetUid, targetRole, snap, fsUsers);
      if (!teacherCheck.allowed) {
        return jsonResp({ error: teacherCheck.error || 'Cannot add member outside assigned classes.' }, 403);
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
    await writeSnap({ ...snap, conversations, groupMembers });
    return jsonResp({
      ok: true,
      conversation: updatedConv,
      groupMembers: groupMembers.filter((m) => String(m.conversationId || m.groupId) === conversationId),
    });
  }

  // 4. POST /central-messenger/send (Personal DM, Active Group Chat & Teacher Class Broadcast)
  if (method === 'POST' && route === '/central-messenger/send') {
    const kind = body.kind === 'class_broadcast' ? 'class_broadcast' : body.kind === 'group' ? 'group' : 'direct';

    const check = validateTextOnlyServer(body.text, body, 200);
    if (!check.ok) {
      return jsonResp({ error: check.error, wordCount: check.wordCount }, 400);
    }

    const nowIso = new Date().toISOString();
    const clientMessageId = safeId(body.clientMessageId || `cm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, 'cm');
    const eventTime = typeof body.clientCreatedAt === 'string' && body.clientCreatedAt ? body.clientCreatedAt : nowIso;
    const messages = [...(snap.messengerMessages || [])];

    // Deduplicate offline/retry double-submissions by clientMessageId (snapshot + Firestore)
    let existingDup = messages.find((m) => m.clientMessageId === clientMessageId || m.id === clientMessageId);
    if (!existingDup && fsAuth) {
      existingDup = await fsGetDoc(fsAuth, 'messenger_messages', clientMessageId).catch(() => null);
    }
    if (existingDup) {
      return jsonResp({ ok: true, deduplicated: true, message: existingDup });
    }

    const conversations = [...(snap.conversations || [])];
    const userNotifs = [...(snap.userNotifications || [])];
    const deliveryLogs = [...(snap.deliveryLogs || [])];
    const classBroadcasts = [...(snap.classBroadcasts || [])];

    // Case A: Teacher Class Broadcast
    if (kind === 'class_broadcast') {
      if (!isAdmin && actor.role !== 'teacher') {
        return jsonResp({ error: 'Only assigned Teachers or School Admins can send Class Broadcasts.' }, 403);
      }
      const className = String(body.className || '').trim();
      const section = String(body.section || '').trim();
      const includeParents = Boolean(body.includeParents) && policy.allowTeacherClassBroadcastParentCopy !== false;
      if (!className) return jsonResp({ error: 'Class selection is required.' }, 400);

      // Deduplicate broadcast retry by clientMessageId
      if (classBroadcasts.some((cb) => cb.clientMessageId === clientMessageId)) {
        return jsonResp({ ok: true, deduplicated: true });
      }

      if (!isAdmin) {
        const assigned = resolveAuthoritativeTeacherClasses(actor, snap, fsUsers);
        const assignedNorm = new Set(assigned.map((c) => normalizeClassToken(c)));
        if (assignedNorm.size === 0 || !assignedNorm.has(normalizeClassToken(className))) {
          return jsonResp({ error: `Permission denied: you are not assigned to ${className}.` }, 403);
        }
      }

      const matchingStudents = (snap.students || []).filter(
        (s) =>
          s.status !== 'Transferred' &&
          s.status !== 'Archived' &&
          normalizeClassToken(s.className) === normalizeClassToken(className) &&
          (!section || normalizeClassToken(s.section) === normalizeClassToken(section))
      );
      if (matchingStudents.length === 0) {
        return jsonResp({ error: 'No active students found in the selected class/section.' }, 400);
      }

      const bcId = safeId(`bc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'bc');
      const bcConvId = safeId(`cb_${normalizeClassToken(className)}_${normalizeClassToken(section || 'all')}`, 'cb');
      const resolvedRec = resolveVerifiedRecipientsForStudents(matchingStudents, snap, fsUsers, includeParents);
      const tokenSet = new Set();
      const fsWrites = [];

      const recipientRoleMap = new Map();
      const studentIdByUid = new Map();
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

        const prefState = resolveNotificationTargetsMuteAndPush(snap, rUid, actor.uid, 'class_broadcast');
        if (!prefState.suppressPush) {
          collectTargetPushTokens(snap, [rUid], stuId ? [stuId] : []).forEach((t) => tokenSet.add(t));
        }
      }

      let pushRes = { status: 'None', sentCount: 0, failedCount: 0, invalidTokens: [] };
      let workingSnap = { ...snap, classBroadcasts, userNotifications: userNotifs };
      if (tokenSet.size > 0 && snap.settings?.pushEnabled !== false) {
        pushRes = await dispatchPushDetailedCf(env, Array.from(tokenSet), {
          title: `${className} — ${actor.displayName}`,
          bodyText: check.text,
          url: '/?openMessenger=1&category=class_broadcast',
          data: { category: 'class_broadcast', broadcastId: bcId },
        });
        if (pushRes.invalidTokens.length > 0) workingSnap = pruneTokensFromSnap(workingSnap, pushRes.invalidTokens);
      }

      const dlogId = safeId(`dlog_${bcId}`, 'dlog');
      const dlogPayload = toDeliveryLogDoc({
        messageTypeKey: 'class_broadcast',
        category: 'class_broadcast',
        recipientName: `${className}${section ? ` (${section})` : ''} — ${resolvedRec.recipientCount} recipients`,
        channel: pushRes.status === 'Sent' ? 'web_push' : 'in_app',
        status: pushRes.status === 'Failed' ? 'Failed' : 'Sent',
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
      await writeSnap({ ...workingSnap, deliveryLogs });
      return jsonResp({
        ok: true,
        broadcast: broadcastRec,
        recipientCount: resolvedRec.recipientCount,
        skippedUnlinkedStudents: resolvedRec.skippedUnlinkedStudents,
        pushStatus: pushRes.status,
      });
    }

    // Case B: Direct or Group Conversation Message
    const conversationId = String(body.conversationId || '').trim();
    if (!conversationId) return jsonResp({ error: 'conversationId required.' }, 400);
    let convIdx = conversations.findIndex((c) => c.id === conversationId);
    let conv = convIdx >= 0 ? { ...conversations[convIdx] } : null;
    if (!conv && fsAuth) {
      conv = await fsGetDoc(fsAuth, 'conversations', conversationId).catch(() => null);
    }
    if (!conv) return jsonResp({ error: 'Conversation not found.' }, 404);

    if (!canActorAccessConversation(conv, actor)) {
      return jsonResp({ error: 'You are not a member of this conversation.' }, 403);
    }

    const isGroupConv = conv.type === 'group';
    const participants = Array.isArray(conv.participantUids) ? conv.participantUids.map((x) => String(x)) : [];
    const otherRecipients = participants.filter((p) => !actorAliases.has(p));

    if (!isGroupConv) {
      // Teacher assignedClass & block enforcement strictly for direct targets
      for (const peerUid of otherRecipients) {
        const peerRole = String(conv.participantRoles?.[peerUid] || '');
        const tCheck = canTeacherDirectMessageTarget(actor, peerUid, peerRole, snap, fsUsers);
        if (!tCheck.allowed) {
          return jsonResp({ error: tCheck.error || 'Teachers can only message students/guardians in their assigned classes.' }, 403);
        }
        const blk = getBlockedSetForPair(snap, actorAliases, peerUid);
        if (blk) {
          return jsonResp(
            {
              error:
                actorAliases.has(String(blk.blockerUid || ''))
                  ? 'You have blocked this user. Unblock them to send personal messages.'
                  : 'Cannot send message because this recipient has blocked personal messages.',
            },
            403
          );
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
      // Atomic idempotent message creation (prevents duplicate inserts on retry / race)
      const msgWriteRes = await syncMessengerWritesBestEffort(fsAuth, [
        { collection: 'messenger_messages', docId: msgId, data: msgPayload, currentDocument: { exists: false } },
      ]);
      if (msgWriteRes.duplicate) {
        return jsonResp({ ok: true, deduplicated: true, message: msgObj });
      }
    }

    const unreadByUid = { ...(conv.unreadByUid || {}) };
    const tokenSet = new Set();
    for (const rUid of otherRecipients) {
      unreadByUid[rUid] = Number(unreadByUid[rUid] || 0) + 1;
      const prefState = resolveNotificationTargetsMuteAndPush(snap, rUid, actor.uid, msgCategory, conversationId);
      if (!prefState.blocked && !prefState.suppressPush) {
        collectTargetPushTokens(snap, [rUid]).forEach((t) => tokenSet.add(t));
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
      await syncMessengerWritesBestEffort(fsAuth, [
        { collection: 'conversations', docId: conversationId, data: convPatch },
      ]);
    }

    if (convIdx >= 0) conversations[convIdx] = updatedConv;
    else conversations.unshift(updatedConv);
    messages.push(msgObj);

    let workingSnap = {
      ...snap,
      conversations,
      messengerMessages: messages,
    };
    let pushStatus = 'None';
    if (tokenSet.size > 0 && snap.settings?.pushEnabled !== false) {
      const pushRes = await dispatchPushDetailedCf(env, Array.from(tokenSet), {
        title: isGroupConv ? `${conv.title || 'Group'} — ${actor.displayName}` : actor.displayName,
        bodyText: check.text,
        url: `/?openMessenger=1&conversationId=${encodeURIComponent(conversationId)}&category=${msgCategory}`,
        data: { conversationId, category: msgCategory, messageId: msgId },
      });
      pushStatus = pushRes.status;
      if (pushRes.invalidTokens.length > 0) {
        workingSnap = pruneTokensFromSnap(workingSnap, pushRes.invalidTokens);
      }
    }

    await writeSnap(workingSnap);
    return jsonResp({ ok: true, message: msgObj, conversation: updatedConv, pushStatus });
  }

  // 5. POST /central-messenger/announcement/preview & /central-messenger/announcement (Admin Only)
  if (method === 'POST' && (route === '/central-messenger/announcement/preview' || route === '/central-messenger/announcement')) {
    if (!isAdminOrHead) {
      return jsonResp({ error: 'Only School Admin, Head Teacher or Super Admin can send Official School Announcements.' }, 403);
    }

    const audience = String(body.audience || 'all_students');
    const targetClass = String(body.targetClass || '').trim();
    const targetSection = String(body.targetSection || '').trim();
    const selectedIds = Array.isArray(body.selectedIds) ? new Set(body.selectedIds.map((x) => String(x || '').trim())) : new Set();

    const recipients = [];
    const seenUid = new Set();
    const addRec = (uid, role, name, studentId = '') => {
      if (!uid || seenUid.has(uid)) return;
      seenUid.add(uid);
      recipients.push({ uid, role, name, studentId });
    };

    const { byStudent } = resolveVerifiedParentsMap(snap, fsUsers);

    if (audience === 'all_students' || audience === 'specific_class' || audience === 'specific_section' || audience === 'selected_students') {
      for (const s of snap.students || []) {
        if (s.status === 'Transferred' || s.status === 'Archived') continue;
        if (audience === 'specific_class' && normalizeClassToken(s.className) !== normalizeClassToken(targetClass)) continue;
        if (audience === 'specific_section' && (normalizeClassToken(s.className) !== normalizeClassToken(targetClass) || normalizeClassToken(s.section) !== normalizeClassToken(targetSection))) continue;
        if (audience === 'selected_students' && !selectedIds.has(String(s.id || ''))) continue;
        addRec(String(s.ownerUid || `cred_student_${s.id}`), 'student', String(s.nameBn || s.nameEn || 'Student'), String(s.id || ''));
      }
    } else if (audience === 'all_parents' || audience === 'selected_parents') {
      for (const s of snap.students || []) {
        if (s.status === 'Transferred' || s.status === 'Archived') continue;
        if (targetClass && normalizeClassToken(s.className) !== normalizeClassToken(targetClass)) continue;
        if (targetSection && normalizeClassToken(s.section) !== normalizeClassToken(targetSection)) continue;
        const verifiedParents = byStudent.get(String(s.id)) || [];
        if (audience === 'selected_parents' && !selectedIds.has(String(s.id || '')) && !selectedIds.has(`parent_${s.id}`) && !verifiedParents.some((p) => selectedIds.has(p.uid))) continue;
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

    if (route === '/central-messenger/announcement/preview') {
      return jsonResp({
        ok: true,
        recipientCount: recipients.length,
        previewNames: recipients.slice(0, 20).map((r) => ({ name: r.name, role: r.role })),
        schoolName: String(snap.settings?.nameBn || snap.settings?.nameEn || 'School Administration'),
      });
    }

    const titleCheck = validateTextOnlyServer(body.titleBn || body.titleEn || 'বিদ্যালয় ঘোষণা', null, 30);
    if (!titleCheck.ok) return jsonResp({ error: `Title: ${titleCheck.error}` }, 400);
    const bodyCheck = validateTextOnlyServer(body.bodyBn || body.bodyEn || '', body, 200);
    if (!bodyCheck.ok) return jsonResp({ error: bodyCheck.error, wordCount: bodyCheck.wordCount }, 400);
    if (recipients.length === 0) return jsonResp({ error: 'No verified recipients matched the selected audience.' }, 400);

    // SERVER FORCES REAL SCHOOL NAME AS SENDER (never trusting client)
    const officialSchoolNameBn = String(snap.settings?.nameBn || snap.settings?.nameEn || 'বিদ্যালয় কর্তৃপক্ষ').trim();
    const officialSchoolNameEn = String(snap.settings?.nameEn || snap.settings?.nameBn || 'School Administration').trim();
    const nowIso = new Date().toISOString();
    const annId = safeId(`ann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'ann');
    const sendPush = body.sendPush !== false && snap.settings?.pushEnabled !== false;
    const showPopup = body.showPopup !== false;
    const enTitleRes = validateTextOnlyServer(body.titleEn || titleCheck.text, null, 30);
    const enBodyRes = validateTextOnlyServer(body.bodyEn || bodyCheck.text, null, 200);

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
    const annDoc = {
      id: annId,
      senderSchoolNameBn: officialSchoolNameBn,
      senderSchoolNameEn: officialSchoolNameEn,
      audience,
      ...annPayload,
    };

    const announcements = [annDoc, ...(snap.schoolAnnouncements || [])];
    const userNotifs = [...(snap.userNotifications || [])];
    const tokenSet = new Set();
    const fsWrites = [{ collection: 'school_announcements', docId: annId, data: annPayload, currentDocument: { exists: false } }];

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
        const prefState = resolveNotificationTargetsMuteAndPush(snap, r.uid, officialSchoolNameBn, 'official_announcement');
        if (!prefState.suppressPush) {
          collectTargetPushTokens(snap, [r.uid], r.studentId ? [r.studentId] : []).forEach((t) => tokenSet.add(t));
        }
      }
    }

    let pushRes = { status: 'None', sentCount: 0, failedCount: 0, invalidTokens: [] };
    let workingSnap = { ...snap, schoolAnnouncements: announcements, userNotifications: userNotifs };
    if (sendPush && tokenSet.size > 0) {
      pushRes = await dispatchPushDetailedCf(env, Array.from(tokenSet), {
        title: `${officialSchoolNameBn}: ${annDoc.titleBn}`,
        bodyText: annDoc.bodyBn,
        url: `/?openMessenger=1&category=official_announcement&announcementId=${encodeURIComponent(annId)}`,
        data: { category: 'official_announcement', announcementId: annId, isOfficialSchoolMessage: 'true' },
      });
      if (pushRes.invalidTokens.length > 0) workingSnap = pruneTokensFromSnap(workingSnap, pushRes.invalidTokens);
    }

    const dlogId = safeId(`dlog_${annId}`, 'dlog');
    const dlogPayload = toDeliveryLogDoc({
      messageTypeKey: 'official_announcement',
      category: 'official_announcement',
      recipientName: `${audience} (${recipients.length} users)`,
      channel: pushRes.status === 'Sent' ? 'web_push' : 'in_app',
      status: pushRes.status === 'Failed' ? 'Failed' : 'Sent',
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
    await writeSnap({ ...workingSnap, deliveryLogs });

    return jsonResp({
      ok: true,
      announcement: annDoc,
      recipientCount: recipients.length,
      pushStatus: pushRes.status,
      pushSentCount: pushRes.sentCount,
    });
  }

  // 6. POST /central-messenger/read (Mark read or dismiss popup — syncs Firestore user_notifications & conversations)
  if (method === 'POST' && route === '/central-messenger/read') {
    const nowIso = new Date().toISOString();
    const convId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    const notifIds = Array.isArray(body.notificationIds) ? new Set(body.notificationIds.map((x) => String(x))) : null;
    const dismissPopupOnly = Boolean(body.dismissPopupOnly);
    const fsWrites = [];

    const conversations = [...(snap.conversations || [])];
    let nextMessengerMessages = Array.isArray(snap.messengerMessages) ? [...snap.messengerMessages] : [];
    if (convId) {
      const idx = conversations.findIndex((c) => c.id === convId);
      let convObj = idx >= 0 ? { ...conversations[idx] } : null;
      if (!convObj && fsAuth) convObj = await fsGetDoc(fsAuth, 'conversations', convId).catch(() => null);
      if (convObj && canActorAccessConversation(convObj, actor)) {
        const uMap = { ...(convObj.unreadByUid || {}) };
        for (const alias of actorAliases) uMap[alias] = 0;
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
            actor,
            nowIso,
          });
          if (seenRes.fsWrites.length > 0) {
            fsWrites.push(...seenRes.fsWrites);
            nextMessengerMessages = nextMessengerMessages.map((m) => {
              const patch = seenRes.seenPatches.get(String(m?.id || ''));
              return patch ? { ...m, ...patch } : m;
            });
          }
        }
      }
    }

    const updatedNotifIds = new Set();
    const userNotifs = (snap.userNotifications || []).map((n) => {
      if (!canActorAccessNotification(n, actor)) return n;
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

    // Also update any Firestore-only notification IDs explicitly passed in notificationIds
    if (fsAuth && notifIds && notifIds.size > 0) {
      for (const nid of notifIds) {
        if (updatedNotifIds.has(nid)) continue;
        const patch = {
          popupDismissed: true,
          serverSyncTime: nowIso,
          ...(dismissPopupOnly ? {} : { read: true, readAt: nowIso }),
        };
        fsWrites.push({
          collection: 'user_notifications',
          docId: nid,
          data: patch,
          updateMask: Object.keys(patch),
        });
      }
    }

    if (fsAuth && fsWrites.length > 0) {
      await syncMessengerWritesBestEffort(fsAuth, fsWrites);
    }
    await writeSnap({ ...snap, conversations, messengerMessages: nextMessengerMessages, userNotifications: userNotifs });
    return jsonResp({ ok: true });
  }

  // 7. POST /central-messenger/block (Personal Block/Unblock)
  if (method === 'POST' && route === '/central-messenger/block') {
    const targetUid = String(body.targetUid || '').trim();
    const unblock = Boolean(body.unblock);
    if (!targetUid) return jsonResp({ error: 'targetUid required.' }, 400);
    if (targetUid === SCHOOL_ADMIN_DESK || targetUid === HEAD_TEACHER_DESK || targetUid === 'school_system') {
      return jsonResp({ error: 'Official School Admin, Head Teacher & System Alerts cannot be blocked.' }, 400);
    }

    const nowIso = new Date().toISOString();
    let blockedUsers = [...(snap.blockedUsers || [])];
    const blockId = safeId(`blk_${actor.uid}__${targetUid}`, 'blk');

    if (unblock) {
      blockedUsers = blockedUsers.filter((b) => !(b.blockerUid === actor.uid && b.blockedUid === targetUid));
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
      blockedUsers = [rec, ...blockedUsers.filter((b) => !(b.blockerUid === actor.uid && b.blockedUid === targetUid))];
      if (fsAuth) {
        await syncMessengerWritesBestEffort(fsAuth, [{ collection: 'blocked_users', docId: blockId, data: payload }]);
      }
    }

    await writeSnap({ ...snap, blockedUsers });
    return jsonResp({ ok: true, blockedUsers: blockedUsers.filter((b) => b.blockerUid === actor.uid) });
  }

  // 8. POST /central-messenger/preferences (Sound Settings, Chat Settings, Theme & Mute Preferences)
  if (method === 'POST' && route === '/central-messenger/preferences') {
    const nowIso = new Date().toISOString();
    const prefs = [...(snap.notificationPreferences || [])];
    const existingPref = prefs.find((p) => p.uid === actor.uid || p.id === actor.uid) || {};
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

    const pIdx = prefs.findIndex((p) => p.uid === actor.uid || p.id === actor.uid);
    if (pIdx >= 0) prefs[pIdx] = prefDoc;
    else prefs.unshift(prefDoc);
    if (fsAuth) {
      await syncMessengerWritesBestEffort(fsAuth, [
        { collection: 'notification_preferences', docId: safeId(actor.uid), data: fsPref },
      ]);
    }

    let muteSettings = [...(snap.messageMuteSettings || [])];
    if (body.muteTarget && typeof body.muteTarget === 'object') {
      const mt = body.muteTarget;
      const targetType = ['conversation', 'user', 'category'].includes(String(mt.targetType)) ? String(mt.targetType) : 'conversation';
      const targetId = String(mt.targetId || '').trim();
      if (targetId) {
        const mId = safeId(`mute_${actor.uid}_${targetType}_${targetId}`, 'mute');
        if (mt.unmute) {
          muteSettings = muteSettings.filter((m) => !(m.ownerUid === actor.uid && m.targetType === targetType && m.targetId === targetId));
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
          muteSettings = [mDoc, ...muteSettings.filter((m) => m.id !== mId)];
          if (fsAuth) {
            await syncMessengerWritesBestEffort(fsAuth, [{ collection: 'message_mute_settings', docId: mId, data: mPayload }]);
          }
        }
      }
    }

    await writeSnap({ ...snap, notificationPreferences: prefs, messageMuteSettings: muteSettings });
    return jsonResp({ ok: true, notificationPreference: prefDoc, muteSettings: muteSettings.filter((m) => m.ownerUid === actor.uid) });
  }

  // 9. POST /central-messenger/retry (Admin Failed Message Retry)
  if (method === 'POST' && route === '/central-messenger/retry') {
    if (!isAdminOrHead && !actor.perms.has('settings_manage')) {
      return jsonResp({ error: 'Admin permission required to retry failed messages.' }, 403);
    }
    const logId = String(body.logId || '').trim();
    const logs = [...(snap.deliveryLogs || [])];
    const idx = logs.findIndex((l) => l.id === logId);
    let log = idx >= 0 ? logs[idx] : null;
    if (!log && fsAuth) log = await fsGetDoc(fsAuth, 'message_delivery_logs', logId).catch(() => null);
    if (!log) return jsonResp({ error: 'Delivery log item not found.' }, 404);

    const tokens = collectTargetPushTokens(snap, [String(log.recipientUid || '')]);
    let workingSnap = snap;
    let status = 'Failed';
    if (tokens.length > 0) {
      const res = await dispatchPushDetailedCf(env, tokens, {
        title: String(snap.settings?.nameBn || 'School Notification'),
        bodyText: String(log.bodyPreview || 'Notification retry'),
        url: `/?openMessenger=1&category=${encodeURIComponent(String(log.category || 'all'))}`,
      });
      status = res.status === 'Sent' ? 'Sent' : 'Failed';
      if (res.invalidTokens.length > 0) workingSnap = pruneTokensFromSnap(workingSnap, res.invalidTokens);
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
    await writeSnap({ ...workingSnap, deliveryLogs: logs });
    return jsonResp({ ok: true, log: updatedLog });
  }

  // 10. POST /central-messenger/gate-alert (Duplicate-safe Gate In/Out alert for both online & offline sync)
  if (method === 'POST' && route === '/central-messenger/gate-alert') {
    if (!isAdminOrHead && !STAFF_ROLES_SET.has(actor.role) && actor.role !== 'scanner') {
      return jsonResp({ error: 'Staff or scanner permission required.' }, 403);
    }
    const personId = String(body.personId || body.studentId || '').trim();
    const holderType = body.holderType === 'teacher' || body.holderType === 'staff' ? body.holderType : 'student';
    const eventType = body.eventType === 'Exit' ? 'Exit' : 'Entry';
    const operationId = safeId(body.operationId || `gate_${personId}_${eventType}_${Date.now()}`, 'gate');
    const eventTimeIso = typeof body.eventTime === 'string' && body.eventTime ? body.eventTime : new Date().toISOString();
    const serverSyncTimeIso = new Date().toISOString();
    const today = typeof body.date === 'string' && body.date ? body.date : eventTimeIso.slice(0, 10);
    const timeLabel = typeof body.timeLabel === 'string' && body.timeLabel ? body.timeLabel : eventTimeIso.slice(11, 16);

    const msgCheck = validateTextOnlyServer(body.messageBn || body.messageEn || 'গেট উপস্থিতি আপডেট', null, 200);
    if (!msgCheck.ok) return jsonResp({ error: msgCheck.error }, 400);

    const student = holderType === 'student' ? (snap.students || []).find((s) => String(s.id || '') === personId) : null;
    const teacher = holderType !== 'student' ? (snap.teachers || []).find((t) => String(t.id || '') === personId) : null;

    const gateRes = await recordGateScanNotificationsCf({
      env,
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
      messageEn: typeof body.messageEn === 'string' ? normalizeWhitespaceServer(body.messageEn) : msgCheck.text,
    });
    await writeSnap(gateRes.snap);
    return jsonResp({ ok: true, pushStatus: gateRes.pushStatus });
  }

  // 11. POST /central-messenger/trigger-alert (Controlled central alerts: Daily Eval, Absence, Homework, Result, Fees, Notice)
  if (method === 'POST' && route === '/central-messenger/trigger-alert') {
    if (!isAdminOrHead && !STAFF_ROLES_SET.has(actor.role)) {
      return jsonResp({ error: 'Staff or Admin permission required.' }, 403);
    }
    const messageType = String(body.messageType || 'system').trim();
    const category = String(body.category || 'system').trim();
    const typeCfg = policy.messageTypes?.[messageType];
    if (typeCfg && typeCfg.enabled === false) {
      return jsonResp({ ok: true, skipped: true, reason: `Message type "${messageType}" disabled by School Admin.` });
    }

    const msgCheck = validateTextOnlyServer(body.messageBn || body.messageEn || '', body, 200);
    if (!msgCheck.ok) return jsonResp({ error: msgCheck.error }, 400);

    const studentId = String(body.studentId || '').trim();
    const student = studentId ? (snap.students || []).find((s) => String(s.id || '') === studentId) : null;
    const nowIso = new Date().toISOString();
    const schoolName = String(snap.settings?.nameBn || 'স্কুল অ্যালার্ট');
    const titleBn = normalizeWhitespaceServer(String(body.titleBn || schoolName)).slice(0, 120) || schoolName;
    const titleEn = normalizeWhitespaceServer(String(body.titleEn || titleBn)).slice(0, 120) || titleBn;
    const eventKey = safeId(body.eventId || `trig_${messageType}_${studentId || 'all'}_${Date.now()}`, 'trig');

    const userNotifs = [...(snap.userNotifications || [])];
    if (hasDuplicateNotification(userNotifs, eventKey)) {
      return jsonResp({ ok: true, deduplicated: true });
    }

    const recipients = [];
    const targetRoles = Array.isArray(typeCfg?.recipientRoles) && typeCfg.recipientRoles.length > 0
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

    const tokenSet = new Set();
    const wantPush = (typeCfg ? typeCfg.pushEnabled !== false : true) && snap.settings?.pushEnabled !== false && body.pushEnabled !== false;
    const showPopup = Boolean(typeCfg?.showPopup || body.showPopup);
    const fsWrites = [];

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
        bodyEn: normalizeWhitespaceServer(String(body.messageEn || msgCheck.text)).slice(0, 2000),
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
        const prefState = resolveNotificationTargetsMuteAndPush(snap, r.uid, 'school_system', category);
        if (!prefState.suppressPush) {
          collectTargetPushTokens(snap, [r.uid], r.studentId ? [r.studentId] : []).forEach((t) => tokenSet.add(t));
        }
      }
    }

    let pushStatus = 'None';
    let workingSnap = { ...snap, userNotifications: userNotifs };
    if (wantPush && tokenSet.size > 0) {
      const pRes = await dispatchPushDetailedCf(env, Array.from(tokenSet), {
        title: titleBn,
        bodyText: msgCheck.text,
        url: `/?openMessenger=1&category=${encodeURIComponent(category)}`,
        data: { category, messageType, studentId },
      });
      pushStatus = pRes.status;
      if (pRes.invalidTokens.length > 0) workingSnap = pruneTokensFromSnap(workingSnap, pRes.invalidTokens);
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
    await writeSnap({ ...workingSnap, deliveryLogs });

    return jsonResp({ ok: true, recipientsCount: recipients.length, pushStatus });
  }

  return null;
}

