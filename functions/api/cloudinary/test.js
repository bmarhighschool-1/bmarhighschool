import { corsHeaders, jsonResponse, verifySuperAdmin } from '../../_lib/messengerCore.js';
import { resolvePlatformIntegrationsWithKV } from '../../_lib/platformConfig.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const admin = await verifySuperAdmin(context.request, env);
  if (!admin) {
    return jsonResponse({ error: 'Super Admin authorization required.' }, 403);
  }

  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  const info = await resolvePlatformIntegrationsWithKV(env);
  const cloudName =
    (typeof body.cloudinaryCloudName === 'string' && body.cloudinaryCloudName.trim()) ||
    info.cloudinaryCloudName ||
    info.viteCloudinaryCloudName ||
    '';
  const apiKey =
    (typeof body.cloudinaryApiKey === 'string' && body.cloudinaryApiKey.trim()) ||
    info.cloudinaryApiKey ||
    '';
  const apiSecret =
    (typeof body.cloudinaryApiSecret === 'string' && body.cloudinaryApiSecret.trim()) ||
    info.cloudinaryApiSecret ||
    '';
  const uploadPreset =
    (typeof body.cloudinaryUploadPreset === 'string' && body.cloudinaryUploadPreset.trim()) ||
    info.cloudinaryUploadPreset ||
    '';

  if (!cloudName) {
    return jsonResponse({
      ok: false,
      status: 'not_configured',
      mode: 'none',
      message: 'CLOUDINARY_CLOUD_NAME is not configured.',
    });
  }

  if (apiKey && apiSecret) {
    try {
      const auth = btoa(`${apiKey}:${apiSecret}`);
      const pingResp = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/ping`,
        { headers: { Authorization: `Basic ${auth}` } }
      );
      if (pingResp.ok) {
        return jsonResponse({
          ok: true,
          status: 'connected',
          mode: 'signed',
          message: `Connected to Cloudinary (${cloudName}) with signed API credentials.`,
        });
      }
      const errTxt = await pingResp.text().catch(() => '');
      return jsonResponse({
        ok: false,
        status: 'configuration_error',
        mode: 'signed',
        message: `Cloudinary verification failed (${pingResp.status}): ${errTxt.slice(0, 160)}`,
      });
    } catch (err) {
      return jsonResponse({
        ok: false,
        status: 'configuration_error',
        mode: 'signed',
        message: err instanceof Error ? err.message : 'Network error reaching Cloudinary API.',
      });
    }
  }

  if (uploadPreset) {
    return jsonResponse({
      ok: true,
      status: 'connected',
      mode: 'unsigned',
      message: `Cloudinary Cloud Name (${cloudName}) and Upload Preset (${uploadPreset}) are set for unsigned uploads. Add CLOUDINARY_API_KEY & CLOUDINARY_API_SECRET for signed uploads.`,
    });
  }

  return jsonResponse({
    ok: false,
    status: 'configuration_error',
    mode: 'none',
    message:
      'CLOUDINARY_CLOUD_NAME is set, but neither signed API credentials (CLOUDINARY_API_KEY + CLOUDINARY_API_SECRET) nor CLOUDINARY_UPLOAD_PRESET are configured.',
  });
}
