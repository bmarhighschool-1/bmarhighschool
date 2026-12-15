import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  arrayUnion,
  collection,
  doc,
  documentId,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Query,
} from 'firebase/firestore';
import { Bell, MessageCircle, ExternalLink, X } from 'lucide-react';
import {
  buildMessengerConnectUrl,
  cleanMessengerPageUsername,
  registerPushForActiveUser,
} from './lib/notifications';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  isFirebaseConfigured,
  normalizePortalIdentifierToEmail,
  OperationType,
} from './lib/firebase';
import {
  uploadPdfToCloudinary,
  uploadToCloudinary,
  type CloudinaryFolder,
} from './lib/cloudinary';
import {
  DEFAULT_DEMO_BANNERS,
  DEFAULT_DEMO_NOTICES,
  DEFAULT_DEMO_STUDENTS_PUBLIC,
  DEFAULT_DEMO_TEACHERS_PUBLIC,
  DEFAULT_SCHOOL_SETTINGS,
  seedSampleSchoolData,
} from './lib/defaultSchoolData';
import {
  cacheCoreSchoolData,
  clearSyncedOperations,
  clearSyncedUploads,
  getCachedSnapshot,
  listPendingOperations,
  listPendingUploads,
  updateOperationStatus,
  updateUploadStatus,
  type OfflineEntityType,
  type PendingOperation,
  type PendingUploadItem,
} from './lib/offlineSync';
import { getDefaultTabForUser, hasPermission } from './lib/permissions';
import {
  buildFirestoreSchoolSummaryPayload,
  computeSchoolSummary,
  isRealFacultyOrStaff,
  resolveUnifiedSchoolSummary,
  summaryCountsSignature,
} from './lib/schoolSummary';
import { useT } from './i18n/translations';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PublicPortal } from './components/PublicPortal';
import { WorkspaceShell, type WorkspaceTab } from './components/WorkspaceShell';
import { DashboardView } from './components/views/DashboardView';
import { StudentsView } from './components/views/StudentsView';
import { TeachersView } from './components/views/TeachersView';
import { DailyEvaluationView } from './components/views/DailyEvaluationView';
import { QrScannerView } from './components/views/QrScannerView';
import { ExamsResultsView } from './components/views/ExamsResultsView';
import { FinanceView } from './components/views/FinanceView';
import { NoticesBannersView } from './components/views/NoticesBannersView';
import { SettingsAndLogsView } from './components/views/SettingsAndLogsView';
import { PersonalPortalView } from './components/views/PersonalPortalView';
import { LibraryView } from './components/views/LibraryView';
import {
  type AttendanceEvent,
  type AuditLog,
  type DailyEvaluation,
  type ExamMark,
  type FinanceLedgerEntry,
  type GuardianMessengerRecord,
  type HomeBanner,
  type Language,
  type LibraryBook,
  type MessengerLogItem,
  type MessengerSettingsDoc,
  type Notice,
  type NotificationQueueItem,
  type QrToken,
  type ScannerDevice,
  type SchoolMessage,
  type SchoolSettings,
  type SchoolSummary,
  type StudentFee,
  type StudentPrivateRecord,
  type StudentPublicProfile,
  type TeacherPrivateRecord,
  type TeacherPublicProfile,
  type UserAccount,
} from './types/school';

const OFFLINE_ENTITY_COLLECTION: Record<OfflineEntityType, string> = {
  attendance: 'attendance_events',
  evaluation: 'daily_evaluations',
  student: 'students',
  teacher: 'teachers',
  fee: 'student_fees',
  exam_mark: 'exam_marks',
  notice: 'notices',
  banner: 'home_banners',
};

function replaceOfflineQueuedUrls<T>(value: T, urlMap: Map<string, string>): T {
  if (typeof value === 'string') {
    if (value.startsWith('offline-queued://')) {
      return (urlMap.get(value) ?? value) as unknown as T;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => replaceOfflineQueuedUrls(item, urlMap)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = replaceOfflineQueuedUrls(v, urlMap);
      }
    }
    return out as T;
  }
  return value;
}

function SchoolAppContent() {
  const [lang, setLang] = useState<Language>('bn');
  const [darkMode, setDarkMode] = useState(false);
  const [mode, setMode] = useState<'public' | 'workspace'>('public');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('dashboard');
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [authBannerMsg, setAuthBannerMsg] = useState<string | null>(null);

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [userAccount, setUserAccount] = useState<UserAccount | null>(null);
  const PORTAL_SESSION_STORAGE_KEY = 'bmar_portal_session_v1';
  const [portalSession, setPortalSession] = useState<{
    token: string;
    user: UserAccount;
  } | null>(() => {
    try {
      const raw = window.localStorage.getItem('bmar_portal_session_v1');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { token?: string; user?: UserAccount };
      if (parsed?.token && parsed?.user?.uid) {
        return { token: parsed.token, user: parsed.user };
      }
    } catch {
      // Ignore storage error
    }
    return null;
  });

  const [settings, setSettings] = useState<SchoolSettings>(DEFAULT_SCHOOL_SETTINGS);
  const [banners, setBanners] = useState<HomeBanner[]>(
    isFirebaseConfigured ? [] : DEFAULT_DEMO_BANNERS
  );
  const [notices, setNotices] = useState<Notice[]>(
    isFirebaseConfigured ? [] : DEFAULT_DEMO_NOTICES
  );
  const [studentsPublic, setStudentsPublic] = useState<StudentPublicProfile[]>(
    isFirebaseConfigured ? [] : DEFAULT_DEMO_STUDENTS_PUBLIC
  );
  const [teachersPublic, setTeachersPublic] = useState<TeacherPublicProfile[]>(
    isFirebaseConfigured ? [] : DEFAULT_DEMO_TEACHERS_PUBLIC
  );
  const [firestoreSummary, setFirestoreSummary] = useState<SchoolSummary | null>(null);
  const [portalSummary, setPortalSummary] = useState<SchoolSummary | null>(null);

  // Authenticated collections
  const [students, setStudents] = useState<StudentPrivateRecord[]>([]);
  const [teachers, setTeachers] = useState<TeacherPrivateRecord[]>([]);
  const [peerTeachers, setPeerTeachers] = useState<TeacherPrivateRecord[]>([]);
  const [qrTokens, setQrTokens] = useState<QrToken[]>([]);
  const [scanners, setScanners] = useState<ScannerDevice[]>([]);
  const [attendance, setAttendance] = useState<AttendanceEvent[]>([]);
  const [evaluations, setEvaluations] = useState<DailyEvaluation[]>([]);
  const [examMarks, setExamMarks] = useState<ExamMark[]>([]);
  const [fees, setFees] = useState<StudentFee[]>([]);
  const [ledger, setLedger] = useState<FinanceLedgerEntry[]>([]);
  const [notifications, setNotifications] = useState<NotificationQueueItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [usersList, setUsersList] = useState<UserAccount[]>([]);
  const [messages, setMessages] = useState<SchoolMessage[]>([]);
  const [libraryBooks, setLibraryBooks] = useState<LibraryBook[]>([]);
  const [publicLibraryBooks, setPublicLibraryBooks] = useState<LibraryBook[]>([]);
  const [guardianMessengerRecords, setGuardianMessengerRecords] = useState<GuardianMessengerRecord[]>([]);
  const [messengerLogs, setMessengerLogs] = useState<MessengerLogItem[]>([]);
  const [messengerSettings, setMessengerSettings] = useState<MessengerSettingsDoc | null>(null);

  const [evalContext, setEvalContext] = useState<{
    subject?: string;
    className?: string;
    section?: string;
    date?: string;
    fromProfile?: boolean;
  }>({});

  const [pendingOps, setPendingOps] = useState<PendingOperation[]>([]);
  const [pendingUploads, setPendingUploads] = useState<PendingUploadItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [serverCapabilities, setServerCapabilities] = useState<{
    cloudinarySignedReady: boolean;
    cloudinaryUnsignedReady?: boolean;
    cloudinaryStatus?: 'connected' | 'not_configured' | 'configuration_error';
    whatsappReady: boolean;
    messengerReady?: boolean;
    pushReady?: boolean;
    vapidPublicKey?: string;
    firebasePushConfig?: SchoolSettings['pushConfig'];
    firebaseConfigured?: boolean;
    firebaseSource?: 'ui_override' | 'env' | 'setup_required';
    kvBound?: boolean;
    superAdminConfigured?: boolean;
    envSources?: {
      firebase?: boolean;
      cloudinary?: boolean;
      push?: boolean;
      whatsapp?: boolean;
      messenger?: boolean;
    };
  }>({
    cloudinarySignedReady: false,
    cloudinaryUnsignedReady: false,
    cloudinaryStatus: 'not_configured',
    whatsappReady: false,
    messengerReady: false,
    pushReady: false,
    vapidPublicKey: '',
    firebaseConfigured: isFirebaseConfigured,
    superAdminConfigured: true,
  });
  const [showPushPrompt, setShowPushPrompt] = useState(false);
  const [pushPromptBusy, setPushPromptBusy] = useState(false);
  const pushAutoRegisteredUidRef = useRef<string | null>(null);

  const t = useT(lang);
  const activeUser = portalSession?.user || userAccount;
  const isCredentialSession = Boolean(portalSession);

  const historyReadyRef = useRef(false);
  const skipHistoryPushRef = useRef(false);
  const hasUserRef = useRef(false);
  hasUserRef.current = Boolean(activeUser);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const serverPrimarySuperAdminRef = useRef(false);
  const superAdminConfiguredRef = useRef(true);

  useEffect(() => {
    document.title = 'School Management System';
  }, []);

  // Mobile & browser Back button navigation support
  useEffect(() => {
    const initialState = window.history.state as {
      portalView?: 'public' | 'workspace';
      activeTab?: WorkspaceTab;
    } | null;
    if (!initialState || !initialState.portalView) {
      window.history.replaceState(
        { portalView: 'public', activeTab: 'dashboard' },
        '',
        window.location.href
      );
    }
    historyReadyRef.current = true;

    const handlePopState = (event: PopStateEvent) => {
      const st = event.state as {
        portalView?: 'public' | 'workspace';
        activeTab?: WorkspaceTab;
      } | null;
      skipHistoryPushRef.current = true;
      if (st?.portalView === 'workspace' && hasUserRef.current) {
        setMode('workspace');
        if (st.activeTab) {
          setActiveTab(st.activeTab);
        }
      } else {
        setMode('public');
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (!historyReadyRef.current) return;
    if (skipHistoryPushRef.current) {
      skipHistoryPushRef.current = false;
      return;
    }
    const effectiveMode: 'public' | 'workspace' =
      mode === 'workspace' && activeUser ? 'workspace' : 'public';
    const current = window.history.state as {
      portalView?: 'public' | 'workspace';
      activeTab?: WorkspaceTab;
    } | null;
    if (
      current?.portalView === effectiveMode &&
      (effectiveMode === 'public' || current?.activeTab === activeTab)
    ) {
      return;
    }
    window.history.pushState(
      { portalView: effectiveMode, activeTab },
      '',
      window.location.pathname + window.location
