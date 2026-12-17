import {
  corsHeaders,
  processMetaWebhookPayload,
  resolveMessengerEnvWithKV,
  textResponse,
  timingSafeEqualStr,
  verifyMetaSignature,
} from '../../_lib/messengerCore.js';

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(),
  });
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const mode = url.searchParams.get('hub.mode') || '';
  const token = url.searchParams.get('hub.verify_token') || '';
  const challenge = url.searchParams.get('hub.challenge');

  const cfg = await resolveMessengerEnvWithKV(context.env || {});
  if (!cfg.verifyToken) {
    return textResponse('VERIFY_TOKEN is not configured', 403);
  }

  if (
    mode === 'subscribe' &&
    timingSafeEqualStr(token, cfg.verifyToken) &&
    typeof challenge === 'string' &&
    challenge.length > 0
  ) {
    return textResponse(challenge, 200);
  }

  return textResponse('Forbidden', 403);
}

export async function onRequestPost(context) {
  const rawBody = await context.request.text();
  const cfg = await resolveMessengerEnvWithKV(context.env || {});
  const sigHeader = context.request.headers.get('x-hub-signature-256') || '';

  const sigCheck = await verifyMetaSignature(rawBody, sigHeader, cfg.appSecret);
  if (!sigCheck.valid) {
    return textResponse('Invalid X-Hub-Signature-256', 403);
  }

  let parsed = null;
  try {
    parsed = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    return textResponse('Invalid JSON payload', 400);
  }

  // Acknowledge Meta immediately (<20s requirement) and process asynchronously via waitUntil
  const work = processMetaWebhookPayload(parsed, context.env || {}).catch(() => {});
  if (typeof context.waitUntil === 'function') {
    context.waitUntil(work);
  } else {
    await work;
  }

  return textResponse('EVENT_RECEIVED', 200);
}
