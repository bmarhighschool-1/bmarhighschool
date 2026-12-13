import { corsHeaders, jsonResponse, verifyFirebaseCaller } from '../../_lib/messengerCore.js';
import {
  normalizeWhatsappDigits,
  resolvePlatformIntegrationsWithKV,
} from '../../_lib/platformConfig.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const caller = await verifyFirebaseCaller(context.request, env);
  if (!caller) {
    return jsonResponse({ error: 'Authentication required to dispatch notifications.' }, 401);
  }

  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  const info = await resolvePlatformIntegrationsWithKV(env);
  const token = info.whatsappCloudToken;
  const phoneNumberId = info.whatsappPhoneNumberId;
  const normalizedTo = normalizeWhatsappDigits(body.to);
  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 1000) : '';

  if (!normalizedTo || !message) {
    return jsonResponse(
      {
        dispatched: false,
        status: 'Failed',
        errorReason: 'Invalid phone number (use full mobile number e.g. +88017XXXXXXXX) or empty message.',
      },
      400
    );
  }

  if (!token || !phoneNumberId) {
    return jsonResponse({
      dispatched: false,
      status: 'Pending',
      normalizedTo,
      errorReason: 'Meta WhatsApp Cloud API credentials not configured in Cloudflare Variables & Secrets.',
    });
  }

  try {
    const resp = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: normalizedTo,
          type: 'text',
          text: { body: message },
        }),
      }
    );

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return jsonResponse({
        dispatched: false,
        status: 'Failed',
        normalizedTo,
        errorReason: data?.error?.message || `WhatsApp API HTTP ${resp.status}`,
      });
    }

    return jsonResponse({
      dispatched: true,
      status: 'Sent',
      normalizedTo,
      messageId: data?.messages?.[0]?.id || '',
    });
  } catch (err) {
    return jsonResponse({
      dispatched: false,
      status: 'Failed',
      normalizedTo,
      errorReason: err instanceof Error ? err.message : 'Network error calling WhatsApp Cloud API',
    });
  }
}
