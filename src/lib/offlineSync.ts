import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  HomeBanner,
  Notice,
  QrToken,
  SchoolSettings,
  SchoolSummary,
  StudentPublicProfile,
  TeacherPublicProfile,
} from '../types/school';

export type SyncStatus = 'Pending' | 'Syncing' | 'Synced' | 'Failed';

export interface PendingOperation {
  operationId: string;
  type: 'attendance' | 'evaluation';
  docId: string;
  payload: Record<string, unknown>;
  status: SyncStatus;
  errorMessage?: string;
  createdAtIso: string;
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
}

let dbPromise: Promise<IDBPDatabase<SchoolOfflineDB>> | null = null;

function getOfflineDb() {
  if (!dbPromise) {
    dbPromise = openDB<SchoolOfflineDB>('provati-school-offline-v1', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('cache')) {
          db.createObjectStore('cache', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('pending_ops')) {
          db.createObjectStore('pending_ops', { keyPath: 'operationId' });
        }
      },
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
    // Ignore IndexedDB quota/private browsing errors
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
  qrTokens?: QrToken[];
}): Promise<void> {
  const entries = Object.entries(bundle).filter(([, value]) => value !== undefined);
  await Promise.all(entries.map(([key, value]) => setCachedSnapshot(key, value)));
}

export async function enqueueOfflineOperation(op: Omit<PendingOperation, 'status' | 'createdAtIso'>): Promise<void> {
  const db = await getOfflineDb();
  await db.put('pending_ops', {
    ...op,
    status: 'Pending',
    createdAtIso: new Date().toISOString(),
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
  const db = await getOfflineDb();
  const existing = await db.get('pending_ops', operationId);
  if (!existing) return;
  await db.put('pending_ops', {
    ...existing,
    status,
    errorMessage,
  });
}

export async function clearSyncedOperations(): Promise<void> {
  const db = await getOfflineDb();
  const all = await db.getAll('pending_ops');
  await Promise.all(
    all.filter((op) => op.status === 'Synced').map((op) => db.delete('pending_ops', op.operationId))
  );
}
