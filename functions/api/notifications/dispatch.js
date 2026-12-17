import {
  corsHeaders,
  fsGetDoc,
  fsListCollection,
  jsonResponse,
  readEnv,
  resolveFirestoreAuth,
  sendFcmV1Message,
  sendMessengerGraphMessage,
  verifyFirebaseCaller,
} from '../../_lib/messengerCore.js';
import {
  normalizeWhatsappDigits,
  resolvePlatformIntegrationsWithKV,
} from '../../_lib/platformConfig.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

function base64UrlToUint8Array(base64UrlStr) {
  const clean = String(base64UrlStr || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = '='.repeat((4 - (clean.length % 4)) % 4);
  const raw = atob(clean + pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function uint8ArrayToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function createVapidJwt(audienceOrigin, subject, vapidPrivateKeyBase64Url, vapidPublicKeyBase64Url = '') {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = uint8ArrayToBase64Url(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = uint8ArrayToBase64Url(
    new TextEncoder().encode(
      JSON.stringify({
        aud: audienceOrigin,
        exp: nowSec + 12 * 3600,
        sub: subject && (subject.startsWith('mailto:') || subject.startsWith('https://'))
          ? subject
          : 'mailto:admin@school.local',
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
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: { name: 'SHA-256' } },
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const sig = uint8ArrayToBase64Url(new Uint8Array(sigBuf));
  return `${signingInput}.${sig}`;
}

function wrapRawP256PrivateKeyToPkcs8(raw32) {
  // PKCS#8 header for secp256r1 (P-256) 32-byte private key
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

async function encryptWebPushPayload(subscriptionJson, plaintext, vapidPublicKeyBase64Url) {
  const endpoint = subscriptionJson.endpoint;
  const p256dhBytes = base64UrlToUint8Array(subscriptionJson.keys?.p256dh || '');
  const authSecret = base64UrlToUint8Array(subscriptionJson.keys?.auth || '');
  const localPubRaw = base64UrlToUint8Array(vapidPublicKeyBase64Url);

  const receiverKey = await crypto.subtle.importKey(
    'raw',
    p256dhBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const ephemeralPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );

  const ephemeralPubRaw = new Uint8Array(
    await crypto.subtle.exportKey('raw', ephemeralPair.publicKey)
  );

  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: receiverKey },
      ephemeralPair.privateKey,
      256
    )
  );

  const encoder = new TextEncoder();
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
  const cekPrk = new Uint8Array(
    await crypto.subtle.sign('HMAC', prk, new Uint8Array([...encoder.encode('Content-Encoding: aes128gcm\0'), 1]))
  );
  const cek = cekPrk.slice(0, 16);

  const noncePrk = new Uint8Array(
    await crypto.subtle.sign('HMAC', prk, new Uint8Array([...encoder.encode('Content-Encoding: nonce\0'), 1]))
  );
  const nonce = noncePrk.slice(0, 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const paddedPlaintext = new Uint8Array([...encoder.encode(plaintext), 2]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, paddedPlaintext)
  );

  const rs = 4096;
  const header = new Uint8Array(16 + 4 + 1 + ephemeralPubRaw.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, rs, false);
  header[20] = ephemeralPubRaw.length;
  header.set(ephemeralPubRaw, 21);

  const body = new Uint8Array(header.length + ciphertext.length);
  body.set(header, 0);
  body.set(ciphertext, header.length);
  void localPubRaw;

  return { endpoint, body };
}

async function sendWebPushToTokens(env, tokensRaw, { title, bodyText, url = '/', data = {} }) {
  const tokens = Array.from(new Set((tokensRaw || []).map((t) => String(t || '').trim()).filter(Boolean)));
  if (tokens.length === 0) return 'None';

  const info = await resolvePlatformIntegrationsWithKV(env);
  const vapidPublicKey = String(info.vapidPublicKey || '').trim();
  const vapidPrivateKey = String(info.vapidPrivateKey || '').trim();
  const vapidSubject = String(readEnv(env, 'VAPID_SUBJECT') || 'mailto:admin@school.local').trim();
  const safeTitle = String(title || 'স্কুল নোটিফিকেশন').trim().slice(0, 140) || 'স্কুল নোটিফিকেশন';
  const safeBody = String(bodyText || '').trim().slice(0, 600);
  if (!safeBody) return 'None';

  let sentAny = false;
  let hadFailure = false;

  for (const entry of tokens.slice(0, 25)) {
    if (entry.startsWith('{')) {
      if (!vapidPublicKey || !vapidPrivateKey) {
        hadFailure = true;
        continue;
      }
      try {
        const sub = JSON.parse(entry);
        if (sub && typeof sub.endpoint === 'string' && sub.keys?.p256dh && sub.keys?.auth) {
          const origin = new URL(sub.endpoint).origin;
          const jwt = await createVapidJwt(origin, vapidSubject, vapidPrivateKey, vapidPublicKey);
          const { endpoint, body } = await encryptWebPushPayload(
            sub,
            JSON.stringify({
              title: safeTitle,
              body: safeBody,
              url,
              tag: 'school-alert',
              data: { url, ...data },
            }),
            vapidPublicKey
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

          if (resp.ok || resp.status === 201) sentAny = true;
          else hadFailure = true;
        } else {
          hadFailure = true;
        }
      } catch {
        hadFailure = true;
      }
    } else {
      const v1 = await sendFcmV1Message(env, entry, {
        title: safeTitle,
        bodyText: safeBody,
        url,
        data,
      });
      if (v1.ok) {
        sentAny = true;
      } else if (v1.skipped && info.fcmServerKey) {
        try {
          const fcmResp = await fetch('https://fcm.googleapis.com/fcm/send', {
            method: 'POST',
            headers: {
              Authorization: `key=${info.fcmServerKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              to: entry,
              notification: { title: safeTitle, body: safeBody },
              data: { title: safeTitle, body: safeBody, url, ...data },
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

function collectPushTokensFromDoc(doc, usersById = new Map()) {
  const out = [];
  if (doc && Array.isArray(doc.pushTokens)) {
    for (const t of doc.pushTokens) {
      if (typeof t === 'string' && t.trim()) out.push(t.trim());
    }
  }
  const uids = [doc?.ownerUid, doc?.parentUid, doc?.userId, doc?.uid].filter(
    (u) => typeof u === 'string' && u.trim()
  );
  for (const uid of uids) {
    const uDoc = usersById.get(uid.trim());
    if (uDoc && Array.isArray(uDoc.pushTokens)) {
      for (const t of uDoc.pushTokens) {
        if (typeof t === 'string' && t.trim()) out.push(t.trim());
      }
    }
  }
  return Array.from(new Set(out));
}

async function sendWhatsAppCloud(env, toRaw, text) {
  const info = await resolvePlatformIntegrationsWithKV(env);
  const to = normalizeWhatsappDigits(toRaw);
  if (!to || !info.whatsappCloudToken || !info.whatsappPhoneNumberId) return 'None';
  try {
    const r = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(info.whatsappPhoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${info.whatsappCloudToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'text',
          text: { body: text },
        }),
      }
    );
    return r.ok ? 'Sent' : 'Failed';
  } catch {
    return 'Failed';
  }
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const caller = await verifyFirebaseCaller(context.request, env);
  if (!caller) {
    return jsonResponse({ error: 'Authentication required to dispatch notifications.' }, 401);
  }
  if (!caller.isStaffOrAdmin) {
    return jsonResponse({ error: 'Staff or Admin authorization required.' }, 403);
  }

  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  const messageBn = typeof body.messageBn === 'string' ? body.messageBn.trim().slice(0, 1500) : '';
  if (!messageBn) {
    return jsonResponse({ error: 'Message content is required.' }, 400);
  }

  const wantWhatsapp = body.skipWhatsapp !== true && body.whatsappEnabled === true;
  const wantMessenger = body.messengerEnabled !== false;
  const wantPush = body.pushEnabled !== false;
  const moduleType = String(body.moduleType || body.titleBn || 'School Alert').slice(0, 60);
  const subject = String(body.subject || body.titleBn || '').slice(0, 160);
  const sentByName = String(body.sentByName || caller.displayName || '').slice(0, 160);
  const sentByRole = String(body.sentByRole || caller.role || '').slice(0, 60);
  const explicitTag = String(body.tag || '').slice(0, 60);
  const pushTitle = String(body.titleBn || body.subject || moduleType || 'স্কুল নোটিফিকেশন').slice(0, 140);
  const pushUrl = typeof body.url === 'string' && body.url.trim() ? body.url.trim() : '/';

  if (!wantMessenger && !wantWhatsapp && !wantPush) {
    return jsonResponse({
      ok: true,
      whatsappSent: false,
      messengerSent: false,
      pushSent: false,
      whatsappStatus: 'None',
      messengerStatus: 'None',
      pushStatus: 'None',
    });
  }

  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
  if (!fsAuth) {
    return jsonResponse({
      ok: true,
      whatsappSent: false,
      messengerSent: false,
      pushSent: false,
      messengerStatus: wantMessenger ? 'Pending' : 'None',
      pushStatus: wantPush ? 'Pending' : 'None',
      error: 'Firestore access unavailable on worker',
    });
  }

  const targetType = String(body.targetType || 'student');
  let whatsappStatus = 'None';
  let messengerStatus = 'None';
  let pushStatus = 'None';
  let lastErr = '';

  const usersList = wantPush ? await fsListCollection(fsAuth, 'users', 500).catch(() => []) : [];
  const usersById = new Map();
  for (const u of usersList) {
    const uid = String(u.id || u.uid || '').trim();
    if (uid) usersById.set(uid, u);
  }

  const dispatchOne = async (target) => {
    const res = await sendMessengerGraphMessage({
      env,
      fsAuth,
      psid: target.psid,
      text: messageBn,
      moduleType,
      subject,
      studentId: target.studentId || '',
      studentCode: target.studentCode || '',
      studentName: target.studentName || '',
      guardianName: target.guardianName || '',
      sentByName,
      sentByRole,
      explicitTag,
    });
    return res;
  };

  if (targetType === 'student' && typeof body.studentId === 'string' && body.studentId.trim()) {
    const sid = body.studentId.trim();
    const stu = await fsGetDoc(fsAuth, 'students', sid).catch(() => null);
    const waPhone = String(body.recipientPhone || stu?.guardianPhone || '').trim();
    if (wantWhatsapp && waPhone) {
      whatsappStatus = await sendWhatsAppCloud(env, waPhone, messageBn);
    }
    if (wantPush) {
      const pushTokens = collectPushTokensFromDoc(stu, usersById);
      if (pushTokens.length > 0) {
        pushStatus = await sendWebPushToTokens(env, pushTokens, {
          title: pushTitle,
          bodyText: messageBn,
          url: pushUrl,
        });
      }
    }
    let psid = String(body.psid || stu?.guardianMessengerId || '').trim();
    if (!psid) {
      const mappings = await fsListCollection(fsAuth, 'guardian_messenger', 200).catch(() => []);
      const found = mappings.find(
        (m) => m.status === 'active' && Array.isArray(m.studentIds) && m.studentIds.includes(sid)
      );
      if (found?.psid) psid = String(found.psid);
    }
    if (wantMessenger && psid) {
      const r = await dispatchOne({
        psid,
        studentId: sid,
        studentCode: String(stu?.studentCode || body.studentCode || ''),
        studentName: String(stu?.nameBn || stu?.nameEn || body.studentName || ''),
        guardianName: String(stu?.guardianName || body.recipientName || ''),
      });
      messengerStatus = r.status === 'Skipped' ? 'Failed' : r.status;
      lastErr = r.errorMessage || '';
    }
  } else if (targetType === 'teacher' && typeof body.teacherId === 'string' && body.teacherId.trim()) {
    const tid = body.teacherId.trim();
    const tch = await fsGetDoc(fsAuth, 'teachers', tid).catch(() => null);
    const waPhone = String(body.recipientPhone || tch?.phone || '').trim();
    if (wantWhatsapp && waPhone) {
      whatsappStatus = await sendWhatsAppCloud(env, waPhone, messageBn);
    }
    if (wantPush) {
      const pushTokens = collectPushTokensFromDoc(tch, usersById);
      if (pushTokens.length > 0) {
        pushStatus = await sendWebPushToTokens(env, pushTokens, {
          title: pushTitle,
          bodyText: messageBn,
          url: pushUrl,
        });
      }
    }
    const psid = String(body.psid || tch?.messengerId || '').trim();
    if (wantMessenger && psid) {
      const r = await dispatchOne({
        psid,
        studentId: tid,
        studentCode: String(tch?.teacherCode || ''),
        studentName: String(tch?.nameBn || tch?.nameEn || ''),
      });
      messengerStatus = r.status === 'Skipped' ? 'Failed' : r.status;
      lastErr = r.errorMessage || '';
    }
  } else if (targetType === 'head_teacher') {
    const teachers = await fsListCollection(fsAuth, 'teachers', 100).catch(() => []);
    const head = teachers.find(
      (t) =>
        t.roleType === 'head_teacher' ||
        /head|principal|প্রধান/i.test(`${String(t.designationEn || '')} ${String(t.designationBn || '')}`)
    );
    const waPhone = String(body.recipientPhone || body.headTeacherPhone || head?.phone || '').trim();
    if (wantWhatsapp && waPhone) {
      whatsappStatus = await sendWhatsAppCloud(env, waPhone, messageBn);
    }
    if (wantPush && head) {
      const pushTokens = collectPushTokensFromDoc(head, usersById);
      if (pushTokens.length > 0) {
        pushStatus = await sendWebPushToTokens(env, pushTokens, {
          title: pushTitle,
          bodyText: messageBn,
          url: pushUrl,
        });
      }
    }
    const psid = String(head?.messengerId || '').trim();
    if (wantMessenger && psid) {
      const r = await dispatchOne({
        psid,
        studentId: String(head?.id || ''),
        studentCode: String(head?.teacherCode || ''),
        studentName: String(head?.nameBn || head?.nameEn || 'Head Teacher'),
      });
      messengerStatus = r.status === 'Skipped' ? 'Failed' : r.status;
      lastErr = r.errorMessage || '';
    }
  } else if (targetType === 'broadcast' || targetType === 'all_students' || targetType === 'all_staff') {
    const audience = String(body.audience || 'All');
    const targetClass = typeof body.targetClass === 'string' ? body.targetClass.trim() : '';
    const includeTeachers = targetType === 'all_staff' || audience === 'All' || audience === 'Teachers';
    const includeStudents =
      targetType === 'all_students' || audience === 'All' || audience === 'Students' || audience === 'Guardians';

    const targets = new Map();
    const allPushTokens = new Set();

    if (includeTeachers) {
      const teachers = await fsListCollection(fsAuth, 'teachers', 150).catch(() => []);
      for (const t of teachers) {
        if (wantPush) {
          collectPushTokensFromDoc(t, usersById).forEach((tok) => allPushTokens.add(tok));
        }
        const psid = String(t.messengerId || '').trim();
        if (psid && !targets.has(psid)) {
          targets.set(psid, {
            psid,
            studentId: String(t.id || ''),
            studentCode: String(t.teacherCode || ''),
            studentName: String(t.nameBn || t.nameEn || ''),
          });
        }
      }
    }
    if (includeStudents) {
      const students = await fsListCollection(fsAuth, 'students', 300).catch(() => []);
      for (const s of students) {
        if (s.status === 'Transferred') continue;
        if (targetClass && String(s.className || '') !== targetClass) continue;
        if (wantPush) {
          collectPushTokensFromDoc(s, usersById).forEach((tok) => allPushTokens.add(tok));
        }
        const psid = String(s.guardianMessengerId || '').trim();
        if (psid && !targets.has(psid)) {
          targets.set(psid, {
            psid,
            studentId: String(s.id || ''),
            studentCode: String(s.studentCode || ''),
            studentName: String(s.nameBn || s.nameEn || ''),
            guardianName: String(s.guardianName || ''),
          });
        }
      }
    }

    if (wantPush && allPushTokens.size > 0) {
      pushStatus = await sendWebPushToTokens(env, Array.from(allPushTokens), {
        title: pushTitle,
        bodyText: messageBn,
        url: pushUrl,
      });
    }

    if (wantMessenger) {
      let sentAny = false;
      for (const target of Array.from(targets.values()).slice(0, 60)) {
        const r = await dispatchOne(target);
        if (r.status === 'Sent') sentAny = true;
        else if (messengerStatus === 'None') {
          messengerStatus = r.status === 'Skipped' ? 'Failed' : r.status;
          lastErr = r.errorMessage || lastErr;
        }
      }
      if (sentAny) messengerStatus = 'Sent';
    }
  }

  return jsonResponse({
    ok: true,
    whatsappSent: whatsappStatus === 'Sent',
    messengerSent: messengerStatus === 'Sent',
    pushSent: pushStatus === 'Sent',
    whatsappStatus,
    messengerStatus,
    pushStatus,
    error: lastErr || undefined,
  });
}
