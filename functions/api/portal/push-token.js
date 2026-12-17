import {
  corsHeaders,
  jsonResponse,
  readEnv,
} from '../../_lib/messengerCore.js';
import { handleCentralMessengerCf } from '../../_lib/centralMessengerCf.js';

const KV_PORTAL_SNAPSHOT_KEY = 'sms:portal_snapshot';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fromBase64Url(b64u) {
  const padded = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  const raw = atob(padded + pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function verifyPortalTokenStandalone(request, env) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ps1.')) return null;
  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'ps1') return null;
  const [, body, sig] = parts;
  if (!body || !sig) return null;
  try {
    const seed =
      readEnv(env, 'CONFIG_ENCRYPTION_KEY') ||
      readEnv(env, 'SUPER_ADMIN_EMAIL') ||
      'school-kv-encryption-fallback-seed';
    const raw = await crypto.subtle.digest('SHA-256', encoder.encode(`hmac:${seed}`));
    const hmacKey = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    const expectedBuf = await crypto.subtle.sign('HMAC', hmacKey, encoder.encode(body));
    const expectedSig = toBase64Url(new Uint8Array(expectedBuf));
    if (!timingSafeEqualBytes(encoder.encode(sig), encoder.encode(expectedSig))) return null;
    const decoded = JSON.parse(decoder.decode(fromBase64Url(body)));
    if (!decoded.exp || decoded.exp < Date.now() || !decoded.recordId) return null;
    return decoded;
  } catch {
    return null;
  }
}

async function readPortalSnapshot(env) {
  if (!env?.SCHOOL_KV) return {};
  try {
    const raw = await env.SCHOOL_KV.get(KV_PORTAL_SNAPSHOT_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

async function writePortalSnapshot(env, snap) {
  if (!env?.SCHOOL_KV) return;
  await env.SCHOOL_KV.put(KV_PORTAL_SNAPSHOT_KEY, JSON.stringify(snap));
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const snap = await readPortalSnapshot(env);
  const resp = await handleCentralMessengerCf({
    request: context.request,
    env,
    route: '/portal/push-token',
    method: 'POST',
    snap,
    writeSnap: (next) => writePortalSnapshot(env, next),
    verifyPortalToken: verifyPortalTokenStandalone,
    resolveCfPortalPermissionsLive: async () => new Set(),
  });
  return resp || jsonResponse({ error: 'Unable to process push token request.' }, 500);
}

export async function onRequestDelete(context) {
  const env = context.env || {};
  const snap = await readPortalSnapshot(env);
  const resp = await handleCentralMessengerCf({
    request: context.request,
    env,
    route: '/portal/push-token',
    method: 'DELETE',
    snap,
    writeSnap: (next) => writePortalSnapshot(env, next),
    verifyPortalToken: verifyPortalTokenStandalone,
    resolveCfPortalPermissionsLive: async () => new Set(),
  });
  return resp || jsonResponse({ error: 'Unable to remove push token.' }, 500);
}
