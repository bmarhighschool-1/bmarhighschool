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
  getActiveBearerToken,
  registerPushForActiveUser,
  unregisterPushTokenOnLogout,
} from './lib/notifications';
import {
  normalizeVolumePercent,
  playMessengerSound,
  shouldPlaySoundForEvent,
  unlockMessengerAudio,
} from './lib/messengerSound';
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
  listPendingMessengerMessages,
  listPendingOperations,
  listPendingUploads,
  loadMessengerCache,
  readMessengerSyncCursor,
  removePendingMessengerMessage,
  saveMessengerCache,
  updateOperationStatus,
  updatePendingMessengerMessageStatus,
  updateUploadStatus,
  writeMessengerSyncCursor,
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
import {
  DatabaseManagementView,
  type DatabaseManagementSection,
} from './components/views/DatabaseManagementView';
import { PersonalPortalView } from './components/views/PersonalPortalView';
import { LibraryView } from './components/views/LibraryView';
import { CentralMessenger } from './components/CentralMessenger';
import { OfficialAnnouncementPopup } from './components/OfficialAnnouncementPopup';
import {
  type AttendanceEvent,
  type AuditLog,
  type CentralMessengerBootstrapResponse,
  type DailyEvaluation,
  type ExamMark,
  type FinanceLedgerEntry,
  type GuardianMessengerRecord,
  type HomeBanner,
  type Language,
  type LibraryBook,
  type MessengerCategory,
  type MessengerDeltaSyncResponse,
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
  ledger: 'finance_ledger',
  library: 'library_books',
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
  const [databaseSection, setDatabaseSection] = useState<DatabaseManagementSection>('backup');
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

  const [messengerOpen, setMessengerOpen] = useState(false);
  const [messengerLoading, setMessengerLoading] = useState(false);
  const [messengerBootstrap, setMessengerBootstrap] =
    useState<CentralMessengerBootstrapResponse | null>(null);
  const [messengerInitialCategory, setMessengerInitialCategory] =
    useState<MessengerCategory>('all');
  const [messengerInitialConversationId, setMessengerInitialConversationId] = useState('');
  const seenNotificationIdsRef = useRef<Set<string> | null>(null);
  const messengerSignatureRef = useRef<string>('');
  const messengerSyncCursorRef = useRef<string>('');
  const messengerBootstrapLoadedRef = useRef<boolean>(false);
  const lastAuthUidRef = useRef<string | null>(null);
  const messengerChannelRef = useRef<BroadcastChannel | null>(null);

  const t = useT(lang);
  const activeUser = portalSession?.user || userAccount;
  const isCredentialSession = Boolean(portalSession);
  const activeUserRef = useRef(activeUser);
  activeUserRef.current = activeUser;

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

  const hasActiveUser = Boolean(activeUser);

  useEffect(() => {
    if (!historyReadyRef.current) return;
    if (skipHistoryPushRef.current) {
      skipHistoryPushRef.current = false;
      return;
    }
    const effectiveMode: 'public' | 'workspace' =
      mode === 'workspace' && hasActiveUser ? 'workspace' : 'public';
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
      window.location.pathname + window.location.search
    );
  }, [mode, activeTab, hasActiveUser]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  // Network online/offline listeners + IndexedDB initial hydration
  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    void (async () => {
      const [
        cSettings,
        cBanners,
        cNotices,
        cStuPub,
        cTchPub,
        cSummary,
        cStuPriv,
        cTchPriv,
        cAtt,
        cEval,
        cMarks,
        cFees,
        cPending,
        cUploads,
      ] = await Promise.all([
        getCachedSnapshot<SchoolSettings>('settings'),
        getCachedSnapshot<HomeBanner[]>('banners'),
        getCachedSnapshot<Notice[]>('notices'),
        getCachedSnapshot<StudentPublicProfile[]>('studentsPublic'),
        getCachedSnapshot<TeacherPublicProfile[]>('teachersPublic'),
        getCachedSnapshot<SchoolSummary>('schoolSummary'),
        getCachedSnapshot<StudentPrivateRecord[]>('studentsPrivate'),
        getCachedSnapshot<TeacherPrivateRecord[]>('teachersPrivate'),
        getCachedSnapshot<AttendanceEvent[]>('attendance'),
        getCachedSnapshot<DailyEvaluation[]>('evaluations'),
        getCachedSnapshot<ExamMark[]>('examMarks'),
        getCachedSnapshot<StudentFee[]>('fees'),
        listPendingOperations(),
        listPendingUploads(),
      ]);
      if (cSettings) setSettings(cSettings);
      if (cBanners) setBanners(cBanners);
      if (cNotices) setNotices(cNotices);
      if (cStuPub) setStudentsPublic(cStuPub);
      if (cTchPub) setTeachersPublic(cTchPub);
      if (cSummary) setFirestoreSummary(cSummary);
      if (cStuPriv) setStudents(cStuPriv);
      if (cTchPriv) setTeachers(cTchPriv);
      if (cAtt) setAttendance(cAtt);
      if (cEval) setEvaluations(cEval);
      if (cMarks) setExamMarks(cMarks);
      if (cFees) setFees(cFees);
      setPendingOps(cPending.filter((o) => o.status !== 'Synced'));
      setPendingUploads(cUploads.filter((u) => u.status !== 'Synced'));
    })();

    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) {
          setServerCapabilities({
            cloudinarySignedReady: Boolean(data.cloudinarySignedReady),
            cloudinaryUnsignedReady: Boolean(data.cloudinaryUnsignedReady),
            cloudinaryStatus: data.cloudinaryStatus || 'not_configured',
            whatsappReady: Boolean(data.whatsappReady),
            messengerReady: Boolean(data.messengerReady),
            pushReady: Boolean(data.pushReady),
            vapidPublicKey: typeof data.vapidPublicKey === 'string' ? data.vapidPublicKey : '',
            firebasePushConfig: data.firebasePushConfig || undefined,
            firebaseConfigured:
              typeof data.firebaseConfigured === 'boolean'
                ? data.firebaseConfigured
                : isFirebaseConfigured,
            firebaseSource: data.firebaseSource || undefined,
            kvBound: Boolean(data.kvBound),
            superAdminConfigured:
              typeof data.superAdminConfigured === 'boolean'
                ? data.superAdminConfigured
                : true,
            envSources: data.envSources || undefined,
          });
        }
      })
      .catch(() => {
        // offline
      });

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const refreshPending = useCallback(async () => {
    const [ops, uploads] = await Promise.all([listPendingOperations(), listPendingUploads()]);
    setPendingOps(ops.filter((o) => o.status !== 'Synced'));
    setPendingUploads(uploads.filter((u) => u.status !== 'Synced'));
  }, []);

  const getCentralAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const bearer = await getActiveBearerToken(portalSession?.token || null);
    return bearer ? { Authorization: `Bearer ${bearer}` } : {};
  }, [portalSession?.token]);
  const getCentralAuthHeadersRef = useRef(getCentralAuthHeaders);
  getCentralAuthHeadersRef.current = getCentralAuthHeaders;

  const triggerSoundForNewNotifications = useCallback(
    (
      incoming: CentralMessengerBootstrapResponse['userNotifications'],
      pref: CentralMessengerBootstrapResponse['notificationPreference'] | undefined,
      mutes: CentralMessengerBootstrapResponse['muteSettings'] | undefined
    ) => {
      if (!incoming) return;
      if (seenNotificationIdsRef.current === null) {
        seenNotificationIdsRef.current = new Set(incoming.map((n) => n.id));
        return;
      }
      const newlyArrived = incoming.filter(
        (n) => !n.read && !seenNotificationIdsRef.current!.has(n.id)
      );
      incoming.forEach((n) => seenNotificationIdsRef.current!.add(n.id));
      if (newlyArrived.length > 0) {
        const newest = newlyArrived[0];
        if (
          shouldPlaySoundForEvent({
            prefs: pref,
            muteSettings: mutes,
            category: newest.category as MessengerCategory,
            conversationId: newest.conversationId,
            senderUid: undefined,
          })
        ) {
          const preset = pref?.soundPreset || pref?.selectedPreset || 'default_chime';
          const vol = normalizeVolumePercent(pref?.volume, 75);
          void playMessengerSound(preset, vol);
        }
      }
    },
    []
  );

  const fetchCentralBootstrap = useCallback(
    async (silent = false) => {
      const currentActiveUser = activeUserRef.current;
      if (!currentActiveUser) {
        messengerSignatureRef.current = '';
        messengerSyncCursorRef.current = '';
        messengerBootstrapLoadedRef.current = false;
        setMessengerBootstrap(null);
        return;
      }
      if (!navigator.onLine) {
        const cached = await loadMessengerCache<CentralMessengerBootstrapResponse>(currentActiveUser.uid);
        if (cached) {
          messengerBootstrapLoadedRef.current = true;
          setMessengerBootstrap(cached);
        }
        return;
      }
      const headers = await getCentralAuthHeadersRef.current();
      if (!headers.Authorization) return;
      if (!silent) setMessengerLoading(true);
      try {
        const resp = await fetch('/api/central-messenger/bootstrap', { headers });
        if (!resp.ok) return;
        const data = (await resp.json()) as CentralMessengerBootstrapResponse;
        if (!data.ok) return;

        messengerBootstrapLoadedRef.current = true;
        if (data.syncedAt) {
          messengerSyncCursorRef.current = data.syncedAt;
          writeMessengerSyncCursor(currentActiveUser.uid, data.syncedAt);
        }

        const convs = data.conversations || [];
        const msgs = data.messages || [];
        const notifs = data.userNotifications || [];
        const bcasts = data.classBroadcasts || [];
        const blocked = data.blockedUsers || [];
        const mutes = data.muteSettings || [];
        const dir = data.directory || [];
        const pref = data.notificationPreference;
        const latestMsgId = msgs.length > 0 ? msgs[msgs.length - 1]?.id || '' : '';
        const latestConvAt = convs.reduce(
          (acc, c) => (c.lastMessageAt && c.lastMessageAt > acc ? c.lastMessageAt : acc),
          ''
        );
        const unreadNotifCount = notifs.filter((n) => !n.read).length;
        const unreadConvTotal = convs.reduce(
          (sum, c) => sum + Number(c.unreadByUid?.[currentActiveUser.uid] || 0),
          0
        );
        const sig = [
          data.unreadCount || 0,
          convs.length,
          latestConvAt,
          unreadConvTotal,
          msgs.length,
          latestMsgId,
          notifs.length,
          unreadNotifCount,
          bcasts.length,
          blocked.filter((b) => b.active !== false).length,
          mutes.length,
          dir.length,
          pref?.updatedAt || '',
          pref?.soundEnabled !== false ? '1' : '0',
          pref?.soundPreset || pref?.selectedPreset || '',
          pref?.volume ?? '',
          pref?.muteAll ? '1' : '0',
          (pref?.mutedCategories || []).join(','),
          pref?.themeMode || '',
          pref?.themeColor || '',
          pref?.enterToSend ? '1' : '0',
          pref?.fontSize || '',
          pref?.showPopups !== false ? '1' : '0',
        ].join('|');

        if (sig !== messengerSignatureRef.current) {
          messengerSignatureRef.current = sig;
          setMessengerBootstrap(data);
          void saveMessengerCache(currentActiveUser.uid, data);
        }

        triggerSoundForNewNotifications(notifs, data.notificationPreference, data.muteSettings);
      } catch {
        if (!silent) {
          const cached = await loadMessengerCache<CentralMessengerBootstrapResponse>(currentActiveUser.uid);
          if (cached) setMessengerBootstrap(cached);
        }
      } finally {
        if (!silent) setMessengerLoading(false);
      }
    },
    [triggerSoundForNewNotifications]
  );

  const fetchCentralDeltaSync = useCallback(async () => {
    const currentActiveUser = activeUserRef.current;
    if (!currentActiveUser || !navigator.onLine) return;
    if (!messengerBootstrapLoadedRef.current) {
      await fetchCentralBootstrap(true);
      return;
    }
    const headers = await getCentralAuthHeadersRef.current();
    if (!headers.Authorization) return;
    const since =
      messengerSyncCursorRef.current || readMessengerSyncCursor(currentActiveUser.uid) || '';
    if (!since) {
      await fetchCentralBootstrap(true);
      return;
    }
    try {
      const resp = await fetch(
        `/api/central-messenger/sync?since=${encodeURIComponent(since)}`,
        { headers }
      );
      if (!resp.ok) return;
      const delta = (await resp.json()) as MessengerDeltaSyncResponse;
      if (!delta?.ok) return;

      if (delta.syncTimestamp) {
        messengerSyncCursorRef.current = delta.syncTimestamp;
        writeMessengerSyncCursor(currentActiveUser.uid, delta.syncTimestamp);
      }

      const hasChanges =
        (delta.conversations?.length || 0) > 0 ||
        (delta.messages?.length || 0) > 0 ||
        (delta.groupMembers?.length || 0) > 0 ||
        (delta.notifications?.length || 0) > 0 ||
        Boolean(delta.blockedUsers) ||
        Boolean(delta.preferences);

      if (!hasChanges) return;

      let latestPref: CentralMessengerBootstrapResponse['notificationPreference'] | undefined;
      let latestMutes: CentralMessengerBootstrapResponse['muteSettings'] | undefined;
      let hasNewIncomingChatMessage = false;

      const actorAliases = [currentActiveUser.uid];
      if (currentActiveUser.role === 'school_admin' || currentActiveUser.role === 'super_admin') {
        actorAliases.push('school_admin_desk');
      } else if (currentActiveUser.role === 'head_teacher') {
        actorAliases.push('head_teacher_desk');
      }
      const aliasSet = new Set(actorAliases);

      setMessengerBootstrap((prev) => {
        if (!prev) return prev;
        const convMap = new Map(prev.conversations.map((c) => [c.id, c]));
        for (const c of delta.conversations || []) {
          convMap.set(c.id, c);
        }
        const mergedConvs = Array.from(convMap.values()).sort((a, b) =>
          String(b.updatedAt || b.lastMessageAt || '').localeCompare(
            String(a.updatedAt || a.lastMessageAt || '')
          )
        );

        const prevMsgIds = new Set(prev.messages.map((m) => m.id));
        const msgMap = new Map(prev.messages.map((m) => [m.id, m]));
        for (const m of delta.messages || []) {
          if (!prevMsgIds.has(m.id) && !aliasSet.has(m.senderUid) && !m.read) {
            hasNewIncomingChatMessage = true;
          }
          msgMap.set(m.id, m);
        }
        const mergedMsgs = Array.from(msgMap.values()).sort((a, b) =>
          String(a.eventTime || a.createdAt || '').localeCompare(
            String(b.eventTime || b.createdAt || '')
          )
        );

        const nextGroupMembers = (() => {
          if (!delta.groupMembers) return prev.groupMembers;
          const touchedGroupIds = new Set(
            (delta.conversations || [])
              .filter((c) => c.type === 'group')
              .map((c) => c.id)
          );
          const kept = (prev.groupMembers || []).filter(
            (gm) => !touchedGroupIds.has(String(gm.conversationId || gm.groupId || ''))
          );
          const gmMap = new Map(kept.map((gm) => [gm.id, gm]));
          for (const gm of delta.groupMembers) gmMap.set(gm.id, gm);
          return Array.from(gmMap.values());
        })();

        const notifMap = new Map(prev.userNotifications.map((n) => [n.id, n]));
        for (const n of delta.notifications || []) {
          notifMap.set(n.id, n);
        }
        const mergedNotifs = Array.from(notifMap.values()).sort((a, b) =>
          String(b.serverSyncTime || b.createdAt || '').localeCompare(
            String(a.serverSyncTime || a.createdAt || '')
          )
        );

        const nextPref = delta.preferences || prev.notificationPreference;
        const nextBlocked = delta.blockedUsers ?? prev.blockedUsers;

        const catUnread: Record<string, number> = {};
        let totalUnread = 0;
        for (const c of mergedConvs) {
          const uMap = c.unreadByUid || {};
          const cUnread = actorAliases.reduce((s, a) => s + Number(uMap[a] || 0), 0);
          if (cUnread > 0) {
            const cat =
              c.type === 'group'
                ? 'group'
                : c.type === 'class_broadcast'
                  ? 'class_broadcast'
                  : 'personal';
            catUnread[cat] = (catUnread[cat] || 0) + cUnread;
            totalUnread += cUnread;
          }
        }
        for (const n of mergedNotifs) {
          if (!n.read) {
            const cat = n.category || 'system';
            catUnread[cat] = (catUnread[cat] || 0) + 1;
            totalUnread += 1;
          }
        }

        latestPref = nextPref;
        latestMutes = prev.muteSettings;

        const next: CentralMessengerBootstrapResponse = {
          ...prev,
          conversations: mergedConvs,
          messages: mergedMsgs,
          groupMembers: nextGroupMembers,
          userNotifications: mergedNotifs,
          blockedUsers: nextBlocked,
          notificationPreference: nextPref,
          unreadCount: totalUnread,
          categoryUnreadCounts: catUnread,
          syncedAt: delta.syncTimestamp || prev.syncedAt,
        };
        void saveMessengerCache(currentActiveUser.uid, next);
        return next;
      });

      if ((delta.notifications?.length || 0) > 0) {
        triggerSoundForNewNotifications(delta.notifications, latestPref, latestMutes);
      } else if (hasNewIncomingChatMessage && delta.messages && delta.messages.length > 0) {
        const latestMsg = delta.messages[delta.messages.length - 1];
        if (
          shouldPlaySoundForEvent({
            prefs: latestPref,
            muteSettings: latestMutes,
            category: (latestMsg.conversationType === 'group' ? 'group' : 'personal') as MessengerCategory,
            conversationId: latestMsg.conversationId,
            senderUid: latestMsg.senderUid,
          })
        ) {
          const preset = latestPref?.soundPreset || latestPref?.selectedPreset || 'default_chime';
          const vol = normalizeVolumePercent(latestPref?.volume, 75);
          void playMessengerSound(preset, vol);
        }
      }
    } catch {
      // ignore transient delta sync failure; next poll or online event recovers
    }
  }, [fetchCentralBootstrap, triggerSoundForNewNotifications]);

  const refreshMessenger = useCallback(
    async (silent = false, full = false) => {
      if (full || !silent || !messengerBootstrapLoadedRef.current) {
        await fetchCentralBootstrap(silent);
      } else {
        await fetchCentralDeltaSync();
      }
    },
    [fetchCentralBootstrap, fetchCentralDeltaSync]
  );

  const flushOfflineMessengerQueue = useCallback(async () => {
    const currentActiveUser = activeUserRef.current;
    if (!navigator.onLine || !currentActiveUser) return;
    const allQueued = await listPendingMessengerMessages();
    const pendingMsgs = allQueued.filter((m) => m.status === 'Pending' || m.status === 'Syncing');
    if (pendingMsgs.length === 0) return;
    const headers = await getCentralAuthHeadersRef.current();
    if (!headers.Authorization) return;
    for (const item of pendingMsgs) {
      try {
        const p = item.payload || {};
        const resp = await fetch('/api/central-messenger/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({
            kind: item.conversationType,
            conversationId: item.conversationId,
            text: item.text,
            clientMessageId: item.clientMessageId,
            clientCreatedAt: item.clientCreatedAt,
            className: p.className,
            section: p.section,
            includeParents: p.includeParents,
          }),
        });
        if (resp.ok) {
          await removePendingMessengerMessage(item.clientMessageId);
        } else {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          await updatePendingMessengerMessageStatus(
            item.clientMessageId,
            'Failed',
            errJson.error || `Error ${resp.status}`
          );
        }
      } catch {
        await updatePendingMessengerMessageStatus(
          item.clientMessageId,
          'Failed',
          'Network error — tap Retry'
        );
      }
    }
    await refreshMessenger(true, false);
  }, [refreshMessenger]);

  // Bootstrap Central Messenger, silent background delta sync & listen for Service Worker deep-links
  useEffect(() => {
    seenNotificationIdsRef.current = null;
    messengerSignatureRef.current = '';
    messengerSyncCursorRef.current = '';
    messengerBootstrapLoadedRef.current = false;
    if (!activeUser?.uid) {
      setMessengerBootstrap(null);
      return;
    }
    void fetchCentralBootstrap(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void refreshMessenger(true, false);
      }
    }, 8_000);

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void refreshMessenger(true, false);
      }
    };
    const onNetworkOnline = () => {
      void flushOfflineMessengerQueue();
      void refreshMessenger(true, false);
    };

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('school_messenger_sync');
        messengerChannelRef.current = bc;
        bc.onmessage = (ev) => {
          if (ev.data?.type === 'MESSENGER_UPDATED') {
            void refreshMessenger(true, false);
          }
        };
      }
    } catch {
      // ignore BroadcastChannel unsupported
    }

    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);
    window.addEventListener('online', onNetworkOnline);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
      window.removeEventListener('online', onNetworkOnline);
      if (bc) {
        bc.close();
        if (messengerChannelRef.current === bc) {
          messengerChannelRef.current = null;
        }
      }
    };
  }, [activeUser?.uid, fetchCentralBootstrap, refreshMessenger, flushOfflineMessengerQueue]);

  useEffect(() => {
    const applyDeepLink = (params: {
      openMessenger?: boolean;
      conversationId?: string;
      category?: string;
    }) => {
      if (!activeUserRef.current) return;
      if (params.openMessenger || params.conversationId || params.category) {
        if (params.category) {
          setMessengerInitialCategory(params.category as MessengerCategory);
        }
        if (params.conversationId) {
          setMessengerInitialConversationId(params.conversationId);
        }
        setMessengerOpen(true);
      }
    };

    try {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('openMessenger') === '1' || sp.get('conversationId') || sp.get('category')) {
        applyDeepLink({
          openMessenger: sp.get('openMessenger') === '1',
          conversationId: sp.get('conversationId') || '',
          category: sp.get('category') || 'all',
        });
      }
    } catch {
      // ignore
    }

    const onSwMessage = (ev: MessageEvent) => {
      const d = ev.data as {
        type?: string;
        conversationId?: string;
        category?: string;
      } | null;
      if (d?.type === 'MESSENGER_DEEP_LINK') {
        applyDeepLink({
          openMessenger: true,
          conversationId: d.conversationId || '',
          category: d.category || 'all',
        });
        void fetchCentralBootstrap(true);
      }
    };

    navigator.serviceWorker?.addEventListener?.('message', onSwMessage);
    const unlockOnce = () => unlockMessengerAudio();
    window.addEventListener('pointerdown', unlockOnce, { once: true });
    return () => {
      navigator.serviceWorker?.removeEventListener?.('message', onSwMessage);
      window.removeEventListener('pointerdown', unlockOnce);
    };
  }, [activeUser?.uid, fetchCentralBootstrap]);

  const handleSyncNow = useCallback(async () => {
    if (!navigator.onLine || !activeUser) return;

    await flushOfflineMessengerQueue();

    if (portalSession?.token) {
      const ops = await listPendingOperations();
      const portalAttendanceOps = ops.filter(
        (o) =>
          (o.status === 'Pending' || o.status === 'Failed') &&
          o.type === 'attendance' &&
          o.payload?._portalRawToken
      );
      if (portalAttendanceOps.length > 0) {
        setSyncing(true);
        try {
          for (const op of portalAttendanceOps) {
            await updateOperationStatus(op.operationId, 'Syncing');
            try {
              const p = op.payload || {};
              const resp = await fetch('/api/portal/qr-scan', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${portalSession.token}`,
                },
                body: JSON.stringify({
                  rawToken: p._portalRawToken,
                  scanMode: p._portalScanMode || p.eventType || 'Entry',
                  eventId: op.operationId,
                  eventTime: p.eventTime || op.createdAtIso,
                  deviceId: p.deviceId || 'offline_device',
                  deviceName: p.deviceName || 'Offline Scanner',
                  isLate: Boolean(p.isLate),
                  isEarlyExit: Boolean(p.isEarlyExit),
                  sendWhatsapp: true,
                  sendAlerts: true,
                  whatsappMessage: (p._gateAlertMeta as { messageBn?: string } | undefined)?.messageBn,
                  messageEn: (p._gateAlertMeta as { messageEn?: string } | undefined)?.messageEn,
                }),
              });
              if (resp.ok || resp.status === 409) {
                await updateOperationStatus(op.operationId, 'Synced', undefined);
              } else {
                await updateOperationStatus(op.operationId, 'Failed', `HTTP ${resp.status}`);
              }
            } catch (err) {
              await updateOperationStatus(
                op.operationId,
                'Failed',
                err instanceof Error ? err.message : 'Sync failed'
              );
            }
          }
          await clearSyncedOperations();
          await refreshPending();
          await fetchCentralBootstrap();
        } finally {
          setSyncing(false);
        }
      }
      return;
    }

    if (!firebaseUser || !isFirebaseConfigured || !db) return;

    const [uploads, ops] = await Promise.all([listPendingUploads(), listPendingOperations()]);
    const uploadsToSync = uploads.filter((u) => u.status === 'Pending' || u.status === 'Failed');
    const opsToSync = ops.filter((o) => o.status === 'Pending' || o.status === 'Failed');

    if (uploadsToSync.length === 0 && opsToSync.length === 0) return;

    setSyncing(true);
    const uploadedUrlMap = new Map<string, string>();

    try {
      // ১. আগে pending_uploads (ছবি/PDF) Cloudinary-তে আপলোড করা
      for (const item of uploads) {
        if (item.status === 'Synced' && item.secureUrl) {
          uploadedUrlMap.set(`offline-queued://${item.uploadId}`, item.secureUrl);
        }
      }

      for (const item of uploadsToSync) {
        await updateUploadStatus(item.uploadId, 'Syncing');
        try {
          const fileObj = new File([item.blob], item.fileName || 'offline-file', {
            type:
              item.mimeType ||
              item.blob.type ||
              (item.resourceType === 'raw' ? 'application/pdf' : 'image/jpeg'),
          });

          const folder = (item.folder || 'school/students') as CloudinaryFolder;
          const uploadRes =
            item.resourceType === 'raw'
              ? await uploadPdfToCloudinary({
                  file: fileObj,
                  folder,
                  cloudName: settingsRef.current.cloudinaryCloudName,
                  uploadPreset: settingsRef.current.cloudinaryUploadPreset,
                })
              : await uploadToCloudinary({
                  file: fileObj,
                  folder,
                  cloudName: settingsRef.current.cloudinaryCloudName,
                  uploadPreset: settingsRef.current.cloudinaryUploadPreset,
                });

          uploadedUrlMap.set(`offline-queued://${item.uploadId}`, uploadRes.secureUrl);
          await updateUploadStatus(item.uploadId, 'Synced', {
            secureUrl: uploadRes.secureUrl,
            publicId: uploadRes.publicId,
            errorMessage: undefined,
          });
        } catch (err) {
          await updateUploadStatus(
            item.uploadId,
            'Failed',
            {
              errorMessage: err instanceof Error ? err.message : 'Upload failed',
            }
          );
        }
      }

      // ২. এরপর সকল মডিউলের pending_ops Firestore-এ সিঙ্ক করা
      for (const op of opsToSync) {
        await updateOperationStatus(op.operationId, 'Syncing');
        try {
          const batch = writeBatch(db);
          const now = serverTimestamp();
          const resolvedPayload = replaceOfflineQueuedUrls(op.payload || {}, uploadedUrlMap);
          const resolvedSecondary = op.secondaryWrites
            ? replaceOfflineQueuedUrls(op.secondaryWrites, uploadedUrlMap)
            : undefined;

          const gateAlertMeta = resolvedPayload._gateAlertMeta as
            | {
                messageType: string;
                studentId: string;
                studentNameBn: string;
                studentNameEn: string;
                scanMode: string;
                eventId: string;
                eventTime: string;
                messageBn: string;
                messageEn: string;
                recipientName: string;
                ownerUid: string;
                parentUid: string;
                guardianOptIn: boolean;
              }
            | null
            | undefined;

          const cleanBase: Record<string, unknown> = { ...resolvedPayload };
          delete cleanBase.id;
          delete cleanBase.createdAt;
          delete cleanBase.updatedAt;
          delete cleanBase._gateAlertMeta;
          delete cleanBase._portalRawToken;
          delete cleanBase._portalScanMode;
          delete cleanBase.eventTime;

          const collectionName = OFFLINE_ENTITY_COLLECTION[op.type];
          const primaryRef = doc(db, collectionName, op.docId);

          if (op.action === 'delete') {
            batch.delete(primaryRef);
          } else if (op.type === 'attendance') {
            batch.set(primaryRef, {
              ...cleanBase,
              createdAt: now,
            });
          } else if (op.type === 'evaluation') {
            batch.set(primaryRef, {
              ...cleanBase,
              createdAt: now,
              updatedAt: now,
            });
          } else {
            const existingSnap = await getDoc(primaryRef).catch(() => null);
            const dataToWrite: Record<string, unknown> = { ...cleanBase };
            if (existingSnap && existingSnap.exists()) {
              const ex = existingSnap.data();
              dataToWrite.createdAt = ex.createdAt || now;
            } else {
              dataToWrite.createdAt = now;
            }
            dataToWrite.updatedAt = now;
            batch.set(primaryRef, dataToWrite, { merge: true });
          }

          if (Array.isArray(resolvedSecondary)) {
            for (const sec of resolvedSecondary) {
              if (!sec?.collection || !sec?.docId) continue;
              const secRef = doc(db, sec.collection, sec.docId);
              if (sec.deleteDoc) {
                batch.delete(secRef);
              } else {
                batch.set(
                  secRef,
                  {
                    ...(sec.data || {}),
                    updatedAt: now,
                  },
                  { merge: true }
                );
              }
            }
          }

          await batch.commit();
          await updateOperationStatus(op.operationId, 'Synced', undefined);

          if (op.type === 'attendance' && gateAlertMeta && gateAlertMeta.guardianOptIn !== false) {
            const headers = await getCentralAuthHeaders();
            if (headers.Authorization) {
              void fetch('/api/central-messenger/gate-alert', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify(gateAlertMeta),
              }).catch(() => {});
            }
          }
        } catch (err) {
          await updateOperationStatus(
            op.operationId,
            'Failed',
            err instanceof Error ? err.message : 'Sync failed'
          );
        }
      }

      await clearSyncedUploads();
      await clearSyncedOperations();
      await refreshPending();
      await fetchCentralBootstrap();
    } finally {
      setSyncing(false);
    }
  }, [
    activeUser,
    portalSession?.token,
    firebaseUser,
    refreshPending,
    flushOfflineMessengerQueue,
    fetchCentralBootstrap,
    getCentralAuthHeaders,
  ]);

  useEffect(() => {
    if (!isOffline && activeUser) {
      void handleSyncNow();
    }
  }, [isOffline, activeUser, handleSyncNow]);

  // Auth listener & server-verified Super Admin authorization
  useEffect(() => {
    if (!isFirebaseConfigured || !auth || !db) {
      setAuthReady(true);
      return;
    }
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (!fbUser) {
        lastAuthUidRef.current = null;
        setUserAccount(null);
        setAuthReady(true);
        setMode((prev) => (portalSession ? prev : 'public'));
        return;
      }

      try {
        let serverSession: {
          isSuperAdmin?: boolean;
          isPrimarySuperAdmin?: boolean;
          accountStatus?: 'active' | 'disabled';
          providerId?: string;
          superAdminConfigured?: boolean;
          role?: string;
          firestoreSynced?: boolean;
        } = {};
        try {
          const idToken = await fbUser.getIdToken();
          const sessResp = await fetch('/api/auth/session', {
            headers: { Authorization: `Bearer ${idToken}` },
          });
          if (sessResp.ok) {
            serverSession = (await sessResp.json()) as typeof serverSession;
          }
        } catch {
          // Offline or API unreachable
        }

        const isServerPrimarySuperAdmin = Boolean(
          serverSession.isPrimarySuperAdmin ?? serverSession.isSuperAdmin
        );
        const superAdminConfigured = serverSession.superAdminConfigured ?? true;
        serverPrimarySuperAdminRef.current = isServerPrimarySuperAdmin;
        superAdminConfiguredRef.current = superAdminConfigured;
        if (typeof serverSession.superAdminConfigured === 'boolean') {
          setServerCapabilities((prev) => ({
            ...prev,
            superAdminConfigured: serverSession.superAdminConfigured,
          }));
        }

        const resolvedProviderId =
          serverSession.providerId ||
          fbUser.providerData?.[0]?.providerId ||
          'password';
        const nowIso = new Date().toISOString();
        const safePhotoUrl =
          fbUser.photoURL && /^https?:\/\//i.test(fbUser.photoURL)
            ? fbUser.photoURL.slice(0, 900)
            : '';

        const userRef = doc(db, 'users', fbUser.uid);
        let snapExists = false;
        let snapData: UserAccount | null = null;
        try {
          const snap = await getDoc(userRef);
          if (snap.exists()) {
            snapExists = true;
            snapData = snap.data() as UserAccount;
          }
        } catch {
          // Firestore may deny read if rules/admin doc not yet bootstrapped on new project
        }

        if (snapExists && snapData) {
          const isDisabled =
            !isServerPrimarySuperAdmin &&
            (snapData.accountStatus === 'disabled' || serverSession.accountStatus === 'disabled');
          if (isDisabled) {
            await signOut(auth).catch(() => {});
            setUserAccount(null);
            setPortalSession(null);
            setMode('public');
            setAuthBannerMsg(
              'এই অ্যাকাউন্টটি অ্যাডমিন কর্তৃক নিষ্ক্রিয় (Disabled) করা হয়েছে। অনুগ্রহ করে স্কুল প্রশাসনের সাথে যোগাযোগ করুন।'
            );
            return;
          }

          const inferredAssignmentStatus = isServerPrimarySuperAdmin
            ? 'linked'
            : snapData.assignmentStatus ||
              (snapData.linkedStudentId ||
              snapData.linkedTeacherId ||
              (Array.isArray(snapData.linkedStudentIds) && snapData.linkedStudentIds.length > 0)
                ? 'linked'
                : 'assigned');

          const account: UserAccount = {
            ...snapData,
            isPrimarySuperAdmin: isServerPrimarySuperAdmin,
            accountStatus: isServerPrimarySuperAdmin
              ? 'active'
              : snapData.accountStatus || 'active',
            assignmentStatus: inferredAssignmentStatus,
            emailVerified: fbUser.emailVerified,
            providerId: resolvedProviderId,
            lastLoginAt: nowIso,
          };

          if (isServerPrimarySuperAdmin) {
            const needsPrimarySync =
              snapData.role !== 'super_admin' ||
              snapData.accountStatus === 'disabled' ||
              snapData.emailVerified !== fbUser.emailVerified ||
              snapData.providerId !== resolvedProviderId;
            account.role = 'super_admin';
            let primaryWriteFailed = false;
            if (needsPrimarySync || !serverSession.firestoreSynced) {
              await updateDoc(userRef, {
                role: 'super_admin',
                accountStatus: 'active',
                emailVerified: fbUser.emailVerified,
                providerId: resolvedProviderId,
                lastLoginAt: nowIso,
                updatedAt: serverTimestamp(),
              }).catch(() => {
                primaryWriteFailed = true;
              });
            }
            const adminRef = doc(db, 'admins', fbUser.uid);
            const adminSnap = await getDoc(adminRef).catch(() => null);
            if (!adminSnap || !adminSnap.exists()) {
              await setDoc(adminRef, {
                uid: fbUser.uid,
                email: fbUser.email || '',
                role: 'super_admin',
                createdAt: serverTimestamp(),
              }).catch(() => {
                primaryWriteFailed = true;
              });
            }
            if (primaryWriteFailed && snapData.role !== 'super_admin' && !serverSession.firestoreSynced) {
              setAuthBannerMsg(
                `Primary Super Admin (${fbUser.email}, UID: ${fbUser.uid}) verified via SUPER_ADMIN_EMAIL. Add FIREBASE_SERVICE_ACCOUNT_JSON to Cloudflare Secrets or set users/${fbUser.uid}.role = "super_admin" in Firestore Console to enable Firestore writes.`
              );
            }
          } else {
            // If SUPER_ADMIN_EMAIL changed and a stale account still had isPrimarySuperAdmin, strip privilege
            if (superAdminConfigured && snapData.isPrimarySuperAdmin && account.role === 'super_admin') {
              account.role = 'school_admin';
            }
            await updateDoc(userRef, {
              emailVerified: fbUser.emailVerified,
              providerId: resolvedProviderId,
              lastLoginAt: nowIso,
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }

          setUserAccount(account);
          setPortalSession(null);
          if (lastAuthUidRef.current !== fbUser.uid) {
            lastAuthUidRef.current = fbUser.uid;
            setActiveTab(getDefaultTabForUser(account, settingsRef.current));
          }
        } else {
          if (!isServerPrimarySuperAdmin && serverSession.accountStatus === 'disabled') {
            await signOut(auth).catch(() => {});
            setUserAccount(null);
            setPortalSession(null);
            setMode('public');
            setAuthBannerMsg(
              'এই অ্যাকাউন্টটি অ্যাডমিন কর্তৃক নিষ্ক্রিয় (Disabled) করা হয়েছে। অনুগ্রহ করে স্কুল প্রশাসনের সাথে যোগাযোগ করুন।'
            );
            return;
          }

          const initialRole = isServerPrimarySuperAdmin ? 'super_admin' : 'student';
          const initialAssignmentStatus = isServerPrimarySuperAdmin ? 'linked' : 'pending';
          const newAccount: UserAccount = {
            uid: fbUser.uid,
            displayName: fbUser.displayName || fbUser.email || 'School User',
            email: fbUser.email || '',
            role: initialRole,
            assignmentStatus: initialAssignmentStatus,
            isPrimarySuperAdmin: isServerPrimarySuperAdmin,
            accountStatus: 'active',
            emailVerified: fbUser.emailVerified,
            providerId: resolvedProviderId,
            lastLoginAt: nowIso,
            photoUrl: safePhotoUrl,
          };
          let clientBootstrapError = false;
          try {
            const clientDocPayload: Record<string, unknown> = {
              uid: newAccount.uid,
              displayName: newAccount.displayName,
              email: newAccount.email,
              role: newAccount.role,
              assignmentStatus: initialAssignmentStatus,
              accountStatus: 'active',
              emailVerified: newAccount.emailVerified,
              providerId: resolvedProviderId,
              lastLoginAt: nowIso,
              photoUrl: safePhotoUrl,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            };
            if (!isServerPrimarySuperAdmin) {
              clientDocPayload.isPrimarySuperAdmin = false;
            }
            await setDoc(userRef, clientDocPayload);
            if (isServerPrimarySuperAdmin) {
              await setDoc(doc(db, 'admins', fbUser.uid), {
                uid: fbUser.uid,
                email: newAccount.email,
                role: 'super_admin',
                createdAt: serverTimestamp(),
              }).catch(() => {});
            }
          } catch {
            clientBootstrapError = true;
          }
          if (isServerPrimarySuperAdmin && clientBootstrapError && !serverSession.firestoreSynced) {
            setAuthBannerMsg(
              `Primary Super Admin (${fbUser.email}, UID: ${fbUser.uid}) verified via SUPER_ADMIN_EMAIL. Add FIREBASE_SERVICE_ACCOUNT_JSON to Cloudflare Secrets (or create admins/${fbUser.uid} with role "super_admin" in Firestore) to enable Firestore writes.`
            );
          }
          setUserAccount(newAccount);
          setPortalSession(null);
          if (lastAuthUidRef.current !== fbUser.uid) {
            lastAuthUidRef.current = fbUser.uid;
            setActiveTab(getDefaultTabForUser(newAccount, settingsRef.current));
          }
        }
      } catch (err) {
        console.error('Auth initialization warning:', err);
      } finally {
        setAuthReady(true);
      }
    });
    return unsub;
  }, []);

  // Real-time role, accountStatus, and profile-link listener so role changes take effect immediately
  useEffect(() => {
    if (!authReady || !firebaseUser || portalSession || !isFirebaseConfigured || !db) return;
    const unsub = onSnapshot(
      doc(db, 'users', firebaseUser.uid),
      (snap) => {
        if (!snap.exists()) return;
        const snapData = snap.data() as UserAccount;
        const effectivePrimary = serverPrimarySuperAdminRef.current;

        if (!effectivePrimary && snapData.accountStatus === 'disabled') {
          void signOut(auth).catch(() => {});
          setUserAccount(null);
          setPortalSession(null);
          setMode('public');
          setAuthBannerMsg(
            'এই অ্যাকাউন্টটি অ্যাডমিন কর্তৃক নিষ্ক্রিয় (Disabled) করা হয়েছে। অনুগ্রহ করে স্কুল প্রশাসনের সাথে যোগাযোগ করুন।'
          );
          return;
        }

        let effectiveRole = snapData.role || 'student';
        if (effectivePrimary) {
          effectiveRole = 'super_admin';
        } else if (
          superAdminConfiguredRef.current &&
          snapData.isPrimarySuperAdmin &&
          effectiveRole === 'super_admin'
        ) {
          effectiveRole = 'school_admin';
        }

        setUserAccount((prev) => {
          const nextLinkedIds = Array.isArray(snapData.linkedStudentIds)
            ? snapData.linkedStudentIds
            : [];
          const prevLinkedIds = Array.isArray(prev?.linkedStudentIds)
            ? prev.linkedStudentIds
            : [];
          const nextAccount: UserAccount = {
            ...(prev || {}),
            ...snapData,
            uid: firebaseUser.uid,
            role: effectiveRole,
            isPrimarySuperAdmin: effectivePrimary,
            accountStatus: effectivePrimary ? 'active' : snapData.accountStatus || 'active',
            linkedStudentIds: nextLinkedIds,
          };
          if (
            prev &&
            prev.role === nextAccount.role &&
            prev.accountStatus === nextAccount.accountStatus &&
            Boolean(prev.isPrimarySuperAdmin) === Boolean(nextAccount.isPrimarySuperAdmin) &&
            (prev.linkedStudentId || '') === (nextAccount.linkedStudentId || '') &&
            (prev.linkedTeacherId || '') === (nextAccount.linkedTeacherId || '') &&
            (prev.userId || '') === (nextAccount.userId || '') &&
            (prev.assignmentStatus || '') === (nextAccount.assignmentStatus || '') &&
            (prev.displayName || '') === (nextAccount.displayName || '') &&
            JSON.stringify(prevLinkedIds) === JSON.stringify(nextLinkedIds)
          ) {
            return prev;
          }
          return nextAccount;
        });
      },
      (err) => console.warn('User profile listener warning:', err)
    );
    return unsub;
  }, [authReady, firebaseUser, portalSession]);

  // Keep active workspace tab valid whenever a user's role or permission matrix changes
  useEffect(() => {
    if (!activeUser || mode !== 'workspace') return;
    const tabAllowed = (tab: WorkspaceTab): boolean => {
      switch (tab) {
        case 'dashboard':
          return hasPermission(activeUser, settings, 'view_dashboard');
        case 'students':
          return (
            hasPermission(activeUser, settings, 'students_view') ||
            hasPermission(activeUser, settings, 'students_admission')
          );
        case 'teachers':
          return hasPermission(activeUser, settings, 'teachers_manage');
        case 'dailyEval':
          return (
            hasPermission(activeUser, settings, 'daily_eval') ||
            hasPermission(activeUser, settings, 'class_attendance')
          );
        case 'qrScanner':
          return (
            hasPermission(activeUser, settings, 'qr_scan') ||
            hasPermission(activeUser, settings, 'scanner_status')
          );
        case 'exams':
          return hasPermission(activeUser, settings, 'exams_marks');
        case 'finance':
          return (
            hasPermission(activeUser, settings, 'finance_fees') ||
            hasPermission(activeUser, settings, 'finance_ledger')
          );
        case 'bannersNotices':
          return hasPermission(activeUser, settings, 'notices_manage');
        case 'settings':
          return (
            hasPermission(activeUser, settings, 'settings_manage') ||
            hasPermission(activeUser, settings, 'system_settings')
          );
        case 'databaseManagement':
          return activeUser.role === 'super_admin' || activeUser.role === 'school_admin';
        case 'library':
          return hasPermission(activeUser, settings, 'library_access');
        case 'myPortal':
          return true;
        default:
          return false;
      }
    };
    if (!tabAllowed(activeTab)) {
      setActiveTab(getDefaultTabForUser(activeUser, settings));
    }
  }, [activeUser, settings, activeTab, mode]);

  // Public collections listeners (zero PII, non-truncated central counts)
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    const unsubSettings = onSnapshot(
      doc(db, 'school_settings', 'main'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as SchoolSettings;
          setSettings(data);
          void cacheCoreSchoolData({ settings: data });
        }
      },
      (err) => console.warn('Public settings listener warning:', err)
    );

    const unsubSummary = onSnapshot(
      doc(db, 'school_summary', 'main'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as SchoolSummary;
          setFirestoreSummary(data);
          void cacheCoreSchoolData({ schoolSummary: data });
        } else {
          setFirestoreSummary(null);
        }
      },
      (err) => console.warn('Public school_summary listener warning:', err)
    );

    const unsubBanners = onSnapshot(
      query(collection(db, 'home_banners'), limit(100)),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as HomeBanner);
        setBanners(list);
        void cacheCoreSchoolData({ banners: list });
      },
      (err) => console.warn('Public banners listener warning:', err)
    );

    const unsubStuPub = onSnapshot(
      query(collection(db, 'student_public_profiles'), limit(5000)),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as StudentPublicProfile);
        setStudentsPublic(list);
        void cacheCoreSchoolData({ studentsPublic: list });
      },
      (err) => console.warn('Public students listener warning:', err)
    );

    const unsubTchPub = onSnapshot(
      query(collection(db, 'teacher_public_profiles'), limit(5000)),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as TeacherPublicProfile);
        setTeachersPublic(list);
        void cacheCoreSchoolData({ teachersPublic: list });
      },
      (err) => console.warn('Public teachers listener warning:', err)
    );

    const unsubPubLib = onSnapshot(
      query(
        collection(db, 'library_books'),
        where('published', '==', true),
        where('visibility', '==', 'Public'),
        limit(200)
      ),
      (snap) => {
        setPublicLibraryBooks(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as LibraryBook));
      },
      (err) => console.warn('Public library listener warning:', err)
    );

    return () => {
      unsubSettings();
      unsubSummary();
      unsubBanners();
      unsubStuPub();
      unsubTchPub();
      unsubPubLib();
    };
  }, []);

  // Notices listener (respects audience rules)
  useEffect(() => {
    if (portalSession || !isFirebaseConfigured || !db) return;
    const role = userAccount?.role;
    const isStaff =
      role &&
      !['student', 'parent', 'scanner'].includes(role);
    const noticesQ = isStaff
      ? query(collection(db, 'notices'), limit(500))
      : userAccount && role !== 'scanner'
        ? query(
            collection(db, 'notices'),
            where('audience', 'in', ['All', 'Students', 'Guardians']),
            limit(300)
          )
        : query(collection(db, 'notices'), where('audience', '==', 'All'), limit(200));

    const unsub = onSnapshot(
      noticesQ,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Notice);
        setNotices(list);
        void cacheCoreSchoolData({ notices: list });
      },
      (err) => console.warn('Notices listener warning:', err)
    );
    return unsub;
  }, [userAccount, portalSession]);

  // Role-gated authenticated listeners
  const activeLinkedStudentIdsKey = JSON.stringify(
    Array.isArray(userAccount?.linkedStudentIds) ? userAccount.linkedStudentIds : []
  );

  useEffect(() => {
    if (!authReady || !firebaseUser || !userAccount || portalSession || !isFirebaseConfigured || !db) return;

    const uid = firebaseUser.uid;
    const role = userAccount.role;
    const unsubs: (() => void)[] = [];

    const chunkArray = <T,>(arr: T[], size: number): T[][] => {
      const out: T[][] = [];
      for (let i = 0; i < arr.length; i += size) {
        out.push(arr.slice(i, i + size));
      }
      return out;
    };

    const subscribeMergedQueries = <T extends { id: string }>(
      queriesList: Query[],
      onData: (rows: T[]) => void,
      pathLabel: string
    ) => {
      if (queriesList.length === 1) {
        unsubs.push(
          onSnapshot(
            queriesList[0],
            (s) => onData(s.docs.map((d) => ({ id: d.id, ...d.data() }) as T)),
            (e) => handleFirestoreError(e, OperationType.LIST, pathLabel)
          )
        );
        return;
      }
      const buckets = new Map<number, Map<string, T>>();
      queriesList.forEach((qItem, idx) => {
        unsubs.push(
          onSnapshot(
            qItem,
            (s) => {
              const bucket = new Map<string, T>();
              s.docs.forEach((d) => {
                bucket.set(d.id, { id: d.id, ...d.data() } as T);
              });
              buckets.set(idx, bucket);
              const combined = new Map<string, T>();
              buckets.forEach((b) => b.forEach((val, key) => combined.set(key, val)));
              onData(Array.from(combined.values()));
            },
            (e) => handleFirestoreError(e, OperationType.LIST, pathLabel)
          )
        );
      });
    };

    // Dedicated Scanner Device account: QR scan + device status + attendance only (zero student/teacher PII)
    if (role === 'scanner') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'qr_tokens'), limit(5000)),
          (s) => {
            const list = s.docs.map((d) => ({ id: d.id, ...d.data() }) as QrToken);
            setQrTokens(list);
            void cacheCoreSchoolData({ qrTokens: list });
          },
          (e) => handleFirestoreError(e, OperationType.LIST, 'qr_tokens')
        ),
        onSnapshot(
          query(collection(db, 'scanner_devices'), limit(100)),
          (s) => setScanners(s.docs.map((d) => ({ id: d.id, ...d.data() }) as ScannerDevice)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'scanner_devices')
        ),
        onSnapshot(
          query(collection(db, 'attendance_events'), limit(2000)),
          (s) => {
            const list = s.docs.map((d) => ({ id: d.id, ...d.data() }) as AttendanceEvent);
            setAttendance(list);
            void cacheCoreSchoolData({ attendance: list });
          },
          (e) => handleFirestoreError(e, OperationType.LIST, 'attendance_events')
        )
      );
      return () => {
        unsubs.forEach((fn) => fn());
      };
    }

    const isAdmin = role === 'super_admin' || role === 'school_admin';
    const isHead = isAdmin || role === 'head_teacher';
    const isTeacher = isHead || role === 'teacher';
    const isAccountant = isHead || role === 'accountant';
    const isStaff = isTeacher || isAccountant || role === 'receptionist' || role === 'staff';
    const isParent = role === 'parent';
    const ownershipField = isParent ? 'parentUid' : 'ownerUid';

    const linkedChildIds = Array.from(
      new Set(
        [
          userAccount.linkedStudentId || '',
          ...(Array.isArray(userAccount.linkedStudentIds) ? userAccount.linkedStudentIds : []),
        ]
          .map((v) => String(v || '').trim())
          .filter((v) => /^[a-zA-Z0-9_-]{1,128}$/.test(v))
      )
    ).slice(0, 30);

    const linkedChildChunks = chunkArray(linkedChildIds, 10);

    // Students
    if (isStaff) {
      subscribeMergedQueries<StudentPrivateRecord>(
        [query(collection(db, 'students'), limit(5000))],
        (rows) => {
          setStudents(rows);
          void cacheCoreSchoolData({ studentsPrivate: rows });
        },
        'students'
      );
    } else {
      const stuQueries: Query[] = [
        query(collection(db, 'students'), where(ownershipField, '==', uid), limit(50)),
        ...linkedChildChunks.map((chunk) =>
          query(collection(db, 'students'), where(documentId(), 'in', chunk))
        ),
      ];
      subscribeMergedQueries<StudentPrivateRecord>(
        stuQueries,
        (rows) => {
          setStudents(rows);
          void cacheCoreSchoolData({ studentsPrivate: rows });
        },
        'students'
      );
    }

    // Attendance
    if (isStaff) {
      subscribeMergedQueries<AttendanceEvent>(
        [query(collection(db, 'attendance_events'), limit(5000))],
        (rows) => {
          setAttendance(rows);
          void cacheCoreSchoolData({ attendance: rows });
        },
        'attendance_events'
      );
    } else {
      const attQueries: Query[] = [
        query(collection(db, 'attendance_events'), where(ownershipField, '==', uid), limit(500)),
        ...linkedChildChunks.map((chunk) =>
          query(collection(db, 'attendance_events'), where('studentId', 'in', chunk), limit(500))
        ),
      ];
      subscribeMergedQueries<AttendanceEvent>(
        attQueries,
        (rows) => {
          setAttendance(rows);
          void cacheCoreSchoolData({ attendance: rows });
        },
        'attendance_events'
      );
    }

    // Daily Evaluations
    if (isStaff) {
      subscribeMergedQueries<DailyEvaluation>(
        [query(collection(db, 'daily_evaluations'), limit(5000))],
        (rows) => {
          setEvaluations(rows);
          void cacheCoreSchoolData({ evaluations: rows });
        },
        'daily_evaluations'
      );
    } else {
      const evalQueries: Query[] = [
        query(collection(db, 'daily_evaluations'), where(ownershipField, '==', uid), limit(500)),
        ...linkedChildChunks.map((chunk) =>
          query(collection(db, 'daily_evaluations'), where('studentId', 'in', chunk), limit(500))
        ),
      ];
      subscribeMergedQueries<DailyEvaluation>(
        evalQueries,
        (rows) => {
          setEvaluations(rows);
          void cacheCoreSchoolData({ evaluations: rows });
        },
        'daily_evaluations'
      );
    }

    // Exam Marks
    if (isTeacher) {
      subscribeMergedQueries<ExamMark>(
        [query(collection(db, 'exam_marks'), limit(5000))],
        (rows) => {
          setExamMarks(rows);
          void cacheCoreSchoolData({ examMarks: rows });
        },
        'exam_marks'
      );
    } else {
      const marksQueries: Query[] = [
        query(
          collection(db, 'exam_marks'),
          where('published', '==', true),
          where(ownershipField, '==', uid),
          limit(500)
        ),
        ...linkedChildChunks.map((chunk) =>
          query(
            collection(db, 'exam_marks'),
            where('published', '==', true),
            where('studentId', 'in', chunk),
            limit(500)
          )
        ),
      ];
      subscribeMergedQueries<ExamMark>(
        marksQueries,
        (rows) => {
          setExamMarks(rows);
          void cacheCoreSchoolData({ examMarks: rows });
        },
        'exam_marks'
      );
    }

    // Fees
    if (isAccountant || role === 'receptionist') {
      subscribeMergedQueries<StudentFee>(
        [query(collection(db, 'student_fees'), limit(5000))],
        (rows) => {
          setFees(rows);
          void cacheCoreSchoolData({ fees: rows });
        },
        'student_fees'
      );
    } else if (!isStaff) {
      const feeQueries: Query[] = [
        query(collection(db, 'student_fees'), where(ownershipField, '==', uid), limit(500)),
        ...linkedChildChunks.map((chunk) =>
          query(collection(db, 'student_fees'), where('studentId', 'in', chunk), limit(500))
        ),
      ];
      subscribeMergedQueries<StudentFee>(
        feeQueries,
        (rows) => {
          setFees(rows);
          void cacheCoreSchoolData({ fees: rows });
        },
        'student_fees'
      );
    }

    // QR tokens, Scanners & Notification queue
    if (isStaff) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'qr_tokens'), limit(5000)),
          (s) => {
            const list = s.docs.map((d) => ({ id: d.id, ...d.data() }) as QrToken);
            setQrTokens(list);
            void cacheCoreSchoolData({ qrTokens: list });
          },
          (e) => handleFirestoreError(e, OperationType.LIST, 'qr_tokens')
        ),
        onSnapshot(
          query(collection(db, 'scanner_devices'), limit(100)),
          (s) => setScanners(s.docs.map((d) => ({ id: d.id, ...d.data() }) as ScannerDevice)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'scanner_devices')
        ),
        onSnapshot(
          query(collection(db, 'notification_queue'), limit(1000)),
          (s) =>
            setNotifications(
              s.docs.map((d) => ({ id: d.id, ...d.data() }) as NotificationQueueItem)
            ),
          (e) => handleFirestoreError(e, OperationType.LIST, 'notification_queue')
        )
      );
    } else if (!isParent) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'qr_tokens'), where('ownerUid', '==', uid), limit(20)),
          (s) => setQrTokens(s.docs.map((d) => ({ id: d.id, ...d.data() }) as QrToken)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'qr_tokens')
        ),
        onSnapshot(
          query(collection(db, 'notification_queue'), where('ownerUid', '==', uid), limit(200)),
          (s) =>
            setNotifications(
              s.docs.map((d) => ({ id: d.id, ...d.data() }) as NotificationQueueItem)
            ),
          (e) => handleFirestoreError(e, OperationType.LIST, 'notification_queue')
        )
      );
    } else {
      const parentNotifQueries: Query[] = [
        query(collection(db, 'notification_queue'), where('parentUid', '==', uid), limit(200)),
        ...linkedChildChunks.map((chunk) =>
          query(collection(db, 'notification_queue'), where('studentId', 'in', chunk), limit(200))
        ),
      ];
      subscribeMergedQueries<NotificationQueueItem>(
        parentNotifQueries,
        setNotifications,
        'notification_queue'
      );
    }

    // Teachers (Head/Admin see all; other staff see own linked teacher record; dashboard uses central schoolSummary)
    if (isHead) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'teachers'), limit(5000)),
          (s) => {
            const list = s.docs.map((d) => ({ id: d.id, ...d.data() }) as TeacherPrivateRecord);
            setTeachers(list);
            void cacheCoreSchoolData({ teachersPrivate: list });
          },
          (e) => handleFirestoreError(e, OperationType.LIST, 'teachers')
        ),
        onSnapshot(
          query(collection(db, 'audit_logs'), limit(300)),
          (s) => setAuditLogs(s.docs.map((d) => ({ id: d.id, ...d.data() }) as AuditLog)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'audit_logs')
        )
      );
    } else if (isStaff) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'teachers'), where('ownerUid', '==', uid), limit(10)),
          (s) => {
            const list = s.docs.map((d) => ({ id: d.id, ...d.data() }) as TeacherPrivateRecord);
            setTeachers(list);
            void cacheCoreSchoolData({ teachersPrivate: list });
          },
          (e) => handleFirestoreError(e, OperationType.LIST, 'teachers')
        )
      );
    }

    // Messages listener
    if (isHead) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'messages'), orderBy('createdAt', 'desc'), limit(400)),
          (s) => setMessages(s.docs.map((d) => ({ id: d.id, ...d.data() }) as SchoolMessage)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'messages')
        )
      );
    } else {
      const msgQueries: Query[] = [
        query(collection(db, 'messages'), where('recipientUid', '==', uid), limit(200)),
        query(collection(db, 'messages'), where('senderUid', '==', uid), limit(200)),
      ];
      if (isStaff) {
        msgQueries.push(
          query(collection(db, 'messages'), where('recipientType', '==', 'all_staff'), limit(150))
        );
      } else {
        linkedChildChunks.forEach((chunk) => {
          msgQueries.push(
            query(collection(db, 'messages'), where('recipientId', 'in', chunk), limit(150))
          );
        });
      }
      subscribeMergedQueries<SchoolMessage>(msgQueries, setMessages, 'messages');
    }

    if (isAccountant) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'finance_ledger'), limit(5000)),
          (s) =>
            setLedger(s.docs.map((d) => ({ id: d.id, ...d.data() }) as FinanceLedgerEntry)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'finance_ledger')
        )
      );
    }

    if (isHead) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(5000)),
          (s) => setUsersList(s.docs.map((d) => d.data() as UserAccount)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'users')
        )
      );
    }

    // Library Books
    const libQ = isStaff
      ? query(collection(db, 'library_books'), limit(500))
      : query(
          collection(db, 'library_books'),
          where('published', '==', true),
          where('visibility', 'in', ['Public', 'All', 'Students', 'Specific_Class']),
          limit(300)
        );
    unsubs.push(
      onSnapshot(
        libQ,
        (s) => setLibraryBooks(s.docs.map((d) => ({ id: d.id, ...d.data() }) as LibraryBook)),
        (e) => handleFirestoreError(e, OperationType.LIST, 'library_books')
      )
    );

    if (isStaff) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'guardian_messenger'), limit(500)),
          (s) =>
            setGuardianMessengerRecords(
              s.docs.map((d) => ({ id: d.id, ...d.data() }) as GuardianMessengerRecord)
            ),
          (e) => handleFirestoreError(e, OperationType.LIST, 'guardian_messenger')
        ),
        onSnapshot(
          query(collection(db, 'messenger_logs'), orderBy('createdAt', 'desc'), limit(300)),
          (s) =>
            setMessengerLogs(
              s.docs.map((d) => ({ id: d.id, ...d.data() }) as MessengerLogItem)
            ),
          (e) => handleFirestoreError(e, OperationType.LIST, 'messenger_logs')
        ),
        onSnapshot(
          doc(db, 'messenger_settings', 'main'),
          (s) => {
            if (s.exists()) {
              setMessengerSettings(s.data() as MessengerSettingsDoc);
            } else {
              setMessengerSettings(null);
            }
          },
          (e) => handleFirestoreError(e, OperationType.GET, 'messenger_settings/main')
        )
      );
    }

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [
    authReady,
    firebaseUser,
    userAccount?.uid,
    userAccount?.role,
    userAccount?.linkedStudentId,
    activeLinkedStudentIdsKey,
    portalSession,
  ]);

  const activeRole = activeUser?.role || '';
  const isStaffActive = Boolean(
    activeUser && !['student', 'parent', 'scanner'].includes(activeRole)
  );
  const isHeadActive = Boolean(
    activeUser && ['super_admin', 'school_admin', 'head_teacher'].includes(activeRole)
  );

  const unifiedSummary = useMemo(() => {
    const centralDoc = portalSession ? portalSummary || firestoreSummary : firestoreSummary;
    const hasFullStudents = portalSession
      ? Boolean(
          activeUser &&
            (hasPermission(activeUser, settings, 'students_view') ||
              hasPermission(activeUser, settings, 'daily_eval') ||
              hasPermission(activeUser, settings, 'class_attendance') ||
              hasPermission(activeUser, settings, 'finance_fees') ||
              hasPermission(activeUser, settings, 'exams_marks'))
        )
      : isStaffActive;
    const hasFullTeachers = portalSession
      ? Boolean(activeUser && hasPermission(activeUser, settings, 'teachers_manage'))
      : isHeadActive;
    return resolveUnifiedSchoolSummary({
      centralDoc,
      settings,
      hasFullStudents,
      students,
      studentsPublic,
      hasFullTeachers,
      teachers,
      teachersPublic,
      notices,
      banners,
      hasFullAttendance: isStaffActive,
      attendance,
      hasFullEvaluations: isStaffActive,
      evaluations,
    });
  }, [
    portalSession,
    portalSummary,
    firestoreSummary,
    activeUser,
    settings,
    isStaffActive,
    isHeadActive,
    students,
    studentsPublic,
    teachers,
    teachersPublic,
    notices,
    banners,
    attendance,
    evaluations,
  ]);

  // Keep central Firestore school_summary/main synchronized whenever live staff data changes
  useEffect(() => {
    if (!firebaseUser || !userAccount || portalSession || isOffline || !isFirebaseConfigured || !db) return;
    const role = userAccount.role;
    const isAdmin = role === 'super_admin' || role === 'school_admin';
    const isHead = isAdmin || role === 'head_teacher';
    const isStaff =
      isHead || ['teacher', 'accountant', 'receptionist', 'staff'].includes(role);
    if (!isStaff) return;

    const timer = window.setTimeout(() => {
      const candidate = computeSchoolSummary({
        settings,
        students,
        teachers: isHead ? teachers : teachersPublic,
        notices,
        banners,
        attendance,
        evaluations,
      });
      if (!isHead && firestoreSummary && teachersPublic.length === 0) {
        candidate.totalTeachers = firestoreSummary.totalTeachers;
      }
      if (summaryCountsSignature(candidate) === summaryCountsSignature(firestoreSummary)) {
        return;
      }
      void setDoc(
        doc(db, 'school_summary', 'main'),
        buildFirestoreSchoolSummaryPayload(candidate, firebaseUser.uid, serverTimestamp())
      ).catch(() => {
        // Non-blocking background sync
      });
    }, 1800);

    return () => window.clearTimeout(timer);
  }, [
    firebaseUser,
    userAccount,
    portalSession,
    isOffline,
    settings,
    students,
    teachers,
    teachersPublic,
    notices,
    banners,
    attendance,
    evaluations,
    firestoreSummary,
  ]);

  // Staff/Admin: Sync school snapshot to server for ID+Password portal logins & flush pending credential writes
  useEffect(() => {
    if (!firebaseUser || !userAccount || portalSession || isOffline) return;
    const role = userAccount.role;
    const isAdmin = role === 'super_admin' || role === 'school_admin';
    const isHead = isAdmin || role === 'head_teacher';
    const isTeacher = isHead || role === 'teacher';
    const isAccountant = isHead || role === 'accountant';
    const isStaff = isTeacher || isAccountant || role === 'receptionist' || role === 'staff';
    if (!isStaff) return;

    const timer = window.setTimeout(async () => {
      try {
        const idToken = await firebaseUser.getIdToken().catch(() => null);
        if (!idToken) return;
        await fetch('/api/admin/portal-sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            settings,
            schoolSummary: unifiedSummary,
            banners: isHead ? banners : undefined,
            notices,
            students,
            teachers: isHead ? teachers : undefined,
            qrTokens,
            scanners,
            attendance,
            evaluations,
            examMarks: isTeacher ? examMarks : undefined,
            fees: isAccountant || role === 'receptionist' ? fees : undefined,
            ledger: isAccountant ? ledger : undefined,
            messages,
            notifications: isHead || isAdmin ? notifications : undefined,
            libraryBooks,
          }),
        });
      } catch {
        // ignore network hiccup
      }
    }, 1500);

    return () => window.clearTimeout(timer);
  }, [
    firebaseUser,
    userAccount,
    portalSession,
    isOffline,
    settings,
    unifiedSummary,
    banners,
    notices,
    students,
    teachers,
    qrTokens,
    scanners,
    attendance,
    evaluations,
    examMarks,
    fees,
    ledger,
    messages,
    notifications,
    libraryBooks,
  ]);

  const flushPortalPending = useCallback(async () => {
    if (!firebaseUser || !userAccount || portalSession || isOffline) return;
    if (['student', 'parent', 'scanner'].includes(userAccount.role)) return;

    const cleanFields = (raw: Record<string, unknown>) => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (v !== undefined) out[k] = v;
      }
      return out;
    };

    try {
      const idToken = await firebaseUser.getIdToken().catch(() => null);
      if (!idToken) return;
      const resp = await fetch('/api/admin/portal-pending', {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!resp.ok) return;
      const data = (await resp.json()) as {
        items?: {
          id: string;
          kind: string;
          docId: string;
          payload: Record<string, unknown>;
        }[];
      };
      const items = data.items || [];
      if (items.length === 0) return;

      const ackIds: string[] = [];
      for (const item of items) {
        try {
          const batch = writeBatch(db);
          const now = serverTimestamp();
          const payload = cleanFields(item.payload || {});

          const cleanBase = { ...payload };
          delete cleanBase.id;
          delete cleanBase.createdAt;
          delete cleanBase.updatedAt;

          const upsertDoc = async (
            colName: string,
            docId: string,
            creatorField: 'createdBy' | 'recordedBy' | 'collectedBy' | 'updatedBy' | null,
            includeUpdatedAt = true
          ) => {
            const ref = doc(db, colName, docId);
            const snap = await getDoc(ref).catch(() => null);
            const dataToWrite: Record<string, unknown> = { ...cleanBase };
            if (snap && snap.exists()) {
              const ex = snap.data();
              dataToWrite.createdAt = ex.createdAt || now;
              if (creatorField) {
                dataToWrite[creatorField] = ex[creatorField] || firebaseUser.uid;
              }
            } else {
              dataToWrite.createdAt = now;
              if (creatorField) {
                dataToWrite[creatorField] = firebaseUser.uid;
              }
            }
            if (includeUpdatedAt) {
              dataToWrite.updatedAt = now;
            }
            batch.set(ref, dataToWrite, { merge: true });
          };

          if (item.kind === 'evaluation') {
            const evalRef = doc(db, 'daily_evaluations', item.docId);
            const existingSnap = await getDoc(evalRef).catch(() => null);
            if (existingSnap && existingSnap.exists()) {
              batch.update(evalRef, {
                homeworkStatus: cleanBase.homeworkStatus,
                classworkStatus: cleanBase.classworkStatus,
                participation: cleanBase.participation,
                behavior: cleanBase.behavior,
                comment: String(cleanBase.comment || '').slice(0, 400),
                operationId: String(cleanBase.operationId || item.docId).slice(0, 128),
                updatedAt: now,
              });
            } else {
              batch.set(evalRef, {
                ...cleanBase,
                teacherUid: firebaseUser.uid,
                createdAt: now,
                updatedAt: now,
              });
            }
          } else if (item.kind === 'message') {
            batch.set(doc(db, 'messages', item.docId), {
              ...cleanBase,
              senderUid: firebaseUser.uid,
              senderName:
                String(cleanBase.senderName || userAccount.displayName || 'Teacher').slice(0, 160) ||
                'Teacher',
              senderRole:
                String(cleanBase.senderRole || userAccount.role || 'teacher').slice(0, 60) ||
                'teacher',
              recipientName: String(cleanBase.recipientName || 'Recipient').slice(0, 160) || 'Recipient',
              recipientPhone: String(cleanBase.recipientPhone || '').slice(0, 40),
              createdAt: now,
            });
          } else if (item.kind === 'attendance') {
            const attRef = doc(db, 'attendance_events', item.docId);
            const existingSnap = await getDoc(attRef).catch(() => null);
            if (existingSnap && existingSnap.exists()) {
              batch.update(attRef, {
                eventType: cleanBase.eventType,
                timeLabel: String(cleanBase.timeLabel || '').slice(0, 20),
                subject: String(cleanBase.subject || '').slice(0, 100),
                deviceId: String(cleanBase.deviceId || 'profile_attendance').slice(0, 128),
                deviceName: String(cleanBase.deviceName || 'Class Attendance').slice(0, 120),
                operationId: String(cleanBase.operationId || item.docId).slice(0, 128),
                isLate: Boolean(cleanBase.isLate),
                isEarlyExit: Boolean(cleanBase.isEarlyExit),
                recordedBy: firebaseUser.uid,
              });
            } else {
              batch.set(attRef, {
                ...cleanBase,
                recordedBy: firebaseUser.uid,
                createdAt: now,
              });
            }
          } else if (item.kind === 'exam_mark') {
            await upsertDoc('exam_marks', item.docId, 'recordedBy', true);
          } else if (item.kind === 'exam_mark_delete') {
            batch.delete(doc(db, 'exam_marks', item.docId));
          } else if (item.kind === 'student_upsert') {
            await upsertDoc('students', item.docId, 'createdBy', true);
            batch.set(
              doc(db, 'student_public_profiles', item.docId),
              {
                studentCode: String(cleanBase.studentCode || ''),
                nameBn: String(cleanBase.nameBn || ''),
                nameEn: String(cleanBase.nameEn || ''),
                className: String(cleanBase.className || ''),
                section: String(cleanBase.section || ''),
                roll: String(cleanBase.roll || ''),
                academicYear: String(cleanBase.academicYear || ''),
                photoUrl: String(cleanBase.photoUrl || ''),
                status: String(cleanBase.status || 'Active'),
                updatedBy: firebaseUser.uid,
                updatedAt: now,
              },
              { merge: true }
            );
          } else if (item.kind === 'teacher_upsert') {
            await upsertDoc('teachers', item.docId, 'createdBy', true);
            batch.set(
              doc(db, 'teacher_public_profiles', item.docId),
              {
                teacherCode: String(cleanBase.teacherCode || ''),
                roleType: String(cleanBase.roleType || 'teacher'),
                nameBn: String(cleanBase.nameBn || ''),
                nameEn: String(cleanBase.nameEn || ''),
                designationBn: String(cleanBase.designationBn || ''),
                designationEn: String(cleanBase.designationEn || ''),
                subject: String(cleanBase.subject || ''),
                photoUrl: String(cleanBase.photoUrl || ''),
                status: String(cleanBase.status || 'Active'),
                updatedBy: firebaseUser.uid,
                updatedAt: now,
              },
              { merge: true }
            );
          } else if (item.kind === 'qr_token_upsert') {
            await upsertDoc('qr_tokens', item.docId, 'createdBy', true);
          } else if (item.kind === 'fee_upsert') {
            await upsertDoc('student_fees', item.docId, 'collectedBy', true);
          } else if (item.kind === 'fee_delete') {
            batch.delete(doc(db, 'student_fees', item.docId));
          } else if (item.kind === 'ledger_upsert') {
            await upsertDoc('finance_ledger', item.docId, 'recordedBy', false);
          } else if (item.kind === 'ledger_delete') {
            batch.delete(doc(db, 'finance_ledger', item.docId));
          } else if (item.kind === 'notification') {
            await upsertDoc('notification_queue', item.docId, 'createdBy', true);
          } else if (item.kind === 'notification_delete') {
            batch.delete(doc(db, 'notification_queue', item.docId));
          } else if (item.kind === 'scanner_upsert') {
            await upsertDoc('scanner_devices', item.docId, 'createdBy', true);
          } else if (item.kind === 'notice_upsert') {
            await upsertDoc('notices', item.docId, 'createdBy', true);
          } else if (item.kind === 'notice_delete') {
            batch.delete(doc(db, 'notices', item.docId));
          } else if (item.kind === 'banner_upsert') {
            await upsertDoc('home_banners', item.docId, 'createdBy', true);
          } else if (item.kind === 'banner_delete') {
            batch.delete(doc(db, 'home_banners', item.docId));
          } else if (item.kind === 'settings_upsert') {
            const sanitizedSettings = Object.fromEntries(
              Object.entries(cleanBase).filter(([, v]) => v !== undefined)
            );
            batch.set(
              doc(db, 'school_settings', 'main'),
              { ...sanitizedSettings, updatedBy: firebaseUser.uid, updatedAt: now },
              { merge: true }
            );
          } else if (item.kind === 'student_messenger_update') {
            batch.update(doc(db, 'students', item.docId), {
              ...cleanBase,
              updatedAt: now,
            });
          } else if (item.kind === 'teacher_messenger_update') {
            batch.update(doc(db, 'teachers', item.docId), {
              ...cleanBase,
              updatedAt: now,
            });
          } else if (item.kind === 'student_push_update') {
            const newTokens = Array.isArray(cleanBase.pushTokens)
              ? (cleanBase.pushTokens as string[]).filter(Boolean)
              : [];
            if (newTokens.length > 0) {
              batch.update(doc(db, 'students', item.docId), {
                pushTokens: arrayUnion(...newTokens.slice(0, 5)),
                updatedAt: now,
              });
            }
          } else if (item.kind === 'teacher_push_update') {
            const newTokens = Array.isArray(cleanBase.pushTokens)
              ? (cleanBase.pushTokens as string[]).filter(Boolean)
              : [];
            if (newTokens.length > 0) {
              batch.update(doc(db, 'teachers', item.docId), {
                pushTokens: arrayUnion(...newTokens.slice(0, 5)),
                updatedAt: now,
              });
            }
          }
          await batch.commit();
          ackIds.push(item.id);
        } catch {
          // skip failed item and continue
        }
      }
      if (ackIds.length > 0) {
        await fetch('/api/admin/portal-pending/ack', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ ids: ackIds }),
        });
      }
    } catch {
      // ignore
    }
  }, [firebaseUser, userAccount, portalSession, isOffline]);

  useEffect(() => {
    void flushPortalPending();
  }, [flushPortalPending]);

  const fetchPortalData = useCallback(async (token: string) => {
    const resp = await fetch('/api/portal/data', {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      settings?: SchoolSettings | null;
      schoolSummary?: SchoolSummary | null;
      students?: StudentPrivateRecord[];
      teachers?: TeacherPrivateRecord[];
      peerTeachers?: TeacherPrivateRecord[];
      qrTokens?: QrToken[];
      scanners?: ScannerDevice[];
      attendance?: AttendanceEvent[];
      evaluations?: DailyEvaluation[];
      examMarks?: ExamMark[];
      fees?: StudentFee[];
      ledger?: FinanceLedgerEntry[];
      banners?: HomeBanner[];
      notices?: Notice[];
      messages?: SchoolMessage[];
      notifications?: NotificationQueueItem[];
      libraryBooks?: LibraryBook[];
    };
    if (data.settings) {
      setSettings(data.settings);
      void cacheCoreSchoolData({ settings: data.settings });
    }
    if (data.schoolSummary) {
      setPortalSummary(data.schoolSummary);
      void cacheCoreSchoolData({ schoolSummary: data.schoolSummary });
    }
    if (Array.isArray(data.students)) {
      setStudents(data.students);
      void cacheCoreSchoolData({ studentsPrivate: data.students });
    }
    if (Array.isArray(data.teachers)) {
      setTeachers(data.teachers);
      void cacheCoreSchoolData({ teachersPrivate: data.teachers });
    }
    if (Array.isArray(data.peerTeachers)) setPeerTeachers(data.peerTeachers);
    if (Array.isArray(data.qrTokens)) {
      setQrTokens(data.qrTokens);
      void cacheCoreSchoolData({ qrTokens: data.qrTokens });
    }
    if (Array.isArray(data.scanners)) setScanners(data.scanners);
    if (Array.isArray(data.attendance)) {
      setAttendance(data.attendance);
      void cacheCoreSchoolData({ attendance: data.attendance });
    }
    if (Array.isArray(data.evaluations)) {
      setEvaluations(data.evaluations);
      void cacheCoreSchoolData({ evaluations: data.evaluations });
    }
    if (Array.isArray(data.examMarks)) {
      setExamMarks(data.examMarks);
      void cacheCoreSchoolData({ examMarks: data.examMarks });
    }
    if (Array.isArray(data.fees)) {
      setFees(data.fees);
      void cacheCoreSchoolData({ fees: data.fees });
    }
    if (Array.isArray(data.ledger)) setLedger(data.ledger);
    if (Array.isArray(data.banners)) {
      setBanners(data.banners);
      void cacheCoreSchoolData({ banners: data.banners });
    }
    if (Array.isArray(data.notices)) {
      setNotices(data.notices);
      void cacheCoreSchoolData({ notices: data.notices });
    }
    if (Array.isArray(data.messages)) setMessages(data.messages);
    if (Array.isArray(data.notifications)) setNotifications(data.notifications);
    if (Array.isArray(data.libraryBooks)) setLibraryBooks(data.libraryBooks);
    return data;
  }, []);

  const handleCredentialLogin = async (
    identifier: string,
    password: string
  ): Promise<string | null> => {
    if (!navigator.onLine) {
      return t('noInternetLogin');
    }
    const cleanId = identifier.trim();
    try {
      const resp = await fetch('/api/portal/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: cleanId, password }),
      });
      const data = (await resp.json()) as {
        token?: string;
        user?: UserAccount;
        error?: string;
      };
      if (resp.ok && data.token && data.user) {
        const nextSession = { token: data.token, user: data.user };
        setPortalSession(nextSession);
        try {
          window.localStorage.setItem(PORTAL_SESSION_STORAGE_KEY, JSON.stringify(nextSession));
        } catch {
          // Ignore storage error
        }
        const loaded = await fetchPortalData(data.token);
        setActiveTab(getDefaultTabForUser(data.user, loaded?.settings || settingsRef.current));
        setMode('workspace');
        return null;
      }
      const isUsernameAlias =
        cleanId.includes('@') && !cleanId.split('@')[1]?.includes('.');

      if (isUsernameAlias) {
        if (!isFirebaseConfigured || !auth) {
          return lang === 'bn'
            ? 'Firebase কনফিগার করা হয়নি। প্রথমে Cloudflare Pages-এ Firebase যুক্ত করুন।'
            : 'Firebase is not configured yet. Configure Firebase in Cloudflare Pages first.';
        }
        const unameResp = await fetch('/api/auth/username-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: cleanId, password }),
        });
        const unameData = (await unameResp.json().catch(() => ({}))) as {
          ok?: boolean;
          firebaseEmail?: string;
          error?: string;
        };
        if (!unameResp.ok || !unameData.firebaseEmail) {
          return (
            unameData.error ||
            (lang === 'bn'
              ? 'ইউজারনেম বা পাসওয়ার্ড সঠিক নয়।'
              : 'Invalid username or password.')
          );
        }
        try {
          await signInWithEmailAndPassword(auth, unameData.firebaseEmail, password);
          setPortalSession(null);
          setMode('workspace');
          return null;
        } catch (fbErr) {
          return fbErr instanceof Error
            ? fbErr.message
            : lang === 'bn'
              ? 'Firebase লগইন ব্যর্থ হয়েছে।'
              : 'Firebase sign-in failed.';
        }
      }

      const { email: normalizedFirebaseEmail } = normalizePortalIdentifierToEmail(cleanId);
      if (normalizedFirebaseEmail) {
        if (!isFirebaseConfigured || !auth) {
          return lang === 'bn'
            ? 'Firebase কনফিগার করা হয়নি। প্রথমে Cloudflare Pages-এ Firebase যুক্ত করুন।'
            : 'Firebase is not configured yet. Configure Firebase in Cloudflare Pages first.';
        }
        try {
          await signInWithEmailAndPassword(auth, normalizedFirebaseEmail, password);
          setPortalSession(null);
          setMode('workspace');
          return null;
        } catch (fbErr) {
          const code = (fbErr as { code?: string })?.code || '';
          if (
            code === 'auth/invalid-credential' ||
            code === 'auth/wrong-password' ||
            code === 'auth/user-not-found' ||
            code === 'auth/invalid-email'
          ) {
            return lang === 'bn'
              ? 'ইমেইল/ইউজার আইডি বা পাসওয়ার্ড সঠিক নয়।'
              : 'Invalid Email/User ID or password.';
          }
          if (code === 'auth/too-many-requests') {
            return lang === 'bn'
              ? 'অনেকবার ভুল প্রচেষ্টা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।'
              : 'Too many attempts. Please wait and try again.';
          }
          if (code === 'auth/user-disabled') {
            return lang === 'bn'
              ? 'এই অ্যাকাউন্টটি সাময়িকভাবে বন্ধ রয়েছে।'
              : 'This account has been disabled.';
          }
          return fbErr instanceof Error
            ? fbErr.message
            : lang === 'bn'
              ? 'ইমেইল লগইন ব্যর্থ হয়েছে।'
              : 'Email sign-in failed.';
        }
      }
      return (
        data.error ||
        (lang === 'bn'
          ? 'ইমেইল/ইউজার আইডি বা পাসওয়ার্ড সঠিক নয়।'
          : 'Invalid Email/User ID or password.')
      );
    } catch {
      return lang === 'bn'
        ? 'সার্ভারে লগইন করতে ব্যর্থ হয়েছে।'
        : 'Unable to reach portal login service.';
    }
  };

  const handleGoogleSignIn = async (): Promise<string | null> => {
    if (!navigator.onLine) {
      return t('noInternetLogin');
    }
    if (!isFirebaseConfigured || !auth) {
      return lang === 'bn'
        ? 'Firebase কনফিগার করা হয়নি। প্রথমে Cloudflare Pages বা System Config-এ Firebase সেটআপ করুন।'
        : 'Firebase is not configured yet. Configure Firebase in Cloudflare Pages first.';
    }
    try {
      setAuthBannerMsg(null);
      await signInWithPopup(auth, googleProvider);
      setPortalSession(null);
      setMode('workspace');
      return null;
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return null;
      }
      if (code === 'auth/unauthorized-domain') {
        return lang === 'bn'
          ? 'এই ডোমেইনটি Firebase Console → Authentication → Settings → Authorized domains-এ যুক্ত করুন।'
          : 'Add this domain to Firebase Console → Authentication → Settings → Authorized domains.';
      }
      return err instanceof Error
        ? err.message
        : lang === 'bn'
          ? 'Google Sign-In ব্যর্থ হয়েছে।'
          : 'Google Sign-In failed.';
    }
  };

  useEffect(() => {
    if (!portalSession?.token) return;
    void fetchPortalData(portalSession.token).then((loaded) => {
      if (loaded === null && navigator.onLine) {
        setPortalSession(null);
        try {
          window.localStorage.removeItem(PORTAL_SESSION_STORAGE_KEY);
        } catch {
          // ignore
        }
      }
    });
  }, [portalSession?.token, fetchPortalData]);

  const handleSignOut = async () => {
    setAuthBannerMsg(null);
    await unregisterPushTokenOnLogout({
      portalToken: portalSession?.token || null,
      user: activeUser || undefined,
    }).catch(() => {});
    setMessengerOpen(false);
    setMessengerBootstrap(null);
    seenNotificationIdsRef.current = null;
    try {
      window.localStorage.removeItem(PORTAL_SESSION_STORAGE_KEY);
    } catch {
      // ignore
    }
    if (portalSession) {
      setPortalSession(null);
      setPortalSummary(null);
      setStudents([]);
      setTeachers([]);
      setPeerTeachers([]);
      setQrTokens([]);
      setScanners([]);
      setMessages([]);
      setAttendance([]);
      setEvaluations([]);
      setExamMarks([]);
      setFees([]);
      setLedger([]);
      setNotifications([]);
      setLibraryBooks([]);
      setGuardianMessengerRecords([]);
      setMessengerLogs([]);
      setMessengerSettings(null);
      setMode('public');
      return;
    }
    setPortalSummary(null);
    setLibraryBooks([]);
    setGuardianMessengerRecords([]);
    setMessengerLogs([]);
    setMessengerSettings(null);
    if (isFirebaseConfigured && auth) {
      await signOut(auth);
    }
    setMode('public');
  };

  const handleSeedDemo = async () => {
    if (!userAccount || !isFirebaseConfigured || !db) return;
    setSeeding(true);
    try {
      await seedSampleSchoolData(userAccount.uid);
    } finally {
      setSeeding(false);
    }
  };

  const handleStartDailyEval = (
    subject?: string,
    classSection?: string,
    date?: string,
    fromProfile?: boolean
  ) => {
    let className: string | undefined;
    let section: string | undefined;
    if (classSection) {
      const parts = classSection.split(' - ').map((s) => s.trim());
      if (parts[0]) className = parts[0];
      if (parts[1]) section = parts[1];
    }
    setEvalContext({ subject, className, section, date, fromProfile });
    setActiveTab('dailyEval');
  };

  const isHeadOrAdmin = Boolean(
    activeUser && ['super_admin', 'school_admin', 'head_teacher'].includes(activeUser.role)
  );

  const fallbackPeerTeachers: TeacherPrivateRecord[] =
    peerTeachers.length > 0
      ? peerTeachers.filter(isRealFacultyOrStaff)
      : isHeadOrAdmin
        ? teachers.filter(isRealFacultyOrStaff)
        : teachersPublic.filter(isRealFacultyOrStaff).map((tp) => ({
            id: tp.id,
            teacherCode: tp.teacherCode,
            roleType: tp.roleType || 'teacher',
            nameBn: tp.nameBn,
            nameEn: tp.nameEn,
            designationBn: tp.designationBn,
            designationEn: tp.designationEn,
            subject: tp.subject,
            phone: '',
            status: tp.status,
          }));

  useEffect(() => {
    if (mode !== 'workspace' || !activeUser) {
      setShowPushPrompt(false);
      return;
    }
    if (settings.pushEnabled === false) {
      setShowPushPrompt(false);
      return;
    }
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      !('serviceWorker' in navigator)
    ) {
      return;
    }

    if (Notification.permission === 'granted') {
      setShowPushPrompt(false);
      if (pushAutoRegisteredUidRef.current !== activeUser.uid) {
        pushAutoRegisteredUidRef.current = activeUser.uid;
        void registerPushForActiveUser({
          settings,
          user: activeUser,
          portalToken: portalSession?.token || null,
          serverVapidPublicKey: serverCapabilities.vapidPublicKey,
          serverFirebasePushConfig: serverCapabilities.firebasePushConfig,
        });
      }
      return;
    }

    if (Notification.permission === 'denied') {
      setShowPushPrompt(false);
      return;
    }

    try {
      const key = `notif_prompted_${activeUser.uid}`;
      if (!window.localStorage.getItem(key)) {
        setShowPushPrompt(true);
      }
    } catch {
      // Ignore storage errors
    }
  }, [
    mode,
    activeUser,
    settings,
    portalSession?.token,
    serverCapabilities.vapidPublicKey,
    serverCapabilities.firebasePushConfig,
  ]);

  const handleAllowPushPrompt = async () => {
    if (!activeUser) return;
    setPushPromptBusy(true);
    try {
      window.localStorage.setItem(`notif_prompted_${activeUser.uid}`, '1');
    } catch {
      // ignore
    }
    try {
      await registerPushForActiveUser({
        settings,
        user: activeUser,
        portalToken: portalSession?.token || null,
        serverVapidPublicKey: serverCapabilities.vapidPublicKey,
        serverFirebasePushConfig: serverCapabilities.firebasePushConfig,
      });
    } finally {
      setPushPromptBusy(false);
      setShowPushPrompt(false);
    }
  };

  const handleDismissPushPrompt = () => {
    if (activeUser) {
      try {
        window.localStorage.setItem(`notif_prompted_${activeUser.uid}`, '1');
      } catch {
        // ignore
      }
    }
    setShowPushPrompt(false);
  };

  const refreshPortal = () =>
    portalSession ? fetchPortalData(portalSession.token).then(() => undefined) : Promise.resolve();

  const totalPendingCount = pendingOps.length + pendingUploads.length;
  const messengerUnreadCount = messengerBootstrap?.unreadCount || 0;

  const handleDismissAnnouncementPopup = async (notifId: string) => {
    setMessengerBootstrap((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        userNotifications: prev.userNotifications.map((n) =>
          n.id === notifId ? { ...n, popupDismissed: true } : n
        ),
      };
    });
    try {
      const headers = await getCentralAuthHeaders();
      if (!headers.Authorization) return;
      await fetch('/api/central-messenger/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ notificationIds: [notifId], dismissPopupOnly: true }),
      });
      await fetchCentralDeltaSync();
    } catch {
      // ignore
    }
  };

  const handleOpenPopupNotification = async (notif: {
    id: string;
    category: string;
    conversationId?: string;
  }) => {
    setMessengerBootstrap((prev) => {
      if (!prev) return prev;
      const nextNotifs = prev.userNotifications.map((n) =>
        n.id === notif.id ? { ...n, popupDismissed: true, read: true } : n
      );
      return { ...prev, userNotifications: nextNotifs };
    });
    try {
      const headers = await getCentralAuthHeaders();
      if (headers.Authorization) {
        void fetch('/api/central-messenger/read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ notificationIds: [notif.id] }),
        }).then(() => fetchCentralDeltaSync());
      }
    } catch {
      // ignore
    }
    setMessengerInitialCategory((notif.category || 'all') as MessengerCategory);
    setMessengerInitialConversationId(notif.conversationId || '');
    setMessengerOpen(true);
  };

  if (mode === 'public' || !activeUser) {
    return (
      <>
        {authBannerMsg && (
          <div className="bg-rose-700 text-white text-xs font-medium px-6 py-2.5 text-center">
            {authBannerMsg}
          </div>
        )}
        <PublicPortal
          lang={lang}
          onLangChange={setLang}
          darkMode={darkMode}
          onToggleDark={() => setDarkMode((d) => !d)}
          settings={settings}
          schoolSummary={unifiedSummary}
          banners={banners}
          notices={notices}
          studentsPublic={studentsPublic}
          teachersPublic={teachersPublic}
          publicBooks={publicLibraryBooks}
          user={activeUser}
          isOffline={isOffline}
          firebaseConfigured={serverCapabilities.firebaseConfigured ?? isFirebaseConfigured}
          firebaseSource={serverCapabilities.firebaseSource}
          superAdminConfigured={serverCapabilities.superAdminConfigured ?? true}
          onSignInClick={handleGoogleSignIn}
          onCredentialLogin={handleCredentialLogin}
          onOpenPortal={() => setMode('workspace')}
          messengerUnreadCount={messengerUnreadCount}
          onOpenMessenger={() => {
            setMessengerInitialCategory('all');
            setMessengerInitialConversationId('');
            setMessengerOpen(true);
          }}
        />
        {activeUser && (
          <>
            {messengerBootstrap?.notificationPreference?.showPopups !== false && (
              <OfficialAnnouncementPopup
                lang={lang}
                schoolNameBn={settings.nameBn}
                schoolNameEn={settings.nameEn}
                notifications={messengerBootstrap?.userNotifications || []}
                onDismissPopup={(id) => void handleDismissAnnouncementPopup(id)}
                onOpenNotification={(n) => void handleOpenPopupNotification(n)}
              />
            )}
            <CentralMessenger
              open={messengerOpen}
              onClose={() => setMessengerOpen(false)}
              lang={lang}
              user={activeUser}
              settings={settings}
              students={students}
              bootstrap={messengerBootstrap}
              loading={messengerLoading}
              isOffline={isOffline}
              portalDarkMode={darkMode}
              onTogglePortalDarkMode={() => setDarkMode((d) => !d)}
              initialCategory={messengerInitialCategory}
              initialConversationId={messengerInitialConversationId}
              onRefresh={(silent, full) => refreshMessenger(Boolean(silent), Boolean(full))}
              onPatchBootstrap={(updater) => {
                setMessengerBootstrap((prev) => {
                  if (!prev) return prev;
                  const next = updater(prev);
                  if (activeUserRef.current?.uid) {
                    void saveMessengerCache(activeUserRef.current.uid, next);
                  }
                  return next;
                });
              }}
              getAuthHeaders={getCentralAuthHeaders}
            />
          </>
        )}
      </>
    );
  }

  return (
    <>
    <WorkspaceShell
      lang={lang}
      onLangChange={setLang}
      darkMode={darkMode}
      onToggleDark={() => setDarkMode((d) => !d)}
      user={activeUser}
      settings={settings}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      isOffline={isOffline}
      pendingCount={totalPendingCount}
      isCredentialSession={isCredentialSession}
      onBackToPublic={() => setMode('public')}
      onSignOut={() => void handleSignOut()}
      messengerUnreadCount={messengerUnreadCount}
      onOpenMessenger={() => {
        setMessengerInitialCategory('all');
        setMessengerInitialConversationId('');
        setMessengerOpen(true);
      }}
    >
      {authBannerMsg && (
        <div className="mb-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
          <span>{authBannerMsg}</span>
          <button
            type="button"
            onClick={() => setAuthBannerMsg(null)}
            className="p-1 rounded-md hover:bg-amber-200/50 dark:hover:bg-amber-900/50 shrink-0"
            aria-label="Dismiss"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {activeTab === 'dashboard' && hasPermission(activeUser, settings, 'view_dashboard') && (
        <DashboardView
          lang={lang}
          user={activeUser}
          settings={settings}
          schoolSummary={unifiedSummary}
          students={students}
          teachers={teachers}
          attendance={attendance}
          evaluations={evaluations}
          fees={fees}
          notices={notices}
          scanners={scanners}
          notifications={notifications}
          pendingOps={pendingOps}
          isOffline={isOffline}
          syncing={syncing}
          seeding={seeding}
          portalToken={portalSession?.token || null}
          onSyncNow={() => void handleSyncNow()}
          onSeedDemo={() => void handleSeedDemo()}
          onNavigate={(tab) => setActiveTab(tab as WorkspaceTab)}
          onOpenDatabaseSection={(sec) => {
            setDatabaseSection(sec);
            setActiveTab('databaseManagement');
          }}
        />
      )}

      {activeTab === 'students' &&
        (hasPermission(activeUser, settings, 'students_view') ||
          hasPermission(activeUser, settings, 'students_admission')) && (
          <StudentsView
            lang={lang}
            user={activeUser}
            settings={settings}
            students={students}
            qrTokens={qrTokens}
            attendance={attendance}
            evaluations={evaluations}
            examMarks={examMarks}
            fees={fees}
            portalToken={portalSession?.token || null}
            onPortalSyncSuccess={refreshPortal}
            onOpenSettings={() => setActiveTab('settings')}
          />
        )}

      {activeTab === 'teachers' && hasPermission(activeUser, settings, 'teachers_manage') && (
        <TeachersView
          lang={lang}
          user={activeUser}
          settings={settings}
          teachers={teachers}
          students={students}
          qrTokens={qrTokens}
          messages={messages}
          portalToken={portalSession?.token || null}
          onPortalSyncSuccess={refreshPortal}
          onOpenSettings={() => setActiveTab('settings')}
          onStartDailyEval={handleStartDailyEval}
        />
      )}

      {activeTab === 'dailyEval' &&
        (hasPermission(activeUser, settings, 'daily_eval') ||
          hasPermission(activeUser, settings, 'class_attendance')) && (
          <DailyEvaluationView
            lang={lang}
            user={activeUser}
            settings={settings}
            students={students}
            teachers={fallbackPeerTeachers}
            evaluations={evaluations}
            examMarks={examMarks}
            attendance={attendance}
            isOffline={isOffline}
            onPendingChanged={() => void refreshPending()}
            initialClass={evalContext.className}
            initialSection={evalContext.section}
            initialSubject={evalContext.subject}
            initialDate={evalContext.date}
            fromProfile={evalContext.fromProfile}
            portalToken={portalSession?.token || null}
            onPortalEvalSuccess={refreshPortal}
          />
        )}

      {activeTab === 'qrScanner' &&
        (hasPermission(activeUser, settings, 'qr_scan') ||
          hasPermission(activeUser, settings, 'scanner_status')) && (
          <QrScannerView
            lang={lang}
            user={activeUser}
            settings={settings}
            students={students}
            teachers={teachers}
            qrTokens={qrTokens}
            scanners={scanners}
            attendance={attendance}
            evaluations={evaluations}
            isOffline={isOffline}
            portalToken={portalSession?.token || null}
            serverVapidPublicKey={serverCapabilities.vapidPublicKey}
            onPortalSyncSuccess={refreshPortal}
            onPendingChanged={() => void refreshPending()}
          />
        )}

      {activeTab === 'exams' && hasPermission(activeUser, settings, 'exams_marks') && (
        <ExamsResultsView
          lang={lang}
          user={activeUser}
          settings={settings}
          students={students}
          examMarks={examMarks}
          portalToken={portalSession?.token || null}
          onPortalSyncSuccess={refreshPortal}
        />
      )}

      {activeTab === 'finance' &&
        (hasPermission(activeUser, settings, 'finance_fees') ||
          hasPermission(activeUser, settings, 'finance_ledger')) && (
          <FinanceView
            lang={lang}
            user={activeUser}
            settings={settings}
            students={students}
            fees={fees}
            ledger={ledger}
            portalToken={portalSession?.token || null}
            onPortalSyncSuccess={refreshPortal}
          />
        )}

      {activeTab === 'bannersNotices' && hasPermission(activeUser, settings, 'notices_manage') && (
        <NoticesBannersView
          lang={lang}
          user={activeUser}
          settings={settings}
          banners={banners}
          notices={notices}
          portalToken={portalSession?.token || null}
          onPortalSyncSuccess={refreshPortal}
          onOpenSettings={() => setActiveTab('settings')}
        />
      )}

      {activeTab === 'settings' &&
        (hasPermission(activeUser, settings, 'settings_manage') ||
          hasPermission(activeUser, settings, 'system_settings')) && (
          <SettingsAndLogsView
            lang={lang}
            user={activeUser}
            settings={settings}
            usersList={usersList}
            students={students}
            teachers={teachers}
            qrTokens={qrTokens}
            notifications={notifications}
            auditLogs={auditLogs}
            guardianMessengerRecords={guardianMessengerRecords}
            messengerLogs={messengerLogs}
            messengerSettings={messengerSettings}
            serverCapabilities={serverCapabilities}
            portalToken={portalSession?.token || null}
            onPortalSyncSuccess={refreshPortal}
            centralBootstrap={messengerBootstrap}
            onRefreshCentralBootstrap={fetchCentralBootstrap}
            onCapabilitiesChange={setServerCapabilities}
          />
        )}

      {activeTab === 'databaseManagement' &&
        (activeUser.role === 'super_admin' || activeUser.role === 'school_admin') && (
          <DatabaseManagementView
            lang={lang}
            user={activeUser}
            settings={settings}
            portalToken={portalSession?.token || null}
            initialSection={databaseSection}
            onDataChanged={() => {
              void refreshPortal();
            }}
          />
        )}

      {activeTab === 'library' &&
        hasPermission(activeUser, settings, 'library_access') && (
          <LibraryView
            lang={lang}
            user={activeUser}
            settings={settings}
            books={libraryBooks}
            myStudents={students}
            portalToken={portalSession?.token || null}
            isCredentialSession={isCredentialSession}
            onOpenSettings={() => setActiveTab('settings')}
          />
        )}

      {activeTab === 'myPortal' && (
        <PersonalPortalView
          lang={lang}
          user={activeUser}
          settings={settings}
          schoolSummary={unifiedSummary}
          myStudents={students}
          myTeachers={teachers}
          peerTeachers={fallbackPeerTeachers}
          qrTokens={qrTokens}
          attendance={attendance}
          evaluations={evaluations}
          examMarks={examMarks}
          fees={fees}
          notices={notices}
          messages={messages}
          portalToken={portalSession?.token || null}
          serverVapidPublicKey={serverCapabilities.vapidPublicKey}
          isOffline={isOffline}
          onPendingChanged={() => void refreshPending()}
          onStartDailyEval={(subject, classSection, date) =>
            handleStartDailyEval(subject, classSection, date, true)
          }
          onPortalMessageSent={refreshPortal}
          onOpenSettings={() => setActiveTab('settings')}
        />
      )}

      {showPushPrompt && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-sm w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 flex items-center justify-center shrink-0">
                  <Bell className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-950 dark:text-white">
                    {lang === 'bn' ? 'Notification Allow করবেন?' : 'Allow Notifications?'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {lang === 'bn'
                      ? 'তাৎক্ষণিক স্কুল সতর্কতা ও বার্তা পান'
                      : 'Receive instant school alerts & messages'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDismissPushPrompt}
                aria-label="Close"
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {lang === 'bn'
                ? 'উপস্থিতি (Entry/Exit), অনুপস্থিতি, দৈনিক মূল্যায়ন, জরুরি নোটিশ ও সরাসরি বার্তা ব্রাউজার বা মোবাইল বন্ধ থাকলেও সঙ্গে সঙ্গে পেতে Allow করুন।'
                : 'Enable push notifications to get Entry/Exit, attendance, evaluation, notice, and direct message alerts even when the browser is closed.'}
            </p>
            {(() => {
              const targetStu =
                students.find((s) => s.id === activeUser.linkedStudentId) ||
                (['student', 'parent'].includes(activeUser.role) ? students[0] : undefined);
              const targetTch =
                teachers.find(
                  (t) =>
                    t.id === activeUser.linkedTeacherId ||
                    t.ownerUid === activeUser.uid ||
                    (t.portalUserId && t.portalUserId === activeUser.userId)
                ) || undefined;
              const pCode = targetStu
                ? targetStu.studentCode || targetStu.id
                : targetTch
                  ? targetTch.teacherCode || targetTch.id
                  : activeUser.userId || activeUser.uid;
              const pName = targetStu
                ? targetStu.nameEn || targetStu.nameBn
                : targetTch
                  ? targetTch.nameEn || targetTch.nameBn
                  : activeUser.displayName || activeUser.userId;
              const hasPage = Boolean(cleanMessengerPageUsername(settings.messengerPageUsername));
              const mUrl = hasPage
                ? buildMessengerConnectUrl(settings.messengerPageUsername, pCode, pName)
                : '';
              const previewText = [pCode, pName].filter(Boolean).join(' ');
              return (
                <div className="space-y-2 pt-1">
                  {mUrl ? (
                    <a
                      href={mUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors text-center"
                    >
                      <MessageCircle className="w-4 h-4 shrink-0" />
                      <span>
                        {lang === 'bn'
                          ? 'Facebook Messenger এ মেসেজ পেতে Connect করুন'
                          : 'Connect Facebook Messenger for Alerts'}
                      </span>
                      <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-85" />
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setShowPushPrompt(false);
                        if (hasPermission(activeUser, settings, 'settings_manage')) {
                          setActiveTab('settings');
                        } else {
                          setActiveTab('myPortal');
                        }
                      }}
                      className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors text-center"
                    >
                      <MessageCircle className="w-4 h-4 shrink-0" />
                      <span>
                        {lang === 'bn'
                          ? 'Facebook Messenger এ মেসেজ পেতে Connect করুন'
                          : 'Connect Facebook Messenger for Alerts'}
                      </span>
                    </button>
                  )}
                  <p className="text-[11px] text-slate-500 text-center">
                    {lang === 'bn'
                      ? `Messenger খুললে "${previewText}" লেখা থাকবে — Send করলেই Connect হবে`
                      : `Opens Messenger with "${previewText}" pre-filled`}
                  </p>
                </div>
              );
            })()}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={handleDismissPushPrompt}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {lang === 'bn' ? 'Later (পরে)' : 'Later'}
              </button>
              <button
                type="button"
                disabled={pushPromptBusy}
                onClick={() => void handleAllowPushPrompt()}
                className="px-4 py-2 rounded-lg bg-emerald-900 hover:bg-emerald-800 text-white text-xs font-semibold disabled:opacity-50"
              >
                {pushPromptBusy ? '...' : lang === 'bn' ? 'Allow (অনুমতি দিন)' : 'Allow'}
              </button>
            </div>
          </div>
        </div>
      )}
    </WorkspaceShell>
    {messengerBootstrap?.notificationPreference?.showPopups !== false && (
      <OfficialAnnouncementPopup
        lang={lang}
        schoolNameBn={settings.nameBn}
        schoolNameEn={settings.nameEn}
        notifications={messengerBootstrap?.userNotifications || []}
        onDismissPopup={(id) => void handleDismissAnnouncementPopup(id)}
        onOpenNotification={(n) => void handleOpenPopupNotification(n)}
      />
    )}
    <CentralMessenger
      open={messengerOpen}
      onClose={() => setMessengerOpen(false)}
      lang={lang}
      user={activeUser}
      settings={settings}
      students={students}
      bootstrap={messengerBootstrap}
      loading={messengerLoading}
      isOffline={isOffline}
      portalDarkMode={darkMode}
      onTogglePortalDarkMode={() => setDarkMode((d) => !d)}
      initialCategory={messengerInitialCategory}
      initialConversationId={messengerInitialConversationId}
      onRefresh={(silent, full) => refreshMessenger(Boolean(silent), Boolean(full))}
      onPatchBootstrap={(updater) => {
        setMessengerBootstrap((prev) => {
          if (!prev) return prev;
          const next = updater(prev);
          if (activeUserRef.current?.uid) {
            void saveMessengerCache(activeUserRef.current.uid, next);
          }
          return next;
        });
      }}
      getAuthHeaders={getCentralAuthHeaders}
    />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <SchoolAppContent />
    </ErrorBoundary>
  );
}
