import {
  corsHeaders,
  fetchFacebookPageProfile,
  fsGetDoc,
  fsListCollection,
  fsPatchDoc,
  fsSetDoc,
  isValidPsid,
  jsonResponse,
  parseServiceAccountEnv,
  resolveFirestoreAuth,
  resolveMessengerEnvWithKV,
  sendMessengerGraphMessage,
  verifyFirebaseCaller,
} from '../../_lib/messengerCore.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

async function requireStaffCaller(context) {
  const caller = await verifyFirebaseCaller(context.request, context.env || {});
  if (!caller) {
    return { errorResp: jsonResponse({ error: 'Authentication required.' }, 401) };
  }
  if (!caller.isStaffOrAdmin) {
    return { errorResp: jsonResponse({ error: 'Staff or Admin authorization required.' }, 403) };
  }
  return { caller };
}

export async function onRequestGet(context) {
  const action = String(context.params?.action || '').trim();
  const env = context.env || {};
  const cfg = await resolveMessengerEnvWithKV(env);
  const url = new URL(context.request.url);

  if (action === 'webhook-check') {
    const authCheck = await requireStaffCaller(context);
    if (authCheck.errorResp) return authCheck.errorResp;
    return jsonResponse({
      ok: Boolean(cfg.verifyToken),
      callbackUrl: `${url.origin}/api/webhooks/messenger`,
      hasVerifyToken: Boolean(cfg.verifyToken),
      hasAppSecret: Boolean(cfg.appSecret),
      hasPageAccessToken: Boolean(cfg.pageAccessToken),
      hasPageId: Boolean(cfg.pageId),
      hasServiceAccount: Boolean(parseServiceAccountEnv(env)),
    });
  }

  if (action === 'status') {
    const authCheck = await requireStaffCaller(context);
    if (authCheck.errorResp) return authCheck.errorResp;
    const { caller } = authCheck;
    const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
    const settingsDoc = fsAuth
      ? await fsGetDoc(fsAuth, 'messenger_settings', 'main').catch(() => null)
      : null;
    const pageInfo = await fetchFacebookPageProfile(env);
    return jsonResponse({
      ok: true,
      apiConnected: pageInfo.connected,
      pageId: pageInfo.pageId || cfg.pageId || '',
      pageName: pageInfo.pageName || settingsDoc?.pageName || '',
      pageUsername: pageInfo.pageUsername || settingsDoc?.pageUsername || '',
      callbackUrl: `${url.origin}/api/webhooks/messenger`,
      hasVerifyToken: Boolean(cfg.verifyToken),
      hasPageAccessToken: Boolean(cfg.pageAccessToken),
      hasAppSecret: Boolean(cfg.appSecret),
      hasServiceAccount: Boolean(parseServiceAccountEnv(env)),
      webhookVerified: Boolean(settingsDoc?.webhookVerified || settingsDoc?.lastWebhookEventAt),
      lastWebhookEventAt: settingsDoc?.lastWebhookEventAt || null,
      lastSuccessfulSendAt: settingsDoc?.lastSuccessfulSendAt || null,
      lastError: pageInfo.error || settingsDoc?.lastError || '',
      settings: settingsDoc || {},
    });
  }

  if (action === 'history') {
    const authCheck = await requireStaffCaller(context);
    if (authCheck.errorResp) return authCheck.errorResp;
    const { caller } = authCheck;
    const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
    const logs = fsAuth ? await fsListCollection(fsAuth, 'messenger_logs', 150) : [];
    logs.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return jsonResponse({ ok: true, logs });
  }

  if (action === 'mappings') {
    const authCheck = await requireStaffCaller(context);
    if (authCheck.errorResp) return authCheck.errorResp;
    const { caller } = authCheck;
    const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
    const mappings = fsAuth ? await fsListCollection(fsAuth, 'guardian_messenger', 200) : [];
    mappings.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return jsonResponse({ ok: true, mappings });
  }

  return jsonResponse({ error: `Unknown Messenger GET endpoint: ${action}` }, 404);
}

export async function onRequestPost(context) {
  const action = String(context.params?.action || '').trim();
  const env = context.env || {};
  const authCheck = await requireStaffCaller(context);
  if (authCheck.errorResp) return authCheck.errorResp;
  const { caller } = authCheck;

  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);

  if (action === 'test-connection') {
    if (!caller.isAdmin) {
      return jsonResponse({ error: 'Admin authorization required.' }, 403);
    }
    const profile = await fetchFacebookPageProfile(env);
    const nowIso = new Date().toISOString();
    if (fsAuth) {
      const existing = await fsGetDoc(fsAuth, 'messenger_settings', 'main').catch(() => ({}));
      await fsSetDoc(fsAuth, 'messenger_settings', 'main', {
        ...(existing || {}),
        pageId: profile.pageId || existing?.pageId || '',
        pageName: profile.pageName || existing?.pageName || '',
        pageUsername: profile.pageUsername || existing?.pageUsername || '',
        lastConnectionTestAt: nowIso,
        lastError: profile.connected ? '' : profile.error || 'Connection test failed',
        updatedAt: nowIso,
      }).catch(() => {});
    }
    const msgCfg = await resolveMessengerEnvWithKV(env);
    return jsonResponse({
      ok: profile.connected,
      ...profile,
      hasVerifyToken: Boolean(msgCfg.verifyToken),
      hasAppSecret: Boolean(msgCfg.appSecret),
      hasServiceAccount: Boolean(parseServiceAccountEnv(env)),
    });
  }

  if (action === 'test-message') {
    if (!caller.isAdmin) {
      return jsonResponse({ error: 'Admin authorization required.' }, 403);
    }
    const psid = String(body.psid || '').trim();
    const messageText = String(
      body.messageText || 'এটি আপনার স্কুল ম্যানেজমেন্ট সফটওয়্যারের Facebook Messenger API টেস্ট মেসেজ।'
    ).trim();
    const bypassPolicy = body.bypassPolicy !== false;
    const result = await sendMessengerGraphMessage({
      env,
      fsAuth,
      psid,
      text: messageText,
      moduleType: 'Admin Test',
      subject: 'Test Message',
      studentId: String(body.studentId || ''),
      studentCode: String(body.studentCode || ''),
      studentName: String(body.studentName || ''),
      sentByName: caller.displayName,
      sentByRole: caller.role,
      explicitTag: String(body.tag || ''),
      bypassPolicy,
    });
    return jsonResponse(result, result.ok ? 200 : 200);
  }

  if (action === 'send') {
    const psid = String(body.psid || '').trim();
    const messageText = String(body.messageText || '').trim();
    const result = await sendMessengerGraphMessage({
      env,
      fsAuth,
      psid,
      text: messageText,
      moduleType: String(body.moduleType || 'Direct Message'),
      subject: String(body.subject || ''),
      studentId: String(body.studentId || ''),
      studentCode: String(body.studentCode || ''),
      studentName: String(body.studentName || ''),
      guardianName: String(body.guardianName || ''),
      sentByName: String(body.sentByName || caller.displayName),
      sentByRole: String(body.sentByRole || caller.role),
      explicitTag: String(body.tag || ''),
      bypassPolicy: body.bypassPolicy === true && caller.isAdmin,
    });
    return jsonResponse(result);
  }

  if (action === 'link') {
    if (!caller.isAdmin) {
      return jsonResponse({ error: 'Admin authorization required.' }, 403);
    }
    const psid = String(body.psid || '').trim();
    if (!isValidPsid(psid)) {
      return jsonResponse({ error: 'Valid numeric Facebook PSID is required.' }, 400);
    }
    if (!fsAuth) {
      return jsonResponse({ error: 'Firestore access unavailable.' }, 500);
    }
    const existing = await fsGetDoc(fsAuth, 'guardian_messenger', psid).catch(() => null);
    const studentIds = Array.isArray(body.studentIds)
      ? Array.from(new Set(body.studentIds.map((v) => String(v || '').trim()).filter(Boolean)))
      : Array.isArray(existing?.studentIds)
        ? existing.studentIds
        : [];
    const studentNames = Array.isArray(body.studentNames)
      ? Array.from(new Set(body.studentNames.map((v) => String(v || '').trim()).filter(Boolean)))
      : Array.isArray(existing?.studentNames)
        ? existing.studentNames
        : [];
    const nowIso = new Date().toISOString();
    const nextDoc = {
      psid,
      guardianName: String(body.guardianName || existing?.guardianName || 'Guardian').slice(0, 160),
      studentIds,
      studentNames,
      consent: body.consent !== undefined ? Boolean(body.consent) : existing?.consent !== false,
      status: ['active', 'disconnected', 'blocked'].includes(String(body.status || ''))
        ? String(body.status)
        : existing?.status || 'active',
      lastInteractionAt: existing?.lastInteractionAt || nowIso,
      linkedSource: 'admin_manual',
      updatedAt: nowIso,
      createdAt: existing?.createdAt || nowIso,
    };
    await fsSetDoc(fsAuth, 'guardian_messenger', psid, nextDoc);

    for (const sid of studentIds) {
      await fsPatchDoc(fsAuth, 'students', sid, {
        guardianMessengerId: nextDoc.status === 'active' ? psid : '',
        updatedAt: nowIso,
      }).catch(() => {});
    }

    return jsonResponse({ ok: true, mapping: nextDoc });
  }

  return jsonResponse({ error: `Unknown Messenger POST endpoint: ${action}` }, 404);
}
