import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Search,
  MapPin,
  Phone,
  Mail,
  ExternalLink,
  Calendar,
  BookOpen,
  Pin,
  X,
  Moon,
  Sun,
  ShieldCheck,
  KeyRound,
  GraduationCap,
  Eye,
  EyeOff,
  Download,
  Loader2,
  AlertTriangle,
  RotateCcw,
  MessageCircle,
} from 'lucide-react';
import { useT } from '../i18n/translations';
import { SCHOOL_IMAGES } from '../lib/defaultSchoolData';
import { isRealFacultyOrStaff } from '../lib/schoolSummary';
import { PWAInstallButton } from './PWAInstallButton';
import type {
  HomeBanner,
  Language,
  LibraryBook,
  LibraryCategory,
  Notice,
  SchoolSettings,
  SchoolSummary,
  StudentPublicProfile,
  TeacherPublicProfile,
  UserAccount,
} from '../types/school';

interface PublicPortalProps {
  lang: Language;
  onLangChange: (lang: Language) => void;
  darkMode: boolean;
  onToggleDark: () => void;
  settings: SchoolSettings;
  schoolSummary?: SchoolSummary;
  banners: HomeBanner[];
  notices: Notice[];
  studentsPublic: StudentPublicProfile[];
  teachersPublic: TeacherPublicProfile[];
  publicBooks?: LibraryBook[];
  user: UserAccount | null;
  isOffline: boolean;
  firebaseConfigured?: boolean;
  firebaseSource?: 'ui_override' | 'env' | 'setup_required';
  superAdminConfigured?: boolean;
  onSignInClick?: () => Promise<string | null> | void;
  onCredentialLogin: (userId: string, password: string) => Promise<string | null>;
  onOpenPortal: () => void;
  messengerUnreadCount?: number;
  onOpenMessenger?: () => void;
}

export const PublicPortal: React.FC<PublicPortalProps> = ({
  lang,
  onLangChange,
  darkMode,
  onToggleDark,
  settings,
  schoolSummary,
  banners,
  notices,
  studentsPublic,
  teachersPublic,
  publicBooks = [],
  user,
  isOffline,
  firebaseConfigured = true,
  firebaseSource = 'env',
  superAdminConfigured = true,
  onSignInClick,
  onCredentialLogin,
  onOpenPortal,
  messengerUnreadCount = 0,
  onOpenMessenger,
}) => {
  const t = useT(lang);
  const activeBanners = banners.filter((b) => b.active).sort((a, b) => a.order - b.order);
  const [slideIdx, setSlideIdx] = useState(0);
  const [noticeFilter, setNoticeFilter] = useState<'All' | 'General' | 'Important' | 'Emergency'>('All');
  const [noticeQuery, setNoticeQuery] = useState('');
  const [selectedNotice, setSelectedNotice] = useState<Notice | null>(null);
  const [directoryRoleFilter, setDirectoryRoleFilter] = useState<'all' | 'teacher' | 'staff'>('all');
  const [directorySearch, setDirectorySearch] = useState('');
  const [libraryQuery, setLibraryQuery] = useState('');
  const [libraryCategory, setLibraryCategory] = useState<'All' | LibraryCategory>('All');
  const [previewBook, setPreviewBook] = useState<LibraryBook | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [loadingPdfId, setLoadingPdfId] = useState<string | null>(null);

  // Portal Login Modal state
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [credUserId, setCredUserId] = useState('');
  const [credPassword, setCredPassword] = useState('');
  const [showCredPassword, setShowCredPassword] = useState(false);
  const [credLoading, setCredLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [credError, setCredError] = useState<string | null>(null);
  const [showEmergencyRollback, setShowEmergencyRollback] = useState(false);
  const [rollbackId, setRollbackId] = useState('superadmin@sajibmulla');
  const [rollbackPass, setRollbackPass] = useState('');
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [rollbackMsg, setRollbackMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (activeBanners.length <= 1) return;
    const timer = window.setInterval(() => {
      setSlideIdx((prev) => (prev + 1) % activeBanners.length);
    }, 6500);
    return () => window.clearInterval(timer);
  }, [activeBanners.length]);

  const currentBanner = activeBanners[slideIdx % Math.max(1, activeBanners.length)];

  const filteredNotices = notices
    .filter((n) => n.status === 'Published')
    .filter((n) => (noticeFilter === 'All' ? true : n.category === noticeFilter))
    .filter((n) => {
      const q = noticeQuery.trim().toLowerCase();
      if (!q) return true;
      return (
        n.titleBn.toLowerCase().includes(q) ||
        n.titleEn.toLowerCase().includes(q) ||
        n.bodyBn.toLowerCase().includes(q) ||
        n.bodyEn.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));

  const filteredTeachers = teachersPublic
    .filter(isRealFacultyOrStaff)
    .filter((item) => {
      if (directoryRoleFilter === 'all') return true;
      return (item.roleType || 'teacher') === directoryRoleFilter;
    })
    .filter((item) => {
      const q = directorySearch.trim().toLowerCase();
      if (!q) return true;
      return (
        item.nameBn.toLowerCase().includes(q) ||
        item.nameEn.toLowerCase().includes(q) ||
        item.subject.toLowerCase().includes(q) ||
        item.teacherCode.toLowerCase().includes(q) ||
        (item.qualification || '').toLowerCase().includes(q) ||
        (item.designationBn || '').toLowerCase().includes(q) ||
        (item.designationEn || '').toLowerCase().includes(q)
      );
    });

  const filteredPublicBooks = publicBooks
    .filter((b) => b.published !== false && b.visibility === 'Public')
    .filter((b) => (libraryCategory === 'All' ? true : b.category === libraryCategory))
    .filter((b) => {
      const q = libraryQuery.trim().toLowerCase();
      if (!q) return true;
      return (
        b.titleBn.toLowerCase().includes(q) ||
        b.titleEn.toLowerCase().includes(q) ||
        (b.author || '').toLowerCase().includes(q)
      );
    });

  useEffect(() => {
    return () => {
      if (previewBlobUrl && previewBlobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewBlobUrl);
      }
    };
  }, [previewBlobUrl]);

  const resolvePublicPdfUrl = async (book: LibraryBook): Promise<string> => {
    if (book.pdfUrl.startsWith('http://') || book.pdfUrl.startsWith('https://')) {
      try {
        const resp = await fetch(book.pdfUrl);
        if (resp.ok) {
          const blob = await resp.blob();
          return URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
        }
      } catch {
        // Fallback to direct URL if CORS blocks blob fetch
      }
    }
    return book.pdfUrl;
  };

  const handleOpenPublicBook = async (book: LibraryBook) => {
    setLoadingPdfId(book.id);
    try {
      if (previewBlobUrl && previewBlobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewBlobUrl);
      }
      const url = await resolvePublicPdfUrl(book);
      setPreviewBlobUrl(url);
      setPreviewBook(book);
    } finally {
      setLoadingPdfId(null);
    }
  };

  const handleDownloadPublicBook = async (book: LibraryBook) => {
    setLoadingPdfId(book.id);
    try {
      const url = await resolvePublicPdfUrl(book);
      const a = document.createElement('a');
      a.href = url;
      a.download = book.pdfFileName || `${book.titleEn.replace(/[^\w-]+/g, '_')}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (url.startsWith('blob:')) {
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      }
    } finally {
      setLoadingPdfId(null);
    }
  };

  const handleCredSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCredError(null);
    if (!navigator.onLine) {
      setCredError(t('noInternetLogin'));
      return;
    }
    setCredLoading(true);
    const err = await onCredentialLogin(credUserId, credPassword);
    setCredLoading(false);
    if (err) {
      setCredError(err);
    } else {
      setLoginModalOpen(false);
      setCredPassword('');
    }
  };

  const handleGoogleLoginClick = async () => {
    if (!onSignInClick) return;
    setCredError(null);
    if (!navigator.onLine) {
      setCredError(t('noInternetLogin'));
      return;
    }
    setGoogleLoading(true);
    try {
      const err = await onSignInClick();
      if (typeof err === 'string' && err) {
        setCredError(err);
      } else {
        setLoginModalOpen(false);
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const schoolName = lang === 'bn' ? settings.nameBn : settings.nameEn;
  const aboutText =
    lang === 'bn'
      ? settings.aboutBn ||
        'একক স্কুলের কেন্দ্রীয় ডিজিটাল ব্যবস্থাপনার আওতায় প্রতিটি শ্রেণিকক্ষে বিষয়ভিত্তিক দৈনিক মূল্যায়ন, QR আইডি কার্ডের মাধ্যমে গেটে উপস্থিতি যাচাই এবং অভিভাবকদের কাছে তাৎক্ষণিক তথ্য পৌঁছে দেওয়া হয়।'
      : settings.aboutEn ||
        'Under our unified single-school management platform, teachers record daily subject evaluations, campus gates verify student entry and exit via QR tokens, and parents stay informed in real time.';

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 overflow-x-hidden">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
          <a
            href="#top"
            className="text-base sm:text-lg font-bold tracking-tight text-emerald-950 dark:text-white whitespace-nowrap shrink-0 truncate max-w-[190px] sm:max-w-none"
          >
            {schoolName}
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a
              href="#top"
              className="hover:text-emerald-900 dark:hover:text-emerald-400 transition-colors whitespace-nowrap shrink-0"
            >
              {t('home')}
            </a>
            <a
              href="#notices"
              className="hover:text-emerald-900 dark:hover:text-emerald-400 transition-colors whitespace-nowrap shrink-0"
            >
              {t('notices')}
            </a>
            <a
              href="#directory"
              className="hover:text-emerald-900 dark:hover:text-emerald-400 transition-colors whitespace-nowrap shrink-0"
            >
              {t('directory')}
            </a>
            <a
              href="#library"
              className="hover:text-emerald-900 dark:hover:text-emerald-400 transition-colors whitespace-nowrap shrink-0"
            >
              {t('library')}
            </a>
            <a
              href="#about"
              className="hover:text-emerald-900 dark:hover:text-emerald-400 transition-colors whitespace-nowrap shrink-0"
            >
              {t('about')}
            </a>
          </nav>

          <div className="shrink-0 flex items-center gap-2">
            <PWAInstallButton lang={lang} />
            {user && onOpenMessenger && (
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
            {user ? (
              <button
                type="button"
                onClick={onOpenPortal}
                className="px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs sm:text-sm font-medium hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
              >
                {t('openDashboard')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setCredError(null);
                  setLoginModalOpen(true);
                }}
                className="px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs sm:text-sm font-medium hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
              >
                {t('portalLogin')}
              </button>
            )}
          </div>
        </div>
      </header>

      {isOffline && (
        <div className="bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-900 px-6 py-2.5 text-center text-xs font-medium text-amber-900 dark:text-amber-200">
          {t('offlineBanner')}
        </div>
      )}

      {(!firebaseConfigured || !superAdminConfigured) && (
        <div className="bg-sky-50 dark:bg-sky-950/60 border-b border-sky-200 dark:border-sky-900 px-6 py-2.5 text-xs text-sky-950 dark:text-sky-100">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-center gap-2 text-center">
            <AlertTriangle className="w-4 h-4 text-sky-700 dark:text-sky-300 shrink-0" />
            <span>
              {!firebaseConfigured
                ? lang === 'bn'
                  ? 'সিস্টেম সেটআপ প্রয়োজন: নতুন Firebase কনফিগারেশন (FIREBASE_CONFIG_JSON বা SCHOOL_KV) যুক্ত না করা পর্যন্ত শুধুমাত্র প্রিভিউ মোড চালু রয়েছে।'
                  : 'Setup Required: No active Firebase configuration found. Configure FIREBASE_CONFIG_JSON in Cloudflare Pages to enable sign-in and live data.'
                : lang === 'bn'
                  ? 'Super Admin সেটআপ বাকি: Cloudflare Pages Secrets-এ SUPER_ADMIN_EMAIL যুক্ত করুন।'
                  : 'Super Admin Setup Required: Add SUPER_ADMIN_EMAIL in Cloudflare Pages Secrets.'}
            </span>
          </div>
        </div>
      )}

      {/* Hero Section with Banner Slider/Carousel */}
      <section id="top" className="max-w-7xl w-full mx-auto px-4 sm:px-6 pt-6 sm:pt-8 pb-10 sm:pb-12 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
            <span>EIIN: <strong className="font-mono text-slate-900 dark:text-slate-200">{settings.eiin}</strong></span>
            <span aria-hidden="true">·</span>
            <span>{lang === 'bn' ? `স্থাপিত ${settings.established || '1986'}` : `Est. ${settings.established || '1986'}`}</span>
            <span aria-hidden="true">·</span>
            <span>{lang === 'bn' ? `শিক্ষাবর্ষ ${settings.academicYear}` : `Academic Year ${settings.academicYear}`}</span>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => onLangChange('bn')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  lang === 'bn'
                    ? 'bg-white dark:bg-slate-900 text-emerald-950 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                বাংলা
              </button>
              <button
                type="button"
                onClick={() => onLangChange('en')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  lang === 'en'
                    ? 'bg-white dark:bg-slate-900 text-emerald-950 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                English
              </button>
            </div>
            <button
              type="button"
              onClick={onToggleDark}
              aria-label="Toggle color theme"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Main Hero Carousel Frame (Clean photo above, title & description below, no Dashboard button) */}
        <div className="rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 w-full">
          {currentBanner ? (
            <>
              <div className="relative bg-slate-900 aspect-[16/9] max-h-[220px] sm:max-h-[380px] lg:max-h-[460px] w-full overflow-hidden">
                <img
                  src={currentBanner.imageUrl || SCHOOL_IMAGES.campusHero}
                  alt={lang === 'bn' ? currentBanner.titleBn : currentBanner.titleEn}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>

              <div className="p-5 sm:p-7 border-t border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-5">
                <div className="max-w-3xl space-y-2.5">
                  <div className="flex items-center gap-2.5">
                    <img
                      src={settings.logoUrl || SCHOOL_IMAGES.crestEmblem}
                      alt={schoolName}
                      referrerPolicy="no-referrer"
                      className="w-8 h-8 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                    />
                    <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-400 tracking-wide">
                      {schoolName}
                    </span>
                  </div>
                  <h1 className="text-xl sm:text-3xl font-bold text-slate-950 dark:text-white leading-tight tracking-tight">
                    {lang === 'bn' ? currentBanner.titleBn : currentBanner.titleEn}
                  </h1>
                  {(currentBanner.descriptionBn || currentBanner.descriptionEn) && (
                    <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
                      {lang === 'bn' ? currentBanner.descriptionBn : currentBanner.descriptionEn}
                    </p>
                  )}
                  {currentBanner.linkUrl && (
                    <div className="pt-1">
                      <a
                        href={currentBanner.linkUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 text-xs sm:text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        <span>{lang === 'bn' ? 'বিস্তারিত দেখুন' : 'Learn More'}</span>
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    </div>
                  )}
                </div>

                {activeBanners.length > 1 && (
                  <div className="flex items-center gap-2 shrink-0 self-start md:self-center">
                    <button
                      type="button"
                      aria-label="Previous banner"
                      onClick={() =>
                        setSlideIdx((prev) => (prev - 1 + activeBanners.length) % activeBanners.length)
                      }
                      className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors min-h-[42px] min-w-[42px] flex items-center justify-center"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="text-xs font-mono text-slate-600 dark:text-slate-300 px-2 tabular-nums">
                      {(slideIdx % activeBanners.length) + 1} / {activeBanners.length}
                    </span>
                    <button
                      type="button"
                      aria-label="Next banner"
                      onClick={() => setSlideIdx((prev) => (prev + 1) % activeBanners.length)}
                      className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors min-h-[42px] min-w-[42px] flex items-center justify-center"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="aspect-[16/9] max-h-[300px] w-full flex items-center justify-center text-slate-400">
              {schoolName}
            </div>
          )}
        </div>

        {/* Full-Width Quantitative Summary Strip below Hero */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <p className="text-xs text-slate-500 dark:text-slate-400">{t('totalStudents')}</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-950 dark:text-white">
              {schoolSummary?.totalStudents ?? studentsPublic.length}
            </p>
          </div>
          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <p className="text-xs text-slate-500 dark:text-slate-400">{t('totalTeachers')}</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-950 dark:text-white">
              {schoolSummary?.totalTeachers ?? teachersPublic.filter(isRealFacultyOrStaff).length}
            </p>
          </div>
          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <p className="text-xs text-slate-500 dark:text-slate-400">{t('totalClasses')}</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-950 dark:text-white">
              {schoolSummary?.totalClasses ?? 10}
            </p>
          </div>
          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t('publishedNotices')}
            </p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-950 dark:text-white">
              {schoolSummary?.publishedNoticesCount ?? notices.filter((n) => n.status === 'Published').length}
            </p>
          </div>
        </div>
      </section>

      {/* Central Notice Board */}
      <section id="notices" className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
              {t('notices')}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              {lang === 'bn'
                ? 'প্রশাসন কর্তৃক প্রকাশিত সর্বশেষ ঘোষণা, পরীক্ষার সময়সূচি ও জরুরি নির্দেশনা'
                : 'Official announcements, exam schedules, and campus alerts published by school administration.'}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-3 w-full md:w-auto">
            <div className="inline-flex items-center p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800 overflow-x-auto max-w-full">
              {(['All', 'General', 'Important', 'Emergency'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setNoticeFilter(cat)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    noticeFilter === cat
                      ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {cat === 'All'
                    ? t('allNotices')
                    : cat === 'General'
                      ? t('general')
                      : cat === 'Important'
                        ? t('important')
                        : t('emergency')}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-52">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={noticeQuery}
                onChange={(e) => setNoticeQuery(e.target.value)}
                placeholder={lang === 'bn' ? 'নোটিশ খুঁজুন...' : 'Search notices...'}
                className="pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-700 w-full"
              />
            </div>
          </div>
        </div>

        {filteredNotices.length === 0 ? (
          <div className="p-10 text-center rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-500">
            {lang === 'bn' ? 'কোনো নোটিশ পাওয়া যায়নি।' : 'No matching notices found.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {filteredNotices.map((notice) => (
              <article
                key={notice.id}
                onClick={() => setSelectedNotice(notice)}
                className="cursor-pointer p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-700/50 transition-colors space-y-3"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-semibold ${
                        notice.category === 'Emergency'
                          ? 'text-rose-700 dark:text-rose-400'
                          : notice.category === 'Important'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-emerald-800 dark:text-emerald-400'
                      }`}
                    >
                      {notice.category}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{notice.publishDate}</span>
                    <span aria-hidden="true">·</span>
                    <span>{notice.audience}</span>
                  </div>
                  {notice.pinned && <Pin className="w-3.5 h-3.5 text-amber-600 shrink-0" />}
                </div>

                <h3 className="text-base font-semibold text-slate-950 dark:text-white leading-snug">
                  {lang === 'bn' ? notice.titleBn : notice.titleEn}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                  {lang === 'bn' ? notice.bodyBn : notice.bodyEn}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* School Profile & Principal Message */}
      <section id="about" className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 items-stretch">
          <div className="lg:col-span-5 p-5 sm:p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between gap-6">
            <div className="flex items-center gap-4">
              <img
                src={settings.headTeacherPhotoUrl || SCHOOL_IMAGES.headTeacher}
                alt={lang === 'bn' ? settings.headTeacherNameBn : settings.headTeacherNameEn}
                referrerPolicy="no-referrer"
                className="w-20 h-20 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
              />
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {lang === 'bn' ? 'প্রধান শিক্ষকের বার্তা' : 'Head Teacher Message'}
                </p>
                <h3 className="text-lg font-bold text-slate-950 dark:text-white mt-0.5">
                  {lang === 'bn' ? settings.headTeacherNameBn : settings.headTeacherNameEn}
                </h3>
              </div>
            </div>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">
              {lang === 'bn' ? settings.missionBn : settings.missionEn}
            </p>
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 gap-4 text-xs text-slate-600 dark:text-slate-400">
              <div>
                <span className="block text-slate-400">{lang === 'bn' ? 'প্রবেশ সীমা' : 'Late Entry Cutoff'}</span>
                <strong className="font-mono text-slate-900 dark:text-slate-200">
                  {settings.lateEntryTime || '08:15'}
                </strong>
              </div>
              <div>
                <span className="block text-slate-400">{lang === 'bn' ? 'ছুটি নির্ধারিত সময়' : 'Standard Exit'}</span>
                <strong className="font-mono text-slate-900 dark:text-slate-200">
                  {settings.earlyExitTime || '13:30'}
                </strong>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 p-5 sm:p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between gap-6">
            <div className="space-y-4">
              <h2 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
                {t('about')}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">
                {aboutText}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 pt-4 border-t border-slate-200 dark:border-slate-800 text-sm">
              <div className="flex items-start gap-3">
                <MapPin className="w-4 h-4 text-emerald-800 dark:text-emerald-400 mt-1 shrink-0" />
                <div>
                  <p className="text-xs text-slate-500">{lang === 'bn' ? 'ঠিকানা' : 'Address'}</p>
                  <p className="font-medium text-slate-900 dark:text-slate-200">
                    {lang === 'bn' ? settings.addressBn : settings.addressEn}
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Phone className="w-4 h-4 text-emerald-800 dark:text-emerald-400 mt-1 shrink-0" />
                <div>
                  <p className="text-xs text-slate-500">{lang === 'bn' ? 'ফোন' : 'Phone'}</p>
                  <p className="font-medium font-mono text-slate-900 dark:text-slate-200">{settings.phone}</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Mail className="w-4 h-4 text-emerald-800 dark:text-emerald-400 mt-1 shrink-0" />
                <div>
                  <p className="text-xs text-slate-500">{lang === 'bn' ? 'ইমেইল' : 'Email'}</p>
                  <p className="font-medium text-slate-900 dark:text-slate-200">{settings.email}</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Calendar className="w-4 h-4 text-emerald-800 dark:text-emerald-400 mt-1 shrink-0" />
                <div>
                  <p className="text-xs text-slate-500">{lang === 'bn' ? 'শিক্ষাবর্ষ' : 'Academic Year'}</p>
                  <p className="font-medium font-mono text-slate-900 dark:text-slate-200">{settings.academicYear}</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Approved Faculty & Staff Biodata Directory (No Student Option, Zero PII) */}
      <section id="directory" className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
              {t('directory')}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>{t('publicProfileNote')}</span>
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-3 w-full md:w-auto">
            <div className="inline-flex items-center p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800 overflow-x-auto max-w-full">
              {(
                [
                  ['all', lang === 'bn' ? 'সকল' : 'All'],
                  ['teacher', lang === 'bn' ? 'শিক্ষকবৃন্দ' : 'Teachers'],
                  ['staff', lang === 'bn' ? 'কর্মচারী' : 'Staff'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setDirectoryRoleFilter(k)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    directoryRoleFilter === k
                      ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  {lbl}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-56">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={directorySearch}
                onChange={(e) => setDirectorySearch(e.target.value)}
                placeholder={t('searchPlaceholder')}
                className="pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-700 w-full"
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredTeachers.map((teacher) => (
            <div
              key={teacher.id}
              className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col gap-4"
            >
              <div className="flex items-start gap-4">
                <div className="w-16 h-16 rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shrink-0 flex items-center justify-center text-lg font-bold text-emerald-900 dark:text-emerald-400">
                  {teacher.photoUrl ? (
                    <img
                      src={teacher.photoUrl}
                      alt={lang === 'bn' ? teacher.nameBn : teacher.nameEn}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    (lang === 'bn' ? teacher.nameBn : teacher.nameEn).slice(0, 2)
                  )}
                </div>
                <div className="min-w-0 space-y-1">
                  <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                    {teacher.teacherCode} · {teacher.roleType === 'staff' ? (lang === 'bn' ? 'কর্মচারী' : 'Staff') : (lang === 'bn' ? 'শিক্ষক' : 'Teacher')}
                  </p>
                  <h3 className="text-sm font-bold text-slate-950 dark:text-white truncate">
                    {lang === 'bn' ? teacher.nameBn : teacher.nameEn}
                  </h3>
                  <p className="text-xs text-emerald-800 dark:text-emerald-400 font-medium">
                    {lang === 'bn' ? teacher.designationBn : teacher.designationEn}
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                <p>
                  <span className="text-slate-400">{lang === 'bn' ? 'বিষয় / বিভাগ: ' : 'Subject / Dept: '}</span>
                  <strong className="text-slate-900 dark:text-slate-100">{teacher.subject}</strong>
                </p>
                {teacher.qualification && (
                  <p className="flex items-start gap-1.5">
                    <GraduationCap className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 mt-0.5 shrink-0" />
                    <span>{teacher.qualification}</span>
                  </p>
                )}
                {teacher.assignedClasses && teacher.assignedClasses.length > 0 && (
                  <p>
                    <span className="text-slate-400">{lang === 'bn' ? 'শ্রেণিসমূহ: ' : 'Classes: '}</span>
                    <span>{teacher.assignedClasses.join(', ')}</span>
                  </p>
                )}
                {teacher.experience && (
                  <p>
                    <span className="text-slate-400">{lang === 'bn' ? 'অভিজ্ঞতা: ' : 'Experience: '}</span>
                    <span>{teacher.experience}</span>
                  </p>
                )}
                {(teacher.bioBn || teacher.bioEn) && (
                  <p className="text-slate-500 dark:text-slate-400 pt-1 leading-relaxed">
                    {lang === 'bn' ? teacher.bioBn || teacher.bioEn : teacher.bioEn || teacher.bioBn}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Public Digital Library (Public Visibility Books) */}
      {publicBooks.length > 0 && (
        <section id="library" className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h2 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
                {t('library')}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                {lang === 'bn'
                  ? 'সকলের জন্য উন্মুক্ত পাঠ্যবই ও ডিজিটাল পিডিএফ সংগ্রহ (লগইন ছাড়াই পড়া ও ডাউনলোডযোগ্য)'
                  : 'Open-access textbooks and digital PDF resources available for students, staff, and general visitors.'}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full md:w-auto">
              <select
                value={libraryCategory}
                onChange={(e) => setLibraryCategory(e.target.value as 'All' | LibraryCategory)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
              >
                <option value="All">{lang === 'bn' ? 'সকল বিভাগ' : 'All Categories'}</option>
                <option value="Textbook">{lang === 'bn' ? 'পাঠ্যবই' : 'Textbook'}</option>
                <option value="Reference">{lang === 'bn' ? 'রেফারেন্স' : 'Reference'}</option>
                <option value="Literature">{lang === 'bn' ? 'সাহিত্য ও গল্প' : 'Literature'}</option>
                <option value="Science">{lang === 'bn' ? 'বিজ্ঞান ও প্রযুক্তি' : 'Science'}</option>
                <option value="Exam_Guide">{lang === 'bn' ? 'পরীক্ষা গাইড' : 'Exam Guide'}</option>
                <option value="Other">{lang === 'bn' ? 'অন্যান্য' : 'Other'}</option>
              </select>

              <div className="relative w-full sm:w-56">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={libraryQuery}
                  onChange={(e) => setLibraryQuery(e.target.value)}
                  placeholder={lang === 'bn' ? 'বই বা লেখক খুঁজুন...' : 'Search books...'}
                  className="pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-700 w-full"
                />
              </div>
            </div>
          </div>

          {filteredPublicBooks.length === 0 ? (
            <div className="p-8 text-center rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-500">
              {lang === 'bn' ? 'কোনো উন্মুক্ত বই পাওয়া যায়নি।' : 'No matching public books found.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredPublicBooks.map((book) => (
                <div
                  key={book.id}
                  className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col justify-between"
                >
                  <div>
                    <div className="h-40 bg-slate-100 dark:bg-slate-950 relative overflow-hidden flex items-center justify-center border-b border-slate-200 dark:border-slate-800">
                      {book.coverUrl ? (
                        <img
                          src={book.coverUrl}
                          alt={book.titleEn}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="flex flex-col items-center justify-center p-5 text-center space-y-2 text-emerald-900 dark:text-emerald-400">
                          <BookOpen className="w-9 h-9 opacity-80" />
                          <span className="text-xs font-semibold line-clamp-2 max-w-[200px]">
                            {lang === 'bn' ? book.titleBn : book.titleEn}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="p-5 space-y-2">
                      <h3 className="text-base font-bold text-slate-950 dark:text-white line-clamp-1">
                        {lang === 'bn' ? book.titleBn : book.titleEn}
                      </h3>
                      <p className="text-xs text-slate-500 line-clamp-1">
                        {lang === 'bn' ? book.titleEn : book.titleBn}
                        {book.author ? ` · ${book.author}` : ''}
                      </p>
                      {book.description && (
                        <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">
                          {book.description}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950/40 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleOpenPublicBook(book)}
                      disabled={loadingPdfId === book.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50"
                    >
                      {loadingPdfId === book.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                      <span>{lang === 'bn' ? 'পড়ুন' : 'Read PDF'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDownloadPublicBook(book)}
                      disabled={loadingPdfId === book.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{lang === 'bn' ? 'ডাউনলোড' : 'Download'}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Public PDF Reader Modal */}
      {previewBook && previewBlobUrl && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-5xl w-full h-[90vh] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-950 dark:text-white truncate">
                  {lang === 'bn' ? previewBook.titleBn : previewBook.titleEn}
                </h3>
                <p className="text-xs text-slate-500 truncate">{previewBook.pdfFileName}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleDownloadPublicBook(previewBook)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{lang === 'bn' ? 'ডাউনলোড' : 'Download'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (previewBlobUrl.startsWith('blob:')) URL.revokeObjectURL(previewBlobUrl);
                    setPreviewBlobUrl(null);
                    setPreviewBook(null);
                  }}
                  className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <iframe
              src={previewBlobUrl}
              title={previewBook.titleEn}
              className="w-full flex-1 bg-slate-100 dark:bg-slate-950"
            />
          </div>
        </div>
      )}

      {/* Notice Detail Modal */}
      {selectedNotice && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-xl w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div className="text-xs text-slate-500 flex items-center gap-2">
                <span className="font-semibold text-emerald-800 dark:text-emerald-400">
                  {selectedNotice.category}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{selectedNotice.publishDate}</span>
                <span aria-hidden="true">·</span>
                <span>{selectedNotice.audience}</span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedNotice(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <h3 className="text-xl font-bold text-slate-950 dark:text-white">
              {lang === 'bn' ? selectedNotice.titleBn : selectedNotice.titleEn}
            </h3>
            {selectedNotice.imageUrl && (
              <img
                src={selectedNotice.imageUrl}
                alt="Notice attachment"
                referrerPolicy="no-referrer"
                className="w-full max-h-72 object-cover rounded-xl border border-slate-200 dark:border-slate-800"
              />
            )}
            <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line">
              {lang === 'bn' ? selectedNotice.bodyBn : selectedNotice.bodyEn}
            </p>
          </div>
        </div>
      )}

      {/* Unified Portal Login Modal (Email / User ID + Password) */}
      {loginModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-950 dark:text-white flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-emerald-800 dark:text-emerald-400" />
                <span>{t('portalLogin')}</span>
              </h2>
              <button
                type="button"
                onClick={() => setLoginModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {onSignInClick && (
              <div className="space-y-3">
                <button
                  type="button"
                  disabled={googleLoading || !firebaseConfigured}
                  onClick={() => void handleGoogleLoginClick()}
                  className="w-full py-2.5 px-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-900 dark:text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  <span>
                    {googleLoading
                      ? '...'
                      : lang === 'bn'
                        ? 'Google দিয়ে লগইন (Super Admin / Staff)'
                        : 'Sign in with Google (Super Admin / Staff)'}
                  </span>
                </button>
                {!firebaseConfigured && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300 text-center">
                    {lang === 'bn'
                      ? 'Google Sign-In চালু করতে প্রথমে Cloudflare Pages-এ Firebase সেটআপ করুন।'
                      : 'Configure Firebase in Cloudflare Pages first to enable Google Sign-In.'}
                  </p>
                )}
                <div className="relative flex items-center py-0.5">
                  <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
                  <span className="shrink mx-3 text-[11px] text-slate-400 uppercase">
                    {lang === 'bn' ? 'অথবা আইডি দিয়ে' : 'Or with ID & Password'}
                  </span>
                  <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
                </div>
              </div>
            )}

            <form onSubmit={handleCredSubmit} className="space-y-3.5 text-xs">
              <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                {lang === 'bn'
                  ? 'Firebase Authentication-এ নির্ধারিত User ID (যেমন: TCH-101, STD-2026-001, PAR-2026-001), Email অথবা Username এবং পাসওয়ার্ড দিয়ে নিজ নিজ পোর্টালে প্রবেশ করুন।'
                  : 'Sign in directly via Firebase Authentication using your assigned User ID (e.g. TCH-101, STD-2026-001, PAR-2026-001), Email, or Username and Password.'}
              </p>
              <div>
                <label className="block mb-1 font-medium">User ID / Email / Username</label>
                <input
                  required
                  type="text"
                  autoComplete="username"
                  value={credUserId}
                  onChange={(e) => setCredUserId(e.target.value)}
                  placeholder="TCH-101 / STD-2026-001 / PAR-2026-001 / name@school.edu"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Password</label>
                <div className="relative">
                  <input
                    type={showCredPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={credPassword}
                    onChange={(e) => setCredPassword(e.target.value)}
                    placeholder="••••••"
                    className="w-full pl-3 pr-10 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCredPassword((v) => !v)}
                    aria-label={showCredPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    {showCredPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
              {credError && (
                <p className="text-rose-600 dark:text-rose-400 font-medium">{credError}</p>
              )}
              <button
                type="submit"
                disabled={credLoading}
                className="w-full py-2.5 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                {credLoading ? '...' : t('credentialLogin')}
              </button>
            </form>

            {firebaseSource === 'ui_override' && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs space-y-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setShowEmergencyRollback((v) => !v);
                    setRollbackMsg(null);
                  }}
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-300 hover:underline"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>
                    {lang === 'bn'
                      ? 'Firebase কাজ না করলে? (Super Admin Emergency Rollback)'
                      : 'Locked out by custom Firebase? (Super Admin Emergency Rollback)'}
                  </span>
                </button>

                {showEmergencyRollback && (
                  <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-2.5">
                    <p className="text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
                      {lang === 'bn'
                        ? 'বর্তমান SCHOOL_KV Firebase কনফিগারেশনে সমস্যা হলে Super Admin Username/Email ও পাসওয়ার্ড দিয়ে আগের কনফিগারেশন বা Cloudflare Env-এ ফিরে যান।'
                        : 'Restore the previous working Firebase configuration or Cloudflare Env fallback using your Primary Super Admin credentials.'}
                    </p>
                    <input
                      type="text"
                      value={rollbackId}
                      onChange={(e) => setRollbackId(e.target.value)}
                      placeholder="superadmin@sajibmulla"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 font-mono text-[11px]"
                    />
                    <input
                      type="password"
                      value={rollbackPass}
                      onChange={(e) => setRollbackPass(e.target.value)}
                      placeholder={lang === 'bn' ? 'Super Admin পাসওয়ার্ড' : 'Super Admin password'}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 font-mono text-[11px]"
                    />
                    {rollbackMsg && (
                      <p
                        className={`text-[11px] font-medium ${
                          rollbackMsg.ok
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : 'text-rose-700 dark:text-rose-300'
                        }`}
                      >
                        {rollbackMsg.text}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={rollbackBusy || !rollbackPass.trim()}
                        onClick={async () => {
                          setRollbackBusy(true);
                          setRollbackMsg(null);
                          try {
                            const r = await fetch('/api/admin/firebase-config/rollback', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                identifier: rollbackId,
                                password: rollbackPass,
                                mode: 'rollback',
                              }),
                            });
                            const data = (await r.json()) as {
                              ok?: boolean;
                              error?: string;
                              projectId?: string;
                            };
                            if (!r.ok || !data.ok) {
                              setRollbackMsg({
                                ok: false,
                                text: data.error || 'Rollback failed.',
                              });
                            } else {
                              setRollbackMsg({
                                ok: true,
                                text:
                                  lang === 'bn'
                                    ? `পুনরুদ্ধার সম্পন্ন (${data.projectId || ''})! রিলোড হচ্ছে...`
                                    : `Restored (${data.projectId || ''})! Reloading...`,
                              });
                              window.setTimeout(() => window.location.reload(), 800);
                            }
                          } catch {
                            setRollbackMsg({
                              ok: false,
                              text: 'Network error during rollback.',
                            });
                          } finally {
                            setRollbackBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-amber-700 text-white font-medium hover:bg-amber-600 disabled:opacity-50 text-[11px]"
                      >
                        {rollbackBusy
                          ? '...'
                          : lang === 'bn'
                            ? 'আগের কনফিগারেশনে ফিরুন'
                            : 'Rollback Previous'}
                      </button>
                      <button
                        type="button"
                        disabled={rollbackBusy || !rollbackPass.trim()}
                        onClick={async () => {
                          setRollbackBusy(true);
                          setRollbackMsg(null);
                          try {
                            const r = await fetch('/api/admin/firebase-config/rollback', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                identifier: rollbackId,
                                password: rollbackPass,
                                mode: 'reset_to_env',
                              }),
                            });
                            const data = (await r.json()) as {
                              ok?: boolean;
                              error?: string;
                              projectId?: string;
                            };
                            if (!r.ok || !data.ok) {
                              setRollbackMsg({
                                ok: false,
                                text: data.error || 'Reset failed.',
                              });
                            } else {
                              setRollbackMsg({
                                ok: true,
                                text:
                                  lang === 'bn'
                                    ? `Cloudflare Env-এ ফিরে গেছে (${data.projectId || ''})! রিলোড হচ্ছে...`
                                    : `Restored Cloudflare Env (${data.projectId || ''})! Reloading...`,
                              });
                              window.setTimeout(() => window.location.reload(), 800);
                            }
                          } catch {
                            setRollbackMsg({
                              ok: false,
                              text: 'Network error during reset.',
                            });
                          } finally {
                            setRollbackBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg border border-amber-400 dark:border-amber-700 text-amber-900 dark:text-amber-200 font-medium hover:bg-amber-100/60 dark:hover:bg-amber-900/40 disabled:opacity-50 text-[11px]"
                      >
                        {lang === 'bn' ? 'Cloudflare Env-এ ফিরুন' : 'Reset to Env'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Quiet Institutional Footer */}
      <footer className="mt-auto border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="max-w-7xl mx-auto px-6 py-7 space-y-4 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="font-semibold text-slate-900 dark:text-white">{schoolName}</span>
              <span aria-hidden="true">·</span>
              <span>EIIN {settings.eiin}</span>
            </div>
            <div className="flex items-center gap-6">
              <a href="#notices" className="hover:text-slate-900 dark:hover:text-white">
                {t('notices')}
              </a>
              <a href="#directory" className="hover:text-slate-900 dark:hover:text-white">
                {t('directory')}
              </a>
              <a href="#library" className="hover:text-slate-900 dark:hover:text-white">
                {t('library')}
              </a>
              <button
                type="button"
                onClick={
                  user
                    ? onOpenPortal
                    : () => {
                        setCredError(null);
                        setLoginModalOpen(true);
                      }
                }
                className="hover:text-slate-900 dark:hover:text-white font-medium"
              >
                {user ? t('openDashboard') : t('portalLogin')}
              </button>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100 dark:border-slate-900 text-center">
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
        </div>
      </footer>
    </div>
  );
};
