import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  FolderCog,
  FolderOpen,
  HardDrive,
  History,
  KeyRound,
  Laptop,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  checkDirectoryPermission,
  checkWindowsLocalAgentStatus,
  createWindowsAgentToken,
  executeVerifiedYearMonthDelete,
  fetchDeletePreview,
  fetchDeletionHistory,
  getStoredDirectoryHandle,
  getStoredFolderMeta,
  getTodayDhakaDateStr,
  listWindowsAgents,
  restoreFromLocalZipFile,
  revokeWindowsAgentToken,
  runLocalYearZipBackup,
  saveStoredFolderMeta,
  scanLocalFolderBackups,
  selectOrChangeLocalBackupFolder,
  supportsLocalDirectoryPicker,
  triggerBlobDownload,
  triggerWindowsLocalAgentNow,
  type LocalBackupRunResult,
} from '../../lib/localBackupEngine';
import { buildWindowsServiceZipBlob } from '../../lib/windowsBackupAgentTemplate';
import type {
  DeletePreviewSummary,
  DeletionHistoryRecord,
  Language,
  LocalBackupFolderMeta,
  LocalZipBackupEntry,
  SchoolSettings,
  UserAccount,
  WindowsBackupAgentSummary,
  WindowsLocalAgentStatus,
} from '../../types/school';

export type DatabaseManagementSection = 'backup' | 'restore' | 'delete' | 'service';

interface DatabaseManagementViewProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  portalToken?: string | null;
  initialSection?: DatabaseManagementSection;
  onDataChanged: () => void;
  onFolderStatusChanged?: () => void;
}

const MONTH_OPTIONS = [
  { value: '01', bn: 'জানুয়ারি (01)', en: 'January (01)' },
  { value: '02', bn: 'ফেব্রুয়ারি (02)', en: 'February (02)' },
  { value: '03', bn: 'মার্চ (03)', en: 'March (03)' },
  { value: '04', bn: 'এপ্রিল (04)', en: 'April (04)' },
  { value: '05', bn: 'মে (05)', en: 'May (05)' },
  { value: '06', bn: 'জুন (06)', en: 'June (06)' },
  { value: '07', bn: 'জুলাই (07)', en: 'July (07)' },
  { value: '08', bn: 'আগস্ট (08)', en: 'August (08)' },
  { value: '09', bn: 'সেপ্টেম্বর (09)', en: 'September (09)' },
  { value: '10', bn: 'অক্টোবর (10)', en: 'October (10)' },
  { value: '11', bn: 'নভেম্বর (11)', en: 'November (11)' },
  { value: '12', bn: 'ডিসেম্বর (12)', en: 'December (12)' },
];

function formatBytes(bytes?: number): string {
  const n = Number(bytes || 0);
  if (n <= 0) return '0 KB';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export const DatabaseManagementView: React.FC<DatabaseManagementViewProps> = ({
  lang,
  user,
  settings,
  portalToken,
  initialSection = 'backup',
  onDataChanged,
  onFolderStatusChanged,
}) => {
  const isAdmin = user.role === 'super_admin' || user.role === 'school_admin';
  const currentYear = getTodayDhakaDateStr().slice(0, 4);
  const currentMonth = getTodayDhakaDateStr().slice(5, 7);

  const [section, setSection] = useState<DatabaseManagementSection>(initialSection);
  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  const [folderHandle, setFolderHandle] = useState<FileSystemDirectoryHandle | null>(null);
  const [folderMeta, setFolderMeta] = useState<LocalBackupFolderMeta | null>(null);
  const [folderPerm, setFolderPerm] = useState<'granted' | 'prompt' | 'denied' | 'missing'>('missing');
  const [pickerSupported] = useState(() => supportsLocalDirectoryPicker());

  // Backup state
  const [backupYear, setBackupYear] = useState<string>(settings.academicYear || currentYear);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupProgress, setBackupProgress] = useState<{ msg: string; pct: number } | null>(null);
  const [backupResult, setBackupResult] = useState<LocalBackupRunResult | null>(null);
  const [backupError, setBackupError] = useState('');

  // Restore state
  const [localZips, setLocalZips] = useState<LocalZipBackupEntry[]>([]);
  const [scanningFolder, setScanningFolder] = useState(false);
  const [restoreYearFilter, setRestoreYearFilter] = useState<string>('all');
  const [selectedRestoreEntry, setSelectedRestoreEntry] = useState<LocalZipBackupEntry | null>(null);
  const [manualRestoreFile, setManualRestoreFile] = useState<File | null>(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [restoreConfirmCheck, setRestoreConfirmCheck] = useState(false);
  const [restoreSafetyBackup, setRestoreSafetyBackup] = useState(true);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreProgress, setRestoreProgress] = useState<{ msg: string; pct: number } | null>(null);
  const [restoreSuccess, setRestoreSuccess] = useState('');
  const [restoreError, setRestoreError] = useState('');

  // Delete state
  const [deleteYear, setDeleteYear] = useState<string>(settings.academicYear || currentYear);
  const [deleteMonth, setDeleteMonth] = useState<string>(currentMonth);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [deletePreview, setDeletePreview] = useState<DeletePreviewSummary | null>(null);
  const [preDeleteBackup, setPreDeleteBackup] = useState<LocalBackupRunResult | null>(null);
  const [preDeleteBusy, setPreDeleteBusy] = useState(false);
  const [deleteConfirmCheck, setDeleteConfirmCheck] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [cleanupOrphanMedia, setCleanupOrphanMedia] = useState(true);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteSuccess, setDeleteSuccess] = useState('');
  const [deletionHistory, setDeletionHistory] = useState<DeletionHistoryRecord[]>([]);

  // Windows service state
  const [agents, setAgents] = useState<WindowsBackupAgentSummary[]>([]);
  const [windowsAgentStatus, setWindowsAgentStatus] = useState<WindowsLocalAgentStatus>({ running: false });
  const [defaultWindowsPath, setDefaultWindowsPath] = useState('D:\\SchoolBackups');
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentMsg, setAgentMsg] = useState('');
  const [agentErr, setAgentErr] = useState('');

  const yearOptions = useMemo(() => {
    const cur = Number(currentYear) || 2026;
    const set = new Set<string>([
      String(cur - 2),
      String(cur - 1),
      String(cur),
      String(cur + 1),
      settings.academicYear || String(cur),
    ]);
    for (const z of localZips) {
      if (/^\d{4}$/.test(z.year)) set.add(z.year);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [currentYear, settings.academicYear, localZips]);

  const loadFolderAndStatus = useCallback(async () => {
    const [h, meta, agentStat] = await Promise.all([
      getStoredDirectoryHandle(),
      getStoredFolderMeta(),
      checkWindowsLocalAgentStatus(),
    ]);
    setFolderHandle(h);
    setFolderMeta(meta);
    setWindowsAgentStatus(agentStat);
    const perm = await checkDirectoryPermission(h, false);
    setFolderPerm(perm);
    if (h && perm === 'granted') {
      setScanningFolder(true);
      try {
        const list = await scanLocalFolderBackups(h);
        setLocalZips(list);
      } finally {
        setScanningFolder(false);
      }
    }
  }, []);

  const loadHistoryAndAgents = useCallback(async () => {
    if (!isAdmin) return;
    const [hist, agList] = await Promise.all([
      fetchDeletionHistory(portalToken),
      listWindowsAgents(portalToken),
    ]);
    setDeletionHistory(hist);
    setAgents(agList);
  }, [isAdmin, portalToken]);

  useEffect(() => {
    if (!isAdmin) return;
    void loadFolderAndStatus();
    void loadHistoryAndAgents();
  }, [isAdmin, loadFolderAndStatus, loadHistoryAndAgents]);

  if (!isAdmin) {
    return (
      <div className="p-8 rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-center space-y-2">
        <ShieldAlert className="w-8 h-8 text-rose-600 mx-auto" />
        <h2 className="text-base font-bold text-rose-900 dark:text-rose-200">
          {lang === 'bn' ? 'অ্যাক্সেস অনুমোদিত নয়' : 'Admin Authorization Required'}
        </h2>
        <p className="text-xs text-rose-700 dark:text-rose-300">
          {lang === 'bn'
            ? 'এই Local Computer Backup ও Database Management সেকশন শুধুমাত্র School Admin এবং Super Admin-এর জন্য সংরক্ষিত।'
            : 'Local Computer Backup & Database Management is restricted to School Admin and Super Admin accounts.'}
        </p>
      </div>
    );
  }

  const handleSelectOrChangeFolder = async () => {
    setBackupError('');
    try {
      const { handle, meta } = await selectOrChangeLocalBackupFolder();
      setFolderHandle(handle);
      setFolderMeta(meta);
      setFolderPerm('granted');
      setScanningFolder(true);
      const list = await scanLocalFolderBackups(handle);
      setLocalZips(list);
      setScanningFolder(false);
      onFolderStatusChanged?.();
    } catch (err) {
      setScanningFolder(false);
      setBackupError(err instanceof Error ? err.message : 'Folder selection cancelled.');
    }
  };

  const handleReauthorizeFolder = async () => {
    if (!folderHandle) {
      await handleSelectOrChangeFolder();
      return;
    }
    const perm = await checkDirectoryPermission(folderHandle, true);
    setFolderPerm(perm);
    if (perm === 'granted') {
      const list = await scanLocalFolderBackups(folderHandle);
      setLocalZips(list);
      onFolderStatusChanged?.();
    }
  };

  const handleToggleAutoDaily = async () => {
    const nextEnabled = !(folderMeta?.autoDailyEnabled ?? true);
    const updated: LocalBackupFolderMeta = {
      folderName: folderMeta?.folderName || folderHandle?.name || 'Local Folder',
      selectedAt: folderMeta?.selectedAt || new Date().toISOString(),
      autoDailyEnabled: nextEnabled,
      lastDailyBackupDate: folderMeta?.lastDailyBackupDate,
      lastBackupFileName: folderMeta?.lastBackupFileName,
      lastBackupYear: folderMeta?.lastBackupYear,
      lastBackupSizeBytes: folderMeta?.lastBackupSizeBytes,
      lastBackupSha256: folderMeta?.lastBackupSha256,
      lastBackupAt: folderMeta?.lastBackupAt,
      lastBackupSource: folderMeta?.lastBackupSource,
    };
    await saveStoredFolderMeta(updated);
    setFolderMeta(updated);
    onFolderStatusChanged?.();
  };

  const handleRunBackup = async () => {
    setBackupError('');
    setBackupResult(null);
    setBackupBusy(true);
    try {
      const res = await runLocalYearZipBackup({
        year: backupYear,
        reason: 'manual',
        portalToken,
        folderHandle,
        downloadIfNoFolder: true,
        onProgress: (msg, pct) => setBackupProgress({ msg, pct }),
      });
      setBackupResult(res);
      await loadFolderAndStatus();
      onFolderStatusChanged?.();
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Backup failed.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRunRestore = async () => {
    setRestoreError('');
    setRestoreSuccess('');
    if (!restoreConfirmCheck) {
      setRestoreError(
        lang === 'bn'
          ? 'রিস্টোর নিশ্চিতকরণ বক্সে টিক দিন।'
          : 'Please tick the restore confirmation checkbox.'
      );
      return;
    }
    if (!restorePassword.trim()) {
      setRestoreError(
        lang === 'bn'
          ? 'অ্যাডমিন পাসওয়ার্ড লিখুন।'
          : 'Please enter your Admin password.'
      );
      return;
    }

    let targetFile: File | null = manualRestoreFile;
    if (!targetFile && selectedRestoreEntry?.fileHandle) {
      targetFile = await selectedRestoreEntry.fileHandle.getFile();
    }
    if (!targetFile) {
      setRestoreError(
        lang === 'bn'
          ? 'রিস্টোর করার জন্য একটি লোকাল ব্যাকআপ ZIP নির্বাচন করুন।'
          : 'Please select a local backup ZIP file to restore.'
      );
      return;
    }

    setRestoreBusy(true);
    try {
      const res = await restoreFromLocalZipFile({
        file: targetFile,
        password: restorePassword,
        portalToken,
        folderHandle,
        takeSafetyBackupFirst: restoreSafetyBackup,
        onProgress: (msg, pct) => setRestoreProgress({ msg, pct }),
      });
      setRestorePassword('');
      setRestoreConfirmCheck(false);
      setRestoreSuccess(
        lang === 'bn'
          ? `রিস্টোর সম্পন্ন! মোট ${res.totalRestored}টি রেকর্ড পুনরুদ্ধার এবং ${res.mediaChecked}টি ফাইল যাচাই করা হয়েছে${
              res.mediaReuploaded > 0 ? ` (${res.mediaReuploaded}টি ফাইল পুনরায় আপলোড হয়েছে)` : ''
            }।`
          : `Restore completed! ${res.totalRestored} records restored and ${res.mediaChecked} media files verified (${res.mediaReuploaded} re-uploaded).`
      );
      await loadFolderAndStatus();
      onDataChanged();
      onFolderStatusChanged?.();
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Restore failed.');
    } finally {
      setRestoreBusy(false);
    }
  };

  const handlePreviewDelete = async () => {
    setDeleteError('');
    setDeleteSuccess('');
    setDeletePreview(null);
    setPreDeleteBackup(null);
    setDeleteConfirmCheck(false);
    setDeleteConfirmText('');
    setPreviewBusy(true);
    try {
      const res = await fetchDeletePreview({
        year: deleteYear,
        month: deleteMonth,
        portalToken,
      });
      setDeletePreview(res);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleMandatoryPreDeleteBackup = async () => {
    setDeleteError('');
    setPreDeleteBusy(true);
    try {
      const res = await runLocalYearZipBackup({
        year: deleteYear,
        reason: 'pre_delete',
        portalToken,
        folderHandle,
        downloadIfNoFolder: true,
      });
      setPreDeleteBackup(res);
      await loadFolderAndStatus();
      onFolderStatusChanged?.();
    } catch (err) {
      setDeleteError(
        err instanceof Error
          ? err.message
          : 'Mandatory local backup failed; deletion remains blocked.'
      );
    } finally {
      setPreDeleteBusy(false);
    }
  };

  const handleExecuteDelete = async () => {
    setDeleteError('');
    setDeleteSuccess('');
    const expectedText = `DELETE ${deleteYear}-${deleteMonth}`;
    if (!preDeleteBackup || !preDeleteBackup.sha256 || preDeleteBackup.sizeBytes <= 100) {
      setDeleteError(
        lang === 'bn'
          ? 'ডিলিটের আগে স্থানীয় কম্পিউটারে ZIP ব্যাকআপ নেওয়া বাধ্যতামূলক।'
          : 'Mandatory verified local ZIP backup must be completed before deletion.'
      );
      return;
    }
    if (!deleteConfirmCheck || deleteConfirmText.trim() !== expectedText) {
      setDeleteError(
        lang === 'bn'
          ? `নিশ্চিতকরণ বক্সে টিক দিন এবং "${expectedText}" লিখুন।`
          : `Check confirmation and type "${expectedText}" exactly.`
      );
      return;
    }
    if (!deletePassword.trim()) {
      setDeleteError(
        lang === 'bn' ? 'অ্যাডমিন পাসওয়ার্ড লিখুন।' : 'Admin password is required.'
      );
      return;
    }

    setDeleteBusy(true);
    try {
      const res = await executeVerifiedYearMonthDelete({
        year: deleteYear,
        month: deleteMonth,
        confirmText: deleteConfirmText.trim(),
        password: deletePassword,
        localBackupProof: {
          fileName: preDeleteBackup.fileName,
          sha256: preDeleteBackup.sha256,
          sizeBytes: preDeleteBackup.sizeBytes,
        },
        cleanupOrphanMedia,
        portalToken,
      });
      setDeletePassword('');
      setDeleteConfirmCheck(false);
      setDeleteConfirmText('');
      setDeletePreview(null);
      setPreDeleteBackup(null);
      setDeleteSuccess(
        lang === 'bn'
          ? `${deleteYear}-${deleteMonth} সময়ের মোট ${res.historyEntry.totalDeleted}টি রেকর্ড ও ${res.historyEntry.cloudinaryDestroyed || 0}টি অনাথ ফাইল নিরাপদে মুছে ফেলা হয়েছে।`
          : `Deleted ${res.historyEntry.totalDeleted} records for ${deleteYear}-${deleteMonth} cleanly after local backup.`
      );
      await loadHistoryAndAgents();
      onDataChanged();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Deletion failed.');
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleDownloadWindowsService = async () => {
    setAgentErr('');
    setAgentMsg('');
    setAgentBusy(true);
    try {
      const { token, label } = await createWindowsAgentToken(
        `Windows Service (${settings.nameEn || 'School'})`,
        portalToken
      );
      const blob = await buildWindowsServiceZipBlob({
        websiteUrl: window.location.origin,
        agentToken: token,
        defaultFolderPath: defaultWindowsPath.trim() || 'D:\\SchoolBackups',
        schoolNameEn: settings.nameEn,
      });
      triggerBlobDownload(blob, 'school-windows-backup-service.zip');
      setAgentMsg(
        lang === 'bn'
          ? `সার্ভিস প্যাকেজ ডাউনলোড হয়েছে (${label})। ZIP ফাইলটি কম্পিউটারে Extract করে "install-background-service.bat" ডাবল-ক্লিক করুন।`
          : `Service package downloaded (${label}). Extract the ZIP and double-click "install-background-service.bat".`
      );
      await loadHistoryAndAgents();
    } catch (err) {
      setAgentErr(err instanceof Error ? err.message : 'Failed to build service package.');
    } finally {
      setAgentBusy(false);
    }
  };

  const handleRevokeAgent = async (agentId: string) => {
    await revokeWindowsAgentToken(agentId, portalToken);
    await loadHistoryAndAgents();
  };

  const handleRunAgentNow = async () => {
    setAgentErr('');
    setAgentMsg('');
    setAgentBusy(true);
    try {
      const ok = await triggerWindowsLocalAgentNow();
      if (!ok) {
        setAgentErr(
          lang === 'bn'
            ? 'লোকাল Windows Background Service-এর সাথে সংযোগ পাওয়া যায়নি। কম্পিউটারে সার্ভিস ইনস্টল ও চালু আছে কিনা নিশ্চিত করুন।'
            : 'Could not reach Windows Background Service on 127.0.0.1:47890.'
        );
      } else {
        setAgentMsg(
          lang === 'bn'
            ? 'Windows Background Service-এ তাৎক্ষণিক ব্যাকআপ সম্পন্ন হয়েছে!'
            : 'Windows Background Service completed backup now!'
        );
        await loadFolderAndStatus();
        onFolderStatusChanged?.();
      }
    } finally {
      setAgentBusy(false);
    }
  };

  const todayDhaka = getTodayDhakaDateStr();
  const todayDoneByBrowser = folderMeta?.lastDailyBackupDate === todayDhaka;
  const todayDoneByWindows = windowsAgentStatus.running && windowsAgentStatus.lastBackupDate === todayDhaka;
  const todayBackedUp = todayDoneByBrowser || todayDoneByWindows;

  const filteredRestoreZips = localZips.filter(
    (z) => restoreYearFilter === 'all' || z.year === restoreYearFilter
  );

  return (
    <div className="space-y-6">
      {/* Header & Zero-Cloud Guarantee */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white flex items-center gap-2.5">
            <HardDrive className="w-6 h-6 text-emerald-800 dark:text-emerald-400" />
            {lang === 'bn'
              ? 'Local Computer Backup ও ডেটাবেজ ম্যানেজমেন্ট'
              : 'Local Computer Backup & Database Management'}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {lang === 'bn'
              ? 'কোনো ক্লাউড স্টোরেজ নয় — সব সালভিত্তিক ZIP ব্যাকআপ সরাসরি আপনার কম্পিউটারের নির্ধারিত ড্রাইভ ও ফোল্ডারে সংরক্ষিত হয়।'
              : 'Zero Cloud Backup Storage — All year-wise ZIP backups are saved directly to your chosen local drive & folder.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSelectOrChangeFolder()}
            disabled={!pickerSupported}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50"
          >
            {folderHandle ? <FolderCog className="w-4 h-4" /> : <FolderOpen className="w-4 h-4" />}
            {folderHandle
              ? lang === 'bn'
                ? 'Change Backup Folder'
                : 'Change Backup Folder'
              : lang === 'bn'
                ? 'Select Backup Folder'
                : 'Select Backup Folder'}
          </button>
          <button
            type="button"
            onClick={() => void loadFolderAndStatus()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanningFolder ? 'animate-spin' : ''}`} />
            {lang === 'bn' ? 'রিফ্রেশ' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Selected Folder & Daily Backup Status Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">
              {lang === 'bn' ? 'নির্ধারিত কম্পিউটার ফোল্ডার' : 'Selected Local Folder'}
            </span>
            {folderPerm === 'granted' ? (
              <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                {lang === 'bn' ? 'সংযুক্ত' : 'Connected'}
              </span>
            ) : folderPerm === 'prompt' ? (
              <button
                type="button"
                onClick={() => void handleReauthorizeFolder()}
                className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 underline"
              >
                {lang === 'bn' ? 'অনুমতি দিন' : 'Grant Access'}
              </button>
            ) : (
              <span className="text-[11px] text-slate-400">
                {lang === 'bn' ? 'নির্বাচিত নয়' : 'Not Selected'}
              </span>
            )}
          </div>
          <p className="text-sm font-bold text-slate-950 dark:text-white truncate">
            {folderMeta?.folderName
              ? `📁 ${folderMeta.folderName}`
              : lang === 'bn'
                ? 'কোনো ফোল্ডার নির্বাচন করা হয়নি'
                : 'No local folder selected yet'}
          </p>
          {!pickerSupported && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400">
              {lang === 'bn'
                ? 'সরাসরি ফোল্ডার নির্বাচনের জন্য Windows-এ Chrome/Edge ব্যবহার করুন অথবা ডাউনলোড/Windows Service ব্যবহার করুন।'
                : 'Use Chrome/Edge on Windows for direct folder writing, or use ZIP downloads / Windows Service.'}
            </p>
          )}
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">
              {lang === 'bn' ? 'Automatic Daily Backup' : 'Automatic Daily Backup'}
            </span>
            <button
              type="button"
              onClick={() => void handleToggleAutoDaily()}
              className={`px-2.5 py-0.5 rounded-md text-[11px] font-bold ${
                (folderMeta?.autoDailyEnabled ?? true)
                  ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-300'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
              }`}
            >
              {(folderMeta?.autoDailyEnabled ?? true)
                ? lang === 'bn'
                  ? 'চালু (ON)'
                  : 'ON'
                : lang === 'bn'
                  ? 'বন্ধ (OFF)'
                  : 'OFF'}
            </button>
          </div>
          <p className="text-sm font-bold text-slate-950 dark:text-white flex items-center gap-1.5">
            {todayBackedUp ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  {lang === 'bn'
                    ? `আজকের (${todayDhaka}) ব্যাকআপ সম্পন্ন`
                    : `Today's (${todayDhaka}) backup saved`}
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  {lang === 'bn'
                    ? `আজকের (${todayDhaka}) ব্যাকআপ এখনো হয়নি`
                    : `No backup recorded yet for ${todayDhaka}`}
                </span>
              </>
            )}
          </p>
          {folderMeta?.lastBackupFileName && (
            <p className="text-[11px] text-slate-500 font-mono truncate">
              {folderMeta.lastBackupFileName} ({formatBytes(folderMeta.lastBackupSizeBytes)})
            </p>
          )}
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">
              {lang === 'bn' ? 'Windows Background Service' : 'Windows Background Service'}
            </span>
            <span
              className={`text-[11px] font-bold ${
                windowsAgentStatus.running
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-400'
              }`}
            >
              {windowsAgentStatus.running
                ? lang === 'bn'
                  ? 'চালু আছে'
                  : 'Running'
                : lang === 'bn'
                  ? 'সংযুক্ত নয়'
                  : 'Not Detected'}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
            {windowsAgentStatus.running
              ? `${windowsAgentStatus.backupDir || 'Local PC'} · ${windowsAgentStatus.lastBackupFile || 'Ready'}`
              : lang === 'bn'
                ? 'ব্রাউজার বন্ধ থাকলেও ব্যাকআপ নিতে সার্ভিস ট্যাব থেকে ইনস্টল করুন।'
                : 'Install the lightweight Windows Service to backup even when browser is closed.'}
          </p>
          <button
            type="button"
            onClick={() => setSection('service')}
            className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-400 hover:underline"
          >
            {lang === 'bn' ? 'Windows Service ম্যানেজ করুন →' : 'Configure Windows Service →'}
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        {(
          [
            {
              id: 'backup',
              icon: <Archive className="w-4 h-4" />,
              bn: 'Backup All Data',
              en: 'Backup All Data',
            },
            {
              id: 'restore',
              icon: <RotateCcw className="w-4 h-4" />,
              bn: 'Restore All Data',
              en: 'Restore All Data',
            },
            {
              id: 'delete',
              icon: <Trash2 className="w-4 h-4" />,
              bn: 'Delete Website Database',
              en: 'Delete Website Database',
            },
            {
              id: 'service',
              icon: <Laptop className="w-4 h-4" />,
              bn: 'Windows Background Service',
              en: 'Windows Background Service',
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSection(tab.id)}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold transition-colors ${
              section === tab.id
                ? tab.id === 'delete'
                  ? 'bg-rose-700 text-white'
                  : 'bg-emerald-900 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            {tab.icon}
            <span>{lang === 'bn' ? tab.bn : tab.en}</span>
          </button>
        ))}
      </div>

      {/* SECTION 1: BACKUP ALL DATA */}
      {section === 'backup' && (
        <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-950 dark:text-white">
                {lang === 'bn'
                  ? 'সালভিত্তিক পূর্ণাঙ্গ লোকাল ZIP ব্যাকআপ'
                  : 'Year-wise Full Local Computer ZIP Backup'}
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                {lang === 'bn'
                  ? 'শিক্ষার্থী, অভিভাবক, শিক্ষক/কর্মচারী, নম্বর/ফলাফল/GPA, উপস্থিতি (QR Scan, Gate In/Out), দৈনিক মূল্যায়ন, ফি/হিসাব, নোটিশ, মেসেজ, স্কুল সেটিংস এবং Cloudinary-এর আসল ছবি ও PDF ফাইল একটি ZIP-এ সংরক্ষিত হবে।'
                  : 'Exports all selected-year records, settings, and real binary copies of Cloudinary photos and PDFs into a single year-wise ZIP on your computer.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {lang === 'bn' ? 'ব্যাকআপের সাল নির্বাচন করুন' : 'Select Backup Year'}
              </label>
              <select
                value={backupYear}
                onChange={(e) => setBackupYear(e.target.value)}
                className="w-full px-3 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-medium"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y} ({lang === 'bn' ? `সাল ${y}` : `Year ${y}`})
                  </option>
                ))}
                <option value="all">
                  {lang === 'bn' ? 'সকল বছর একসাথে (All Years)' : 'All Years Combined'}
                </option>
              </select>
            </div>

            <div className="sm:col-span-2 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => void handleRunBackup()}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-900 hover:bg-emerald-800 text-white text-sm font-semibold disabled:opacity-50"
              >
                {backupBusy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                {backupBusy
                  ? lang === 'bn'
                    ? 'ব্যাকআপ তৈরি হচ্ছে...'
                    : 'Creating Local ZIP Backup...'
                  : lang === 'bn'
                    ? `Backup All Data (${backupYear})`
                    : `Backup All Data (${backupYear})`}
              </button>
            </div>
          </div>

          {backupProgress && backupBusy && (
            <div className="space-y-1.5 p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between text-xs font-medium">
                <span>{backupProgress.msg}</span>
                <span className="font-mono">{backupProgress.pct}%</span>
              </div>
              <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-700 transition-all duration-300"
                  style={{ width: `${backupProgress.pct}%` }}
                />
              </div>
            </div>
          )}

          {backupError && (
            <div className="p-4 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
              {backupError}
            </div>
          )}

          {backupResult && (
            <div className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 space-y-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-emerald-900 dark:text-emerald-200">
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {backupResult.savedToFolder
                    ? lang === 'bn'
                      ? `সফলভাবে কম্পিউটারের "${backupResult.folderName}\\${backupResult.year}" ফোল্ডারে সংরক্ষিত হয়েছে!`
                      : `Saved & verified in "${backupResult.folderName}\\${backupResult.year}"!`
                    : lang === 'bn'
                      ? 'ব্যাকআপ ZIP ডাউনলোড সম্পন্ন হয়েছে!'
                      : 'Backup ZIP downloaded to your computer!'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-slate-700 dark:text-slate-300 font-mono">
                <span>File: {backupResult.fileName}</span>
                <span>Size: {formatBytes(backupResult.sizeBytes)}</span>
                <span>
                  Records: {backupResult.manifest.totalRecords} · Media: {backupResult.manifest.mediaDownloaded}/
                  {backupResult.manifest.mediaTotal}
                </span>
              </div>
              <p className="text-[11px] font-mono text-slate-500 break-all">
                SHA-256: {backupResult.sha256}
              </p>
            </div>
          )}
        </div>
      )}

      {/* SECTION 2: RESTORE ALL DATA */}
      {section === 'restore' && (
        <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-slate-950 dark:text-white">
                {lang === 'bn'
                  ? 'লোকাল ZIP ব্যাকআপ থেকে ডেটা রিস্টোর (Restore All Data)'
                  : 'Restore All Data from Local Year-wise ZIP'}
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                {lang === 'bn'
                  ? 'নির্ধারিত ফোল্ডারের সালভিত্তিক ব্যাকআপ বেছে নিন অথবা কম্পিউটার থেকে যেকোনো ব্যাকআপ ZIP ফাইল নির্বাচন করুন।'
                  : 'Pick any year-wise ZIP snapshot from your local folder or browse a backup ZIP manually.'}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={restoreYearFilter}
                onChange={(e) => setRestoreYearFilter(e.target.value)}
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium"
              >
                <option value="all">{lang === 'bn' ? 'সকল সাল' : 'All Years'}</option>
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>

              <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                <Upload className="w-3.5 h-3.5" />
                <span>{lang === 'bn' ? 'ZIP ফাইল খুঁজুন' : 'Browse ZIP File'}</span>
                <input
                  type="file"
                  accept=".zip,application/zip"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    setManualRestoreFile(f);
                    if (f) setSelectedRestoreEntry(null);
                  }}
                />
              </label>
            </div>
          </div>

          {manualRestoreFile && (
            <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center justify-between text-xs">
              <span>
                {lang === 'bn' ? 'নির্বাচিত ফাইল:' : 'Selected File:'}{' '}
                <strong className="font-mono">{manualRestoreFile.name}</strong> (
                {formatBytes(manualRestoreFile.size)})
              </span>
              <button
                type="button"
                onClick={() => setManualRestoreFile(null)}
                className="text-rose-600 font-semibold"
              >
                {lang === 'bn' ? 'বাতিল' : 'Clear'}
              </button>
            </div>
          )}

          {/* Local Folder ZIP List */}
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">{lang === 'bn' ? 'সাল' : 'Year'}</th>
                  <th className="py-2.5 px-3 font-semibold">{lang === 'bn' ? 'ZIP ফাইল' : 'Backup File'}</th>
                  <th className="py-2.5 px-3 font-semibold">{lang === 'bn' ? 'তারিখ ও ধরন' : 'Date & Type'}</th>
                  <th className="py-2.5 px-3 font-semibold text-right">{lang === 'bn' ? 'রেকর্ড / মিডিয়া' : 'Records / Media'}</th>
                  <th className="py-2.5 px-3 font-semibold text-right">{lang === 'bn' ? 'সাইজ' : 'Size'}</th>
                  <th className="py-2.5 px-3 font-semibold text-right">{lang === 'bn' ? 'নির্বাচন' : 'Select'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredRestoreZips.map((entry) => {
                  const selected =
                    !manualRestoreFile &&
                    selectedRestoreEntry?.fileName === entry.fileName &&
                    selectedRestoreEntry?.year === entry.year;
                  return (
                    <tr
                      key={`${entry.year}/${entry.fileName}`}
                      className={selected ? 'bg-emerald-50/70 dark:bg-emerald-950/30' : ''}
                    >
                      <td className="py-2.5 px-3 font-mono font-bold">{entry.year}</td>
                      <td className="py-2.5 px-3 font-mono text-[11px]">{entry.fileName}</td>
                      <td className="py-2.5 px-3">
                        {entry.manifest
                          ? `${entry.manifest.dhakaDate} (${entry.manifest.reason})`
                          : new Date(entry.lastModified).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono">
                        {entry.manifest
                          ? `${entry.manifest.totalRecords} / ${entry.manifest.mediaDownloaded}`
                          : '-'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatBytes(entry.sizeBytes)}</td>
                      <td className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setManualRestoreFile(null);
                            setSelectedRestoreEntry(entry);
                          }}
                          className={`px-3 py-1 rounded-md text-[11px] font-semibold ${
                            selected
                              ? 'bg-emerald-900 text-white'
                              : 'border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          {selected
                            ? lang === 'bn'
                              ? 'নির্বাচিত'
                              : 'Selected'
                            : lang === 'bn'
                              ? 'বাছাই করুন'
                              : 'Choose'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {filteredRestoreZips.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-500">
                      {folderPerm !== 'granted'
                        ? lang === 'bn'
                          ? 'কম্পিউটারের ব্যাকআপ ফোল্ডার নির্বাচন করুন অথবা "ZIP ফাইল খুঁজুন" দিয়ে ম্যানুয়ালি ফাইল বাছাই করুন।'
                          : 'Select your local backup folder or click "Browse ZIP File" above.'
                        : lang === 'bn'
                          ? 'এই ফোল্ডারে এখনো কোনো ব্যাকআপ ZIP পাওয়া যায়নি।'
                          : 'No backup ZIP files found in this folder yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Restore Confirmation Box */}
          {(selectedRestoreEntry || manualRestoreFile) && (
            <div className="p-5 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 space-y-4">
              <div className="flex items-start gap-2.5 text-xs text-amber-950 dark:text-amber-200">
                <ShieldCheck className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">
                    {lang === 'bn'
                      ? 'রিস্টোর নিশ্চিতকরণ ও নিরাপত্তা পূর্ব-ব্যাকআপ'
                      : 'Restore Confirmation & Safety Pre-Backup'}
                  </p>
                  <p className="mt-0.5">
                    {lang === 'bn'
                      ? 'রিস্টোর শুরু করার আগে বর্তমান লাইভ ডেটার আরেকটি সেফটি ব্যাকআপ ZIP আপনার কম্পিউটারে সংরক্ষণ করা হবে। Missing Cloudinary ফাইল থাকলে ZIP থেকে পুনরায় আপলোড হবে।'
                      : 'A safety ZIP backup of current live data will be saved to your computer before restoring. Missing Cloudinary images/PDFs will be re-uploaded automatically from the ZIP.'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={restoreSafetyBackup}
                    onChange={(e) => setRestoreSafetyBackup(e.target.checked)}
                    className="rounded border-slate-400"
                  />
                  <span>
                    {lang === 'bn'
                      ? 'রিস্টোরের আগে বর্তমান ডেটার সেফটি ZIP ব্যাকআপ নিন (প্রস্তাবিত)'
                      : 'Take safety local ZIP backup before restore (Recommended)'}
                  </span>
                </label>

                <label className="flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={restoreConfirmCheck}
                    onChange={(e) => setRestoreConfirmCheck(e.target.checked)}
                    className="rounded border-slate-400"
                  />
                  <span>
                    {lang === 'bn'
                      ? 'আমি নিশ্চিত যে এই ব্যাকআপ থেকে ডেটা রিস্টোর করতে চাই'
                      : 'I confirm restoring data from this backup ZIP'}
                  </span>
                </label>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
                <div className="flex-1 space-y-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5" />
                    {lang === 'bn' ? 'অ্যাডমিন পাসওয়ার্ড যাচাই' : 'Verify Admin Password'}
                  </label>
                  <input
                    type="password"
                    value={restorePassword}
                    onChange={(e) => setRestorePassword(e.target.value)}
                    placeholder={lang === 'bn' ? 'আপনার বর্তমান লগইন পাসওয়ার্ড দিন' : 'Enter your current admin password'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </div>
                <button
                  type="button"
                  disabled={restoreBusy}
                  onClick={() => void handleRunRestore()}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-900 hover:bg-emerald-800 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {restoreBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                  {restoreBusy
                    ? lang === 'bn'
                      ? 'রিস্টোর হচ্ছে...'
                      : 'Restoring...'
                    : lang === 'bn'
                      ? 'Restore All Data শুরু করুন'
                      : 'Start Restore All Data'}
                </button>
              </div>

              {restoreProgress && restoreBusy && (
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span>{restoreProgress.msg}</span>
                    <span className="font-mono">{restoreProgress.pct}%</span>
                  </div>
                  <div className="h-2 rounded-full bg-amber-200 dark:bg-amber-900 overflow-hidden">
                    <div
                      className="h-full bg-emerald-700 transition-all duration-300"
                      style={{ width: `${restoreProgress.pct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {restoreError && (
            <div className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
              {restoreError}
            </div>
          )}
          {restoreSuccess && (
            <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-900 dark:text-emerald-200 font-medium">
              {restoreSuccess}
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: DELETE WEBSITE DATABASE */}
      {section === 'delete' && (
        <div className="space-y-6">
          <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900/60 space-y-5">
            <div>
              <h2 className="text-lg font-bold text-rose-800 dark:text-rose-300 flex items-center gap-2">
                <ShieldAlert className="w-5 h-5" />
                {lang === 'bn'
                  ? 'Delete Website Database (সাল ও মাসভিত্তিক সুরক্ষিত ডিলিট)'
                  : 'Delete Website Database (Protected Year & Month Purge)'}
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                {lang === 'bn'
                  ? 'শুধুমাত্র নির্বাচিত সাল ও মাসের ডেটা মুছে ফেলা হবে। ডিলিটের আগে স্থানীয় কম্পিউটারে ZIP ব্যাকআপ নেওয়া ও পাসওয়ার্ড যাচাই বাধ্যতামূলক। Auth, Admins, Users, Roles, Permissions, ও Settings কখনোই মুছবে না।'
                  : 'Deletes ONLY records matching the chosen Year and Month after mandatory verified local ZIP backup and Admin password check. Auth, Admins, Users, Roles, Permissions, and Settings are strictly protected.'}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {lang === 'bn' ? 'সাল (Year)' : 'Year'}
                </label>
                <select
                  value={deleteYear}
                  onChange={(e) => {
                    setDeleteYear(e.target.value);
                    setDeletePreview(null);
                    setPreDeleteBackup(null);
                  }}
                  className="w-full px-3 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium"
                >
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {lang === 'bn' ? 'মাস (Month)' : 'Month'}
                </label>
                <select
                  value={deleteMonth}
                  onChange={(e) => {
                    setDeleteMonth(e.target.value);
                    setDeletePreview(null);
                    setPreDeleteBackup(null);
                  }}
                  className="w-full px-3 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium"
                >
                  {MONTH_OPTIONS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {lang === 'bn' ? m.bn : m.en}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                disabled={previewBusy}
                onClick={() => void handlePreviewDelete()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-xs font-semibold hover:opacity-90 disabled:opacity-50"
              >
                {previewBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                {lang === 'bn' ? '১. প্রিভিউ ও সংখ্যা দেখুন' : '1. Preview Matching Data'}
              </button>
            </div>

            {deletePreview && (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {lang === 'bn'
                        ? `${deletePreview.year}-${deletePreview.month} সময়ের চিহ্নিত ডেটা: মোট ${deletePreview.totalMatchedRecords}টি রেকর্ড, ${deletePreview.matchedMediaCount}টি মিডিয়া ফাইল`
                        : `Matched for ${deletePreview.year}-${deletePreview.month}: ${deletePreview.totalMatchedRecords} records, ${deletePreview.matchedMediaCount} media files`}
                    </span>
                  </div>
                  <p className="text-emerald-800 dark:text-emerald-400 font-medium">
                    🛡 {lang === 'bn' ? deletePreview.protectedNotice.bn : deletePreview.protectedNotice.en}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                  {deletePreview.modules.map((m) => (
                    <div
                      key={m.key}
                      className={`p-3 rounded-lg border flex items-center justify-between ${
                        m.matchedCount > 0
                          ? 'border-rose-200 dark:border-rose-900 bg-rose-50/50 dark:bg-rose-950/20'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 opacity-70'
                      }`}
                    >
                      <span className="font-medium truncate pr-2">
                        {lang === 'bn' ? m.labelBn : m.labelEn}
                      </span>
                      <span className="font-mono font-bold shrink-0">
                        {m.matchedCount} / {m.totalCount}
                      </span>
                    </div>
                  ))}
                </div>

                {deletePreview.totalMatchedRecords > 0 ? (
                  <div className="p-5 rounded-xl border border-rose-300 dark:border-rose-900 bg-rose-50/60 dark:bg-rose-950/20 space-y-4">
                    {/* Step 2: Mandatory Local Backup Gate */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-rose-200 dark:border-rose-900/60">
                      <div className="text-xs space-y-1">
                        <p className="font-bold text-rose-900 dark:text-rose-200">
                          {lang === 'bn'
                            ? '২. বাধ্যতামূলক স্থানীয় ব্যাকআপ (ডিলিটের আগে)'
                            : '2. Mandatory Local Computer ZIP Backup (Before Delete)'}
                        </p>
                        <p className="text-slate-600 dark:text-slate-300">
                          {preDeleteBackup
                            ? `✅ Verified: ${preDeleteBackup.fileName} (${formatBytes(preDeleteBackup.sizeBytes)})`
                            : lang === 'bn'
                              ? 'এই ধাপ সম্পন্ন না করলে ডিলিট বাটন সক্রিয় হবে না।'
                              : 'Deletion remains locked until a verified local ZIP backup is saved.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={preDeleteBusy}
                        onClick={() => void handleMandatoryPreDeleteBackup()}
                        className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 shrink-0"
                      >
                        {preDeleteBusy ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Archive className="w-4 h-4" />
                        )}
                        {preDeleteBackup
                          ? lang === 'bn'
                            ? 'পুনরায় ব্যাকআপ নিন'
                            : 'Re-run Local Backup'
                          : lang === 'bn'
                            ? 'আগে কম্পিউটারে ZIP ব্যাকআপ নিন'
                            : 'Take Mandatory Local Backup'}
                      </button>
                    </div>

                    {/* Step 3: Final Warning & Admin Password */}
                    {preDeleteBackup && (
                      <div className="space-y-3 text-xs">
                        <p className="font-bold text-rose-900 dark:text-rose-200">
                          {lang === 'bn'
                            ? '৩. চূড়ান্ত নিশ্চিতকরণ ও পাসওয়ার্ড যাচাই'
                            : '3. Final Confirmation & Admin Password'}
                        </p>

                        <div className="flex flex-col gap-2">
                          <label className="flex items-center gap-2 font-medium">
                            <input
                              type="checkbox"
                              checked={cleanupOrphanMedia}
                              onChange={(e) => setCleanupOrphanMedia(e.target.checked)}
                            />
                            <span>
                              {lang === 'bn'
                                ? 'ডিলিট হওয়া রেকর্ডের অনাথ Cloudinary ফাইলও পরিষ্কার করুন (অন্য কোনো রেকর্ডে ব্যবহৃত না থাকলে)'
                                : 'Also remove orphaned Cloudinary media not referenced by any surviving record'}
                            </span>
                          </label>
                          <label className="flex items-center gap-2 font-medium text-rose-800 dark:text-rose-300">
                            <input
                              type="checkbox"
                              checked={deleteConfirmCheck}
                              onChange={(e) => setDeleteConfirmCheck(e.target.checked)}
                            />
                            <span>
                              {lang === 'bn'
                                ? `আমি নিশ্চিত যে ${deleteYear}-${deleteMonth}-এর ${deletePreview.totalMatchedRecords}টি রেকর্ড স্থায়ীভাবে মুছতে চাই (স্থানীয় ব্যাকআপ সংরক্ষিত আছে)।`
                                : `I confirm permanently deleting ${deletePreview.totalMatchedRecords} records for ${deleteYear}-${deleteMonth}.`}
                            </span>
                          </label>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                          <div className="space-y-1">
                            <label className="font-semibold">
                              {lang === 'bn'
                                ? `নিশ্চিত করতে লিখুন: DELETE ${deleteYear}-${deleteMonth}`
                                : `Type exactly: DELETE ${deleteYear}-${deleteMonth}`}
                            </label>
                            <input
                              type="text"
                              value={deleteConfirmText}
                              onChange={(e) => setDeleteConfirmText(e.target.value)}
                              placeholder={`DELETE ${deleteYear}-${deleteMonth}`}
                              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                            />
                          </div>

                          <div className="space-y-1">
                            <label className="font-semibold">
                              {lang === 'bn' ? 'অ্যাডমিন পাসওয়ার্ড' : 'Admin Password'}
                            </label>
                            <input
                              type="password"
                              value={deletePassword}
                              onChange={(e) => setDeletePassword(e.target.value)}
                              placeholder="••••••••"
                              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                            />
                          </div>

                          <button
                            type="button"
                            disabled={deleteBusy}
                            onClick={() => void handleExecuteDelete()}
                            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white font-semibold disabled:opacity-50"
                          >
                            {deleteBusy ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Trash2 className="w-4 h-4" />
                            )}
                            {deleteBusy
                              ? lang === 'bn'
                                ? 'মুছে ফেলা হচ্ছে...'
                                : 'Deleting...'
                              : lang === 'bn'
                                ? 'নির্বাচিত মাস ডিলিট করুন'
                                : 'Confirm & Delete Month'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 italic">
                    {lang === 'bn'
                      ? `${deleteYear}-${deleteMonth} সময়ে ডিলিট করার মতো কোনো রেকর্ড পাওয়া যায়নি।`
                      : `No deletable records found for ${deleteYear}-${deleteMonth}.`}
                  </p>
                )}
              </div>
            )}

            {deleteError && (
              <div className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
                {deleteError}
              </div>
            )}
            {deleteSuccess && (
              <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-900 dark:text-emerald-200 font-medium">
                {deleteSuccess}
              </div>
            )}
          </div>

          {/* Deletion History Table */}
          <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <h3 className="text-sm font-bold text-slate-950 dark:text-white flex items-center gap-2">
              <History className="w-4 h-4 text-slate-500" />
              {lang === 'bn' ? 'Deletion History (ডিলিট ইতিহাস)' : 'Deletion History'}
            </h3>
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="py-2 px-3 font-semibold">{lang === 'bn' ? 'সাল-মাস' : 'Period'}</th>
                    <th className="py-2 px-3 font-semibold">{lang === 'bn' ? 'মুছে ফেলা রেকর্ড' : 'Deleted'}</th>
                    <th className="py-2 px-3 font-semibold">{lang === 'bn' ? 'পূর্ব-ব্যাকআপ ZIP' : 'Verified Local Backup'}</th>
                    <th className="py-2 px-3 font-semibold">{lang === 'bn' ? 'পরিচালনাকারী' : 'Actor'}</th>
                    <th className="py-2 px-3 font-semibold">{lang === 'bn' ? 'সময়' : 'Date'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {deletionHistory.map((h) => (
                    <tr key={h.id}>
                      <td className="py-2 px-3 font-mono font-bold">
                        {h.targetYear}-{h.targetMonth}
                      </td>
                      <td className="py-2 px-3 font-mono">{h.totalDeleted}</td>
                      <td className="py-2 px-3 font-mono text-[11px]">{h.backupFileName}</td>
                      <td className="py-2 px-3">{h.deletedByEmail || h.deletedByUid}</td>
                      <td className="py-2 px-3 text-slate-500">
                        {new Date(h.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                  {deletionHistory.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-5 text-center text-slate-500">
                        {lang === 'bn'
                          ? 'এখনও কোনো ডেটাবেজ ডিলিট অপারেশন হয়নি।'
                          : 'No database purge operations recorded yet.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 4: WINDOWS BACKGROUND SERVICE */}
      {section === 'service' && (
        <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
          <div>
            <h2 className="text-lg font-bold text-slate-950 dark:text-white flex items-center gap-2">
              <Laptop className="w-5 h-5 text-emerald-800 dark:text-emerald-400" />
              {lang === 'bn'
                ? 'Windows Background Service (ব্রাউজার বন্ধ থাকলেও অটো ব্যাকআপ)'
                : 'Windows Background Service (Auto Backup Without Open Browser)'}
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              {lang === 'bn'
                ? 'কম্পিউটার চালু থাকলে ব্রাউজার বন্ধ থাকলেও প্রতিদিন স্বয়ংক্রিয়ভাবে নির্ধারিত Drive/Folder-এ সালভিত্তিক ZIP ব্যাকআপ সংরক্ষিত হবে। কোনো ক্লাউড বা পাসওয়ার্ড ডিস্কে জমা থাকে না।'
                : 'Automatically downloads year-wise ZIP backups directly to your local Windows folder even when the browser is closed. No cloud storage or saved passwords.'}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
              <p className="font-bold text-slate-900 dark:text-white">
                {lang === 'bn' ? '১. সার্ভিস প্যাকেজ ডাউনলোড ও ইনস্টল' : '1. Download & Install Service'}
              </p>
              <div className="space-y-1.5">
                <label className="font-semibold text-slate-600 dark:text-slate-300">
                  {lang === 'bn'
                    ? 'ডিফল্ট Windows ব্যাকআপ ফোল্ডার পথ (ইনস্টলার থেকেই ব্রাউজ করে বদলানো যাবে)'
                    : 'Default Windows Folder Path (can also be picked visually in installer)'}
                </label>
                <input
                  type="text"
                  value={defaultWindowsPath}
                  onChange={(e) => setDefaultWindowsPath(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </div>
              <button
                type="button"
                disabled={agentBusy}
                onClick={() => void handleDownloadWindowsService()}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-900 hover:bg-emerald-800 text-white font-semibold disabled:opacity-50"
              >
                {agentBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                {lang === 'bn'
                  ? 'Windows Background Service ডাউনলোড (.zip)'
                  : 'Download Windows Service Package (.zip)'}
              </button>
              <ol className="list-decimal list-inside space-y-1 text-slate-600 dark:text-slate-400 pt-1">
                <li>
                  {lang === 'bn'
                    ? 'ডাউনলোডকৃত ZIP কম্পিউটারের একটি স্থায়ী ফোল্ডারে (যেমন C:\\SchoolBackupAgent) Extract করুন।'
                    : 'Extract the ZIP into a permanent folder (e.g. C:\\SchoolBackupAgent).'}
                </li>
                <li>
                  {lang === 'bn'
                    ? '"install-background-service.bat" ফাইলে ডাবল-ক্লিক করুন এবং আপনার পছন্দের Drive/Folder নির্বাচন করুন।'
                    : 'Double-click "install-background-service.bat" and choose any Drive/Folder in the Windows picker.'}
                </li>
                <li>
                  {lang === 'bn'
                    ? 'প্রয়োজনে ফোল্ডার বদলাতে "configure-folder.bat" ব্যবহার করুন।'
                    : 'Use "configure-folder.bat" anytime to change the destination folder.'}
                </li>
              </ol>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <p className="font-bold text-slate-900 dark:text-white">
                  {lang === 'bn' ? '২. লোকাল সার্ভিস স্ট্যাটাস ও টোকেন' : '2. Live Service Status & Tokens'}
                </p>
                <button
                  type="button"
                  onClick={() => void loadFolderAndStatus()}
                  className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-400 hover:underline"
                >
                  {lang === 'bn' ? 'স্ট্যাটাস চেক' : 'Check Status'}
                </button>
              </div>

              <div className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
                <p>
                  Status:{' '}
                  <strong className={windowsAgentStatus.running ? 'text-emerald-700' : 'text-slate-500'}>
                    {windowsAgentStatus.running ? 'Active (127.0.0.1:47890)' : 'Not Running / Not Installed'}
                  </strong>
                </p>
                {windowsAgentStatus.backupDir && (
                  <p className="font-mono text-[11px]">Folder: {windowsAgentStatus.backupDir}</p>
                )}
                {windowsAgentStatus.lastBackupFile && (
                  <p className="font-mono text-[11px]">Latest: {windowsAgentStatus.lastBackupFile}</p>
                )}
              </div>

              {windowsAgentStatus.running && (
                <button
                  type="button"
                  disabled={agentBusy}
                  onClick={() => void handleRunAgentNow()}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-emerald-800 text-white font-semibold"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {lang === 'bn' ? 'এখনই ব্যাকগ্রাউন্ড ব্যাকআপ চালান' : 'Trigger Background Backup Now'}
                </button>
              )}

              <div className="space-y-2 pt-1">
                <p className="font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5" />
                  {lang === 'bn' ? 'সক্রিয় সার্ভিস টোকেন' : 'Active Service Tokens'}
                </p>
                {agents.length === 0 ? (
                  <p className="text-slate-500">
                    {lang === 'bn' ? 'কোনো সার্ভিস টোকেন তৈরি হয়নি।' : 'No active service tokens yet.'}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {agents.map((ag) => (
                      <div
                        key={ag.id}
                        className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold truncate">{ag.label}</p>
                          <p className="text-[10px] text-slate-500">
                            {ag.lastUsedAt
                              ? `Last used: ${new Date(ag.lastUsedAt).toLocaleString()}`
                              : `Created: ${new Date(ag.createdAt).toLocaleDateString()}`}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleRevokeAgent(ag.id)}
                          className="text-rose-600 font-semibold shrink-0 hover:underline"
                        >
                          {lang === 'bn' ? 'বাতিল' : 'Revoke'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {agentErr && (
            <div className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
              {agentErr}
            </div>
          )}
          {agentMsg && (
            <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-900 dark:text-emerald-200 font-medium">
              {agentMsg}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
