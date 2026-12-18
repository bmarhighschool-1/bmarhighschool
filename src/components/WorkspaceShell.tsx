import React, { useState } from 'react';
import {
  LayoutDashboard,
  Users,
  BookOpen,
  ClipboardCheck,
  QrCode,
  Award,
  Wallet,
  Megaphone,
  Settings,
  UserCheck,
  Globe,
  LogOut,
  Menu,
  X,
  Moon,
  Sun,
  Library,
  MessageCircle,
  HardDrive,
} from 'lucide-react';
import { useT } from '../i18n/translations';
import { SCHOOL_IMAGES } from '../lib/defaultSchoolData';
import { getCategoryLabel, hasPermission } from '../lib/permissions';
import type { Language, SchoolSettings, UserAccount } from '../types/school';
import { PWAInstallButton } from './PWAInstallButton';

export type WorkspaceTab =
  | 'dashboard'
  | 'students'
  | 'teachers'
  | 'dailyEval'
  | 'qrScanner'
  | 'exams'
  | 'finance'
  | 'bannersNotices'
  | 'settings'
  | 'databaseManagement'
  | 'library'
  | 'myPortal';

interface WorkspaceShellProps {
  lang: Language;
  onLangChange: (lang: Language) => void;
  darkMode: boolean;
  onToggleDark: () => void;
  user: UserAccount;
  settings: SchoolSettings;
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  isOffline: boolean;
  pendingCount: number;
  isCredentialSession?: boolean;
  onBackToPublic: () => void;
  onSignOut: () => void;
  messengerUnreadCount?: number;
  onOpenMessenger?: () => void;
  children: React.ReactNode;
}

export const WorkspaceShell: React.FC<WorkspaceShellProps> = ({
  lang,
  onLangChange,
  darkMode,
  onToggleDark,
  user,
  settings,
  activeTab,
  onTabChange,
  isOffline,
  pendingCount,
  onBackToPublic,
  onSignOut,
  messengerUnreadCount = 0,
  onOpenMessenger,
  children,
}) => {
  const t = useT(lang);
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems: { id: WorkspaceTab; label: string; icon: React.ReactNode; visible: boolean }[] = [
    {
      id: 'dashboard',
      label: t('dashboard'),
      icon: <LayoutDashboard className="w-4 h-4" />,
      visible: hasPermission(user, settings, 'view_dashboard'),
    },
    {
      id: 'students',
      label: t('students'),
      icon: <Users className="w-4 h-4" />,
      visible: hasPermission(user, settings, 'students_view'),
    },
    {
      id: 'teachers',
      label: t('teachers'),
      icon: <BookOpen className="w-4 h-4" />,
      visible: hasPermission(user, settings, 'teachers_manage'),
    },
    {
      id: 'dailyEval',
      label: t('dailyEval'),
      icon: <ClipboardCheck className="w-4 h-4" />,
      visible:
        hasPermission(user, settings, 'daily_eval') ||
        hasPermission(user, settings, 'class_attendance'),
    },
    {
      id: 'qrScanner',
      label: t('qrScanner'),
      icon: <QrCode className="w-4 h-4" />,
      visible:
        hasPermission(user, settings, 'qr_scan') ||
        hasPermission(user, settings, 'scanner_status'),
    },
    {
      id: 'exams',
      label: t('exams'),
      icon: <Award className="w-4 h-4" />,
      visible: hasPermission(user, settings, 'exams_marks'),
    },
    {
      id: 'finance',
      label: t('finance'),
      icon: <Wallet className="w-4 h-4" />,
      visible:
        hasPermission(user, settings, 'finance_fees') ||
        hasPermission(user, settings, 'finance_ledger'),
    },
    {
      id: 'bannersNotices',
      label: t('bannersNotices'),
      icon: <Megaphone className="w-4 h-4" />,
      visible: hasPermission(user, settings, 'notices_manage'),
    },
    {
      id: 'settings',
      label: t('settings'),
      icon: <Settings className="w-4 h-4" />,
      visible:
        hasPermission(user, settings, 'settings_manage') ||
        hasPermission(user, settings, 'system_settings'),
    },
    {
      id: 'databaseManagement',
      label: lang === 'bn' ? 'লোকাল ব্যাকআপ ও ডেটাবেজ' : 'Local Backup & DB',
      icon: <HardDrive className="w-4 h-4" />,
      visible: user.role === 'super_admin' || user.role === 'school_admin',
    },
    {
      id: 'library',
      label: t('library'),
      icon: <Library className="w-4 h-4" />,
      visible: hasPermission(user, settings, 'library_access'),
    },
    {
      id: 'myPortal',
      label: t('myPortal'),
      icon: <UserCheck className="w-4 h-4" />,
      visible: hasPermission(user, settings, 'personal_portal'),
    },
  ];

  const visibleItems = navItems.filter((item) => item.visible);

  const sidebarContent = (
    <div className="h-full flex flex-col bg-white dark:bg-slate-950 border-r border-slate-200 dark:border-slate-800">
      <div className="h-16 px-5 flex items-center gap-3 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <img
          src={settings.logoUrl || SCHOOL_IMAGES.crestEmblem}
          alt={settings.nameEn}
          referrerPolicy="no-referrer"
          className="w-8 h-8 rounded-lg object-cover shrink-0"
        />
        <div className="min-w-0">
          <p className="text-xs font-bold text-slate-950 dark:text-white truncate">
            {lang === 'bn' ? settings.nameBn : settings.nameEn}
          </p>
          <p className="text-[11px] text-slate-500 font-mono">EIIN {settings.eiin}</p>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto p-3 space-y-1">
        {visibleItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              onTabChange(item.id);
              setMobileOpen(false);
            }}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === item.id
                ? 'bg-emerald-900 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-900'
            }`}
          >
            {item.icon}
            <span className="truncate">{item.label}</span>
          </button>
        ))}
      </nav>

      <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => onLangChange('bn')}
              className={`px-2.5 py-1 rounded-md font-medium ${
                lang === 'bn' ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs' : 'text-slate-500'
              }`}
            >
              বাংলা
            </button>
            <button
              type="button"
              onClick={() => onLangChange('en')}
              className={`px-2.5 py-1 rounded-md font-medium ${
                lang === 'en' ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs' : 'text-slate-500'
              }`}
            >
              EN
            </button>
          </div>

          <button
            type="button"
            onClick={onToggleDark}
            aria-label="Toggle theme"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>

        <button
          type="button"
          onClick={onBackToPublic}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900"
        >
          <Globe className="w-3.5 h-3.5" />
          <span>{t('publicSite')}</span>
        </button>

        <button
          type="button"
          onClick={onSignOut}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>{t('signOut')}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] dark:bg-[#0B1120] text-slate-900 dark:text-slate-100">
      <aside className="hidden lg:block w-64 shrink-0 no-print">{sidebarContent}</aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print">
          <div className="w-64 h-full">{sidebarContent}</div>
          <div className="flex-1 bg-slate-950/50" onClick={() => setMobileOpen(false)} />
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col overflow-x-hidden">
        <header className="h-16 px-4 sm:px-6 bg-white dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 sm:gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              className="lg:hidden p-2 rounded-lg border border-slate-200 dark:border-slate-800 min-h-[40px] min-w-[40px] flex items-center justify-center shrink-0"
            >
              {mobileOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
            <span className="text-xs font-medium text-slate-500 truncate">
              {lang === 'bn' ? settings.nameBn : settings.nameEn} /{' '}
              <strong className="text-slate-900 dark:text-white">
                {visibleItems.find((i) => i.id === activeTab)?.label || t('dashboard')}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 text-xs shrink-0">
            <PWAInstallButton lang={lang} compact />
            {isOffline && (
              <span className="font-semibold text-amber-700 dark:text-amber-400">
                Offline ({pendingCount} pending)
              </span>
            )}
            {onOpenMessenger && (
              <button
                type="button"
                onClick={onOpenMessenger}
                aria-label={lang === 'bn' ? 'মেসেঞ্জার খুলুন' : 'Open Messenger'}
                title={lang === 'bn' ? 'কেন্দ্রীয় মেসেঞ্জার' : 'Central Messenger'}
                className="relative p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-emerald-900 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-slate-800 transition-colors shrink-0"
              >
                <MessageCircle className="w-4 h-4" />
                {messengerUnreadCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center shadow-xs">
                    {messengerUnreadCount > 99 ? '99+' : messengerUnreadCount}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onBackToPublic}
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900 font-medium whitespace-nowrap shrink-0"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>{t('publicSite')}</span>
            </button>
            <span className="hidden md:inline text-slate-500">
              {user.displayName} ·{' '}
              <strong className="text-slate-800 dark:text-slate-200">
                {getCategoryLabel(user.role, lang)}
              </strong>
            </span>
          </div>
        </header>

        {isOffline && (
          <div className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-900 px-4 sm:px-6 py-2 text-xs text-amber-900 dark:text-amber-200 no-print">
            {t('offlineBanner')}
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">{children}</main>

        <footer className="mt-auto border-t border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-950/80 px-4 sm:px-6 lg:px-8 py-3.5 no-print">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>
              {lang === 'bn' ? settings.nameBn : settings.nameEn} · EIIN {settings.eiin}
            </span>
            <span>
              Developed by{' '}
              <a
                href="https://www.facebook.com/sajiba.molla.115143"
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-emerald-800 dark:text-emerald-400 hover:underline"
              >
                Sajib Mulla
              </a>
            </span>
          </div>
        </footer>
      </div>
    </div>
  );
};
