import React from 'react';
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
} from 'lucide-react';
import { useT } from '../../i18n/translations';
import { getCategoryLabel, hasPermission } from '../../lib/permissions';
import type { PendingOperation } from '../../lib/offlineSync';
import type {
  AttendanceEvent,
  DailyEvaluation,
  Language,
  Notice,
  NotificationQueueItem,
  ScannerDevice,
  SchoolSettings,
  SchoolSummary,
  StudentFee,
  StudentPrivateRecord,
  TeacherPrivateRecord,
  UserAccount,
} from '../../types/school';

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
  onSyncNow: () => void;
  onSeedDemo: () => void;
  onNavigate: (tab: string) => void;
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
  onSyncNow,
  onSeedDemo,
  onNavigate,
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
