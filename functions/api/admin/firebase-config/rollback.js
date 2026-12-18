import {
  appendKvConfigAuditLog,
  corsHeaders,
  getSuperAdminEmail,
  getSuperAdminUsername,
  jsonResponse,
  KV_FIREBASE_OVERRIDE_KEY,
  pushKvFirebaseHistory,
  readKvFirebaseHistory,
  resolveActiveFirebaseConfigWithKV,
  resolveEnvFirebaseConfig,
  validateFirebaseConfigInput,
  verifySuperAdminPassword,
} from '../../../_lib/messengerCore.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  if (!env.SCHOOL_KV) {
    return jsonResponse(
      { ok: false, error: 'Cloudflare KV binding (SCHOOL_KV) is not configured.' },
      503
    );
  }

  const active = await resolveActiveFirebaseConfigWithKV(env);
  if (!active.isCustom || active.source !== 'ui_override') {
    return jsonResponse(
      {
        ok: false,
        error: 'Emergency rollback is only available when a custom SCHOOL_KV Firebase override is active.',
      },
      400
    );
  }

  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  const identifier = typeof body.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const mode = body.mode === 'reset_to_env' ? 'reset_to_env' : 'rollback';

  const superAdminEmail = getSuperAdminEmail(env);
  const superAdminUsername = getSuperAdminUsername(env);
  if (!superAdminEmail) {
    return jsonResponse(
      { ok: false, error: 'SUPER_ADMIN_EMAIL is not configured in Cloudflare Pages Secrets.' },
      503
    );
  }

  if (!identifier || (identifier !== superAdminEmail && identifier !== superAdminUsername)) {
    return jsonResponse(
      { ok: false, error: 'Emergency rollback is restricted to Primary Super Admin credentials.' },
      403
    );
  }

  const envCfg = resolveEnvFirebaseConfig(env);
  const history = await readKvFirebaseHistory(env);
  const trustedKeys = [
    envCfg?.apiKey || '',
    ...history.map((h) => h?.config?.apiKey || ''),
  ].filter(Boolean);

  if (trustedKeys.length === 0) {
    return jsonResponse(
      {
        ok: false,
        error:
          'No trusted previous Firebase snapshot or Cloudflare Env Firebase configuration exists to verify against.',
      },
      503
    );
  }

  const clientIp = context.request.headers.get('cf-connecting-ip') || 'edge';
  const authCheck = await verifySuperAdminPassword(
    env,
    password,
    trustedKeys,
    `emergency:${clientIp}:${superAdminEmail}`
  );
  if (!authCheck.ok) {
    await appendKvConfigAuditLog(env, {
      action: 'FAILED_EMERGENCY_ROLLBACK',
      module: 'firebase_config',
      summary: `Rejected emergency rollback attempt (${authCheck.error})`,
      actorEmail: superAdminEmail,
      previousProjectId: active.config?.projectId || '',
      source: active.source,
    });
    return jsonResponse({ ok: false, error: authCheck.error }, authCheck.status || 401);
  }

  if (mode === 'rollback' && history.length > 0 && history[0]?.config) {
    const valid = validateFirebaseConfigInput(history[0].config);
    if (valid.ok) {
      if (active.config) {
        await pushKvFirebaseHistory(env, {
          config: active.config,
          source: active.source,
          savedBy: superAdminEmail,
          reason: 'Broken/previous config before Emergency Rollback',
        });
      }
      await env.SCHOOL_KV.put(KV_FIREBASE_OVERRIDE_KEY, JSON.stringify(valid.config));
      await appendKvConfigAuditLog(env, {
        action: 'EMERGENCY_ROLLBACK_FIREBASE_CONFIG',
        module: 'firebase_config',
        summary: `Emergency rollback from ${active.config?.projectId || 'broken'} to previous snapshot ${valid.config.projectId}`,
        actorEmail: superAdminEmail,
        previousProjectId: active.config?.projectId || '',
        newProjectId: valid.config.projectId,
        source: 'ui_override',
      });
      return jsonResponse({
        ok: true,
        restoredSource: 'history_snapshot',
        projectId: valid.config.projectId,
      });
    }
  }

  if (!envCfg) {
    return jsonResponse(
      {
        ok: false,
        error: 'No Cloudflare Env Firebase configuration or valid previous snapshot found to restore.',
      },
      404
    );
  }

  if (active.config) {
    await pushKvFirebaseHistory(env, {
      config: active.config,
      source: active.source,
      savedBy: superAdminEmail,
      reason: 'Backup before Emergency Reset to Cloudflare Env',
    });
  }
  await env.SCHOOL_KV.delete(KV_FIREBASE_OVERRIDE_KEY);
  await appendKvConfigAuditLog(env, {
    action: 'EMERGENCY_RESET_FIREBASE_CONFIG',
    module: 'firebase_config',
    summary: `Emergency reset custom Firebase override (${active.config?.projectId || 'broken'}) back to Cloudflare Env (${envCfg.projectId})`,
    actorEmail: superAdminEmail,
    previousProjectId: active.config?.projectId || '',
    newProjectId: envCfg.projectId,
    source: 'env',
  });

  return jsonResponse({
    ok: true,
    restoredSource: 'env',
    projectId: envCfg.projectId,
  });
}
