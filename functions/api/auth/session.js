import {
  corsHeaders,
  fsGetDoc,
  fsSetDoc,
  getGoogleServiceAccessToken,
  isSuperAdminEmailConfigured,
  jsonResponse,
  resolveActiveFirebaseConfigWithKV,
  resolveFirestoreAuth,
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
      superAdminConfigured,
      firebaseConfigured: activeFb.configured,
      firebaseSource: activeFb.source,
    });
  }

  let firestoreSynced = false;
  if (caller.isSuperAdmin && caller.emailVerified) {
    const sa = await getGoogleServiceAccessToken(env).catch(() => null);
    if (sa) {
      const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
      if (fsAuth) {
        const nowIso = new Date().toISOString();
        const existingUser = await fsGetDoc(fsAuth, 'users', caller.uid).catch(() => null);
        await fsSetDoc(fsAuth, 'users', caller.uid, {
          ...(existingUser || {}),
          uid: caller.uid,
          displayName: caller.displayName || existingUser?.displayName || 'Super Admin',
          email: caller.email,
          role: 'super_admin',
          updatedAt: nowIso,
          ...(existingUser?.createdAt ? {} : { createdAt: nowIso }),
        }).catch(() => {});
        await fsSetDoc(fsAuth, 'admins', caller.uid, {
          uid: caller.uid,
          email: caller.email,
          createdAt: nowIso,
        }).catch(() => {});
        firestoreSynced = true;
      }
    }
  }

  return jsonResponse({
    authenticated: true,
    uid: caller.uid,
    emailVerified: caller.emailVerified,
    role: caller.isSuperAdmin ? 'super_admin' : caller.role,
    isSuperAdmin: Boolean(caller.isSuperAdmin && caller.emailVerified),
    superAdminConfigured,
    firebaseConfigured: activeFb.configured,
    firebaseSource: activeFb.source,
    firestoreSynced,
  });
}
