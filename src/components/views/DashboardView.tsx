import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Users,
  BookOpen,
  QrCode,
  ClipboardCheck,
  Wallet,
  Bell,
  RefreshCw,
  Database,
  CheckCircle2,
  Clock,
  Archive,
  RotateCcw,
  Trash2,
  FolderOpen,
  FolderCog,
  HardDrive,
  AlertTriangle,
  Loader2,
} from 'lucide-react';
import { useT } from '../../i18n/translations';
import { getCategoryLabel, hasPermission } from '../../lib/permissions';
import type { PendingOperation } from '../../lib/offlineSync';
import {
  checkDirectoryPermission,
  checkWindowsLocalAgentStatus,
  getStoredDirectoryHandle,
  getStoredFolderMeta,
  getTodayDhakaDateStr,
  runLocalYearZipBackup,
  selectOrChangeLocalBackupFolder,
  supportsLocalDirectoryPicker,
} from '../../lib/localBackupEngine';
import type {
  AttendanceEvent,
  DailyEvaluation,
  Language,
  LocalBackupFolderMeta,
  Notice,
  NotificationQueueItem,
  ScannerDevice,
  SchoolSettings,
  SchoolSummary,
  StudentFee,
  StudentPrivateRecord,
  TeacherPrivateRecord,
  UserAccount,
  WindowsLocalAgentStatus,
} from '../../types/school';
import type { DatabaseManagementSection } from './DatabaseManagementView';

interface DashboardViewProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  schoolSummary: SchoolSummary;
  students: StudentPrivateRecord[];
  teachers: TeacherPrivateRecord[];
  attendance: AttendanceEvent[];
  evaluations: DailyEvaluation[];
  fees: StudentFee[];
  notices: Notice[];
  scanners: ScannerDevice[];
  notifications: NotificationQueueItem[];
  pendingOps: PendingOperation[];
  isOffline: boolean;
  syncing: boolean;
  seeding: boolean;
  portalToken?: string | null;
  onSyncNow: () => void;
  onSeedDemo: () => void;
  onNavigate: (tab: string) => void;
  onOpenDatabaseSection?: (section: DatabaseManagementSection) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  lang,
  user,
  settings,
  schoolSummary,
  students,
  teachers,
  attendance,
  evaluations,
  fees,
  notices,
  scanners,
  notifications,
  pendingOps,
  isOffline,
  syncing,
  seeding,
  portalToken,
  onSyncNow,
  onSeedDemo,
  onNavigate,
  onOpenDatabaseSection,
}) => {
  const t = useT(lang);
  const todayStr = new Date().toISOString().slice(0, 10);
  const localTodayEntries = attendance.filter(
    (a) => a.date === todayStr && (a.eventType === 'Entry' || a.eventType === 'Manual_Present')
  ).length;
  const localTodayEvals = evaluations.filter((e) => e.date === todayStr).length;
  const todayEntries =
    localTodayEntries > 0 ? localTodayEntries : schoolSummary.todayAttendanceCount;
  const todayEvals =
    localTodayEvals > 0 ? localTodayEvals : schoolSummary.todayEvaluationsCount;
  const totalCollected = fees.reduce((sum, f) => sum + (f.amountPaid || 0), 0);
  const pendingNotifs = notifications.filter((n) => n.status === 'Pending' || n.status === 'Failed').length;

  const isAdmin = user.role === 'super_admin' || user.role === 'school_admin';
  const canStudents = hasPermission(user, settings, 'students_view');
  const canTeachers = hasPermission(user, settings, 'teachers_manage');
  const canScanner = hasPermission(user, settings, 'qr_scan') || hasPermission(user, settings, 'scanner_status');
  const canEval = hasPermission(user, settings, 'daily_eval') || hasPermission(user, settings, 'class_attendance');
  const canFinance = hasPermission(user, settings, 'finance_fees') || hasPermission(user, settings, 'finance_ledger');
  const canSettings = hasPermission(user, settings, 'settings_manage') || hasPermission(user, settings, 'system_settings');

  // Local Computer Backup state & daily check (Admin only)
  const [backupFolderMeta, setBackupFolderMeta] = useState<LocalBackupFolderMeta | null>(null);
  const [hasBackupFolder, setHasBackupFolder] = useState(false);
  const [folderPerm, setFolderPerm] = useState<'granted' | 'prompt' | 'denied' | 'missing'>('missing');
  const [winAgent, setWinAgent] = useState<WindowsLocalAgentStatus>({ running: false });
  const [autoBackingUp, setAutoBackingUp] = useState(false);
  const [dailyNoticeMsg, setDailyNoticeMsg] = useState('');
  const [dailyErrMsg, setDailyErrMsg] = useState('');
  const autoDailyAttemptedRef = useRef<string>('');
  const pickerSupported = supportsLocalDirectoryPicker();

  const refreshLocalBackupStatus = useCallback(async () => {
    if (!isAdmin) return;
    const [h, meta, agentStat] = await Promise.all([
      getStoredDirectoryHandle(),
      getStoredFolderMeta(),
      checkWindowsLocalAgentStatus(),
    ]);
    const perm = await checkDirectoryPermission(h, false);
    setHasBackupFolder(Boolean(h));
    setBackupFolderMeta(meta);
    setFolderPerm(perm);
    setWinAgent(agentStat);

    const todayDhaka = getTodayDhakaDateStr();
    const alreadyDoneToday =
      meta?.lastDailyBackupDate === todayDhaka ||
      (agentStat.running && agentStat.lastBackupDate === todayDhaka);

    if (
      !alreadyDoneToday &&
      !isOffline &&
      h &&
      perm === 'granted' &&
      (meta?.autoDailyEnabled ?? true) &&
      autoDailyAttemptedRef.current !== todayDhaka
    ) {
      autoDailyAttemptedRef.current = todayDhaka;
      setAutoBackingUp(true);
      setDailyErrMsg('');
      try {
        const res = await runLocalYearZipBackup({
          year: todayDhaka.slice(0, 4),
          reason: 'auto_daily',
          portalToken,
          folderHandle: h,
          downloadIfNoFolder: false,
        });
        setBackupFolderMeta(await getStoredFolderMeta());
        setDailyNoticeMsg(
          lang === 'bn'
            ? `আজকের (${todayDhaka}) স্বয়ংক্রিয় লোকাল ZIP ব্যাকআপ সম্পন্ন: ${res.fileName}`
            : `Today's (${todayDhaka}) automatic local ZIP backup saved: ${res.fileName}`
        );
      } catch (err) {
        setDailyErrMsg(err instanceof Error ? err.message : 'Auto daily backup failed.');
      } finally {
        setAutoBackingUp(false);
      }
    }
  }, [isAdmin, isOffline, portalToken, lang]);

  useEffect(() => {
    void refreshLocalBackupStatus();
  }, [refreshLocalBackupStatus]);

  const handleSelectFolderFromDashboard = async () => {
    setDailyErrMsg('');
    try {
      await selectOrChangeLocalBackupFolder();
      await refreshLocalBackupStatus();
    } catch (err) {
      setDailyErrMsg(err instanceof Error ? err.message : 'Folder selection cancelled.');
    }
  };

  const handleManualTodayBackupFromDashboard = async () => {
    setDailyErrMsg('');
    setAutoBackingUp(true);
    try {
      const h = await getStoredDirectoryHandle();
      const todayDhaka = getTodayDhakaDateStr();
      const res = await runLocalYearZipBackup({
        year: settings.academicYear || todayDhaka.slice(0, 4),
        reason: 'auto_daily',
        portalToken,
        folderHandle: h,
        downloadIfNoFolder: true,
      });
      setBackupFolderMeta(await getStoredFolderMeta());
      setFolderPerm(await checkDirectoryPermission(h, false));
      setDailyNoticeMsg(
        lang === 'bn'
          ? `আজকের লোকাল ZIP ব্যাকআপ সম্পন্ন: ${res.fileName}`
          : `Local ZIP backup completed: ${res.fileName}`
      );
    } catch (err) {
      setDailyErrMsg(err instanceof Error ? err.message : 'Backup failed.');
    } finally {
      setAutoBackingUp(false);
    }
  };

  const todayDhaka = getTodayDhakaDateStr();
  const isTodayBackedUp =
    backupFolderMeta?.lastDailyBackupDate === todayDhaka ||
    (winAgent.running && winAgent.lastBackupDate === todayDhaka);

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
            {t('dashboard')}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            {lang === 'bn'
              ? `স্বাগতম, ${user.displayName} (${getCategoryLabel(user.role, lang)})`
              : `Welcome, ${user.displayName} (${getCategoryLabel(user.role, lang)})`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isAdmin && students.length === 0 && schoolSummary.totalStudents === 0 && (
            <button
              type="button"
              disabled={seeding || isOffline}
              onClick={onSeedDemo}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-emerald-700 text-emerald-900 dark:text-emerald-300 text-xs font-semibold hover:bg-emerald-50 dark:hover:bg-emerald-950/50 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Database className="w-4 h-4" />
              {seeding
                ? lang === 'bn'
                  ? 'লোড হচ্ছে...'
                  : 'Loading Demo Data...'
                : t('seedDemoBtn')}
            </button>
          )}

          <button
            type="button"
            disabled={isOffline || syncing || pendingOps.length === 0}
            onClick={onSyncNow}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {pendingOps.length > 0
              ? `${t('syncNow')} (${pendingOps.length})`
              : t('syncedAll')}
          </button>
        </div>
      </div>

      {/* Admin-Only Central Local Computer Backup & Database Management Panel */}
      {isAdmin && (
        <div className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-950 dark:text-white flex items-center gap-2">
                <HardDrive className="w-5 h-5 text-emerald-800 dark:text-emerald-400" />
                {lang === 'bn'
                  ? 'Local Computer Backup ও ডেটাবেজ ম্যানেজমেন্ট'
                  : 'Local Computer Backup & Database Management'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {backupFolderMeta?.folderName
                  ? lang === 'bn'
                    ? `ফোল্ডার: 📁 ${backupFolderMeta.folderName} (${folderPerm === 'granted' ? 'সংযুক্ত' : 'অনুমতি প্রয়োজন'}) · কোনো ক্লাউড ব্যাকআপ নয়`
                    : `Folder: 📁 ${backupFolderMeta.folderName} (${folderPerm}) · Zero cloud backup`
                  : lang === 'bn'
                    ? 'সরাসরি আপনার কম্পিউটারের যেকোনো Drive ও Folder-এ সালভিত্তিক ZIP ব্যাকআপ সংরক্ষণ করুন।'
                    : 'Save year-wise ZIP backups directly to your selected computer Drive & Folder.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {pickerSupported && (
                <button
                  type="button"
                  onClick={() => void handleSelectFolderFromDashboard()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  {hasBackupFolder ? <FolderCog className="w-4 h-4" /> : <FolderOpen className="w-4 h-4" />}
                  {hasBackupFolder ? 'Change Backup Folder' : 'Select Backup Folder'}
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenDatabaseSection?.('service')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    winAgent.running ? 'bg-emerald-500' : 'bg-slate-400'
                  }`}
                />
                {winAgent.running
                  ? lang === 'bn'
                    ? 'Windows Service চালু'
                    : 'Windows Service Active'
                  : lang === 'bn'
                    ? 'Windows Background Service'
                    : 'Windows Background Service'}
              </button>
            </div>
          </div>

          {/* 3 Main Database Action Buttons */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <button
              type="button"
              onClick={() => onOpenDatabaseSection?.('backup')}
              className="flex items-center justify-between gap-3 p-4 rounded-xl bg-emerald-900 hover:bg-emerald-800 text-white text-left transition-colors"
            >
              <div>
                <p className="text-sm font-bold">Backup All Data</p>
                <p className="text-[11px] text-emerald-100 mt-0.5">
                  {lang === 'bn'
                    ? 'সালভিত্তিক ZIP + প্রকৃত ছবি/PDF ব্যাকআপ'
                    : 'Year-wise local ZIP with real media'}
                </p>
              </div>
              <Archive className="w-6 h-6 shrink-0 opacity-90" />
            </button>

            <button
              type="button"
              onClick={() => onOpenDatabaseSection?.('restore')}
              className="flex items-center justify-between gap-3 p-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-left transition-colors"
            >
              <div>
                <p className="text-sm font-bold">Restore All Data</p>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  {lang === 'bn'
                    ? 'লোকাল ফোল্ডার থেকে সালভিত্তিক ডেটা পুনরুদ্ধার'
                    : 'Restore year-wise snapshot from local ZIP'}
                </p>
              </div>
              <RotateCcw className="w-6 h-6 shrink-0 opacity-90" />
            </button>

            <button
              type="button"
              onClick={() => onOpenDatabaseSection?.('delete')}
              className="flex items-center justify-between gap-3 p-4 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-left transition-colors"
            >
              <div>
                <p className="text-sm font-bold">Delete Website Database</p>
                <p className="text-[11px] text-rose-100 mt-0.5">
                  {lang === 'bn'
                    ? 'সাল ও মাসভিত্তিক সুরক্ষিত ডিলিট (আগে ব্যাকআপ বাধ্যতামূলক)'
                    : 'Year & Month purge with mandatory local backup'}
                </p>
              </div>
              <Trash2 className="w-6 h-6 shrink-0 opacity-90" />
            </button>
          </div>

          {/* Daily Backup Notification / Status */}
          {autoBackingUp ? (
            <div className="px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>
                {lang === 'bn'
                  ? `আজকের (${todayDhaka}) স্বয়ংক্রিয় লোকাল ZIP ব্যাকআপ কম্পিউটারে সংরক্ষিত হচ্ছে...`
                  : `Saving today's (${todayDhaka}) automatic local ZIP backup to your computer...`}
              </span>
            </div>
          ) : !isTodayBackedUp && !isOffline ? (
            <div className="px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs text-amber-950 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  {lang === 'bn'
                    ? `আজকের (${todayDhaka}) লোকাল ব্যাকআপ এখনো সম্পন্ন হয়নি।`
                    : `No local ZIP backup saved yet for today (${todayDhaka}).`}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {pickerSupported && !hasBackupFolder && (
                  <button
                    type="button"
                    onClick={() => void handleSelectFolderFromDashboard()}
                    className="px-3 py-1.5 rounded-lg border border-amber-400 bg-white dark:bg-slate-900 text-amber-900 dark:text-amber-200 font-semibold"
                  >
                    Select Backup Folder
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleManualTodayBackupFromDashboard()}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-900 text-white font-semibold hover:bg-emerald-800"
                >
                  {lang === 'bn' ? 'এখনই ব্যাকআপ নিন' : 'Backup Now'}
                </button>
              </div>
            </div>
          ) : isTodayBackedUp ? (
            <div className="px-4 py-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-300 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                {dailyNoticeMsg ||
                  (lang === 'bn'
                    ? `আজকের (${todayDhaka}) লোকাল কম্পিউটার ব্যাকআপ সম্পন্ন আছে।`
                    : `Today's (${todayDhaka}) local computer backup is up to date.`)}
              </span>
              {backupFolderMeta?.lastBackupFileName && (
                <span className="hidden sm:inline font-mono text-[11px] opacity-80 truncate">
                  {backupFolderMeta.lastBackupFileName}
                </span>
              )}
            </div>
          ) : null}

          {dailyErrMsg && (
            <div className="px-4 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 text-xs text-rose-800 dark:text-rose-200">
              {dailyErrMsg}
            </div>
          )}
        </div>
      )}

      {/* Central School-Wide Summary Strip (Identical Across All Roles, Zero PII) */}
      <div className="space-y-2.5">
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          {t('schoolOverview')}
        </p>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <button
            type="button"
            disabled={!canStudents}
            onClick={() => canStudents && onNavigate('students')}
            className={`text-left p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between transition-colors ${
              canStudents ? 'hover:border-emerald-700/50 cursor-pointer' : 'cursor-default'
            }`}
          >
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">{t('totalStudents')}</p>
              <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                {schoolSummary.totalStudents}
              </p>
            </div>
            <Users className="w-5 h-5 text-emerald-800 dark:text-emerald-400 shrink-0" />
          </button>

          <button
            type="button"
            disabled={!canTeachers}
            onClick={() => canTeachers && onNavigate('teachers')}
            className={`text-left p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between transition-colors ${
              canTeachers ? 'hover:border-emerald-700/50 cursor-pointer' : 'cursor-default'
            }`}
          >
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">{t('totalTeachers')}</p>
              <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                {schoolSummary.totalTeachers}
              </p>
            </div>
            <BookOpen className="w-5 h-5 text-emerald-800 dark:text-emerald-400 shrink-0" />
          </button>

          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">{t('totalClasses')}</p>
              <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                {schoolSummary.totalClasses}
              </p>
            </div>
            <ClipboardCheck className="w-5 h-5 text-emerald-800 dark:text-emerald-400 shrink-0" />
          </div>

          <button
            type="button"
            onClick={() => onNavigate('notices')}
            className="text-left p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-700/50 transition-colors flex items-center justify-between"
          >
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">{t('publishedNotices')}</p>
              <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                {schoolSummary.publishedNoticesCount}
              </p>
            </div>
            <Bell className="w-5 h-5 text-emerald-800 dark:text-emerald-400 shrink-0" />
          </button>
        </div>
      </div>

      {/* Role-Permission-Gated Operational KPI Grid */}
      {(canScanner || canEval || canFinance || canSettings) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {canScanner && (
            <button
              type="button"
              onClick={() => onNavigate('qrScanner')}
              className="text-left p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-700/50 transition-colors flex items-center justify-between"
            >
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{t('todayAttendance')}</p>
                <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                  {todayEntries}
                </p>
              </div>
              <QrCode className="w-5 h-5 text-emerald-800 dark:text-emerald-400" />
            </button>
          )}

          {canEval && (
            <button
              type="button"
              onClick={() => onNavigate('dailyEval')}
              className="text-left p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-700/50 transition-colors flex items-center justify-between"
            >
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{t('todayEvaluations')}</p>
                <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                  {todayEvals}
                </p>
              </div>
              <ClipboardCheck className="w-5 h-5 text-emerald-800 dark:text-emerald-400" />
            </button>
          )}

          {canFinance && (
            <button
              type="button"
              onClick={() => onNavigate('finance')}
              className="text-left p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-700/50 transition-colors flex items-center justify-between"
            >
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{t('monthlyCollection')}</p>
                <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                  ৳{totalCollected.toLocaleString()}
                </p>
              </div>
              <Wallet className="w-5 h-5 text-emerald-800 dark:text-emerald-400" />
            </button>
          )}

          {canSettings && (
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="text-left p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-700/50 transition-colors flex items-center justify-between"
            >
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{t('pendingQueue')}</p>
                <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                  {pendingNotifs}
                </p>
              </div>
              <Bell className="w-5 h-5 text-amber-600" />
            </button>
          )}
        </div>
      )}

      {/* Scanner Devices & Offline Sync Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-950 dark:text-white">
              {lang === 'bn' ? 'নিবন্ধিত QR স্ক্যানার ডিভাইস' : 'Registered QR Scanner Devices'}
            </h2>
            {canScanner && (
              <button
                type="button"
                onClick={() => onNavigate('qrScanner')}
                className="text-xs font-medium text-emerald-800 dark:text-emerald-400 hover:underline"
              >
                {lang === 'bn' ? 'স্ক্যানার খুলুন' : 'Open Scanner'}
              </button>
            )}
          </div>

          {scanners.length === 0 ? (
            <p className="text-sm text-slate-500">
              {lang === 'bn' ? 'এখনও কোনো স্ক্যানার নিবন্ধিত হয়নি।' : 'No scanner devices registered yet.'}
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {scanners.map((dev) => (
                <div key={dev.id} className="py-3 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-white">{dev.name}</p>
                    <p className="text-xs text-slate-500 font-mono">
                      {dev.deviceCode} · {dev.location}
                    </p>
                  </div>
                  <div className="text-right text-xs">
                    <p className="font-semibold text-emerald-800 dark:text-emerald-400">{dev.mode}</p>
                    <p className="text-slate-500">
                      {dev.active ? (dev.online ? 'Online' : 'Offline') : 'Inactive'}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-950 dark:text-white">
              {lang === 'bn' ? 'সর্বশেষ নোটিশ ও সিঙ্ক অবস্থা' : 'Recent Notices & Sync Queue'}
            </h2>
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
              {pendingOps.length === 0 ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                  <span>{t('syncedAll')}</span>
                </>
              ) : (
                <>
                  <Clock className="w-3.5 h-3.5 text-amber-600" />
                  <span>
                    {pendingOps.length} {t('syncPending')}
                  </span>
                </>
              )}
            </span>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {notices.slice(0, 4).map((notice) => (
              <div key={notice.id} className="py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                    {lang === 'bn' ? notice.titleBn : notice.titleEn}
                  </p>
                  <p className="text-xs text-slate-500">
                    {notice.category} · {notice.audience} · {notice.publishDate}
                  </p>
                </div>
              </div>
            ))}
            {notices.length === 0 && (
              <p className="text-sm text-slate-500 py-3">
                {lang === 'bn' ? 'কোনো নোটিশ পাওয়া যায়নি।' : 'No notices published yet.'}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
