import { corsHeaders, jsonResponse } from '../_lib/messengerCore.js';
import { resolvePlatformIntegrationsWithKV } from '../_lib/platformConfig.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestGet(context) {
  const env = context.env || {};
  const info = await resolvePlatformIntegrationsWithKV(env);

  const whatsappReady = Boolean(info.whatsappCloudToken && info.whatsappPhoneNumberId);
  const messengerReady = Boolean(info.pageAccessToken);
  const pushReady = Boolean((info.vapidPublicKey && info.vapidPrivateKey) || info.fcmServerKey || info.vapidPublicKey);

  return jsonResponse({
    ok: true,
    runtime: 'cloudflare-pages',
    kvBound: info.kvBound,
    superAdminConfigured: info.superAdminConfigured,
    firebaseConfigured: info.activeFb.configured,
    firebaseSource: info.activeFb.source,
    cloudinarySignedReady: info.cloudinarySignedReady,
    cloudinaryUnsignedReady: info.cloudinaryUnsignedReady,
    cloudinaryStatus: info.cloudinaryStatus,
    whatsappReady,
    messengerReady,
    pushReady,
    vapidPublicKey: info.vapidPublicKey || '',
    publicCloudName: info.viteCloudinaryCloudName || info.cloudinaryCloudName || '',
    publicUploadPreset: info.cloudinaryUploadPreset || '',
    firebasePushConfig: info.firebasePushConfig,
    envSources: info.envSources,
  });
}
