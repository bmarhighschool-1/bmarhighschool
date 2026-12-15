import { useCallback, useEffect, useRef, useState } from 'react';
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
  getCachedSnapshot,
  listPendingOperations,
  updateOperationStatus,
  type PendingOperation,
} from './lib/offlineSync';
import { getDefaultTabForUser, hasPermission } from './lib/permissions';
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
  type StudentFee,
  type StudentPrivateRecord,
  type StudentPublicProfile,
  type TeacherPrivateRecord,
  type TeacherPublicProfile,
  type UserAccount,
} from './types/school';
 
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
  const [portalSession, setPortalSession] = useState<{
    token: string;
    user: UserAccount;
  } | null>(null);
 
  const [settings, setSettings] = useState<SchoolSettings>(DEFAULT_SCHOOL_SETTINGS);
  const [banners, setBanners] = useState<HomeBanner[]>(DEFAULT_DEMO_BANNERS);
  const [notices, setNotices] = useState<Notice[]>(DEFAULT_DEMO_NOTICES);
  const [studentsPublic, setStudentsPublic] = useState<StudentPublicProfile[]>(
    DEFAULT_DEMO_STUDENTS_PUBLIC
  রিবর্তন ২.১ — src/App.tsx (লাইন ১১৮ থেকে ১২১ ডিলিট করে নিচের কোড বসান):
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
      window.location.pathname + window.location.search
    );
  }, [mode, activeTab, activeUser]);
 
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
      const [cSettings, cBanners, cNotices, cStuPub, cTchPub, cPending] = await Promise.all([
        getCachedSnapshot<SchoolSettings>('settings'),
        getCachedSnapshot<HomeBanner[]>('banners'),
        getCachedSnapshot<Notice[]>('notices'),
        getCachedSnapshot<StudentPublicProfile[]>('studentsPublic'),
        getCachedSnapshot<TeacherPublicProfile[]>('teachersPublic'),
        listPendingOperations(),
      ]);
      if (cSettings) setSettings(cSettings);
      if (cBanners && cBanners.length > 0) setBanners(cBanners);
      if (cNotices && cNotices.length > 0) setNotices(cNotices);
      if (cStuPub && cStuPub.length > 0) setStudentsPublic(cStuPub);
      if (cTchPub && cTchPub.length > 0) setTeachersPublic(cTchPub);
      setPendingOps(cPending);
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
    const ops = await listPendingOperations();
    setPendingOps(ops.filter((o) => o.status !== 'Synced'));
  }, []);
 
  const handleSyncNow = useCallback(async () => {
    if (!navigator.onLine || !firebaseUser || !isFirebaseConfigured || !db) return;
    const ops = await listPendingOperations();
    const toSync = ops.filter((o) => o.status === 'Pending' || o.status === 'Failed');
    if (toSync.length === 0) return;
 
    setSyncing(true);
    try {
      for (const op of toSync) {
        await updateOperationStatus(op.operationId, 'Syncing');
        try {
          const batch = writeBatch(db);
          const now = serverTimestamp();
          if (op.type === 'attendance') {
            batch.set(doc(db, 'attendance_events', op.docId), {
              ...op.payload,
              createdAt: now,
            });
          } else {
            batch.set(doc(db, 'daily_evaluations', op.docId), {
              ...op.payload,
              createdAt: now,
              updatedAt: now,
            });
          }
          await batch.commit();
          await updateOperationStatus(op.operationId, 'Synced');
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
    } finally {
      setSyncing(false);
    }
  }, [firebaseUser, refreshPending]);
 
  useEffect(() => {
    if (!isOffline && firebaseUser) {
      void handleSyncNow();
    }
  }, [isOffline, firebaseUser, handleSyncNow]);
 
  // Auth listener & server-verified Super Admin authorization
  useEffect(() => {
    if (!isFirebaseConfigured || !auth || !db) {
      setAuthReady(true);
      return;
    }
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (!fbUser) {
        setUserAccount(null);
        setAuthReady(true);
        setMode((prev) => (portalSession ? prev : 'public'));
        return;
      }
 
      try {
        let serverSession: {
          isSuperAdmin?: boolean;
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
 
        const isServerSuperAdmin = Boolean(serverSession.isSuperAdmin && fbUser.emailVerified);
        const superAdminConfigured = serverSession.superAdminConfigured ?? true;
        if (typeof serverSession.superAdminConfigured === 'boolean') {
          setServerCapabilities((prev) => ({
            ...prev,
            superAdminConfigured: serverSession.superAdminConfigured,
          }));
        }
 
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
          const account: UserAccount = { ...snapData };
          if (isServerSuperAdmin) {
            if (account.role !== 'super_admin') {
              account.role = 'super_admin';
              await updateDoc(userRef, {
                role: 'super_admin',
                updatedAt: serverTimestamp(),
              }).catch(() => {});
            }
            const adminRef = doc(db, 'admins', fbUser.uid);
            const adminSnap = await getDoc(adminRef).catch(() => null);
            if (!adminSnap || !adminSnap.exists()) {
              await setDoc(adminRef, {
                uid: fbUser.uid,
                email: fbUser.email || '',
                createdAt: serverTimestamp(),
              }).catch(() => {});
            }
          } else if (superAdminConfigured && account.role === 'super_admin') {
            // Ensure only SUPER_ADMIN_EMAIL holds super_admin privilege
            account.role = 'school_admin';
          }
          setUserAccount(account);
          setPortalSession(null);
          setActiveTab(getDefaultTabForUser(account, settingsRef.current));
        } else {
          const initialRole = isServerSuperAdmin ? 'super_admin' : 'student';
          const newAccount: UserAccount = {
            uid: fbUser.uid,
            displayName: fbUser.displayName || fbUser.email || 'School User',
            email: fbUser.email || '',
            role: initialRole,
            photoUrl: fbUser.photoURL || '',
          };
          let clientBootstrapError = false;
          try {
            await setDoc(userRef, {
              ...newAccount,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            if (isServerSuperAdmin) {
              await setDoc(doc(db, 'admins', fbUser.uid), {
                uid: fbUser.uid,
                email: newAccount.email,
                createdAt: serverTimestamp(),
              }).catch(() => {});
            }
          } catch {
            clientBootstrapError = true;
          }
          if (isServerSuperAdmin && clientBootstrapError && !serverSession.firestoreSynced) {
            setAuthBannerMsg(
              `Primary Super Admin (${fbUser.email}) verified via SUPER_ADMIN_EMAIL. Add FIREBASE_SERVICE_ACCOUNT_JSON to Cloudflare Secrets (or create admins/${fbUser.uid} in Firestore) to enable Firestore writes.`
            );
          }
          setUserAccount(newAccount);
          setPortalSession(null);
          setActiveTab(getDefaultTabForUser(newAccount, settingsRef.current));
        }
      } catch (err) {
        console.error('Auth initialization warning:', err);
      } finally {
        setAuthReady(true);
      }
    });
    return unsub;
  }, []);
 
  // Public collections listeners (zero PII)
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
 
    const unsubBanners = onSnapshot(
      query(collection(db, 'home_banners'), limit(20)),
      (snap) => {
        if (!snap.empty) {
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as HomeBanner);
          setBanners(list);
          void cacheCoreSchoolData({ banners: list });
        }
      },
      (err) => console.warn('Public banners listener warning:', err)
    );
 
    const unsubStuPub = onSnapshot(
      query(collection(db, 'student_public_profiles'), limit(50)),
      (snap) => {
        if (!snap.empty) {
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as StudentPublicProfile);
          setStudentsPublic(list);
          void cacheCoreSchoolData({ studentsPublic: list });
        }
      },
      (err) => console.warn('Public students listener warning:', err)
    );
 
    const unsubTchPub = onSnapshot(
      query(collection(db, 'teacher_public_profiles'), limit(50)),
      (snap) => {
        if (!snap.empty) {
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as TeacherPublicProfile);
          setTeachersPublic(list);
          void cacheCoreSchoolData({ teachersPublic: list });
        }
      },
      (err) => console.warn('Public teachers listener warning:', err)
    );
 
    const unsubPubLib = onSnapshot(
      query(
        collection(db, 'library_books'),
        where('published', '==', true),
        where('visibility', '==', 'Public'),
        limit(40)
      ),
      (snap) => {
        setPublicLibraryBooks(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as LibraryBook));
      },
      (err) => console.warn('Public library listener warning:', err)
    );
 
    return () => {
      unsubSettings();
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
      ? query(collection(db, 'notices'), limit(50))
      : userAccount && role !== 'scanner'
        ? query(
            collection(db, 'notices'),
            where('audience', 'in', ['All', 'Students', 'Guardians']),
            limit(50)
          )
        : query(collection(db, 'notices'), where('audience', '==', 'All'), limit(30));
 
    const unsub = onSnapshot(
      noticesQ,
      (snap) => {
        if (!snap.empty) {
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Notice);
          setNotices(list);
          void cacheCoreSchoolData({ notices: list });
        }
      },
      (err) => console.warn('Notices listener warning:', err)
    );
    return unsub;
  }, [userAccount, portalSession]);
 
  // Role-gated authenticated listeners
  useEffect(() => {
    if (!authReady || !firebaseUser || !userAccount || portalSession || !isFirebaseConfigured || !db) return;
 
    const uid = firebaseUser.uid;
    const role = userAccount.role;
    const unsubs: (() => void)[] = [];
 
    // Dedicated Scanner Device account: QR scan + device status + attendance only (zero student/teacher PII)
    if (role === 'scanner') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'qr_tokens'), limit(80)),
          (s) => {
            const list = s.docs.map((d) => ({ id: d.id, ...d.data() }) as QrToken);
            setQrTokens(list);
            void cacheCoreSchoolData({ qrTokens: list });
          },
          (e) => handleFirestoreError(e, OperationType.LIST, 'qr_tokens')
        ),
        onSnapshot(
          query(collection(db, 'scanner_devices'), limit(20)),
          (s) => setScanners(s.docs.map((d) => ({ id: d.id, ...d.data() }) as ScannerDevice)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'scanner_devices')
        ),
        onSnapshot(
          query(collection(db, 'attendance_events'), limit(120)),
          (s) => setAttendance(s.docs.map((d) => ({ id: d.id, ...d.data() }) as AttendanceEvent)),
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
    const isStaff = isTeacher || isAccountant || role === 'receptionist';
    const isParent = role === 'parent';
    const ownershipField = isParent ? 'parentUid' : 'ownerUid';
 
    // Students
    const stuQ = isStaff
      ? query(collection(db, 'students'), limit(250))
      : query(collection(db, 'students'), where(ownershipField, '==', uid), limit(15));
    unsubs.push(
      onSnapshot(
        stuQ,
        (s) => setStudents(s.docs.map((d) => ({ id: d.id, ...d.data() }) as StudentPrivateRecord)),
        (e) => handleFirestoreError(e, OperationType.LIST, 'students')
      )
    );
 
    // Attendance
    const attQ = isStaff
      ? query(collection(db, 'attendance_events'), limit(250))
      : query(collection(db, 'attendance_events'), where(ownershipField, '==', uid), limit(50));
    unsubs.push(
      onSnapshot(
        attQ,
        (s) => setAttendance(s.docs.map((d) => ({ id: d.id, ...d.data() }) as AttendanceEvent)),
        (e) => handleFirestoreError(e, OperationType.LIST, 'attendance_events')
      )
    );
 
    // Daily Evaluations
    const evalQ = isStaff
      ? query(collection(db, 'daily_evaluations'), limit(250))
      : query(collection(db, 'daily_evaluations'), where(ownershipField, '==', uid), limit(50));
    unsubs.push(
      onSnapshot(
        evalQ,
        (s) => setEvaluations(s.docs.map((d) => ({ id: d.id, ...d.data() }) as DailyEvaluation)),
        (e) => handleFirestoreError(e, OperationType.LIST, 'daily_evaluations')
      )
    );
 
    // Exam Marks
    const marksQ = isTeacher
      ? query(collection(db, 'exam_marks'), limit(80))
      : query(
          collection(db, 'exam_marks'),
          where('published', '==', true),
          where(ownershipField, '==', uid),
          limit(50)
        );
    unsubs.push(
      onSnapshot(
        marksQ,
        (s) => setExamMarks(s.docs.map((d) => ({ id: d.id, ...d.data() }) as ExamMark)),
        (e) => handleFirestoreError(e, OperationType.LIST, 'exam_marks')
      )
    );
 
    // Fees
    if (isAccountant || role === 'receptionist' || !isStaff) {
      const feesQ =
        isAccountant || role === 'receptionist'
          ? query(collection(db, 'student_fees'), limit(80))
          : query(collection(db, 'student_fees'), where(ownershipField, '==', uid), limit(50));
      unsubs.push(
        onSnapshot(
          feesQ,
          (s) => setFees(s.docs.map((d) => ({ id: d.id, ...d.data() }) as StudentFee)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'student_fees')
        )
      );
    }
 
    // QR tokens (Staff see all; linked student/teacher owner sees own)
    if (isStaff) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'qr_tokens'), limit(80)),
          (s) => {
            const list = s.docs.map((d) => ({ id: d.id, ...d.data() }) as QrToken);
            setQrTokens(list);
            void cacheCoreSchoolData({ qrTokens: list });
          },
          (e) => handleFirestoreError(e, OperationType.LIST, 'qr_tokens')
        ),
        onSnapshot(
          query(collection(db, 'scanner_devices'), limit(20)),
          (s) => setScanners(s.docs.map((d) => ({ id: d.id, ...d.data() }) as ScannerDevice)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'scanner_devices')
        ),
        onSnapshot(
          query(collection(db, 'notification_queue'), limit(80)),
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
          query(collection(db, 'qr_tokens'), where('ownerUid', '==', uid), limit(10)),
          (s) => setQrTokens(s.docs.map((d) => ({ id: d.id, ...d.data() }) as QrToken)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'qr_tokens')
        )
      );
    }
 
    // Teachers (Head/Admin see all; other staff see own linked teacher record)
    if (isHead) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'teachers'), limit(80)),
          (s) =>
            setTeachers(s.docs.map((d) => ({ id: d.id, ...d.data() }) as TeacherPrivateRecord)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'teachers')
        ),
        onSnapshot(
          query(collection(db, 'audit_logs'), limit(100)),
          (s) => setAuditLogs(s.docs.map((d) => ({ id: d.id, ...d.data() }) as AuditLog)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'audit_logs')
        )
      );
    } else if (isStaff) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'teachers'), where('ownerUid', '==', uid), limit(5)),
          (s) =>
            setTeachers(s.docs.map((d) => ({ id: d.id, ...d.data() }) as TeacherPrivateRecord)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'teachers')
        )
      );
    }
 
    // Messages listener
    if (isHead) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'messages'), orderBy('createdAt', 'desc'), limit(150)),
          (s) => setMessages(s.docs.map((d) => ({ id: d.id, ...d.data() }) as SchoolMessage)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'messages')
        )
      );
    } else {
      const msgMap = new Map<string, Map<string, SchoolMessage>>();
      const mergeMsgs = (bucket: string, snapDocs: SchoolMessage[]) => {
        const b = new Map<string, SchoolMessage>();
        snapDocs.forEach((m) => b.set(m.id, m));
        msgMap.set(bucket, b);
        const combined = new Map<string, SchoolMessage>();
        msgMap.forEach((m) => m.forEach((v, k) => combined.set(k, v)));
        setMessages(Array.from(combined.values()));
      };
      unsubs.push(
        onSnapshot(
          query(collection(db, 'messages'), where('recipientUid', '==', uid), limit(30)),
          (s) => mergeMsgs('rec', s.docs.map((d) => ({ id: d.id, ...d.data() }) as SchoolMessage)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'messages')
        ),
        onSnapshot(
          query(collection(db, 'messages'), where('senderUid', '==', uid), limit(30)),
          (s) => mergeMsgs('snd', s.docs.map((d) => ({ id: d.id, ...d.data() }) as SchoolMessage)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'messages')
        )
      );
      if (isStaff) {
        unsubs.push(
          onSnapshot(
            query(collection(db, 'messages'), where('recipientType', '==', 'all_staff'), limit(30)),
            (s) => mergeMsgs('all', s.docs.map((d) => ({ id: d.id, ...d.data() }) as SchoolMessage)),
            (e) => handleFirestoreError(e, OperationType.LIST, 'messages')
          )
        );
      } else if (userAccount.linkedStudentId) {
        unsubs.push(
          onSnapshot(
            query(
              collection(db, 'messages'),
              where('recipientId', '==', userAccount.linkedStudentId),
              limit(30)
            ),
            (s) => mergeMsgs('stu', s.docs.map((d) => ({ id: d.id, ...d.data() }) as SchoolMessage)),
            (e) => handleFirestoreError(e, OperationType.LIST, 'messages')
          )
        );
      }
    }
 
    if (isAccountant) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'finance_ledger'), limit(80)),
          (s) =>
            setLedger(s.docs.map((d) => ({ id: d.id, ...d.data() }) as FinanceLedgerEntry)),
          (e) => handleFirestoreError(e, OperationType.LIST, 'finance_ledger')
        )
      );
    }
 
    if (isAdmin) {
      let cancelled = false;
      let usersUnsubscribe: (() => void) | null = null;
 
      const listenToUsers = () => {
        if (cancelled || usersUnsubscribe) return;
        // The registry is synced by the Primary Super Admin; show every registered user.
        usersUnsubscribe = onSnapshot(
          collection(db, 'users'),
          (snapshot) => {
            const allUsers = snapshot.docs.map((item) => ({
              ...item.data(),
              uid: String(item.data().uid || item.id),
            }) as UserAccount);
            setUsersList(allUsers);
          },
          (error) => handleFirestoreError(error, OperationType.LIST, 'users')
        );
      };
 
      const syncFirebaseAuthUsers = async () => {
        // Only the Primary Super Admin may enumerate Firebase Authentication accounts.
        if (userAccount.role !== 'super_admin') {
          listenToUsers();
          return;
        }
        try {
          const idToken = await firebaseUser.getIdToken();
          const response = await fetch('/api/admin/firebase-users', {
            method: 'GET',
            headers: { Authorization: `Bearer ${idToken}` },
            cache: 'no-store',
          });
          const result = (await response.json().catch(() => ({}))) as {
            ok?: boolean;
            count?: number;
            error?: string;
          };
          if (!response.ok || !result.ok) {
            throw new Error(result.error || 'Firebase Authentication User list could not be synchronized.');
          }
          if (!cancelled) listenToUsers();
        } catch (error) {
          if (!cancelled) {
            console.error('Firebase Auth directory sync failed:', error);
            setAuthBannerMsg(
              error instanceof Error
                ? `Firebase User তালিকা লোড হয়নি: ${error.message}`
                : 'Firebase User তালিকা লোড হয়নি। Cloudflare Secret ও permissions পরীক্ষা করুন।'
            );
            // Still show registry entries already present in Firestore.
            listenToUsers();
          }
        }
      };
 
      void syncFirebaseAuthUsers();
      unsubs.push(() => {
        cancelled = true;
        if (usersUnsubscribe) usersUnsubscribe();
      });
    }
 
    // Library Books
    const libQ = isStaff
      ? query(collection(db, 'library_books'), limit(80))
      : query(
          collection(db, 'library_books'),
          where('published', '==', true),
          where('visibility', 'in', ['Public', 'All', 'Students', 'Specific_Class']),
          limit(60)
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
          query(collection(db, 'guardian_messenger'), limit(150)),
          (s) =>
            setGuardianMessengerRecords(
              s.docs.map((d) => ({ id: d.id, ...d.data() }) as GuardianMessengerRecord)
            ),
          (e) => handleFirestoreError(e, OperationType.LIST, 'guardian_messenger')
        ),
        onSnapshot(
          query(collection(db, 'messenger_logs'), orderBy('createdAt', 'desc'), limit(120)),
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
  }, [authReady, firebaseUser, userAccount, portalSession]);
 
  // Staff/Admin: Sync school snapshot to server for ID+Password portal logins & flush pending credential writes
  useEffect(() => {
    if (!firebaseUser || !userAccount || portalSession || isOffline) return;
    const role = userAccount.role;
    const isAdmin = role === 'super_admin' || role === 'school_admin';
    const isHead = isAdmin || role === 'head_teacher';
    const isTeacher = isHead || role === 'teacher';
    const isAccountant = isHead || role === 'accountant';
    const isStaff = isTeacher || isAccountant || role === 'receptionist';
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
            batch.set(
              doc(db, 'school_settings', 'main'),
              { ...cleanBase, updatedBy: firebaseUser.uid, updatedAt: now },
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
    if (data.settings) setSettings(data.settings);
    if (Array.isArray(data.students)) setStudents(data.students);
    if (Array.isArray(data.teachers)) setTeachers(data.teachers);
    if (Array.isArray(data.peerTeachers)) setPeerTeachers(data.peerTeachers);
    if (Array.isArray(data.qrTokens)) setQrTokens(data.qrTokens);
    if (Array.isArray(data.scanners)) setScanners(data.scanners);
    if (Array.isArray(data.attendance)) setAttendance(data.attendance);
    if (Array.isArray(data.evaluations)) setEvaluations(data.evaluations);
    if (Array.isArray(data.examMarks)) setExamMarks(data.examMarks);
    if (Array.isArray(data.fees)) setFees(data.fees);
    if (Array.isArray(data.ledger)) setLedger(data.ledger);
    if (Array.isArray(data.banners) && data.banners.length > 0) setBanners(data.banners);
    if (Array.isArray(data.notices) && data.notices.length > 0) setNotices(data.notices);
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
        setPortalSession({ token: data.token, user: data.user });
        const loaded = await fetchPortalData(data.token);
        setActiveTab(getDefaultTabForUser(data.user, loaded?.settings || settingsRef.current));
        setMode('workspace');
        return null;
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
 
  const handleSignOut = async () => {
    setAuthBannerMsg(null);
    if (portalSession) {
      setPortalSession(null);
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
      ? peerTeachers
      : isHeadOrAdmin
        ? teachers
        : teachersPublic.map((tp) => ({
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
          banners={banners}
          notices={notices}
          studentsPublic={studentsPublic}
          teachersPublic={teachersPublic}
          publicBooks={publicLibraryBooks}
          user={activeUser}
          isOffline={isOffline}
          firebaseConfigured={serverCapabilities.firebaseConfigured ?? isFirebaseConfigured}
          superAdminConfigured={serverCapabilities.superAdminConfigured ?? true}
          onSignInClick={handleGoogleSignIn}
          onCredentialLogin={handleCredentialLogin}
          onOpenPortal={() => setMode('workspace')}
        />
      </>
    );
  }
 
  return (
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
      pendingCount={pendingOps.length}
      isCredentialSession={isCredentialSession}
      onBackToPublic={() => setMode('public')}
      onSignOut={() => void handleSignOut()}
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
          onSyncNow={() => void handleSyncNow()}
          onSeedDemo={() => void handleSeedDemo()}
          onNavigate={(tab) => setActiveTab(tab as WorkspaceTab)}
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
      ট করে নিচের কোড বসান):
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
            onCapabilitiesChange={setServerCapabilities}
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
                  প চালুর সময় সেভ করা সেশনের ডাটা অটো-লোড হওয়ার জন্য ঠিক এর উপরে useEffect যুক্ত করুন):
  useEffect(() => {
    if (!portalSession?.token) return;
    void fetchPortalData(portalSession.token).then((loaded) => {
      if (loaded === null && navigator.onLine) {
        // টোকেন মেয়াদোত্তীর্ণ হলে কেবল তখনই ক্লিয়ার হবে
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
    try {
      window.localStorage.removeItem(PORTAL_SESSION_STORAGE_KEY);
    } catch {
      // ignore
    }
    if (portalSession) {
      setPortalSession(null);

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
  );
}
 
export default function App() {
  return (
    <ErrorBoundary>
      <SchoolAppContent />
    </ErrorBoundary>
  );
}
