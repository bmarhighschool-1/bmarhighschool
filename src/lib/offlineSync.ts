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
}

let dbPromise: Promise<IDBPDatabase<SchoolOfflineDB>> | null = null;

function getOfflineDb() {
  if (!dbPromise) {
    dbPromise = openDB<SchoolOfflineDB>('provati-school-offline-v2', 2, {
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
