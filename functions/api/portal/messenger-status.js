import {
  corsHeaders,
  fsGetDoc,
  fsListCollection,
  jsonResponse,
  resolveFirestoreAuth,
  verifyFirebaseCaller,
} from '../../_lib/messengerCore.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestGet(context) {
  const env = context.env || {};
  const caller = await verifyFirebaseCaller(context.request, env);
  if (!caller) {
    return jsonResponse({ error: 'Authentication required.' }, 401);
  }

  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
  if (!fsAuth) {
    return jsonResponse({
      connected: false,
      messengerId: '',
      pushConnected: false,
      pageUsername: '',
    });
  }

  const url = new URL(context.request.url);
  const reqStuId = (url.searchParams.get('studentId') || '').trim();
  const reqTchId = (url.searchParams.get('teacherId') || '').trim();

  const settingsDoc = await fsGetDoc(fsAuth, 'school_settings', 'main').catch(() => null);
  const pageUsername = String(settingsDoc?.messengerPageUsername || '');

  let messengerId = '';
  let pushCount = 0;

  if (reqStuId) {
    const stu = await fsGetDoc(fsAuth, 'students', reqStuId).catch(() => null);
    messengerId = String(stu?.guardianMessengerId || '').trim();
    if (!messengerId) {
      const mappings = await fsListCollection(fsAuth, 'guardian_messenger', 150).catch(() => []);
      const found = mappings.find(
        (m) => m.status === 'active' && Array.isArray(m.studentIds) && m.studentIds.includes(reqStuId)
      );
      if (found?.psid) messengerId = String(found.psid);
    }
    pushCount = Array.isArray(stu?.pushTokens) ? stu.pushTokens.length : 0;
  } else if (reqTchId) {
    const tch = await fsGetDoc(fsAuth, 'teachers', reqTchId).catch(() => null);
    messengerId = String(tch?.messengerId || '').trim();
    pushCount = Array.isArray(tch?.pushTokens) ? tch.pushTokens.length : 0;
  } else {
    const userDoc = await fsGetDoc(fsAuth, 'users', caller.uid).catch(() => null);
    pushCount = Array.isArray(userDoc?.pushTokens) ? userDoc.pushTokens.length : 0;
  }

  return jsonResponse({
    connected: Boolean(messengerId),
    messengerId: messengerId ? 'linked' : '',
    pushConnected: pushCount > 0,
    pageUsername,
  });
}
