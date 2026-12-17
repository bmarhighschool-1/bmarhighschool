import { corsHeaders, jsonResponse, resolveActiveFirebaseConfigWithKV } from '../_lib/messengerCore.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestGet(context) {
  const active = await resolveActiveFirebaseConfigWithKV(context.env || {});
  return jsonResponse({
    configured: active.configured,
    config: active.config,
    isCustom: active.isCustom,
    source: active.source,
  });
}
