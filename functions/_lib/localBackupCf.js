import {
  decryptKvJson,
  encryptKvJson,
  fsDeleteDoc,
  fsGetDoc,
  fsListCollection,
  fsSetDoc,
  getGoogleServiceAccessToken,
  jsonResponse,
  parseServiceAccountEnv,
  readEnv,
  resolveActiveFirebaseConfigWithKV,
  resolveFirestoreAuth,
  toFirestoreValue,
} from './messengerCore.js';
import { resolvePlatformIntegrationsWithKV, sha1Hex } from './platformConfig.js';
import {
  BACKUP_EXPORT_MODULES,
  DELETABLE_MODULES,
  buildServerSchoolSummaryFromData,
  collectMediaAssetsFromPayload,
  getDhakaDateParts,
  isValidMediaBackupUrl,
  recordMatchesDeleteYearMonth,
  recordMatchesExportYear,
} from './localBackupCore.js';

const KV_BACKUP_AGENTS_KEY = 'sms:local_backup_agents:enc';
const KV_DELETION_HISTORY_KEY = 'sms:local_deletion_history';

const encoder = new TextEncoder();

function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(input || '')));
  return toHex(new Uint8Array(digest));
}

async function parseJsonReq(request, maxBytes = 8 * 1024 * 1024) {
  try {
    const txt = await request.text();
    if (!txt || txt.length > maxBytes) return {};
    return JSON.parse(txt);
  } catch {
    return {};
  }
}

async function readAgentTokens(env) {
  if (!env.SCHOOL_KV) return [];
  const raw = await env.SCHOOL_KV.get(KV_BACKUP_AGENTS_KEY);
  const parsed = await decryptKvJson(env, raw, []);
  return Array.isArray(parsed) ? parsed : [];
}

async function writeAgentTokens(env, list) {
  if (!env.SCHOOL_KV) return;
  const enc = await encryptKvJson(env, list);
  await env.SCHOOL_KV.put(KV_BACKUP_AGENTS_KEY, enc);
}

async function readDeletionHistoryKv(env) {
  if (!env.SCHOOL_KV) return [];
  try {
    const raw = await env.SCHOOL_KV.get(KV_DELETION_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function appendDeletionHistoryKv(env, entry) {
  if (!env.SCHOOL_KV) return;
  const current = await readDeletionHistoryKv(env);
  const next = [entry, ...current].slice(0, 100);
  await env.SCHOOL_KV.put(KV_DELETION_HISTORY_KEY, JSON.stringify(next));
}

async function verifyAgentToken(request, env) {
  const headerToken =
    request.headers.get('x-backup-agent-token') ||
    (() => {
      const auth = request.headers.get('authorization') || '';
      return auth.startsWith('Bearer bka1.') ? auth.slice(7).trim() : '';
    })();
  if (!headerToken || !headerToken.startsWith('bka1.') || headerToken.length < 24) {
    return null;
  }
  const tokenHash = await sha256Hex(headerToken);
  const agents = await readAgentTokens(env);
  const matched = agents.find((a) => a.active !== false && a.tokenHash === tokenHash);
  if (!matched) return null;

  // Update lastUsedAt silently
  matched.lastUsedAt = new Date().toISOString();
  await writeAgentTokens(env, agents).catch(() => {});

  return {
    type: 'agent',
    uid: matched.createdByUid || 'windows_backup_agent',
    email: matched.createdByEmail || 'windows-service@local',
    role: 'school_admin',
    agentId: matched.id,
    agentLabel: matched.label,
    idToken: '',
  };
}

async function resolveAdminActor({
  request,
  env,
  verifyPortalToken,
  verifyAdminOrSuper,
  allowAgent = false,
}) {
  if (allowAgent) {
    const agent = await verifyAgentToken(request, env);
    if (agent) return agent;
  }

  const portalSession = await verifyPortalToken(request, env);
  if (
    portalSession &&
    (portalSession.role === 'super_admin' || portalSession.role === 'school_admin')
  ) {
    return {
      type: 'portal',
      uid: portalSession.uid,
      userId: portalSession.userId,
      email: `${portalSession.userId}@portal.local`,
      role: portalSession.role,
      isPrimarySuperAdmin: portalSession.role === 'super_admin',
      idToken: '',
    };
  }

  const fbAdmin = await verifyAdminOrSuper(request, env);
  if (fbAdmin) {
    const authHeader = request.headers.get('authorization') || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    return {
      type: 'firebase',
      uid: fbAdmin.uid,
      email: fbAdmin.email,
      role: fbAdmin.role,
      isPrimarySuperAdmin: fbAdmin.isPrimarySuperAdmin,
      idToken,
    };
  }

  return null;
}

async function verifyAdminPasswordForActor({
  actor,
  password,
  env,
  readPortalCredentials,
  verifyPortalPassword,
}) {
  if (!password || typeof password !== 'string') {
    return { ok: false, error: 'Admin password is required.' };
  }

  if (actor.type === 'portal') {
    const creds = await readPortalCredentials(env);
    const key = String(actor.userId || '').trim().toLowerCase();
    const rec = creds?.[key];
    if (!rec) {
      return { ok: false, error: 'Portal admin credential record not found.' };
    }
    const valid = await verifyPortalPassword(password, rec.salt, rec.passwordHash);
    return valid ? { ok: true } : { ok: false, error: 'Incorrect admin password.' };
  }

  if (actor.type === 'firebase') {
    const fbCfg = await resolveActiveFirebaseConfigWithKV(env);
    const apiKey = fbCfg?.config?.apiKey;
    if (!apiKey) {
      return { ok: false, error: 'Firebase Web API Key is not configured.' };
    }
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(
        apiKey
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: actor.email,
          password,
          returnSecureToken: true,
        }),
      }
    );
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data?.idToken) {
      return { ok: false, error: 'Incorrect admin password.' };
    }
    return { ok: true, refreshedIdToken: data.idToken };
  }

  return { ok: false, error: 'Interactive admin authentication is required for this action.' };
}

function mergeRecordsById(primaryList = [], secondaryList = []) {
  const map = new Map();
  for (const item of secondaryList) {
    if (item && typeof item === 'object' && item.id) {
      map.set(String(item.id), item);
    }
  }
  for (const item of primaryList) {
    if (item && typeof item === 'object' && item.id) {
      map.set(String(item.id), item);
    }
  }
  return Array.from(map.values());
}

function normalizeTimestampForFirestore(val) {
  if (!val) return new Date().toISOString();
  if (val instanceof Date) return val;
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && (typeof val.seconds === 'number' || typeof val._seconds === 'number')) {
    const secs = Number(val._seconds ?? val.seconds);
    return new Date(secs * 1000).toISOString();
  }
  return new Date().toISOString();
}

function sanitizeDocForWrite(docObj) {
  const clone = { ...docObj };
  delete clone.id;
  for (const k of Object.keys(clone)) {
    if (clone[k] === undefined) delete clone[k];
  }
  return clone;
}

async function fsBatchWriteCollection(fsAuth, collectionPath, docsList) {
  if (!fsAuth || !Array.isArray(docsList) || docsList.length === 0) return 0;
  let written = 0;
  for (const raw of docsList) {
    const id = String(raw?.id || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
    if (!id) continue;
    const clean = sanitizeDocForWrite(raw);
    if (clean.createdAt !== undefined) clean.createdAt = normalizeTimestampForFirestore(clean.createdAt);
    if (clean.updatedAt !== undefined) clean.updatedAt = normalizeTimestampForFirestore(clean.updatedAt);
    try {
      const ok = await fsSetDoc(fsAuth, collectionPath, id, clean);
      if (ok) written += 1;
    } catch {
      // ignore individual validation conflict, continue batch
    }
  }
  return written;
}

async function fsCommitOrDeleteIds(fsAuth, collectionPath, docIds) {
  if (!fsAuth || !Array.isArray(docIds) || docIds.length === 0) return 0;
  let deleted = 0;
  for (const docId of docIds) {
    try {
      const ok = await fsDeleteDoc(fsAuth, collectionPath, docId);
      if (ok) deleted += 1;
    } catch {
      // continue remaining deletes
    }
  }
  return deleted;
}

async function readAllSchoolCollectionsMerged({ env, fsAuth, snap }) {
  const result = {
    settings: snap?.settings || null,
    modules: {},
    firestoreConnected: Boolean(fsAuth),
  };

  if (fsAuth) {
    const fsSettings = await fsGetDoc(fsAuth, 'school_settings', 'main').catch(() => null);
    if (fsSettings) {
      result.settings = fsSettings;
    }
  }

  for (const mod of BACKUP_EXPORT_MODULES) {
    let fsRows = [];
    if (fsAuth) {
      fsRows = await fsListCollection(fsAuth, mod.collection, 5000).catch(() => []);
    }
    const kvRows = mod.snapKey && Array.isArray(snap?.[mod.snapKey]) ? snap[mod.snapKey] : [];
    result.modules[mod.key] = mergeRecordsById(fsRows, kvRows);
  }

  return result;
}

async function recomputeSchoolSummaryAndPersist({ env, fsAuth, snap, writeSnap, actorUid }) {
  const nextSummary = buildServerSchoolSummaryFromData({
    settings: snap.settings,
    students: snap.students || [],
    teachers: snap.teachers || [],
    notices: snap.notices || [],
    banners: snap.banners || [],
    attendance: snap.attendance || [],
    evaluations: snap.evaluations || [],
  });
  const nextSnap = { ...snap, schoolSummary: nextSummary };
  await writeSnap(nextSnap);

  if (fsAuth) {
    await fsSetDoc(fsAuth, 'school_summary', 'main', {
      ...nextSummary,
      updatedBy: actorUid || 'system_admin',
      updatedAt: new Date(),
    }).catch(() => {});
  }
  return nextSnap;
}

async function tryDestroyCloudinaryAsset(env, publicId) {
  if (!publicId || !publicId.startsWith('school/') || !/^[a-zA-Z0-9/_-]+$/.test(publicId)) {
    return false;
  }
  const eff = await resolvePlatformIntegrationsWithKV(env);
  const cloudName = eff.cloudinaryCloudName || eff.viteCloudinaryCloudName;
  const apiKey = eff.cloudinaryApiKey;
  const apiSecret = eff.cloudinaryApiSecret;
  if (!cloudName || !apiKey || !apiSecret) return false;

  const timestamp = Math.floor(Date.now() / 1000);
  const paramsToSign = `public_id=${publicId}&timestamp=${timestamp}${apiSecret}`;
  const signature = await sha1Hex(paramsToSign);
  const form = new URLSearchParams({
    public_id: publicId,
    api_key: apiKey,
    timestamp: String(timestamp),
    signature,
  });

  const resourceType = publicId.includes('/library/') ? 'raw' : 'image';
  const resp = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/destroy`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    }
  ).catch(() => null);
  return Boolean(resp?.ok);
}

export async function handleLocalBackupCf({
  request,
  env,
  route,
  method,
  snap,
  writeSnap,
  verifyPortalToken,
  verifyAdminOrSuper,
  readPortalCredentials,
  verifyPortalPassword,
}) {
  if (!route.startsWith('/admin/local-backup')) {
    return null;
  }

  // 1. Export all data for a selected year (streamed on-the-fly, NEVER stored in cloud)
  if (method === 'GET' && route === '/admin/local-backup/export') {
    const actor = await resolveAdminActor({
      request,
      env,
      verifyPortalToken,
      verifyAdminOrSuper,
      allowAgent: true,
    });
    if (!actor) {
      return jsonResponse({ error: 'School Admin or Super Admin authorization required.' }, 403);
    }

    const url = new URL(request.url);
    const reqYear = String(url.searchParams.get('year') || '').trim();
    const { year: curYear, dateStr, timeStr } = getDhakaDateParts();
    const targetYear = /^\d{4}$/.test(reqYear) || reqYear === 'all' ? reqYear : curYear;

    const fsAuth = await resolveFirestoreAuth(env, actor.idToken || '');
    const merged = await readAllSchoolCollectionsMerged({ env, fsAuth, snap });

    const filteredModules = {};
    const counts = {};
    let totalRecords = 0;

    for (const mod of BACKUP_EXPORT_MODULES) {
      const rows = merged.modules[mod.key] || [];
      const matched = rows.filter((doc) => recordMatchesExportYear(mod.key, doc, targetYear));
      filteredModules[mod.key] = matched;
      counts[mod.key] = matched.length;
      totalRecords += matched.length;
    }

    const mediaAssets = collectMediaAssetsFromPayload({
      settings: merged.settings,
      ...filteredModules,
    });

    return jsonResponse({
      ok: true,
      zeroCloudStorage: true,
      year: targetYear,
      exportedAt: new Date().toISOString(),
      dhakaDate: dateStr,
      dhakaTime: timeStr,
      exportedBy: actor.email,
      firestoreConnected: merged.firestoreConnected,
      settings: merged.settings,
      modules: filteredModules,
      counts,
      totalRecords,
      mediaAssets,
    });
  }

  // 2. Proxy-fetch media file bytes from Cloudinary so local ZIP stores real binary files without CORS blocks
  if (method === 'GET' && route === '/admin/local-backup/media-fetch') {
    const actor = await resolveAdminActor({
      request,
      env,
      verifyPortalToken,
      verifyAdminOrSuper,
      allowAgent: true,
    });
    if (!actor) {
      return jsonResponse({ error: 'Admin authorization required.' }, 403);
    }

    const url = new URL(request.url);
    const targetUrl = url.searchParams.get('url') || '';
    if (!isValidMediaBackupUrl(targetUrl)) {
      return jsonResponse({ error: 'Invalid or non-allowlisted media URL.' }, 400);
    }

    const resolvedUrl = targetUrl.startsWith('/') ? `${url.origin}${targetUrl}` : targetUrl;
    try {
      const upstream = await fetch(resolvedUrl);
      if (!upstream.ok) {
        return jsonResponse({ error: `Media fetch HTTP ${upstream.status}` }, 502);
      }
      const buf = await upstream.arrayBuffer();
      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      return new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
        },
      });
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : 'Failed to fetch media asset' },
        502
      );
    }
  }

  // 3. Restore data chunk or full payload from local ZIP backup (requires password & confirmation)
  if (method === 'POST' && route === '/admin/local-backup/restore') {
    const actor = await resolveAdminActor({
      request,
      env,
      verifyPortalToken,
      verifyAdminOrSuper,
      allowAgent: false,
    });
    if (!actor) {
      return jsonResponse({ error: 'School Admin or Super Admin login required to restore.' }, 403);
    }

    const body = await parseJsonReq(request, 16 * 1024 * 1024);
    if (body.confirmRestore !== true) {
      return jsonResponse({ error: 'Explicit restore confirmation is required.' }, 400);
    }

    // Verify password once on the first step (or when verifyPassword is sent)
    if (body.requirePasswordCheck !== false) {
      const pwdCheck = await verifyAdminPasswordForActor({
        actor,
        password: body.password,
        env,
        readPortalCredentials,
        verifyPortalPassword,
      });
      if (!pwdCheck.ok) {
        return jsonResponse({ error: pwdCheck.error || 'Password verification failed.' }, 401);
      }
    }

    const fsAuth = await resolveFirestoreAuth(env, actor.idToken || '');
    const settingsPayload = body.settings && typeof body.settings === 'object' ? body.settings : null;
    const moduleEntries = body.modules && typeof body.modules === 'object' ? body.modules : {};

    let nextSnap = { ...snap };
    const restoredCounts = {};

    if (settingsPayload) {
      nextSnap.settings = { ...(nextSnap.settings || {}), ...settingsPayload };
      if (fsAuth) {
        await fsSetDoc(fsAuth, 'school_settings', 'main', {
          ...sanitizeDocForWrite(nextSnap.settings),
          updatedBy: actor.uid,
          updatedAt: new Date(),
        }).catch(() => {});
      }
    }

    for (const mod of BACKUP_EXPORT_MODULES) {
      const incomingRows = Array.isArray(moduleEntries[mod.key]) ? moduleEntries[mod.key] : null;
      if (!incomingRows || incomingRows.length === 0) continue;

      if (mod.snapKey) {
        const existingRows = Array.isArray(nextSnap[mod.snapKey]) ? nextSnap[mod.snapKey] : [];
        nextSnap[mod.snapKey] = mergeRecordsById(incomingRows, existingRows);
      }

      if (fsAuth) {
        const written = await fsBatchWriteCollection(fsAuth, mod.collection, incomingRows);
        restoredCounts[mod.key] = { received: incomingRows.length, firestoreWritten: written };
      } else {
        restoredCounts[mod.key] = { received: incomingRows.length, firestoreWritten: 0 };
      }
    }

    nextSnap = await recomputeSchoolSummaryAndPersist({
      env,
      fsAuth,
      snap: nextSnap,
      writeSnap,
      actorUid: actor.uid,
    });

    if (body.finalizeAudit === true && fsAuth) {
      const logId = `audit_restore_${Date.now()}`;
      await fsSetDoc(fsAuth, 'audit_logs', logId, {
        action: 'LOCAL_BACKUP_RESTORE',
        module: 'database_management',
        targetId: String(body.backupYear || 'all').slice(0, 40),
        summary: `Restored local ZIP backup (${String(body.backupFileName || 'backup.zip').slice(0, 120)})`,
        actorUid: actor.uid,
        actorEmail: actor.email,
        actorRole: actor.role,
        createdAt: new Date(),
      }).catch(() => {});
    }

    return jsonResponse({
      ok: true,
      firestoreConnected: Boolean(fsAuth),
      restoredCounts,
      schoolSummary: nextSnap.schoolSummary,
    });
  }

  // 4. Delete Website Database — Dry-Run Preview by Year & Month
  if (method === 'POST' && route === '/admin/local-backup/delete-preview') {
    const actor = await resolveAdminActor({
      request,
      env,
      verifyPortalToken,
      verifyAdminOrSuper,
      allowAgent: false,
    });
    if (!actor) {
      return jsonResponse({ error: 'School Admin or Super Admin authorization required.' }, 403);
    }

    const body = await parseJsonReq(request);
    const year = String(body.year || '').trim();
    const month = String(body.month || '').trim().padStart(2, '0');
    if (!/^\d{4}$/.test(year) || !/^(0[1-9]|1[0-2])$/.test(month)) {
      return jsonResponse({ error: 'Valid 4-digit Year and Month (01-12) are required.' }, 400);
    }

    const fsAuth = await resolveFirestoreAuth(env, actor.idToken || '');
    const merged = await readAllSchoolCollectionsMerged({ env, fsAuth, snap });

    const studentMatches = (merged.modules.students || []).filter((doc) =>
      recordMatchesDeleteYearMonth('students', doc, year, month)
    );
    const teacherMatches = (merged.modules.teachers || []).filter((doc) =>
      recordMatchesDeleteYearMonth('teachers', doc, year, month)
    );
    const deletedPersonIds = new Set([
      ...studentMatches.map((s) => String(s.id || '')),
      ...teacherMatches.map((t) => String(t.id || '')),
    ].filter(Boolean));

    const previewModules = [];
    let totalMatchedRecords = 0;
    const matchedMediaPublicIds = new Set();

    for (const mod of DELETABLE_MODULES) {
      const rows = merged.modules[mod.key] || [];
      const matched = rows.filter((doc) =>
        recordMatchesDeleteYearMonth(mod.key, doc, year, month, { deletedPersonIds })
      );
      if (matched.length > 0) {
        totalMatchedRecords += matched.length;
      }
      for (const doc of matched) {
        const pid = doc.cloudinaryPublicId || doc.coverPublicId;
        if (typeof pid === 'string' && pid.trim()) {
          matchedMediaPublicIds.add(pid.trim());
        }
      }
      previewModules.push({
        key: mod.key,
        labelBn: mod.labelBn,
        labelEn: mod.labelEn,
        collection: mod.collection,
        matchedCount: matched.length,
        totalCount: rows.length,
      });
    }

    return jsonResponse({
      ok: true,
      year,
      month,
      firestoreConnected: merged.firestoreConnected,
      totalMatchedRecords,
      matchedMediaCount: matchedMediaPublicIds.size,
      modules: previewModules,
      protectedNotice: {
        bn: 'Firebase Auth অ্যাকাউন্ট, অ্যাডমিন/ইউজার প্রোফাইল, Role, Permission, স্কুল সেটিংস, ডিভাইস এবং অন্য সাল/মাসের কোনো ডেটা মুছবে না।',
        en: 'Firebase Auth accounts, Admins, Users, Roles, Permissions, School Settings, Scanner Devices, and other years/months will remain untouched.',
      },
    });
  }

  // 5. Delete Website Database — Verified Execution (Requires Local ZIP Proof + Admin Password)
  if (method === 'POST' && route === '/admin/local-backup/delete-execute') {
    const actor = await resolveAdminActor({
      request,
      env,
      verifyPortalToken,
      verifyAdminOrSuper,
      allowAgent: false,
    });
    if (!actor) {
      return jsonResponse({ error: 'School Admin or Super Admin authorization required.' }, 403);
    }

    const body = await parseJsonReq(request);
    const year = String(body.year || '').trim();
    const month = String(body.month || '').trim().padStart(2, '0');
    const confirmText = String(body.confirmText || '').trim();
    const backupProof = body.localBackupProof || {};

    if (!/^\d{4}$/.test(year) || !/^(0[1-9]|1[0-2])$/.test(month)) {
      return jsonResponse({ error: 'Valid 4-digit Year and Month (01-12) are required.' }, 400);
    }
    if (confirmText !== `DELETE ${year}-${month}`) {
      return jsonResponse({ error: `Confirmation text must match "DELETE ${year}-${month}".` }, 400);
    }
    if (
      !backupProof ||
      typeof backupProof.fileName !== 'string' ||
      !backupProof.fileName.endsWith('.zip') ||
      Number(backupProof.sizeBytes || 0) <= 100 ||
      typeof backupProof.sha256 !== 'string' ||
      backupProof.sha256.length < 32
    ) {
      return jsonResponse(
        { error: 'Mandatory verified local computer ZIP backup proof is missing before deletion.' },
        400
      );
    }

    const pwdCheck = await verifyAdminPasswordForActor({
      actor,
      password: body.password,
      env,
      readPortalCredentials,
      verifyPortalPassword,
    });
    if (!pwdCheck.ok) {
      return jsonResponse({ error: pwdCheck.error || 'Password verification failed.' }, 401);
    }

    const fsAuth = await resolveFirestoreAuth(env, actor.idToken || '');
    const merged = await readAllSchoolCollectionsMerged({ env, fsAuth, snap });

    const studentMatches = (merged.modules.students || []).filter((doc) =>
      recordMatchesDeleteYearMonth('students', doc, year, month)
    );
    const teacherMatches = (merged.modules.teachers || []).filter((doc) =>
      recordMatchesDeleteYearMonth('teachers', doc, year, month)
    );
    const deletedPersonIds = new Set([
      ...studentMatches.map((s) => String(s.id || '')),
      ...teacherMatches.map((t) => String(t.id || '')),
    ].filter(Boolean));

    const deletedCounts = {};
    let totalDeleted = 0;
    let nextSnap = { ...snap };
    const candidateCloudinaryIds = new Set();
    const survivingCloudinaryIds = new Set();

    for (const mod of DELETABLE_MODULES) {
      const rows = merged.modules[mod.key] || [];
      const toDeleteIds = [];
      const survivingIds = new Set();

      for (const doc of rows) {
        const id = String(doc.id || '');
        if (!id) continue;
        const matched = recordMatchesDeleteYearMonth(mod.key, doc, year, month, { deletedPersonIds });
        const pid = doc.cloudinaryPublicId || doc.coverPublicId;
        if (matched) {
          toDeleteIds.push(id);
          if (typeof pid === 'string' && pid.trim()) candidateCloudinaryIds.add(pid.trim());
        } else {
          survivingIds.add(id);
          if (typeof pid === 'string' && pid.trim()) survivingCloudinaryIds.add(pid.trim());
        }
      }

      if (toDeleteIds.length > 0 && fsAuth) {
        await fsCommitOrDeleteIds(fsAuth, mod.collection, toDeleteIds);
        if (mod.pairedCollection) {
          await fsCommitOrDeleteIds(fsAuth, mod.pairedCollection, toDeleteIds);
        }
      }

      if (mod.snapKey && Array.isArray(nextSnap[mod.snapKey])) {
        const delSet = new Set(toDeleteIds);
        nextSnap[mod.snapKey] = nextSnap[mod.snapKey].filter((item) => !delSet.has(String(item.id || '')));
      }

      deletedCounts[mod.key] = toDeleteIds.length;
      totalDeleted += toDeleteIds.length;
    }

    // Also include surviving settings logos so they are never considered orphaned
    let cloudinaryDestroyed = 0;
    if (body.cleanupOrphanMedia !== false) {
      for (const pid of candidateCloudinaryIds) {
        if (!survivingCloudinaryIds.has(pid)) {
          const destroyed = await tryDestroyCloudinaryAsset(env, pid);
          if (destroyed) cloudinaryDestroyed += 1;
        }
      }
    }

    nextSnap = await recomputeSchoolSummaryAndPersist({
      env,
      fsAuth,
      snap: nextSnap,
      writeSnap,
      actorUid: actor.uid,
    });

    const historyEntry = {
      id: `del_${year}_${month}_${Date.now()}`,
      targetYear: year,
      targetMonth: month,
      totalDeleted,
      deletedCounts,
      cloudinaryDestroyed,
      backupFileName: String(backupProof.fileName).slice(0, 200),
      backupSha256: String(backupProof.sha256).slice(0, 128),
      backupSizeBytes: Number(backupProof.sizeBytes || 0),
      deletedByUid: actor.uid,
      deletedByEmail: actor.email,
      deletedByRole: actor.role,
      createdAt: new Date().toISOString(),
    };

    await appendDeletionHistoryKv(env, historyEntry);

    if (fsAuth) {
      await fsSetDoc(fsAuth, 'deletion_history', historyEntry.id, {
        ...historyEntry,
        createdAt: new Date(),
      }).catch(() => {});

      await fsSetDoc(fsAuth, 'audit_logs', `audit_del_${Date.now()}`, {
        action: 'DATABASE_MONTH_DELETE',
        module: 'database_management',
        targetId: `${year}-${month}`,
        summary: `Deleted ${totalDeleted} records for ${year}-${month} after verified local backup (${historyEntry.backupFileName})`,
        actorUid: actor.uid,
        actorEmail: actor.email,
        actorRole: actor.role,
        createdAt: new Date(),
      }).catch(() => {});
    }

    return jsonResponse({
      ok: true,
      historyEntry,
      schoolSummary: nextSnap.schoolSummary,
    });
  }

  // 6. Get Deletion History
  if (method === 'GET' && route === '/admin/local-backup/history') {
    const actor = await resolveAdminActor({
      request,
      env,
      verifyPortalToken,
      verifyAdminOrSuper,
      allowAgent: false,
    });
    if (!actor) {
      return jsonResponse({ error: 'Admin authorization required.' }, 403);
    }

    const fsAuth = await resolveFirestoreAuth(env, actor.idToken || '');
    const kvItems = await readDeletionHistoryKv(env);
    let fsItems = [];
    if (fsAuth) {
      fsItems = await fsListCollection(fsAuth, 'deletion_history', 100).catch(() => []);
    }
    const merged = mergeRecordsById(fsItems, kvItems).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    return jsonResponse({ ok: true, items: merged });
  }

  // 7. Windows Background Service Token Management (Scoped read-only export token, zero password stored on disk)
  if (method === 'GET' && route === '/admin/local-backup/agent-token') {
    const actor = await resolveAdminActor({
      request,
      env,
      verifyPortalToken,
      verifyAdminOrSuper,
      allowAgent: false,
    });
    if (!actor) return jsonResponse({ error: 'Admin authorization required.' }, 403);
    const list = await readAgentTokens(env);
    return jsonResponse({
      ok: true,
      agents: list.map((a) => ({
        id: a.id,
        label: a.label,
        active: a.active !== false,
        createdAt: a.createdAt,
        lastUsedAt: a.lastUsedAt || '',
        createdByEmail: a.createdByEmail || '',
      })),
    });
  }

  if (method === 'POST' && route === '/admin/local-backup/agent-token') {
    const actor = await resolveAdminActor({
      request,
      env,
      verifyPortalToken,
      verifyAdminOrSuper,
      allowAgent: false,
    });
    if (!actor) return jsonResponse({ error: 'Admin authorization required.' }, 403);
    if (!env.SCHOOL_KV) {
      return jsonResponse({ error: 'SCHOOL_KV binding is required to manage service tokens.' }, 503);
    }

    const body = await parseJsonReq(request);
    const label = String(body.label || 'Windows Local Backup Service').trim().slice(0, 80);
    const rawBytes = crypto.getRandomValues(new Uint8Array(24));
    const rawToken = `bka1.${toHex(rawBytes)}`;
    const tokenHash = await sha256Hex(rawToken);
    const newId = `agent_${Date.now()}`;

    const list = await readAgentTokens(env);
    const nextList = [
      {
        id: newId,
        label,
        tokenHash,
        active: true,
        createdByUid: actor.uid,
        createdByEmail: actor.email,
        createdAt: new Date().toISOString(),
        lastUsedAt: '',
      },
      ...list.filter((a) => a.active !== false).slice(0, 9),
    ];
    await writeAgentTokens(env, nextList);

    return jsonResponse({
      ok: true,
      agentId: newId,
      label,
      token: rawToken,
    });
  }

  if (method === 'DELETE' && route === '/admin/local-backup/agent-token') {
    const actor = await resolveAdminActor({
      request,
      env,
      verifyPortalToken,
      verifyAdminOrSuper,
      allowAgent: false,
    });
    if (!actor) return jsonResponse({ error: 'Admin authorization required.' }, 403);
    const url = new URL(request.url);
    const targetId = url.searchParams.get('id') || '';
    const list = await readAgentTokens(env);
    const nextList = targetId ? list.filter((a) => a.id !== targetId) : [];
    await writeAgentTokens(env, nextList);
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: `Unknown local backup route: ${method} /api${route}` }, 404);
}
