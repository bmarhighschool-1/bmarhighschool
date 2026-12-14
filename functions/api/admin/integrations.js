import {
  appendKvConfigAuditLog,
  corsHeaders,
  encryptKvJson,
  isSuperAdminEmailConfigured,
  jsonResponse,
  KV_INTEGRATIONS_KEY,
  readKvStoredIntegrations,
  verifySuperAdmin,
  verifySuperAdminPassword,
} from '../../_lib/messengerCore.js';
import { maskSecret, resolvePlatformIntegrationsWithKV } from '../../_lib/platformConfig.js';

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

  const info = await resolvePlatformIntegrationsWithKV(env);
  return jsonResponse({
    cloudinaryCloudName: info.cloudinaryCloudName || '',
    cloudinaryApiKey: info.cloudinaryApiKey || '',
    hasCloudinaryApiSecret: Boolean(info.cloudinaryApiSecret),
    cloudinaryApiSecretMasked: maskSecret(info.cloudinaryApiSecret),
    cloudinaryApiSecretSource: info.cloudinaryApiSecretSource,
    cloudinarySignedReady: info.cloudinarySignedReady,
    cloudinaryUnsignedReady: info.cloudinaryUnsignedReady,
    cloudinaryStatus: info.cloudinaryStatus,
    viteCloudinaryCloudName: info.viteCloudinaryCloudName || '',
    cloudinaryUploadPreset: info.cloudinaryUploadPreset || '',
    hasWhatsappCloudToken: Boolean(info.whatsappCloudToken),
    whatsappCloudTokenMasked: maskSecret(info.whatsappCloudToken),
    whatsappPhoneNumberId: info.whatsappPhoneNumberId || '',
    messengerPageId: info.pageId || '',
    hasMessengerPageAccessToken: Boolean(info.pageAccessToken),
    messengerPageAccessTokenMasked: maskSecret(info.pageAccessToken),
    hasMessengerAppSecret: Boolean(info.appSecret),
    messengerAppSecretMasked: maskSecret(info.appSecret),
    messengerVerifyToken: info.verifyToken || '',
    vapidPublicKey: info.vapidPublicKey || '',
    hasVapidPrivateKey: Boolean(info.vapidPrivateKey),
    vapidPrivateKeyMasked: maskSecret(info.vapidPrivateKey),
    hasFcmServerKey: Boolean(info.fcmServerKey),
    fcmServerKeyMasked: maskSecret(info.fcmServerKey),
    kvBound: info.kvBound,
    superAdminConfigured: info.superAdminConfigured,
    hasConfigEncryptionKey: info.hasConfigEncryptionKey,
    envSources: info.envSources,
    cloudflareChecklist: info.cloudflareChecklist,
    updatedAt: info.updatedAt || null,
    updatedBy: info.updatedBy || (info.envSources.cloudinary ? 'Cloudflare Environment' : null),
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
          'Cloudflare KV binding (SCHOOL_KV) is not configured. Bind a KV namespace named SCHOOL_KV in Cloudflare Pages → Settings → Bindings.',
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
  const reauthCheck = await verifySuperAdminPassword(
    env,
    typeof body.reauthPassword === 'string' ? body.reauthPassword : '',
    [],
    `${clientIp}:${admin.email.toLowerCase()}`
  );
  if (!reauthCheck.ok) {
    await appendKvConfigAuditLog(env, {
      action: 'FAILED_PASSWORD_REAUTH',
      module: 'integrations',
      summary: `Rejected integration secret update (${reauthCheck.error})`,
      actorUid: admin.uid,
      actorEmail: admin.email,
    });
    return jsonResponse({ ok: false, error: reauthCheck.error }, reauthCheck.status || 401);
  }

  const current = await readKvStoredIntegrations(env);
  const cleanStr = (v, max = 240) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

  const next = {
    ...current,
    cloudinaryCloudName:
      cleanStr(body.cloudinaryCloudName, 120) ?? current.cloudinaryCloudName,
    cloudinaryApiKey:
      cleanStr(body.cloudinaryApiKey, 120) ?? current.cloudinaryApiKey,
    viteCloudinaryCloudName:
      cleanStr(body.viteCloudinaryCloudName, 120) ?? current.viteCloudinaryCloudName,
    cloudinaryUploadPreset:
      cleanStr(body.cloudinaryUploadPreset, 120) ?? current.cloudinaryUploadPreset,
    whatsappPhoneNumberId:
      cleanStr(body.whatsappPhoneNumberId, 120) ?? current.whatsappPhoneNumberId,
    messengerPageId:
      cleanStr(body.messengerPageId, 120) ?? current.messengerPageId,
    messengerVerifyToken:
      cleanStr(body.messengerVerifyToken, 120) ?? current.messengerVerifyToken,
    vapidPublicKey:
      cleanStr(body.vapidPublicKey, 240) ?? current.vapidPublicKey,
    updatedAt: new Date().toISOString(),
    updatedBy: admin.email,
  };

  if (body.clearCloudinaryApiSecret === true) {
    delete next.cloudinaryApiSecret;
  } else {
    const secretVal = cleanStr(body.cloudinaryApiSecret, 256);
    if (secretVal) next.cloudinaryApiSecret = secretVal;
  }

  if (body.clearWhatsappCloudToken === true) {
    delete next.whatsappCloudToken;
  } else {
    const tokenVal = cleanStr(body.whatsappCloudToken, 512);
    if (tokenVal) next.whatsappCloudToken = tokenVal;
  }

  if (body.clearMessengerPageAccessToken === true) {
    delete next.messengerPageAccessToken;
  } else {
    const msgTok = cleanStr(body.messengerPageAccessToken, 512);
    if (msgTok) next.messengerPageAccessToken = msgTok;
  }

  if (body.clearMessengerAppSecret === true) {
    delete next.messengerAppSecret;
  } else {
    const appSec = cleanStr(body.messengerAppSecret, 256);
    if (appSec) next.messengerAppSecret = appSec;
  }

  if (body.clearVapidPrivateKey === true) {
    delete next.vapidPrivateKey;
  } else {
    const vPriv = cleanStr(body.vapidPrivateKey, 256);
    if (vPriv) next.vapidPrivateKey = vPriv;
  }

  if (body.clearFcmServerKey === true) {
    delete next.fcmServerKey;
  } else {
    const fcmVal = cleanStr(body.fcmServerKey, 512);
    if (fcmVal) next.fcmServerKey = fcmVal;
  }

  await env.SCHOOL_KV.put(KV_INTEGRATIONS_KEY, await encryptKvJson(env, next));
  await appendKvConfigAuditLog(env, {
    action: 'UPDATE_INTEGRATION_CONFIG',
    module: 'integrations',
    summary: `Updated integrations (Cloudinary: ${next.cloudinaryCloudName || 'unset'})`,
    actorUid: admin.uid,
    actorEmail: admin.email,
  });

  const info = await resolvePlatformIntegrationsWithKV(env);
  return jsonResponse({
    ok: true,
    cloudinarySignedReady: info.cloudinarySignedReady,
    cloudinaryUnsignedReady: info.cloudinaryUnsignedReady,
    cloudinaryStatus: info.cloudinaryStatus,
    cloudinaryApiSecretSource: info.cloudinaryApiSecretSource,
    whatsappReady: Boolean(info.whatsappCloudToken && info.whatsappPhoneNumberId),
    messengerReady: Boolean(info.pageAccessToken),
    pushReady: Boolean((info.vapidPublicKey && info.vapidPrivateKey) || info.fcmServerKey || info.vapidPublicKey),
    vapidPublicKey: info.vapidPublicKey || '',
    hasCloudinaryApiSecret: Boolean(info.cloudinaryApiSecret),
    cloudinaryApiSecretMasked: maskSecret(info.cloudinaryApiSecret),
    hasWhatsappCloudToken: Boolean(info.whatsappCloudToken),
    whatsappCloudTokenMasked: maskSecret(info.whatsappCloudToken),
    messengerPageId: info.pageId || '',
    hasMessengerPageAccessToken: Boolean(info.pageAccessToken),
    messengerPageAccessTokenMasked: maskSecret(info.pageAccessToken),
    hasMessengerAppSecret: Boolean(info.appSecret),
    messengerAppSecretMasked: maskSecret(info.appSecret),
    messengerVerifyToken: info.verifyToken || '',
    hasVapidPrivateKey: Boolean(info.vapidPrivateKey),
    vapidPrivateKeyMasked: maskSecret(info.vapidPrivateKey),
    hasFcmServerKey: Boolean(info.fcmServerKey),
    fcmServerKeyMasked: maskSecret(info.fcmServerKey),
    envSources: info.envSources,
    cloudflareChecklist: info.cloudflareChecklist,
  });
}
