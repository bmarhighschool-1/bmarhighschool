// Pure Web-Standard Central Messenger & Notification Handler for Cloudflare Pages Functions
import {
  fsDeleteDoc,
  fsGetDoc,
  fsSetDoc,
  readEnv,
  resolveActiveFirebaseConfigWithKV,
  resolveFirestoreAuth,
  sendFcmV1Message,
} from './messengerCore.js';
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

export const ADMIN_ROLES_SET = new Set(['super_admin', 'school_admin', 'head_teacher']);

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
  const set = new Set();
  if (actor.uid) set.add(String(actor.uid));
  if (actor.recordId) set.add(String(actor.recordId));
  if (actor.userId) set.add(String(actor.userId));
  if (Array.isArray(actor.linkedStudentIds)) {
    for (const sid of actor.linkedStudentIds) {
      if (sid) set.add(String(sid));
    }
  }
  return Array.from(set);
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
    const mappedRole = portalSess.role === 'super_admin' ? 'school_admin' : portalSess.role;
    const perms = await resolveCfPortalPermissionsLive(
      env,
      { uid: portalSess.uid, userId: portalSess.userId, role: mappedRole },
      snap
    );
    const matchedTeacher = (snap.teachers || []).find(
      (t) => String(t.id || '') === String(portalSess.recordId || '')
    );
    const assignedClasses = Array.isArray(matchedTeacher?.assignedClasses)
      ? matchedTeacher.assignedClasses.map((c) => String(c || '').trim()).filter(Boolean)
      : portalSess.className
        ? [String(portalSess.className)]
        : [];
    return {
      kind: 'portal',
      uid: portalSess.uid,
      userId: portalSess.userId,
      email: `${portalSess.userId}@portal.local`,
      role: mappedRole,
      displayName: portalSess.displayName || portalSess.userId,
      recordId: portalSess.recordId,
      linkedStudentIds: portalSess.linkedStudentIds || [],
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
    const linkedStudentIds = Array.isArray(userDoc?.linkedStudentIds)
      ? userDoc.linkedStudentIds.map((v) => String(v || '').trim()).filter(Boolean)
      : userDoc?.linkedStudentId
        ? [String(userDoc.linkedStudentId)]
        : [];
    const linkedTeacherId = String(userDoc?.linkedTeacherId || '');

    const matchedTeacher = (snap.teachers || []).find(
      (t) => (linkedTeacherId && String(t.id || '') === linkedTeacherId) || String(t.ownerUid || '') === uid
    );
    const assignedClasses = Array.isArray(matchedTeacher?.assignedClasses)
      ? matchedTeacher.assignedClasses.map((c) => String(c || '').trim()).filter(Boolean)
      : [];

    const perms = await resolveCfPortalPermissionsLive(
      env,
      { uid, userId: String(userDoc?.userId || email), role },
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

function buildDirectoryCf(actor, snap, policy) {
  const list = [];
  const seen = new Set();
  const actorAliases = new Set(getActorAliases(actor));

  const pushEntry = (item) => {
    if (!item || !item.uid || actorAliases.has(item.uid) || (item.recordId && actorAliases.has(item.recordId))) return;
    if (!canInitiatePersonalChatCf(actor.role, item.role, policy)) return;
    if (seen.has(item.uid)) return;
    seen.add(item.uid);
    list.push(item);
  };

  // School Admin & Head Teacher virtual mailboxes so Parent/Teacher/Admin routing never fails
  if (actor.role === 'parent' || actor.role === 'teacher' || actor.role === 'staff' || actor.role === 'head_teacher') {
    pushEntry({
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
    const rType = String(t.roleType || 'teacher');
    if (rType === 'scanner') continue;
    if (rType === 'head_teacher') hasExplicitHeadTeacher = true;
    const uid = String(t.ownerUid || (rType === 'parent' ? `cred_parent_${t.id}` : `cred_${rType}_${t.id}`));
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

  if (!hasExplicitHeadTeacher && (actor.role === 'parent' || actor.role === 'teacher' || actor.role === 'student' || actor.role === 'school_admin' || actor.role === 'super_admin')) {
    pushEntry({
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
    if (s.parentUid || s.guardianName || s.guardianPhone || s.id) {
      const parUid = String(s.parentUid || `cred_parent_parent_${s.id}`);
      const stuNameBn = String(s.nameBn || s.nameEn || 'শিক্ষার্থী');
      const stuNameEn = String(s.nameEn || s.nameBn || 'Student');
      pushEntry({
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

function getBlockedSetForPair(snap, uidA, uidB) {
  const blocks = Array.isArray(snap.blockedUsers) ? snap.blockedUsers : [];
  return blocks.find(
    (b) =>
      b.active !== false &&
      ((b.blockerUid === uidA && b.blockedUid === uidB) || (b.blockerUid === uidB && b.blockedUid === uidA))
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

async function syncDocToFirestoreBestEffort(env, collectionName, docId, dataObj, fallbackIdToken = '') {
  try {
    const fsAuth = await resolveFirestoreAuth(env, fallbackIdToken);
    if (!fsAuth) return false;
    await fsSetDoc(fsAuth, collectionName, docId, dataObj);
    return true;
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
  if (userNotifs.some((n) => n.dedupeKey === duplicateKey)) {
    return { snap, pushStatus: 'None' };
  }

  const schoolName = String(snap.settings?.nameBn || 'স্কুল অ্যালার্ট');
  const titleBn = eventType === 'Exit' ? `গেট আউট অ্যালার্ট — ${schoolName}` : `গেট ইন অ্যালার্ট — ${schoolName}`;
  const titleEn = eventType === 'Exit' ? `Gate Out Alert` : `Gate In Alert`;
  const targetTokens = new Set();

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
      await syncDocToFirestoreBestEffort(env, 'user_notifications', nId, item);
    }
    collectTargetPushTokens(snap, [stuUid, parentUid], [String(student.id)]).forEach((t) => targetTokens.add(t));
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
    await syncDocToFirestoreBestEffort(env, 'user_notifications', nId, item);
    collectTargetPushTokens(snap, [tUid, String(teacher.id)]).forEach((t) => targetTokens.add(t));
  }

  // Optional School Admin notification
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
    await syncDocToFirestoreBestEffort(env, 'user_notifications', adminNotifId, adminItem);
  }

  let pushStatus = 'None';
  let nextSnap = {
    ...snap,
    userNotifications: userNotifs.slice(0, 800),
    deliveryLogs: deliveryLogs.slice(0, 500),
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
  await syncDocToFirestoreBestEffort(env, 'message_delivery_logs', logId, logItem);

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
  const isAdmin = ADMIN_ROLES_SET.has(actor.role) || Boolean(actor.isPrimarySuperAdmin);
  if (actor.role === 'school_admin' || actor.role === 'super_admin' || actor.role === 'head_teacher') {
    actorAliases.add('school_admin_desk');
  }
  if (actor.role === 'head_teacher' || actor.role === 'super_admin') {
    actorAliases.add('head_teacher_desk');
  }

  let body = {};
  if (method === 'POST' || method === 'DELETE') {
    try {
      body = await request.json();
    } catch {
      body = {};
    }
  }

  // 1. GET /central-messenger/bootstrap
  if (method === 'GET' && route === '/central-messenger/bootstrap') {
    const conversations = (snap.conversations || []).filter((c) => {
      const parts = Array.isArray(c.participantUids) ? c.participantUids : [];
      return parts.some((p) => actorAliases.has(String(p))) || c.createdBy === actor.uid;
    });
    const convIds = new Set(conversations.map((c) => String(c.id || '')));

    const messages = (snap.messengerMessages || []).filter(
      (m) => convIds.has(String(m.conversationId || '')) || actorAliases.has(String(m.senderUid || ''))
    );

    const groupMembers = (snap.groupMembers || []).filter((gm) => convIds.has(String(gm.groupId || '')));
    const classBroadcasts = (snap.classBroadcasts || []).filter((cb) => {
      if (isAdmin || cb.teacherUid === actor.uid) return true;
      const stu = (snap.students || []).find((s) => actorAliases.has(String(s.id || '')) || actorAliases.has(String(s.ownerUid || '')));
      if (stu && String(stu.className || '') === String(cb.className || '')) {
        if (!cb.section || String(stu.section || '') === String(cb.section || '')) return true;
      }
      return false;
    });

    const blockedUsers = (snap.blockedUsers || []).filter((b) => actorAliases.has(String(b.blockerUid || '')));
    const blockedSenderSet = new Set(blockedUsers.filter((b) => b.active !== false).map((b) => String(b.blockedUid || '')));

    const userNotifications = (snap.userNotifications || []).filter((n) => {
      const matchRecipient =
        actorAliases.has(String(n.recipientUid || '')) ||
        (n.studentId && actor.linkedStudentIds.includes(String(n.studentId)));
      if (!matchRecipient) return false;
      const isOfficial = n.isOfficialSchoolMessage || ['official_announcement', 'system', 'gate_in', 'gate_out', 'notice'].includes(String(n.category || ''));
      if (!isOfficial && blockedSenderSet.has(String(n.senderUid || ''))) return false;
      return true;
    });

    const userPref = (snap.notificationPreferences || []).find((p) => actorAliases.has(String(p.uid || p.id || ''))) || {
      uid: actor.uid,
      soundEnabled: true,
      soundPreset: 'default_chime',
      volume: 0.75,
      muteAll: false,
      mutedCategories: [],
    };
    const muteSettings = (snap.messageMuteSettings || []).filter((m) => actorAliases.has(String(m.ownerUid || '')));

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

    const schoolAnnouncements = isAdmin
      ? (snap.schoolAnnouncements || [])
      : (snap.schoolAnnouncements || []).filter((a) =>
          userNotifications.some((un) => un.announcementId === a.id)
        );

    return jsonResp({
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
      deliveryLogs: STAFF_ROLES_SET.has(actor.role) || isAdmin ? (snap.deliveryLogs || []).slice(0, 250) : [],
      directory: buildDirectoryCf(actor, snap, policy),
      unreadCount: totalUnread,
      categoryUnreadCounts,
      syncedAt: new Date().toISOString(),
    });
  }

  // 2. POST /central-messenger/conversation (Create DM or Group Chat)
  if (method === 'POST' && route === '/central-messenger/conversation') {
    const type = body.type === 'group' ? 'group' : 'direct';
    const nowIso = new Date().toISOString();
    const conversations = [...(snap.conversations || [])];
    const groupMembers = [...(snap.groupMembers || [])];

    if (type === 'direct') {
      const targetUid = String(body.targetUid || '').trim();
      const targetRole = String(body.targetRole || 'teacher').trim();
      const targetName = String(body.targetName || 'User').trim().slice(0, 120);
      if (!targetUid) return jsonResp({ error: 'targetUid required.' }, 400);
      if (!canInitiatePersonalChatCf(actor.role, targetRole, policy)) {
        return jsonResp({ error: 'Personal messaging between your role and this user is restricted by school policy.' }, 403);
      }

      const convId = makeDirectConversationId(actor.uid, targetUid);
      const existing = conversations.find((c) => c.id === convId);
      if (existing) {
        return jsonResp({ ok: true, conversation: existing });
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
      await writeSnap({ ...snap, conversations });
      await syncDocToFirestoreBestEffort(env, 'conversations', convId, newConv, actor.idToken);
      return jsonResp({ ok: true, conversation: newConv });
    }

    // Group creation (Admin, Teacher, Staff per policy)
    if (!isAdmin && !STAFF_ROLES_SET.has(actor.role)) {
      return jsonResp({ error: 'Only authorized staff or admins can create groups.' }, 403);
    }
    if (!isAdmin && policy.allowStaffGroupChat === false) {
      return jsonResp({ error: 'Group messaging is disabled by School Admin.' }, 403);
    }

    const titleCheck = validateTextOnlyServer(body.title || '', null, 20);
    if (!titleCheck.ok) return jsonResp({ error: `Group name: ${titleCheck.error}` }, 400);

    const memberIdsRaw = Array.isArray(body.memberUids) ? body.memberUids.map((x) => String(x || '').trim()).filter(Boolean) : [];
    const participantUids = Array.from(new Set([actor.uid, ...memberIdsRaw])).slice(0, 100);
    const groupId = safeId(`group_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'group');

    const newGroup = {
      id: groupId,
      type: 'group',
      title: titleCheck.text.slice(0, 80),
      participantUids,
      adminUids: [actor.uid],
      moderatorUids: [],
      participantNames: body.participantNames && typeof body.participantNames === 'object'
        ? { ...body.participantNames, [actor.uid]: actor.displayName }
        : { [actor.uid]: actor.displayName },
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
        displayName: String(newGroup.participantNames[mUid] || mUid),
        role: mUid === actor.uid ? 'admin' : 'member',
        addedBy: actor.uid,
        joinedAt: nowIso,
      };
      groupMembers.unshift(gm);
      await syncDocToFirestoreBestEffort(env, 'group_members', gmId, gm, actor.idToken);
    }

    conversations.unshift(newGroup);
    await writeSnap({ ...snap, conversations, groupMembers });
    await syncDocToFirestoreBestEffort(env, 'conversations', groupId, newGroup, actor.idToken);
    return jsonResp({ ok: true, conversation: newGroup });
  }

  // 3. POST /central-messenger/group-member (Add/Remove/Moderator)
  if (method === 'POST' && route === '/central-messenger/group-member') {
    const groupId = String(body.groupId || '').trim();
    const targetUid = String(body.targetUid || '').trim();
    const action = String(body.action || 'add');
    if (!groupId || !targetUid) return jsonResp({ error: 'groupId and targetUid required.' }, 400);

    const conversations = [...(snap.conversations || [])];
    const gIdx = conversations.findIndex((c) => c.id === groupId && c.type === 'group');
    if (gIdx < 0) return jsonResp({ error: 'Group not found.' }, 404);

    const group = { ...conversations[gIdx] };
    const adminSet = new Set(Array.isArray(group.adminUids) ? group.adminUids : [group.createdBy]);
    const modSet = new Set(Array.isArray(group.moderatorUids) ? group.moderatorUids : []);
    if (!isAdmin && !adminSet.has(actor.uid) && !modSet.has(actor.uid)) {
      return jsonResp({ error: 'Group admin/moderator permission required.' }, 403);
    }

    const parts = new Set(Array.isArray(group.participantUids) ? group.participantUids : []);
    const pNames = { ...(group.participantNames || {}) };
    let groupMembers = [...(snap.groupMembers || [])];
    const nowIso = new Date().toISOString();

    if (action === 'remove') {
      parts.delete(targetUid);
      adminSet.delete(targetUid);
      modSet.delete(targetUid);
      groupMembers = groupMembers.filter((gm) => !(gm.groupId === groupId && gm.uid === targetUid));
    } else if (action === 'set_moderator') {
      if (!isAdmin && !adminSet.has(actor.uid)) {
        return jsonResp({ error: 'Only group admin can promote moderators.' }, 403);
      }
      if (body.isModerator) modSet.add(targetUid);
      else modSet.delete(targetUid);
      groupMembers = groupMembers.map((gm) =>
        gm.groupId === groupId && gm.uid === targetUid ? { ...gm, role: body.isModerator ? 'moderator' : 'member' } : gm
      );
    } else {
      parts.add(targetUid);
      if (body.targetName) pNames[targetUid] = String(body.targetName).slice(0, 120);
      const gmId = safeId(`${groupId}__${targetUid}`, 'gm');
      if (!groupMembers.some((gm) => gm.groupId === groupId && gm.uid === targetUid)) {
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
        await syncDocToFirestoreBestEffort(env, 'group_members', gmId, gm, actor.idToken);
      }
    }

    group.participantUids = Array.from(parts);
    group.adminUids = Array.from(adminSet);
    group.moderatorUids = Array.from(modSet);
    group.participantNames = pNames;
    group.updatedAt = nowIso;
    conversations[gIdx] = group;

    await writeSnap({ ...snap, conversations, groupMembers });
    await syncDocToFirestoreBestEffort(env, 'conversations', groupId, group, actor.idToken);
    return jsonResp({ ok: true, group });
  }

  // 4. POST /central-messenger/send (Personal DM, Group Chat, Teacher Class Broadcast — STRICT TEXT ONLY <= 200 WORDS)
  if (method === 'POST' && route === '/central-messenger/send') {
    const check = validateTextOnlyServer(body.text, body, 200);
    if (!check.ok) {
      return jsonResp({ error: check.error, wordCount: check.wordCount }, 400);
    }

    const nowIso = new Date().toISOString();
    const clientMessageId = safeId(body.clientMessageId || `cm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, 'cm');
    const eventTime = typeof body.clientCreatedAt === 'string' && body.clientCreatedAt ? body.clientCreatedAt : nowIso;
    const messages = [...(snap.messengerMessages || [])];

    // Deduplicate offline/retry double-submissions by clientMessageId
    const existingDup = messages.find((m) => m.clientMessageId === clientMessageId || m.id === clientMessageId);
    if (existingDup) {
      return jsonResp({ ok: true, deduplicated: true, message: existingDup });
    }

    const kind = body.kind === 'class_broadcast' ? 'class_broadcast' : body.kind === 'group' ? 'group' : 'direct';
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

      if (!isAdmin) {
        const allowed = actor.assignedClasses || [];
        if (allowed.length > 0 && !allowed.includes(className)) {
          return jsonResp({ error: `Permission denied: you are not assigned to ${className}.` }, 403);
        }
      }

      const matchingStudents = (snap.students || []).filter(
        (s) =>
          s.status !== 'Transferred' &&
          s.status !== 'Archived' &&
          String(s.className || '') === className &&
          (!section || String(s.section || '') === section)
      );
      if (matchingStudents.length === 0) {
        return jsonResp({ error: 'No active students found in the selected class/section.' }, 400);
      }

      const bcId = safeId(`bc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'bc');
      const recipientUids = [];
      const tokenSet = new Set();

      for (const stu of matchingStudents) {
        const sUid = String(stu.ownerUid || `cred_student_${stu.id}`);
        recipientUids.push({ uid: sUid, role: 'student', studentId: String(stu.id) });
        if (includeParents && (stu.parentUid || stu.guardianName)) {
          const pUid = String(stu.parentUid || `cred_parent_parent_${stu.id}`);
          recipientUids.push({ uid: pUid, role: 'parent', studentId: String(stu.id) });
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
      await syncDocToFirestoreBestEffort(env, 'class_broadcasts', bcId, broadcastRec, actor.idToken);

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
        await syncDocToFirestoreBestEffort(env, 'user_notifications', unId, unItem, actor.idToken);

        const prefState = resolveNotificationTargetsMuteAndPush(snap, r.uid, actor.uid, 'class_broadcast');
        if (!prefState.suppressPush) {
          collectTargetPushTokens(snap, [r.uid], [r.studentId]).forEach((t) => tokenSet.add(t));
        }
      }

      let pushRes = { status: 'None', sentCount: 0, failedCount: 0, invalidTokens: [] };
      let workingSnap = { ...snap, classBroadcasts, userNotifications: userNotifs.slice(0, 800) };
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
      const dlog = {
        id: dlogId,
        messageType: 'class_broadcast',
        category: 'class_broadcast',
        recipientName: `${className}${section ? ` (${section})` : ''} — ${recipientUids.length} recipients`,
        channel: 'in_app_push',
        status: pushRes.status === 'Failed' ? 'Failed' : 'Sent',
        bodyPreview: check.text.slice(0, 200),
        eventTime,
        serverSyncTime: nowIso,
        createdAt: nowIso,
      };
      deliveryLogs.unshift(dlog);
      await syncDocToFirestoreBestEffort(env, 'message_delivery_logs', dlogId, dlog, actor.idToken);

      await writeSnap({ ...workingSnap, deliveryLogs: deliveryLogs.slice(0, 500) });
      return jsonResp({
        ok: true,
        broadcast: broadcastRec,
        recipientCount: recipientUids.length,
        pushStatus: pushRes.status,
      });
    }

    // Case B: Direct or Group Conversation Message
    const conversationId = String(body.conversationId || '').trim();
    if (!conversationId) return jsonResp({ error: 'conversationId required.' }, 400);
    const convIdx = conversations.findIndex((c) => c.id === conversationId);
    if (convIdx < 0) return jsonResp({ error: 'Conversation not found.' }, 404);
    const conv = { ...conversations[convIdx] };
    const participants = Array.isArray(conv.participantUids) ? conv.participantUids.map((x) => String(x)) : [];

    if (!participants.some((p) => actorAliases.has(p)) && !isAdmin) {
      return jsonResp({ error: 'You are not a member of this conversation.' }, 403);
    }

    const otherRecipients = participants.filter((p) => !actorAliases.has(p));
    if (conv.type === 'direct') {
      for (const peerUid of otherRecipients) {
        const blk = getBlockedSetForPair(snap, actor.uid, peerUid);
        if (blk) {
          return jsonResp(
            {
              error:
                blk.blockerUid === actor.uid
                  ? 'You have blocked this user. Unblock them to send personal messages.'
                  : 'Cannot send message because this recipient has blocked personal messages.',
            },
            403
          );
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
    await syncDocToFirestoreBestEffort(env, 'messenger_messages', msgId, msgObj, actor.idToken);

    const unreadByUid = { ...(conv.unreadByUid || {}) };
    const tokenSet = new Set();
    for (const rUid of otherRecipients) {
      unreadByUid[rUid] = Number(unreadByUid[rUid] || 0) + 1;
      const prefState = resolveNotificationTargetsMuteAndPush(snap, rUid, actor.uid, msgObj.category, conversationId);
      if (!prefState.blocked && !prefState.suppressPush) {
        collectTargetPushTokens(snap, [rUid]).forEach((t) => tokenSet.add(t));
      }
    }

    conv.lastMessageText = check.text.slice(0, 160);
    conv.lastMessageAt = nowIso;
    conv.lastSenderUid = actor.uid;
    conv.unreadByUid = unreadByUid;
    conv.updatedAt = nowIso;
    conversations[convIdx] = conv;
    await syncDocToFirestoreBestEffort(env, 'conversations', conversationId, conv, actor.idToken);

    let workingSnap = {
      ...snap,
      conversations,
      messengerMessages: messages.slice(-1500),
    };
    let pushStatus = 'None';
    if (tokenSet.size > 0 && snap.settings?.pushEnabled !== false) {
      const pushRes = await dispatchPushDetailedCf(env, Array.from(tokenSet), {
        title: conv.type === 'group' ? `${conv.title} — ${actor.displayName}` : actor.displayName,
        bodyText: check.text,
        url: `/?openMessenger=1&conversationId=${encodeURIComponent(conversationId)}&category=${msgObj.category}`,
        data: { conversationId, category: msgObj.category, messageId: msgId },
      });
      pushStatus = pushRes.status;
      if (pushRes.invalidTokens.length > 0) {
        workingSnap = pruneTokensFromSnap(workingSnap, pushRes.invalidTokens);
      }
    }

    await writeSnap(workingSnap);
    return jsonResp({ ok: true, message: msgObj, conversation: conv, pushStatus });
  }

  // 5. POST /central-messenger/announcement/preview & /central-messenger/announcement (Admin Only)
  if (method === 'POST' && (route === '/central-messenger/announcement/preview' || route === '/central-messenger/announcement')) {
    if (!isAdmin) {
      return jsonResp({ error: 'Only School Admin or Super Admin can send Official School Announcements.' }, 403);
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

    if (audience === 'all_students' || audience === 'specific_class' || audience === 'specific_section' || audience === 'selected_students') {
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
    if (recipients.length === 0) return jsonResp({ error: 'No recipients matched the selected audience.' }, 400);

    // SERVER FORCES REAL SCHOOL NAME AS SENDER (never trusting client)
    const officialSchoolNameBn = String(snap.settings?.nameBn || snap.settings?.nameEn || 'বিদ্যালয় কর্তৃপক্ষ').trim();
    const officialSchoolNameEn = String(snap.settings?.nameEn || snap.settings?.nameBn || 'School Administration').trim();
    const nowIso = new Date().toISOString();
    const annId = safeId(`ann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, 'ann');
    const sendPush = body.sendPush !== false && snap.settings?.pushEnabled !== false;
    const showPopup = body.showPopup !== false;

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
      titleEn: validateTextOnlyServer(body.titleEn || titleCheck.text, null, 30).text || titleCheck.text,
      bodyBn: bodyCheck.text,
      bodyEn: (validateTextOnlyServer(body.bodyEn || bodyCheck.text, null, 200).text || bodyCheck.text),
      wordCount: bodyCheck.wordCount,
      sendPush,
      showPopup,
      createdAt: nowIso,
    };

    const announcements = [annDoc, ...(snap.schoolAnnouncements || [])].slice(0, 200);
    const userNotifs = [...(snap.userNotifications || [])];
    const tokenSet = new Set();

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
      await syncDocToFirestoreBestEffort(env, 'user_notifications', unId, item, actor.idToken);

      if (sendPush) {
        const prefState = resolveNotificationTargetsMuteAndPush(snap, r.uid, officialSchoolNameBn, 'official_announcement');
        if (!prefState.suppressPush) {
          collectTargetPushTokens(snap, [r.uid], r.studentId ? [r.studentId] : []).forEach((t) => tokenSet.add(t));
        }
      }
    }

    let pushRes = { status: 'None', sentCount: 0, failedCount: 0, invalidTokens: [] };
    let workingSnap = { ...snap, schoolAnnouncements: announcements, userNotifications: userNotifs.slice(0, 800) };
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
    const dlog = {
      id: dlogId,
      messageType: 'official_announcement',
      category: 'official_announcement',
      recipientName: `${audience} (${recipients.length} users)`,
      channel: 'in_app_push',
      status: pushRes.status === 'Failed' ? 'Failed' : 'Sent',
      bodyPreview: annDoc.bodyBn.slice(0, 200),
      eventTime: nowIso,
      serverSyncTime: nowIso,
      createdAt: nowIso,
    };
    const deliveryLogs = [dlog, ...(snap.deliveryLogs || [])].slice(0, 500);

    await syncDocToFirestoreBestEffort(env, 'school_announcements', annId, annDoc, actor.idToken);
    await syncDocToFirestoreBestEffort(env, 'message_delivery_logs', dlogId, dlog, actor.idToken);
    await writeSnap({ ...workingSnap, deliveryLogs });

    return jsonResp({
      ok: true,
      announcement: annDoc,
      recipientCount: recipients.length,
      pushStatus: pushRes.status,
      pushSentCount: pushRes.sentCount,
    });
  }

  // 6. POST /central-messenger/read (Mark read or dismiss popup)
  if (method === 'POST' && route === '/central-messenger/read') {
    const nowIso = new Date().toISOString();
    const convId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    const notifIds = Array.isArray(body.notificationIds) ? new Set(body.notificationIds.map((x) => String(x))) : null;
    const dismissPopupOnly = Boolean(body.dismissPopupOnly);

    const conversations = [...(snap.conversations || [])];
    if (convId) {
      const idx = conversations.findIndex((c) => c.id === convId);
      if (idx >= 0) {
        const c = { ...conversations[idx] };
        const uMap = { ...(c.unreadByUid || {}) };
        for (const alias of actorAliases) uMap[alias] = 0;
        c.unreadByUid = uMap;
        c.updatedAt = nowIso;
        conversations[idx] = c;
        await syncDocToFirestoreBestEffort(env, 'conversations', convId, c, actor.idToken);
      }
    }

    const userNotifs = (snap.userNotifications || []).map((n) => {
      const mine = actorAliases.has(String(n.recipientUid || '')) || (n.studentId && actor.linkedStudentIds.includes(String(n.studentId)));
      if (!mine) return n;
      if (notifIds && !notifIds.has(String(n.id || ''))) return n;
      if (!convId && !notifIds && body.markAll !== true) return n;
      const updated = {
        ...n,
        popupDismissed: true,
        ...(dismissPopupOnly ? {} : { read: true, readAt: n.readAt || nowIso }),
      };
      return updated;
    });

    await writeSnap({ ...snap, conversations, userNotifications: userNotifs });
    return jsonResp({ ok: true });
  }

  // 7. POST /central-messenger/block (Personal Block/Unblock)
  if (method === 'POST' && route === '/central-messenger/block') {
    const targetUid = String(body.targetUid || '').trim();
    const unblock = Boolean(body.unblock);
    if (!targetUid) return jsonResp({ error: 'targetUid required.' }, 400);
    if (targetUid === 'school_admin_desk' || targetUid === 'head_teacher_desk' || targetUid === 'school_system') {
      return jsonResp({ error: 'Official School Admin, Head Teacher & System Alerts cannot be blocked.' }, 400);
    }

    const nowIso = new Date().toISOString();
    let blockedUsers = [...(snap.blockedUsers || [])];
    const blockId = safeId(`blk_${actor.uid}__${targetUid}`, 'blk');

    if (unblock) {
      blockedUsers = blockedUsers.filter((b) => !(b.blockerUid === actor.uid && b.blockedUid === targetUid));
      try {
        const fsAuth = await resolveFirestoreAuth(env, actor.idToken || '');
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
      blockedUsers = [rec, ...blockedUsers.filter((b) => !(b.blockerUid === actor.uid && b.blockedUid === targetUid))];
      await syncDocToFirestoreBestEffort(env, 'blocked_users', blockId, rec, actor.idToken);
    }

    await writeSnap({ ...snap, blockedUsers });
    return jsonResp({ ok: true, blockedUsers: blockedUsers.filter((b) => b.blockerUid === actor.uid) });
  }

  // 8. POST /central-messenger/preferences (Sound Settings, Chat Settings, Theme & Mute Preferences)
  if (method === 'POST' && route === '/central-messenger/preferences') {
    const nowIso = new Date().toISOString();
    const prefs = [...(snap.notificationPreferences || [])];
    const existingPref = prefs.find((p) => p.uid === actor.uid || p.id === actor.uid) || {};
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
        ? body.mutedCategories.map((c) => String(c)).slice(0, 30)
        : (Array.isArray(existingPref.mutedCategories) ? existingPref.mutedCategories : []),
      themeMode: ['auto', 'light', 'dark'].includes(String(body.themeMode)) ? String(body.themeMode) : (existingPref.themeMode || 'auto'),
      themeColor: ['emerald', 'blue', 'indigo', 'teal', 'rose'].includes(String(body.themeColor)) ? String(body.themeColor) : (existingPref.themeColor || 'emerald'),
      enterToSend: body.enterToSend !== undefined ? Boolean(body.enterToSend) : (existingPref.enterToSend ?? false),
      fontSize: ['sm', 'md', 'lg'].includes(String(body.fontSize)) ? String(body.fontSize) : (existingPref.fontSize || 'md'),
      showPopups: body.showPopups !== undefined ? Boolean(body.showPopups) : (existingPref.showPopups ?? true),
      updatedAt: nowIso,
    };
    const pIdx = prefs.findIndex((p) => p.uid === actor.uid || p.id === actor.uid);
    if (pIdx >= 0) prefs[pIdx] = prefDoc;
    else prefs.unshift(prefDoc);
    await syncDocToFirestoreBestEffort(env, 'notification_preferences', safeId(actor.uid), prefDoc, actor.idToken);

    let muteSettings = [...(snap.messageMuteSettings || [])];
    if (body.muteTarget && typeof body.muteTarget === 'object') {
      const mt = body.muteTarget;
      const targetType = ['conversation', 'user', 'category'].includes(String(mt.targetType)) ? String(mt.targetType) : 'conversation';
      const targetId = String(mt.targetId || '').trim();
      if (targetId) {
        const mId = safeId(`mute_${actor.uid}_${targetType}_${targetId}`, 'mute');
        if (mt.unmute) {
          muteSettings = muteSettings.filter((m) => !(m.ownerUid === actor.uid && m.targetType === targetType && m.targetId === targetId));
          try {
            const fsAuth = await resolveFirestoreAuth(env, actor.idToken || '');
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
          muteSettings = [mDoc, ...muteSettings.filter((m) => m.id !== mId)];
          await syncDocToFirestoreBestEffort(env, 'message_mute_settings', mId, mDoc, actor.idToken);
        }
      }
    }

    await writeSnap({ ...snap, notificationPreferences: prefs, messageMuteSettings: muteSettings });
    return jsonResp({ ok: true, notificationPreference: prefDoc, muteSettings: muteSettings.filter((m) => m.ownerUid === actor.uid) });
  }

  // 9. POST /central-messenger/retry (Admin Failed Message Retry)
  if (method === 'POST' && route === '/central-messenger/retry') {
    if (!isAdmin && !actor.perms.has('settings_manage')) {
      return jsonResp({ error: 'Admin permission required to retry failed messages.' }, 403);
    }
    const logId = String(body.logId || '').trim();
    const logs = [...(snap.deliveryLogs || [])];
    const idx = logs.findIndex((l) => l.id === logId);
    if (idx < 0) return jsonResp({ error: 'Delivery log item not found.' }, 404);
    const log = logs[idx];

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
    logs[idx] = { ...log, status, retriedAt: new Date().toISOString() };
    await syncDocToFirestoreBestEffort(env, 'message_delivery_logs', logId, logs[idx], actor.idToken);
    await writeSnap({ ...workingSnap, deliveryLogs: logs });
    return jsonResp({ ok: true, log: logs[idx] });
  }

  // 10. POST /central-messenger/gate-alert (Duplicate-safe Gate In/Out alert for both online & offline sync)
  if (method === 'POST' && route === '/central-messenger/gate-alert') {
    if (!isAdmin && !STAFF_ROLES_SET.has(actor.role) && actor.role !== 'scanner') {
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
    if (!isAdmin && !STAFF_ROLES_SET.has(actor.role)) {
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
    if (userNotifs.some((n) => n.dedupeKey === eventKey)) {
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
        recipients.push({ uid: String(student.parentUid || `cred_parent_parent_${student.id}`), role: 'parent', studentId: String(student.id) });
      }
    } else if (body.targetUid) {
      recipients.push({ uid: String(body.targetUid), role: String(body.targetRole || 'student'), studentId: '' });
    }

    if (typeCfg?.notifyAdminOnTrigger || targetRoles.includes('school_admin')) {
      recipients.push({ uid: 'school_admin_desk', role: 'school_admin', studentId });
    }

    const tokenSet = new Set();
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
      };
      userNotifs.unshift(item);
      await syncDocToFirestoreBestEffort(env, 'user_notifications', unId, item, actor.idToken);
      if (wantPush) {
        const prefState = resolveNotificationTargetsMuteAndPush(snap, r.uid, 'school_system', category);
        if (!prefState.suppressPush) {
          collectTargetPushTokens(snap, [r.uid], r.studentId ? [r.studentId] : []).forEach((t) => tokenSet.add(t));
        }
      }
    }

    let pushStatus = 'None';
    let workingSnap = { ...snap, userNotifications: userNotifs.slice(0, 800) };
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
    await syncDocToFirestoreBestEffort(env, 'message_delivery_logs', dlogId, dlog, actor.idToken);
    await writeSnap({ ...workingSnap, deliveryLogs });

    return jsonResp({ ok: true, recipientsCount: recipients.length, pushStatus });
  }

  return null;
}

