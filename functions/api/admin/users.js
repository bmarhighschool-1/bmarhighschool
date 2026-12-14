import {
  corsHeaders,
  createUserWithSync,
  deleteUserWithSync,
  fsGetDoc,
  fsPatchDoc,
  getSuperAdminEmail,
  jsonResponse,
  linkUserProfileWithSync,
  resolveFirestoreAuth,
  setUserPermissionsWithSync,
  setUserRoleWithSync,
  syncAllFirebaseUsersToFirestore,
  updateFirebaseAuthUserDisabled,
  verifyFirebaseCaller,
} from '../../_lib/messengerCore.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestGet(context) {
  const env = context.env || {};
  const caller = await verifyFirebaseCaller(context.request, env);
  const canView =
    caller &&
    caller.accountStatus !== 'disabled' &&
    (caller.isPrimarySuperAdmin ||
      ['super_admin', 'school_admin', 'head_teacher'].includes(caller.role));

  if (!canView) {
    return jsonResponse({ error: 'Admin authorization required.' }, 403);
  }

  const result = await syncAllFirebaseUsersToFirestore(env, caller.idToken);
  return jsonResponse({
    ok: true,
    ...result,
  });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const caller = await verifyFirebaseCaller(context.request, env);
  const canManage =
    caller &&
    caller.accountStatus !== 'disabled' &&
    (caller.isPrimarySuperAdmin || ['super_admin', 'school_admin'].includes(caller.role));

  if (!canManage) {
    return jsonResponse({ error: 'Admin authorization required.' }, 403);
  }

  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  if (body.action === 'sync') {
    const result = await syncAllFirebaseUsersToFirestore(env, caller.idToken);
    return jsonResponse({ ok: true, ...result });
  }

  if (body.action === 'create_user') {
    const res = await createUserWithSync(env, caller, {
      identifier: typeof body.identifier === 'string' ? body.identifier : typeof body.email === 'string' ? body.email : '',
      password: typeof body.password === 'string' ? body.password : '',
      displayName: typeof body.displayName === 'string' ? body.displayName : '',
      role: typeof body.role === 'string' ? body.role : 'teacher',
      linkSelection:
        typeof body.linkSelection === 'string'
          ? body.linkSelection
          : typeof body.selection === 'string'
            ? body.selection
            : 'none',
      uid: typeof body.uid === 'string' ? body.uid : '',
    });
    return jsonResponse(res.body, res.status);
  }

  if (body.action === 'set_role') {
    const res = await setUserRoleWithSync(env, caller, {
      uid: body.uid,
      role: body.role,
      emailHint: typeof body.email === 'string' ? body.email : '',
      displayNameHint: typeof body.displayName === 'string' ? body.displayName : '',
    });
    return jsonResponse(res.body, res.status);
  }

  if (body.action === 'link_profile') {
    const res = await linkUserProfileWithSync(env, caller, {
      uid: body.uid,
      selection: typeof body.selection === 'string' ? body.selection : 'none',
      role:
        typeof body.role === 'string'
          ? body.role
          : typeof body.expectedRole === 'string'
            ? body.expectedRole
            : '',
      emailHint: typeof body.email === 'string' ? body.email : '',
      displayNameHint: typeof body.displayName === 'string' ? body.displayName : '',
    });
    return jsonResponse(res.body, res.status);
  }

  if (body.action === 'set_permissions') {
    const res = await setUserPermissionsWithSync(env, caller, {
      targetUid: typeof body.targetUid === 'string' ? body.targetUid : typeof body.uid === 'string' ? body.uid : '',
      allow: Array.isArray(body.allow) ? body.allow : [],
      deny: Array.isArray(body.deny) ? body.deny : [],
    });
    return jsonResponse(res.body, res.status);
  }

  if (body.action === 'delete_user') {
    const res = await deleteUserWithSync(env, caller, {
      uid: body.uid,
      deleteAuth: body.deleteAuth !== false,
    });
    return jsonResponse(res.body, res.status);
  }

  if (body.action === 'set_status') {
    const uid = typeof body.uid === 'string' ? body.uid.trim() : '';
    const accountStatus = body.accountStatus === 'disabled' ? 'disabled' : 'active';
    if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      return jsonResponse({ error: 'Valid user UID is required.' }, 400);
    }
    if (uid === caller.uid) {
      return jsonResponse({ error: 'You cannot change your own account status.' }, 400);
    }

    const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
    if (!fsAuth) {
      return jsonResponse({ error: 'Firestore service is not configured.' }, 503);
    }

    const targetUser = await fsGetDoc(fsAuth, 'users', uid).catch(() => null);
    const superAdminEmail = getSuperAdminEmail(env);
    const targetIsPrimary = Boolean(
      targetUser?.isPrimarySuperAdmin ||
        (superAdminEmail && String(targetUser?.email || '').toLowerCase() === superAdminEmail)
    );
    if (targetIsPrimary) {
      return jsonResponse(
        { error: 'Primary Super Admin account status cannot be modified.' },
        403
      );
    }
    if (targetUser?.role === 'super_admin' && !caller.isPrimarySuperAdmin) {
      return jsonResponse(
        { error: 'Only Primary Super Admin can modify a Super Admin account.' },
        403
      );
    }

    const nowDate = new Date();
    await fsPatchDoc(fsAuth, 'users', uid, {
      accountStatus,
      updatedAt: nowDate,
    });
    const authRes = await updateFirebaseAuthUserDisabled(
      env,
      uid,
      accountStatus === 'disabled'
    );

    return jsonResponse({
      ok: true,
      uid,
      accountStatus,
      authSynced: Boolean(authRes.ok),
    });
  }

  return jsonResponse({ error: 'Unsupported action.' }, 400);
}
