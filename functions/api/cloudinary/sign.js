import { corsHeaders, jsonResponse, verifyFirebaseCaller } from '../../_lib/messengerCore.js';
import {
  ALLOWED_CLOUDINARY_FOLDERS,
  resolvePlatformIntegrationsWithKV,
  sha1Hex,
} from '../../_lib/platformConfig.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const caller = await verifyFirebaseCaller(context.request, env);
  if (!caller) {
    return jsonResponse({ error: 'Authentication required for signed uploads.' }, 401);
  }

  const info = await resolvePlatformIntegrationsWithKV(env);
  const cloudName = info.cloudinaryCloudName || info.viteCloudinaryCloudName;
  const apiKey = info.cloudinaryApiKey;
  const apiSecret = info.cloudinaryApiSecret;

  if (!cloudName || !apiKey || !apiSecret) {
    return jsonResponse({ signed: false });
  }

  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  const requestedFolder = typeof body.folder === 'string' ? body.folder : 'school/banners';
  const folder = ALLOWED_CLOUDINARY_FOLDERS.has(requestedFolder) ? requestedFolder : 'school/banners';
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await sha1Hex(`folder=${folder}&timestamp=${timestamp}${apiSecret}`);

  return jsonResponse({
    signed: true,
    cloudName,
    apiKey,
    timestamp,
    folder,
    signature,
  });
}
