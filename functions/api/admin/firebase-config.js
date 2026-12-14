import {
  appendKvConfigAuditLog,
  corsHeaders,
  isSuperAdminEmailConfigured,
  jsonResponse,
  KV_FIREBASE_OVERRIDE_KEY,
  maskFirebaseApiKey,
  probeFirebaseWebApiKey,
  pushKvFirebaseHistory,
  readKvConfigAuditLogs,
  readKvFirebaseHistory,
  resolveActiveFirebaseConfigWithKV,
  resolveEnvFirebaseConfig,
  summarizeFirebaseHistory,
  validateFirebaseConfigInput,
  verifySuperAdmin,
  verifySuperAdminPassword,
} from '../../_lib/messengerCore.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestGet(context) {
  const env = context.env || {};
  const admin = await verifySuperAdmin(context.request, env);
  if (!admin) {
    return jsonResponse(
      {
        error: isSuperAdminEmailConfigured(env)
          ? 'Super Admin authorization required (must match SUPER_ADMIN_EMAIL).'
          : 'SUPER_ADMIN_EMAIL is not configured in Cloudflare Pages environment.',
        superAdminConfigured: isSuperAdminEmailConfigured(env),
      },
      403
    );
  }

  const active = await resolveActiveFirebaseConfigWithKV(env);
  const envCfg = resolveEnvFirebaseConfig(env);
  const history = await readKvFirebaseHistory(env);
  const auditLogs = await readKvConfigAuditLogs(env);

  return jsonResponse({
    ok: true,
    configured: active.configured,
    isCustom: active.isCustom,
    source: active.source,
    config: active.config,
    activeMaskedApiKey: maskFirebaseApiKey(active.config?.apiKey || ''),
    envConfigured: Boolean(envCfg),
    envProjectId: envCfg?.projectId || '',
    envFirestoreDatabaseId: envCfg?.firestoreDatabaseId || '(default)',
    kvBound: Boolean(env.SCHOOL_KV),
    hasConfigEncryptionKey: Boolean(env.CONFIG_ENCRYPTION_KEY && String(env.CONFIG_ENCRYPTION_KEY).trim()),
    hasServiceAccount: Boolean(
      (env.FIREBASE_SERVICE_ACCOUNT_JSON && String(env.FIREBASE_SERVICE_ACCOUNT_JSON).trim()) ||
        (env.GOOGLE_SERVICE_ACCOUNT_JSON && String(env.GOOGLE_SERVICE_ACCOUNT_JSON).trim())
    ),
    history: summarizeFirebaseHistory(history),
    auditLogs: auditLogs.slice(0, 60),
  });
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

  const clientIp = context.request.headers.get('cf-connecting-ip') || 'edge';
  const reauthPassword =
    typeof body.reauthPassword === 'string' ? body.reauthPassword : '';
  const action =
    body.reset === true || body.action === 'reset'
      ? 'reset'
      : body.action === 'rollback'
        ? 'rollback'
        : 'save';

  const currentActive = await resolveActiveFirebaseConfigWithKV(env);
  const reauthCheck = await verifySuperAdminPassword(
    env,
    reauthPassword,
    [currentActive.config?.apiKey || ''],
    `${clientIp}:${admin.email.toLowerCase()}`
  );
  if (!reauthCheck.ok) {
    await appendKvConfigAuditLog(env, {
      action: 'FAILED_PASSWORD_REAUTH',
      module: 'firebase_config',
      summary: `Rejected ${action} Firebase config change (${reauthCheck.error})`,
      actorUid: admin.uid,
      actorEmail: admin.email,
      previousProjectId: currentActive.config?.projectId || '',
      source: currentActive.source,
    });
    return jsonResponse({ ok: false, error: reauthCheck.error }, reauthCheck.status || 401);
  }

  if (action === 'reset') {
    if (currentActive.isCustom && currentActive.config) {
      await pushKvFirebaseHistory(env, {
        config: currentActive.config,
        source: 'ui_override',
        savedBy: admin.email,
        reason: 'Backup before Reset to Cloudflare Env',
      });
    }

    await env.SCHOOL_KV.delete(KV_FIREBASE_OVERRIDE_KEY);
    const afterReset = await resolveActiveFirebaseConfigWithKV(env);
    await appendKvConfigAuditLog(env, {
      action: 'RESET_FIREBASE_CONFIG',
      module: 'firebase_config',
      summary: `Cleared custom Firebase override (${currentActive.config?.projectId || 'none'}) → restored ${afterReset.config?.projectId || 'setup_required'} (${afterReset.source})`,
      actorUid: admin.uid,
      actorEmail: admin.email,
      previousProjectId: currentActive.config?.projectId || '',
      newProjectId: afterReset.config?.projectId || '',
      source: afterReset.source,
    });

    const history = await readKvFirebaseHistory(env);
    const auditLogs = await readKvConfigAuditLogs(env);
    return jsonResponse({
      ok: true,
      configured: afterReset.configured,
      isCustom: afterReset.isCustom,
      source: afterReset.source,
      config: afterReset.config,
      history: summarizeFirebaseHistory(history),
      auditLogs: auditLogs.slice(0, 60),
    });
  }

  if (action === 'rollback') {
    const history = await readKvFirebaseHistory(env);
    if (history.length === 0) {
      return jsonResponse(
        { ok: false, error: 'No previous Firebase configuration snapshot is available for rollback.' },
        404
      );
    }
    const requestedId = typeof body.snapshotId === 'string' ? body.snapshotId.trim() : '';
    const targetSnapshot = requestedId
      ? history.find((h) => h.id === requestedId)
      : history[0];
    if (!targetSnapshot?.config) {
      return jsonResponse({ ok: false, error: 'Selected rollback snapshot was not found.' }, 404);
    }

    const valid = validateFirebaseConfigInput(targetSnapshot.config);
    if (!valid.ok) {
      return jsonResponse({ ok: false, error: valid.error }, 400);
    }

    if (currentActive.config) {
      await pushKvFirebaseHistory(env, {
        config: currentActive.config,
        source: currentActive.source,
        savedBy: admin.email,
        reason: `Backup before Rollback to ${valid.config.projectId}`,
      });
    }

    await env.SCHOOL_KV.put(KV_FIREBASE_OVERRIDE_KEY, JSON.stringify(valid.config));
    await appendKvConfigAuditLog(env, {
      action: 'ROLLBACK_FIREBASE_CONFIG',
      module: 'firebase_config',
      summary: `Rolled back Firebase configuration from ${currentActive.config?.projectId || 'unset'} to ${valid.config.projectId} (DB: ${valid.config.firestoreDatabaseId})`,
      actorUid: admin.uid,
      actorEmail: admin.email,
      previousProjectId: currentActive.config?.projectId || '',
      newProjectId: valid.config.projectId,
      source: 'ui_override',
    });

    const nextHistory = await readKvFirebaseHistory(env);
    const auditLogs = await readKvConfigAuditLogs(env);
    return jsonResponse({
      ok: true,
      configured: true,
      isCustom: true,
      source: 'ui_override',
      config: valid.config,
      history: summarizeFirebaseHistory(nextHistory),
      auditLogs: auditLogs.slice(0, 60),
    });
  }

  const validation = validateFirebaseConfigInput({
    projectId: body.projectId,
    appId: body.appId,
    apiKey: body.apiKey,
    authDomain: body.authDomain,
    firestoreDatabaseId: body.firestoreDatabaseId || '(default)',
    storageBucket: body.storageBucket || '',
    messagingSenderId: body.messagingSenderId || '',
    measurementId: body.measurementId || '',
  });

  if (!validation.ok) {
    return jsonResponse({ ok: false, error: validation.error }, 400);
  }

  const candidate = validation.config;
  const probe = await probeFirebaseWebApiKey(candidate);
  if (!probe.ok) {
    await appendKvConfigAuditLog(env, {
      action: 'REJECTED_FIREBASE_CONFIG',
      module: 'firebase_config',
      summary: `Blocked invalid Firebase configuration for ${candidate.projectId}: ${probe.error}`,
      actorUid: admin.uid,
      actorEmail: admin.email,
      previousProjectId: currentActive.config?.projectId || '',
      newProjectId: candidate.projectId,
      source: currentActive.source,
    });
    return jsonResponse({ ok: false, error: probe.error }, 400);
  }

  if (currentActive.config) {
    await pushKvFirebaseHistory(env, {
      config: currentActive.config,
      source: currentActive.source,
      savedBy: admin.email,
      reason: `Backup before switching to ${candidate.projectId}`,
    });
  }

  await env.SCHOOL_KV.put(KV_FIREBASE_OVERRIDE_KEY, JSON.stringify(candidate));
  await appendKvConfigAuditLog(env, {
    action: 'SAVE_FIREBASE_CONFIG',
    module: 'firebase_config',
    summary: `Switched Firebase configuration from ${currentActive.config?.projectId || 'unset'} to ${candidate.projectId} (DB: ${candidate.firestoreDatabaseId})`,
    actorUid: admin.uid,
    actorEmail: admin.email,
    previousProjectId: currentActive.config?.projectId || '',
    newProjectId: candidate.projectId,
    source: 'ui_override',
  });

  const nextHistory = await readKvFirebaseHistory(env);
  const auditLogs = await readKvConfigAuditLogs(env);
  return jsonResponse({
    ok: true,
    configured: true,
    isCustom: true,
    source: 'ui_override',
    config: candidate,
    history: summarizeFirebaseHistory(nextHistory),
    auditLogs: auditLogs.slice(0, 60),
  });
}
