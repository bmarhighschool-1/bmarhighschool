import {
  appendKvConfigAuditLog,
  corsHeaders,
  isSuperAdminEmailConfigured,
  jsonResponse,
  KV_FIREBASE_OVERRIDE_KEY,
  normalizeFirebaseConfigObj,
  resolveActiveFirebaseConfigWithKV,
  verifySuperAdmin,
} from '../../_lib/messengerCore.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const admin = await verifySuperAdmin(context.request, env);
  if (!admin) {
    return jsonResponse(
      {
        error: isSuperAdminEmailConfigured(env)
          ? 'Super Admin authorization required (must match SUPER_ADMIN_EMAIL).'
          : 'SUPER_ADMIN_EMAIL is not configured in Cloudflare Pages environment.',
      },
      403
    );
  }

  if (!env.SCHOOL_KV) {
    return jsonResponse(
      {
        ok: false,
        error:
          'Cloudflare KV binding (SCHOOL_KV) is not configured. Bind SCHOOL_KV in Cloudflare Pages → Settings → Bindings.',
      },
      503
    );
  }

  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  if (body.reset === true) {
    await env.SCHOOL_KV.delete(KV_FIREBASE_OVERRIDE_KEY);
    await appendKvConfigAuditLog(env, {
      action: 'RESET_FIREBASE_CONFIG',
      module: 'firebase_config',
      summary: 'Cleared custom Firebase override from SCHOOL_KV',
      actorUid: admin.uid,
      actorEmail: admin.email,
    });
    const afterReset = await resolveActiveFirebaseConfigWithKV(env);
    return jsonResponse({
      ok: true,
      configured: afterReset.configured,
      isCustom: afterReset.isCustom,
      source: afterReset.source,
      config: afterReset.config,
    });
  }

  const candidate = normalizeFirebaseConfigObj({
    projectId: body.projectId,
    appId: body.appId,
    apiKey: body.apiKey,
    authDomain: body.authDomain,
    firestoreDatabaseId: body.firestoreDatabaseId || '(default)',
    storageBucket: body.storageBucket || '',
    messagingSenderId: body.messagingSenderId || '',
    measurementId: body.measurementId || '',
  });

  if (!candidate) {
    return jsonResponse(
      { error: 'projectId, appId, apiKey, and authDomain are required.' },
      400
    );
  }

  await env.SCHOOL_KV.put(KV_FIREBASE_OVERRIDE_KEY, JSON.stringify(candidate));
  await appendKvConfigAuditLog(env, {
    action: 'SAVE_FIREBASE_CONFIG',
    module: 'firebase_config',
    summary: `Saved Firebase configuration (${candidate.projectId}) to SCHOOL_KV`,
    actorUid: admin.uid,
    actorEmail: admin.email,
  });

  return jsonResponse({
    ok: true,
    configured: true,
    isCustom: true,
    source: 'ui_override',
    config: candidate,
  });
}
