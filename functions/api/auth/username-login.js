import {
  corsHeaders,
  getSuperAdminEmail,
  getSuperAdminUsername,
  jsonResponse,
  resolveActiveFirebaseConfigWithKV,
} from '../../_lib/messengerCore.js';

const loginAttempts = new Map();

function checkRateLimit(key) {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec || rec.resetAt < now) {
    loginAttempts.set(key, { count: 1, resetAt: now + 10 * 60 * 1000 });
    return true;
  }
  if (rec.count >= 8) return false;
  rec.count += 1;
  return true;
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!rawUsername || !password) {
    return jsonResponse({ error: 'Username and password are required.' }, 400);
  }

  const clientIp = context.request.headers.get('cf-connecting-ip') || 'unknown';
  const normalizedInput = rawUsername.toLowerCase();
  if (!checkRateLimit(`${clientIp}:${normalizedInput}`)) {
    return jsonResponse(
      { error: 'Too many login attempts. Please wait a few minutes and try again.' },
      429
    );
  }

  const superAdminUsername = getSuperAdminUsername(env);
  const superAdminEmail = getSuperAdminEmail(env);

  if (!superAdminEmail) {
    if (normalizedInput === superAdminUsername) {
      return jsonResponse(
        { error: 'SUPER_ADMIN_EMAIL is not configured in Cloudflare Pages Secrets.' },
        503
      );
    }
    return jsonResponse({ error: 'Invalid username or password.' }, 401);
  }

  if (normalizedInput !== superAdminUsername && normalizedInput !== superAdminEmail) {
    return jsonResponse({ error: 'Invalid username or password.' }, 401);
  }

  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  if (!activeFb.configured || !activeFb.config?.apiKey) {
    return jsonResponse({ error: 'Firebase is not configured yet.' }, 503);
  }

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(
        activeFb.config.apiKey
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: superAdminEmail,
          password,
          returnSecureToken: true,
        }),
      }
    );

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data?.idToken || !data?.email) {
      const code = String(data?.error?.message || '');
      if (code.includes('INVALID_EMAIL')) {
        return jsonResponse(
          {
            error:
              'Firebase Authentication requires an email with a domain dot (e.g. superadmin@sajibmulla.com) in both Firebase Users and SUPER_ADMIN_EMAIL.',
          },
          400
        );
      }
      if (code.includes('TOO_MANY_ATTEMPTS')) {
        return jsonResponse(
          { error: 'Too many login attempts. Please wait and try again.' },
          429
        );
      }
      if (code.includes('USER_DISABLED')) {
        return jsonResponse({ error: 'This Super Admin account is disabled.' }, 403);
      }
      return jsonResponse({ error: 'Invalid username or password.' }, 401);
    }

    if (String(data.email).trim().toLowerCase() !== superAdminEmail) {
      return jsonResponse({ error: 'Invalid username or password.' }, 401);
    }

    return jsonResponse({
      ok: true,
      firebaseEmail: String(data.email).trim(),
    });
  } catch {
    return jsonResponse({ error: 'Unable to reach Firebase Authentication service.' }, 502);
  }
}
