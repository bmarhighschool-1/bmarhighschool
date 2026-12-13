import {
  corsHeaders,
  fsGetDoc,
  fsListCollection,
  jsonResponse,
  resolveFirestoreAuth,
  sendMessengerGraphMessage,
  verifyFirebaseCaller,
} from '../../_lib/messengerCore.js';
import {
  normalizeWhatsappDigits,
  resolvePlatformIntegrationsWithKV,
} from '../../_lib/platformConfig.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

async function sendWhatsAppCloud(env, toRaw, text) {
  const info = await resolvePlatformIntegrationsWithKV(env);
  const to = normalizeWhatsappDigits(toRaw);
  if (!to || !info.whatsappCloudToken || !info.whatsappPhoneNumberId) return 'None';
  try {
    const r = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(info.whatsappPhoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${info.whatsappCloudToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'text',
          text: { body: text },
        }),
      }
    );
    return r.ok ? 'Sent' : 'Failed';
  } catch {
    return 'Failed';
  }
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const caller = await verifyFirebaseCaller(context.request, env);
  if (!caller) {
    return jsonResponse({ error: 'Authentication required to dispatch notifications.' }, 401);
  }
  if (!caller.isStaffOrAdmin) {
    return jsonResponse({ error: 'Staff or Admin authorization required.' }, 403);
  }

  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }

  const messageBn = typeof body.messageBn === 'string' ? body.messageBn.trim().slice(0, 1500) : '';
  if (!messageBn) {
    return jsonResponse({ error: 'Message content is required.' }, 400);
  }

  const wantWhatsapp = body.skipWhatsapp !== true && body.whatsappEnabled === true;
  const wantMessenger = body.messengerEnabled !== false;
  const moduleType = String(body.moduleType || body.titleBn || 'School Alert').slice(0, 60);
  const subject = String(body.subject || body.titleBn || '').slice(0, 160);
  const sentByName = String(body.sentByName || caller.displayName || '').slice(0, 160);
  const sentByRole = String(body.sentByRole || caller.role || '').slice(0, 60);
  const explicitTag = String(body.tag || '').slice(0, 60);

  if (!wantMessenger && !wantWhatsapp) {
    return jsonResponse({
      ok: true,
      whatsappSent: false,
      messengerSent: false,
      pushSent: false,
      whatsappStatus: 'None',
      messengerStatus: 'None',
      pushStatus: 'None',
    });
  }

  const fsAuth = await resolveFirestoreAuth(env, caller.idToken);
  if (!fsAuth) {
    return jsonResponse({
      ok: true,
      whatsappSent: false,
      messengerSent: false,
      messengerStatus: wantMessenger ? 'Pending' : 'None',
      error: 'Firestore access unavailable on worker',
    });
  }

  const targetType = String(body.targetType || 'student');
  let whatsappStatus = 'None';
  let messengerStatus = 'None';
  let lastErr = '';

  const dispatchOne = async (target) => {
    const res = await sendMessengerGraphMessage({
      env,
      fsAuth,
      psid: target.psid,
      text: messageBn,
      moduleType,
      subject,
      studentId: target.studentId || '',
      studentCode: target.studentCode || '',
      studentName: target.studentName || '',
      guardianName: target.guardianName || '',
      sentByName,
      sentByRole,
      explicitTag,
    });
    return res;
  };

  if (targetType === 'student' && typeof body.studentId === 'string' && body.studentId.trim()) {
    const sid = body.studentId.trim();
    const stu = await fsGetDoc(fsAuth, 'students', sid).catch(() => null);
    const waPhone = String(body.recipientPhone || stu?.guardianPhone || '').trim();
    if (wantWhatsapp && waPhone) {
      whatsappStatus = await sendWhatsAppCloud(env, waPhone, messageBn);
    }
    let psid = String(body.psid || stu?.guardianMessengerId || '').trim();
    if (!psid) {
      const mappings = await fsListCollection(fsAuth, 'guardian_messenger', 200).catch(() => []);
      const found = mappings.find(
        (m) => m.status === 'active' && Array.isArray(m.studentIds) && m.studentIds.includes(sid)
      );
      if (found?.psid) psid = String(found.psid);
    }
    if (wantMessenger && psid) {
      const r = await dispatchOne({
        psid,
        studentId: sid,
        studentCode: String(stu?.studentCode || body.studentCode || ''),
        studentName: String(stu?.nameBn || stu?.nameEn || body.studentName || ''),
        guardianName: String(stu?.guardianName || body.recipientName || ''),
      });
      messengerStatus = r.status === 'Skipped' ? 'Failed' : r.status;
      lastErr = r.errorMessage || '';
    }
  } else if (targetType === 'teacher' && typeof body.teacherId === 'string' && body.teacherId.trim()) {
    const tid = body.teacherId.trim();
    const tch = await fsGetDoc(fsAuth, 'teachers', tid).catch(() => null);
    const waPhone = String(body.recipientPhone || tch?.phone || '').trim();
    if (wantWhatsapp && waPhone) {
      whatsappStatus = await sendWhatsAppCloud(env, waPhone, messageBn);
    }
    const psid = String(body.psid || tch?.messengerId || '').trim();
    if (wantMessenger && psid) {
      const r = await dispatchOne({
        psid,
        studentId: tid,
        studentCode: String(tch?.teacherCode || ''),
        studentName: String(tch?.nameBn || tch?.nameEn || ''),
      });
      messengerStatus = r.status === 'Skipped' ? 'Failed' : r.status;
      lastErr = r.errorMessage || '';
    }
  } else if (targetType === 'head_teacher') {
    const teachers = await fsListCollection(fsAuth, 'teachers', 100).catch(() => []);
    const head = teachers.find(
      (t) =>
        t.roleType === 'head_teacher' ||
        /head|principal|প্রধান/i.test(`${String(t.designationEn || '')} ${String(t.designationBn || '')}`)
    );
    const waPhone = String(body.recipientPhone || body.headTeacherPhone || head?.phone || '').trim();
    if (wantWhatsapp && waPhone) {
      whatsappStatus = await sendWhatsAppCloud(env, waPhone, messageBn);
    }
    const psid = String(head?.messengerId || '').trim();
    if (wantMessenger && psid) {
      const r = await dispatchOne({
        psid,
        studentId: String(head?.id || ''),
        studentCode: String(head?.teacherCode || ''),
        studentName: String(head?.nameBn || head?.nameEn || 'Head Teacher'),
      });
      messengerStatus = r.status === 'Skipped' ? 'Failed' : r.status;
      lastErr = r.errorMessage || '';
    }
  } else if (targetType === 'broadcast' || targetType === 'all_students' || targetType === 'all_staff') {
    const audience = String(body.audience || 'All');
    const targetClass = typeof body.targetClass === 'string' ? body.targetClass.trim() : '';
    const includeTeachers = targetType === 'all_staff' || audience === 'All' || audience === 'Teachers';
    const includeStudents =
      targetType === 'all_students' || audience === 'All' || audience === 'Students' || audience === 'Guardians';

    const targets = new Map();
    if (includeTeachers) {
      const teachers = await fsListCollection(fsAuth, 'teachers', 150).catch(() => []);
      for (const t of teachers) {
        const psid = String(t.messengerId || '').trim();
        if (psid && !targets.has(psid)) {
          targets.set(psid, {
            psid,
            studentId: String(t.id || ''),
            studentCode: String(t.teacherCode || ''),
            studentName: String(t.nameBn || t.nameEn || ''),
          });
        }
      }
    }
    if (includeStudents) {
      const students = await fsListCollection(fsAuth, 'students', 300).catch(() => []);
      for (const s of students) {
        if (s.status === 'Transferred') continue;
        if (targetClass && String(s.className || '') !== targetClass) continue;
        const psid = String(s.guardianMessengerId || '').trim();
        if (psid && !targets.has(psid)) {
          targets.set(psid, {
            psid,
            studentId: String(s.id || ''),
            studentCode: String(s.studentCode || ''),
            studentName: String(s.nameBn || s.nameEn || ''),
            guardianName: String(s.guardianName || ''),
          });
        }
      }
    }

    if (wantMessenger) {
      let sentAny = false;
      for (const target of Array.from(targets.values()).slice(0, 60)) {
        const r = await dispatchOne(target);
        if (r.status === 'Sent') sentAny = true;
        else if (messengerStatus === 'None') {
          messengerStatus = r.status === 'Skipped' ? 'Failed' : r.status;
          lastErr = r.errorMessage || lastErr;
        }
      }
      if (sentAny) messengerStatus = 'Sent';
    }
  }

  return jsonResponse({
    ok: true,
    whatsappSent: whatsappStatus === 'Sent',
    messengerSent: messengerStatus === 'Sent',
    pushSent: false,
    whatsappStatus,
    messengerStatus,
    pushStatus: 'None',
    error: lastErr || undefined,
  });
}
