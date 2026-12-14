import {
  corsHeaders,
  isSuperAdminEmailConfigured,
  jsonResponse,
  resolveActiveFirebaseConfigWithKV,
  upsertSessionUserAndAdmin,
  verifyFirebaseCaller,
} from '../../_lib/messengerCore.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestGet(context) {
  const env = context.env || {};
  const superAdminConfigured = isSuperAdminEmailConfigured(env);
  const activeFb = await resolveActiveFirebaseConfigWithKV(env);
  const caller = await verifyFirebaseCaller(context.request, env);

  if (!caller) {
    return jsonResponse({
      authenticated: false,
      emailVerified: false,
      isSuperAdmin: false,
      isPrimarySuperAdmin: false,
      accountStatus: 'active',
      superAdminConfigured,
      firebaseConfigured: activeFb.configured,
      firebaseSource: activeFb.source,
    });
  }

  const firestoreSynced = await upsertSessionUserAndAdmin(env, caller).catch(() => false);

  return jsonResponse({
    authenticated: true,
    uid: caller.uid,
    emailVerified: caller.emailVerified,
    accountStatus: caller.accountStatus || 'active',
    providerId: caller.providerId || 'password',
    role: caller.isPrimarySuperAdmin ? 'super_admin' : caller.role,
    isSuperAdmin: Boolean(caller.isPrimarySuperAdmin),
    isPrimarySuperAdmin: Boolean(caller.isPrimarySuperAdmin),
    superAdminConfigured,
    firebaseConfigured: activeFb.configured,
    firebaseSource: activeFb.source,
    firestoreSynced,
  });
}
