import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Building2,
  Check,
  CheckCheck,
  ChevronUp,
  Clock,
  GraduationCap,
  Info,
  Lock,
  Megaphone,
  MessageCircle,
  Moon,
  MoreVertical,
  Palette,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Shield,
  ShieldAlert,
  Sliders,
  Sun,
  Trash2,
  UserCheck,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  canCreateGroupChat,
  canInitiatePersonalChat,
  canSendClassBroadcast,
  countUnicodeWords,
  hasClipboardOrDragFiles,
  isAutomaticInboxCategory,
  MAX_MESSENGER_WORDS,
  MESSENGER_CATEGORY_LIST,
  normalizeClassToken,
  validateTextOnlyMessage,
} from '../lib/messagePolicy';
import {
  normalizeVolumePercent,
  playMessengerSound,
  SOUND_PRESET_OPTIONS,
  unlockMessengerAudio,
} from '../lib/messengerSound';
import {
  enqueuePendingMessengerMessage,
  listPendingMessengerMessages,
  removePendingMessengerMessage,
  resetPendingMessengerMessageForRetry,
  updatePendingMessengerMessageStatus,
  type PendingMessengerMessage,
} from '../lib/offlineSync';
import type {
  BlockedUserRecord,
  CentralMessengerBootstrapResponse,
  Language,
  MessageMuteSetting,
  MessengerCategory,
  MessengerConversation,
  MessengerDirectoryUser,
  MessengerMessageItem,
  MessengerMessagesPageResponse,
  MessengerNotificationsPageResponse,
  MessengerSoundPreset,
  MessengerThemeColor,
  MessengerThemeMode,
  NotificationPreferenceDoc,
  SchoolSettings,
  StudentPrivateRecord,
  UserAccount,
  UserNotificationItem,
} from '../types/school';

interface CentralMessengerProps {
  open: boolean;
  onClose: () => void;
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  students: StudentPrivateRecord[];
  bootstrap: CentralMessengerBootstrapResponse | null;
  loading: boolean;
  isOffline: boolean;
  portalDarkMode?: boolean;
  onTogglePortalDarkMode?: () => void;
  initialCategory?: MessengerCategory;
  initialConversationId?: string;
  onRefresh: (silent?: boolean, full?: boolean) => Promise<void>;
  onPatchBootstrap?: (
    updater: (prev: CentralMessengerBootstrapResponse) => CentralMessengerBootstrapResponse
  ) => void;
  getAuthHeaders: () => Promise<Record<string, string>>;
}

type MessengerRoleTab =
  | 'inbox'
  | 'personal_msg'
  | 'group_msg'
  | 'student_msg'
  | 'teacher_msg'
  | 'guardian_msg'
  | 'head_teacher'
  | 'school_admin'
  | 'class_msg';

type MessengerSettingsPanel = 'chat' | 'sound' | 'block' | 'appearance';

interface ThemePaletteSpec {
  id: MessengerThemeColor;
  labelBn: string;
  labelEn: string;
  swatchBg: string;
  headerBg: string;
  headerSubtext: string;
  headerHover: string;
  primaryBtn: string;
  tabActive: string;
  bubbleOut: string;
  ringFocus: string;
  accentText: string;
  accentSoftLight: string;
  accentSoftDark: string;
}

const THEME_PALETTES: Record<MessengerThemeColor, ThemePaletteSpec> = {
  emerald: {
    id: 'emerald',
    labelBn: 'সবুজ (Emerald)',
    labelEn: 'Emerald',
    swatchBg: 'bg-emerald-600',
    headerBg: 'bg-emerald-900',
    headerSubtext: 'text-emerald-200',
    headerHover: 'hover:bg-emerald-800',
    primaryBtn: 'bg-emerald-800 hover:bg-emerald-700 text-white',
    tabActive: 'bg-emerald-900 text-white',
    bubbleOut: 'bg-emerald-800 text-white',
    ringFocus: 'focus:ring-emerald-600',
    accentText: 'text-emerald-700',
    accentSoftLight: 'bg-emerald-50 border-emerald-200 text-emerald-900',
    accentSoftDark: 'bg-emerald-950/40 border-emerald-800/80 text-emerald-200',
  },
  blue: {
    id: 'blue',
    labelBn: 'নীল (Ocean Blue)',
    labelEn: 'Ocean Blue',
    swatchBg: 'bg-blue-600',
    headerBg: 'bg-blue-900',
    headerSubtext: 'text-blue-200',
    headerHover: 'hover:bg-blue-800',
    primaryBtn: 'bg-blue-700 hover:bg-blue-600 text-white',
    tabActive: 'bg-blue-900 text-white',
    bubbleOut: 'bg-blue-700 text-white',
    ringFocus: 'focus:ring-blue-600',
    accentText: 'text-blue-700',
    accentSoftLight: 'bg-blue-50 border-blue-200 text-blue-900',
    accentSoftDark: 'bg-blue-950/40 border-blue-800/80 text-blue-200',
  },
  indigo: {
    id: 'indigo',
    labelBn: 'ইন্ডিগো (Indigo)',
    labelEn: 'Indigo',
    swatchBg: 'bg-indigo-600',
    headerBg: 'bg-indigo-900',
    headerSubtext: 'text-indigo-200',
    headerHover: 'hover:bg-indigo-800',
    primaryBtn: 'bg-indigo-700 hover:bg-indigo-600 text-white',
    tabActive: 'bg-indigo-900 text-white',
    bubbleOut: 'bg-indigo-700 text-white',
    ringFocus: 'focus:ring-indigo-600',
    accentText: 'text-indigo-700',
    accentSoftLight: 'bg-indigo-50 border-indigo-200 text-indigo-900',
    accentSoftDark: 'bg-indigo-950/40 border-indigo-800/80 text-indigo-200',
  },
  teal: {
    id: 'teal',
    labelBn: 'টিল (Teal)',
    labelEn: 'Teal',
    swatchBg: 'bg-teal-600',
    headerBg: 'bg-teal-900',
    headerSubtext: 'text-teal-200',
    headerHover: 'hover:bg-teal-800',
    primaryBtn: 'bg-teal-700 hover:bg-teal-600 text-white',
    tabActive: 'bg-teal-900 text-white',
    bubbleOut: 'bg-teal-700 text-white',
    ringFocus: 'focus:ring-teal-600',
    accentText: 'text-teal-700',
    accentSoftLight: 'bg-teal-50 border-teal-200 text-teal-900',
    accentSoftDark: 'bg-teal-950/40 border-teal-800/80 text-teal-200',
  },
  rose: {
    id: 'rose',
    labelBn: 'রোজ (Crimson Rose)',
    labelEn: 'Crimson Rose',
    swatchBg: 'bg-rose-600',
    headerBg: 'bg-rose-900',
    headerSubtext: 'text-rose-200',
    headerHover: 'hover:bg-rose-800',
    primaryBtn: 'bg-rose-700 hover:bg-rose-600 text-white',
    tabActive: 'bg-rose-900 text-white',
    bubbleOut: 'bg-rose-700 text-white',
    ringFocus: 'focus:ring-rose-600',
    accentText: 'text-rose-700',
    accentSoftLight: 'bg-rose-50 border-rose-200 text-rose-900',
    accentSoftDark: 'bg-rose-950/40 border-rose-800/80 text-rose-200',
  },
};

function notifyMessengerSyncChannel() {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel('school_messenger_sync');
      bc.postMessage({ type: 'MESSENGER_UPDATED', at: Date.now() });
      bc.close();
    }
  } catch {
    // ignore
  }
}

export const CentralMessenger: React.FC<CentralMessengerProps> = ({
  open,
  onClose,
  lang,
  user,
  settings,
  students,
  bootstrap,
  loading,
  isOffline,
  portalDarkMode = false,
  onTogglePortalDarkMode,
  initialCategory = 'all',
  initialConversationId = '',
  onRefresh,
  onPatchBootstrap,
  getAuthHeaders,
}) => {
  const isSuperAdmin = user.role === 'super_admin';
  const isSchoolAdminRole = user.role === 'school_admin' || isSuperAdmin;
  const isHeadTeacherRole = user.role === 'head_teacher';
  const isAdminUser = isSchoolAdminRole || isHeadTeacherRole;
  const isStudentUser = user.role === 'student';
  const isParentUser = user.role === 'parent';
  const isTeacherUser = user.role === 'teacher';

  const myDeskAliases = useMemo(() => {
    const set = new Set<string>([user.uid]);
    if (isSchoolAdminRole) set.add('school_admin_desk');
    if (isHeadTeacherRole) set.add('head_teacher_desk');
    return set;
  }, [user.uid, isSchoolAdminRole, isHeadTeacherRole]);

  const defaultRoleTab = useCallback((): MessengerRoleTab => 'inbox', []);

  const [activeTab, setActiveTab] = useState<MessengerRoleTab>(defaultRoleTab);
  const [settingsPanel, setSettingsPanel] = useState<MessengerSettingsPanel | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const [inboxFolder, setInboxFolder] = useState<'all' | 'unread'>('all');
  const [selectedConvId, setSelectedConvId] = useState<string>(initialConversationId);
  const [inlineListConvId, setInlineListConvId] = useState<string>('');
  const [searchTerm, setSearchTerm] = useState('');
  const [blockSearchTerm, setBlockSearchTerm] = useState('');
  const [composerText, setComposerText] = useState('');
  const [composerError, setComposerError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [openingTarget, setOpeningTarget] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [loadingMoreNotifs, setLoadingMoreNotifs] = useState(false);
  const [retryingOfflineId, setRetryingOfflineId] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [pendingOfflineMsgs, setPendingOfflineMsgs] = useState<PendingMessengerMessage[]>([]);

  // Active Group Creation & Member Management State
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [newGroupTitle, setNewGroupTitle] = useState('');
  const [newGroupMemberSearch, setNewGroupMemberSearch] = useState('');
  const [selectedNewGroupMemberUids, setSelectedNewGroupMemberUids] = useState<string[]>([]);
  const [submittingGroup, setSubmittingGroup] = useState(false);
  const [showGroupMembersDrawer, setShowGroupMembersDrawer] = useState(false);
  const [addMemberUid, setAddMemberUid] = useState('');
  const [updatingMemberUid, setUpdatingMemberUid] = useState<string | null>(null);
  const [expandedSeenMsgId, setExpandedSeenMsgId] = useState<string | null>(null);

  // Cascading target selectors
  const [selectedStudentClass, setSelectedStudentClass] = useState('');
  const [selectedStudentUid, setSelectedStudentUid] = useState('');
  const [selectedTeacherUid, setSelectedTeacherUid] = useState('');
  const [selectedGuardianClass, setSelectedGuardianClass] = useState('');
  const [selectedGuardianStudentId, setSelectedGuardianStudentId] = useState('');

  // Class Message (Broadcast) state
  const [broadcastClass, setBroadcastClass] = useState('');
  const [broadcastSection, setBroadcastSection] = useState('');
  const [broadcastIncludeParents, setBroadcastIncludeParents] = useState(true);

  // Optimistic local overrides for instant UI feedback on Settings
  const [prefOverride, setPrefOverride] = useState<Partial<NotificationPreferenceDoc>>({});

  // Block confirmation state
  const [confirmBlockTarget, setConfirmBlockTarget] = useState<{
    uid: string;
    name: string;
    role: string;
  } | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const threadScrollRef = useRef<HTMLDivElement | null>(null);
  const wasNearBottomRef = useRef<boolean>(true);
  const forceScrollToBottomRef = useRef<boolean>(true);
  const preserveScrollRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  const prevConvIdForScrollRef = useRef<string>('');
  const lastAutoSeenKeyRef = useRef<string>('');
  const prevOpenRef = useRef<boolean>(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const openingTargetKeyRef = useRef<string>('');

  const conversations = useMemo(() => bootstrap?.conversations || [], [bootstrap?.conversations]);
  const messages = useMemo(() => bootstrap?.messages || [], [bootstrap?.messages]);
  const notifications = useMemo(
    () => bootstrap?.userNotifications || [],
    [bootstrap?.userNotifications]
  );
  const directory = useMemo(() => bootstrap?.directory || [], [bootstrap?.directory]);
  const blockedUsers: BlockedUserRecord[] = useMemo(
    () => bootstrap?.blockedUsers || [],
    [bootstrap?.blockedUsers]
  );
  const muteSettings: MessageMuteSetting[] = useMemo(
    () => bootstrap?.muteSettings || [],
    [bootstrap?.muteSettings]
  );
  const serverPrefs: NotificationPreferenceDoc | null =
    bootstrap?.notificationPreference || null;

  // Merged effective preferences
  const soundEnabled =
    prefOverride.soundEnabled !== undefined
      ? prefOverride.soundEnabled
      : serverPrefs?.soundEnabled !== false;
  const soundPreset: MessengerSoundPreset =
    prefOverride.soundPreset ||
    serverPrefs?.soundPreset ||
    serverPrefs?.selectedPreset ||
    'default_chime';
  const soundVolumePct = normalizeVolumePercent(
    typeof prefOverride.volume === 'number' ? prefOverride.volume : serverPrefs?.volume,
    75
  );
  const muteAll =
    prefOverride.muteAll !== undefined ? prefOverride.muteAll : Boolean(serverPrefs?.muteAll);
  const mutedCategories = useMemo(
    () => prefOverride.mutedCategories ?? serverPrefs?.mutedCategories ?? [],
    [prefOverride.mutedCategories, serverPrefs?.mutedCategories]
  );
  const themeMode: MessengerThemeMode =
    prefOverride.themeMode || serverPrefs?.themeMode || 'auto';
  const themeColor: MessengerThemeColor =
    prefOverride.themeColor && THEME_PALETTES[prefOverride.themeColor]
      ? prefOverride.themeColor
      : serverPrefs?.themeColor && THEME_PALETTES[serverPrefs.themeColor]
        ? serverPrefs.themeColor
        : 'emerald';
  const enterToSend =
    prefOverride.enterToSend !== undefined
      ? prefOverride.enterToSend
      : Boolean(serverPrefs?.enterToSend);
  const fontSize: 'sm' | 'md' | 'lg' =
    prefOverride.fontSize || serverPrefs?.fontSize || 'md';
  const showPopups =
    prefOverride.showPopups !== undefined
      ? prefOverride.showPopups
      : serverPrefs?.showPopups !== false;

  const isMessengerDark =
    themeMode === 'dark' ? true : themeMode === 'light' ? false : portalDarkMode;
  const palette = THEME_PALETTES[themeColor] || THEME_PALETTES.emerald;

  // Clear optimistic overrides once server preferences catch up
  useEffect(() => {
    setPrefOverride({});
  }, [serverPrefs?.updatedAt]);

  // Close 3-dot menu on outside click / Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  // Initialize ONLY when modal opens (false -> true) or explicit non-empty initialConversationId arrives.
  // NEVER reset activeTab/selectors on background bootstrap polling!
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) {
      setMenuOpen(false);
      return;
    }
    if (!wasOpen) {
      setSettingsPanel(null);
      setMenuOpen(false);
      setComposerError(null);
      setStatusNotice(null);
      setShowGroupMembersDrawer(false);
      setCreatingGroup(false);
      setExpandedSeenMsgId(null);
      setInboxFolder(initialCategory === 'unread' ? 'unread' : 'all');
      if (initialConversationId) {
        const conv = conversations.find((c) => c.id === initialConversationId);
        if (conv?.type === 'class_broadcast') {
          setActiveTab(canSendClassBroadcast(user.role) ? 'class_msg' : 'inbox');
          setInlineListConvId('');
        } else if (conv?.type === 'group') {
          setActiveTab('group_msg');
          setInlineListConvId(initialConversationId);
        } else {
          setActiveTab('personal_msg');
          setInlineListConvId(initialConversationId);
        }
        setSelectedConvId(initialConversationId);
      } else if (initialCategory === 'personal') {
        setActiveTab('personal_msg');
        setInlineListConvId('');
      } else if (initialCategory === 'group') {
        setActiveTab('group_msg');
        setInlineListConvId('');
      } else {
        setActiveTab('inbox');
        setInlineListConvId('');
      }
      forceScrollToBottomRef.current = true;
      void listPendingMessengerMessages().then(setPendingOfflineMsgs);
    }
  }, [open, initialCategory, initialConversationId, conversations, user.role]);

  // Keep offline queue fresh when bootstrap updates
  useEffect(() => {
    if (open) {
      void listPendingMessengerMessages().then(setPendingOfflineMsgs);
    }
  }, [open, bootstrap]);

  // Authoritative assigned classes for Teachers (no unrestricted fallback when empty)
  const authoritativeTeacherClasses = useMemo(() => {
    const raw =
      (bootstrap?.actor?.assignedClasses && bootstrap.actor.assignedClasses.length > 0
        ? bootstrap.actor.assignedClasses
        : user.assignedClasses) || [];
    const seen = new Map<string, string>();
    for (const c of raw) {
      const trimmed = String(c || '').trim();
      if (!trimmed) continue;
      const key = normalizeClassToken(trimmed);
      if (!seen.has(key)) seen.set(key, trimmed);
    }
    return Array.from(seen.values());
  }, [bootstrap?.actor?.assignedClasses, user.assignedClasses]);

  const authoritativeTeacherClassesNorm = useMemo(
    () => new Set(authoritativeTeacherClasses.map((c) => normalizeClassToken(c))),
    [authoritativeTeacherClasses]
  );

  // Available classes across directory + school settings + loaded students
  const allSchoolClasses = useMemo(() => {
    const set = new Set<string>();
    Object.keys(settings.classSubjects || {}).forEach((c) => {
      if (c && c.trim()) set.add(c.trim());
    });
    directory.forEach((d) => {
      if ((d.role === 'student' || d.role === 'parent') && d.className && d.className.trim()) {
        set.add(d.className.trim());
      }
    });
    students.forEach((s) => {
      if (s.status === 'Active' && s.className && s.className.trim()) {
        set.add(s.className.trim());
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [settings.classSubjects, directory, students]);

  // Selectable classes for Student/Guardian messaging: Teachers strictly restricted to assignedClasses
  const selectableStudentClasses = useMemo(() => {
    if (!isTeacherUser) return allSchoolClasses;
    if (authoritativeTeacherClasses.length === 0) return [];
    const matched = allSchoolClasses.filter((c) =>
      authoritativeTeacherClassesNorm.has(normalizeClassToken(c))
    );
    const seenNorm = new Set(matched.map((c) => normalizeClassToken(c)));
    const combined = [...matched];
    for (const ac of authoritativeTeacherClasses) {
      if (!seenNorm.has(normalizeClassToken(ac))) combined.push(ac);
    }
    return combined.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [isTeacherUser, allSchoolClasses, authoritativeTeacherClasses, authoritativeTeacherClassesNorm]);

  // Default class for Student selector (Student's own class first if available)
  useEffect(() => {
    if (selectableStudentClasses.length === 0) {
      if (selectedStudentClass) setSelectedStudentClass('');
      return;
    }
    if (
      selectedStudentClass &&
      selectableStudentClasses.some(
        (c) => normalizeClassToken(c) === normalizeClassToken(selectedStudentClass)
      )
    ) {
      return;
    }
    if (isStudentUser) {
      const myDir = directory.find((d) => d.uid === user.uid || d.studentId === user.linkedStudentId);
      if (myDir?.className) {
        setSelectedStudentClass(myDir.className);
        return;
      }
      const myStu = students.find((s) => s.id === user.linkedStudentId);
      if (myStu?.className) {
        setSelectedStudentClass(myStu.className);
        return;
      }
    }
    setSelectedStudentClass(selectableStudentClasses[0]);
  }, [
    selectedStudentClass,
    selectableStudentClasses,
    isStudentUser,
    directory,
    user.uid,
    user.linkedStudentId,
    students,
  ]);

  useEffect(() => {
    if (selectableStudentClasses.length === 0) {
      if (selectedGuardianClass) setSelectedGuardianClass('');
      return;
    }
    if (
      selectedGuardianClass &&
      selectableStudentClasses.some(
        (c) => normalizeClassToken(c) === normalizeClassToken(selectedGuardianClass)
      )
    ) {
      return;
    }
    setSelectedGuardianClass(selectableStudentClasses[0]);
  }, [selectedGuardianClass, selectableStudentClasses]);

  // Students in selected class (strictly respecting Teacher assignedClasses)
  const studentsInSelectedClass = useMemo(() => {
    return directory
      .filter((d) => d.role === 'student' && d.uid !== user.uid)
      .filter((d) => {
        if (isTeacherUser && !authoritativeTeacherClassesNorm.has(normalizeClassToken(d.className))) {
          return false;
        }
        return !selectedStudentClass || normalizeClassToken(d.className) === normalizeClassToken(selectedStudentClass);
      })
      .sort((a, b) => {
        const ra = Number(a.roll || 999999);
        const rb = Number(b.roll || 999999);
        if (ra !== rb) return ra - rb;
        return (a.nameBn || a.nameEn).localeCompare(b.nameBn || b.nameEn);
      });
  }, [directory, user.uid, selectedStudentClass, isTeacherUser, authoritativeTeacherClassesNorm]);

  // Teachers / Staff directory options
  const teacherOptions = useMemo(() => {
    const allowedRoles = isStudentUser
      ? new Set(['teacher', 'head_teacher'])
      : new Set(['teacher', 'head_teacher', 'school_admin', 'super_admin', 'staff', 'accountant', 'receptionist']);
    return directory
      .filter(
        (d) =>
          d.uid !== user.uid &&
          d.uid !== 'school_admin_desk' &&
          d.uid !== 'head_teacher_desk' &&
          allowedRoles.has(String(d.role))
      )
      .sort((a, b) => {
        const priority = (r: string) => (r === 'head_teacher' ? 0 : r === 'teacher' ? 1 : 2);
        const pa = priority(String(a.role));
        const pb = priority(String(b.role));
        if (pa !== pb) return pa - pb;
        return (a.nameBn || a.nameEn).localeCompare(b.nameBn || b.nameEn);
      });
  }, [directory, user.uid, isStudentUser]);

  // Parent / Guardian Cascading Lookup: Class -> Student Name -> Verified Guardian Entry (no synthetic ghost UIDs)
  const guardianSelectableStudents = useMemo(() => {
    if (isTeacherUser && authoritativeTeacherClasses.length === 0) return [];
    const byStudentKey = new Map<
      string,
      {
        studentKey: string;
        studentName: string;
        roll: string;
        section: string;
        parentEntry: MessengerDirectoryUser | null;
      }
    >();

    // First index verified parent entries for the selected class
    directory
      .filter((d) => {
        if (d.role !== 'parent') return false;
        if (isTeacherUser && !authoritativeTeacherClassesNorm.has(normalizeClassToken(d.className))) {
          return false;
        }
        return !selectedGuardianClass || normalizeClassToken(d.className) === normalizeClassToken(selectedGuardianClass);
      })
      .forEach((p) => {
        const key = String(p.studentId || p.uid);
        const stuName =
          lang === 'bn'
            ? p.studentNameBn || p.studentNameEn || p.nameBn || p.nameEn
            : p.studentNameEn || p.studentNameBn || p.nameEn || p.nameBn;
        byStudentKey.set(key, {
          studentKey: key,
          studentName: stuName,
          roll: p.roll || '',
          section: p.section || '',
          parentEntry: p,
        });
      });

    // Show unlinked students cleanly with null parentEntry (never synthesize fake UIDs)
    directory
      .filter((d) => {
        if (d.role !== 'student') return false;
        if (isTeacherUser && !authoritativeTeacherClassesNorm.has(normalizeClassToken(d.className))) {
          return false;
        }
        return !selectedGuardianClass || normalizeClassToken(d.className) === normalizeClassToken(selectedGuardianClass);
      })
      .forEach((s) => {
        const key = String(s.studentId || s.uid);
        if (!byStudentKey.has(key)) {
          const matchingParent =
            directory.find(
              (p) =>
                p.role === 'parent' &&
                Boolean(s.studentId) &&
                p.studentId === s.studentId
            ) || null;
          byStudentKey.set(key, {
            studentKey: key,
            studentName: lang === 'bn' ? s.nameBn || s.nameEn : s.nameEn || s.nameBn,
            roll: s.roll || '',
            section: s.section || '',
            parentEntry: matchingParent,
          });
        }
      });

    return Array.from(byStudentKey.values()).sort((a, b) => {
      const ra = Number(a.roll || 999999);
      const rb = Number(b.roll || 999999);
      if (ra !== rb) return ra - rb;
      return a.studentName.localeCompare(b.studentName);
    });
  }, [
    directory,
    selectedGuardianClass,
    lang,
    isTeacherUser,
    authoritativeTeacherClasses.length,
    authoritativeTeacherClassesNorm,
  ]);

  const selectedGuardianOption = useMemo(
    () =>
      guardianSelectableStudents.find((item) => item.studentKey === selectedGuardianStudentId) ||
      null,
    [guardianSelectableStudents, selectedGuardianStudentId]
  );

  // Parent fixed targets: Head Teacher & School Admin
  const headTeacherTarget: MessengerDirectoryUser = useMemo(() => {
    const exactHeadTeacher = directory.find(
      (d) => d.role === 'head_teacher' && d.uid !== 'head_teacher_desk'
    );
    if (exactHeadTeacher) return exactHeadTeacher;
    const desk = directory.find((d) => d.uid === 'head_teacher_desk');
    if (desk) return desk;
    return {
      uid: 'head_teacher_desk',
      recordId: 'head_teacher_desk',
      role: 'head_teacher',
      nameBn: 'প্রধান শিক্ষক',
      nameEn: 'Head Teacher',
    };
  }, [directory]);

  const schoolAdminTarget: MessengerDirectoryUser = useMemo(() => {
    const desk = directory.find((d) => d.uid === 'school_admin_desk');
    if (desk) return desk;
    const exactAdmin = directory.find((d) => d.role === 'school_admin');
    if (exactAdmin) return exactAdmin;
    return {
      uid: 'school_admin_desk',
      recordId: 'school_admin_desk',
      role: 'school_admin',
      nameBn: 'স্কুল প্রশাসন (অ্যাডমিন)',
      nameEn: 'School Administration',
    };
  }, [directory]);

  // Class Message available classes (Admin/Head use all; Teacher strictly restricted to assignedClasses)
  const availableBroadcastClasses = useMemo(() => {
    if (isAdminUser) return allSchoolClasses;
    return selectableStudentClasses;
  }, [allSchoolClasses, isAdminUser, selectableStudentClasses]);

  useEffect(() => {
    if (availableBroadcastClasses.length === 0) {
      if (broadcastClass) setBroadcastClass('');
      return;
    }
    if (
      !broadcastClass ||
      !availableBroadcastClasses.some(
        (c) => normalizeClassToken(c) === normalizeClassToken(broadcastClass)
      )
    ) {
      setBroadcastClass(availableBroadcastClasses[0]);
    }
  }, [broadcastClass, availableBroadcastClasses]);

  const availableBroadcastSections = useMemo(() => {
    if (!broadcastClass) return [];
    const set = new Set<string>();
    students
      .filter((s) => normalizeClassToken(s.className) === normalizeClassToken(broadcastClass) && s.section)
      .forEach((s) => set.add(s.section));
    directory
      .filter(
        (d) =>
          d.role === 'student' &&
          normalizeClassToken(d.className) === normalizeClassToken(broadcastClass) &&
          d.section
      )
      .forEach((d) => {
        if (d.section) set.add(d.section);
      });
    return Array.from(set).sort();
  }, [students, directory, broadcastClass]);

  const broadcastRecipientPreview = useMemo(() => {
    if (!broadcastClass) return { studentCount: 0, parentCount: 0, total: 0 };
    const classNorm = normalizeClassToken(broadcastClass);
    const secNorm = broadcastSection ? normalizeClassToken(broadcastSection) : '';
    const allowParentCopy =
      broadcastIncludeParents &&
      settings.notificationPolicy?.allowTeacherClassBroadcastParentCopy !== false;

    const dirParents = directory.filter(
      (d) =>
        d.role === 'parent' &&
        normalizeClassToken(d.className) === classNorm &&
        (!secNorm || normalizeClassToken(d.section) === secNorm)
    );
    const dirStudents = directory.filter(
      (d) =>
        d.role === 'student' &&
        normalizeClassToken(d.className) === classNorm &&
        (!secNorm || normalizeClassToken(d.section) === secNorm)
    );

    const matchedFromStudents = students.filter(
      (s) =>
        s.status === 'Active' &&
        normalizeClassToken(s.className) === classNorm &&
        (!secNorm || normalizeClassToken(s.section) === secNorm)
    );

    if (matchedFromStudents.length > 0) {
      const studentUids = new Set(
        matchedFromStudents.map((s) => s.ownerUid || `cred_student_${s.id}`)
      );
      const uniqueParentUids = new Set<string>();
      if (allowParentCopy) {
        matchedFromStudents.forEach((s) => {
          if (s.parentUid) uniqueParentUids.add(s.parentUid);
          dirParents
            .filter((p) => p.studentId === s.id)
            .forEach((p) => uniqueParentUids.add(p.uid));
        });
      }
      const studentCount = studentUids.size;
      const parentCount = uniqueParentUids.size;
      return {
        studentCount,
        parentCount,
        total: studentCount + parentCount,
      };
    }

    const parentCount = allowParentCopy ? new Set(dirParents.map((p) => p.uid)).size : 0;
    const studentCount = new Set(dirStudents.map((d) => d.uid)).size;
    return {
      studentCount,
      parentCount,
      total: studentCount + parentCount,
    };
  }, [students, directory, broadcastClass, broadcastSection, broadcastIncludeParents, settings.notificationPolicy]);

  const markRead = useCallback(
    async (payload: {
      notificationIds?: string[];
      conversationId?: string;
      markAll?: boolean;
      dismissPopupOnly?: boolean;
    }) => {
      if (isOffline) return;
      try {
        const headers = await getAuthHeaders();
        if (!headers.Authorization) return;
        await fetch('/api/central-messenger/read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(payload),
        });
        notifyMessengerSyncChannel();
        await onRefresh(true);
      } catch {
        // ignore offline
      }
    },
    [isOffline, getAuthHeaders, onRefresh]
  );

  // Resolve or create direct conversation with a target user without resetting UI state
  const ensureDirectConversation = useCallback(
    async (target: { uid: string; role: string; name: string }) => {
      const key = `${target.uid}::${user.uid}`;
      const existing = conversations.find(
        (c) =>
          c.type === 'direct' &&
          c.participantUids.includes(target.uid) &&
          c.participantUids.some((u) => u === user.uid || (u !== target.uid && myDeskAliases.has(u)))
      );
      if (existing) {
        setSelectedConvId(existing.id);
        const convUnread = Array.from(myDeskAliases).reduce(
          (s, a) => s + Number(existing.unreadByUid?.[a] || 0),
          0
        );
        if (convUnread > 0) {
          void markRead({ conversationId: existing.id });
        }
        return;
      }
      if (openingTargetKeyRef.current === key) return;
      openingTargetKeyRef.current = key;
      setOpeningTarget(true);
      setStatusNotice(null);
      try {
        const headers = await getAuthHeaders();
        if (!headers.Authorization) return;
        const resp = await fetch('/api/central-messenger/conversation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({
            type: 'direct',
            targetUid: target.uid,
            targetRole: target.role,
            targetName: target.name,
          }),
        });
        const resJson = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
          conversation?: MessengerConversation;
          error?: string;
        };
        if (!resp.ok || !resJson.ok || !resJson.conversation) {
          setStatusNotice({
            ok: false,
            text:
              resJson.error ||
              (lang === 'bn' ? 'কথোপকথন শুরু করা যায়নি।' : 'Could not open conversation.'),
          });
          return;
        }
        setSelectedConvId(resJson.conversation.id);
        notifyMessengerSyncChannel();
        await onRefresh(true);
      } catch {
        setStatusNotice({
          ok: false,
          text: lang === 'bn' ? 'অফলাইন বা নেটওয়ার্ক ত্রুটি।' : 'Network/offline error.',
        });
      } finally {
        openingTargetKeyRef.current = '';
        setOpeningTarget(false);
      }
    },
    [conversations, user.uid, myDeskAliases, getAuthHeaders, lang, onRefresh, markRead]
  );

  const loadOlderMessages = useCallback(
    async (convId: string) => {
      const meta = bootstrap?.conversationMessageMeta?.[convId];
      if (!convId || !meta?.hasMore || !meta?.nextCursor || loadingOlderMessages || isOffline) return;
      if (threadScrollRef.current) {
        preserveScrollRef.current = {
          prevHeight: threadScrollRef.current.scrollHeight,
          prevTop: threadScrollRef.current.scrollTop,
        };
      }
      setLoadingOlderMessages(true);
      try {
        const headers = await getAuthHeaders();
        if (!headers.Authorization) return;
        const resp = await fetch(
          `/api/central-messenger/messages?conversationId=${encodeURIComponent(convId)}&cursor=${encodeURIComponent(meta.nextCursor)}&limit=40`,
          { headers }
        );
        if (!resp.ok) {
          preserveScrollRef.current = null;
          return;
        }
        const data = (await resp.json()) as MessengerMessagesPageResponse;
        if (!data.ok) {
          preserveScrollRef.current = null;
          return;
        }
        if (onPatchBootstrap) {
          onPatchBootstrap((prev) => {
            const byId = new Map(prev.messages.map((m) => [m.id, m]));
            for (const m of data.messages || []) byId.set(m.id, m);
            const merged = Array.from(byId.values()).sort((a, b) =>
              String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
            );
            return {
              ...prev,
              messages: merged,
              conversationMessageMeta: {
                ...(prev.conversationMessageMeta || {}),
                [convId]: {
                  hasMore: Boolean(data.hasMore),
                  nextCursor: data.nextCursor || null,
                },
              },
            };
          });
        }
      } catch {
        preserveScrollRef.current = null;
      } finally {
        setLoadingOlderMessages(false);
      }
    },
    [bootstrap?.conversationMessageMeta, loadingOlderMessages, isOffline, getAuthHeaders, onPatchBootstrap]
  );

  const loadMoreNotifications = useCallback(async () => {
    const meta = bootstrap?.notificationsMeta;
    if (!meta?.hasMore || !meta?.nextCursor || loadingMoreNotifs || isOffline) return;
    setLoadingMoreNotifs(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers.Authorization) return;
      const resp = await fetch(
        `/api/central-messenger/notifications?cursor=${encodeURIComponent(meta.nextCursor)}&limit=40`,
        { headers }
      );
      if (!resp.ok) return;
      const data = (await resp.json()) as MessengerNotificationsPageResponse;
      if (!data.ok) return;
      if (onPatchBootstrap) {
        onPatchBootstrap((prev) => {
          const byId = new Map(prev.userNotifications.map((n) => [n.id, n]));
          for (const n of data.notifications || []) byId.set(n.id, n);
          const merged = Array.from(byId.values()).sort((a, b) =>
            String(b.serverSyncTime || b.createdAt || '').localeCompare(
              String(a.serverSyncTime || a.createdAt || '')
            )
          );
          return {
            ...prev,
            userNotifications: merged,
            notificationsMeta: {
              hasMore: Boolean(data.hasMore),
              nextCursor: data.nextCursor || null,
            },
          };
        });
      }
    } catch {
      // ignore network failure
    } finally {
      setLoadingMoreNotifs(false);
    }
  }, [bootstrap?.notificationsMeta, loadingMoreNotifs, isOffline, getAuthHeaders, onPatchBootstrap]);

  const handleRetryOfflineMessage = useCallback(
    async (item: PendingMessengerMessage) => {
      if (retryingOfflineId) return;
      setRetryingOfflineId(item.clientMessageId);
      setStatusNotice(null);
      try {
        await resetPendingMessengerMessageForRetry(item.clientMessageId);
        setPendingOfflineMsgs(await listPendingMessengerMessages());
        if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
          setStatusNotice({
            ok: false,
            text: lang === 'bn' ? 'ইন্টারনেট সংযোগ নেই।' : 'Currently offline.',
          });
          return;
        }
        const headers = await getAuthHeaders();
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
        const resJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (resp.ok && resJson.ok) {
          await removePendingMessengerMessage(item.clientMessageId);
          setPendingOfflineMsgs(await listPendingMessengerMessages());
          notifyMessengerSyncChannel();
          await onRefresh(true, item.conversationType === 'class_broadcast');
        } else {
          await updatePendingMessengerMessageStatus(
            item.clientMessageId,
            'Failed',
            resJson.error || `Error ${resp.status}`
          );
          setPendingOfflineMsgs(await listPendingMessengerMessages());
        }
      } catch {
        await updatePendingMessengerMessageStatus(
          item.clientMessageId,
          'Failed',
          lang === 'bn' ? 'নেটওয়ার্ক ত্রুটি — আবার চেষ্টা করুন' : 'Network error — tap Retry'
        );
        setPendingOfflineMsgs(await listPendingMessengerMessages());
      } finally {
        setRetryingOfflineId(null);
      }
    },
    [retryingOfflineId, isOffline, getAuthHeaders, lang, onRefresh]
  );

  const handleDiscardOfflineMessage = useCallback(async (clientMessageId: string) => {
    await removePendingMessengerMessage(clientMessageId);
    setPendingOfflineMsgs(await listPendingMessengerMessages());
  }, []);

  // Sync active tab's selected target to selectedConvId automatically
  useEffect(() => {
    if (!open || settingsPanel !== null) return;

    if (activeTab === 'student_msg') {
      if (!selectedStudentUid) {
        setSelectedConvId('');
        return;
      }
      const stu = studentsInSelectedClass.find((s) => s.uid === selectedStudentUid);
      if (stu) {
        void ensureDirectConversation({
          uid: stu.uid,
          role: String(stu.role),
          name: lang === 'bn' ? stu.nameBn || stu.nameEn : stu.nameEn || stu.nameBn,
        });
      }
    } else if (activeTab === 'teacher_msg') {
      if (!selectedTeacherUid) {
        setSelectedConvId('');
        return;
      }
      const tch = teacherOptions.find((t) => t.uid === selectedTeacherUid);
      if (tch) {
        void ensureDirectConversation({
          uid: tch.uid,
          role: String(tch.role),
          name: lang === 'bn' ? tch.nameBn || tch.nameEn : tch.nameEn || tch.nameBn,
        });
      }
    } else if (activeTab === 'guardian_msg') {
      if (!selectedGuardianOption || !selectedGuardianOption.parentEntry) {
        setSelectedConvId('');
        return;
      }
      const p = selectedGuardianOption.parentEntry;
      void ensureDirectConversation({
        uid: p.uid,
        role: 'parent',
        name: lang === 'bn' ? p.nameBn || p.nameEn : p.nameEn || p.nameBn,
      });
    } else if (activeTab === 'head_teacher') {
      void ensureDirectConversation({
        uid: headTeacherTarget.uid,
        role: String(headTeacherTarget.role || 'head_teacher'),
        name:
          lang === 'bn'
            ? headTeacherTarget.nameBn || headTeacherTarget.nameEn
            : headTeacherTarget.nameEn || headTeacherTarget.nameBn,
      });
    } else if (activeTab === 'school_admin') {
      void ensureDirectConversation({
        uid: schoolAdminTarget.uid,
        role: String(schoolAdminTarget.role || 'school_admin'),
        name:
          lang === 'bn'
            ? schoolAdminTarget.nameBn || schoolAdminTarget.nameEn
            : schoolAdminTarget.nameEn || schoolAdminTarget.nameBn,
      });
    } else if (activeTab === 'personal_msg' || activeTab === 'group_msg') {
      setSelectedConvId(inlineListConvId);
    } else {
      setSelectedConvId('');
    }
  }, [
    open,
    settingsPanel,
    activeTab,
    selectedStudentUid,
    selectedTeacherUid,
    selectedGuardianOption,
    studentsInSelectedClass,
    teacherOptions,
    headTeacherTarget,
    schoolAdminTarget,
    inlineListConvId,
    lang,
    ensureDirectConversation,
  ]);

  // Automatic-only Inbox Notifications (Personal & Group messages NEVER appear in Inbox)
  const automaticInboxNotifications = useMemo(() => {
    return notifications.filter((n) => isAutomaticInboxCategory(n.category));
  }, [notifications]);

  const inboxUnseenCount = useMemo(
    () => automaticInboxNotifications.filter((n) => !n.read).length,
    [automaticInboxNotifications]
  );

  // Separate unread totals for Personal Messages and Group Messages
  const personalUnreadCount = useMemo(() => {
    let total = 0;
    for (const c of conversations) {
      if (c.type !== 'direct') continue;
      total += Array.from(myDeskAliases).reduce((sum, alias) => sum + Number(c.unreadByUid?.[alias] || 0), 0);
    }
    return total;
  }, [conversations, myDeskAliases]);

  const groupUnreadCount = useMemo(() => {
    let total = 0;
    for (const c of conversations) {
      if (c.type !== 'group') continue;
      total += Array.from(myDeskAliases).reduce((sum, alias) => sum + Number(c.unreadByUid?.[alias] || 0), 0);
    }
    return total;
  }, [conversations, myDeskAliases]);

  // Filtered Inbox Notifications (ONLY 2 Folders: All Messages & Unseen)
  const filteredInboxNotifications = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return automaticInboxNotifications
      .filter((n) => (inboxFolder === 'unread' ? !n.read : true))
      .filter((n) => {
        if (!q) return true;
        return (
          (n.titleBn || '').toLowerCase().includes(q) ||
          (n.titleEn || '').toLowerCase().includes(q) ||
          (n.bodyBn || '').toLowerCase().includes(q) ||
          (n.bodyEn || '').toLowerCase().includes(q) ||
          (n.senderName || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const ta = new Date(a.serverSyncTime || a.eventTime || 0).getTime();
        const tb = new Date(b.serverSyncTime || b.eventTime || 0).getTime();
        return tb - ta;
      });
  }, [automaticInboxNotifications, inboxFolder, searchTerm]);

  const personalConversations = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return conversations
      .filter((c) => c.type === 'direct')
      .filter((c) => {
        if (!q) return true;
        const names = Object.values(c.participantNames || {}).join(' ').toLowerCase();
        return (
          (c.title || '').toLowerCase().includes(q) ||
          (c.lastMessageText || '').toLowerCase().includes(q) ||
          names.includes(q)
        );
      })
      .sort(
        (a, b) =>
          new Date(b.lastMessageAt || b.updatedAt || 0).getTime() -
          new Date(a.lastMessageAt || a.updatedAt || 0).getTime()
      );
  }, [conversations, searchTerm]);

  const groupConversations = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return conversations
      .filter((c) => c.type === 'group')
      .filter((c) => {
        if (!q) return true;
        const names = Object.values(c.participantNames || {}).join(' ').toLowerCase();
        return (
          (c.title || '').toLowerCase().includes(q) ||
          (c.lastMessageText || '').toLowerCase().includes(q) ||
          names.includes(q)
        );
      })
      .sort(
        (a, b) =>
          new Date(b.lastMessageAt || b.updatedAt || 0).getTime() -
          new Date(a.lastMessageAt || a.updatedAt || 0).getTime()
      );
  }, [conversations, searchTerm]);

  const selectedConv: MessengerConversation | null = useMemo(
    () => conversations.find((c) => c.id === selectedConvId) || null,
    [conversations, selectedConvId]
  );

  const selectedConvMessages = useMemo(() => {
    if (!selectedConvId) return [];
    const serverMsgs = messages.filter((m) => m.conversationId === selectedConvId);
    const localQueued: MessengerMessageItem[] = pendingOfflineMsgs
      .filter((p) => p.conversationId === selectedConvId)
      .map((p) => ({
        id: p.clientMessageId,
        clientMessageId: p.clientMessageId,
        conversationId: p.conversationId,
        conversationType: p.conversationType,
        category: String(p.payload?.category || 'personal'),
        senderUid: p.senderUid || user.uid,
        senderName: p.senderName || user.displayName || user.userId || 'Me',
        senderRole: p.senderRole || user.role,
        text: p.text,
        wordCount: p.wordCount,
        deliveryStatus: 'pending',
        eventTime: p.clientCreatedAt,
        serverSyncTime: '',
        pendingOffline: p.status !== 'Failed',
        deliveryFailed: p.status === 'Failed',
        offlineStatus: p.status,
        offlineError: p.errorMessage,
        offlineRetryCount: p.retryCount,
        createdAt: p.clientCreatedAt,
      }));
    const seen = new Set(serverMsgs.map((m) => m.clientMessageId || m.id));
    const merged = [
      ...serverMsgs,
      ...localQueued.filter((l) => !seen.has(l.clientMessageId || l.id)),
    ];
    return merged.sort(
      (a, b) =>
        new Date(a.eventTime || a.createdAt || a.serverSyncTime || 0).getTime() -
        new Date(b.eventTime || b.createdAt || b.serverSyncTime || 0).getTime()
    );
  }, [selectedConvId, messages, pendingOfflineMsgs, user]);

  const lastMessageKey =
    selectedConvMessages.length > 0
      ? selectedConvMessages[selectedConvMessages.length - 1]?.id || ''
      : '';
  const firstMessageKey =
    selectedConvMessages.length > 0 ? selectedConvMessages[0]?.id || '' : '';

  // WhatsApp-style scroll behavior:
  // 1) Preserve exact scrollTop when older messages are prepended above.
  // 2) Auto-scroll to bottom on thread switch, after sending, or when new bottom message arrives while user is near bottom.
  useEffect(() => {
    const el = threadScrollRef.current;
    if (!el) return;

    if (preserveScrollRef.current) {
      const { prevHeight, prevTop } = preserveScrollRef.current;
      preserveScrollRef.current = null;
      const newHeight = el.scrollHeight;
      el.scrollTop = Math.max(0, newHeight - prevHeight + prevTop);
      return;
    }

    const convChanged = prevConvIdForScrollRef.current !== selectedConvId;
    prevConvIdForScrollRef.current = selectedConvId;

    if (convChanged || forceScrollToBottomRef.current || wasNearBottomRef.current) {
      forceScrollToBottomRef.current = false;
      threadEndRef.current?.scrollIntoView({ behavior: convChanged ? 'auto' : 'smooth' });
    }
  }, [selectedConvId, lastMessageKey, firstMessageKey, selectedConvMessages.length]);

  // Automatically mark unread incoming messages in the currently open thread as Seen
  useEffect(() => {
    if (!open || !selectedConvId || isOffline || settingsPanel !== null) return;
    const incomingUnread = selectedConvMessages.filter(
      (m) =>
        !m.pendingOffline &&
        !myDeskAliases.has(m.senderUid) &&
        !(Array.isArray(m.readByUids) && m.readByUids.includes(user.uid))
    );
    const convUnread = selectedConv
      ? Array.from(myDeskAliases).reduce((s, a) => s + Number(selectedConv.unreadByUid?.[a] || 0), 0)
      : 0;
    if (incomingUnread.length === 0 && convUnread === 0) return;

    const latestId = incomingUnread[incomingUnread.length - 1]?.id || `conv_${convUnread}`;
    const seenKey = `${selectedConvId}::${latestId}`;
    if (lastAutoSeenKeyRef.current === seenKey) return;
    lastAutoSeenKeyRef.current = seenKey;
    void markRead({ conversationId: selectedConvId });
  }, [
    open,
    selectedConvId,
    selectedConv,
    selectedConvMessages,
    isOffline,
    settingsPanel,
    myDeskAliases,
    user.uid,
    markRead,
  ]);

  const otherParticipantForDm = useMemo(() => {
    if (!selectedConv || selectedConv.type !== 'direct') return null;
    const otherUid =
      selectedConv.participantUids.find((u) => !myDeskAliases.has(u)) ||
      selectedConv.participantUids.find((u) => u !== user.uid) ||
      null;
    if (!otherUid) return null;
    const found = directory.find((d) => d.uid === otherUid);
    if (found) {
      return {
        uid: found.uid,
        name: lang === 'bn' ? found.nameBn || found.nameEn : found.nameEn || found.nameBn,
        role: String(found.role),
      };
    }
    return {
      uid: otherUid,
      name: selectedConv.participantNames?.[otherUid] || selectedConv.title || otherUid,
      role: selectedConv.participantRoles?.[otherUid] || 'student',
    };
  }, [selectedConv, user.uid, myDeskAliases, directory, lang]);

  const isOtherBlocked = useMemo(() => {
    if (!otherParticipantForDm) return false;
    return blockedUsers.some(
      (b) => b.active !== false && b.blockerUid === user.uid && b.blockedUid === otherParticipantForDm.uid
    );
  }, [blockedUsers, otherParticipantForDm, user.uid]);

  const isTargetProtectedFromBlock = (uid: string, role?: string) =>
    uid === 'school_admin_desk' ||
    uid === 'head_teacher_desk' ||
    ['super_admin', 'school_admin', 'head_teacher'].includes(String(role || ''));

  const isConvMuted = useCallback(
    (targetId: string) => {
      const m = muteSettings.find((x) => x.targetId === targetId);
      if (!m || (m.soundEnabled !== false && !m.muted)) return false;
      if (m.mutedUntil && new Date(m.mutedUntil).getTime() < Date.now()) return false;
      return true;
    },
    [muteSettings]
  );

  // Blockable directory users for Settings -> Block/Unblock
  const blockableDirectoryUsers = useMemo(() => {
    const blockedSet = new Set(
      blockedUsers
        .filter((b) => b.active !== false && b.blockerUid === user.uid)
        .map((b) => b.blockedUid)
    );
    const q = blockSearchTerm.trim().toLowerCase();
    return directory
      .filter((d) => d.uid !== user.uid && !blockedSet.has(d.uid) && !isTargetProtectedFromBlock(d.uid, String(d.role)))
      .filter((d) => canInitiatePersonalChat(user.role, d.role, settings.notificationPolicy))
      .filter((d) => {
        if (!q) return true;
        return (
          (d.nameBn || '').toLowerCase().includes(q) ||
          (d.nameEn || '').toLowerCase().includes(q) ||
          (d.className || '').toLowerCase().includes(q) ||
          String(d.role).toLowerCase().includes(q)
        );
      })
      .slice(0, 30);
  }, [directory, blockedUsers, user.uid, user.role, settings.notificationPolicy, blockSearchTerm]);

  const wordCount = useMemo(() => countUnicodeWords(composerText), [composerText]);
  const textValidation = useMemo(() => validateTextOnlyMessage(composerText), [composerText]);
  const isOverWordLimit = wordCount > MAX_MESSENGER_WORDS;
  const isNearWordLimit = wordCount >= 180 && wordCount <= MAX_MESSENGER_WORDS;

  const eligibleGroupDirectoryUsers = useMemo(() => {
    const q = newGroupMemberSearch.trim().toLowerCase();
    return directory
      .filter(
        (d) =>
          d.uid !== user.uid &&
          d.uid !== 'school_admin_desk' &&
          d.uid !== 'head_teacher_desk' &&
          (!isTeacherUser ||
            (d.role !== 'student' && d.role !== 'parent') ||
            authoritativeTeacherClassesNorm.has(normalizeClassToken(d.className)))
      )
      .filter((d) => {
        if (!q) return true;
        return (
          (d.nameBn || '').toLowerCase().includes(q) ||
          (d.nameEn || '').toLowerCase().includes(q) ||
          (d.className || '').toLowerCase().includes(q) ||
          String(d.role).toLowerCase().includes(q)
        );
      })
      .slice(0, 60);
  }, [directory, user.uid, isTeacherUser, authoritativeTeacherClassesNorm, newGroupMemberSearch]);

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const titleRes = validateTextOnlyMessage(newGroupTitle, 25);
    if (!titleRes.ok) {
      setStatusNotice({
        ok: false,
        text: lang === 'bn' ? titleRes.errorBn || 'গ্রুপের নাম লিখুন।' : titleRes.errorEn || 'Invalid group name.',
      });
      return;
    }
    if (selectedNewGroupMemberUids.length === 0) {
      setStatusNotice({
        ok: false,
        text: lang === 'bn' ? 'কমপক্ষে ১ জন সদস্য নির্বাচন করুন।' : 'Select at least 1 member.',
      });
      return;
    }
    setSubmittingGroup(true);
    setStatusNotice(null);
    try {
      const headers = await getAuthHeaders();
      const members = selectedNewGroupMemberUids.map((uid) => {
        const d = directory.find((x) => x.uid === uid);
        return {
          uid,
          role: d ? String(d.role) : 'teacher',
          name: d ? (lang === 'bn' ? d.nameBn || d.nameEn : d.nameEn || d.nameBn) : uid,
        };
      });
      const resp = await fetch('/api/central-messenger/conversation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          type: 'group',
          title: titleRes.text,
          members,
        }),
      });
      const resJson = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        conversation?: MessengerConversation;
        error?: string;
      };
      if (!resp.ok || !resJson.ok || !resJson.conversation) {
        setStatusNotice({
          ok: false,
          text: resJson.error || (lang === 'bn' ? 'গ্রুপ তৈরি করা যায়নি।' : 'Could not create group.'),
        });
        return;
      }
      setCreatingGroup(false);
      setNewGroupTitle('');
      setSelectedNewGroupMemberUids([]);
      setNewGroupMemberSearch('');
      setActiveTab('group_msg');
      setInlineListConvId(resJson.conversation.id);
      setSelectedConvId(resJson.conversation.id);
      notifyMessengerSyncChannel();
      await onRefresh(true, true);
    } catch {
      setStatusNotice({ ok: false, text: lang === 'bn' ? 'নেটওয়ার্ক ত্রুটি।' : 'Network error.' });
    } finally {
      setSubmittingGroup(false);
    }
  };

  const handleGroupMemberAction = async (
    conversationId: string,
    action: 'add' | 'remove' | 'set_role' | 'leave',
    targetUid: string,
    groupRole?: 'admin' | 'member'
  ) => {
    setUpdatingMemberUid(targetUid);
    setStatusNotice(null);
    try {
      const headers = await getAuthHeaders();
      const dirUser = directory.find((d) => d.uid === targetUid);
      const resp = await fetch('/api/central-messenger/group-member', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          conversationId,
          action,
          targetUid,
          targetName: dirUser ? (lang === 'bn' ? dirUser.nameBn || dirUser.nameEn : dirUser.nameEn || dirUser.nameBn) : undefined,
          targetRole: dirUser ? String(dirUser.role) : undefined,
          groupRole,
        }),
      });
      const resJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!resp.ok || !resJson.ok) {
        setStatusNotice({ ok: false, text: resJson.error || 'Member update failed' });
        return;
      }
      if (action === 'add') setAddMemberUid('');
      if (action === 'leave') {
        setInlineListConvId('');
        setSelectedConvId('');
        setShowGroupMembersDrawer(false);
      }
      notifyMessengerSyncChannel();
      await onRefresh(true, true);
    } catch {
      setStatusNotice({ ok: false, text: lang === 'bn' ? 'নেটওয়ার্ক ত্রুটি।' : 'Network error.' });
    } finally {
      setUpdatingMemberUid(null);
    }
  };

  const submitTextMessage = async () => {
    setComposerError(null);
    const check = validateTextOnlyMessage(composerText);
    if (!check.ok) {
      setComposerError(
        lang === 'bn' ? check.errorBn || 'বার্তাটি অবৈধ।' : check.errorEn || 'Invalid message.'
      );
      return;
    }

    const clientMessageId = `cmsg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const nowIso = new Date().toISOString();

    const isBroadcastMode = activeTab === 'class_msg';
    if (!isBroadcastMode && !selectedConv) return;
    if (isBroadcastMode && !broadcastClass) {
      setComposerError(lang === 'bn' ? 'ক্লাস নির্বাচন করুন।' : 'Select a class.');
      return;
    }

    const convKind: 'direct' | 'group' | 'class_broadcast' = isBroadcastMode
      ? 'class_broadcast'
      : selectedConv?.type === 'group'
        ? 'group'
        : 'direct';
    forceScrollToBottomRef.current = true;

    const payloadBody = {
      kind: convKind,
      conversationId: isBroadcastMode ? undefined : selectedConv?.id,
      text: check.text,
      clientMessageId,
      clientCreatedAt: nowIso,
      className: isBroadcastMode ? broadcastClass : undefined,
      section: isBroadcastMode ? broadcastSection : undefined,
      includeParents: isBroadcastMode ? broadcastIncludeParents : undefined,
    };

    const queueOffline = async (status: 'Pending' | 'Failed' = 'Pending', errorMessage?: string) => {
      await enqueuePendingMessengerMessage({
        clientMessageId,
        conversationId:
          selectedConv?.id || `broadcast_${broadcastClass}_${broadcastSection || 'all'}`,
        conversationType: convKind,
        senderUid: user.uid,
        senderName: user.displayName || user.userId || 'User',
        senderRole: user.role,
        text: check.text,
        wordCount: check.wordCount,
        clientCreatedAt: nowIso,
        payload: {
          ...payloadBody,
          category: convKind === 'direct' ? 'personal' : convKind,
        },
      });
      if (status === 'Failed') {
        await updatePendingMessengerMessageStatus(clientMessageId, 'Failed', errorMessage);
      }
      setPendingOfflineMsgs(await listPendingMessengerMessages());
      setComposerText('');
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      await queueOffline();
      setStatusNotice({
        ok: true,
        text:
          lang === 'bn'
            ? 'অফলাইন: বার্তা সংরক্ষিত হয়েছে। ইন্টারনেট ফিরলে পাঠানো ও পুশ করা হবে।'
            : 'Offline: Message queued and will sync + push when online.',
      });
      return;
    }

    setSending(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/central-messenger/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payloadBody),
      });
      const resJson = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        conversation?: MessengerConversation;
        error?: string;
        recipientCount?: number;
      };
      if (!resp.ok || !resJson.ok) {
        if (resp.status >= 500) {
          await queueOffline('Failed', resJson.error || `Server error ${resp.status}`);
        } else {
          setComposerError(resJson.error || `Error ${resp.status}`);
        }
        return;
      }
      await removePendingMessengerMessage(clientMessageId).catch(() => {});
      setPendingOfflineMsgs(await listPendingMessengerMessages());
      setComposerText('');
      if (isBroadcastMode) {
        setStatusNotice({
          ok: true,
          text:
            lang === 'bn'
              ? `ক্লাস ব্রডকাস্ট পাঠানো হয়েছে (${resJson.recipientCount || 0} জন প্রাপক)।`
              : `Class broadcast sent (${resJson.recipientCount || 0} recipients).`,
        });
      }
      notifyMessengerSyncChannel();
      await onRefresh(true, isBroadcastMode);
    } catch {
      await queueOffline();
      setStatusNotice({
        ok: true,
        text:
          lang === 'bn'
            ? 'নেটওয়ার্ক বিচ্ছিন্ন থাকায় বার্তা অফলাইন কিউতে রাখা হয়েছে।'
            : 'Network disconnected; queued message for auto-sync.',
      });
    } finally {
      setSending(false);
    }
  };

  const handleSendTextMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitTextMessage();
  };

  const handleToggleBlock = async (
    targetUid: string,
    block: boolean,
    targetName?: string,
    targetRole?: string
  ) => {
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/central-messenger/block', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          targetUid,
          targetName: targetName || targetUid,
          targetRole: targetRole || '',
          unblock: !block,
        }),
      });
      const resJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!resp.ok || !resJson.ok) {
        setStatusNotice({ ok: false, text: resJson.error || 'Block action failed' });
        return;
      }
      setConfirmBlockTarget(null);
      notifyMessengerSyncChannel();
      await onRefresh(true);
    } catch {
      setStatusNotice({ ok: false, text: 'Network error' });
    }
  };

  const handleUpdatePreferences = async (patch: {
    soundEnabled?: boolean;
    soundPreset?: MessengerSoundPreset;
    volume?: number;
    muteAll?: boolean;
    mutedCategories?: string[];
    themeMode?: MessengerThemeMode;
    themeColor?: MessengerThemeColor;
    enterToSend?: boolean;
    fontSize?: 'sm' | 'md' | 'lg';
    showPopups?: boolean;
  }) => {
    const normalizedPatch = {
      ...patch,
      ...(patch.volume !== undefined ? { volume: normalizeVolumePercent(patch.volume, 75) } : {}),
    };
    setPrefOverride((prev) => ({ ...prev, ...normalizedPatch }));
    try {
      const headers = await getAuthHeaders();
      if (!headers.Authorization) return;
      await fetch('/api/central-messenger/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          soundEnabled: normalizedPatch.soundEnabled !== undefined ? normalizedPatch.soundEnabled : soundEnabled,
          soundPreset: normalizedPatch.soundPreset ?? soundPreset,
          volume: normalizedPatch.volume !== undefined ? normalizedPatch.volume : soundVolumePct,
          muteAll: normalizedPatch.muteAll !== undefined ? normalizedPatch.muteAll : muteAll,
          mutedCategories: normalizedPatch.mutedCategories ?? mutedCategories,
          themeMode: normalizedPatch.themeMode ?? themeMode,
          themeColor: normalizedPatch.themeColor ?? themeColor,
          enterToSend: normalizedPatch.enterToSend !== undefined ? normalizedPatch.enterToSend : enterToSend,
          fontSize: normalizedPatch.fontSize ?? fontSize,
          showPopups: normalizedPatch.showPopups !== undefined ? normalizedPatch.showPopups : showPopups,
        }),
      });
      notifyMessengerSyncChannel();
      await onRefresh(true);
    } catch {
      // ignore offline
    }
  };

  const handleToggleMuteTarget = async (
    targetType: 'conversation' | 'user' | 'category',
    targetId: string,
    currentlyMuted: boolean,
    durationHours?: number | null
  ) => {
    try {
      const headers = await getAuthHeaders();
      if (!headers.Authorization) return;
      await fetch('/api/central-messenger/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          soundEnabled,
          soundPreset,
          volume: soundVolumePct,
          muteAll,
          mutedCategories,
          themeMode,
          themeColor,
          enterToSend,
          fontSize,
          showPopups,
          muteTarget: {
            targetType,
            targetId,
            unmute: currentlyMuted,
            durationMinutes: durationHours ? durationHours * 60 : 0,
            mutePush: !currentlyMuted,
          },
        }),
      });
      notifyMessengerSyncChannel();
      await onRefresh(true, true);
    } catch {
      // ignore
    }
  };

  const handleDropOrPasteCheck = (
    e: React.ClipboardEvent<HTMLTextAreaElement> | React.DragEvent<HTMLTextAreaElement>
  ) => {
    const dt = 'dataTransfer' in e ? e.dataTransfer : e.clipboardData;
    if (hasClipboardOrDragFiles(dt)) {
      e.preventDefault();
      setComposerError(
        lang === 'bn'
          ? 'মেসেঞ্জারে শুধুমাত্র লিখিত Text Message পাঠানো যায়। ছবি, PDF বা কোনো ফাইল Attach/Paste করা যাবে না।'
          : 'Text-only policy: Photos, PDFs, or files cannot be pasted or dropped here.'
      );
    }
  };

  if (!open) return null;

  // Semantic Light/Dark styling classes decoupled from document `.dark` so Light/Dark mode in Messenger works independently
  const surfaceBg = isMessengerDark ? 'bg-slate-950 text-slate-100 border-slate-800' : 'bg-white text-slate-900 border-slate-200';
  const subSurfaceBg = isMessengerDark ? 'bg-slate-900 text-slate-100 border-slate-800' : 'bg-slate-50 text-slate-900 border-slate-200';
  const cardBg = isMessengerDark ? 'bg-slate-900 border-slate-800 text-slate-100' : 'bg-white border-slate-200 text-slate-900';
  const inputBg = isMessengerDark ? 'bg-slate-950 border-slate-700 text-white placeholder-slate-400' : 'bg-white border-slate-300 text-slate-900 placeholder-slate-400';
  const mutedText = isMessengerDark ? 'text-slate-400' : 'text-slate-500';
  const dividerClass = isMessengerDark ? 'divide-slate-800' : 'divide-slate-100';
  const borderClass = isMessengerDark ? 'border-slate-800' : 'border-slate-200';
  const msgFontClass = fontSize === 'lg' ? 'text-sm' : fontSize === 'sm' ? 'text-[11px]' : 'text-xs';

  // Exact menu order per specification:
  // 1st: Inbox (default), 2nd: Personal Messages, 3rd: Group Messages, 4th+: Role menus
  const roleTabs: Array<{ key: MessengerRoleTab; label: string; badge?: number }> = (() => {
    const baseTabs: Array<{ key: MessengerRoleTab; label: string; badge?: number }> = [
      {
        key: 'inbox',
        label: lang === 'bn' ? 'ইনবক্স' : 'Inbox',
        badge: inboxUnseenCount,
      },
      {
        key: 'personal_msg',
        label: lang === 'bn' ? 'ব্যক্তিগত মেসেজ' : 'Personal Messages',
        badge: personalUnreadCount,
      },
      {
        key: 'group_msg',
        label: lang === 'bn' ? 'গ্রুপ মেসেজ' : 'Group Messages',
        badge: groupUnreadCount,
      },
    ];
    if (isStudentUser) {
      return [
        ...baseTabs,
        { key: 'student_msg', label: lang === 'bn' ? 'শিক্ষার্থী' : 'Student' },
        { key: 'teacher_msg', label: lang === 'bn' ? 'শিক্ষক' : 'Teacher' },
      ];
    }
    if (isParentUser) {
      return [
        ...baseTabs,
        { key: 'head_teacher', label: lang === 'bn' ? 'প্রধান শিক্ষক' : 'Head Teacher' },
        { key: 'school_admin', label: lang === 'bn' ? 'স্কুল প্রশাসন' : 'School Admin' },
      ];
    }
    if (isTeacherUser || isAdminUser) {
      return [
        ...baseTabs,
        { key: 'student_msg', label: lang === 'bn' ? 'শিক্ষার্থী' : 'Student' },
        { key: 'teacher_msg', label: lang === 'bn' ? 'শিক্ষক' : 'Teacher' },
        { key: 'guardian_msg', label: lang === 'bn' ? 'অভিভাবক' : 'Guardian' },
        { key: 'class_msg', label: lang === 'bn' ? 'Class Message' : 'Class Message' },
      ];
    }
    return [
      ...baseTabs,
      { key: 'teacher_msg', label: lang === 'bn' ? 'শিক্ষক ও অফিস' : 'Teachers & Office' },
    ];
  })();

  const renderTextComposer = (placeholderBn: string, placeholderEn: string, disabled?: boolean) => (
    <form
      onSubmit={(e) => void handleSendTextMessage(e)}
      className={`p-3 border-t ${cardBg} space-y-2 shrink-0`}
    >
      {composerError && (
        <div
          className={`px-2.5 py-1.5 rounded-lg border text-[11px] flex items-center gap-1.5 ${
            isMessengerDark
              ? 'bg-rose-950/60 border-rose-800 text-rose-300'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{composerError}</span>
        </div>
      )}
      <textarea
        rows={2}
        disabled={disabled || sending}
        value={composerText}
        onChange={(e) => {
          setComposerText(e.target.value);
          if (composerError) setComposerError(null);
        }}
        onKeyDown={(e) => {
          if (enterToSend && e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (!disabled && !sending && textValidation.ok) {
              void submitTextMessage();
            }
          }
        }}
        onPaste={handleDropOrPasteCheck}
        onDrop={handleDropOrPasteCheck}
        onDragOver={(e) => e.preventDefault()}
        placeholder={lang === 'bn' ? placeholderBn : placeholderEn}
        className={`w-full px-3 py-2 rounded-xl border ${inputBg} text-xs resize-none focus:outline-none focus:ring-2 ${palette.ringFocus}`}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2">
          <span
            className={`font-mono font-semibold ${
              isOverWordLimit
                ? 'text-rose-500'
                : isNearWordLimit
                  ? 'text-amber-500'
                  : mutedText
            }`}
          >
            {wordCount} / {MAX_MESSENGER_WORDS} {lang === 'bn' ? 'শব্দ' : 'Words'}
          </span>
          {isOverWordLimit && (
            <span className="text-rose-500 font-medium">
              {lang === 'bn' ? '(২০০ শব্দের সীমা অতিক্রম করেছে!)' : '(Exceeds 200 words!)'}
            </span>
          )}
          <span className={`hidden sm:inline ${mutedText}`}>
            · {enterToSend ? 'Enter = Send' : lang === 'bn' ? 'শুধু টেক্সট (ফাইল নয়)' : 'Text-only'}
          </span>
        </div>
        <button
          type="submit"
          disabled={disabled || sending || !textValidation.ok}
          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg ${palette.primaryBtn} text-xs font-semibold disabled:opacity-40 transition-colors`}
        >
          <Send className="w-3.5 h-3.5" />
          <span>{sending ? '...' : lang === 'bn' ? 'পাঠান' : 'Send'}</span>
        </button>
      </div>
    </form>
  );

  const renderConversationThread = (
    headerTitle: string,
    headerSubtitle?: string,
    onBack?: () => void
  ) => {
    const convMuted = selectedConv ? isConvMuted(selectedConv.id) : false;
    const isGroupConv = selectedConv?.type === 'group';
    const groupParticipants = isGroupConv ? selectedConv?.participantUids || [] : [];
    const groupAdmins = new Set(
      isGroupConv
        ? Array.isArray(selectedConv?.adminUids) && selectedConv.adminUids.length > 0
          ? selectedConv.adminUids
          : selectedConv?.createdBy
            ? [selectedConv.createdBy]
            : []
        : []
    );
    const canManageGroup = Boolean(isGroupConv && (groupAdmins.has(user.uid) || isAdminUser));
    const addableGroupUsers = isGroupConv
      ? eligibleGroupDirectoryUsers.filter((d) => !groupParticipants.includes(d.uid))
      : [];
    const convPageMeta = selectedConv
      ? bootstrap?.conversationMessageMeta?.[selectedConv.id]
      : undefined;
    const canBlockOther =
      !isGroupConv &&
      otherParticipantForDm &&
      !isTargetProtectedFromBlock(otherParticipantForDm.uid, otherParticipantForDm.role);

    const resolvePeerName = (uid: string) => {
      const d = directory.find((x) => x.uid === uid);
      if (d) return lang === 'bn' ? d.nameBn || d.nameEn : d.nameEn || d.nameBn;
      return selectedConv?.participantNames?.[uid] || uid;
    };

    return (
      <div className="flex-1 min-h-0 flex flex-col">
        {/* Conversation Sub-header */}
        <div className={`px-3 py-2 border-b ${borderClass} ${subSurfaceBg} flex items-center justify-between gap-2 shrink-0`}>
          <div className="flex items-center gap-2 min-w-0">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className={`p-1 rounded-lg border ${borderClass} text-xs`}
                aria-label="Back"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
            )}
            <div className="min-w-0">
              <div className="text-xs font-bold truncate flex items-center gap-1.5">
                <span className="truncate">{headerTitle}</span>
                {isGroupConv && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 text-[9px] font-bold shrink-0">
                    {groupParticipants.length} {lang === 'bn' ? 'সদস্য' : 'members'}
                  </span>
                )}
              </div>
              {headerSubtitle && (
                <div className={`text-[10px] truncate ${mutedText}`}>{headerSubtitle}</div>
              )}
            </div>
          </div>

          {selectedConv && (
            <div className="flex items-center gap-1.5 shrink-0">
              {isGroupConv && (
                <button
                  type="button"
                  onClick={() => setShowGroupMembersDrawer((p) => !p)}
                  className={`px-2 py-1 rounded border ${borderClass} text-[10px] font-semibold inline-flex items-center gap-1`}
                >
                  <Users className="w-3 h-3" />
                  <span>{lang === 'bn' ? 'সদস্য' : 'Members'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleToggleMuteTarget('conversation', selectedConv.id, convMuted, 24)}
                className={`px-2 py-1 rounded border ${borderClass} text-[10px] font-medium inline-flex items-center gap-1`}
              >
                {convMuted ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
                <span>{convMuted ? 'Unmute' : 'Mute'}</span>
              </button>
              {canBlockOther && otherParticipantForDm && (
                isOtherBlocked ? (
                  <button
                    type="button"
                    onClick={() => void handleToggleBlock(otherParticipantForDm.uid, false)}
                    className="px-2 py-1 rounded border border-emerald-600 text-emerald-600 text-[10px] font-semibold"
                  >
                    Unblock
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmBlockTarget({
                        uid: otherParticipantForDm.uid,
                        name: otherParticipantForDm.name,
                        role: otherParticipantForDm.role,
                      })
                    }
                    className="px-2 py-1 rounded border border-rose-400 text-rose-600 text-[10px] font-semibold inline-flex items-center gap-1"
                  >
                    <Ban className="w-3 h-3" />
                    <span>Block</span>
                  </button>
                )
              )}
            </div>
          )}
        </div>

        {/* Active Group Member Management Drawer */}
        {isGroupConv && showGroupMembersDrawer && selectedConv && (
          <div className={`px-3 py-2.5 border-b ${borderClass} ${cardBg} space-y-2 text-xs max-h-48 overflow-y-auto shrink-0`}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold">
                {lang === 'bn' ? 'গ্রুপ সদস্য তালিকা' : 'Group Members'} ({groupParticipants.length})
              </span>
              <div className="flex items-center gap-2">
                {groupParticipants.includes(user.uid) && (
                  <button
                    type="button"
                    disabled={updatingMemberUid === user.uid}
                    onClick={() => void handleGroupMemberAction(selectedConv.id, 'leave', user.uid)}
                    className="px-2 py-0.5 rounded border border-rose-500 text-rose-600 text-[10px] font-semibold"
                  >
                    {lang === 'bn' ? 'গ্রুপ ছাড়ুন' : 'Leave Group'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowGroupMembersDrawer(false)}
                  className={`p-0.5 rounded ${mutedText}`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {canManageGroup && addableGroupUsers.length > 0 && (
              <div className="flex items-center gap-1.5">
                <select
                  value={addMemberUid}
                  onChange={(e) => setAddMemberUid(e.target.value)}
                  className={`flex-1 px-2 py-1 rounded border ${inputBg} text-[11px]`}
                >
                  <option value="">{lang === 'bn' ? '-- নতুন সদস্য যোগ করুন --' : '-- Add Member --'}</option>
                  {addableGroupUsers.map((u) => (
                    <option key={u.uid} value={u.uid}>
                      {lang === 'bn' ? u.nameBn || u.nameEn : u.nameEn || u.nameBn} ({u.role})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!addMemberUid || updatingMemberUid === addMemberUid}
                  onClick={() =>
                    addMemberUid && void handleGroupMemberAction(selectedConv.id, 'add', addMemberUid)
                  }
                  className={`px-2.5 py-1 rounded text-[11px] font-semibold ${palette.primaryBtn} disabled:opacity-40`}
                >
                  {lang === 'bn' ? 'যোগ' : 'Add'}
                </button>
              </div>
            )}

            <div className="space-y-1">
              {groupParticipants.map((pUid) => {
                const isMemberAdmin = groupAdmins.has(pUid);
                const roleLabel = selectedConv.participantRoles?.[pUid] || 'member';
                return (
                  <div
                    key={pUid}
                    className={`flex items-center justify-between gap-2 px-2 py-1 rounded border ${borderClass}`}
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-semibold">{resolvePeerName(pUid)}</span>{' '}
                      <span className={`text-[10px] ${mutedText}`}>({roleLabel})</span>
                      {isMemberAdmin && (
                        <span className="ml-1.5 px-1 py-0.2 rounded bg-emerald-100 text-emerald-900 text-[9px] font-bold">
                          Admin
                        </span>
                      )}
                    </div>
                    {canManageGroup && pUid !== user.uid && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={updatingMemberUid === pUid}
                          onClick={() =>
                            void handleGroupMemberAction(
                              selectedConv.id,
                              'set_role',
                              pUid,
                              isMemberAdmin ? 'member' : 'admin'
                            )
                          }
                          className={`px-1.5 py-0.5 rounded border ${borderClass} text-[10px]`}
                        >
                          {isMemberAdmin ? 'Member' : 'Make Admin'}
                        </button>
                        <button
                          type="button"
                          disabled={updatingMemberUid === pUid}
                          onClick={() => void handleGroupMemberAction(selectedConv.id, 'remove', pUid)}
                          className="px-1.5 py-0.5 rounded border border-rose-400 text-rose-600 text-[10px]"
                        >
                          {lang === 'bn' ? 'সরান' : 'Remove'}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Message List (Older at top, newest at bottom, WhatsApp-style) */}
        <div
          ref={threadScrollRef}
          onScroll={() => {
            const el = threadScrollRef.current;
            if (!el) return;
            wasNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
          }}
          className="flex-1 overflow-y-auto p-3 space-y-2.5"
        >
          {selectedConv && convPageMeta?.hasMore && (
            <div className="flex justify-center pb-1">
              <button
                type="button"
                disabled={loadingOlderMessages || isOffline}
                onClick={() => void loadOlderMessages(selectedConv.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border ${borderClass} ${subSurfaceBg} text-[11px] font-semibold hover:opacity-90 disabled:opacity-40`}
              >
                <ChevronUp className="w-3.5 h-3.5" />
                <span>
                  {loadingOlderMessages
                    ? lang === 'bn'
                      ? 'লোড হচ্ছে...'
                      : 'Loading...'
                    : lang === 'bn'
                      ? 'পুরোনো মেসেজ লোড করুন'
                      : 'Load Older Messages'}
                </span>
              </button>
            </div>
          )}

          {openingTarget && !selectedConv ? (
            <div className={`py-10 text-center text-xs ${mutedText}`}>
              {lang === 'bn' ? 'কথোপকথন লোড হচ্ছে...' : 'Loading conversation...'}
            </div>
          ) : selectedConvMessages.length === 0 ? (
            <div className={`py-10 text-center text-xs ${mutedText}`}>
              {lang === 'bn'
                ? 'এখনো কোনো বার্তা নেই। নিচে লিখে কথোপকথন শুরু করুন।'
                : 'No messages yet. Write below to start chatting.'}
            </div>
          ) : (
            selectedConvMessages.map((msg) => {
              const isMine = myDeskAliases.has(msg.senderUid);
              const matchedOffline =
                msg.offlineStatus || msg.deliveryFailed
                  ? pendingOfflineMsgs.find((p) => p.clientMessageId === (msg.clientMessageId || msg.id))
                  : undefined;

              // Live Status Computation (Sent -> Delivered -> Seen)
              const otherReadUids = (Array.isArray(msg.readByUids) ? msg.readByUids : []).filter(
                (u) => u && u !== msg.senderUid && !myDeskAliases.has(u)
              );
              const otherDeliveredUids = (Array.isArray(msg.deliveredToUids) ? msg.deliveredToUids : []).filter(
                (u) => u && u !== msg.senderUid && !myDeskAliases.has(u)
              );
              const isSeen =
                !msg.pendingOffline &&
                !msg.deliveryFailed &&
                (msg.deliveryStatus === 'seen' || Boolean(msg.read) || otherReadUids.length > 0);
              const isDelivered =
                !isSeen &&
                !msg.pendingOffline &&
                !msg.deliveryFailed &&
                (msg.deliveryStatus === 'delivered' || otherDeliveredUids.length > 0);
              const seenDetailsOpen = expandedSeenMsgId === msg.id;

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-3 py-2 ${msgFontClass} ${
                      msg.deliveryFailed
                        ? 'bg-rose-900 text-white border border-rose-400 rounded-br-sm'
                        : isMine
                          ? `${palette.bubbleOut} rounded-br-sm`
                          : isMessengerDark
                            ? 'bg-slate-800 text-slate-100 rounded-bl-sm'
                            : 'bg-slate-100 text-slate-900 rounded-bl-sm'
                    }`}
                  >
                    {!isMine && (
                      <div className={`text-[10px] font-bold mb-0.5 ${isMessengerDark ? 'text-slate-300' : 'text-slate-600'}`}>
                        {msg.senderName}
                      </div>
                    )}
                    <p className="whitespace-pre-line break-words leading-relaxed">{msg.text}</p>
                    <div className="mt-1 flex items-center justify-end gap-1.5 text-[9px] opacity-90">
                      <span>
                        {msg.eventTime
                          ? new Date(msg.eventTime).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : ''}
                      </span>
                      {isMine && (
                        msg.deliveryFailed ? (
                          <span className="font-bold text-amber-200">
                            {lang === 'bn' ? 'ব্যর্থ' : 'Failed'}
                          </span>
                        ) : msg.pendingOffline ? (
                          <span className="inline-flex items-center gap-0.5 opacity-85">
                            <Clock className="w-2.5 h-2.5" />
                            {lang === 'bn' ? 'অপেক্ষমাণ' : 'Queued'}
                          </span>
                        ) : isSeen ? (
                          isGroupConv ? (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedSeenMsgId((cur) => (cur === msg.id ? null : msg.id))
                              }
                              className="inline-flex items-center gap-0.5 text-sky-200 font-semibold underline decoration-dotted"
                              title={lang === 'bn' ? 'কারা দেখেছেন দেখতে ক্লিক করুন' : 'View who read'}
                            >
                              <CheckCheck className="w-3 h-3 text-sky-300" />
                              <span>
                                {lang === 'bn'
                                  ? `দেখেছেন (${otherReadUids.length})`
                                  : `Seen (${otherReadUids.length})`}
                              </span>
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-0.5 text-sky-200 font-semibold">
                              <CheckCheck className="w-3 h-3 text-sky-300" />
                              <span>{lang === 'bn' ? 'দেখেছেন' : 'Seen'}</span>
                            </span>
                          )
                        ) : isDelivered ? (
                          <span className="inline-flex items-center gap-0.5 opacity-90">
                            <CheckCheck className="w-3 h-3" />
                            <span>{lang === 'bn' ? 'পৌঁছেছে' : 'Delivered'}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-0.5 opacity-80">
                            <Check className="w-3 h-3" />
                            <span>{lang === 'bn' ? 'পাঠানো হয়েছে' : 'Sent'}</span>
                          </span>
                        )
                      )}
                    </div>

                    {/* Group Read Receipts Viewer */}
                    {isGroupConv && isMine && seenDetailsOpen && otherReadUids.length > 0 && (
                      <div className="mt-1.5 pt-1.5 border-t border-white/20 text-[10px] space-y-0.5">
                        <div className="font-semibold opacity-90">
                          {lang === 'bn' ? 'যাঁরা দেখেছেন:' : 'Read by:'}
                        </div>
                        {otherReadUids.map((rUid) => {
                          const readAt = msg.readAtByUid?.[rUid];
                          return (
                            <div key={rUid} className="flex items-center justify-between gap-2 opacity-90">
                              <span className="truncate">{resolvePeerName(rUid)}</span>
                              {readAt && (
                                <span className="whitespace-nowrap opacity-75">
                                  {new Date(readAt).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {msg.deliveryFailed && matchedOffline && (
                      <div className="mt-1.5 pt-1.5 border-t border-white/20 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                        <span className="text-rose-100 truncate max-w-[200px]">
                          {msg.offlineError || (lang === 'bn' ? 'পাঠানো যায়নি' : 'Failed to send')}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={retryingOfflineId === matchedOffline.clientMessageId}
                            onClick={() => void handleRetryOfflineMessage(matchedOffline)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500 text-slate-950 font-bold hover:bg-amber-400 disabled:opacity-50"
                          >
                            <RotateCcw className="w-2.5 h-2.5" />
                            <span>{lang === 'bn' ? 'পুনরায় চেষ্টা' : 'Retry'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDiscardOfflineMessage(matchedOffline.clientMessageId)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/15 text-white hover:bg-white/25"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                            <span>{lang === 'bn' ? 'বাদ দিন' : 'Discard'}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
          <div ref={threadEndRef} />
        </div>

        {renderTextComposer(
          isOtherBlocked
            ? 'এই ব্যবহারকারীকে আনব্লক না করলে মেসেজ পাঠানো যাবে না...'
            : isGroupConv
              ? 'গ্রুপে লিখিত বার্তা লিখুন (সর্বোচ্চ ২০০ শব্দ)...'
              : 'লিখিত টেক্সট বার্তা লিখুন (সর্বোচ্চ ২০০ শব্দ)...',
          isOtherBlocked
            ? 'Unblock this user before sending messages...'
            : isGroupConv
              ? 'Write message to group (max 200 words)...'
              : 'Write plain text message (max 200 words)...',
          isOtherBlocked || !selectedConv
        )}
      </div>
    );
  };

  return (
    <div
      className={`fixed inset-0 sm:inset-auto sm:bottom-4 sm:right-4 sm:w-[780px] sm:max-w-[95vw] sm:h-[640px] sm:max-h-[88vh] z-50 flex flex-col sm:rounded-2xl border shadow-2xl overflow-hidden ${surfaceBg}`}
      onClick={() => unlockMessengerAudio()}
    >
      {/* Top Header */}
      <div className={`${palette.headerBg} text-white px-4 py-3 flex items-center justify-between gap-2 shrink-0`}>
        <div className="flex items-center gap-2.5 min-w-0">
          <MessageCircle className={`w-5 h-5 ${palette.headerSubtext} shrink-0`} />
          <div className="min-w-0">
            <h2 className="text-sm font-bold truncate">
              {lang === 'bn' ? 'কেন্দ্রীয় স্কুল মেসেঞ্জার' : 'Central School Messenger'}
            </h2>
            <p className={`text-[11px] ${palette.headerSubtext} truncate`}>
              {lang === 'bn' ? settings.nameBn : settings.nameEn} ·{' '}
              {lang === 'bn' ? 'শুধু টেক্সট (সর্বোচ্চ ২০০ শব্দ)' : 'Text-Only (Max 200 Words)'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0 relative" ref={menuRef}>
          {pendingOfflineMsgs.length > 0 && (
            <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-300/40 text-amber-100 text-[10px] font-semibold">
              {pendingOfflineMsgs.length} Offline
            </span>
          )}
          <button
            type="button"
            onClick={() => void onRefresh(false)}
            disabled={loading || isOffline}
            aria-label="Refresh Messenger"
            className={`p-1.5 rounded-lg ${palette.headerHover} text-white/90 disabled:opacity-40`}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {/* Top Three-Dot (⋮) Dropdown Trigger */}
          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-label="Messenger Settings Menu"
            className={`p-1.5 rounded-lg ${palette.headerHover} text-white`}
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Messenger"
            className={`p-1.5 rounded-lg ${palette.headerHover} text-white`}
          >
            <X className="w-4 h-4" />
          </button>

          {/* Three-Dot Dropdown Menu */}
          {menuOpen && (
            <div
              className={`absolute right-0 top-10 w-64 rounded-xl border shadow-2xl z-[80] py-1.5 text-xs ${cardBg}`}
            >
              <button
                type="button"
                onClick={() => {
                  setSettingsPanel('chat');
                  setMenuOpen(false);
                }}
                className={`w-full px-3.5 py-2 text-left flex items-center gap-2.5 ${
                  isMessengerDark ? 'hover:bg-slate-800' : 'hover:bg-slate-100'
                }`}
              >
                <Sliders className="w-4 h-4 shrink-0 text-slate-500" />
                <span>{lang === 'bn' ? 'চ্যাটের সেটিং পরিবর্তন' : 'Chat Settings'}</span>
              </button>

              <div
                className={`px-3.5 py-2 flex items-center justify-between gap-2 ${
                  isMessengerDark ? 'hover:bg-slate-800' : 'hover:bg-slate-100'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSettingsPanel('sound');
                    setMenuOpen(false);
                  }}
                  className="flex-1 text-left flex items-center gap-2.5"
                >
                  {soundEnabled && !muteAll ? (
                    <Volume2 className="w-4 h-4 shrink-0 text-emerald-600" />
                  ) : (
                    <VolumeX className="w-4 h-4 shrink-0 text-slate-400" />
                  )}
                  <span>{lang === 'bn' ? 'সাউন্ড চালু/বন্ধ ও পরিবর্তন' : 'Sound & Tones'}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleUpdatePreferences({ soundEnabled: !soundEnabled });
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                    soundEnabled ? 'bg-emerald-600 text-white' : 'bg-slate-300 text-slate-800'
                  }`}
                >
                  {soundEnabled ? (lang === 'bn' ? 'চালু' : 'ON') : lang === 'bn' ? 'বন্ধ' : 'OFF'}
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  setSettingsPanel('block');
                  setMenuOpen(false);
                }}
                className={`w-full px-3.5 py-2 text-left flex items-center gap-2.5 ${
                  isMessengerDark ? 'hover:bg-slate-800' : 'hover:bg-slate-100'
                }`}
              >
                <ShieldAlert className="w-4 h-4 shrink-0 text-rose-500" />
                <span>{lang === 'bn' ? 'কাউকে Block ও Unblock' : 'Block & Unblock Users'}</span>
              </button>

              <div className={`my-1 border-t ${borderClass}`} />

              {/* Instant Light / Dark / Auto & Theme Color inside Dropdown */}
              <div className="px-3.5 py-2 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold flex items-center gap-1.5">
                    <Palette className="w-3.5 h-3.5 text-slate-500" />
                    <span>{lang === 'bn' ? 'মোড ও থিম কালার' : 'Theme & Mode'}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsPanel('appearance');
                      setMenuOpen(false);
                    }}
                    className={`text-[10px] underline ${mutedText}`}
                  >
                    {lang === 'bn' ? 'বিস্তারিত' : 'More'}
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      ['light', lang === 'bn' ? 'Light' : 'Light', Sun],
                      ['dark', lang === 'bn' ? 'Dark' : 'Dark', Moon],
                      ['auto', lang === 'bn' ? 'Auto' : 'Auto', Shield],
                    ] as const
                  ).map(([mKey, mLabel, Icon]) => (
                    <button
                      key={mKey}
                      type="button"
                      onClick={() => void handleUpdatePreferences({ themeMode: mKey })}
                      className={`px-2 py-1 rounded-md border text-[11px] font-medium flex items-center justify-center gap-1 ${
                        themeMode === mKey
                          ? `${palette.primaryBtn} border-transparent`
                          : `${borderClass} ${mutedText}`
                      }`}
                    >
                      <Icon className="w-3 h-3" />
                      <span>{mLabel}</span>
                    </button>
                  ))}
                </div>

                <div className="flex items-center justify-between pt-1">
                  {(Object.keys(THEME_PALETTES) as MessengerThemeColor[]).map((cKey) => {
                    const spec = THEME_PALETTES[cKey];
                    const active = themeColor === cKey;
                    return (
                      <button
                        key={cKey}
                        type="button"
                        onClick={() => void handleUpdatePreferences({ themeColor: cKey })}
                        title={lang === 'bn' ? spec.labelBn : spec.labelEn}
                        className={`w-6 h-6 rounded-full ${spec.swatchBg} flex items-center justify-center text-white transition-transform ${
                          active ? 'ring-2 ring-offset-2 ring-slate-400 scale-110' : 'opacity-85 hover:opacity-100'
                        }`}
                      >
                        {active && <Check className="w-3.5 h-3.5" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Role-Specific Primary Tabs (Shown when not inside Settings panel) */}
      {settingsPanel === null ? (
        <div className={`px-3 py-2 border-b ${subSurfaceBg} flex items-center gap-1.5 overflow-x-auto shrink-0`}>
          {roleTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setActiveTab(tab.key);
                setStatusNotice(null);
                setComposerError(null);
                setCreatingGroup(false);
                setShowGroupMembersDrawer(false);
                if (tab.key !== 'personal_msg' && tab.key !== 'group_msg') {
                  setInlineListConvId('');
                }
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                activeTab === tab.key
                  ? palette.tabActive
                  : isMessengerDark
                    ? 'text-slate-300 hover:bg-slate-800'
                    : 'text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              <span>{tab.label}</span>
              {(tab.badge || 0) > 0 && (
                <span className="px-1.5 py-0.2 rounded bg-rose-600 text-white text-[10px]">
                  {tab.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      ) : (
        <div className={`px-3 py-2 border-b ${subSurfaceBg} flex items-center justify-between gap-2 shrink-0`}>
          <button
            type="button"
            onClick={() => setSettingsPanel(null)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border ${borderClass} text-xs font-semibold`}
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{lang === 'bn' ? 'মেসেঞ্জারে ফিরুন' : 'Back to Messages'}</span>
          </button>
          <span className="text-xs font-bold">
            {settingsPanel === 'chat'
              ? lang === 'bn'
                ? 'চ্যাটের সেটিং'
                : 'Chat Settings'
              : settingsPanel === 'sound'
                ? lang === 'bn'
                  ? 'সাউন্ড ও টোন সেটিং'
                  : 'Sound Settings'
                : settingsPanel === 'block'
                  ? lang === 'bn'
                    ? 'Block ও Unblock তালিকা'
                    : 'Block & Unblock'
                  : lang === 'bn'
                    ? 'থিম ও মোড সেটিং'
                    : 'Theme & Appearance'}
          </span>
        </div>
      )}

      {statusNotice && (
        <div
          className={`mx-3 mt-2 px-3 py-2 rounded-lg text-xs flex items-center justify-between gap-2 shrink-0 border ${
            statusNotice.ok
              ? isMessengerDark
                ? palette.accentSoftDark
                : palette.accentSoftLight
              : isMessengerDark
                ? 'bg-rose-950/50 text-rose-200 border-rose-800'
                : 'bg-rose-50 text-rose-800 border-rose-200'
          }`}
        >
          <span>{statusNotice.text}</span>
          <button type="button" onClick={() => setStatusNotice(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* SETTINGS PANELS (Opened from Three-Dot Menu) */}
      {settingsPanel === 'chat' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          <div className={`rounded-xl border p-4 space-y-3 ${cardBg}`}>
            <div className="font-bold text-sm flex items-center gap-2">
              <Sliders className="w-4 h-4" />
              <span>{lang === 'bn' ? 'চ্যাটের সাধারণ সেটিং' : 'General Chat Preferences'}</span>
            </div>

            <label className="flex items-center justify-between gap-3 py-1.5 cursor-pointer">
              <div>
                <div className="font-semibold">
                  {lang === 'bn' ? 'Enter চাপলেই মেসেজ পাঠান' : 'Press Enter to Send'}
                </div>
                <div className={`text-[11px] ${mutedText}`}>
                  {lang === 'bn'
                    ? 'নতুন লাইন লিখতে Shift+Enter ব্যবহার করুন।'
                    : 'Use Shift+Enter for a new line.'}
                </div>
              </div>
              <input
                type="checkbox"
                checked={enterToSend}
                onChange={(e) => void handleUpdatePreferences({ enterToSend: e.target.checked })}
              />
            </label>

            <label className="flex items-center justify-between gap-3 py-1.5 cursor-pointer">
              <div>
                <div className="font-semibold">
                  {lang === 'bn' ? 'পপআপ নোটিফিকেশন দেখান' : 'Show Official Popup Alerts'}
                </div>
                <div className={`text-[11px] ${mutedText}`}>
                  {lang === 'bn'
                    ? 'স্কুলের জরুরি ও অফিসিয়াল মেসেজ এলে স্ক্রিনে পপআপ দেখাবে।'
                    : 'Display floating announcement cards when official messages arrive.'}
                </div>
              </div>
              <input
                type="checkbox"
                checked={showPopups}
                onChange={(e) => void handleUpdatePreferences({ showPopups: e.target.checked })}
              />
            </label>

            <div className="pt-1">
              <div className="font-semibold mb-1.5">
                {lang === 'bn' ? 'মেসেজের ফন্ট সাইজ' : 'Message Font Size'}
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ['sm', lang === 'bn' ? 'ছোট (Small)' : 'Small'],
                    ['md', lang === 'bn' ? 'মাঝারি (Normal)' : 'Normal'],
                    ['lg', lang === 'bn' ? 'বড় (Large)' : 'Large'],
                  ] as const
                ).map(([sz, label]) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => void handleUpdatePreferences({ fontSize: sz })}
                    className={`px-3 py-1.5 rounded-lg border font-semibold ${
                      fontSize === sz
                        ? `${palette.primaryBtn} border-transparent`
                        : `${borderClass} ${mutedText}`
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className={`rounded-xl border p-4 space-y-2.5 ${cardBg}`}>
            <div className="font-bold text-sm">
              {lang === 'bn' ? 'বিভাগভিত্তিক সাউন্ড মিউট' : 'Mute Alerts by Category'}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {MESSENGER_CATEGORY_LIST.filter(
                (c) => !['all', 'unread', 'read'].includes(c.key)
              ).map((cat) => {
                const muted = mutedCategories.includes(cat.key);
                return (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() => {
                      const cur = new Set(mutedCategories);
                      if (muted) cur.delete(cat.key);
                      else cur.add(cat.key);
                      void handleUpdatePreferences({ mutedCategories: Array.from(cur) });
                    }}
                    className={`px-2 py-1 rounded border text-[11px] ${
                      muted
                        ? 'bg-amber-100 border-amber-300 text-amber-900'
                        : `${borderClass} ${mutedText}`
                    }`}
                  >
                    {muted ? '🔇 ' : '🔔 '}
                    {lang === 'bn' ? cat.labelBn : cat.labelEn}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {settingsPanel === 'sound' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          <div className={`rounded-xl border p-4 space-y-3 ${cardBg}`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-sm">
                {soundEnabled && !muteAll ? (
                  <Volume2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <VolumeX className="w-4 h-4 text-slate-400" />
                )}
                <span>{lang === 'bn' ? 'সাউন্ড চালু/বন্ধ ও পরিবর্তন' : 'Sound & Alert Tones'}</span>
              </div>
              <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={soundEnabled}
                  onChange={(e) => void handleUpdatePreferences({ soundEnabled: e.target.checked })}
                />
                <span>{lang === 'bn' ? 'সাউন্ড চালু' : 'Sound On'}</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'রিংটোন প্রিসেট' : 'Alert Tone Preset'}
                </label>
                <div className="flex gap-1.5">
                  <select
                    value={soundPreset}
                    onChange={(e) => {
                      const preset = e.target.value as MessengerSoundPreset;
                      void handleUpdatePreferences({ soundPreset: preset });
                      void playMessengerSound(preset, soundVolumePct);
                    }}
                    className={`flex-1 px-2.5 py-1.5 rounded-lg border ${inputBg}`}
                  >
                    {SOUND_PRESET_OPTIONS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {lang === 'bn' ? p.labelBn : p.labelEn}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void playMessengerSound(soundPreset, soundVolumePct)}
                    className={`px-3 py-1.5 rounded-lg border font-semibold ${borderClass}`}
                  >
                    {lang === 'bn' ? 'শুনুন' : 'Test'}
                  </button>
                </div>
              </div>

              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'ভলিউম' : 'Volume'} ({soundVolumePct}%)
                </label>
                <input
                  type="range"
                  min={10}
                  max={100}
                  step={5}
                  value={soundVolumePct}
                  onChange={(e) =>
                    void handleUpdatePreferences({ volume: Number(e.target.value) })
                  }
                  className="w-full"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 cursor-pointer text-amber-600 font-medium">
              <input
                type="checkbox"
                checked={muteAll}
                onChange={(e) => void handleUpdatePreferences({ muteAll: e.target.checked })}
              />
              <span>
                {lang === 'bn' ? 'সকল সাউন্ড সাময়িকভাবে নিঃশব্দ (Mute All)' : 'Mute All Sounds'}
              </span>
            </label>

            <div className={`p-2.5 rounded-lg border text-[11px] flex items-start gap-2 ${subSurfaceBg}`}>
              <Info className="w-4 h-4 shrink-0 text-sky-600 mt-0.5" />
              <span>
                {lang === 'bn'
                  ? 'নোট: ব্রাউজারের নিয়ম অনুযায়ী ইন-অ্যাপ সাউন্ড প্রথম ক্লিকের পর বাজে এবং ব্যাকগ্রাউন্ডে নতুন মেসেজ এলে সাথে সাথে সাউন্ড ও আপডেট হবে।'
                  : 'In-app alert tones play after first interaction and ring automatically when background sync detects new messages.'}
              </span>
            </div>
          </div>
        </div>
      )}

      {settingsPanel === 'block' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* Currently Blocked List */}
          <div className={`rounded-xl border p-4 space-y-3 ${cardBg}`}>
            <div className="flex items-center gap-2 font-bold text-sm">
              <ShieldAlert className="w-4 h-4 text-rose-600" />
              <span>{lang === 'bn' ? 'ব্লক করা ব্যবহারকারী (Unblock করুন)' : 'Blocked Users'}</span>
            </div>
            <p className={`text-[11px] ${mutedText}`}>
              {lang === 'bn'
                ? 'ব্লক করলে ব্যক্তিগত মেসেজ ও সাউন্ড বন্ধ থাকবে। তবে স্কুলের অফিসিয়াল ঘোষণা ও সিস্টেম এলার্ট চালু থাকবে।'
                : 'Blocking stops personal messages and sound from that user while keeping Official School Announcements active.'}
            </p>
            {blockedUsers.filter((b) => b.active !== false && b.blockerUid === user.uid).length === 0 ? (
              <div className={`py-4 text-center ${mutedText}`}>
                {lang === 'bn' ? 'বর্তমানে কেউ ব্লক করা নেই।' : 'No users are currently blocked.'}
              </div>
            ) : (
              <div className="space-y-2">
                {blockedUsers
                  .filter((b) => b.active !== false && b.blockerUid === user.uid)
                  .map((b) => (
                    <div
                      key={b.id}
                      className={`flex items-center justify-between p-2.5 rounded-lg border ${borderClass}`}
                    >
                      <div>
                        <div className="font-semibold">{b.blockedName || b.blockedUid}</div>
                        <div className={`text-[10px] ${mutedText}`}>{b.blockedRole}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleToggleBlock(b.blockedUid, false)}
                        className="px-3 py-1 rounded-lg border border-emerald-600 text-emerald-600 font-semibold"
                      >
                        Unblock
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>

          {/* Search directory to Block someone */}
          <div className={`rounded-xl border p-4 space-y-3 ${cardBg}`}>
            <div className="font-bold text-sm">
              {lang === 'bn' ? 'নতুন কাউকে Block করুন' : 'Block a User'}
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={blockSearchTerm}
                onChange={(e) => setBlockSearchTerm(e.target.value)}
                placeholder={lang === 'bn' ? 'নাম বা ক্লাস লিখে খুঁজুন...' : 'Search by name or class...'}
                className={`w-full pl-8 pr-3 py-1.5 rounded-lg border ${inputBg}`}
              />
            </div>
            <div className="max-h-56 overflow-y-auto space-y-1.5">
              {blockableDirectoryUsers.map((entry) => (
                <div
                  key={entry.uid}
                  className={`flex items-center justify-between p-2 rounded-lg border ${borderClass}`}
                >
                  <div className="min-w-0">
                    <div className="font-semibold truncate">
                      {lang === 'bn' ? entry.nameBn || entry.nameEn : entry.nameEn || entry.nameBn}
                    </div>
                    <div className={`text-[10px] ${mutedText}`}>
                      {entry.role}
                      {entry.className ? ` · ${entry.className}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmBlockTarget({
                        uid: entry.uid,
                        name: lang === 'bn' ? entry.nameBn || entry.nameEn : entry.nameEn || entry.nameBn,
                        role: String(entry.role),
                      })
                    }
                    className="px-2.5 py-1 rounded border border-rose-500 text-rose-600 font-semibold shrink-0"
                  >
                    Block
                  </button>
                </div>
              ))}
              {blockableDirectoryUsers.length === 0 && (
                <div className={`py-4 text-center ${mutedText}`}>
                  {lang === 'bn' ? 'কোনো ব্যবহারকারী পাওয়া যায়নি।' : 'No matching users found.'}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {settingsPanel === 'appearance' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          <div className={`rounded-xl border p-4 space-y-4 ${cardBg}`}>
            <div className="font-bold text-sm flex items-center gap-2">
              <Palette className="w-4 h-4" />
              <span>{lang === 'bn' ? 'Light Mode, Dark Mode এবং Theme/Color' : 'Mode & Theme Color'}</span>
            </div>

            <div>
              <div className="font-semibold mb-2">
                {lang === 'bn' ? 'মেসেঞ্জার মোড নির্বাচন করুন' : 'Display Mode'}
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ['light', lang === 'bn' ? 'Light Mode' : 'Light Mode', Sun],
                    ['dark', lang === 'bn' ? 'Dark Mode' : 'Dark Mode', Moon],
                    ['auto', lang === 'bn' ? 'Auto (পোর্টাল অনুযায়ী)' : 'Auto (Follow Portal)', Shield],
                  ] as const
                ).map(([mKey, mLabel, Icon]) => (
                  <button
                    key={mKey}
                    type="button"
                    onClick={() => void handleUpdatePreferences({ themeMode: mKey })}
                    className={`px-3 py-2 rounded-xl border font-semibold flex items-center justify-center gap-1.5 ${
                      themeMode === mKey
                        ? `${palette.primaryBtn} border-transparent`
                        : `${borderClass} ${mutedText}`
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{mLabel}</span>
                  </button>
                ))}
              </div>
            </div>

            {onTogglePortalDarkMode && (
              <div className={`p-3 rounded-xl border ${subSurfaceBg} flex items-center justify-between gap-2`}>
                <span className="font-medium">
                  {lang === 'bn' ? 'সম্পূর্ণ পোর্টালের Dark/Light বদলাতে চান?' : 'Toggle entire portal Light/Dark?'}
                </span>
                <button
                  type="button"
                  onClick={onTogglePortalDarkMode}
                  className={`px-3 py-1.5 rounded-lg border ${borderClass} font-semibold`}
                >
                  {portalDarkMode ? (lang === 'bn' ? 'Light করুন' : 'Switch Light') : lang === 'bn' ? 'Dark করুন' : 'Switch Dark'}
                </button>
              </div>
            )}

            <div>
              <div className="font-semibold mb-2">
                {lang === 'bn' ? 'Theme / Accent Color' : 'Theme / Accent Color'}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(Object.keys(THEME_PALETTES) as MessengerThemeColor[]).map((cKey) => {
                  const spec = THEME_PALETTES[cKey];
                  const active = themeColor === cKey;
                  return (
                    <button
                      key={cKey}
                      type="button"
                      onClick={() => void handleUpdatePreferences({ themeColor: cKey })}
                      className={`p-2.5 rounded-xl border flex items-center justify-between ${
                        active ? `${palette.primaryBtn} border-transparent` : borderClass
                      }`}
                    >
                      <span className="flex items-center gap-2 font-semibold">
                        <span className={`w-4 h-4 rounded-full ${spec.swatchBg} border border-white/40`} />
                        <span>{lang === 'bn' ? spec.labelBn : spec.labelEn}</span>
                      </span>
                      {active && <Check className="w-4 h-4" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STRUCTURED ROLE TABS BODY */}
      {settingsPanel === null && (
        <>
          {/* 1. STUDENT MESSAGING (Student / Teacher / Admin): Class -> Student Name -> Send */}
          {activeTab === 'student_msg' && (
            <div className="flex-1 min-h-0 flex flex-col">
              {isTeacherUser && authoritativeTeacherClasses.length === 0 && (
                <div className="mx-3 mt-2 px-3 py-2 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-xs shrink-0">
                  {lang === 'bn'
                    ? 'আপনার অ্যাকাউন্টে এখনো কোনো শ্রেণি (Assigned Class) বরাদ্দ করা নেই। তাই শিক্ষার্থী বার্তা সীমাবদ্ধ রয়েছে।'
                    : 'No assigned classes are configured for your Teacher account. Student messaging is restricted to assigned classes.'}
                </div>
              )}
              <div className={`p-3 border-b ${subSurfaceBg} grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs shrink-0`}>
                <div>
                  <label className="block mb-1 font-semibold">
                    {lang === 'bn' ? '১. ক্লাস নির্বাচন করুন' : '1. Select Class'}
                  </label>
                  <select
                    value={selectedStudentClass}
                    onChange={(e) => {
                      setSelectedStudentClass(e.target.value);
                      setSelectedStudentUid('');
                    }}
                    className={`w-full px-3 py-2 rounded-lg border ${inputBg}`}
                  >
                    <option value="">{lang === 'bn' ? '-- ক্লাস নির্বাচন --' : '-- Select Class --'}</option>
                    {selectableStudentClasses.map((cls) => (
                      <option key={cls} value={cls}>
                        {cls}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block mb-1 font-semibold">
                    {lang === 'bn' ? '২. শিক্ষার্থীর নাম নির্বাচন' : '2. Select Student'}
                  </label>
                  <select
                    value={selectedStudentUid}
                    onChange={(e) => setSelectedStudentUid(e.target.value)}
                    disabled={!selectedStudentClass}
                    className={`w-full px-3 py-2 rounded-lg border ${inputBg} disabled:opacity-50`}
                  >
                    <option value="">
                      {lang === 'bn'
                        ? studentsInSelectedClass.length === 0
                          ? '-- এই ক্লাসে কোনো শিক্ষার্থী পাওয়া যায়নি --'
                          : '-- শিক্ষার্থীর নাম নির্বাচন --'
                        : '-- Select Student --'}
                    </option>
                    {studentsInSelectedClass.map((s) => (
                      <option key={s.uid} value={s.uid}>
                        {lang === 'bn' ? s.nameBn || s.nameEn : s.nameEn || s.nameBn}
                        {s.roll ? ` (Roll: ${s.roll})` : ''}
                        {s.section ? ` · ${s.section}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {selectedStudentUid ? (
                renderConversationThread(
                  (() => {
                    const s = studentsInSelectedClass.find((x) => x.uid === selectedStudentUid);
                    return s
                      ? lang === 'bn'
                        ? s.nameBn || s.nameEn
                        : s.nameEn || s.nameBn
                      : selectedConv?.title || '';
                  })(),
                  `${selectedStudentClass}${
                    (() => {
                      const s = studentsInSelectedClass.find((x) => x.uid === selectedStudentUid);
                      return s?.roll ? ` · Roll ${s.roll}` : '';
                    })()
                  }`
                )
              ) : (
                <div className={`flex-1 flex flex-col items-center justify-center p-6 text-center text-xs ${mutedText} gap-2`}>
                  <GraduationCap className="w-8 h-8 opacity-40" />
                  <p>
                    {lang === 'bn'
                      ? 'মেসেজ পাঠাতে প্রথমে ক্লাস এবং শিক্ষার্থীর নাম নির্বাচন করুন।'
                      : 'Select a Class and Student name above to start messaging.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* 2. TEACHER MESSAGING (Student / Teacher / Admin / Staff): Teacher Name -> Send */}
          {activeTab === 'teacher_msg' && (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className={`p-3 border-b ${subSurfaceBg} text-xs shrink-0`}>
                <label className="block mb-1 font-semibold">
                  {lang === 'bn' ? 'শিক্ষকের নাম নির্বাচন করুন' : 'Select Teacher'}
                </label>
                <select
                  value={selectedTeacherUid}
                  onChange={(e) => setSelectedTeacherUid(e.target.value)}
                  className={`w-full px-3 py-2 rounded-lg border ${inputBg}`}
                >
                  <option value="">
                    {lang === 'bn'
                      ? teacherOptions.length === 0
                        ? '-- কোনো শিক্ষক পাওয়া যায়নি --'
                        : '-- শিক্ষকের নাম নির্বাচন করুন --'
                      : '-- Select Teacher --'}
                  </option>
                  {teacherOptions.map((t) => (
                    <option key={t.uid} value={t.uid}>
                      {lang === 'bn' ? t.nameBn || t.nameEn : t.nameEn || t.nameBn}{' '}
                      ({t.role === 'head_teacher'
                        ? lang === 'bn'
                          ? 'প্রধান শিক্ষক'
                          : 'Head Teacher'
                        : t.role === 'teacher'
                          ? lang === 'bn'
                            ? 'শিক্ষক'
                            : 'Teacher'
                          : t.role})
                    </option>
                  ))}
                </select>
              </div>

              {selectedTeacherUid ? (
                renderConversationThread(
                  (() => {
                    const t = teacherOptions.find((x) => x.uid === selectedTeacherUid);
                    return t
                      ? lang === 'bn'
                        ? t.nameBn || t.nameEn
                        : t.nameEn || t.nameBn
                      : selectedConv?.title || '';
                  })(),
                  (() => {
                    const t = teacherOptions.find((x) => x.uid === selectedTeacherUid);
                    return t?.role === 'head_teacher'
                      ? lang === 'bn'
                        ? 'প্রধান শিক্ষক'
                        : 'Head Teacher'
                      : lang === 'bn'
                        ? 'শিক্ষক'
                        : 'Teacher';
                  })()
                )
              ) : (
                <div className={`flex-1 flex flex-col items-center justify-center p-6 text-center text-xs ${mutedText} gap-2`}>
                  <UserCheck className="w-8 h-8 opacity-40" />
                  <p>
                    {lang === 'bn'
                      ? 'উপর থেকে শিক্ষকের নাম নির্বাচন করলে চ্যাট ওপেন হবে।'
                      : 'Select a teacher above to open direct messaging.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* 3. GUARDIAN MESSAGING (Teacher / Admin): Class -> Student -> Linked Guardian */}
          {activeTab === 'guardian_msg' && (
            <div className="flex-1 min-h-0 flex flex-col">
              {isTeacherUser && authoritativeTeacherClasses.length === 0 && (
                <div className="mx-3 mt-2 px-3 py-2 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-xs shrink-0">
                  {lang === 'bn'
                    ? 'আপনার অ্যাকাউন্টে এখনো কোনো শ্রেণি (Assigned Class) বরাদ্দ করা নেই। তাই অভিভাবক বার্তা সীমাবদ্ধ রয়েছে।'
                    : 'No assigned classes are configured for your Teacher account. Guardian messaging is restricted to assigned classes.'}
                </div>
              )}
              <div className={`p-3 border-b ${subSurfaceBg} grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs shrink-0`}>
                <div>
                  <label className="block mb-1 font-semibold">
                    {lang === 'bn' ? '১. ক্লাস নির্বাচন করুন' : '1. Select Class'}
                  </label>
                  <select
                    value={selectedGuardianClass}
                    onChange={(e) => {
                      setSelectedGuardianClass(e.target.value);
                      setSelectedGuardianStudentId('');
                    }}
                    className={`w-full px-3 py-2 rounded-lg border ${inputBg}`}
                  >
                    <option value="">{lang === 'bn' ? '-- ক্লাস নির্বাচন --' : '-- Select Class --'}</option>
                    {selectableStudentClasses.map((cls) => (
                      <option key={cls} value={cls}>
                        {cls}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block mb-1 font-semibold">
                    {lang === 'bn' ? '২. শিক্ষার্থীর নাম নির্বাচন' : '2. Select Student'}
                  </label>
                  <select
                    value={selectedGuardianStudentId}
                    onChange={(e) => setSelectedGuardianStudentId(e.target.value)}
                    disabled={!selectedGuardianClass}
                    className={`w-full px-3 py-2 rounded-lg border ${inputBg} disabled:opacity-50`}
                  >
                    <option value="">
                      {lang === 'bn'
                        ? guardianSelectableStudents.length === 0
                          ? '-- কোনো শিক্ষার্থী পাওয়া যায়নি --'
                          : '-- শিক্ষার্থীর নাম নির্বাচন --'
                        : '-- Select Student --'}
                    </option>
                    {guardianSelectableStudents.map((item) => (
                      <option key={item.studentKey} value={item.studentKey}>
                        {item.studentName}
                        {item.roll ? ` (Roll: ${item.roll})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                {selectedGuardianOption && (
                  <div
                    className={`sm:col-span-2 px-3 py-2 rounded-lg border text-[11px] flex items-center justify-between gap-2 ${
                      selectedGuardianOption.parentEntry
                        ? isMessengerDark
                          ? palette.accentSoftDark
                          : palette.accentSoftLight
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    {selectedGuardianOption.parentEntry ? (
                      <>
                        <span>
                          <strong>{lang === 'bn' ? 'সংশ্লিষ্ট অভিভাবক:' : 'Guardian:'}</strong>{' '}
                          {lang === 'bn'
                            ? selectedGuardianOption.parentEntry.nameBn ||
                              selectedGuardianOption.parentEntry.nameEn
                            : selectedGuardianOption.parentEntry.nameEn ||
                              selectedGuardianOption.parentEntry.nameBn}
                        </span>
                        <span className="opacity-80">
                          {lang === 'bn' ? 'শিক্ষার্থী:' : 'Student:'} {selectedGuardianOption.studentName}
                        </span>
                      </>
                    ) : (
                      <span>
                        {lang === 'bn'
                          ? 'এই শিক্ষার্থীর সাথে এখনো কোনো অভিভাবক অ্যাকাউন্ট লিঙ্ক করা নেই।'
                          : 'No guardian account is linked to this student yet.'}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {selectedGuardianOption?.parentEntry ? (
                renderConversationThread(
                  lang === 'bn'
                    ? selectedGuardianOption.parentEntry.nameBn ||
                        selectedGuardianOption.parentEntry.nameEn
                    : selectedGuardianOption.parentEntry.nameEn ||
                        selectedGuardianOption.parentEntry.nameBn,
                  `${lang === 'bn' ? 'অভিভাবক · শিক্ষার্থী:' : 'Guardian · Student:'} ${
                    selectedGuardianOption.studentName
                  } (${selectedGuardianClass})`
                )
              ) : (
                <div className={`flex-1 flex flex-col items-center justify-center p-6 text-center text-xs ${mutedText} gap-2`}>
                  <Users className="w-8 h-8 opacity-40" />
                  <p>
                    {lang === 'bn'
                      ? 'ক্লাস ও শিক্ষার্থীর নাম নির্বাচন করলে সরাসরি ওই শিক্ষার্থীর অভিভাবকের কাছে মেসেজ পাঠানোর বক্স খুলবে।'
                      : 'Select a Class and Student to message their linked Parent/Guardian.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* 4. PARENT -> HEAD TEACHER */}
          {activeTab === 'head_teacher' && (
            <div className="flex-1 min-h-0 flex flex-col">
              <div
                className={`px-3 py-2 border-b text-[11px] flex items-center gap-2 shrink-0 ${
                  isMessengerDark ? palette.accentSoftDark : palette.accentSoftLight
                }`}
              >
                <Building2 className="w-4 h-4 shrink-0" />
                <span>
                  {lang === 'bn'
                    ? 'এই মেসেজ সরাসরি স্কুলের প্রধান শিক্ষকের ইনবক্সে যাবে।'
                    : 'Messages sent here go directly to the Head Teacher.'}
                </span>
              </div>
              {renderConversationThread(
                lang === 'bn'
                  ? headTeacherTarget.nameBn || headTeacherTarget.nameEn
                  : headTeacherTarget.nameEn || headTeacherTarget.nameBn,
                lang === 'bn' ? 'প্রধান শিক্ষক' : 'Head Teacher'
              )}
            </div>
          )}

          {/* 5. PARENT -> SCHOOL ADMIN */}
          {activeTab === 'school_admin' && (
            <div className="flex-1 min-h-0 flex flex-col">
              <div
                className={`px-3 py-2 border-b text-[11px] flex items-center gap-2 shrink-0 ${
                  isMessengerDark ? palette.accentSoftDark : palette.accentSoftLight
                }`}
              >
                <Shield className="w-4 h-4 shrink-0" />
                <span>
                  {lang === 'bn'
                    ? 'এই মেসেজ সরাসরি স্কুল অ্যাডমিন (প্রশাসন) ড্যাশবোর্ডে যাবে।'
                    : 'Messages sent here go directly to School Administration.'}
                </span>
              </div>
              {renderConversationThread(
                lang === 'bn'
                  ? schoolAdminTarget.nameBn || schoolAdminTarget.nameEn
                  : schoolAdminTarget.nameEn || schoolAdminTarget.nameBn,
                lang === 'bn' ? 'স্কুল প্রশাসন (অ্যাডমিন)' : 'School Administration'
              )}
            </div>
          )}

          {/* 6. CLASS MESSAGE (Teacher & Admin Broadcast to all students of a selected class) */}
          {activeTab === 'class_msg' && canSendClassBroadcast(user.role) && (
            <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
              <div className="p-4 space-y-4">
                <div
                  className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                    isMessengerDark ? palette.accentSoftDark : palette.accentSoftLight
                  }`}
                >
                  <Megaphone className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">
                      {lang === 'bn'
                        ? 'Class Message — নির্দিষ্ট ক্লাসের সবার কাছে একসঙ্গে মেসেজ'
                        : 'Class Message — Broadcast to Selected Class'}
                    </div>
                    <p className="text-[11px] opacity-90 mt-0.5">
                      {lang === 'bn'
                        ? 'ক্লাস নির্বাচন করে ওই ক্লাসের সব শিক্ষার্থীর কাছে (এবং চাইলে অভিভাবকদের কপি) একসঙ্গে টেক্সট মেসেজ পাঠান।'
                        : 'Select a class to send a text message simultaneously to all students (and optionally parents) in that class.'}
                    </p>
                  </div>
                </div>

                {availableBroadcastClasses.length === 0 ? (
                  <div className="p-6 text-center rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs">
                    {lang === 'bn'
                      ? 'আপনার অ্যাকাউন্টে এখনো কোনো শ্রেণি (Assigned Class) বরাদ্দ নেই।'
                      : 'No assigned classes are available for your account.'}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="block mb-1 font-medium">
                        {lang === 'bn' ? 'ক্লাস নির্বাচন করুন' : 'Select Class'}
                      </label>
                      <select
                        value={broadcastClass}
                        onChange={(e) => {
                          setBroadcastClass(e.target.value);
                          setBroadcastSection('');
                        }}
                        className={`w-full px-3 py-2 rounded-lg border ${inputBg}`}
                      >
                        {availableBroadcastClasses.map((cls) => (
                          <option key={cls} value={cls}>
                            {cls}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block mb-1 font-medium">
                        {lang === 'bn' ? 'সেকশন (ঐচ্ছিক)' : 'Section (Optional)'}
                      </label>
                      <select
                        value={broadcastSection}
                        onChange={(e) => setBroadcastSection(e.target.value)}
                        className={`w-full px-3 py-2 rounded-lg border ${inputBg}`}
                      >
                        <option value="">{lang === 'bn' ? 'সকল সেকশন' : 'All Sections'}</option>
                        {availableBroadcastSections.map((sec) => (
                          <option key={sec} value={sec}>
                            {sec}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className={`sm:col-span-2 flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border ${subSurfaceBg}`}>
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={
                            settings.notificationPolicy?.allowTeacherClassBroadcastParentCopy === false
                          }
                          checked={
                            broadcastIncludeParents &&
                            settings.notificationPolicy?.allowTeacherClassBroadcastParentCopy !== false
                          }
                          onChange={(e) => setBroadcastIncludeParents(e.target.checked)}
                        />
                        <span>
                          {lang === 'bn'
                            ? 'অভিভাবকদের (Parents) কপি পাঠান'
                            : 'Also send copy to linked Parents'}
                        </span>
                      </label>
                      <span className={`font-bold ${palette.accentText}`}>
                        {lang === 'bn'
                          ? `প্রাপক: ${broadcastRecipientPreview.total} (${broadcastRecipientPreview.studentCount} শিক্ষার্থী + ${broadcastRecipientPreview.parentCount} অভিভাবক)`
                          : `Recipients: ${broadcastRecipientPreview.total} (${broadcastRecipientPreview.studentCount} students + ${broadcastRecipientPreview.parentCount} parents)`}
                      </span>
                    </div>
                  </div>
                )}

                {/* Pending/Failed Offline Class Broadcast Queue */}
                {pendingOfflineMsgs.some((m) => m.conversationType === 'class_broadcast') && (
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-bold text-amber-600">
                      {lang === 'bn' ? 'অফলাইন / ব্যর্থ ব্রডকাস্ট কিউ' : 'Offline / Failed Broadcast Queue'}
                    </h4>
                    {pendingOfflineMsgs
                      .filter((m) => m.conversationType === 'class_broadcast')
                      .map((qm) => (
                        <div
                          key={qm.clientMessageId}
                          className={`p-2.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${
                            qm.status === 'Failed'
                              ? 'border-rose-300 bg-rose-50 text-rose-900'
                              : `${borderClass} ${subSurfaceBg}`
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold truncate">
                              {String(qm.payload?.className || '')}{' '}
                              {qm.payload?.section ? `(${String(qm.payload.section)})` : ''} —{' '}
                              {qm.status}
                            </div>
                            <div className="truncate opacity-85">{qm.text}</div>
                            {qm.errorMessage && (
                              <div className="text-[10px] text-rose-700 mt-0.5">{qm.errorMessage}</div>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={retryingOfflineId === qm.clientMessageId}
                              onClick={() => void handleRetryOfflineMessage(qm)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 text-white font-semibold hover:bg-amber-700 disabled:opacity-40"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>{lang === 'bn' ? 'পুনরায় চেষ্টা' : 'Retry'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDiscardOfflineMessage(qm.clientMessageId)}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded border ${borderClass}`}
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>{lang === 'bn' ? 'বাদ দিন' : 'Discard'}</span>
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}

                {/* Recent Class Message History */}
                <div className="space-y-2">
                  <h4 className={`text-xs font-bold ${mutedText}`}>
                    {lang === 'bn' ? 'সাম্প্রতিক Class Message ইতিহাস' : 'Recent Class Messages'}
                  </h4>
                  <div className="space-y-2 max-h-40 overflow-y-auto">
                    {(bootstrap?.classBroadcasts || []).map((c) => (
                      <div key={c.id} className={`p-2.5 rounded-lg border text-xs ${cardBg}`}>
                        <div className="flex items-center justify-between font-semibold">
                          <span>
                            {c.className}
                            {c.section ? ` (${c.section})` : ''} — {c.recipientCount}{' '}
                            {lang === 'bn' ? 'প্রাপক' : 'recipients'}
                          </span>
                          <span className={`text-[10px] ${mutedText}`}>
                            {c.createdAt ? new Date(c.createdAt).toLocaleString() : ''}
                          </span>
                        </div>
                        <p className="mt-1 opacity-90">{c.text}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              {availableBroadcastClasses.length > 0 &&
                renderTextComposer(
                  'নির্বাচিত ক্লাসের সকল শিক্ষার্থীর জন্য লিখিত মেসেজ লিখুন (সর্বোচ্চ ২০০ শব্দ)...',
                  'Write Class Message (text-only, max 200 words)...'
                )}
            </div>
          )}

          {/* 1. INBOX (Default Open — ONLY 2 Folders: All Messages & Unseen, ONLY Automatic & School Alerts) */}
          {activeTab === 'inbox' && (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className={`p-3 border-b ${borderClass} flex flex-wrap items-center gap-2 shrink-0`}>
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder={lang === 'bn' ? 'স্বয়ংক্রিয় বার্তা ও নোটিশ খুঁজুন...' : 'Search automatic messages & alerts...'}
                    className={`w-full pl-8 pr-3 py-1.5 rounded-lg border ${inputBg} text-xs`}
                  />
                </div>
                {inboxUnseenCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void markRead({ markAll: true })}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border ${borderClass} text-[11px] font-medium`}
                  >
                    <CheckCheck className={`w-3.5 h-3.5 ${palette.accentText}`} />
                    <span>{lang === 'bn' ? 'সব পঠিত' : 'Mark all seen'}</span>
                  </button>
                )}
              </div>

              {/* Strictly 2 Folders ONLY: All Messages & Unseen (No Seen Folder!) */}
              <div className={`px-3 py-2 border-b ${borderClass} flex items-center gap-2 shrink-0`}>
                <button
                  type="button"
                  onClick={() => setInboxFolder('all')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border ${
                    inboxFolder === 'all'
                      ? `${palette.tabActive} border-transparent`
                      : `${borderClass} ${mutedText}`
                  }`}
                >
                  <span>{lang === 'bn' ? 'সকল বার্তা (All Messages)' : 'All Messages'}</span>
                  <span className={`px-1.5 rounded text-[10px] ${inboxFolder === 'all' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'}`}>
                    {automaticInboxNotifications.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setInboxFolder('unread')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold border ${
                    inboxFolder === 'unread'
                      ? `${palette.tabActive} border-transparent`
                      : `${borderClass} ${mutedText}`
                  }`}
                >
                  <span>{lang === 'bn' ? 'অদেখা (Unseen)' : 'Unseen'}</span>
                  {inboxUnseenCount > 0 && (
                    <span className="px-1.5 rounded text-[10px] bg-rose-600 text-white">
                      {inboxUnseenCount}
                    </span>
                  )}
                </button>
              </div>

              <div className={`flex-1 overflow-y-auto divide-y ${dividerClass}`}>
                {filteredInboxNotifications.map((item: UserNotificationItem) => {
                  const catMeta = MESSENGER_CATEGORY_LIST.find((c) => c.key === item.category);
                  const isOfficial =
                    item.isOfficialSchoolMessage || item.category === 'official_announcement';
                  const hasSyncLag =
                    item.eventTime &&
                    item.serverSyncTime &&
                    Math.abs(
                      new Date(item.serverSyncTime).getTime() - new Date(item.eventTime).getTime()
                    ) > 60_000;
                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (!item.read) void markRead({ notificationIds: [item.id] });
                      }}
                      className={`p-3.5 cursor-pointer transition-colors ${
                        !item.read
                          ? isMessengerDark
                            ? 'bg-emerald-950/20'
                            : 'bg-emerald-50/50'
                          : isMessengerDark
                            ? 'hover:bg-slate-900/70'
                            : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {!item.read && (
                            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                          )}
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              isMessengerDark
                                ? 'bg-slate-800 text-slate-300'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {catMeta ? (lang === 'bn' ? catMeta.labelBn : catMeta.labelEn) : item.category}
                          </span>
                          {isOfficial && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-100 text-[10px] font-bold text-emerald-900">
                              <Building2 className="w-3 h-3" />
                              {item.senderName || settings.nameBn}
                            </span>
                          )}
                        </div>
                        <span className={`text-[10px] ${mutedText} whitespace-nowrap`}>
                          {item.eventTime
                            ? new Date(item.eventTime).toLocaleString(
                                lang === 'bn' ? 'bn-BD' : 'en-US',
                                { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                              )
                            : ''}
                        </span>
                      </div>
                      <h4 className="mt-1 text-xs font-bold">
                        {lang === 'bn' ? item.titleBn || item.titleEn : item.titleEn || item.titleBn}
                      </h4>
                      <p className={`mt-0.5 ${msgFontClass} opacity-90 whitespace-pre-line break-words`}>
                        {lang === 'bn' ? item.bodyBn || item.bodyEn : item.bodyEn || item.bodyBn}
                      </p>
                      <div className={`mt-1.5 flex flex-wrap items-center gap-3 text-[10px] ${mutedText}`}>
                        {!isOfficial && item.senderName && (
                          <span>
                            {lang === 'bn' ? 'প্রেরক:' : 'From:'} {item.senderName}
                          </span>
                        )}
                        {!item.read && (
                          <span className={`font-semibold ${palette.accentText}`}>
                            {lang === 'bn' ? 'পঠিত করতে ক্লিক করুন' : 'Tap to mark seen'}
                          </span>
                        )}
                        {hasSyncLag && (
                          <span className="inline-flex items-center gap-1 text-amber-600">
                            <Clock className="w-3 h-3" />
                            {lang === 'bn'
                              ? `সিঙ্ক: ${new Date(item.serverSyncTime).toLocaleTimeString()}`
                              : `Synced: ${new Date(item.serverSyncTime).toLocaleTimeString()}`}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}

                {bootstrap?.notificationsMeta?.hasMore && (
                  <div className="p-3 flex justify-center">
                    <button
                      type="button"
                      disabled={loadingMoreNotifs || isOffline}
                      onClick={() => void loadMoreNotifications()}
                      className={`px-4 py-1.5 rounded-lg border ${borderClass} ${subSurfaceBg} text-[11px] font-semibold hover:opacity-90 disabled:opacity-40`}
                    >
                      {loadingMoreNotifs
                        ? lang === 'bn'
                          ? 'লোড হচ্ছে...'
                          : 'Loading...'
                        : lang === 'bn'
                          ? 'আরও বার্তা লোড করুন'
                          : 'Load More Messages'}
                    </button>
                  </div>
                )}

                {filteredInboxNotifications.length === 0 && (
                  <div className={`py-16 text-center text-xs ${mutedText}`}>
                    {inboxFolder === 'unread'
                      ? lang === 'bn'
                        ? 'কোনো অদেখা (Unseen) স্বয়ংক্রিয় বার্তা নেই।'
                        : 'No unseen automatic messages.'
                      : lang === 'bn'
                        ? 'ইনবক্সে এখনো কোনো স্বয়ংক্রিয় স্কুল বার্তা নেই।'
                        : 'No automatic messages or school alerts yet.'}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 2. PERSONAL MESSAGES (Dedicated Card Section for Role-Scoped 1:1 Chats) */}
          {activeTab === 'personal_msg' && (
            inlineListConvId && selectedConv && selectedConv.type === 'direct' ? (
              renderConversationThread(
                (() => {
                  const otherUid =
                    selectedConv.participantUids.find((u) => !myDeskAliases.has(u)) || '';
                  const other = directory.find((d) => d.uid === otherUid);
                  return other
                    ? lang === 'bn'
                      ? other.nameBn || other.nameEn
                      : other.nameEn || other.nameBn
                    : selectedConv.participantNames?.[otherUid] || selectedConv.title || '';
                })(),
                lang === 'bn' ? 'ব্যক্তিগত কথোপকথন' : 'Personal Conversation',
                () => {
                  setInlineListConvId('');
                  setSelectedConvId('');
                }
              )
            ) : (
              <div className="flex-1 min-h-0 flex flex-col">
                <div className={`p-3 border-b ${borderClass} ${subSurfaceBg} flex flex-wrap items-center justify-between gap-2 shrink-0`}>
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder={lang === 'bn' ? 'ব্যক্তিগত চ্যাট খুঁজুন...' : 'Search personal messages...'}
                      className={`w-full pl-8 pr-3 py-1.5 rounded-lg border ${inputBg} text-xs`}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {isParentUser ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setActiveTab('head_teacher')}
                          className={`px-2.5 py-1.5 rounded-lg font-semibold ${palette.primaryBtn}`}
                        >
                          + {lang === 'bn' ? 'প্রধান শিক্ষক' : 'Head Teacher'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('school_admin')}
                          className={`px-2.5 py-1.5 rounded-lg border ${borderClass} font-semibold`}
                        >
                          + {lang === 'bn' ? 'স্কুল প্রশাসন' : 'School Admin'}
                        </button>
                      </>
                    ) : (
                      <>
                        {(isStudentUser || isTeacherUser || isAdminUser) && (
                          <button
                            type="button"
                            onClick={() => setActiveTab('student_msg')}
                            className={`px-2.5 py-1.5 rounded-lg font-semibold ${palette.primaryBtn}`}
                          >
                            + {lang === 'bn' ? 'শিক্ষার্থী' : 'Student'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setActiveTab('teacher_msg')}
                          className={`px-2.5 py-1.5 rounded-lg border ${borderClass} font-semibold`}
                        >
                          + {lang === 'bn' ? 'শিক্ষক' : 'Teacher'}
                        </button>
                        {(isTeacherUser || isAdminUser) && (
                          <button
                            type="button"
                            onClick={() => setActiveTab('guardian_msg')}
                            className={`px-2.5 py-1.5 rounded-lg border ${borderClass} font-semibold`}
                          >
                            + {lang === 'bn' ? 'অভিভাবক' : 'Guardian'}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className={`flex-1 overflow-y-auto p-3 space-y-2`}>
                  {personalConversations.map((c) => {
                    const unread = Array.from(myDeskAliases).reduce(
                      (sum, a) => sum + Number(c.unreadByUid?.[a] || 0),
                      0
                    );
                    const otherUid =
                      c.participantUids.find((u) => !myDeskAliases.has(u)) || '';
                    const other = directory.find((d) => d.uid === otherUid);
                    const peerRole = other?.role || c.participantRoles?.[otherUid] || '';
                    const title = other
                      ? lang === 'bn'
                        ? other.nameBn || other.nameEn
                        : other.nameEn || other.nameBn
                      : c.participantNames?.[otherUid] || c.title;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setInlineListConvId(c.id);
                          setSelectedConvId(c.id);
                          if (unread > 0) void markRead({ conversationId: c.id });
                        }}
                        className={`w-full text-left p-3 rounded-xl border ${cardBg} hover:opacity-90 flex items-center justify-between gap-3 transition-colors`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold truncate">{title}</span>
                            {peerRole && (
                              <span className={`px-1.5 py-0.5 rounded text-[9px] font-semibold ${subSurfaceBg} border ${borderClass}`}>
                                {peerRole}
                              </span>
                            )}
                          </div>
                          <div className={`text-[11px] truncate mt-0.5 ${mutedText}`}>
                            {c.lastMessageText || (lang === 'bn' ? 'কথোপকথন খুলুন' : 'Open conversation')}
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          {c.lastMessageAt && (
                            <span className={`text-[10px] ${mutedText}`}>
                              {new Date(c.lastMessageAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          )}
                          {unread > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                              {unread}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}

                  {personalConversations.length === 0 && (
                    <div className={`py-14 text-center text-xs ${mutedText} space-y-2`}>
                      <MessageCircle className="w-8 h-8 opacity-35 mx-auto" />
                      <p>
                        {lang === 'bn'
                          ? 'কোনো ব্যক্তিগত কথোপকথন নেই। উপরের বোতাম দিয়ে নতুন বার্তা শুরু করুন।'
                          : 'No personal conversations yet. Start one using the quick options above.'}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )
          )}

          {/* 3. GROUP MESSAGES (Active Groups + Preserved Historical Groups) */}
          {activeTab === 'group_msg' && (
            creatingGroup ? (
              <form onSubmit={(e) => void handleCreateGroup(e)} className="flex-1 min-h-0 flex flex-col p-4 space-y-3 overflow-y-auto text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-bold text-sm">
                    <Users className="w-4 h-4" />
                    <span>{lang === 'bn' ? 'নতুন গ্রুপ তৈরি করুন' : 'Create New Group'}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCreatingGroup(false)}
                    className={`px-2.5 py-1 rounded-lg border ${borderClass}`}
                  >
                    {lang === 'bn' ? 'বাতিল' : 'Cancel'}
                  </button>
                </div>

                <div>
                  <label className="block mb-1 font-semibold">
                    {lang === 'bn' ? 'গ্রুপের নাম' : 'Group Name'}
                  </label>
                  <input
                    type="text"
                    required
                    value={newGroupTitle}
                    onChange={(e) => setNewGroupTitle(e.target.value)}
                    placeholder={lang === 'bn' ? 'যেমন: দশম শ্রেণি শিক্ষক প্যানেল' : 'e.g. Class 10 Teachers'}
                    className={`w-full px-3 py-2 rounded-lg border ${inputBg}`}
                  />
                </div>

                <div className="flex-1 min-h-0 flex flex-col space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold">
                      {lang === 'bn' ? 'সদস্য নির্বাচন করুন' : 'Select Members'} ({selectedNewGroupMemberUids.length})
                    </label>
                  </div>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={newGroupMemberSearch}
                      onChange={(e) => setNewGroupMemberSearch(e.target.value)}
                      placeholder={lang === 'bn' ? 'নাম বা রোল লিখে খুঁজুন...' : 'Search name or role...'}
                      className={`w-full pl-8 pr-3 py-1.5 rounded-lg border ${inputBg}`}
                    />
                  </div>
                  <div className={`flex-1 max-h-60 overflow-y-auto border ${borderClass} rounded-xl divide-y ${dividerClass}`}>
                    {eligibleGroupDirectoryUsers.map((d) => {
                      const checked = selectedNewGroupMemberUids.includes(d.uid);
                      return (
                        <label
                          key={d.uid}
                          className="flex items-center justify-between gap-2 p-2.5 cursor-pointer hover:opacity-90"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold truncate">
                              {lang === 'bn' ? d.nameBn || d.nameEn : d.nameEn || d.nameBn}
                            </div>
                            <div className={`text-[10px] ${mutedText}`}>
                              {d.role}
                              {d.className ? ` · ${d.className}` : ''}
                            </div>
                          </div>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedNewGroupMemberUids((prev) =>
                                e.target.checked ? [...prev, d.uid] : prev.filter((x) => x !== d.uid)
                              );
                            }}
                          />
                        </label>
                      );
                    })}
                    {eligibleGroupDirectoryUsers.length === 0 && (
                      <div className={`p-4 text-center ${mutedText}`}>
                        {lang === 'bn' ? 'কোনো সদস্য পাওয়া যায়নি।' : 'No eligible users found.'}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={submittingGroup || !newGroupTitle.trim() || selectedNewGroupMemberUids.length === 0}
                    className={`px-4 py-2 rounded-lg font-semibold ${palette.primaryBtn} disabled:opacity-40`}
                  >
                    {submittingGroup
                      ? '...'
                      : lang === 'bn'
                        ? 'গ্রুপ তৈরি করুন'
                        : 'Create Group'}
                  </button>
                </div>
              </form>
            ) : inlineListConvId && selectedConv && selectedConv.type === 'group' ? (
              renderConversationThread(
                selectedConv.title || (lang === 'bn' ? 'গ্রুপ চ্যাট' : 'Group Chat'),
                `${selectedConv.participantUids.length} ${lang === 'bn' ? 'জন সদস্য' : 'members'}`,
                () => {
                  setInlineListConvId('');
                  setSelectedConvId('');
                  setShowGroupMembersDrawer(false);
                }
              )
            ) : (
              <div className="flex-1 min-h-0 flex flex-col">
                <div className={`p-3 border-b ${borderClass} ${subSurfaceBg} flex flex-wrap items-center justify-between gap-2 shrink-0`}>
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder={lang === 'bn' ? 'গ্রুপ খুঁজুন...' : 'Search groups...'}
                      className={`w-full pl-8 pr-3 py-1.5 rounded-lg border ${inputBg} text-xs`}
                    />
                  </div>
                  {canCreateGroupChat(user.role, settings.notificationPolicy) && (
                    <button
                      type="button"
                      onClick={() => setCreatingGroup(true)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${palette.primaryBtn}`}
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>{lang === 'bn' ? '+ নতুন গ্রুপ' : '+ New Group'}</span>
                    </button>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-3 space-y-2">
                  {groupConversations.map((c) => {
                    const unread = Array.from(myDeskAliases).reduce(
                      (sum, a) => sum + Number(c.unreadByUid?.[a] || 0),
                      0
                    );
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setInlineListConvId(c.id);
                          setSelectedConvId(c.id);
                          setShowGroupMembersDrawer(false);
                          if (unread > 0) void markRead({ conversationId: c.id });
                        }}
                        className={`w-full text-left p-3 rounded-xl border ${cardBg} hover:opacity-90 flex items-center justify-between gap-3`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold truncate">{c.title}</span>
                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-semibold ${subSurfaceBg} border ${borderClass}`}>
                              {c.participantUids.length} {lang === 'bn' ? 'সদস্য' : 'members'}
                            </span>
                          </div>
                          <div className={`text-[11px] truncate mt-0.5 ${mutedText}`}>
                            {c.lastMessageText || (lang === 'bn' ? 'গ্রুপ চ্যাট খুলুন' : 'Open group chat')}
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          {c.lastMessageAt && (
                            <span className={`text-[10px] ${mutedText}`}>
                              {new Date(c.lastMessageAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          )}
                          {unread > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                              {unread}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}

                  {groupConversations.length === 0 && (
                    <div className={`py-14 text-center text-xs ${mutedText} space-y-2`}>
                      <Users className="w-8 h-8 opacity-35 mx-auto" />
                      <p>
                        {lang === 'bn'
                          ? 'এখনো কোনো গ্রুপ মেসেজ নেই।'
                          : 'No group conversations yet.'}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )
          )}
        </>
      )}

      {/* BLOCK CONFIRMATION MODAL */}
      {confirmBlockTarget && (
        <div className="fixed inset-0 z-[90] bg-slate-950/60 flex items-center justify-center p-4">
          <div className={`max-w-sm w-full rounded-2xl border p-5 space-y-3 text-xs ${cardBg}`}>
            <div className="flex items-center gap-2 text-rose-600 font-bold text-sm">
              <Lock className="w-4 h-4" />
              <span>
                {lang === 'bn'
                  ? `${confirmBlockTarget.name}-কে ব্লক করবেন?`
                  : `Block ${confirmBlockTarget.name}?`}
              </span>
            </div>
            <p className="opacity-90 leading-relaxed">
              {lang === 'bn'
                ? 'ব্লক করলে ব্যক্তিগত মেসেজ, পপআপ এবং সাউন্ড বন্ধ থাকবে। তবে পুরোনো কথোপকথনের ইতিহাস সংরক্ষিত থাকবে এবং স্কুলের অফিসিয়াল ঘোষণা বা জরুরি সিস্টেম এলার্ট চালু থাকবে।'
                : 'Personal messages, popups, and sound from this user will be suppressed while past history and Official School Announcements remain unaffected.'}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmBlockTarget(null)}
                className={`px-3 py-1.5 rounded-lg border ${borderClass}`}
              >
                {lang === 'bn' ? 'বাতিল' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleToggleBlock(
                    confirmBlockTarget.uid,
                    true,
                    confirmBlockTarget.name,
                    confirmBlockTarget.role
                  )
                }
                className="px-4 py-1.5 rounded-lg bg-rose-700 text-white font-semibold"
              >
                {lang === 'bn' ? 'হ্যাঁ, ব্লক করুন' : 'Confirm Block'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
