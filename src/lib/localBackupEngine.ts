import { openDB } from 'idb';
import JSZip from 'jszip';
import type {
  DeletePreviewSummary,
  DeletionHistoryRecord,
  LocalBackupFolderMeta,
  LocalBackupManifest,
  LocalZipBackupEntry,
  SchoolSettings,
  WindowsBackupAgentSummary,
  WindowsLocalAgentStatus,
} from '../types/school';
import { getActiveBearerToken } from './notifications';
import { compressImage, TARGET_MAX_IMAGE_BYTES } from './cloudinary';

const BACKUP_DB_NAME = 'school-local-backup-db';
const BACKUP_DB_VERSION = 1;
const STORE_HANDLES = 'handles';
const STORE_META = 'meta';
const PRIMARY_FOLDER_KEY = 'primary_backup_folder';
const FOLDER_META_KEY = 'backup_folder_meta';

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (opts?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
  }) => Promise<FileSystemDirectoryHandle>;
};

async function getBackupDb() {
  return openDB(BACKUP_DB_NAME, BACKUP_DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE_HANDLES)) {
        db.createObjectStore(STORE_HANDLES);
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    },
  });
}

export function supportsLocalDirectoryPicker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function'
  );
}

export function getTodayDhakaDateStr(): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(new Date());
}

export async function getStoredFolderMeta(): Promise<LocalBackupFolderMeta | null> {
  try {
    const db = await getBackupDb();
    const meta = (await db.get(STORE_META, FOLDER_META_KEY)) as LocalBackupFolderMeta | undefined;
    return meta || null;
  } catch {
    return null;
  }
}

export async function saveStoredFolderMeta(meta: LocalBackupFolderMeta): Promise<void> {
  const db = await getBackupDb();
  await db.put(STORE_META, meta, FOLDER_META_KEY);
}

export async function getStoredDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const db = await getBackupDb();
    const handle = (await db.get(STORE_HANDLES, PRIMARY_FOLDER_KEY)) as
      | FileSystemDirectoryHandle
      | undefined;
    return handle || null;
  } catch {
    return null;
  }
}

export async function checkDirectoryPermission(
  handle: FileSystemDirectoryHandle | null,
  requestIfPrompt = false
): Promise<'granted' | 'prompt' | 'denied' | 'missing'> {
  if (!handle) return 'missing';
  try {
    const h = handle as FileSystemDirectoryHandle & {
      queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'prompt' | 'denied'>;
      requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<'granted' | 'prompt' | 'denied'>;
    };
    const current = h.queryPermission ? await h.queryPermission({ mode: 'readwrite' }) : 'granted';
    if (current === 'granted') return 'granted';
    if (current === 'prompt' && requestIfPrompt && h.requestPermission) {
      return await h.requestPermission({ mode: 'readwrite' });
    }
    return current;
  } catch {
    return 'denied';
  }
}

export async function selectOrChangeLocalBackupFolder(): Promise<{
  handle: FileSystemDirectoryHandle;
  meta: LocalBackupFolderMeta;
}> {
  const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
  if (!picker) {
    throw new Error(
      'This browser does not support direct Drive/Folder selection. Please use Chrome or Edge on Windows.'
    );
  }
  const handle = await picker({
    id: 'school-local-backup-folder',
    mode: 'readwrite',
    startIn: 'documents',
  });
  const perm = await checkDirectoryPermission(handle, true);
  if (perm !== 'granted') {
    throw new Error('Read/Write permission for the selected folder was denied.');
  }

  const prevMeta = await getStoredFolderMeta();
  const nextMeta: LocalBackupFolderMeta = {
    folderName: handle.name,
    selectedAt: new Date().toISOString(),
    autoDailyEnabled: prevMeta?.autoDailyEnabled ?? true,
    lastDailyBackupDate: prevMeta?.lastDailyBackupDate,
    lastBackupFileName: prevMeta?.lastBackupFileName,
    lastBackupYear: prevMeta?.lastBackupYear,
    lastBackupSizeBytes: prevMeta?.lastBackupSizeBytes,
    lastBackupSha256: prevMeta?.lastBackupSha256,
    lastBackupAt: prevMeta?.lastBackupAt,
    lastBackupSource: prevMeta?.lastBackupSource,
  };

  const db = await getBackupDb();
  await db.put(STORE_HANDLES, handle, PRIMARY_FOLDER_KEY);
  await db.put(STORE_META, nextMeta, FOLDER_META_KEY);
  return { handle, meta: nextMeta };
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function buildAdminHeaders(portalToken?: string | null): Promise<Record<string, string>> {
  const bearer = await getActiveBearerToken(portalToken);
  return bearer ? { Authorization: `Bearer ${bearer}` } : {};
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export interface LocalBackupRunResult {
  ok: boolean;
  year: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  dhakaDate: string;
  savedToFolder: boolean;
  folderName?: string;
  manifest: LocalBackupManifest;
}

export async function runLocalYearZipBackup(options: {
  year: string;
  reason: LocalBackupManifest['reason'];
  portalToken?: string | null;
  folderHandle?: FileSystemDirectoryHandle | null;
  downloadIfNoFolder?: boolean;
  onProgress?: (msg: string, pct: number) => void;
}): Promise<LocalBackupRunResult> {
  const { year, reason, portalToken, onProgress } = options;
  const headers = await buildAdminHeaders(portalToken);
  onProgress?.('সার্ভার থেকে নির্বাচিত বছরের ডেটা সংগ্রহ করা হচ্ছে...', 10);

  const exportResp = await fetch(
    `/api/admin/local-backup/export?year=${encodeURIComponent(year)}`,
    { headers }
  );
  if (!exportResp.ok) {
    const errBody = await exportResp.json().catch(() => ({})) as { error?: string };
    throw new Error(errBody.error || `Export failed (HTTP ${exportResp.status})`);
  }

  const payload = (await exportResp.json()) as {
    ok: boolean;
    year: string;
    exportedAt: string;
    dhakaDate: string;
    dhakaTime: string;
    exportedBy: string;
    settings: SchoolSettings | null;
    modules: Record<string, unknown[]>;
    counts: Record<string, number>;
    totalRecords: number;
    mediaAssets: Array<{
      url: string;
      publicId?: string;
      sourceModule: string;
      docId: string;
      field: string;
      ext: string;
      zipPath: string;
    }>;
  };

  const zip = new JSZip();
  if (payload.settings) {
    zip.file('data/school_settings.json', JSON.stringify(payload.settings, null, 2));
  }
  for (const [modKey, rows] of Object.entries(payload.modules || {})) {
    zip.file(`data/${modKey}.json`, JSON.stringify(rows || [], null, 2));
  }

  const mediaAssets = Array.isArray(payload.mediaAssets) ? payload.mediaAssets : [];
  let mediaDownloaded = 0;
  let mediaFailed = 0;
  const mediaWarnings: string[] = [];
  const mediaMap: Array<Record<string, unknown>> = [];

  for (let i = 0; i < mediaAssets.length; i += 1) {
    const asset = mediaAssets[i];
    const pct = 20 + Math.round(((i + 1) / Math.max(1, mediaAssets.length)) * 55);
    onProgress?.(
      `ছবি ও PDF কপি হচ্ছে (${i + 1}/${mediaAssets.length})...`,
      pct
    );
    try {
      const mfResp = await fetch(
        `/api/admin/local-backup/media-fetch?url=${encodeURIComponent(asset.url)}`,
        { headers }
      );
      if (!mfResp.ok) {
        mediaFailed += 1;
        mediaWarnings.push(`${asset.url} (HTTP ${mfResp.status})`);
        continue;
      }
      const bytes = new Uint8Array(await mfResp.arrayBuffer());
      zip.file(asset.zipPath, bytes);
      mediaMap.push({ ...asset, sizeBytes: bytes.byteLength });
      mediaDownloaded += 1;
    } catch (err) {
      mediaFailed += 1;
      mediaWarnings.push(`${asset.url} (${err instanceof Error ? err.message : 'fetch error'})`);
    }
  }

  zip.file('data/media-map.json', JSON.stringify(mediaMap, null, 2));

  const manifest: LocalBackupManifest = {
    format: 'school-local-backup-v1',
    zeroCloudStorage: true,
    year: payload.year || year,
    reason,
    dhakaDate: payload.dhakaDate || getTodayDhakaDateStr(),
    dhakaTime: payload.dhakaTime || '00-00-00',
    exportedAt: payload.exportedAt || new Date().toISOString(),
    exportedBy: payload.exportedBy || 'admin',
    schoolNameEn: payload.settings?.nameEn || '',
    schoolNameBn: payload.settings?.nameBn || '',
    counts: payload.counts || {},
    totalRecords: Number(payload.totalRecords || 0),
    mediaTotal: mediaAssets.length,
    mediaDownloaded,
    mediaFailed,
    mediaWarnings: mediaWarnings.slice(0, 50),
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));

  onProgress?.('সালভিত্তিক ZIP ফাইল প্যাক ও যাচাই করা হচ্ছে...', 82);
  const zipBytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  const sha256 = await computeSha256Hex(zipBytes);

  const prefix =
    reason === 'auto_daily'
      ? 'auto-daily'
      : reason === 'pre_restore'
        ? 'safety-pre-restore'
        : reason === 'pre_delete'
          ? 'pre-delete-backup'
          : 'school-backup';
  const fileName = `${prefix}-${manifest.year}_${manifest.dhakaDate}_${manifest.dhakaTime}.zip`;

  let savedToFolder = false;
  let folderName = '';
  const targetHandle = options.folderHandle ?? (await getStoredDirectoryHandle());

  if (targetHandle) {
    const perm = await checkDirectoryPermission(targetHandle, true);
    if (perm === 'granted') {
      onProgress?.(`কম্পিউটারের "${targetHandle.name}\\${manifest.year}" ফোল্ডারে সংরক্ষণ হচ্ছে...`, 92);
      const yearDir = await targetHandle.getDirectoryHandle(manifest.year, { create: true });
      const fileHandle = await yearDir.getFileHandle(fileName, { create: true });
      const writable = await fileHandle.createWritable();
      const writeBuf = new ArrayBuffer(zipBytes.byteLength);
      new Uint8Array(writeBuf).set(zipBytes);
      await writable.write(writeBuf);
      await writable.close();

      // Read-back verification to prove file is written cleanly on local disk
      const writtenFile = await fileHandle.getFile();
      if (writtenFile.size !== zipBytes.byteLength || writtenFile.size < 64) {
        throw new Error('Local ZIP verification failed: written file size mismatch.');
      }

      // Also maintain local folder index file
      try {
        const idxHandle = await targetHandle.getFileHandle('_local-backup-index.json', { create: true });
        let entries: Array<Record<string, unknown>> = [];
        try {
          const existingTxt = await (await idxHandle.getFile()).text();
          const parsed = JSON.parse(existingTxt);
          if (Array.isArray(parsed)) entries = parsed;
        } catch {
          entries = [];
        }
        entries.unshift({
          year: manifest.year,
          fileName,
          dhakaDate: manifest.dhakaDate,
          reason,
          totalRecords: manifest.totalRecords,
          mediaDownloaded,
          sizeBytes: zipBytes.byteLength,
          sha256,
          savedAt: new Date().toISOString(),
        });
        const idxWritable = await idxHandle.createWritable();
        await idxWritable.write(JSON.stringify(entries.slice(0, 200), null, 2));
        await idxWritable.close();
      } catch {
        // index write optional
      }

      savedToFolder = true;
      folderName = targetHandle.name;
    }
  }

  if (!savedToFolder) {
    if (options.downloadIfNoFolder === false) {
      throw new Error(
        'Backup folder permission missing. Please click "Select Backup Folder" first.'
      );
    }
    const dlBuf = new ArrayBuffer(zipBytes.byteLength);
    new Uint8Array(dlBuf).set(zipBytes);
    triggerBlobDownload(new Blob([dlBuf], { type: 'application/zip' }), fileName);
  }

  const prevMeta = await getStoredFolderMeta();
  await saveStoredFolderMeta({
    folderName: folderName || prevMeta?.folderName || 'Browser Downloads',
    selectedAt: prevMeta?.selectedAt || new Date().toISOString(),
    autoDailyEnabled: prevMeta?.autoDailyEnabled ?? true,
    lastDailyBackupDate:
      reason === 'auto_daily' || reason === 'manual'
        ? manifest.dhakaDate
        : prevMeta?.lastDailyBackupDate || manifest.dhakaDate,
    lastBackupFileName: fileName,
    lastBackupYear: manifest.year,
    lastBackupSizeBytes: zipBytes.byteLength,
    lastBackupSha256: sha256,
    lastBackupAt: new Date().toISOString(),
    lastBackupSource: reason,
  });

  onProgress?.('ব্যাকআপ সম্পূর্ণ ও যাচাইকৃত!', 100);
  return {
    ok: true,
    year: manifest.year,
    fileName,
    sizeBytes: zipBytes.byteLength,
    sha256,
    dhakaDate: manifest.dhakaDate,
    savedToFolder,
    folderName: folderName || undefined,
    manifest,
  };
}

export async function scanLocalFolderBackups(
  handle: FileSystemDirectoryHandle | null
): Promise<LocalZipBackupEntry[]> {
  if (!handle) return [];
  const perm = await checkDirectoryPermission(handle, false);
  if (perm !== 'granted') return [];

  const entries: LocalZipBackupEntry[] = [];
  const iter = (handle as unknown as {
    entries: () => AsyncIterable<[string, FileSystemHandle]>;
  }).entries();

  for await (const [dirName, childHandle] of iter) {
    if (childHandle.kind !== 'directory' || !/^\d{4}$/.test(dirName)) continue;
    const subIter = (childHandle as unknown as {
      entries: () => AsyncIterable<[string, FileSystemHandle]>;
    }).entries();

    for await (const [fileName, fileHandle] of subIter) {
      if (fileHandle.kind !== 'file' || !fileName.toLowerCase().endsWith('.zip')) continue;
      try {
        const fh = fileHandle as FileSystemFileHandle;
        const file = await fh.getFile();
        let manifest: LocalBackupManifest | null = null;
        try {
          const zip = await JSZip.loadAsync(await file.arrayBuffer());
          const mFile = zip.file('manifest.json');
          if (mFile) {
            manifest = JSON.parse(await mFile.async('string')) as LocalBackupManifest;
          }
        } catch {
          manifest = null;
        }
        entries.push({
          year: dirName,
          fileName,
          sizeBytes: file.size,
          lastModified: file.lastModified,
          manifest,
          fileHandle: fh,
        });
      } catch {
        // skip unreadable file
      }
    }
  }

  return entries.sort((a, b) => b.lastModified - a.lastModified);
}

async function isMediaUrlReachable(url: string): Promise<boolean> {
  if (!url) return false;
  try {
    const resp = await fetch(url, { method: 'HEAD', mode: 'cors' });
    return resp.ok;
  } catch {
    return true; // If CORS blocks HEAD check on an intact CDN URL, assume alive unless known 404
  }
}

async function reuploadRestoredAssetToCloudinary(options: {
  zip: JSZip;
  zipPath: string;
  fileName: string;
  isPdf: boolean;
  settings: SchoolSettings | null;
  portalToken?: string | null;
}): Promise<string | null> {
  const fileObj = options.zip.file(options.zipPath);
  if (!fileObj) return null;
  const bytes = await fileObj.async('uint8array');
  const blobBuf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(blobBuf).set(bytes);
  const rawBlob = new Blob([blobBuf], {
    type: options.isPdf ? 'application/pdf' : 'image/jpeg',
  });
  let uploadBlob: Blob = rawBlob;
  let uploadFileName = options.fileName;
  if (!options.isPdf && rawBlob.size > TARGET_MAX_IMAGE_BYTES) {
    try {
      const comp = await compressImage(rawBlob, 800, 0.88, TARGET_MAX_IMAGE_BYTES);
      uploadBlob = comp.blob;
      if (comp.mimeType === 'image/webp') {
        uploadFileName = uploadFileName.replace(/\.[^./\\]+$/, '') + '.webp';
      }
    } catch {
      // keep rawBlob if browser canvas decode fails on restored blob
    }
  }
  const headers = await buildAdminHeaders(options.portalToken);

  const folder = options.isPdf ? 'school/library' : 'school/restored';
  const signResp = await fetch('/api/cloudinary/sign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ folder }),
  });

  const signData = (await signResp.json().catch(() => ({}))) as {
    signed?: boolean;
    cloudName?: string;
    apiKey?: string;
    timestamp?: number;
    folder?: string;
    signature?: string;
  };

  const cloudName = signData.cloudName || options.settings?.cloudinaryCloudName || '';
  const uploadPreset = options.settings?.cloudinaryUploadPreset || '';
  if (!cloudName) return null;

  const fd = new FormData();
  fd.append('file', uploadBlob, uploadFileName);
  if (signData.signed && signData.apiKey && signData.signature && signData.timestamp) {
    fd.append('api_key', signData.apiKey);
    fd.append('timestamp', String(signData.timestamp));
    fd.append('folder', signData.folder || folder);
    fd.append('signature', signData.signature);
  } else if (uploadPreset) {
    fd.append('upload_preset', uploadPreset);
    fd.append('folder', folder);
  } else {
    return null;
  }

  const endpoint = options.isPdf
    ? `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/raw/upload`
    : `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`;
  const upResp = await fetch(endpoint, { method: 'POST', body: fd });
  if (!upResp.ok) return null;
  const upJson = (await upResp.json().catch(() => ({}))) as { secure_url?: string };
  return upJson.secure_url || null;
}

export async function restoreFromLocalZipFile(options: {
  file: File;
  password: string;
  portalToken?: string | null;
  folderHandle?: FileSystemDirectoryHandle | null;
  takeSafetyBackupFirst?: boolean;
  onProgress?: (msg: string, pct: number) => void;
}): Promise<{
  ok: boolean;
  safetyBackup?: LocalBackupRunResult;
  manifest: LocalBackupManifest | null;
  totalRestored: number;
  mediaChecked: number;
  mediaReuploaded: number;
}> {
  const { file, password, portalToken, onProgress } = options;
  const headers = await buildAdminHeaders(portalToken);

  let safetyBackup: LocalBackupRunResult | undefined;
  if (options.takeSafetyBackupFirst !== false) {
    onProgress?.('রিস্টোরের আগে বর্তমান লাইভ ডেটার নিরাপত্তা ব্যাকআপ নেওয়া হচ্ছে...', 10);
    const curYear = getTodayDhakaDateStr().slice(0, 4);
    safetyBackup = await runLocalYearZipBackup({
      year: curYear,
      reason: 'pre_restore',
      portalToken,
      folderHandle: options.folderHandle,
      downloadIfNoFolder: true,
    });
  }

  onProgress?.('নির্বাচিত ZIP ব্যাকআপ পড়া হচ্ছে...', 25);
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const manifestFile = zip.file('manifest.json');
  const manifest = manifestFile
    ? (JSON.parse(await manifestFile.async('string')) as LocalBackupManifest)
    : null;

  let settingsPayload: SchoolSettings | null = null;
  const settingsFile = zip.file('data/school_settings.json');
  if (settingsFile) {
    settingsPayload = JSON.parse(await settingsFile.async('string')) as SchoolSettings;
  }

  const modulesData: Record<string, Record<string, unknown>[]> = {};
  const dataFiles = zip.file(/^data\/(?!media-map\.json|school_settings\.json).*\.json$/);
  for (const zf of dataFiles) {
    const modKey = zf.name.replace(/^data\//, '').replace(/\.json$/, '');
    try {
      const parsed = JSON.parse(await zf.async('string'));
      if (Array.isArray(parsed)) {
        modulesData[modKey] = parsed as Record<string, unknown>[];
      }
    } catch {
      // skip invalid file
    }
  }

  // Check and re-upload any missing Cloudinary media from the ZIP's real media copies
  let mediaChecked = 0;
  let mediaReuploaded = 0;
  const mediaMapFile = zip.file('data/media-map.json');
  if (mediaMapFile) {
    const mediaList = JSON.parse(await mediaMapFile.async('string')) as Array<{
      url: string;
      zipPath: string;
      field: string;
      ext: string;
    }>;
    const urlReplacement = new Map<string, string>();

    for (let i = 0; i < mediaList.length; i += 1) {
      const asset = mediaList[i];
      mediaChecked += 1;
      onProgress?.(
        `ছবি ও ফাইল যাচাই হচ্ছে (${i + 1}/${mediaList.length})...`,
        35 + Math.round(((i + 1) / Math.max(1, mediaList.length)) * 20)
      );
      if (asset.url && asset.url.startsWith('http')) {
        const alive = await isMediaUrlReachable(asset.url);
        if (!alive) {
          const newUrl = await reuploadRestoredAssetToCloudinary({
            zip,
            zipPath: asset.zipPath,
            fileName: asset.zipPath.split('/').pop() || `asset.${asset.ext || 'jpg'}`,
            isPdf: asset.field === 'pdfUrl' || asset.ext === 'pdf',
            settings: settingsPayload,
            portalToken,
          });
          if (newUrl) {
            urlReplacement.set(asset.url, newUrl);
            mediaReuploaded += 1;
          }
        }
      }
    }

    if (urlReplacement.size > 0) {
      if (settingsPayload) {
        if (settingsPayload.logoUrl && urlReplacement.has(settingsPayload.logoUrl)) {
          settingsPayload.logoUrl = urlReplacement.get(settingsPayload.logoUrl);
        }
        if (settingsPayload.headTeacherPhotoUrl && urlReplacement.has(settingsPayload.headTeacherPhotoUrl)) {
          settingsPayload.headTeacherPhotoUrl = urlReplacement.get(settingsPayload.headTeacherPhotoUrl);
        }
      }
      for (const rows of Object.values(modulesData)) {
        for (const row of rows) {
          for (const field of ['photoUrl', 'imageUrl', 'coverUrl', 'pdfUrl']) {
            const val = row[field];
            if (typeof val === 'string' && urlReplacement.has(val)) {
              row[field] = urlReplacement.get(val);
            }
          }
        }
      }
    }
  }

  // Send restore chunks (<= 60 docs per chunk so edge/server never times out)
  const modEntries = Object.entries(modulesData).filter(([, rows]) => rows.length > 0);
  const chunks: Array<{ settings?: SchoolSettings | null; modules: Record<string, unknown[]>; finalizeAudit?: boolean }> = [];
  let isFirst = true;

  if (settingsPayload && modEntries.length === 0) {
    chunks.push({ settings: settingsPayload, modules: {}, finalizeAudit: true });
  }

  for (const [modKey, rows] of modEntries) {
    for (let i = 0; i < rows.length; i += 60) {
      const slice = rows.slice(i, i + 60);
      chunks.push({
        settings: isFirst ? settingsPayload : null,
        modules: { [modKey]: slice },
      });
      isFirst = false;
    }
  }
  if (chunks.length > 0) {
    chunks[chunks.length - 1].finalizeAudit = true;
  }

  let totalRestored = 0;
  for (let c = 0; c < chunks.length; c += 1) {
    const ch = chunks[c];
    onProgress?.(
      `ডেটাবেজে রিস্টোর হচ্ছে (${c + 1}/${chunks.length})...`,
      60 + Math.round(((c + 1) / Math.max(1, chunks.length)) * 38)
    );
    const resp = await fetch('/api/admin/local-backup/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        confirmRestore: true,
        requirePasswordCheck: c === 0,
        password: c === 0 ? password : '',
        settings: ch.settings || undefined,
        modules: ch.modules,
        backupYear: manifest?.year || 'all',
        backupFileName: file.name,
        finalizeAudit: Boolean(ch.finalizeAudit),
      }),
    });
    if (!resp.ok) {
      const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(errJson.error || `Restore failed at chunk ${c + 1}`);
    }
    for (const rows of Object.values(ch.modules)) {
      totalRestored += rows.length;
    }
  }

  onProgress?.('রিস্টোর ও পোস্ট-ভেরিফিকেশন সম্পন্ন!', 100);
  return {
    ok: true,
    safetyBackup,
    manifest,
    totalRestored,
    mediaChecked,
    mediaReuploaded,
  };
}

export async function fetchDeletePreview(options: {
  year: string;
  month: string;
  portalToken?: string | null;
}): Promise<DeletePreviewSummary> {
  const headers = await buildAdminHeaders(options.portalToken);
  const resp = await fetch('/api/admin/local-backup/delete-preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ year: options.year, month: options.month }),
  });
  const data = (await resp.json().catch(() => ({}))) as DeletePreviewSummary & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `Delete preview failed (HTTP ${resp.status})`);
  }
  return data;
}

export async function executeVerifiedYearMonthDelete(options: {
  year: string;
  month: string;
  confirmText: string;
  password: string;
  localBackupProof: {
    fileName: string;
    sha256: string;
    sizeBytes: number;
  };
  cleanupOrphanMedia?: boolean;
  portalToken?: string | null;
}): Promise<{ ok: boolean; historyEntry: DeletionHistoryRecord }> {
  const headers = await buildAdminHeaders(options.portalToken);
  const resp = await fetch('/api/admin/local-backup/delete-execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(options),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    historyEntry?: DeletionHistoryRecord;
    error?: string;
  };
  if (!resp.ok || !data.historyEntry) {
    throw new Error(data.error || `Delete execution failed (HTTP ${resp.status})`);
  }
  return { ok: true, historyEntry: data.historyEntry };
}

export async function fetchDeletionHistory(
  portalToken?: string | null
): Promise<DeletionHistoryRecord[]> {
  const headers = await buildAdminHeaders(portalToken);
  const resp = await fetch('/api/admin/local-backup/history', { headers });
  if (!resp.ok) return [];
  const data = (await resp.json().catch(() => ({}))) as { items?: DeletionHistoryRecord[] };
  return Array.isArray(data.items) ? data.items : [];
}

export async function listWindowsAgents(
  portalToken?: string | null
): Promise<WindowsBackupAgentSummary[]> {
  const headers = await buildAdminHeaders(portalToken);
  const resp = await fetch('/api/admin/local-backup/agent-token', { headers });
  if (!resp.ok) return [];
  const data = (await resp.json().catch(() => ({}))) as { agents?: WindowsBackupAgentSummary[] };
  return Array.isArray(data.agents) ? data.agents : [];
}

export async function createWindowsAgentToken(
  label: string,
  portalToken?: string | null
): Promise<{ agentId: string; token: string; label: string }> {
  const headers = await buildAdminHeaders(portalToken);
  const resp = await fetch('/api/admin/local-backup/agent-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ label }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    agentId?: string;
    token?: string;
    label?: string;
    error?: string;
  };
  if (!resp.ok || !data.token) {
    throw new Error(data.error || 'Failed to generate Windows service token');
  }
  return {
    agentId: data.agentId || '',
    token: data.token,
    label: data.label || label,
  };
}

export async function revokeWindowsAgentToken(
  agentId: string,
  portalToken?: string | null
): Promise<void> {
  const headers = await buildAdminHeaders(portalToken);
  await fetch(`/api/admin/local-backup/agent-token?id=${encodeURIComponent(agentId)}`, {
    method: 'DELETE',
    headers,
  });
}

export async function checkWindowsLocalAgentStatus(): Promise<WindowsLocalAgentStatus> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1400);
    const resp = await fetch('http://127.0.0.1:47890/status', { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return { running: false };
    const data = (await resp.json().catch(() => ({}))) as Partial<WindowsLocalAgentStatus>;
    return {
      running: Boolean(data.running),
      backupDir: data.backupDir,
      lastBackupDate: data.lastBackupDate,
      lastBackupFile: data.lastBackupFile,
      lastCheckedAt: data.lastCheckedAt,
      version: data.version,
    };
  } catch {
    return { running: false };
  }
}

export async function triggerWindowsLocalAgentNow(): Promise<boolean> {
  try {
    const resp = await fetch('http://127.0.0.1:47890/run-now', { method: 'POST' });
    return resp.ok;
  } catch {
    return false;
  }
}
