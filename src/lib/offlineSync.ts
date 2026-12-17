import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  AttendanceEvent,
  DailyEvaluation,
  ExamMark,
  HomeBanner,
  Notice,
  QrToken,
  SchoolSettings,
  SchoolSummary,
  StudentFee,
  StudentPrivateRecord,
  StudentPublicProfile,
  TeacherPrivateRecord,
  TeacherPublicProfile,
} from '../types/school';

export type SyncStatus = 'Pending' | 'Syncing' | 'Synced' | 'Failed';

export type OfflineEntityType =
  | 'attendance'
  | 'evaluation'
  | 'student'
  | 'teacher'
  | 'fee'
  | 'ledger'
  | 'library'
  | 'exam_mark'
  | 'notice'
  | 'banner';

export type OfflineActionType = 'create' | 'update' | 'delete';

export interface SecondaryWriteSpec {
  collection: string;
  docId: string;
  data: Record<string, unknown>;
  deleteDoc?: boolean;
}

export interface PendingOperation {
  operationId: string;
  type: OfflineEntityType;
  action?: OfflineActionType;
  docId: string;
  payload: Record<string, unknown>;
  secondaryWrites?: SecondaryWriteSpec[];
  status: SyncStatus;
  retryCount?: number;
  errorMessage?: string;
  createdAtIso: string;
  updatedAtIso?: string;
}

export interface PendingUploadItem {
  uploadId: string;
  folder: string;
  fileName: string;
  mimeType: string;
  resourceType: 'image' | 'raw';
  blob: Blob;
  targetCollection?: string;
  targetDocId?: string;
  targetField?: string;
  status: SyncStatus;
  retryCount?: number;
  secureUrl?: string;
  publicId?: string;
  errorMessage?: string;
  createdAtIso: string;
  updatedAtIso?: string;
}

export interface PendingMessengerMessage {
  clientMessageId: string;
  conversationId: string;
  conversationType: 'direct' | 'group' | 'class_broadcast';
  senderUid: string;
  senderName: string;
  senderRole: string;
  text: string;
  wordCount: number;
  clientCreatedAt: string;
  payload: Record<string, unknown>;
  status: SyncStatus;
  retryCount?: number;
  errorMessage?: string;
  updatedAtIso?: string;
}

interface SchoolOfflineDB extends DBSchema {
  cache: {
    key: string;
    value: {
      key: string;
      updatedAtIso: string;
      data: unknown;
    };
  };
  pending_ops: {
    key: string;
    value: PendingOperation;
  };
  pending_uploads: {
    key: string;
    value: PendingUploadItem;
  };
  pending_messages: {
    key: string;
    value: PendingMessengerMessage;
  };
  messenger_cache: {
    key: string;
    value: {
      key: string;
      updatedAtIso: string;
      data: unknown;
    };
  };
}

let dbPromise: Promise<IDBPDatabase<SchoolOfflineDB>> | null = null;

function getOfflineDb() {
  if (!dbPromise) {
    dbPromise = openDB<SchoolOfflineDB>('provati-school-offline-v2', 3, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('cache')) {
          db.createObjectStore('cache', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('pending_ops')) {
          db.createObjectStore('pending_ops', { keyPath: 'operationId' });
        }
        if (!db.objectStoreNames.contains('pending_uploads')) {
          db.createObjectStore('pending_uploads', { keyPath: 'uploadId' });
        }
        if (!db.objectStoreNames.contains('pending_messages')) {
          db.createObjectStore('pending_messages', { keyPath: 'clientMessageId' });
        }
        if (!db.objectStoreNames.contains('messenger_cache')) {
          db.createObjectStore('messenger_cache', { keyPath: 'key' });
        }
      },
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export async function setCachedSnapshot(key: string, data: unknown): Promise<void> {
  try {
    const db = await getOfflineDb();
    await db.put('cache', {
      key,
      updatedAtIso: new Date().toISOString(),
      data,
    });
  } catch {
    // Ignore quota or storage errors
  }
}

export async function getCachedSnapshot<T>(key: string): Promise<T | null> {
  try {
    const db = await getOfflineDb();
    const record = await db.get('cache', key);
    return (record?.data as T) ?? null;
  } catch {
    return null;
  }
}

export async function cacheCoreSchoolData(bundle: {
  settings?: SchoolSettings | null;
  schoolSummary?: SchoolSummary | null;
  banners?: HomeBanner[];
  notices?: Notice[];
  studentsPublic?: StudentPublicProfile[];
  teachersPublic?: TeacherPublicProfile[];
  studentsPrivate?: StudentPrivateRecord[];
  teachersPrivate?: TeacherPrivateRecord[];
  attendance?: AttendanceEvent[];
  evaluations?: DailyEvaluation[];
  examMarks?: ExamMark[];
  fees?: StudentFee[];
  qrTokens?: QrToken[];
}): Promise<void> {
  const entries = Object.entries(bundle).filter(([, value]) => value !== undefined);
  await Promise.all(entries.map(([key, value]) => setCachedSnapshot(key, value)));
}

export async function enqueueOfflineOperation(
  op: Omit<PendingOperation, 'status' | 'createdAtIso'>
): Promise<void> {
  const db = await getOfflineDb();
  const nowIso = new Date().toISOString();
  await db.put('pending_ops', {
    ...op,
    action: op.action || 'create',
    status: 'Pending',
    retryCount: op.retryCount ?? 0,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
  });
}

export async function enqueueOperation(
  op: Omit<PendingOperation, 'operationId' | 'status' | 'createdAtIso'> & {
    operationId?: string;
  }
): Promise<void> {
  const operationId =
    op.operationId ||
    `op_${op.type}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await enqueueOfflineOperation({
    ...op,
    operationId,
  });
}

export async function listPendingOperations(): Promise<PendingOperation[]> {
  try {
    const db = await getOfflineDb();
    return await db.getAll('pending_ops');
  } catch {
    return [];
  }
}

export async function updateOperationStatus(
  operationId: string,
  status: SyncStatus,
  errorMessage?: string
): Promise<void> {
  try {
    const db = await getOfflineDb();
    const existing = await db.get('pending_ops', operationId);
    if (!existing) return;
    const nextRetryCount =
      status === 'Failed'
        ? (existing.retryCount ?? 0) + 1
        : status === 'Synced'
          ? existing.retryCount ?? 0
          : existing.retryCount ?? 0;

    await db.put('pending_ops', {
      ...existing,
      status,
      retryCount: nextRetryCount,
      errorMessage,
      updatedAtIso: new Date().toISOString(),
    });
  } catch {
    // Ignore storage errors
  }
}

export async function clearSyncedOperations(): Promise<void> {
  try {
    const db = await getOfflineDb();
    const all = await db.getAll('pending_ops');
    await Promise.all(
      all
        .filter((op) => op.status === 'Synced')
        .map((op) => db.delete('pending_ops', op.operationId))
    );
  } catch {
    // Ignore storage errors
  }
}

// --- ফাইল ও ছবি আপলোড Queue ফাংশনসমূহ ---
export async function enqueueOfflineUpload(
  item: Omit<PendingUploadItem, 'status' | 'createdAtIso'>
): Promise<void> {
  const db = await getOfflineDb();
  const nowIso = new Date().toISOString();
  await db.put('pending_uploads', {
    ...item,
    status: 'Pending',
    retryCount: item.retryCount ?? 0,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
  });
}

export async function listPendingUploads(): Promise<PendingUploadItem[]> {
  try {
    const db = await getOfflineDb();
    return await db.getAll('pending_uploads');
  } catch {
    return [];
  }
}

export async function updateUploadStatus(
  uploadId: string,
  status: SyncStatus,
  extra?: { secureUrl?: string; publicId?: string; errorMessage?: string }
): Promise<void> {
  try {
    const db = await getOfflineDb();
    const existing = await db.get('pending_uploads', uploadId);
    if (!existing) return;
    const nextRetryCount =
      status === 'Failed'
        ? (existing.retryCount ?? 0) + 1
        : existing.retryCount ?? 0;

    await db.put('pending_uploads', {
      ...existing,
      status,
      retryCount: nextRetryCount,
      ...extra,
      updatedAtIso: new Date().toISOString(),
    });
  } catch {
    // Ignore storage errors
  }
}

export async function clearSyncedUploads(): Promise<void> {
  try {
    const db = await getOfflineDb();
    const all = await db.getAll('pending_uploads');
    await Promise.all(
      all
        .filter((u) => u.status === 'Synced')
        .map((u) => db.delete('pending_uploads', u.uploadId))
    );
  } catch {
    // Ignore storage errors
  }
}

export async function enqueuePendingMessengerMessage(
  item: Omit<PendingMessengerMessage, 'status' | 'updatedAtIso'>
): Promise<void> {
  const db = await getOfflineDb();
  const existing = await db.get('pending_messages', item.clientMessageId).catch(() => null);
  if (existing) return; // Deduplicate by clientMessageId
  await db.put('pending_messages', {
    ...item,
    status: 'Pending',
    retryCount: item.retryCount ?? 0,
    updatedAtIso: new Date().toISOString(),
  });
}

export async function listPendingMessengerMessages(): Promise<PendingMessengerMessage[]> {
  try {
    const db = await getOfflineDb();
    const all = await db.getAll('pending_messages');
    return all.sort((a, b) => a.clientCreatedAt.localeCompare(b.clientCreatedAt));
  } catch {
    return [];
  }
}

export async function updatePendingMessengerMessageStatus(
  clientMessageId: string,
  status: SyncStatus,
  errorMessage?: string
): Promise<void> {
  try {
    const db = await getOfflineDb();
    const existing = await db.get('pending_messages', clientMessageId);
    if (!existing) return;
    await db.put('pending_messages', {
      ...existing,
      status,
      retryCount: status === 'Failed' ? (existing.retryCount ?? 0) + 1 : existing.retryCount ?? 0,
      errorMessage,
      updatedAtIso: new Date().toISOString(),
    });
  } catch {
    // Ignore storage errors
  }
}

export async function clearSyncedMessengerMessages(): Promise<void> {
  try {
    const db = await getOfflineDb();
    const all = await db.getAll('pending_messages');
    await Promise.all(
      all
        .filter((m) => m.status === 'Synced')
        .map((m) => db.delete('pending_messages', m.clientMessageId))
    );
  } catch {
    // Ignore storage errors
  }
}

export async function setMessengerCacheSnapshot(key: string, data: unknown): Promise<void> {
  try {
    const db = await getOfflineDb();
    await db.put('messenger_cache', {
      key,
      updatedAtIso: new Date().toISOString(),
      data,
    });
  } catch {
    // Ignore
  }
}

export async function getMessengerCacheSnapshot<T>(key: string): Promise<T | null> {
  try {
    const db = await getOfflineDb();
    const rec = await db.get('messenger_cache', key);
    return (rec?.data as T) ?? null;
  } catch {
    return null;
  }
}

export async function removePendingMessengerMessage(clientMessageId: string): Promise<void> {
  try {
    const db = await getOfflineDb();
    await db.delete('pending_messages', clientMessageId);
  } catch {
    // Ignore storage errors
  }
}

export async function resetPendingMessengerMessageForRetry(clientMessageId: string): Promise<void> {
  try {
    const db = await getOfflineDb();
    const existing = await db.get('pending_messages', clientMessageId);
    if (!existing) return;
    await db.put('pending_messages', {
      ...existing,
      status: 'Pending',
      errorMessage: undefined,
      updatedAtIso: new Date().toISOString(),
    });
  } catch {
    // Ignore storage errors
  }
}

export function readMessengerSyncCursor(uid: string): string {
  if (typeof window === 'undefined' || !uid) return '';
  try {
    return window.localStorage.getItem(`bmar_messenger_sync_cursor_${uid}`) || '';
  } catch {
    return '';
  }
}

export function writeMessengerSyncCursor(uid: string, iso: string): void {
  if (typeof window === 'undefined' || !uid || !iso) return;
  try {
    window.localStorage.setItem(`bmar_messenger_sync_cursor_${uid}`, iso);
  } catch {
    // Ignore quota errors
  }
}

export const saveMessengerCache = setMessengerCacheSnapshot;
export const loadMessengerCache = getMessengerCacheSnapshot;

