import {
  corsHeaders,
  fsGetDoc,
  fsPatchDoc,
  jsonResponse,
  resolveFirestoreAuth,
  verifyFirebaseCaller,
} from '../../_lib/messengerCore.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const caller = await verifyFirebaseCaller(context.request, env);
  if (!caller) {
    return jsonResponse({ error: 'Authentication required to register push notifications.' }, 401);
  }

  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  const incomingTokens = Array.isArray(body.tokens)
    ? body.tokens.map((t) => String(t || '').trim()).filter((t) => t.length >= 10 && t.length <= 1000)
    : [];
  if (incomingTokens.length === 0) {
    return jsonResponse({ error: 'Valid push subscription token is required.' }, 400);
  }

  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
  if (!fsAuth) {
    return jsonResponse({ ok: true, targetCount: 0 });
  }

  const mergeArr = (existing) => {
    const prev = Array.isArray(existing) ? existing.map((v) => String(v || '').trim()) : [];
    return Array.from(new Set([...incomingTokens, ...prev].filter(Boolean))).slice(0, 10);
  };

  let targetCount = 0;
  const nowIso = new Date().toISOString();

  const userDoc = await fsGetDoc(fsAuth, 'users', caller.uid).catch(() => null);
  if (userDoc) {
    await fsPatchDoc(fsAuth, 'users', caller.uid, {
      pushTokens: mergeArr(userDoc.pushTokens),
      updatedAt: nowIso,
    }).catch(() => {});
    targetCount += 1;
  }

  const stuId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
  if (stuId) {
    const stu = await fsGetDoc(fsAuth, 'students', stuId).catch(() => null);
    if (stu) {
      await fsPatchDoc(fsAuth, 'students', stuId, {
        pushTokens: mergeArr(stu.pushTokens),
        updatedAt: nowIso,
      }).catch(() => {});
      targetCount += 1;
    }
  }

  const tchId = typeof body.teacherId === 'string' ? body.teacherId.trim() : '';
  if (tchId) {
    const tch = await fsGetDoc(fsAuth, 'teachers', tchId).catch(() => null);
    if (tch) {
      await fsPatchDoc(fsAuth, 'teachers', tchId, {
        pushTokens: mergeArr(tch.pushTokens),
        updatedAt: nowIso,
      }).catch(() => {});
      targetCount += 1;
    }
  }

  return jsonResponse({ ok: true, targetCount });
}
