import React, { useEffect, useState } from 'react';
import {
  Save,
  CheckCircle2,
  RefreshCw,
  Eye,
  EyeOff,
  AlertCircle,
  Database,
  KeyRound,
  RotateCcw,
  Trash2,
  Link2,
  MessageCircle,
  ExternalLink,
  Send,
  X,
  Calendar,
  Plus,
  Shield,
  BookOpen,
  Edit3,
  UserPlus,
  Check,
  Bell,
  Copy,
  MessageSquare,
  Activity,
  Webhook,
  CheckCheck,
  Search,
  Lock,
  Unlink,
  UserCheck,
  UserX,
} from 'lucide-react';
import { deleteDoc, doc, getDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  activeFirebaseConfig,
  activeFirebaseSource,
  auth,
  createSecondaryFirebaseUser,
  db,
  handleFirestoreError,
  isCustomFirebaseConfig,
  isFirebaseConfigured,
  normalizePortalIdentifierToEmail,
  OperationType,
  testFirebaseConfigConnection,
  type FirebaseRuntimeConfig,
} from '../../lib/firebase';
import { useT } from '../../i18n/translations';
import {
  getCategoryLabel,
  getRoleDefaultPermissions,
  getRoleEffectivePermissions,
  hasPermission,
  MANAGEABLE_ROLES,
  PERMISSION_CATALOG,
  type PermissionKey,
} from '../../lib/permissions';
import { CloudinaryImageUpload } from '../CloudinaryImageUpload';
import {
  formatWhatsappNumber,
  isValidWhatsappPhone,
  normalizeWhatsappDigits,
} from '../../lib/phone';
import {
  CENTRAL_MESSAGE_TYPE_CATALOG,
  DEFAULT_SCHOOL_CLASSES,
  DEFAULT_WHATSAPP_TEMPLATES,
  getConfiguredSubjectsEntry,
  getDefaultNotificationPolicy,
  getSchoolClassOptions,
  STANDARD_SCHOOL_SUBJECTS,
  WHATSAPP_TEMPLATE_META,
} from '../../lib/whatsappTemplates';
import { CentralNotificationAdminPanel } from './CentralNotificationAdminPanel';
import {
  cleanMessengerPageUsername,
  dispatchMultiChannelNotification,
  fetchMessengerApiStatus,
  getActiveBearerToken,
  linkGuardianMessengerMapping,
  sendMessengerApiTestMessage,
  testMessengerApiConnection,
  type DeliveryChannelStatus,
  type MessengerApiStatusResponse,
} from '../../lib/notifications';
import {
  type AuditLog,
  type CentralMessengerBootstrapResponse,
  type GuardianMessengerRecord,
  type Language,
  type MessengerLogItem,
  type MessengerSettingsDoc,
  type NotificationQueueItem,
  type QrToken,
  type SchoolNotificationPolicy,
  type SchoolSettings,
  type StudentPrivateRecord,
  type TeacherPrivateRecord,
  type UserAccount,
  type UserRole,
  type WhatsAppTemplates,
} from '../../types/school';

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (v !== undefined) {
          out[k] = stripUndefinedDeep(v);
        }
      }
      return out as T;
    }
  }
  return value;
}

interface PortalCredentialSummary {
  key: string;
  userId: string;
  role: UserRole;
  recordId: string;
  displayName?: string;
  linkedStudentIds?: string[];
  updatedAt?: string;
}

interface FirebaseConfigHistoryItem {
  id: string;
  projectId: string;
  authDomain: string;
  appId: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  apiKeyMasked: string;
  source: string;
  savedAt: string;
  savedBy: string;
  reason: string;
}

interface ServerConfigAuditEntry {
  id: string;
  action: string;
  module: string;
  summary: string;
  actorUid?: string;
  actorEmail?: string;
  previousProjectId?: string;
  newProjectId?: string;
  source?: string;
  createdAt: string;
}

interface SettingsAndLogsViewProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  usersList: UserAccount[];
  students: StudentPrivateRecord[];
  teachers: TeacherPrivateRecord[];
  qrTokens?: QrToken[];
  notifications: NotificationQueueItem[];
  auditLogs: AuditLog[];
  guardianMessengerRecords?: GuardianMessengerRecord[];
  messengerLogs?: MessengerLogItem[];
  messengerSettings?: MessengerSettingsDoc | null;
  serverCapabilities: {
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
  };
  portalToken?: string | null;
  onPortalSyncSuccess?: () => void | Promise<void>;
  centralBootstrap?: CentralMessengerBootstrapResponse | null;
  onRefreshCentralBootstrap?: () => Promise<void>;
  onCapabilitiesChange?: (caps: {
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
  }) => void;
}

export const SettingsAndLogsView: React.FC<SettingsAndLogsViewProps> = ({
  lang,
  user,
  settings,
  usersList,
  students,
  teachers,
  qrTokens = [],
  notifications,
  auditLogs,
  guardianMessengerRecords = [],
  messengerLogs = [],
  messengerSettings = null,
  serverCapabilities,
  portalToken,
  onPortalSyncSuccess,
  centralBootstrap = null,
  onRefreshCentralBootstrap,
  onCapabilitiesChange,
}) => {
  const t = useT(lang);
  const isPrimarySuperAdminUser = Boolean(user.isPrimarySuperAdmin);
  const isSuperAdmin = user.role === 'super_admin';
  const canManageSystem = isPrimarySuperAdminUser;
  const canManageSettings = canManageSystem || hasPermission(user, settings, 'settings_manage');
  const isAdmin = isSuperAdmin || user.role === 'school_admin' || user.role === 'head_teacher';
  const canMutateUsers = !portalToken && (isPrimarySuperAdminUser || user.role === 'super_admin' || user.role === 'school_admin');
  const [confirmClearWhatsapp, setConfirmClearWhatsapp] = useState(false);
  const [confirmClearAudit, setConfirmClearAudit] = useState(false);
  const [confirmDeleteUserUid, setConfirmDeleteUserUid] = useState<string | null>(null);
  const [waComposeItem, setWaComposeItem] = useState<NotificationQueueItem | null>(null);
  const [waComposePhone, setWaComposePhone] = useState('');
  const [waComposeMsg, setWaComposeMsg] = useState('');
  const [waSending, setWaSending] = useState(false);
  const [waFeedback, setWaFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [queueChannelFilter, setQueueChannelFilter] = useState<'all' | 'whatsapp' | 'messenger' | 'push'>('all');
  const [queueStatusFilter, setQueueStatusFilter] = useState<'all' | 'Sent' | 'Pending' | 'Failed'>('all');
  const [retryingQueueId, setRetryingQueueId] = useState<string | null>(null);
  const [portalCreds, setPortalCreds] = useState<PortalCredentialSummary[]>([]);
  const [portalCredsLoading, setPortalCredsLoading] = useState(false);
  const [syncedUsers, setSyncedUsers] = useState<UserAccount[]>([]);
  const [userSyncLoading, setUserSyncLoading] = useState(false);
  const [authSyncMeta, setAuthSyncMeta] = useState<{
    authSyncAvailable: boolean;
    totalAuthUsers: number;
    syncedCount: number;
    lastSyncedAt?: string;
  } | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | UserRole>('all');
  const [userLinkFilter, setUserLinkFilter] = useState<
    'all' | 'pending' | 'assigned' | 'connected' | 'unconnected'
  >('all');
  const [userProfileTabMap, setUserProfileTabMap] = useState<
    Record<string, 'teacher' | 'staff' | 'student'>
  >({});
  const [guidedUserUid, setGuidedUserUid] = useState('');
  const [guidedRole, setGuidedRole] = useState<UserRole>('teacher');
  const [guidedProfileType, setGuidedProfileType] = useState<'none' | 'teacher' | 'staff' | 'student'>('teacher');
  const [guidedProfileId, setGuidedProfileId] = useState('none');
  const [guidedBusy, setGuidedBusy] = useState(false);
  const [overrideBusy, setOverrideBusy] = useState(false);
  const [copiedUid, setCopiedUid] = useState<string | null>(null);
  const [statusBusyUid, setStatusBusyUid] = useState<string | null>(null);
  const [roleBusyUid, setRoleBusyUid] = useState<string | null>(null);
  const [linkBusyUid, setLinkBusyUid] = useState<string | null>(null);
  const [overrideTarget, setOverrideTarget] = useState<{
    key: string;
    label: string;
    role: UserRole;
  } | null>(null);

  const [subTab, setSubTab] = useState<
    'general' | 'integrations' | 'firebase' | 'whatsapp' | 'messenger' | 'centralMessenger' | 'roles' | 'audit'
  >('general');
  const [form, setForm] = useState<SchoolSettings>({
    ...settings,
    weeklyHolidays: settings.weeklyHolidays ?? [5],
    holidayDates: settings.holidayDates ?? [],
    whatsappTemplates: {
      ...DEFAULT_WHATSAPP_TEMPLATES,
      ...(settings.whatsappTemplates || {}),
    },
    whatsappTemplatesDisabled: settings.whatsappTemplatesDisabled || {},
    messengerEnabled: Boolean(settings.messengerEnabled),
    pushEnabled: Boolean(settings.pushEnabled),
    messengerPageUsername: settings.messengerPageUsername || '',
    messengerEnforce24hWindow: settings.messengerEnforce24hWindow ?? true,
    messengerAllowTagFallback: Boolean(settings.messengerAllowTagFallback),
    messengerDefaultTag: settings.messengerDefaultTag || 'CONFIRMED_EVENT_UPDATE',
    pushConfig: {
      apiKey: settings.pushConfig?.apiKey || '',
      projectId: settings.pushConfig?.projectId || '',
      vapidKey: settings.pushConfig?.vapidKey || '',
      messagingSenderId: settings.pushConfig?.messagingSenderId || '',
      appId: settings.pushConfig?.appId || '',
    },
    classSubjects: settings.classSubjects || {},
  });
  const [newHolidayDate, setNewHolidayDate] = useState<string>(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [selectedSubjectClass, setSelectedSubjectClass] = useState<string>('Class 9');
  const [newClassName, setNewClassName] = useState('');
  const [newSubjectName, setNewSubjectName] = useState('');
  const [editingSubjectIdx, setEditingSubjectIdx] = useState<number | null>(null);
  const [editingSubjectVal, setEditingSubjectVal] = useState('');

  const [fbNewIdentifier, setFbNewIdentifier] = useState('');
  const [fbNewPassword, setFbNewPassword] = useState('');
  const [fbShowPassword, setFbShowPassword] = useState(false);
  const [fbNewName, setFbNewName] = useState('');
  const [fbNewRole, setFbNewRole] = useState<UserRole>('teacher');
  const [fbNewLink, setFbNewLink] = useState('none');
  const [fbCreatingUser, setFbCreatingUser] = useState(false);
  const [fbUserFeedback, setFbUserFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [webhookCopied, setWebhookCopied] = useState(false);

  // Facebook Messenger API & Logs state
  const [messengerApiStatus, setMessengerApiStatus] = useState<MessengerApiStatusResponse | null>(null);
  const [messengerApiLoading, setMessengerApiLoading] = useState(false);
  const [messengerConnBusy, setMessengerConnBusy] = useState(false);
  const [messengerConnResult, setMessengerConnResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [messengerTestPsid, setMessengerTestPsid] = useState('');
  const [messengerTestText, setMessengerTestText] = useState(
    'আসসালামু আলাইকুম! এটি স্কুল ম্যানেজমেন্ট সফটওয়্যার থেকে একটি টেস্ট Messenger বার্তা।'
  );
  const [messengerTestTag, setMessengerTestTag] = useState('');
  const [messengerTestSending, setMessengerTestSending] = useState(false);
  const [messengerTestResult, setMessengerTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [serverMessengerLogs, setServerMessengerLogs] = useState<MessengerLogItem[]>([]);
  const [serverMessengerMappings, setServerMessengerMappings] = useState<GuardianMessengerRecord[]>([]);
  const [messengerHistoryFilter, setMessengerHistoryFilter] = useState<'all' | 'Sent' | 'Failed' | 'Pending' | 'inbound'>('all');
  const [messengerHistorySearch, setMessengerHistorySearch] = useState('');
  const [linkPsid, setLinkPsid] = useState('');
  const [linkGuardianName, setLinkGuardianName] = useState('');
  const [linkStudentId, setLinkStudentId] = useState('');
  const [linkConsent, setLinkConsent] = useState(true);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkFeedback, setLinkFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [webhookCheckBusy, setWebhookCheckBusy] = useState(false);
  const [webhookCheckMsg, setWebhookCheckMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Super Admin Server Integrations State
  const [integrationsLoading, setIntegrationsLoading] = useState(false);
  const [showCloudinarySecret, setShowCloudinarySecret] = useState(false);
  const [showWhatsappToken, setShowWhatsappToken] = useState(false);
  const [showMessengerToken, setShowMessengerToken] = useState(false);
  const [showMessengerAppSecret, setShowMessengerAppSecret] = useState(false);
  const [showVapidPrivate, setShowVapidPrivate] = useState(false);
  const [showFcmKey, setShowFcmKey] = useState(false);
  const [integForm, setIntegForm] = useState({
    cloudinaryCloudName: settings.cloudinaryCloudName || '',
    cloudinaryApiKey: '',
    cloudinaryApiSecret: '',
    viteCloudinaryCloudName: settings.cloudinaryCloudName || '',
    cloudinaryUploadPreset: settings.cloudinaryUploadPreset || '',
    whatsappCloudToken: '',
    whatsappPhoneNumberId: '',
    hasCloudinaryApiSecret: false,
    cloudinaryApiSecretMasked: '',
    hasWhatsappCloudToken: false,
    whatsappCloudTokenMasked: '',
    messengerPageId: '',
    messengerPageAccessToken: '',
    hasMessengerPageAccessToken: false,
    messengerPageAccessTokenMasked: '',
    messengerAppSecret: '',
    hasMessengerAppSecret: false,
    messengerAppSecretMasked: '',
    messengerVerifyToken: '',
    vapidPublicKey: '',
    vapidPrivateKey: '',
    hasVapidPrivateKey: false,
    vapidPrivateKeyMasked: '',
    fcmServerKey: '',
    hasFcmServerKey: false,
    fcmServerKeyMasked: '',
  });
  const [cloudinaryStatus, setCloudinaryStatus] = useState<'connected' | 'not_configured' | 'configuration_error'>(
    serverCapabilities.cloudinaryStatus || 'not_configured'
  );
  const [cloudinaryApiSecretSource, setCloudinaryApiSecretSource] = useState<'cloudflare_secret' | 'kv_encrypted' | 'unset'>('unset');
  const [cloudinaryTesting, setCloudinaryTesting] = useState(false);
  const [cloudinaryTestResult, setCloudinaryTestResult] = useState<{
    ok: boolean;
    status: string;
    mode?: string;
    message: string;
  } | null>(null);
  const [cloudflareEnvInfo, setCloudflareEnvInfo] = useState<{
    kvBound: boolean;
    superAdminConfigured: boolean;
    hasConfigEncryptionKey: boolean;
    vars: Record<string, boolean>;
    secrets: Record<string, boolean>;
    bindings: Record<string, boolean>;
  } | null>(null);

  // Super Admin Firebase Config State
  const [fbForm, setFbForm] = useState<FirebaseRuntimeConfig>({
    ...activeFirebaseConfig,
  });
  const [fbSnippet, setFbSnippet] = useState('');
  const [fbTesting, setFbTesting] = useState(false);
  const [fbTestResult, setFbTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [fbAdminLoading, setFbAdminLoading] = useState(false);
  const [fbAdminMeta, setFbAdminMeta] = useState<{
    envConfigured: boolean;
    envProjectId: string;
    envFirestoreDatabaseId: string;
    kvBound: boolean;
    hasConfigEncryptionKey: boolean;
    hasServiceAccount: boolean;
    activeMaskedApiKey: string;
  } | null>(null);
  const [fbHistory, setFbHistory] = useState<FirebaseConfigHistoryItem[]>([]);
  const [serverConfigAuditLogs, setServerConfigAuditLogs] = useState<ServerConfigAuditEntry[]>([]);
  const [cfJsonCopied, setCfJsonCopied] = useState(false);

  // Super Admin Password Re-Verification Modal State
  const [reauthModal, setReauthModal] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: (password: string) => Promise<void>;
  } | null>(null);
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthShowPass, setReauthShowPass] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);
  const [reauthSubmitting, setReauthSubmitting] = useState(false);

  useEffect(() => {
    setForm({
      ...settings,
      weeklyHolidays: settings.weeklyHolidays ?? [5],
      holidayDates: settings.holidayDates ?? [],
      whatsappTemplates: {
        ...DEFAULT_WHATSAPP_TEMPLATES,
        ...(settings.whatsappTemplates || {}),
      },
      whatsappTemplatesDisabled: settings.whatsappTemplatesDisabled || {},
      messengerEnabled: Boolean(settings.messengerEnabled),
      pushEnabled: Boolean(settings.pushEnabled),
      messengerPageUsername: settings.messengerPageUsername || '',
      messengerEnforce24hWindow: settings.messengerEnforce24hWindow ?? true,
      messengerAllowTagFallback: Boolean(settings.messengerAllowTagFallback),
      messengerDefaultTag: settings.messengerDefaultTag || 'CONFIRMED_EVENT_UPDATE',
      pushConfig: {
        apiKey: settings.pushConfig?.apiKey || '',
        projectId: settings.pushConfig?.projectId || '',
        vapidKey: settings.pushConfig?.vapidKey || '',
        messagingSenderId: settings.pushConfig?.messagingSenderId || '',
        appId: settings.pushConfig?.appId || '',
      },
      classSubjects: settings.classSubjects || {},
      rolePermissions: settings.rolePermissions || {},
      userPermissionOverrides: settings.userPermissionOverrides || {},
    });
  }, [settings]);

  const getActorToken = async (): Promise<string | null> => {
    if (portalToken) return portalToken;
    return auth?.currentUser?.getIdToken().catch(() => null) || null;
  };

  useEffect(() => {
    if (!canManageSystem || (subTab !== 'integrations' && subTab !== 'firebase')) return;
    let cancelled = false;

    const loadIntegrations = async () => {
      setIntegrationsLoading(true);
      try {
        const token = portalToken || (await auth?.currentUser?.getIdToken().catch(() => null));
        if (!token) return;
        const resp = await fetch('/api/admin/integrations', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok || cancelled) return;
        const data = (await resp.json()) as {
          cloudinaryCloudName: string;
          cloudinaryApiKey: string;
          hasCloudinaryApiSecret: boolean;
          cloudinaryApiSecretMasked: string;
          cloudinaryApiSecretSource?: 'cloudflare_secret' | 'kv_encrypted' | 'unset';
          cloudinarySignedReady?: boolean;
          cloudinaryUnsignedReady?: boolean;
          cloudinaryStatus?: 'connected' | 'not_configured' | 'configuration_error';
          viteCloudinaryCloudName: string;
          cloudinaryUploadPreset: string;
          hasWhatsappCloudToken: boolean;
          whatsappCloudTokenMasked: string;
          whatsappPhoneNumberId: string;
          messengerPageId?: string;
          hasMessengerPageAccessToken?: boolean;
          messengerPageAccessTokenMasked?: string;
          hasMessengerAppSecret?: boolean;
          messengerAppSecretMasked?: string;
          messengerVerifyToken?: string;
          vapidPublicKey?: string;
          hasVapidPrivateKey?: boolean;
          vapidPrivateKeyMasked?: string;
          hasFcmServerKey?: boolean;
          fcmServerKeyMasked?: string;
          kvBound?: boolean;
          superAdminConfigured?: boolean;
          hasConfigEncryptionKey?: boolean;
          cloudflareChecklist?: {
            vars?: Record<string, boolean>;
            secrets?: Record<string, boolean>;
            bindings?: Record<string, boolean>;
          };
          envSources?: {
            firebase?: boolean;
            cloudinary?: boolean;
            push?: boolean;
            whatsapp?: boolean;
            messenger?: boolean;
          };
        };
        if (cancelled) return;
        if (data.cloudinaryStatus) setCloudinaryStatus(data.cloudinaryStatus);
        if (data.cloudinaryApiSecretSource) setCloudinaryApiSecretSource(data.cloudinaryApiSecretSource);
        if (data.cloudflareChecklist) {
          setCloudflareEnvInfo({
            kvBound: Boolean(data.kvBound),
            superAdminConfigured: Boolean(data.superAdminConfigured),
            hasConfigEncryptionKey: Boolean(data.hasConfigEncryptionKey),
            vars: data.cloudflareChecklist.vars || {},
            secrets: data.cloudflareChecklist.secrets || {},
            bindings: data.cloudflareChecklist.bindings || {},
          });
        }
        onCapabilitiesChange?.({
          ...serverCapabilities,
          cloudinarySignedReady: data.cloudinarySignedReady ?? serverCapabilities.cloudinarySignedReady,
          cloudinaryUnsignedReady: data.cloudinaryUnsignedReady ?? serverCapabilities.cloudinaryUnsignedReady,
          cloudinaryStatus: data.cloudinaryStatus ?? serverCapabilities.cloudinaryStatus,
          kvBound: data.kvBound ?? serverCapabilities.kvBound,
          superAdminConfigured: data.superAdminConfigured ?? serverCapabilities.superAdminConfigured,
          envSources: data.envSources || serverCapabilities.envSources,
        });
        setIntegForm((prev) => ({
          ...prev,
          cloudinaryCloudName: data.cloudinaryCloudName || '',
          cloudinaryApiKey: data.cloudinaryApiKey || '',
          cloudinaryApiSecret: '',
          viteCloudinaryCloudName: data.viteCloudinaryCloudName || '',
          cloudinaryUploadPreset: data.cloudinaryUploadPreset || '',
          whatsappCloudToken: '',
          whatsappPhoneNumberId: data.whatsappPhoneNumberId || '',
          hasCloudinaryApiSecret: data.hasCloudinaryApiSecret,
          cloudinaryApiSecretMasked: data.cloudinaryApiSecretMasked,
          hasWhatsappCloudToken: data.hasWhatsappCloudToken,
          whatsappCloudTokenMasked: data.whatsappCloudTokenMasked,
          messengerPageId: data.messengerPageId || '',
          messengerPageAccessToken: '',
          hasMessengerPageAccessToken: Boolean(data.hasMessengerPageAccessToken),
          messengerPageAccessTokenMasked: data.messengerPageAccessTokenMasked || '',
          messengerAppSecret: '',
          hasMessengerAppSecret: Boolean(data.hasMessengerAppSecret),
          messengerAppSecretMasked: data.messengerAppSecretMasked || '',
          messengerVerifyToken: data.messengerVerifyToken || '',
          vapidPublicKey: data.vapidPublicKey || '',
          vapidPrivateKey: '',
          hasVapidPrivateKey: Boolean(data.hasVapidPrivateKey),
          vapidPrivateKeyMasked: data.vapidPrivateKeyMasked || '',
          fcmServerKey: '',
          hasFcmServerKey: Boolean(data.hasFcmServerKey),
          fcmServerKeyMasked: data.fcmServerKeyMasked || '',
        }));
      } catch {
        // ignore network error
      } finally {
        if (!cancelled) setIntegrationsLoading(false);
      }
    };

    void loadIntegrations();
    return () => {
      cancelled = true;
    };
  }, [canManageSystem, subTab, portalToken]);

  useEffect(() => {
    if (!canManageSystem || (subTab !== 'firebase' && subTab !== 'audit')) return;
    let cancelled = false;

    const loadFirebaseAdminMeta = async () => {
      setFbAdminLoading(true);
      try {
        const token = portalToken || (await auth?.currentUser?.getIdToken().catch(() => null));
        if (!token) return;
        const resp = await fetch('/api/admin/firebase-config', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok || cancelled) return;
        const data = (await resp.json()) as {
          ok?: boolean;
          envConfigured?: boolean;
          envProjectId?: string;
          envFirestoreDatabaseId?: string;
          kvBound?: boolean;
          hasConfigEncryptionKey?: boolean;
          hasServiceAccount?: boolean;
          activeMaskedApiKey?: string;
          history?: FirebaseConfigHistoryItem[];
          auditLogs?: ServerConfigAuditEntry[];
        };
        if (cancelled) return;
        setFbAdminMeta({
          envConfigured: Boolean(data.envConfigured),
          envProjectId: data.envProjectId || '',
          envFirestoreDatabaseId: data.envFirestoreDatabaseId || '(default)',
          kvBound: Boolean(data.kvBound),
          hasConfigEncryptionKey: Boolean(data.hasConfigEncryptionKey),
          hasServiceAccount: Boolean(data.hasServiceAccount),
          activeMaskedApiKey: data.activeMaskedApiKey || '',
        });
        if (Array.isArray(data.history)) setFbHistory(data.history);
        if (Array.isArray(data.auditLogs)) setServerConfigAuditLogs(data.auditLogs);
      } catch {
        // ignore network error
      } finally {
        if (!cancelled) setFbAdminLoading(false);
      }
    };

    void loadFirebaseAdminMeta();
    return () => {
      cancelled = true;
    };
  }, [canManageSystem, subTab, portalToken]);

  const loadMessengerDashboard = async () => {
    setMessengerApiLoading(true);
    try {
      const bearer = await getActiveBearerToken(portalToken);
      const [statusData, histResp, mapResp] = await Promise.all([
        fetchMessengerApiStatus(portalToken),
        bearer
          ? fetch('/api/messenger/history', { headers: { Authorization: `Bearer ${bearer}` } })
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => null)
          : Promise.resolve(null),
        bearer
          ? fetch('/api/messenger/mappings', { headers: { Authorization: `Bearer ${bearer}` } })
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      if (statusData) setMessengerApiStatus(statusData);
      if (histResp && Array.isArray((histResp as { logs?: MessengerLogItem[] }).logs)) {
        setServerMessengerLogs((histResp as { logs: MessengerLogItem[] }).logs);
      }
      if (mapResp && Array.isArray((mapResp as { mappings?: GuardianMessengerRecord[] }).mappings)) {
        setServerMessengerMappings((mapResp as { mappings: GuardianMessengerRecord[] }).mappings);
      }
    } finally {
      setMessengerApiLoading(false);
    }
  };

  useEffect(() => {
    if (subTab !== 'messenger' || !canManageSettings) return;
    void loadMessengerDashboard();
  }, [subTab, canManageSettings, portalToken]);

  const syncUsersDirectory = async (manual = false) => {
    if (portalToken) return;
    setUserSyncLoading(true);
    try {
      const token = await auth?.currentUser?.getIdToken().catch(() => null);
      if (!token) return;
      const resp = await fetch('/api/admin/users', {
        method: manual ? 'POST' : 'GET',
        headers: manual
          ? {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            }
          : { Authorization: `Bearer ${token}` },
        ...(manual ? { body: JSON.stringify({ action: 'sync' }) } : {}),
      });
      if (!resp.ok) return;
      const data = (await resp.json()) as {
        ok?: boolean;
        authSyncAvailable?: boolean;
        totalAuthUsers?: number;
        syncedCount?: number;
        users?: UserAccount[];
      };
      if (Array.isArray(data.users)) {
        setSyncedUsers(data.users);
      }
      setAuthSyncMeta({
        authSyncAvailable: Boolean(data.authSyncAvailable),
        totalAuthUsers: Number(data.totalAuthUsers || 0),
        syncedCount: Number(data.syncedCount || 0),
        lastSyncedAt: new Date().toLocaleTimeString(),
      });
      if (manual) {
        setStatusMessage({
          ok: true,
          text:
            lang === 'bn'
              ? `ব্যবহারকারী তালিকা সিঙ্ক সম্পন্ন হয়েছে (${data.users?.length || 0} জন)।`
              : `User directory synced (${data.users?.length || 0} users).`,
        });
      }
    } catch {
      // ignore transient network error
    } finally {
      setUserSyncLoading(false);
    }
  };

  useEffect(() => {
    if (subTab !== 'roles') return;
    let cancelled = false;
    const loadPortalCreds = async () => {
      setPortalCredsLoading(true);
      try {
        const token = portalToken || (await auth.currentUser?.getIdToken().catch(() => null));
        if (!token) return;
        const resp = await fetch('/api/admin/portal-credentials', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok || cancelled) return;
        const data = (await resp.json()) as { credentials?: PortalCredentialSummary[] };
        if (!cancelled && Array.isArray(data.credentials)) {
          setPortalCreds(data.credentials);
        }
      } catch {
        // ignore network error
      } finally {
        if (!cancelled) setPortalCredsLoading(false);
      }
    };
    void loadPortalCreds();
    if (!portalToken) {
      void syncUsersDirectory(false);
    }
    const timer = window.setInterval(() => {
      if (!portalToken && !cancelled) {
        void syncUsersDirectory(false);
      }
    }, 30000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [subTab, portalToken]);

  const buildSettingsPayload = (overridePermissions?: {
    rolePermissions?: Partial<Record<UserRole, string[]>>;
    userPermissionOverrides?: Record<
      string,
      { allow?: string[]; deny?: string[] }
    >;
  }): Record<string, unknown> => {
    const base: Record<string, unknown> = {
      nameBn: form.nameBn.trim(),
      nameEn: form.nameEn.trim(),
      eiin: form.eiin.trim(),
      established: (form.established || '1986').trim(),
      addressBn: (form.addressBn || '').trim(),
      addressEn: (form.addressEn || '').trim(),
      phone: (form.phone || '').trim(),
      email: (form.email || '').trim(),
      website: (form.website || '').trim(),
      logoUrl: form.logoUrl || '',
      headTeacherNameBn: (form.headTeacherNameBn || '').trim(),
      headTeacherNameEn: (form.headTeacherNameEn || '').trim(),
      headTeacherPhotoUrl: form.headTeacherPhotoUrl || '',
      missionBn: (form.missionBn || '').trim(),
      missionEn: (form.missionEn || '').trim(),
      aboutBn: (form.aboutBn || '').trim(),
      aboutEn: (form.aboutEn || '').trim(),
      academicYear: form.academicYear.trim(),
      lateEntryTime: form.lateEntryTime || '08:15',
      earlyExitTime: form.earlyExitTime || '13:30',
      duplicateScanWindowSec: Number(form.duplicateScanWindowSec) || 120,
      weeklyHolidays: Array.from(
        new Set((form.weeklyHolidays ?? [5]).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))
      ).sort((a, b) => a - b),
      holidayDates: Array.from(
        new Set((form.holidayDates ?? []).map((s) => s.trim()).filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s)))
      )
        .sort()
        .slice(0, 150),
      cloudinaryCloudName: (form.cloudinaryCloudName || '').trim(),
      cloudinaryUploadPreset: (form.cloudinaryUploadPreset || '').trim(),
      whatsappEnabled: Boolean(form.whatsappEnabled),
      messengerEnabled: Boolean(form.messengerEnabled),
      pushEnabled: Boolean(form.pushEnabled),
      messengerPageUsername: (form.messengerPageUsername || '').trim().slice(0, 160),
      messengerEnforce24hWindow: form.messengerEnforce24hWindow ?? true,
      messengerAllowTagFallback: Boolean(form.messengerAllowTagFallback),
      messengerDefaultTag: (form.messengerDefaultTag || 'CONFIRMED_EVENT_UPDATE').trim().slice(0, 80),
      pushConfig: {
        apiKey: (form.pushConfig?.apiKey || '').trim().slice(0, 200),
        projectId: (form.pushConfig?.projectId || '').trim().slice(0, 160),
        vapidKey: (form.pushConfig?.vapidKey || '').trim().slice(0, 240),
        messagingSenderId: (form.pushConfig?.messagingSenderId || '').trim().slice(0, 120),
        appId: (form.pushConfig?.appId || '').trim().slice(0, 200),
      },
      headTeacherPhone: (form.headTeacherPhone || '').trim().slice(0, 40),
      staffAlertPhones: (form.staffAlertPhones || '').trim().slice(0, 300),
      whatsappTemplates: {
        studentEntryBn: (form.whatsappTemplates?.studentEntryBn ?? DEFAULT_WHATSAPP_TEMPLATES.studentEntryBn).trim().slice(0, 600),
        studentExitBn: (form.whatsappTemplates?.studentExitBn ?? DEFAULT_WHATSAPP_TEMPLATES.studentExitBn).trim().slice(0, 600),
        staffScanBn: (form.whatsappTemplates?.staffScanBn ?? DEFAULT_WHATSAPP_TEMPLATES.staffScanBn).trim().slice(0, 600),
        homeworkIncompleteBn: (form.whatsappTemplates?.homeworkIncompleteBn ?? DEFAULT_WHATSAPP_TEMPLATES.homeworkIncompleteBn).trim().slice(0, 600),
        classAbsentGuardianBn: (form.whatsappTemplates?.classAbsentGuardianBn ?? DEFAULT_WHATSAPP_TEMPLATES.classAbsentGuardianBn).trim().slice(0, 600),
        classAbsentHeadBn: (form.whatsappTemplates?.classAbsentHeadBn ?? DEFAULT_WHATSAPP_TEMPLATES.classAbsentHeadBn).trim().slice(0, 600),
        examResultBn: (form.whatsappTemplates?.examResultBn ?? DEFAULT_WHATSAPP_TEMPLATES.examResultBn).trim().slice(0, 600),
        feeUpdateBn: (form.whatsappTemplates?.feeUpdateBn ?? DEFAULT_WHATSAPP_TEMPLATES.feeUpdateBn).trim().slice(0, 600),
        noticeAlertBn: (form.whatsappTemplates?.noticeAlertBn ?? DEFAULT_WHATSAPP_TEMPLATES.noticeAlertBn).trim().slice(0, 600),
        directMessageBn: (form.whatsappTemplates?.directMessageBn ?? DEFAULT_WHATSAPP_TEMPLATES.directMessageBn).trim().slice(0, 600),
      },
      whatsappTemplatesDisabled: WHATSAPP_TEMPLATE_META.reduce<
        Partial<Record<keyof WhatsAppTemplates, boolean>>
      >((acc, meta) => {
        if (form.whatsappTemplatesDisabled?.[meta.key]) {
          acc[meta.key] = true;
        }
        return acc;
      }, {}),
      classSubjects: Object.entries(form.classSubjects || {})
        .slice(0, 50)
        .reduce<Record<string, string[]>>((acc, [clsKey, list]) => {
          const cleanCls = clsKey.trim().slice(0, 40);
          if (!cleanCls || !Array.isArray(list)) return acc;
          const cleanSubjects = Array.from(
            new Set(list.map((s) => String(s || '').trim().slice(0, 100)).filter(Boolean))
          ).slice(0, 60);
          acc[cleanCls] = cleanSubjects;
          return acc;
        }, {}),
      notificationPolicy: stripUndefinedDeep(
        form.notificationPolicy ?? settings.notificationPolicy ?? getDefaultNotificationPolicy()
      ),
    };
    if (canManageSystem) {
      base.rolePermissions = overridePermissions?.rolePermissions ?? form.rolePermissions ?? {};
      base.userPermissionOverrides =
        overridePermissions?.userPermissionOverrides ?? form.userPermissionOverrides ?? {};
    } else {
      if (settings.rolePermissions) base.rolePermissions = settings.rolePermissions;
      if (settings.userPermissionOverrides) {
        base.userPermissionOverrides = settings.userPermissionOverrides;
      }
    }
    return stripUndefinedDeep(base);
  };

  const handleSaveCentralPolicy = async (nextPolicy: SchoolNotificationPolicy) => {
    const nextWhatsappTemplates: WhatsAppTemplates = { ...(form.whatsappTemplates || {}) };
    const nextDisabled: Partial<Record<keyof WhatsAppTemplates, boolean>> = {
      ...(form.whatsappTemplatesDisabled || {}),
    };
    for (const meta of CENTRAL_MESSAGE_TYPE_CATALOG) {
      if (!meta.legacyWhatsappKey) continue;
      const cfg = nextPolicy.messageTypes?.[meta.key];
      if (cfg) {
        if (cfg.templateBn && cfg.templateBn.trim()) {
          nextWhatsappTemplates[meta.legacyWhatsappKey] = cfg.templateBn.trim();
        }
        nextDisabled[meta.legacyWhatsappKey] = cfg.enabled === false;
      }
    }
    setForm((prev) => ({
      ...prev,
      notificationPolicy: nextPolicy,
      whatsappTemplates: nextWhatsappTemplates,
      whatsappTemplatesDisabled: nextDisabled,
    }));
    const payload = {
      ...buildSettingsPayload(),
      whatsappTemplates: nextWhatsappTemplates,
      whatsappTemplatesDisabled: nextDisabled,
      notificationPolicy: nextPolicy,
    };
    if (portalToken) {
      const resp = await fetch('/api/portal/settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${portalToken}`,
        },
        body: JSON.stringify({
          payload: {
            ...payload,
            updatedBy: user.uid,
            updatedAt: new Date().toISOString(),
          },
        }),
      });
      const rJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!resp.ok || !rJson.ok) {
        throw new Error(rJson.error || 'Failed to save central policy.');
      }
      await onPortalSyncSuccess?.();
    } else {
      const batch = writeBatch(db);
      const now = serverTimestamp();
      batch.set(doc(db, 'school_settings', 'main'), {
        ...payload,
        updatedBy: user.uid,
        updatedAt: now,
      });
      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'UPDATE_CENTRAL_NOTIFICATION_POLICY',
        module: 'school_settings',
        targetId: 'main',
        summary: 'Updated Central Messenger & Notification Policy and bilingual templates',
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: user.role || 'school_admin',
        createdAt: now,
      });
      await batch.commit();
    }
    await onRefreshCentralBootstrap?.();
  };

  const persistPermissionsMatrix = async (
    nextRolePermissions: Partial<Record<UserRole, string[]>>,
    nextUserOverrides: Record<string, { allow?: string[]; deny?: string[] }>,
    successMsg?: string
  ) => {
    if (!canManageSystem) return;
    setSaving(true);
    setStatusMessage(null);
    try {
      const payload = buildSettingsPayload({
        rolePermissions: nextRolePermissions,
        userPermissionOverrides: nextUserOverrides,
      });

      if (portalToken) {
        const resp = await fetch('/api/portal/settings', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({
            payload: {
              ...payload,
              updatedBy: user.uid,
              updatedAt: new Date().toISOString(),
            },
          }),
        });
        const rJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (!resp.ok || !rJson.ok) {
          throw new Error(rJson.error || 'Failed to update permissions.');
        }
        await onPortalSyncSuccess?.();
      } else {
        const batch = writeBatch(db);
        const now = serverTimestamp();
        batch.set(doc(db, 'school_settings', 'main'), {
          ...payload,
          updatedBy: user.uid,
          updatedAt: now,
        });
        batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
          action: 'UPDATE_PERMISSIONS',
          module: 'school_settings',
          targetId: 'main',
          summary: 'Updated role or user-level permission matrix',
          actorUid: user.uid,
          actorEmail: user.email || '',
          actorRole: user.role || 'school_admin',
          createdAt: now,
        });
        await batch.commit();
      }
      setStatusMessage({
        ok: true,
        text:
          successMsg ||
          (lang === 'bn'
            ? 'অনুমতি (Permissions) সফলভাবে সংরক্ষিত হয়েছে।'
            : 'Permissions saved successfully.'),
      });
    } catch (err) {
      console.error('Save permissions failed:', err);
      setStatusMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to save permissions.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMessage(null);
    try {
      const payload = buildSettingsPayload();
      if (portalToken) {
        const resp = await fetch('/api/portal/settings', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({
            payload: {
              ...payload,
              updatedBy: user.uid,
              updatedAt: new Date().toISOString(),
            },
          }),
        });
        const rJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (!resp.ok || !rJson.ok) {
          throw new Error(rJson.error || 'Failed to save school settings.');
        }
        await onPortalSyncSuccess?.();
        setStatusMessage({
          ok: true,
          text: lang === 'bn' ? 'স্কুল সেটিংস সংরক্ষিত হয়েছে।' : 'School settings saved.',
        });
        return;
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();
      batch.set(doc(db, 'school_settings', 'main'), {
        ...payload,
        updatedBy: user.uid,
        updatedAt: now,
      });
      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'UPDATE_SCHOOL_SETTINGS',
        module: 'school_settings',
        targetId: 'main',
        summary: 'Updated school profile and academic settings',
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: user.role || 'school_admin',
        createdAt: now,
      });
      await batch.commit();
      setStatusMessage({
        ok: true,
        text: lang === 'bn' ? 'স্কুল সেটিংস সংরক্ষিত হয়েছে।' : 'School settings saved.',
      });
    } catch (err) {
      console.error('Save school settings failed:', err);
      setStatusMessage({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : lang === 'bn'
              ? 'স্কুল সেটিংস সংরক্ষণ করা যায়নি।'
              : 'Failed to save school settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const openSuperAdminReauthModal = (cfg: {
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: (password: string) => Promise<void>;
  }) => {
    setReauthPassword('');
    setReauthShowPass(false);
    setReauthError(null);
    setReauthSubmitting(false);
    setReauthModal(cfg);
  };

  const handleSubmitReauthModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reauthModal) return;
    if (!reauthPassword.trim()) {
      setReauthError(
        lang === 'bn'
          ? 'নিরাপত্তার জন্য Super Admin পাসওয়ার্ড লিখুন।'
          : 'Enter your Super Admin password to continue.'
      );
      return;
    }
    setReauthSubmitting(true);
    setReauthError(null);
    try {
      await reauthModal.onConfirm(reauthPassword);
      setReauthModal(null);
      setReauthPassword('');
    } catch (err) {
      setReauthError(
        err instanceof Error
          ? err.message
          : lang === 'bn'
            ? 'পাসওয়ার্ড যাচাই ব্যর্থ হয়েছে।'
            : 'Password verification failed.'
      );
    } finally {
      setReauthSubmitting(false);
    }
  };

  const executeSaveIntegrations = async (reauthPass: string) => {
    setSaving(true);
    setStatusMessage(null);
    try {
      const idToken = await getActorToken();
      if (!idToken) throw new Error('Authentication token unavailable.');

      const resp = await fetch('/api/admin/integrations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          reauthPassword: reauthPass,
          cloudinaryCloudName: integForm.cloudinaryCloudName,
          cloudinaryApiKey: integForm.cloudinaryApiKey,
          cloudinaryApiSecret: integForm.cloudinaryApiSecret,
          viteCloudinaryCloudName: integForm.viteCloudinaryCloudName,
          cloudinaryUploadPreset: integForm.cloudinaryUploadPreset,
          whatsappCloudToken: integForm.whatsappCloudToken,
          whatsappPhoneNumberId: integForm.whatsappPhoneNumberId,
          messengerPageId: integForm.messengerPageId,
          messengerPageAccessToken: integForm.messengerPageAccessToken,
          messengerAppSecret: integForm.messengerAppSecret,
          messengerVerifyToken: integForm.messengerVerifyToken,
          vapidPublicKey: integForm.vapidPublicKey,
          vapidPrivateKey: integForm.vapidPrivateKey,
          fcmServerKey: integForm.fcmServerKey,
        }),
      });

      const result = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        cloudinarySignedReady?: boolean;
        cloudinaryUnsignedReady?: boolean;
        cloudinaryStatus?: 'connected' | 'not_configured' | 'configuration_error';
        cloudinaryApiSecretSource?: 'cloudflare_secret' | 'kv_encrypted' | 'unset';
        whatsappReady?: boolean;
        messengerReady?: boolean;
        pushReady?: boolean;
        vapidPublicKey?: string;
        hasCloudinaryApiSecret?: boolean;
        cloudinaryApiSecretMasked?: string;
        hasWhatsappCloudToken?: boolean;
        whatsappCloudTokenMasked?: string;
        messengerPageId?: string;
        hasMessengerPageAccessToken?: boolean;
        messengerPageAccessTokenMasked?: string;
        hasMessengerAppSecret?: boolean;
        messengerAppSecretMasked?: string;
        messengerVerifyToken?: string;
        hasVapidPrivateKey?: boolean;
        vapidPrivateKeyMasked?: string;
        hasFcmServerKey?: boolean;
        fcmServerKeyMasked?: string;
        envSources?: {
          firebase?: boolean;
          cloudinary?: boolean;
          push?: boolean;
          whatsapp?: boolean;
          messenger?: boolean;
        };
      };

      if (!resp.ok || !result.ok) {
        throw new Error(result.error || 'Failed to save integration credentials.');
      }

      // Sync non-secret public Cloudinary settings & immutable audit log
      const publicCloudName =
        integForm.viteCloudinaryCloudName.trim() || integForm.cloudinaryCloudName.trim();
      const baseSettings = buildSettingsPayload();
      baseSettings.cloudinaryCloudName = publicCloudName;
      baseSettings.cloudinaryUploadPreset = integForm.cloudinaryUploadPreset.trim();

      if (portalToken) {
        await fetch('/api/portal/settings', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({
            payload: {
              ...baseSettings,
              updatedBy: user.uid,
              updatedAt: new Date().toISOString(),
            },
          }),
        });
        await onPortalSyncSuccess?.();
      } else if (db) {
        const batch = writeBatch(db);
        const now = serverTimestamp();
        batch.set(doc(db, 'school_settings', 'main'), {
          ...baseSettings,
          updatedBy: user.uid,
          updatedAt: now,
        });
        batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
          action: 'UPDATE_INTEGRATION_SECRETS',
          module: 'integrations',
          targetId: 'cloudinary_whatsapp_messenger_push',
          summary: `Updated Cloudinary (${publicCloudName || 'unset'}), WhatsApp, Messenger and Push configuration`,
          actorUid: user.uid,
          actorEmail: user.email,
          actorRole: user.role,
          createdAt: now,
        });
        await batch.commit().catch(() => {});
      }

      if (result.cloudinaryStatus) setCloudinaryStatus(result.cloudinaryStatus);
      if (result.cloudinaryApiSecretSource) setCloudinaryApiSecretSource(result.cloudinaryApiSecretSource);

      setIntegForm((prev) => ({
        ...prev,
        cloudinaryApiSecret: '',
        whatsappCloudToken: '',
        messengerPageId: result.messengerPageId ?? prev.messengerPageId,
        messengerPageAccessToken: '',
        messengerAppSecret: '',
        vapidPrivateKey: '',
        fcmServerKey: '',
        hasCloudinaryApiSecret: Boolean(result.hasCloudinaryApiSecret),
        cloudinaryApiSecretMasked: result.cloudinaryApiSecretMasked || '',
        hasWhatsappCloudToken: Boolean(result.hasWhatsappCloudToken),
        whatsappCloudTokenMasked: result.whatsappCloudTokenMasked || '',
        hasMessengerPageAccessToken: Boolean(result.hasMessengerPageAccessToken),
        messengerPageAccessTokenMasked: result.messengerPageAccessTokenMasked || '',
        hasMessengerAppSecret: Boolean(result.hasMessengerAppSecret),
        messengerAppSecretMasked: result.messengerAppSecretMasked || '',
        messengerVerifyToken: result.messengerVerifyToken || prev.messengerVerifyToken,
        vapidPublicKey: result.vapidPublicKey || prev.vapidPublicKey,
        hasVapidPrivateKey: Boolean(result.hasVapidPrivateKey),
        vapidPrivateKeyMasked: result.vapidPrivateKeyMasked || '',
        hasFcmServerKey: Boolean(result.hasFcmServerKey),
        fcmServerKeyMasked: result.fcmServerKeyMasked || '',
      }));

      onCapabilitiesChange?.({
        ...serverCapabilities,
        cloudinarySignedReady: Boolean(result.cloudinarySignedReady),
        cloudinaryUnsignedReady: Boolean(result.cloudinaryUnsignedReady),
        cloudinaryStatus: result.cloudinaryStatus || serverCapabilities.cloudinaryStatus,
        whatsappReady: Boolean(result.whatsappReady),
        messengerReady: Boolean(result.messengerReady),
        pushReady: Boolean(result.pushReady),
        vapidPublicKey: result.vapidPublicKey,
        envSources: result.envSources || serverCapabilities.envSources,
      });

      setStatusMessage({
        ok: true,
        text:
          lang === 'bn'
            ? 'Cloudinary, WhatsApp, Messenger ও Push কনফিগারেশন নিরাপদভাবে সার্ভারে সংরক্ষিত হয়েছে।'
            : 'Cloudinary, WhatsApp, Messenger & Push credentials securely saved on server.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveIntegrations = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageSystem) return;
    openSuperAdminReauthModal({
      title:
        lang === 'bn'
          ? 'Super Admin পাসওয়ার্ড পুনরায় যাচাই করুন'
          : 'Re-verify Super Admin Password',
      description:
        lang === 'bn'
          ? 'API কী ও সার্ভার ইন্টিগ্রেশন পরিবর্তন সংরক্ষণের আগে আপনার Super Admin পাসওয়ার্ড নিশ্চিত করুন।'
          : 'Confirm your Super Admin password before saving encrypted integration secrets.',
      confirmLabel: lang === 'bn' ? 'যাচাই করে সংরক্ষণ করুন' : 'Verify & Save Secrets',
      onConfirm: executeSaveIntegrations,
    });
  };

  const handleTestCloudinary = async () => {
    if (!canManageSystem) return;
    setCloudinaryTesting(true);
    setCloudinaryTestResult(null);
    try {
      const idToken = await getActorToken();
      if (!idToken) throw new Error('Authentication token unavailable.');
      const resp = await fetch('/api/cloudinary/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          cloudinaryCloudName: integForm.cloudinaryCloudName || integForm.viteCloudinaryCloudName,
          cloudinaryApiKey: integForm.cloudinaryApiKey,
          cloudinaryApiSecret: integForm.cloudinaryApiSecret,
          cloudinaryUploadPreset: integForm.cloudinaryUploadPreset,
        }),
      });
      const res = (await resp.json()) as {
        ok?: boolean;
        status?: string;
        mode?: string;
        message?: string;
        error?: string;
      };
      const status = res.status || (res.ok ? 'connected' : 'configuration_error');
      if (status === 'connected' || status === 'not_configured' || status === 'configuration_error') {
        setCloudinaryStatus(status);
      }
      setCloudinaryTestResult({
        ok: Boolean(res.ok),
        status,
        mode: res.mode,
        message: res.message || res.error || 'Cloudinary test completed.',
      });
    } catch (err) {
      setCloudinaryTestResult({
        ok: false,
        status: 'configuration_error',
        message: err instanceof Error ? err.message : 'Failed to test Cloudinary connection.',
      });
    } finally {
      setCloudinaryTesting(false);
    }
  };

  const handleParseSnippet = () => {
    const extract = (key: string): string => {
      const regex = new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']+)["']`);
      return fbSnippet.match(regex)?.[1]?.trim() || '';
    };
    const apiKey = extract('apiKey');
    const authDomain = extract('authDomain');
    const projectId = extract('projectId');
    const storageBucket = extract('storageBucket');
    const messagingSenderId = extract('messagingSenderId');
    const appId = extract('appId');
    const measurementId = extract('measurementId');
    const firestoreDatabaseId = extract('firestoreDatabaseId') || '(default)';

    if (!apiKey || !projectId || !appId) {
      setFbTestResult({
        ok: false,
        message:
          lang === 'bn'
            ? 'সঠিক Firebase config JSON বা JS object পেস্ট করুন।'
            : 'Could not detect apiKey, projectId, and appId in the pasted snippet.',
      });
      return;
    }

    setFbForm({
      apiKey,
      authDomain: authDomain || `${projectId}.firebaseapp.com`,
      projectId,
      storageBucket,
      messagingSenderId,
      appId,
      measurementId,
      firestoreDatabaseId,
    });
    setFbTestResult({
      ok: true,
      message:
        lang === 'bn'
          ? 'Firebase কনফিগারেশন ফিল্ডগুলো স্বয়ংক্রিয়ভাবে পূরণ হয়েছে।'
          : 'Parsed Firebase fields successfully. Run Test Connection before saving.',
    });
  };

  const handleTestFirebase = async () => {
    setFbTesting(true);
    setFbTestResult(null);
    const res = await testFirebaseConfigConnection(fbForm);
    setFbTestResult(res);
    setFbTesting(false);
  };

  const handleCopyCloudflareFirebaseJson = async () => {
    const payload = {
      projectId: fbForm.projectId.trim(),
      appId: fbForm.appId.trim(),
      apiKey: fbForm.apiKey.trim(),
      authDomain: fbForm.authDomain.trim(),
      firestoreDatabaseId: fbForm.firestoreDatabaseId.trim() || '(default)',
      storageBucket: fbForm.storageBucket?.trim() || '',
      messagingSenderId: fbForm.messagingSenderId?.trim() || '',
      measurementId: fbForm.measurementId?.trim() || '',
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload));
      setCfJsonCopied(true);
      window.setTimeout(() => setCfJsonCopied(false), 2500);
    } catch {
      setStatusMessage({
        ok: false,
        text: lang === 'bn' ? 'ক্লিপবোর্ডে কপি করা যায়নি।' : 'Unable to copy to clipboard.',
      });
    }
  };

  const executeSaveFirebase = async (reauthPass: string) => {
    setSaving(true);
    setStatusMessage(null);
    try {
      const idToken = await getActorToken();
      if (!idToken) throw new Error('Authentication token unavailable.');

      if (!portalToken && db) {
        const batch = writeBatch(db);
        batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
          action: 'SWITCH_FIREBASE_CONFIG',
          module: 'firebase_config',
          targetId: fbForm.projectId,
          summary: `Switched active Firebase project to ${fbForm.projectId} (DB: ${fbForm.firestoreDatabaseId || '(default)'})`,
          actorUid: user.uid,
          actorEmail: user.email,
          actorRole: user.role,
          createdAt: serverTimestamp(),
        });
        await batch.commit().catch(() => {});
      }

      const resp = await fetch('/api/admin/firebase-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          ...fbForm,
          action: 'save',
          reauthPassword: reauthPass,
        }),
      });
      const result = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        history?: FirebaseConfigHistoryItem[];
        auditLogs?: ServerConfigAuditEntry[];
      };
      if (Array.isArray(result.auditLogs)) setServerConfigAuditLogs(result.auditLogs);
      if (Array.isArray(result.history)) setFbHistory(result.history);
      if (!resp.ok || !result.ok) {
        throw new Error(result.error || 'Failed to save Firebase configuration.');
      }

      window.location.reload();
    } finally {
      setSaving(false);
    }
  };

  const handleSaveFirebase = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageSystem) return;
    if (
      !fbForm.projectId.trim() ||
      !fbForm.apiKey.trim() ||
      !fbForm.appId.trim() ||
      !fbForm.authDomain.trim()
    ) {
      setFbTestResult({
        ok: false,
        message:
          lang === 'bn'
            ? 'projectId, apiKey, appId ও authDomain অবশ্যই পূরণ করতে হবে।'
            : 'projectId, apiKey, appId, and authDomain are required.',
      });
      return;
    }
    openSuperAdminReauthModal({
      title:
        lang === 'bn'
          ? 'Firebase কনফিগারেশন পরিবর্তনে পাসওয়ার্ড যাচাই'
          : 'Confirm Super Admin Password to Switch Firebase',
      description:
        lang === 'bn'
          ? `নতুন প্রজেক্ট "${fbForm.projectId.trim()}" সক্রিয় করা হবে। বর্তমান কনফিগারেশন স্বয়ংক্রিয়ভাবে Rollback ব্যাকআপে সংরক্ষিত থাকবে এবং কোনো কী GitHub-এ যাবে না।`
          : `Active Firebase project will switch to "${fbForm.projectId.trim()}". Your previous configuration is automatically backed up for one-click rollback and will never be published to GitHub.`,
      confirmLabel:
        lang === 'bn' ? 'পাসওয়ার্ড যাচাই ও পরিবর্তন করুন' : 'Verify & Switch Firebase',
      onConfirm: executeSaveFirebase,
    });
  };

  const executeRollbackFirebase = async (snapshotId: string, reauthPass: string) => {
    setSaving(true);
    setStatusMessage(null);
    try {
      const idToken = await getActorToken();
      if (!idToken) throw new Error('Authentication token unavailable.');
      const resp = await fetch('/api/admin/firebase-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'rollback',
          snapshotId,
          reauthPassword: reauthPass,
        }),
      });
      const result = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        history?: FirebaseConfigHistoryItem[];
        auditLogs?: ServerConfigAuditEntry[];
      };
      if (Array.isArray(result.auditLogs)) setServerConfigAuditLogs(result.auditLogs);
      if (Array.isArray(result.history)) setFbHistory(result.history);
      if (!resp.ok || !result.ok) {
        throw new Error(result.error || 'Rollback failed.');
      }
      window.location.reload();
    } finally {
      setSaving(false);
    }
  };

  const handleRollbackFirebase = (snapshot: FirebaseConfigHistoryItem) => {
    if (!canManageSystem) return;
    openSuperAdminReauthModal({
      title:
        lang === 'bn'
          ? 'আগের Firebase কনফিগারেশনে ফিরে যান (Rollback)'
          : 'Rollback to Previous Firebase Configuration',
      description:
        lang === 'bn'
          ? `প্রজেক্ট "${snapshot.projectId}" (DB: ${snapshot.firestoreDatabaseId || '(default)'}) পুনরুদ্ধার করতে Super Admin পাসওয়ার্ড নিশ্চিত করুন।`
          : `Confirm your Super Admin password to restore "${snapshot.projectId}" (DB: ${snapshot.firestoreDatabaseId || '(default)'}).`,
      confirmLabel: lang === 'bn' ? 'যাচাই ও Rollback করুন' : 'Verify & Rollback',
      onConfirm: (pass) => executeRollbackFirebase(snapshot.id, pass),
    });
  };

  const executeResetFirebase = async (reauthPass: string) => {
    setSaving(true);
    try {
      const idToken = await getActorToken();
      if (!idToken) throw new Error('Authentication token unavailable.');
      const resp = await fetch('/api/admin/firebase-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'reset',
          reset: true,
          reauthPassword: reauthPass,
        }),
      });
      const result = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        history?: FirebaseConfigHistoryItem[];
        auditLogs?: ServerConfigAuditEntry[];
      };
      if (Array.isArray(result.auditLogs)) setServerConfigAuditLogs(result.auditLogs);
      if (Array.isArray(result.history)) setFbHistory(result.history);
      if (!resp.ok || !result.ok) throw new Error(result.error || 'Reset failed.');
      window.location.reload();
    } finally {
      setSaving(false);
    }
  };

  const handleResetFirebase = () => {
    if (!canManageSystem) return;
    openSuperAdminReauthModal({
      title:
        lang === 'bn'
          ? 'Cloudflare ডিফল্ট Firebase-এ ফিরে যান'
          : 'Reset to Cloudflare Environment Firebase',
      description:
        lang === 'bn'
          ? fbAdminMeta?.envConfigured
            ? `SCHOOL_KV কাস্টম কনফিগারেশন মুছে Cloudflare-এর "${fbAdminMeta.envProjectId}" প্রজেক্টে ফিরে যাবে (আগেরটির ব্যাকআপ থাকবে)।`
            : 'SCHOOL_KV কাস্টম কনফিগারেশন মুছে ফেলা হবে। (সতর্কতা: Cloudflare Env-এ FIREBASE_CONFIG_JSON সেট করা নেই)'
          : fbAdminMeta?.envConfigured
            ? `Clears the SCHOOL_KV override and reverts to Cloudflare Env project "${fbAdminMeta.envProjectId}" (current config stays in Rollback history).`
            : 'Clears the SCHOOL_KV override. Warning: no Cloudflare Env FIREBASE_CONFIG_JSON fallback is detected.',
      confirmLabel: lang === 'bn' ? 'যাচাই ও রিসেট করুন' : 'Verify & Reset',
      danger: true,
      onConfirm: executeResetFirebase,
    });
  };

  const isTargetPrimarySuperAdmin = (targetUser: UserAccount): boolean =>
    Boolean(targetUser.isPrimarySuperAdmin);

  const buildCleanUserWriteDoc = (
    existingData: Record<string, unknown> | null | undefined,
    targetUser: UserAccount,
    overrides: Record<string, unknown>,
    nowTs: ReturnType<typeof serverTimestamp>
  ): Record<string, unknown> => {
    const src = existingData || {};
    const emailRaw = String(src.email || targetUser.email || '').trim().slice(0, 200);
    const email = emailRaw.length >= 3 ? emailRaw : `${targetUser.uid}@portal.local`;
    const displayRaw = String(src.displayName || targetUser.displayName || '').trim().slice(0, 160);
    const displayName = displayRaw || email.split('@')[0] || 'School User';
    const rawPhoto = String(src.photoUrl ?? targetUser.photoUrl ?? '').trim().slice(0, 900);
    const photoUrl =
      /^https?:\/\//i.test(rawPhoto) || rawPhoto.startsWith('/src/assets/') ? rawPhoto : '';
    const rawLastLogin = String(src.lastLoginAt || targetUser.lastLoginAt || '').trim();
    const rawUserId = String(src.userId || targetUser.userId || '').trim().slice(0, 80);
    const rawMessengerId = String(src.messengerId || targetUser.messengerId || '').trim().slice(0, 128);
    const linkedStudentIds = Array.isArray(src.linkedStudentIds ?? targetUser.linkedStudentIds)
      ? ((src.linkedStudentIds ?? targetUser.linkedStudentIds) as unknown[])
          .map((v) => String(v || '').trim())
          .filter((v) => /^[a-zA-Z0-9_-]{1,128}$/.test(v))
          .slice(0, 20)
      : [];
    const pushTokens = Array.isArray(src.pushTokens ?? targetUser.pushTokens)
      ? ((src.pushTokens ?? targetUser.pushTokens) as unknown[])
          .map((v) => String(v || '').trim().slice(0, 900))
          .filter(Boolean)
          .slice(0, 10)
      : [];
    const rawCreatedAt = src.createdAt;
    const hasValidCreatedAt =
      Boolean(rawCreatedAt) &&
      (typeof rawCreatedAt !== 'string' || rawCreatedAt.trim().length >= 8);

    const resolvedLinkedStudentId = String(
      overrides.linkedStudentId ?? src.linkedStudentId ?? targetUser.linkedStudentId ?? ''
    ).slice(0, 128);
    const resolvedLinkedTeacherId = String(
      overrides.linkedTeacherId ?? src.linkedTeacherId ?? targetUser.linkedTeacherId ?? ''
    ).slice(0, 128);
    const resolvedLinkedStudentIds = Array.isArray(overrides.linkedStudentIds)
      ? (overrides.linkedStudentIds as unknown[])
          .map((v) => String(v || '').trim())
          .filter((v) => /^[a-zA-Z0-9_-]{1,128}$/.test(v))
          .slice(0, 20)
      : linkedStudentIds;
    const hasAnyLink = Boolean(
      resolvedLinkedStudentId || resolvedLinkedTeacherId || resolvedLinkedStudentIds.length > 0
    );
    const explicitAssign =
      typeof overrides.assignmentStatus === 'string' ? overrides.assignmentStatus : undefined;
    const prevAssign =
      typeof src.assignmentStatus === 'string' ? src.assignmentStatus : targetUser.assignmentStatus;
    const resolvedAssignmentStatus: 'pending' | 'assigned' | 'linked' =
      explicitAssign === 'pending' || explicitAssign === 'assigned' || explicitAssign === 'linked'
        ? explicitAssign
        : hasAnyLink
          ? 'linked'
          : prevAssign === 'pending' && !overrides.role
            ? 'pending'
            : 'assigned';

    const base: Record<string, unknown> = {
      uid: targetUser.uid,
      ...(rawUserId ? { userId: rawUserId } : {}),
      displayName,
      email,
      role: (src.role as UserRole) || targetUser.role || 'student',
      assignmentStatus: resolvedAssignmentStatus,
      isPrimarySuperAdmin: Boolean(src.isPrimarySuperAdmin ?? targetUser.isPrimarySuperAdmin),
      accountStatus:
        (src.accountStatus || targetUser.accountStatus) === 'disabled' ? 'disabled' : 'active',
      emailVerified: Boolean(src.emailVerified ?? targetUser.emailVerified),
      providerId: String(src.providerId || targetUser.providerId || 'password').slice(0, 60) || 'password',
      ...(rawLastLogin.length >= 8 ? { lastLoginAt: rawLastLogin.slice(0, 40) } : {}),
      linkedStudentId: resolvedLinkedStudentId,
      linkedStudentIds: resolvedLinkedStudentIds,
      linkedTeacherId: resolvedLinkedTeacherId,
      photoUrl,
      ...(rawMessengerId ? { messengerId: rawMessengerId } : {}),
      ...(pushTokens.length > 0 ? { pushTokens } : {}),
      createdAt: hasValidCreatedAt ? rawCreatedAt : nowTs,
      updatedAt: nowTs,
      ...overrides,
    };
    return base;
  };

  const formatPermissionErrorMessage = (err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err || '');
    const lower = raw.toLowerCase();
    if (lower.includes('permission') || lower.includes('insufficient')) {
      return lang === 'bn'
        ? `অনুমতি সমস্যা (Missing or insufficient permissions): Firebase Console-এ আপডেট করা firestore.rules Publish করা আছে কিনা এবং আপনার অ্যাকাউন্ট (${user.uid}) Admin/Primary Super Admin হিসেবে অনুমোদিত কিনা যাচাই করুন।`
        : `Missing or insufficient permissions. Verify the latest firestore.rules are published in Firebase Console and your account (${user.uid}) is authorized as Admin/Primary Super Admin.`;
    }
    return raw || (lang === 'bn' ? 'রোল আপডেট করতে সমস্যা হয়েছে।' : 'Failed to update role.');
  };

  const handleRoleUpdate = async (targetUser: UserAccount, newRole: UserRole) => {
    if (!canMutateUsers) return;
    if (isTargetPrimarySuperAdmin(targetUser)) {
      setStatusMessage({
        ok: false,
        text:
          lang === 'bn'
            ? 'Primary Super Admin শুধুমাত্র Cloudflare Secret (SUPER_ADMIN_EMAIL) দ্বারা নির্ধারিত হয়; পরিবর্তন করা যায় না।'
            : 'Primary Super Admin is protected by Cloudflare Secret SUPER_ADMIN_EMAIL and cannot be modified.',
      });
      return;
    }
    if (targetUser.uid === user.uid && !['super_admin', 'school_admin'].includes(newRole)) {
      setStatusMessage({
        ok: false,
        text:
          lang === 'bn'
            ? 'আপনি নিজের অ্যাডমিন রোল নিজেই অপসারণ করতে পারবেন না।'
            : 'You cannot remove your own admin role.',
      });
      return;
    }
    if ((targetUser.role === 'super_admin' || newRole === 'super_admin') && !isPrimarySuperAdminUser) {
      setStatusMessage({
        ok: false,
        text:
          lang === 'bn'
            ? 'শুধুমাত্র Primary Super Admin অন্য কাউকে Super Admin রোল দিতে বা পরিবর্তন করতে পারেন।'
            : 'Only Primary Super Admin can assign or modify the Super Admin role.',
      });
      return;
    }

    setRoleBusyUid(targetUser.uid);
    setStatusMessage(null);
    try {
      const token = await auth?.currentUser?.getIdToken().catch(() => null);
      if (token) {
        const resp = await fetch('/api/admin/users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'set_role',
            uid: targetUser.uid,
            role: newRole,
            email: targetUser.email,
            displayName: targetUser.displayName,
          }),
        }).catch(() => null);

        if (resp) {
          const rJson = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            serverSynced?: boolean;
            fallbackToClient?: boolean;
            error?: string;
            user?: UserAccount;
          };
          if (resp.ok && rJson.ok && rJson.serverSynced) {
            const hasExistingLink = Boolean(
              targetUser.linkedTeacherId ||
                targetUser.linkedStudentId ||
                (targetUser.linkedStudentIds && targetUser.linkedStudentIds.length > 0)
            );
            setSyncedUsers((prev) => {
              const exists = prev.some((u) => u.uid === targetUser.uid);
              const updated = rJson.user || {
                ...targetUser,
                role: newRole,
                assignmentStatus: hasExistingLink ? 'linked' : 'assigned',
              };
              return exists
                ? prev.map((u) =>
                    u.uid === targetUser.uid
                      ? { ...u, ...updated, role: newRole }
                      : u
                  )
                : [updated, ...prev];
            });
            setStatusMessage({
              ok: true,
              text:
                lang === 'bn'
                  ? `${targetUser.displayName}-এর রোল "${getCategoryLabel(newRole, lang)}" হিসেবে আপডেট হয়েছে।`
                  : `Updated role for ${targetUser.displayName} to ${newRole}.`,
            });
            return;
          }
          if (!resp.ok && (resp.status === 400 || resp.status === 403)) {
            setStatusMessage({
              ok: false,
              text: rJson.error || 'Role update denied by server.',
            });
            return;
          }
        }
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();
      const userRef = doc(db, 'users', targetUser.uid);
      const adminRef = doc(db, 'admins', targetUser.uid);
      const [existingUserSnap, adminSnap] = await Promise.all([
        getDoc(userRef).catch(() => null),
        getDoc(adminRef).catch(() => null),
      ]);

      const existingData = existingUserSnap?.exists()
        ? (existingUserSnap.data() as Record<string, unknown>)
        : null;
      const cleanUserDoc = buildCleanUserWriteDoc(
        existingData,
        targetUser,
        {
          role: newRole,
          isPrimarySuperAdmin: false,
        },
        now
      );
      batch.set(userRef, cleanUserDoc);

      const willBeAdmin = newRole === 'school_admin' || newRole === 'super_admin';
      if (willBeAdmin) {
        const existingAdminCreated = adminSnap?.exists() ? adminSnap.data()?.createdAt : null;
        batch.set(adminRef, {
          uid: targetUser.uid,
          email: String(cleanUserDoc.email || targetUser.email),
          role: newRole,
          createdAt: existingAdminCreated || now,
        });
      } else if (adminSnap?.exists()) {
        batch.delete(adminRef);
      }

      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'UPDATE_USER_ROLE',
        module: 'users',
        targetId: targetUser.uid,
        summary: `Changed role of ${cleanUserDoc.email} to ${newRole}`.slice(0, 500),
        actorUid: user.uid,
        actorEmail: user.email,
        actorRole: user.role,
        createdAt: now,
      });
      await batch.commit();
      const nextAssignment = (cleanUserDoc.assignmentStatus as 'pending' | 'assigned' | 'linked') || 'assigned';
      setSyncedUsers((prev) => {
        const exists = prev.some((u) => u.uid === targetUser.uid);
        return exists
          ? prev.map((u) =>
              u.uid === targetUser.uid
                ? { ...u, role: newRole, assignmentStatus: nextAssignment }
                : u
            )
          : [{ ...targetUser, role: newRole, assignmentStatus: nextAssignment }, ...prev];
      });
      setStatusMessage({
        ok: true,
        text:
          lang === 'bn'
            ? `${targetUser.displayName}-এর রোল "${getCategoryLabel(newRole, lang)}" হিসেবে আপডেট হয়েছে।`
            : `Updated role for ${targetUser.displayName} to ${newRole}.`,
      });
    } catch (err) {
      console.error('Role update failed:', err);
      setStatusMessage({
        ok: false,
        text: formatPermissionErrorMessage(err),
      });
    } finally {
      setRoleBusyUid(null);
    }
  };

  const handleToggleAccountStatus = async (targetUser: UserAccount) => {
    if (!canMutateUsers) return;
    if (isTargetPrimarySuperAdmin(targetUser) || targetUser.uid === user.uid) return;
    if (targetUser.role === 'super_admin' && !isPrimarySuperAdminUser) {
      setStatusMessage({
        ok: false,
        text:
          lang === 'bn'
            ? 'শুধুমাত্র Primary Super Admin একজন Super Admin অ্যাকাউন্টের স্ট্যাটাস পরিবর্তন করতে পারেন।'
            : 'Only Primary Super Admin can change the status of a Super Admin account.',
      });
      return;
    }

    const nextStatus: 'active' | 'disabled' =
      targetUser.accountStatus === 'disabled' ? 'active' : 'disabled';
    setStatusBusyUid(targetUser.uid);
    try {
      const token = await auth?.currentUser?.getIdToken().catch(() => null);
      let serverUpdated = false;
      if (token) {
        const resp = await fetch('/api/admin/users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'set_status',
            uid: targetUser.uid,
            accountStatus: nextStatus,
          }),
        });
        if (resp.ok) {
          serverUpdated = true;
        }
      }

      if (!serverUpdated) {
        const batch = writeBatch(db);
        const now = serverTimestamp();
        batch.update(doc(db, 'users', targetUser.uid), {
          accountStatus: nextStatus,
          updatedAt: now,
        });
        batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
          action: 'UPDATE_USER_STATUS',
          module: 'users',
          targetId: targetUser.uid,
          summary: `Set account status of ${targetUser.email} to ${nextStatus}`,
          actorUid: user.uid,
          actorEmail: user.email,
          actorRole: user.role,
          createdAt: now,
        });
        await batch.commit();
      } else if (db) {
        const batch = writeBatch(db);
        batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
          action: 'UPDATE_USER_STATUS',
          module: 'users',
          targetId: targetUser.uid,
          summary: `Set account status of ${targetUser.email} to ${nextStatus}`,
          actorUid: user.uid,
          actorEmail: user.email,
          actorRole: user.role,
          createdAt: serverTimestamp(),
        });
        await batch.commit().catch(() => {});
      }

      setSyncedUsers((prev) =>
        prev.map((u) => (u.uid === targetUser.uid ? { ...u, accountStatus: nextStatus } : u))
      );
      setStatusMessage({
        ok: true,
        text:
          lang === 'bn'
            ? `${targetUser.displayName} (${targetUser.email}) এখন ${nextStatus === 'active' ? 'সক্রিয় (Active)' : 'নিষ্ক্রিয় (Disabled)'} করা হয়েছে।`
            : `${targetUser.displayName} is now ${nextStatus}.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${targetUser.uid}`);
    } finally {
      setStatusBusyUid(null);
    }
  };

  const isSelectionCompatibleWithRole = (role: UserRole, selection: string): boolean => {
    if (!selection || selection === 'none' || selection.startsWith('unlink_stu:')) return true;
    if (selection.startsWith('stu:')) {
      return role === 'student' || role === 'parent';
    }
    if (selection.startsWith('tch:')) {
      return !['student', 'parent'].includes(role);
    }
    return true;
  };

  const handleLinkProfile = async (
    targetUser: UserAccount,
    selection: string,
    overrideRole?: UserRole
  ): Promise<boolean> => {
    if (!canMutateUsers) return false;
    const effectiveRole = overrideRole || targetUser.role;
    if (!isSelectionCompatibleWithRole(effectiveRole, selection)) {
      setStatusMessage({
        ok: false,
        text:
          lang === 'bn'
            ? `"${getCategoryLabel(effectiveRole, lang)}" ভূমিকার সাথে এই প্রোফাইল ধরনটি সামঞ্জস্যপূর্ণ নয়। প্রথমে সঠিক ভূমিকা নির্বাচন করুন।`
            : `Selected profile type is incompatible with role "${effectiveRole}". Please match the role and profile type first.`,
      });
      return false;
    }

    setLinkBusyUid(targetUser.uid);
    try {
      const token = await auth?.currentUser?.getIdToken().catch(() => null);
      if (token) {
        const resp = await fetch('/api/admin/users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'link_profile',
            uid: targetUser.uid,
            selection,
            ...(overrideRole ? { role: overrideRole } : {}),
          }),
        }).catch(() => null);

        if (resp) {
          const rJson = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            serverSynced?: boolean;
            fallbackToClient?: boolean;
            error?: string;
            user?: UserAccount;
          };
          if (resp.ok && rJson.ok && rJson.serverSynced && rJson.user) {
            setSyncedUsers((prev) => {
              const exists = prev.some((u) => u.uid === targetUser.uid);
              return exists
                ? prev.map((u) => (u.uid === targetUser.uid ? { ...u, ...rJson.user } : u))
                : [rJson.user!, ...prev];
            });
            setStatusMessage({
              ok: true,
              text:
                selection === 'none'
                  ? lang === 'bn'
                    ? `${targetUser.displayName}-এর প্রোফাইল সংযোগ বিচ্ছিন্ন (Disconnect) করা হয়েছে।`
                    : `Disconnected profile link from ${targetUser.displayName}.`
                  : lang === 'bn'
                    ? `${targetUser.displayName}-এর প্রোফাইল কানেকশন সংরক্ষিত হয়েছে।`
                    : `Updated profile link for ${targetUser.displayName}.`,
            });
            return true;
          }
          if (!resp.ok && (resp.status === 400 || resp.status === 403 || resp.status === 409)) {
            setStatusMessage({
              ok: false,
              text: rJson.error || 'Profile link denied by server.',
            });
            return false;
          }
        }
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();

      const existingLinkedChildIds = Array.from(
        new Set(
          [
            targetUser.linkedStudentId || '',
            ...(Array.isArray(targetUser.linkedStudentIds) ? targetUser.linkedStudentIds : []),
          ].filter(Boolean)
        )
      );

      const stuUpdates = new Map<string, Record<string, unknown>>();
      const tchUpdates = new Map<string, Record<string, unknown>>();
      const otherUsersToClear = new Map<string, Record<string, unknown>>();

      let nextStudentId = '';
      let nextStudentIds: string[] = [];
      let nextTeacherId = '';
      let targetLabel = 'Disconnected';

      if (effectiveRole === 'parent' && selection.startsWith('unlink_stu:')) {
        const removeStuId = selection.slice('unlink_stu:'.length);
        nextStudentIds = existingLinkedChildIds.filter((sid) => sid !== removeStuId);
        nextStudentId = nextStudentIds[0] || '';
        const removedStu = students.find((s) => s.id === removeStuId);
        targetLabel = removedStu
          ? `Unlinked ${removedStu.nameEn} (${removedStu.studentCode})`
          : `Unlinked ${removeStuId}`;
        if (removedStu && removedStu.parentUid === targetUser.uid) {
          stuUpdates.set(removedStu.id, { parentUid: '', updatedAt: now });
        }
      } else if (effectiveRole === 'parent' && selection.startsWith('stu:')) {
        const addedStuId = selection.slice(4);
        const stu = students.find((s) => s.id === addedStuId);
        nextStudentIds = Array.from(new Set([...existingLinkedChildIds, addedStuId])).slice(0, 20);
        nextStudentId = nextStudentIds[0] || '';
        nextTeacherId = '';
        if (stu) {
          targetLabel = `Parent linked to ${stu.nameEn} (${stu.studentCode})`;
          stuUpdates.set(stu.id, { parentUid: targetUser.uid, updatedAt: now });
        }
        teachers.forEach((tch) => {
          if (tch.id === targetUser.linkedTeacherId || tch.ownerUid === targetUser.uid) {
            tchUpdates.set(tch.id, { ownerUid: '', updatedAt: now });
          }
        });
      } else {
        students.forEach((stu) => {
          if (
            stu.id === targetUser.linkedStudentId ||
            existingLinkedChildIds.includes(stu.id) ||
            stu.ownerUid === targetUser.uid ||
            stu.parentUid === targetUser.uid
          ) {
            const patch: Record<string, unknown> = { updatedAt: now };
            if (stu.ownerUid === targetUser.uid) patch.ownerUid = '';
            if (stu.parentUid === targetUser.uid) patch.parentUid = '';
            stuUpdates.set(stu.id, patch);
          }
        });

        teachers.forEach((tch) => {
          if (tch.id === targetUser.linkedTeacherId || tch.ownerUid === targetUser.uid) {
            tchUpdates.set(tch.id, { ownerUid: '', updatedAt: now });
          }
        });

        qrTokens.forEach((q) => {
          if (q.ownerUid === targetUser.uid) {
            batch.update(doc(db, 'qr_tokens', q.id), {
              ownerUid: '',
              updatedAt: now,
            });
          }
        });

        if (selection.startsWith('stu:')) {
          nextStudentId = selection.slice(4);
          const stu = students.find((s) => s.id === nextStudentId);
          if (stu) {
            targetLabel = `Student ${stu.nameEn} (${stu.studentCode})`;
            const existingPatch = stuUpdates.get(stu.id) || { updatedAt: now };
            stuUpdates.set(stu.id, { ...existingPatch, ownerUid: targetUser.uid });
            // Detach any stale single-owner student account linked to this student
            usersList.forEach((ou) => {
              if (ou.uid !== targetUser.uid && ou.role !== 'parent' && ou.linkedStudentId === stu.id) {
                otherUsersToClear.set(ou.uid, {
                  linkedStudentId: '',
                  linkedStudentIds: [],
                  assignmentStatus: ou.linkedTeacherId ? 'linked' : 'assigned',
                  updatedAt: now,
                });
              }
            });
            qrTokens
              .filter((q) => q.studentId === stu.id && q.active)
              .forEach((q) => {
                batch.update(doc(db, 'qr_tokens', q.id), {
                  ownerUid: targetUser.uid,
                  updatedAt: now,
                });
              });
          }
        } else if (selection.startsWith('tch:')) {
          nextTeacherId = selection.slice(4);
          const tch = teachers.find((item) => item.id === nextTeacherId);
          if (tch) {
            const isStaffType = ['staff', 'accountant', 'receptionist', 'scanner'].includes(
              tch.roleType || ''
            );
            targetLabel = `${isStaffType ? 'Staff' : 'Teacher'} ${tch.nameEn} (${tch.teacherCode})`;
            const existingPatch = tchUpdates.get(tch.id) || { updatedAt: now };
            tchUpdates.set(tch.id, { ...existingPatch, ownerUid: targetUser.uid });
            usersList.forEach((ou) => {
              if (ou.uid !== targetUser.uid && ou.linkedTeacherId === tch.id) {
                otherUsersToClear.set(ou.uid, {
                  linkedTeacherId: '',
                  assignmentStatus:
                    ou.linkedStudentId || (ou.linkedStudentIds && ou.linkedStudentIds.length > 0)
                      ? 'linked'
                      : 'assigned',
                  updatedAt: now,
                });
              }
            });
            qrTokens
              .filter((q) => q.studentId === tch.id && q.active)
              .forEach((q) => {
                batch.update(doc(db, 'qr_tokens', q.id), {
                  ownerUid: targetUser.uid,
                  updatedAt: now,
                });
              });
          }
        }
      }

      stuUpdates.forEach((patch, sid) => {
        batch.update(doc(db, 'students', sid), patch);
      });
      tchUpdates.forEach((patch, tid) => {
        batch.update(doc(db, 'teachers', tid), patch);
      });
      otherUsersToClear.forEach((patch, ouid) => {
        batch.update(doc(db, 'users', ouid), patch);
      });

      const userRef = doc(db, 'users', targetUser.uid);
      const existingUserSnap = await getDoc(userRef).catch(() => null);
      const existingData = existingUserSnap?.exists()
        ? (existingUserSnap.data() as Record<string, unknown>)
        : null;
      const nextHasLink = Boolean(nextTeacherId || nextStudentId || nextStudentIds.length > 0);
      batch.set(
        userRef,
        buildCleanUserWriteDoc(
          existingData,
          targetUser,
          {
            linkedStudentId: nextStudentId,
            linkedStudentIds: nextStudentIds,
            linkedTeacherId: nextTeacherId,
            assignmentStatus: nextHasLink ? 'linked' : 'assigned',
          },
          now
        )
      );

      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action:
          selection === 'none' || selection.startsWith('unlink_stu:')
            ? 'DISCONNECT_USER_PROFILE'
            : 'LINK_USER_PROFILE',
        module: 'users',
        targetId: targetUser.uid,
        summary:
          selection === 'none'
            ? `Disconnected profile link from ${targetUser.email}`
            : `Updated link for ${targetUser.email}: ${targetLabel}`,
        actorUid: user.uid,
        actorEmail: user.email,
        actorRole: user.role,
        createdAt: now,
      });

      await batch.commit();
      setSyncedUsers((prev) =>
        prev.map((u) => {
          if (u.uid === targetUser.uid) {
            return {
              ...u,
              linkedStudentId: nextStudentId,
              linkedStudentIds: nextStudentIds,
              linkedTeacherId: nextTeacherId,
              assignmentStatus: nextHasLink ? 'linked' : 'assigned',
            };
          }
          if (otherUsersToClear.has(u.uid)) {
            const p = otherUsersToClear.get(u.uid)!;
            return {
              ...u,
              ...(typeof p.linkedTeacherId === 'string' ? { linkedTeacherId: p.linkedTeacherId } : {}),
              ...(typeof p.linkedStudentId === 'string' ? { linkedStudentId: p.linkedStudentId } : {}),
              ...(Array.isArray(p.linkedStudentIds) ? { linkedStudentIds: p.linkedStudentIds as string[] } : {}),
              assignmentStatus: p.assignmentStatus as 'pending' | 'assigned' | 'linked',
            };
          }
          return u;
        })
      );
      setStatusMessage({
        ok: true,
        text:
          selection === 'none'
            ? lang === 'bn'
              ? `${targetUser.displayName}-এর প্রোফাইল সংযোগ বিচ্ছিন্ন (Disconnect) করা হয়েছে।`
              : `Disconnected profile link from ${targetUser.displayName}.`
            : lang === 'bn'
              ? `${targetUser.displayName}-এর প্রোফাইল কানেকশন সংরক্ষিত হয়েছে।`
              : `Updated profile link for ${targetUser.displayName}.`,
      });
      return true;
    } catch (err) {
      console.error('Profile link failed:', err);
      setStatusMessage({
        ok: false,
        text: formatPermissionErrorMessage(err),
      });
      return false;
    } finally {
      setLinkBusyUid(null);
    }
  };

  const handleGuidedAssignAndLink = async (targetUser: UserAccount) => {
    if (!canMutateUsers || guidedBusy) return;
    const selection =
      guidedProfileType === 'none' || !guidedProfileId || guidedProfileId === 'none'
        ? 'none'
        : guidedProfileType === 'student'
          ? `stu:${guidedProfileId}`
          : `tch:${guidedProfileId}`;

    if (!isSelectionCompatibleWithRole(guidedRole, selection)) {
      setStatusMessage({
        ok: false,
        text:
          lang === 'bn'
            ? `নির্বাচিত ভূমিকা "${getCategoryLabel(guidedRole, lang)}" এবং প্রোফাইল ধরন "${guidedProfileType}" একসাথে সামঞ্জস্যপূর্ণ নয়।`
            : `Role "${guidedRole}" and profile type "${guidedProfileType}" are not compatible.`,
      });
      return;
    }

    setGuidedBusy(true);
    try {
      if (targetUser.role !== guidedRole || targetUser.assignmentStatus === 'pending') {
        await handleRoleUpdate(targetUser, guidedRole);
      }
      if (selection !== 'none' || targetUser.linkedTeacherId || targetUser.linkedStudentId) {
        await handleLinkProfile(targetUser, selection, guidedRole);
      }
    } finally {
      setGuidedBusy(false);
    }
  };

  const handleSaveUserPermissionOverrides = async (
    targetKey: string,
    nextOverridesMap: Record<string, { allow?: string[]; deny?: string[] }>,
    successMsg: string
  ) => {
    if (!canMutateUsers) return;
    if (!portalToken && !isPrimarySuperAdminUser && targetKey === user.uid) {
      setStatusMessage({
        ok: false,
        text:
          lang === 'bn'
            ? 'আপনি নিজের অ্যাকাউন্টের অনুমতি নিজে পরিবর্তন করতে পারবেন না।'
            : 'You cannot modify your own permissions.',
      });
      return;
    }

    setOverrideBusy(true);
    setStatusMessage(null);
    try {
      const targetEntry = nextOverridesMap[targetKey] || {};
      const token = await auth?.currentUser?.getIdToken().catch(() => null);
      if (token && !portalToken) {
        const resp = await fetch('/api/admin/users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'set_permissions',
            uid: targetKey,
            allow: targetEntry.allow || [],
            deny: targetEntry.deny || [],
          }),
        }).catch(() => null);

        if (resp) {
          const rJson = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            serverSynced?: boolean;
            fallbackToClient?: boolean;
            error?: string;
            userPermissionOverrides?: Record<string, { allow?: string[]; deny?: string[] }>;
          };
          if (resp.ok && rJson.ok && rJson.serverSynced) {
            if (rJson.userPermissionOverrides) {
              setForm((prev) => ({
                ...prev,
                userPermissionOverrides: rJson.userPermissionOverrides,
              }));
            }
            setStatusMessage({ ok: true, text: successMsg });
            return;
          }
          if (!resp.ok && (resp.status === 400 || resp.status === 403 || resp.status === 404)) {
            setStatusMessage({
              ok: false,
              text: rJson.error || 'Permission update denied by server.',
            });
            return;
          }
        }
      }

      if (canManageSystem) {
        await persistPermissionsMatrix(
          form.rolePermissions || {},
          nextOverridesMap,
          successMsg
        );
        return;
      }

      // Guarded School Admin Firestore fallback for userPermissionOverrides only
      const batch = writeBatch(db);
      const now = serverTimestamp();
      batch.update(doc(db, 'school_settings', 'main'), {
        userPermissionOverrides: nextOverridesMap,
        updatedBy: user.uid,
        updatedAt: now,
      });
      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'UPDATE_USER_PERMISSIONS',
        module: 'school_settings',
        targetId: targetKey,
        summary: `Updated custom permissions for user ${targetKey}`,
        actorUid: user.uid,
        actorEmail: user.email,
        actorRole: user.role,
        createdAt: now,
      });
      await batch.commit();
      setStatusMessage({ ok: true, text: successMsg });
    } catch (err) {
      console.error('Save user permission overrides failed:', err);
      setStatusMessage({
        ok: false,
        text: formatPermissionErrorMessage(err),
      });
    } finally {
      setOverrideBusy(false);
    }
  };

  const handleDeleteUser = async (targetUser: UserAccount) => {
    if (!canMutateUsers) return;
    if (
      isTargetPrimarySuperAdmin(targetUser) ||
      targetUser.role === 'super_admin' ||
      targetUser.uid === user.uid
    ) {
      return;
    }

    setSaving(true);
    try {
      const token = await auth?.currentUser?.getIdToken().catch(() => null);
      if (token) {
        const resp = await fetch('/api/admin/users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'delete_user',
            uid: targetUser.uid,
            deleteAuth: true,
          }),
        }).catch(() => null);

        if (resp) {
          const rJson = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            serverSynced?: boolean;
            authDeleted?: boolean;
            fallbackToClient?: boolean;
            error?: string;
          };
          if (resp.ok && rJson.ok && rJson.serverSynced) {
            setSyncedUsers((prev) => prev.filter((u) => u.uid !== targetUser.uid));
            setConfirmDeleteUserUid(null);
            setStatusMessage({
              ok: true,
              text:
                lang === 'bn'
                  ? `${targetUser.displayName} (${targetUser.email}) ব্যবহারকারী মুছে ফেলা হয়েছে।`
                  : `Deleted user ${targetUser.displayName} (${targetUser.email}).`,
            });
            return;
          }
          if (!resp.ok && (resp.status === 400 || resp.status === 403)) {
            setStatusMessage({
              ok: false,
              text: rJson.error || 'User deletion denied by server.',
            });
            return;
          }
        }
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();

      students.forEach((stu) => {
        if (
          stu.id === targetUser.linkedStudentId ||
          (targetUser.linkedStudentIds || []).includes(stu.id) ||
          stu.ownerUid === targetUser.uid ||
          stu.parentUid === targetUser.uid
        ) {
          const patch: Record<string, unknown> = { updatedAt: now };
          if (stu.ownerUid === targetUser.uid) patch.ownerUid = '';
          if (stu.parentUid === targetUser.uid) patch.parentUid = '';
          batch.update(doc(db, 'students', stu.id), patch);
        }
      });

      teachers.forEach((tch) => {
        if (tch.id === targetUser.linkedTeacherId || tch.ownerUid === targetUser.uid) {
          batch.update(doc(db, 'teachers', tch.id), { ownerUid: '', updatedAt: now });
        }
      });

      qrTokens.forEach((q) => {
        if (q.ownerUid === targetUser.uid) {
          batch.update(doc(db, 'qr_tokens', q.id), { ownerUid: '', updatedAt: now });
        }
      });

      const adminSnap = await getDoc(doc(db, 'admins', targetUser.uid)).catch(() => null);
      if (adminSnap?.exists()) {
        batch.delete(doc(db, 'admins', targetUser.uid));
      }

      batch.delete(doc(db, 'users', targetUser.uid));

      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'DELETE_USER',
        module: 'users',
        targetId: targetUser.uid,
        summary: `Deleted user ${targetUser.email} (${targetUser.role})`.slice(0, 500),
        actorUid: user.uid,
        actorEmail: user.email,
        actorRole: user.role,
        createdAt: now,
      });

      await batch.commit();
      setSyncedUsers((prev) => prev.filter((u) => u.uid !== targetUser.uid));
      setConfirmDeleteUserUid(null);
      setStatusMessage({
        ok: true,
        text:
          lang === 'bn'
            ? `${targetUser.displayName} (${targetUser.email}) ব্যবহারকারী মুছে ফেলা হয়েছে।`
            : `Deleted user ${targetUser.displayName} (${targetUser.email}).`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `users/${targetUser.uid}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateFirebaseUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutateUsers || !auth.currentUser) return;

    const cleanId = fbNewIdentifier.trim();
    const cleanName = fbNewName.trim().slice(0, 160);
    if (!cleanId || fbNewPassword.length < 6) {
      setFbUserFeedback({
        ok: false,
        text:
          lang === 'bn'
            ? 'সঠিক User ID/Email এবং কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।'
            : 'Enter a valid User ID/Email and a password of at least 6 characters.',
      });
      return;
    }

    if (fbNewRole === 'super_admin' && !isPrimarySuperAdminUser) {
      setFbUserFeedback({
        ok: false,
        text:
          lang === 'bn'
            ? 'শুধুমাত্র Primary Super Admin নতুন Super Admin রোল নির্ধারণ করতে পারেন।'
            : 'Only Primary Super Admin can assign the Super Admin role.',
      });
      return;
    }

    if (!isSelectionCompatibleWithRole(fbNewRole, fbNewLink)) {
      setFbUserFeedback({
        ok: false,
        text:
          lang === 'bn'
            ? 'নির্বাচিত প্রোফাইল ধরন এবং ভূমিকা (Role) সামঞ্জস্যপূর্ণ নয়।'
            : 'Selected profile link is incompatible with the chosen role.',
      });
      return;
    }

    const normalizedNewEmail = normalizePortalIdentifierToEmail(cleanId).email.toLowerCase();
    const duplicateLocal = [...usersList, ...syncedUsers].some(
      (u) => String(u.email || '').trim().toLowerCase() === normalizedNewEmail
    );
    if (duplicateLocal) {
      setFbUserFeedback({
        ok: false,
        text:
          lang === 'bn'
            ? 'এই User ID বা Email দিয়ে ইতিমধ্যে একটি অ্যাকাউন্ট রয়েছে।'
            : 'An account with this Email / User ID already exists.',
      });
      return;
    }

    setFbCreatingUser(true);
    setFbUserFeedback(null);
    try {
      const displayName = cleanName || cleanId.split('@')[0] || 'School User';
      const token = await auth?.currentUser?.getIdToken().catch(() => null);

      if (token) {
        const srvResp = await fetch('/api/admin/users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'create_user',
            identifier: cleanId,
            password: fbNewPassword,
            displayName,
            role: fbNewRole,
            linkSelection: fbNewLink,
          }),
        }).catch(() => null);

        if (srvResp) {
          const rJson = (await srvResp.json().catch(() => ({}))) as {
            ok?: boolean;
            serverCreated?: boolean;
            fallbackToClientAuth?: boolean;
            error?: string;
            user?: UserAccount;
          };
          if (srvResp.ok && rJson.ok && rJson.user) {
            setSyncedUsers((prev) => [rJson.user!, ...prev.filter((u) => u.uid !== rJson.user!.uid)]);
            setFbNewIdentifier('');
            setFbNewPassword('');
            setFbNewName('');
            setFbNewRole('teacher');
            setFbNewLink('none');
            setFbShowPassword(false);
            setFbUserFeedback({
              ok: true,
              text:
                lang === 'bn'
                  ? `নতুন Firebase ব্যবহারকারী "${displayName}" (${rJson.user.email}) সফলভাবে যোগ হয়েছে।`
                  : `Firebase user "${displayName}" (${rJson.user.email}) created successfully.`,
            });
            return;
          }
          if (!srvResp.ok && [400, 403, 409].includes(srvResp.status)) {
            setFbUserFeedback({
              ok: false,
              text: rJson.error || 'User creation failed.',
            });
            return;
          }
        }
      }

      const created = await createSecondaryFirebaseUser(cleanId, fbNewPassword, displayName);

      if (token) {
        const syncResp = await fetch('/api/admin/users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'create_user',
            uid: created.uid,
            email: created.email,
            userId: created.userId || cleanId,
            displayName,
            role: fbNewRole,
            linkSelection: fbNewLink,
          }),
        }).catch(() => null);
        const sJson = syncResp
          ? ((await syncResp.json().catch(() => ({}))) as {
              ok?: boolean;
              user?: UserAccount;
              error?: string;
            })
          : {};
        if (syncResp?.ok && sJson.ok && sJson.user) {
          setSyncedUsers((prev) => [sJson.user!, ...prev.filter((u) => u.uid !== sJson.user!.uid)]);
          setFbNewIdentifier('');
          setFbNewPassword('');
          setFbNewName('');
          setFbNewRole('teacher');
          setFbNewLink('none');
          setFbShowPassword(false);
          setFbUserFeedback({
            ok: true,
            text:
              lang === 'bn'
                ? `নতুন Firebase ব্যবহারকারী "${displayName}" (${created.email}) সফলভাবে যোগ হয়েছে।`
                : `Firebase user "${displayName}" (${created.email}) created successfully.`,
          });
          return;
        }
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();

      let linkedStudentId = '';
      let linkedStudentIds: string[] = [];
      let linkedTeacherId = '';
      if (fbNewLink.startsWith('stu:')) {
        linkedStudentId = fbNewLink.slice(4);
        const stu = students.find((s) => s.id === linkedStudentId);
        if (stu) {
          if (fbNewRole === 'parent') {
            linkedStudentIds = [stu.id];
            batch.update(doc(db, 'students', stu.id), { parentUid: created.uid, updatedAt: now });
          } else {
            batch.update(doc(db, 'students', stu.id), { ownerUid: created.uid, updatedAt: now });
            usersList.forEach((ou) => {
              if (ou.uid !== created.uid && ou.role !== 'parent' && ou.linkedStudentId === stu.id) {
                batch.update(doc(db, 'users', ou.uid), {
                  linkedStudentId: '',
                  linkedStudentIds: [],
                  assignmentStatus: ou.linkedTeacherId ? 'linked' : 'assigned',
                  updatedAt: now,
                });
              }
            });
            qrTokens
              .filter((q) => q.studentId === stu.id && q.active)
              .forEach((q) => {
                batch.update(doc(db, 'qr_tokens', q.id), { ownerUid: created.uid, updatedAt: now });
              });
          }
        }
      } else if (fbNewLink.startsWith('tch:')) {
        linkedTeacherId = fbNewLink.slice(4);
        const tch = teachers.find((item) => item.id === linkedTeacherId);
        if (tch) {
          batch.update(doc(db, 'teachers', tch.id), { ownerUid: created.uid, updatedAt: now });
          usersList.forEach((ou) => {
            if (ou.uid !== created.uid && ou.linkedTeacherId === tch.id) {
              batch.update(doc(db, 'users', ou.uid), {
                linkedTeacherId: '',
                assignmentStatus:
                  ou.linkedStudentId || (ou.linkedStudentIds && ou.linkedStudentIds.length > 0)
                    ? 'linked'
                    : 'assigned',
                updatedAt: now,
              });
            }
          });
          qrTokens
            .filter((q) => q.studentId === tch.id && q.active)
            .forEach((q) => {
              batch.update(doc(db, 'qr_tokens', q.id), { ownerUid: created.uid, updatedAt: now });
            });
        }
      }

      const nextAssignmentStatus =
        linkedStudentId || linkedTeacherId || linkedStudentIds.length > 0 ? 'linked' : 'assigned';

      batch.set(doc(db, 'users', created.uid), {
        uid: created.uid,
        userId: (created.userId || cleanId).slice(0, 80),
        displayName,
        email: created.email.slice(0, 200),
        role: fbNewRole,
        assignmentStatus: nextAssignmentStatus,
        isPrimarySuperAdmin: false,
        accountStatus: 'active',
        emailVerified: false,
        providerId: 'password',
        linkedStudentId,
        linkedStudentIds,
        linkedTeacherId,
        createdAt: now,
        updatedAt: now,
      });

      if (fbNewRole === 'school_admin' || fbNewRole === 'super_admin') {
        batch.set(doc(db, 'admins', created.uid), {
          uid: created.uid,
          email: created.email.slice(0, 200),
          role: fbNewRole,
          createdAt: now,
        });
      }

      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'CREATE_FIREBASE_USER',
        module: 'users',
        targetId: created.uid,
        summary: `Created Firebase user ${created.email} (${fbNewRole})`.slice(0, 500),
        actorUid: user.uid,
        actorEmail: user.email,
        actorRole: user.role,
        createdAt: now,
      });

      await batch.commit();

      setFbNewIdentifier('');
      setFbNewPassword('');
      setFbNewName('');
      setFbNewRole('teacher');
      setFbNewLink('none');
      setFbShowPassword(false);
      setFbUserFeedback({
        ok: true,
        text:
          lang === 'bn'
            ? `নতুন Firebase ব্যবহারকারী "${displayName}" (${created.email}) সফলভাবে যোগ হয়েছে।`
            : `Firebase user "${displayName}" (${created.email}) created successfully.`,
      });
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      let msg = formatPermissionErrorMessage(err);
      if (code === 'auth/email-already-in-use') {
        msg =
          lang === 'bn'
            ? 'এই User ID বা Email দিয়ে ইতিমধ্যে Firebase User তৈরি করা আছে।'
            : 'A Firebase user with this Email/User ID already exists.';
      } else if (code === 'auth/weak-password') {
        msg =
          lang === 'bn'
            ? 'পাসওয়ার্ড দুর্বল; কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।'
            : 'Password is too weak (minimum 6 characters required).';
      } else if (code === 'auth/invalid-email') {
        msg =
          lang === 'bn'
            ? 'User ID বা Email ফরম্যাট সঠিক নয়।'
            : 'Invalid Email/User ID format.';
      } else if (code === 'auth/operation-not-allowed') {
        msg =
          lang === 'bn'
            ? 'Firebase Console-এ Email/Password Sign-in চালু নেই।'
            : 'Email/Password sign-in is not enabled in Firebase Authentication.';
      }
      setFbUserFeedback({ ok: false, text: msg });
    } finally {
      setFbCreatingUser(false);
    }
  };

  const getQueueChannels = (n: NotificationQueueItem) => {
    const msActive =
      n.channel === 'Messenger' ||
      Boolean(n.messengerStatus && n.messengerStatus !== 'None') ||
      (n.channel === 'All' && !n.messengerStatus);
    const puActive =
      n.channel === 'Push' ||
      Boolean(n.pushStatus && n.pushStatus !== 'None') ||
      (n.channel === 'All' && !n.pushStatus);
    const waActive =
      n.channel === 'WhatsApp' ||
      n.channel === 'All' ||
      (n.channel === 'Both' &&
        !(n.messengerStatus && n.messengerStatus !== 'None' && n.pushStatus && n.pushStatus !== 'None'));
    return { waActive, msActive, puActive };
  };

  const getQueueTimestampMs = (val: unknown): number => {
    if (!val) return 0;
    if (typeof val === 'string') return new Date(val).getTime() || 0;
    if (typeof val === 'object' && val !== null) {
      if ('toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
        return (val as { toMillis: () => number }).toMillis();
      }
      if ('seconds' in val) {
        return Number((val as { seconds: number }).seconds) * 1000;
      }
    }
    return 0;
  };

  const handleDeleteNotification = async (item: NotificationQueueItem) => {
    if (!isAdmin) return;
    if (portalToken) {
      try {
        const resp = await fetch('/api/portal/notifications', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ action: 'delete', docId: item.id }),
        });
        if (resp.ok) {
          await onPortalSyncSuccess?.();
        }
      } catch {
        // Ignore transient error
      }
      return;
    }
    try {
      await deleteDoc(doc(db, 'notification_queue', item.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `notification_queue/${item.id}`);
    }
  };

  const handleClearAllNotifications = async () => {
    if (!isAdmin || notifications.length === 0) return;
    setSaving(true);
    try {
      if (portalToken) {
        const resp = await fetch('/api/portal/notifications', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ action: 'clear' }),
        });
        if (!resp.ok) throw new Error('Failed to clear queue');
        await onPortalSyncSuccess?.();
      } else {
        for (let i = 0; i < notifications.length; i += 400) {
          const batch = writeBatch(db);
          notifications.slice(i, i + 400).forEach((n) => {
            batch.delete(doc(db, 'notification_queue', n.id));
          });
          await batch.commit();
        }
      }
      setConfirmClearWhatsapp(false);
      setStatusMessage({
        ok: true,
        text: lang === 'bn' ? 'MASSEGE QUEUE খালি করা হয়েছে।' : 'MASSEGE QUEUE cleared.',
      });
    } catch (err) {
      if (portalToken) {
        setStatusMessage({
          ok: false,
          text: err instanceof Error ? err.message : 'Failed to clear MASSEGE QUEUE.',
        });
      } else {
        handleFirestoreError(err, OperationType.DELETE, 'notification_queue');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAuditLog = async (logItem: AuditLog) => {
    if (!canManageSystem) return;
    try {
      await deleteDoc(doc(db, 'audit_logs', logItem.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `audit_logs/${logItem.id}`);
    }
  };

  const handleClearAllAuditLogs = async () => {
    if (!canManageSystem || auditLogs.length === 0) return;
    setSaving(true);
    try {
      for (let i = 0; i < auditLogs.length; i += 400) {
        const batch = writeBatch(db);
        auditLogs.slice(i, i + 400).forEach((l) => {
          batch.delete(doc(db, 'audit_logs', l.id));
        });
        await batch.commit();
      }
      setConfirmClearAudit(false);
      setStatusMessage({
        ok: true,
        text: lang === 'bn' ? 'সকল অডিট লগ মুছে ফেলা হয়েছে।' : 'All audit logs deleted.',
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, 'audit_logs');
    } finally {
      setSaving(false);
    }
  };

  const openWaCompose = (item: NotificationQueueItem) => {
    setWaComposeItem(item);
    setWaComposePhone(formatWhatsappNumber(item.recipientPhone) || item.recipientPhone || '');
    setWaComposeMsg(lang === 'bn' ? item.messageBn : item.messageEn);
    setWaFeedback(null);
  };

  const handleSendWaModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!waComposeItem) return;
    if (!isValidWhatsappPhone(waComposePhone)) {
      setWaFeedback({
        ok: false,
        text:
          lang === 'bn'
            ? 'সঠিক পূর্ণাঙ্গ মোবাইল নম্বর দিন (যেমন: +88017XXXXXXXX বা 017XXXXXXXX)।'
            : 'Please enter a valid full phone number (e.g. +88017XXXXXXXX or 017XXXXXXXX).',
      });
      return;
    }

    const formattedPhone = formatWhatsappNumber(waComposePhone);
    const cleanMsg = waComposeMsg.trim().slice(0, 1000);
    if (!cleanMsg) return;

    setWaSending(true);
    setWaFeedback(null);
    try {
      const idToken = portalToken || (await auth.currentUser?.getIdToken().catch(() => null));
      let nextStatus: NotificationQueueItem['status'] = 'Pending';
      let errorReason = '';

      if (idToken) {
        const resp = await fetch('/api/whatsapp/dispatch', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            to: formattedPhone,
            message: cleanMsg,
          }),
        });
        const result = (await resp.json().catch(() => ({}))) as {
          status?: NotificationQueueItem['status'];
          errorReason?: string;
        };
        nextStatus = result.status || 'Pending';
        errorReason = result.errorReason || '';
      }

      if (portalToken) {
        await fetch('/api/portal/notifications', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({
            action: 'update',
            docId: waComposeItem.id,
            recipientPhone: formattedPhone.slice(0, 40),
            status: nextStatus,
            errorReason: errorReason.slice(0, 300),
            ...(lang === 'bn' ? { messageBn: cleanMsg } : { messageEn: cleanMsg }),
          }),
        });
        await onPortalSyncSuccess?.();
      } else if (auth.currentUser) {
        const batch = writeBatch(db);
        const patch: Record<string, unknown> = {
          recipientPhone: formattedPhone.slice(0, 40),
          status: nextStatus,
          errorReason: errorReason.slice(0, 300),
          updatedAt: serverTimestamp(),
        };
        if (lang === 'bn') {
          patch.messageBn = cleanMsg;
        } else {
          patch.messageEn = cleanMsg;
        }
        batch.update(doc(db, 'notification_queue', waComposeItem.id), patch);
        await batch.commit();
      }

      setWaFeedback({
        ok: nextStatus === 'Sent',
        text:
          nextStatus === 'Sent'
            ? lang === 'bn'
              ? 'WhatsApp Cloud API দিয়ে মেসেজ পাঠানো হয়েছে।'
              : 'Message dispatched via WhatsApp Cloud API.'
            : errorReason ||
              (lang === 'bn'
                ? 'নম্বর সংরক্ষণ হয়েছে; নিচের "WhatsApp অ্যাপে পাঠান" বাটন দিয়েও সরাসরি পাঠাতে পারবেন।'
                : 'Number updated; you can also send directly using the Open WhatsApp link below.'),
      });
    } catch (err) {
      setWaFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to send WhatsApp message.',
      });
    } finally {
      setWaSending(false);
    }
  };

  const handleRetryNotification = async (item: NotificationQueueItem) => {
    const { waActive, msActive, puActive } = getQueueChannels(item);
    const tryWa = waActive && Boolean(form.whatsappEnabled);
    const tryMs = (msActive || Boolean(form.messengerEnabled)) && Boolean(form.messengerEnabled);
    const tryPu = (puActive || Boolean(form.pushEnabled)) && Boolean(form.pushEnabled);

    if (tryWa && !isValidWhatsappPhone(item.recipientPhone) && !tryMs && !tryPu) {
      openWaCompose(item);
      return;
    }

    setRetryingQueueId(item.id);
    try {
      const idToken = portalToken || (await auth.currentUser?.getIdToken().catch(() => null));
      if (!idToken) return;

      let nextStatus: NotificationQueueItem['status'] = item.status;
      let nextError = item.errorReason || '';
      let formattedPhone = formatWhatsappNumber(item.recipientPhone) || item.recipientPhone || '';
      let nextMessengerStatus: DeliveryChannelStatus = (item.messengerStatus as DeliveryChannelStatus) || 'None';
      let nextPushStatus: DeliveryChannelStatus = (item.pushStatus as DeliveryChannelStatus) || 'None';

      if (tryWa && isValidWhatsappPhone(item.recipientPhone)) {
        formattedPhone = formatWhatsappNumber(item.recipientPhone);
        const resp = await fetch('/api/whatsapp/dispatch', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            to: formattedPhone,
            message: lang === 'bn' ? item.messageBn : item.messageEn,
          }),
        });
        const result = (await resp.json()) as {
          status: NotificationQueueItem['status'];
          errorReason?: string;
        };
        nextStatus = result.status || 'Pending';
        nextError = result.errorReason || '';
      }

      if (tryMs || tryPu) {
        const dispatchSettings: SchoolSettings = {
          ...settings,
          whatsappEnabled: Boolean(form.whatsappEnabled),
          messengerEnabled: tryMs,
          pushEnabled: tryPu,
        };
        const targetType =
          item.templateType === 'Notice'
            ? 'broadcast'
            : item.studentId
              ? 'student'
              : item.recipientName.toLowerCase().includes('head')
                ? 'head_teacher'
                : 'teacher';
        const multiRes = await dispatchMultiChannelNotification({
          settings: dispatchSettings,
          portalToken,
          targetType,
          studentId: item.studentId || undefined,
          recipientName: item.recipientName,
          recipientPhone: formattedPhone || undefined,
          titleBn: item.templateType === 'Notice' ? 'নতুন নোটিশ' : form.nameBn || 'স্কুল অ্যালার্ট',
          messageBn: item.messageBn,
          skipWhatsapp: true,
        });
        if (tryMs && multiRes.messengerStatus) {
          nextMessengerStatus = multiRes.messengerStatus;
        }
        if (tryPu && multiRes.pushStatus) {
          nextPushStatus = multiRes.pushStatus;
        }
        if (!tryWa) {
          if (nextMessengerStatus === 'Sent' || nextPushStatus === 'Sent') nextStatus = 'Sent';
          else if (nextMessengerStatus === 'Pending' || nextPushStatus === 'Pending') nextStatus = 'Pending';
          else if (nextMessengerStatus === 'Failed' || nextPushStatus === 'Failed') nextStatus = 'Failed';
        }
      }

      if (portalToken) {
        await fetch('/api/portal/notifications', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({
            action: 'update',
            docId: item.id,
            recipientPhone: formattedPhone.slice(0, 40),
            status: nextStatus,
            messengerStatus: nextMessengerStatus,
            pushStatus: nextPushStatus,
            errorReason: nextError.slice(0, 300),
          }),
        });
        await onPortalSyncSuccess?.();
      } else if (auth.currentUser) {
        const batch = writeBatch(db);
        batch.update(doc(db, 'notification_queue', item.id), {
          recipientPhone: formattedPhone.slice(0, 40),
          status: nextStatus,
          messengerStatus: nextMessengerStatus,
          pushStatus: nextPushStatus,
          errorReason: nextError.slice(0, 300),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
      }
    } catch (err) {
      if (!portalToken) {
        handleFirestoreError(err, OperationType.UPDATE, `notification_queue/${item.id}`);
      }
    } finally {
      setRetryingQueueId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
          {t('settings')}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {lang === 'bn'
            ? 'স্কুল প্রোফাইল, Cloudinary ও WhatsApp কী (Super Admin), Firebase ব্যবস্থা, রোল ও অডিট লগ'
            : 'School profile, Super Admin Cloudinary & WhatsApp keys, Firebase system setup, RBAC roles, and audit logs.'}
        </p>
      </div>

      <div className="flex flex-wrap gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800 w-full sm:w-fit">
        {(
          [
            ['general', lang === 'bn' ? 'স্কুল প্রোফাইল' : 'School Profile', canManageSettings],
            [
              'integrations',
              lang === 'bn' ? 'সিস্টেম ও ইন্টিগ্রেশন' : 'System & Integrations',
              canManageSystem,
            ],
            [
              'firebase',
              lang === 'bn' ? 'Firebase কনফিগ' : 'Firebase Config',
              canManageSystem,
            ],
            ['whatsapp', 'MASSEGE QUEUE', canManageSettings],
            ['messenger', lang === 'bn' ? 'Messenger API ও লগ' : 'Messenger API & Logs', canManageSettings],
            [
              'centralMessenger',
              lang === 'bn' ? 'সেন্ট্রাল মেসেঞ্জার ও ঘোষণা' : 'Central Messenger & Policy',
              canManageSettings,
            ],
            ['roles', lang === 'bn' ? 'ব্যবহারকারী ও অনুমতি' : 'User Roles & Permissions', canManageSettings || canManageSystem],
            ['audit', 'Audit Logs', canManageSettings],
          ] as const
        )
          .filter(([, , allowed]) => allowed)
          .map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setSubTab(k);
                setStatusMessage(null);
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                subTab === k
                  ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
      </div>

      {statusMessage && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
            statusMessage.ok
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
          }`}
        >
          {statusMessage.ok ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{statusMessage.text}</span>
        </div>
      )}

      {subTab === 'general' && (
        <form
          onSubmit={handleSaveSettings}
          className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-6 text-xs"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block mb-1 font-medium">স্কুলের নাম (বাংলা)</label>
              <input
                required
                value={form.nameBn}
                onChange={(e) => setForm({ ...form, nameBn: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">School Name (English)</label>
              <input
                required
                value={form.nameEn}
                onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">EIIN</label>
              <input
                required
                value={form.eiin}
                onChange={(e) => setForm({ ...form, eiin: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'প্রতিষ্ঠার সাল (Established)' : 'Established Year'}
              </label>
              <input
                value={form.established || ''}
                onChange={(e) => setForm({ ...form, established: e.target.value })}
                placeholder="1986"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'শিক্ষাবর্ষ (Academic Year)' : 'Academic Year'}
              </label>
              <input
                required
                value={form.academicYear}
                onChange={(e) => setForm({ ...form, academicYear: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'ফোন নম্বর (Phone)' : 'Phone Number'}
              </label>
              <input
                value={form.phone || ''}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="+880 1711-000111"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'ইমেইল (Email)' : 'School Email'}
              </label>
              <input
                type="email"
                value={form.email || ''}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="info@school.edu.bd"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'ওয়েবসাইট (Website)' : 'Website'}
              </label>
              <input
                value={form.website || ''}
                onChange={(e) => setForm({ ...form, website: e.target.value })}
                placeholder="https://school.edu.bd"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'ডুপ্লিকেট স্ক্যান বিরতি (সেকেন্ড)' : 'Duplicate Scan Window (sec)'}
              </label>
              <input
                type="number"
                min={5}
                max={3600}
                value={form.duplicateScanWindowSec}
                onChange={(e) =>
                  setForm({ ...form, duplicateScanWindowSec: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'বিলম্ব প্রবেশ সীমা (Late Entry Cutoff)' : 'Late Entry Cutoff'}
              </label>
              <input
                type="time"
                value={form.lateEntryTime || '08:15'}
                onChange={(e) => setForm({ ...form, lateEntryTime: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'ছুটির নির্ধারিত সময় (Early Exit Cutoff)' : 'Early Exit / Dismissal Time'}
              </label>
              <input
                type="time"
                value={form.earlyExitTime || '13:30'}
                onChange={(e) => setForm({ ...form, earlyExitTime: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'প্রধান শিক্ষকের নাম (বাংলা)' : 'Head Teacher Name (BN)'}
              </label>
              <input
                value={form.headTeacherNameBn || ''}
                onChange={(e) => setForm({ ...form, headTeacherNameBn: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'প্রধান শিক্ষকের নাম (ইংরেজি)' : 'Head Teacher Name (EN)'}
              </label>
              <input
                value={form.headTeacherNameEn || ''}
                onChange={(e) => setForm({ ...form, headTeacherNameEn: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn'
                  ? 'প্রধান শিক্ষকের মোবাইল / WhatsApp (QR স্ক্যান এলার্ট)'
                  : 'Head Teacher Phone / WhatsApp (QR Scan Alerts)'}
              </label>
              <input
                type="tel"
                value={form.headTeacherPhone || ''}
                onChange={(e) => setForm({ ...form, headTeacherPhone: e.target.value })}
                placeholder="+88017XXXXXXXX"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn'
                  ? 'শিক্ষক ও কর্মচারী QR এলার্টের নির্ধারিত নম্বরসমূহ (কমা দিয়ে)'
                  : 'Designated Staff QR Alert Numbers (comma-separated)'}
              </label>
              <input
                value={form.staffAlertPhones || ''}
                onChange={(e) => setForm({ ...form, staffAlertPhones: e.target.value })}
                placeholder="+88017XXXXXXXX, +88018XXXXXXXX"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'প্রধান শিক্ষকের বার্তা / লক্ষ্য (বাংলা)' : "Principal's Message / Mission (BN)"}
              </label>
              <textarea
                rows={3}
                value={form.missionBn || ''}
                onChange={(e) => setForm({ ...form, missionBn: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'প্রধান শিক্ষকের বার্তা / লক্ষ্য (ইংরেজি)' : "Principal's Message / Mission (EN)"}
              </label>
              <textarea
                rows={3}
                value={form.missionEn || ''}
                onChange={(e) => setForm({ ...form, missionEn: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'স্কুল পরিচিতি (বাংলা)' : 'School About / Overview (BN)'}
              </label>
              <textarea
                rows={3}
                value={form.aboutBn || ''}
                onChange={(e) => setForm({ ...form, aboutBn: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'স্কুল পরিচিতি (ইংরেজি)' : 'School About / Overview (EN)'}
              </label>
              <textarea
                rows={3}
                value={form.aboutEn || ''}
                onChange={(e) => setForm({ ...form, aboutEn: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'ঠিকানা (বাংলা)' : 'Address (BN)'}
              </label>
              <input
                value={form.addressBn || ''}
                onChange={(e) => setForm({ ...form, addressBn: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'ঠিকানা (ইংরেজি)' : 'Address (EN)'}
              </label>
              <input
                value={form.addressEn || ''}
                onChange={(e) => setForm({ ...form, addressEn: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
            <CloudinaryImageUpload
              lang={lang}
              folder="school/branding"
              currentUrl={form.logoUrl}
              cloudName={form.cloudinaryCloudName}
              uploadPreset={form.cloudinaryUploadPreset}
              label={lang === 'bn' ? 'স্কুলের লোগো (Cloudinary)' : 'School Crest / Logo (Cloudinary)'}
              onUploaded={(res) => setForm((prev) => ({ ...prev, logoUrl: res.secureUrl }))}
            />
            <CloudinaryImageUpload
              lang={lang}
              folder="school/branding"
              currentUrl={form.headTeacherPhotoUrl}
              cloudName={form.cloudinaryCloudName}
              uploadPreset={form.cloudinaryUploadPreset}
              label={
                lang === 'bn'
                  ? 'প্রধান শিক্ষকের ছবি (Cloudinary)'
                  : 'Head Teacher Photo (Cloudinary)'
              }
              onUploaded={(res) =>
                setForm((prev) => ({ ...prev, headTeacherPhotoUrl: res.secureUrl }))
              }
            />
          </div>

          {/* বন্ধের দিন নির্বাচন (Weekly Off-days & Manual Calendar Holidays) */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-4">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-emerald-800 dark:text-emerald-400 shrink-0" />
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  {lang === 'bn' ? 'বন্ধের দিন নির্বাচন' : 'Holidays & Weekly Off-Days'}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {lang === 'bn'
                    ? 'সাপ্তাহিক বন্ধের দিন (বার অনুযায়ী) এবং ক্যালেন্ডার থেকে নির্দিষ্ট বন্ধের তারিখ নির্বাচন করুন।'
                    : 'Select weekly recurring off-days by weekday and add manual holiday dates from the calendar.'}
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <p className="font-medium text-slate-700 dark:text-slate-300">
                {lang === 'bn' ? 'সাপ্তাহিক বন্ধের দিন (বার অনুযায়ী)' : 'Weekly Off-Days (By Weekday)'}
              </p>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    [0, 'রবিবার', 'Sunday'],
                    [1, 'সোমবার', 'Monday'],
                    [2, 'মঙ্গলবার', 'Tuesday'],
                    [3, 'বুধবার', 'Wednesday'],
                    [4, 'বৃহস্পতিবার', 'Thursday'],
                    [5, 'শুক্রবার', 'Friday'],
                    [6, 'শনিবার', 'Saturday'],
                  ] as const
                ).map(([dayIdx, bnLabel, enLabel]) => {
                  const selected = (form.weeklyHolidays ?? [5]).includes(dayIdx);
                  return (
                    <button
                      key={dayIdx}
                      type="button"
                      onClick={() => {
                        const current = form.weeklyHolidays ?? [5];
                        const next = selected
                          ? current.filter((d) => d !== dayIdx)
                          : [...current, dayIdx].sort((a, b) => a - b);
                        setForm((prev) => ({ ...prev, weeklyHolidays: next }));
                      }}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                        selected
                          ? 'bg-emerald-900 text-white border-emerald-900'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {lang === 'bn' ? bnLabel : enLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
              <p className="font-medium text-slate-700 dark:text-slate-300">
                {lang === 'bn'
                  ? 'ক্যালেন্ডার থেকে ম্যানুয়াল বন্ধের দিন নির্বাচন'
                  : 'Manual Holiday Dates (Calendar Picker)'}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  value={newHolidayDate}
                  onChange={(e) => setNewHolidayDate(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(newHolidayDate)) return;
                    const current = form.holidayDates ?? [];
                    if (!current.includes(newHolidayDate)) {
                      setForm((prev) => ({
                        ...prev,
                        holidayDates: [...(prev.holidayDates ?? []), newHolidayDate].sort(),
                      }));
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-emerald-900 text-white font-medium hover:opacity-90"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{lang === 'bn' ? 'বন্ধের দিন যোগ করুন' : 'Add Holiday Date'}</span>
                </button>
              </div>

              {(form.holidayDates ?? []).length > 0 ? (
                <div className="flex flex-wrap gap-2 pt-1">
                  {(form.holidayDates ?? []).map((dt) => (
                    <span
                      key={dt}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[11px]"
                    >
                      <span>{dt}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setForm((prev) => ({
                            ...prev,
                            holidayDates: (prev.holidayDates ?? []).filter((d) => d !== dt),
                          }))
                        }
                        aria-label={`Remove ${dt}`}
                        className="text-rose-600 hover:text-rose-800"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">
                  {lang === 'bn'
                    ? 'কোনো ম্যানুয়াল বন্ধের তারিখ যোগ করা হয়নি।'
                    : 'No manual holiday dates added yet.'}
                </p>
              )}
            </div>
          </div>

          {/* শ্রেণিভিত্তিক বিষয় ব্যবস্থাপনা (Class-Wise Subjects CRUD) */}
          {(() => {
            const classTabs = getSchoolClassOptions(form, students, [selectedSubjectClass]);
            const activeClassKey = classTabs.includes(selectedSubjectClass)
              ? selectedSubjectClass
              : classTabs[0] || DEFAULT_SCHOOL_CLASSES[0];
            const configuredList = getConfiguredSubjectsEntry(form, activeClassKey);
            const isCustomized = configuredList !== null;
            const displayedSubjects = isCustomized ? configuredList : STANDARD_SCHOOL_SUBJECTS;

            const setSubjectsForActiveClass = (nextList: string[]) => {
              const uniqueClean = Array.from(
                new Set(nextList.map((s) => s.trim()).filter(Boolean))
              );
              setForm((prev) => ({
                ...prev,
                classSubjects: {
                  ...(prev.classSubjects || {}),
                  [activeClassKey]: uniqueClean,
                },
              }));
            };

            return (
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-emerald-800 dark:text-emerald-400 shrink-0" />
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                        {lang === 'bn'
                          ? 'শ্রেণিভিত্তিক বিষয় ব্যবস্থাপনা (Class-Wise Subjects)'
                          : 'Class-Wise Subjects Management'}
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {lang === 'bn'
                          ? 'প্রতিটি শ্রেণির জন্য বিষয় যোগ, সম্পাদনা (Edit) ও মুছুন। এখানে সংরক্ষিত বিষয়গুলো দৈনিক মূল্যায়ন, পরীক্ষা ও প্রোফাইলের ড্রপডাউনে দেখাবে।'
                          : 'Add, edit, or delete subjects per class. Changes sync across Daily Evaluation, Exams, and Portal subject dropdowns.'}
                      </p>
                    </div>
                  </div>
                  {isCustomized && (
                    <button
                      type="button"
                      onClick={() => {
                        setForm((prev) => {
                          const next = { ...(prev.classSubjects || {}) };
                          delete next[activeClassKey];
                          return { ...prev, classSubjects: next };
                        });
                        setEditingSubjectIdx(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{lang === 'bn' ? 'ডিফল্ট বিষয় তালিকা' : 'Reset to Default List'}</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {classTabs.map((cls) => {
                    const active = cls === activeClassKey;
                    const customCount = getConfiguredSubjectsEntry(form, cls)?.length;
                    return (
                      <button
                        key={cls}
                        type="button"
                        onClick={() => {
                          setSelectedSubjectClass(cls);
                          setEditingSubjectIdx(null);
                          setEditingSubjectVal('');
                        }}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                          active
                            ? 'bg-emerald-900 text-white border-emerald-900'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {cls}
                        {customCount !== undefined && (
                          <span className={`ml-1.5 text-[10px] font-mono ${active ? 'text-emerald-200' : 'text-emerald-700 dark:text-emerald-400'}`}>
                            ({customCount})
                          </span>
                        )}
                      </button>
                    );
                  })}

                  <div className="flex items-center gap-1.5 ml-auto">
                    <input
                      value={newClassName}
                      onChange={(e) => setNewClassName(e.target.value)}
                      placeholder={lang === 'bn' ? 'নতুন শ্রেণি (যেমন: Class 5)' : 'New class name...'}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs w-40"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const cleanCls = newClassName.trim().slice(0, 40);
                        if (!cleanCls) return;
                        setForm((prev) => ({
                          ...prev,
                          classSubjects: {
                            ...(prev.classSubjects || {}),
                            [cleanCls]: getConfiguredSubjectsEntry(prev, cleanCls) ?? [...STANDARD_SCHOOL_SUBJECTS],
                          },
                        }));
                        setSelectedSubjectClass(cleanCls);
                        setNewClassName('');
                        setEditingSubjectIdx(null);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-900 text-white text-xs font-medium hover:opacity-90"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{lang === 'bn' ? 'শ্রেণি যোগ' : 'Add Class'}</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <input
                    value={newSubjectName}
                    onChange={(e) => setNewSubjectName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const cleanSub = newSubjectName.trim().slice(0, 100);
                        if (!cleanSub) return;
                        setSubjectsForActiveClass([...displayedSubjects, cleanSub]);
                        setNewSubjectName('');
                      }
                    }}
                    placeholder={
                      lang === 'bn'
                        ? `${activeClassKey}-এ নতুন বিষয় যোগ করুন...`
                        : `Add new subject to ${activeClassKey}...`
                    }
                    className="flex-1 min-w-[200px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const cleanSub = newSubjectName.trim().slice(0, 100);
                      if (!cleanSub) return;
                      setSubjectsForActiveClass([...displayedSubjects, cleanSub]);
                      setNewSubjectName('');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{lang === 'bn' ? 'বিষয় যোগ করুন' : 'Add Subject'}</span>
                  </button>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span>
                      {lang === 'bn'
                        ? `${activeClassKey}: মোট ${displayedSubjects.length}টি বিষয় ${isCustomized ? '(কাস্টমাইজড)' : '(স্ট্যান্ডার্ড ডিফল্ট)'}`
                        : `${activeClassKey}: ${displayedSubjects.length} subjects ${isCustomized ? '(Customized)' : '(Standard Default)'}`}
                    </span>
                    <span>
                      {lang === 'bn' ? 'পরিবর্তন স্থায়ী করতে নিচে সেটিংস সংরক্ষণ করুন।' : 'Click Save Settings below to persist.'}
                    </span>
                  </div>

                  {displayedSubjects.length === 0 ? (
                    <p className="p-3 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-400">
                      {lang === 'bn'
                        ? 'এই শ্রেণিতে কোনো বিষয় নেই। উপরে থেকে নতুন বিষয় যোগ করুন অথবা ডিফল্ট ফিরিয়ে আনুন।'
                        : 'No subjects configured for this class. Add a subject above or reset to default.'}
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {displayedSubjects.map((subj, idx) => (
                        <div
                          key={`${activeClassKey}-${idx}-${subj}`}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
                        >
                          {editingSubjectIdx === idx ? (
                            <div className="flex items-center gap-1.5 w-full">
                              <input
                                autoFocus
                                value={editingSubjectVal}
                                onChange={(e) => setEditingSubjectVal(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    const updated = editingSubjectVal.trim().slice(0, 100);
                                    if (updated) {
                                      const next = [...displayedSubjects];
                                      next[idx] = updated;
                                      setSubjectsForActiveClass(next);
                                    }
                                    setEditingSubjectIdx(null);
                                    setEditingSubjectVal('');
                                  } else if (e.key === 'Escape') {
                                    setEditingSubjectIdx(null);
                                    setEditingSubjectVal('');
                                  }
                                }}
                                className="flex-1 min-w-0 px-2 py-1 rounded border border-emerald-500 bg-transparent text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const updated = editingSubjectVal.trim().slice(0, 100);
                                  if (updated) {
                                    const next = [...displayedSubjects];
                                    next[idx] = updated;
                                    setSubjectsForActiveClass(next);
                                  }
                                  setEditingSubjectIdx(null);
                                  setEditingSubjectVal('');
                                }}
                                aria-label="Save subject"
                                className="p-1 text-emerald-700 hover:text-emerald-900"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingSubjectIdx(null);
                                  setEditingSubjectVal('');
                                }}
                                aria-label="Cancel edit"
                                className="p-1 text-slate-400 hover:text-slate-600"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <>
                              <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                                {subj}
                              </span>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSubjectIdx(idx);
                                    setEditingSubjectVal(subj);
                                  }}
                                  aria-label={`Edit ${subj}`}
                                  title={lang === 'bn' ? 'সম্পাদনা' : 'Edit'}
                                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-emerald-700"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const next = displayedSubjects.filter((_, i) => i !== idx);
                                    setSubjectsForActiveClass(next);
                                  }}
                                  aria-label={`Delete ${subj}`}
                                  title={lang === 'bn' ? 'মুছুন' : 'Delete'}
                                  className="p-1 rounded hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-500 hover:text-rose-700"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Notification Settings (WhatsApp + Facebook Messenger + Push Notification + Shared Message Templates) */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-emerald-800 dark:text-emerald-400 shrink-0" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    {lang === 'bn'
                      ? 'Notification Settings ও সকল মেসেজের নমুনা (WhatsApp, Messenger ও Push)'
                      : 'Notification Settings & Message Templates (WhatsApp, Messenger & Push)'}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'bn'
                      ? 'যে সকল চ্যানেল চালু (ON) থাকবে, নিচের তৈরি করা একই ফরম্যাটের মেসেজ একসাথে সবগুলোতে যাবে।'
                      : 'Whichever channels are ON below will simultaneously receive the exact same formatted template alert.'}
                  </p>
                </div>
              </div>
            </div>

            {/* 3 Channel ON/OFF Toggles */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2">
                <div>
                  <p className="font-bold text-slate-900 dark:text-white">WhatsApp</p>
                  <p className="text-[11px] text-slate-500">
                    {lang === 'bn' ? 'অভিভাবক ও শিক্ষক WhatsApp বার্তা' : 'Meta WhatsApp alerts'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setForm((prev) => ({ ...prev, whatsappEnabled: !prev.whatsappEnabled }))}
                  className={`px-3 py-1 rounded-md text-xs font-bold border transition-colors ${
                    form.whatsappEnabled
                      ? 'bg-emerald-900 text-white border-emerald-900'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  {form.whatsappEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2">
                <div>
                  <p className="font-bold text-slate-900 dark:text-white">Facebook Messenger</p>
                  <p className="text-[11px] text-slate-500">
                    {lang === 'bn' ? 'কানেক্টেড Messenger-এ অটো মেসেজ' : 'Auto-send via Messenger Page'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setForm((prev) => ({ ...prev, messengerEnabled: !prev.messengerEnabled }))
                  }
                  className={`px-3 py-1 rounded-md text-xs font-bold border transition-colors ${
                    form.messengerEnabled
                      ? 'bg-blue-700 text-white border-blue-700'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  {form.messengerEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2">
                <div>
                  <p className="font-bold text-slate-900 dark:text-white">Push Notification</p>
                  <p className="text-[11px] text-slate-500">
                    {lang === 'bn' ? 'ব্রাউজার বন্ধ থাকলেও অ্যালার্ট' : 'Browser & background push'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setForm((prev) => ({ ...prev, pushEnabled: !prev.pushEnabled }))}
                  className={`px-3 py-1 rounded-md text-xs font-bold border transition-colors ${
                    form.pushEnabled
                      ? 'bg-violet-700 text-white border-violet-700'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  {form.pushEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            {/* Channel Inputs: Messenger Page Username + Firebase Push Settings */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold text-slate-900 dark:text-white">
                    {lang === 'bn'
                      ? 'Facebook Messenger Page কনফিগারেশন'
                      : 'Facebook Messenger Page Setup'}
                  </p>
                  {canManageSystem && (
                    <button
                      type="button"
                      onClick={() => setSubTab('integrations')}
                      className="text-[11px] text-blue-700 dark:text-blue-400 hover:underline font-medium"
                    >
                      {lang === 'bn' ? 'Page Token সেট করুন →' : 'Set Page Token →'}
                    </button>
                  )}
                </div>
                <div>
                  <label className="block mb-1 font-medium text-slate-700 dark:text-slate-300">
                    {lang === 'bn'
                      ? 'Facebook Page Username / m.me Link'
                      : 'Facebook Page Username / m.me Link'}
                  </label>
                  <input
                    value={form.messengerPageUsername || ''}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, messengerPageUsername: e.target.value }))
                    }
                    placeholder="e.g. ProvatiSchoolOfficial (or https://m.me/ProvatiSchoolOfficial)"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono text-xs"
                  />
                  {cleanMessengerPageUsername(form.messengerPageUsername) && (
                    <p className="mt-1 text-[11px] text-blue-700 dark:text-blue-400 font-mono">
                      m.me/{cleanMessengerPageUsername(form.messengerPageUsername)}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500">
                  <span className="truncate font-mono">
                    Webhook: {typeof window !== 'undefined' ? `${window.location.origin}/api/webhooks/messenger` : '/api/webhooks/messenger'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof window !== 'undefined' && navigator.clipboard) {
                        void navigator.clipboard.writeText(`${window.location.origin}/api/webhooks/messenger`);
                        setWebhookCopied(true);
                        setTimeout(() => setWebhookCopied(false), 2000);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{webhookCopied ? 'Copied' : 'Copy Webhook'}</span>
                  </button>
                </div>
              </div>

              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold text-slate-900 dark:text-white">
                    {lang === 'bn'
                      ? 'Push Notification (Firebase / VAPID সেটিংস)'
                      : 'Push Notification (Firebase / VAPID Config)'}
                  </p>
                  {serverCapabilities.vapidPublicKey && (
                    <span className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400">
                      Server Web Push Ready
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block mb-1 text-[11px] font-medium">Firebase apiKey</label>
                    <input
                      value={form.pushConfig?.apiKey || ''}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          pushConfig: { ...(prev.pushConfig || {}), apiKey: e.target.value },
                        }))
                      }
                      placeholder="AIzaSy..."
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-[11px] font-medium">Firebase projectId</label>
                    <input
                      value={form.pushConfig?.projectId || ''}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          pushConfig: { ...(prev.pushConfig || {}), projectId: e.target.value },
                        }))
                      }
                      placeholder="my-school-project"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono text-[11px]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block mb-1 text-[11px] font-medium">
                      VAPID Public Key (vapidKey)
                    </label>
                    <input
                      value={form.pushConfig?.vapidKey || ''}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          pushConfig: { ...(prev.pushConfig || {}), vapidKey: e.target.value },
                        }))
                      }
                      placeholder={
                        serverCapabilities.vapidPublicKey
                          ? `Optional (Server Key Ready: ${serverCapabilities.vapidPublicKey.slice(0, 18)}...)`
                          : 'BEl62i...'
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-[11px] font-medium">
                      messagingSenderId <span className="text-slate-400">(Optional)</span>
                    </label>
                    <input
                      value={form.pushConfig?.messagingSenderId || ''}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          pushConfig: {
                            ...(prev.pushConfig || {}),
                            messagingSenderId: e.target.value,
                          },
                        }))
                      }
                      placeholder="1234567890"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-[11px] font-medium">
                      appId <span className="text-slate-400">(Optional)</span>
                    </label>
                    <input
                      value={form.pushConfig?.appId || ''}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          pushConfig: { ...(prev.pushConfig || {}), appId: e.target.value },
                        }))
                      }
                      placeholder="1:123:web:abc..."
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono text-[11px]"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <MessageCircle className="w-4 h-4 text-emerald-800 dark:text-emerald-400 shrink-0" />
                <div>
                  <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                    {lang === 'bn'
                      ? 'সকল প্রকার মেসেজের নমুনা (WhatsApp / Messenger / Push)'
                      : 'Shared Message Templates (All Channels)'}
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'bn'
                      ? 'নমুনা সংশোধন করুন এবং চাইলে যেকোনো বা সকল মেসেজ ব্যবস্থা চালু (ON) বা বন্ধ (OFF) করে রাখুন।'
                      : 'Customize each template and turn individual alerts ON or OFF across all active channels.'}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const allDisabled = WHATSAPP_TEMPLATE_META.every(
                    (m) => Boolean(form.whatsappTemplatesDisabled?.[m.key])
                  );
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        const nextDisabled: Partial<Record<keyof WhatsAppTemplates, boolean>> = {};
                        if (!allDisabled) {
                          WHATSAPP_TEMPLATE_META.forEach((m) => {
                            nextDisabled[m.key] = true;
                          });
                        }
                        setForm((prev) => ({
                          ...prev,
                          whatsappEnabled: allDisabled ? true : prev.whatsappEnabled,
                          whatsappTemplatesDisabled: nextDisabled,
                        }));
                      }}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                        allDisabled
                          ? 'bg-emerald-900 text-white border-emerald-900 hover:bg-emerald-800'
                          : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-950'
                      }`}
                    >
                      <span>
                        {allDisabled
                          ? lang === 'bn'
                            ? 'সব মেসেজ চালু করুন (Turn All ON)'
                            : 'Enable All Templates'
                          : lang === 'bn'
                            ? 'সব মেসেজ বন্ধ করুন (Turn All OFF)'
                            : 'Pause All Templates'}
                      </span>
                    </button>
                  );
                })()}
                <button
                  type="button"
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      whatsappTemplates: { ...DEFAULT_WHATSAPP_TEMPLATES },
                    }))
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{lang === 'bn' ? 'সব ডিফল্ট ফিরিয়ে আনুন' : 'Reset All Defaults'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {WHATSAPP_TEMPLATE_META.map((meta) => {
                const currentVal =
                  form.whatsappTemplates?.[meta.key] ?? DEFAULT_WHATSAPP_TEMPLATES[meta.key];
                const isDisabled = Boolean(form.whatsappTemplatesDisabled?.[meta.key]);
                return (
                  <div
                    key={meta.key}
                    className={`p-3 rounded-lg border space-y-2 transition-colors ${
                      isDisabled
                        ? 'border-rose-200 dark:border-rose-900/60 bg-slate-100/70 dark:bg-slate-900/40 opacity-80'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label className="font-semibold text-slate-800 dark:text-slate-200">
                        {lang === 'bn' ? meta.labelBn : meta.labelEn}
                      </label>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setForm((prev) => {
                              const nextDisabled = { ...(prev.whatsappTemplatesDisabled || {}) };
                              if (isDisabled) delete nextDisabled[meta.key];
                              else nextDisabled[meta.key] = true;
                              return { ...prev, whatsappTemplatesDisabled: nextDisabled };
                            })
                          }
                          className={`px-2.5 py-0.5 rounded-md border text-[11px] font-semibold transition-colors ${
                            isDisabled
                              ? 'bg-rose-600 text-white border-rose-600 hover:bg-rose-700'
                              : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100'
                          }`}
                        >
                          {isDisabled
                            ? lang === 'bn'
                              ? 'বন্ধ (OFF)'
                              : 'Paused (OFF)'
                            : lang === 'bn'
                              ? 'চালু (ON)'
                              : 'Active (ON)'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              whatsappTemplates: {
                                ...(prev.whatsappTemplates || {}),
                                [meta.key]: DEFAULT_WHATSAPP_TEMPLATES[meta.key],
                              },
                            }))
                          }
                          className="text-[11px] text-slate-500 hover:text-emerald-700 dark:hover:text-emerald-400"
                        >
                          {lang === 'bn' ? 'ডিফল্ট' : 'Reset'}
                        </button>
                      </div>
                    </div>
                    {isDisabled && (
                      <p className="text-[11px] font-medium text-rose-700 dark:text-rose-400">
                        {lang === 'bn'
                          ? 'এই মেসেজ ব্যবস্থাটি বর্তমানে বন্ধ রাখা হয়েছে — স্বয়ংক্রিয়ভাবে কোনো WhatsApp বার্তা যাবে না।'
                          : 'This template alert is currently paused and will not dispatch WhatsApp messages.'}
                      </p>
                    )}
                    <textarea
                      rows={2}
                      maxLength={600}
                      value={currentVal}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          whatsappTemplates: {
                            ...(prev.whatsappTemplates || {}),
                            [meta.key]: e.target.value,
                          },
                        }))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent text-xs"
                    />
                    <div className="flex flex-wrap gap-1">
                      {meta.placeholders.map((ph) => (
                        <button
                          key={ph}
                          type="button"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              whatsappTemplates: {
                                ...(prev.whatsappTemplates || {}),
                                [meta.key]: `${
                                  prev.whatsappTemplates?.[meta.key] ??
                                  DEFAULT_WHATSAPP_TEMPLATES[meta.key]
                                } ${ph}`.trim(),
                              },
                            }))
                          }
                          className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-300 hover:bg-emerald-100 dark:hover:bg-emerald-950"
                          title={lang === 'bn' ? 'নমুনায় যোগ করুন' : 'Append placeholder'}
                        >
                          {ph}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
            <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={Boolean(form.whatsappEnabled)}
                onChange={(e) => setForm({ ...form, whatsappEnabled: e.target.checked })}
              />
              <span>
                {lang === 'bn'
                  ? 'উপস্থিতি ও মূল্যায়নের জন্য MASSEGE QUEUE সক্রিয় রাখুন'
                  : 'Enable MASSEGE QUEUE Notifications'}
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-3">
              {statusMessage && (
                <span
                  className={`text-xs font-medium ${
                    statusMessage.ok
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {statusMessage.text}
                </span>
              )}
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                {saving ? '...' : t('saveSettings')}
              </button>
            </div>
          </div>
        </form>
      )}

      {subTab === 'integrations' && canManageSystem && (
        <form
          onSubmit={handleSaveIntegrations}
          className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-6 text-xs"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div className="space-y-1">
              <h2 className="text-sm font-bold text-slate-950 dark:text-white flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-emerald-800 dark:text-emerald-400" />
                <span>
                  {lang === 'bn'
                    ? 'Cloudinary ও WhatsApp Cloud API কনফিগারেশন (শুধুমাত্র Super Admin)'
                    : 'Cloudinary & WhatsApp Cloud API Configuration (Super Admin Only)'}
                </span>
              </h2>
              <p className="text-slate-500 dark:text-slate-400">
                {lang === 'bn'
                  ? 'সকল গোপন Secret ও Token সার্ভারে এনক্রিপ্টেড অবস্থায় অথবা Cloudflare Variables & Secrets-এ সংরক্ষিত হতে পারে; ব্রাউজারে বা পাবলিক ডেটাবেসে সংরক্ষণ করা হয় না।'
                  : 'Secrets and tokens can be configured via Cloudflare Variables & Secrets or saved AES-256-GCM encrypted on the server.'}
              </p>
            </div>
            {integrationsLoading && <span className="text-slate-500">Loading...</span>}
          </div>

          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-slate-900 dark:text-slate-100">
                {lang === 'bn'
                  ? 'Cloudflare Pages → Environment Variables, Secrets ও KV Status'
                  : 'Cloudflare Pages → Environment Variables, Secrets & KV Binding Status'}
              </div>
              <span
                className={`px-2 py-0.5 rounded font-mono text-[11px] font-semibold ${
                  cloudflareEnvInfo?.kvBound
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                }`}
              >
                SCHOOL_KV: {cloudflareEnvInfo?.kvBound ? 'Bound' : 'Not Bound'}
              </span>
            </div>
            <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
              {lang === 'bn'
                ? 'SUPER_ADMIN_EMAIL ও CLOUDINARY_API_SECRET সহ গুরুত্বপূর্ণ গোপন তথ্য Cloudflare Pages → Settings → Environment variables / Secrets-এ সেট করুন। নিচের চেকলিস্টে বর্তমান সার্ভার স্ট্যাটাস দেখা যাচ্ছে:'
                : 'Configure SUPER_ADMIN_EMAIL, CLOUDINARY_API_SECRET, and bindings in Cloudflare Pages → Settings → Environment variables & Bindings. Live server checklist:'}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 font-mono text-[11px]">
              {[
                ['SUPER_ADMIN_EMAIL (Secret)', cloudflareEnvInfo?.secrets?.SUPER_ADMIN_EMAIL ?? serverCapabilities.superAdminConfigured],
                ['SCHOOL_KV (KV Binding)', cloudflareEnvInfo?.bindings?.SCHOOL_KV ?? serverCapabilities.kvBound],
                ['FIREBASE_CONFIG_JSON (Var)', cloudflareEnvInfo?.vars?.FIREBASE_CONFIG_JSON ?? serverCapabilities.envSources?.firebase],
                ['CLOUDINARY_CLOUD_NAME (Var)', cloudflareEnvInfo?.vars?.CLOUDINARY_CLOUD_NAME ?? Boolean(integForm.cloudinaryCloudName)],
                ['CLOUDINARY_API_KEY (Var)', cloudflareEnvInfo?.vars?.CLOUDINARY_API_KEY ?? Boolean(integForm.cloudinaryApiKey)],
                ['CLOUDINARY_API_SECRET (Secret)', cloudflareEnvInfo?.secrets?.CLOUDINARY_API_SECRET],
                ['CONFIG_ENCRYPTION_KEY (Secret)', cloudflareEnvInfo?.secrets?.CONFIG_ENCRYPTION_KEY],
                ['FIREBASE_SERVICE_ACCOUNT_JSON (Secret)', cloudflareEnvInfo?.secrets?.FIREBASE_SERVICE_ACCOUNT_JSON],
              ].map(([name, ok]) => (
                <div
                  key={String(name)}
                  className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                >
                  <span className="truncate text-slate-700 dark:text-slate-300">{name}</span>
                  <span
                    className={`shrink-0 font-semibold ${
                      ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {ok ? 'Set' : 'Unset'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Cloudinary Fields */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                  Cloudinary Credentials
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {lang === 'bn'
                    ? `API Secret উৎস: ${cloudinaryApiSecretSource === 'cloudflare_secret' ? 'Cloudflare Secret (সুরক্ষিত)' : cloudinaryApiSecretSource === 'kv_encrypted' ? 'KV Encrypted' : 'সেট করা হয়নি'}`
                    : `API Secret source: ${cloudinaryApiSecretSource === 'cloudflare_secret' ? 'Cloudflare Secret (Recommended)' : cloudinaryApiSecretSource === 'kv_encrypted' ? 'KV Encrypted' : 'Not Set'}`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`px-2.5 py-1 rounded-md font-mono text-[11px] font-semibold ${
                    cloudinaryStatus === 'connected'
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                      : cloudinaryStatus === 'configuration_error'
                        ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                        : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {cloudinaryStatus === 'connected'
                    ? 'Connected'
                    : cloudinaryStatus === 'configuration_error'
                      ? 'Configuration Error'
                      : 'Not Configured'}
                </span>
                <button
                  type="button"
                  disabled={cloudinaryTesting}
                  onClick={() => void handleTestCloudinary()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${cloudinaryTesting ? 'animate-spin' : ''}`} />
                  {lang === 'bn' ? 'সংযোগ পরীক্ষা' : 'Test Cloudinary'}
                </button>
              </div>
            </div>

            {cloudinaryTestResult && (
              <div
                className={`p-3 rounded-lg border flex items-center gap-2 ${
                  cloudinaryTestResult.ok
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                    : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                }`}
              >
                {cloudinaryTestResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                <span>{cloudinaryTestResult.message}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block mb-1 font-medium font-mono">CLOUDINARY_CLOUD_NAME</label>
                <input
                  value={integForm.cloudinaryCloudName}
                  onChange={(e) =>
                    setIntegForm({ ...integForm, cloudinaryCloudName: e.target.value })
                  }
                  placeholder="e.g. your_cloud_name"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>

              <div>
                <label className="block mb-1 font-medium font-mono">VITE_CLOUDINARY_CLOUD_NAME</label>
                <input
                  value={integForm.viteCloudinaryCloudName}
                  onChange={(e) =>
                    setIntegForm({ ...integForm, viteCloudinaryCloudName: e.target.value })
                  }
                  placeholder="e.g. your_cloud_name"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>

              <div>
                <label className="block mb-1 font-medium font-mono">CLOUDINARY_API_KEY</label>
                <input
                  value={integForm.cloudinaryApiKey}
                  onChange={(e) =>
                    setIntegForm({ ...integForm, cloudinaryApiKey: e.target.value })
                  }
                  placeholder="e.g. 123456789012345"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>

              <div>
                <label className="block mb-1 font-medium font-mono">
                  CLOUDINARY_API_SECRET{' '}
                  {integForm.hasCloudinaryApiSecret && (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      (Saved: {integForm.cloudinaryApiSecretMasked})
                    </span>
                  )}
                </label>
                <div className="relative">
                  <input
                    type={showCloudinarySecret ? 'text' : 'password'}
                    value={integForm.cloudinaryApiSecret}
                    onChange={(e) =>
                      setIntegForm({ ...integForm, cloudinaryApiSecret: e.target.value })
                    }
                    placeholder={
                      integForm.hasCloudinaryApiSecret
                        ? 'Leave blank to keep existing secret'
                        : 'Set in Cloudflare Secrets (preferred) or enter here'
                    }
                    className="w-full pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCloudinarySecret((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showCloudinarySecret ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="sm:col-span-2">
                <label className="block mb-1 font-medium font-mono">
                  CLOUDINARY_UPLOAD_PRESET (Optional Unsigned Preset)
                </label>
                <input
                  value={integForm.cloudinaryUploadPreset}
                  onChange={(e) =>
                    setIntegForm({ ...integForm, cloudinaryUploadPreset: e.target.value })
                  }
                  placeholder="e.g. school_portal_unsigned"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
            </div>
          </div>

          {/* WhatsApp Fields */}
          <div className="space-y-4 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                Meta WhatsApp Business Cloud API
              </h3>
              <span className="font-mono text-[11px] text-emerald-800 dark:text-emerald-400">
                Dispatch Status: {serverCapabilities.whatsappReady ? 'Connected' : 'Pending'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block mb-1 font-medium font-mono">WHATSAPP_PHONE_NUMBER_ID</label>
                <input
                  value={integForm.whatsappPhoneNumberId}
                  onChange={(e) =>
                    setIntegForm({ ...integForm, whatsappPhoneNumberId: e.target.value })
                  }
                  placeholder="e.g. 109283746512345"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>

              <div>
                <label className="block mb-1 font-medium font-mono">
                  WHATSAPP_CLOUD_TOKEN{' '}
                  {integForm.hasWhatsappCloudToken && (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      (Saved: {integForm.whatsappCloudTokenMasked})
                    </span>
                  )}
                </label>
                <div className="relative">
                  <input
                    type={showWhatsappToken ? 'text' : 'password'}
                    value={integForm.whatsappCloudToken}
                    onChange={(e) =>
                      setIntegForm({ ...integForm, whatsappCloudToken: e.target.value })
                    }
                    placeholder={
                      integForm.hasWhatsappCloudToken
                        ? 'Leave blank to keep existing token'
                        : 'EAAG...'
                    }
                    className="w-full pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowWhatsappToken((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showWhatsappToken ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Messenger & Push Server Secrets */}
          <div className="space-y-4 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                Facebook Messenger &amp; Push Notification Server Keys
              </h3>
              <span className="font-mono text-[11px] text-emerald-800 dark:text-emerald-400">
                Messenger: {serverCapabilities.messengerReady ? 'Token Saved' : 'Pending'} | Push:{' '}
                {serverCapabilities.pushReady ? 'Ready' : 'Auto-Generating'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block mb-1 font-medium font-mono">
                  PAGE_ID / MESSENGER_PAGE_ID
                </label>
                <input
                  value={integForm.messengerPageId}
                  onChange={(e) =>
                    setIntegForm({ ...integForm, messengerPageId: e.target.value })
                  }
                  placeholder="e.g. 123456789012345"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>

              <div>
                <label className="block mb-1 font-medium font-mono">VERIFY_TOKEN / MESSENGER_VERIFY_TOKEN</label>
                <input
                  value={integForm.messengerVerifyToken}
                  onChange={(e) =>
                    setIntegForm({ ...integForm, messengerVerifyToken: e.target.value })
                  }
                  placeholder="your_messenger_verify_token"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>

              <div>
                <label className="block mb-1 font-medium font-mono">
                  PAGE_ACCESS_TOKEN{' '}
                  {integForm.hasMessengerPageAccessToken && (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      (Saved: {integForm.messengerPageAccessTokenMasked})
                    </span>
                  )}
                </label>
                <div className="relative">
                  <input
                    type={showMessengerToken ? 'text' : 'password'}
                    value={integForm.messengerPageAccessToken}
                    onChange={(e) =>
                      setIntegForm({ ...integForm, messengerPageAccessToken: e.target.value })
                    }
                    placeholder={
                      integForm.hasMessengerPageAccessToken
                        ? 'Leave blank to keep existing Page Token'
                        : 'EAA...'
                    }
                    className="w-full pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowMessengerToken((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showMessengerToken ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label className="block mb-1 font-medium font-mono">
                  APP_SECRET (Webhook Signature Verify){' '}
                  {integForm.hasMessengerAppSecret && (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      (Saved: {integForm.messengerAppSecretMasked})
                    </span>
                  )}
                </label>
                <div className="relative">
                  <input
                    type={showMessengerAppSecret ? 'text' : 'password'}
                    value={integForm.messengerAppSecret}
                    onChange={(e) =>
                      setIntegForm({ ...integForm, messengerAppSecret: e.target.value })
                    }
                    placeholder={
                      integForm.hasMessengerAppSecret
                        ? 'Leave blank to keep existing App Secret'
                        : 'Meta App Secret (32-char hex)'
                    }
                    className="w-full pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowMessengerAppSecret((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showMessengerAppSecret ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label className="block mb-1 font-medium font-mono">
                  VAPID_PUBLIC_KEY (Web Push)
                </label>
                <input
                  value={integForm.vapidPublicKey}
                  onChange={(e) => setIntegForm({ ...integForm, vapidPublicKey: e.target.value })}
                  placeholder="Auto-generated by server if blank"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>

              <div>
                <label className="block mb-1 font-medium font-mono">
                  VAPID_PRIVATE_KEY{' '}
                  {integForm.hasVapidPrivateKey && (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      (Saved: {integForm.vapidPrivateKeyMasked})
                    </span>
                  )}
                </label>
                <div className="relative">
                  <input
                    type={showVapidPrivate ? 'text' : 'password'}
                    value={integForm.vapidPrivateKey}
                    onChange={(e) =>
                      setIntegForm({ ...integForm, vapidPrivateKey: e.target.value })
                    }
                    placeholder={
                      integForm.hasVapidPrivateKey
                        ? 'Leave blank to keep existing key'
                        : 'Optional custom VAPID private key'
                    }
                    className="w-full pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowVapidPrivate((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showVapidPrivate ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="sm:col-span-2">
                <label className="block mb-1 font-medium font-mono">
                  FCM_SERVER_KEY (Optional Firebase Legacy Push Key){' '}
                  {integForm.hasFcmServerKey && (
                    <span className="text-emerald-700 dark:text-emerald-400">
                      (Saved: {integForm.fcmServerKeyMasked})
                    </span>
                  )}
                </label>
                <div className="relative">
                  <input
                    type={showFcmKey ? 'text' : 'password'}
                    value={integForm.fcmServerKey}
                    onChange={(e) =>
                      setIntegForm({ ...integForm, fcmServerKey: e.target.value })
                    }
                    placeholder={
                      integForm.hasFcmServerKey
                        ? 'Leave blank to keep existing FCM server key'
                        : 'Optional (Standard Web Push works automatically without this)'
                    }
                    className="w-full pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowFcmKey((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showFcmKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {saving
              ? '...'
              : lang === 'bn'
                ? 'সকল কী ও সেটিংস সংরক্ষণ করুন'
                : 'Save All Integration Keys'}
          </button>
        </form>
      )}

      {subTab === 'firebase' && canManageSystem && (
        <div className="space-y-6">
          <form
            onSubmit={handleSaveFirebase}
            className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-6 text-xs"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-4">
              <div className="space-y-1">
                <h2 className="text-sm font-bold text-slate-950 dark:text-white flex items-center gap-2">
                  <Database className="w-4 h-4 text-emerald-800 dark:text-emerald-400" />
                  <span>
                    {lang === 'bn'
                      ? 'Firebase প্রজেক্ট ও ডেটাবেস পরিবর্তন (Super Admin)'
                      : 'Firebase Project & Database Configuration (Super Admin)'}
                  </span>
                </h2>
                <p className="text-slate-500 dark:text-slate-400">
                  {lang === 'bn'
                    ? 'পরিবর্তন শুধুমাত্র এনক্রিপ্টেড Cloudflare SCHOOL_KV বা Cloudflare Variables-এ থাকে — GitHub রিপোজিটরিতে কখনোই প্রকাশ হয় না। সংরক্ষণের আগে Super Admin পাসওয়ার্ড যাচাই বাধ্যতামূলক।'
                    : 'Runtime changes stay strictly inside server-side SCHOOL_KV or Cloudflare Variables — never written to GitHub. Super Admin password re-verification is required before applying changes.'}
                </p>
              </div>
              <span className="font-mono text-[11px] text-emerald-800 dark:text-emerald-400 shrink-0">
                Mode:{' '}
                {activeFirebaseSource === 'ui_override'
                  ? 'SCHOOL_KV Custom Override'
                  : activeFirebaseSource === 'env' && isFirebaseConfigured
                    ? 'Cloudflare Env Config'
                    : 'Setup Required'}
              </span>
            </div>

            {/* Security & Cloudflare Env Readiness Card */}
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Lock className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                  <span>
                    {lang === 'bn'
                      ? 'GitHub সুরক্ষা ও Cloudflare Variables/Secrets অবস্থা'
                      : 'GitHub Secret-Free Guard & Cloudflare Variables Status'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyCloudflareFirebaseJson()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium text-[11px]"
                >
                  {cfJsonCopied ? (
                    <Check className="w-3 h-3 text-emerald-600" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>
                    {cfJsonCopied
                      ? lang === 'bn'
                        ? 'JSON কপি হয়েছে'
                        : 'Copied JSON'
                      : lang === 'bn'
                        ? 'Cloudflare FIREBASE_CONFIG_JSON কপি করুন'
                        : 'Copy FIREBASE_CONFIG_JSON'}
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
                <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500">GitHub Exposure</div>
                  <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                    {lang === 'bn' ? 'সুরক্ষিত (GitHub-এ লেখা হয় না)' : 'Zero GitHub Writes'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500">Cloudflare Env Fallback</div>
                  <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                    {fbAdminMeta?.envConfigured
                      ? fbAdminMeta.envProjectId
                      : fbAdminLoading
                        ? '...'
                        : lang === 'bn'
                          ? 'সেট করা নেই'
                          : 'Not Set'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500">SCHOOL_KV / Encryption</div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    {fbAdminMeta?.kvBound ? 'KV Bound' : 'Server Runtime'}{' '}
                    {fbAdminMeta?.hasConfigEncryptionKey ? '· AES Key Set' : ''}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500">Active Key / Re-Auth</div>
                  <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                    {fbAdminMeta?.activeMaskedApiKey || '••••'}{' '}
                    {lang === 'bn' ? '· পাসওয়ার্ড সুরক্ষিত' : '· Password Protected'}
                  </div>
                </div>
              </div>

              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                {lang === 'bn'
                  ? 'অগ্রাধিকার ক্রম: ১) SCHOOL_KV Override → ২) Cloudflare FIREBASE_CONFIG_JSON → ৩) Setup Required। কোনো পরিবর্তন ভুল হলে নিচের Rollback তালিকা থেকে অথবা লগইন পর্দার Emergency Rollback দিয়ে আগের অবস্থায় ফিরতে পারবেন।'
                  : 'Precedence: 1) SCHOOL_KV override → 2) Cloudflare FIREBASE_CONFIG_JSON → 3) Setup Required. If a wrong config is ever saved, restore from Rollback History below or use Emergency Rollback on the Login modal.'}
              </p>
            </div>

            {/* Paste Firebase Console Snippet */}
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-2.5">
              <label className="block font-medium text-slate-700 dark:text-slate-300">
                {lang === 'bn'
                  ? 'দ্রুত সেটআপ: Firebase Console থেকে পাওয়া Config কোড বা JSON পেস্ট করুন'
                  : 'Quick Import: Paste Firebase Web Config JSON / JS Snippet'}
              </label>
              <textarea
                rows={3}
                value={fbSnippet}
                onChange={(e) => setFbSnippet(e.target.value)}
                placeholder={'{\n  "apiKey": "...",\n  "authDomain": "...",\n  "projectId": "...",\n  "appId": "..."\n}'}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px]"
              />
              <button
                type="button"
                onClick={handleParseSnippet}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium hover:bg-white dark:hover:bg-slate-800"
              >
                {lang === 'bn' ? 'ফিল্ডগুলোতে বসান' : 'Parse Into Fields'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block mb-1 font-medium font-mono">projectId</label>
                <input
                  required
                  value={fbForm.projectId}
                  onChange={(e) => setFbForm({ ...fbForm, projectId: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium font-mono">firestoreDatabaseId</label>
                <input
                  value={fbForm.firestoreDatabaseId}
                  onChange={(e) => setFbForm({ ...fbForm, firestoreDatabaseId: e.target.value })}
                  placeholder="(default)"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium font-mono">apiKey</label>
                <input
                  required
                  value={fbForm.apiKey}
                  onChange={(e) => setFbForm({ ...fbForm, apiKey: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium font-mono">authDomain</label>
                <input
                  required
                  value={fbForm.authDomain}
                  onChange={(e) => setFbForm({ ...fbForm, authDomain: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium font-mono">appId</label>
                <input
                  required
                  value={fbForm.appId}
                  onChange={(e) => setFbForm({ ...fbForm, appId: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium font-mono">storageBucket</label>
                <input
                  value={fbForm.storageBucket || ''}
                  onChange={(e) => setFbForm({ ...fbForm, storageBucket: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium font-mono">messagingSenderId</label>
                <input
                  value={fbForm.messagingSenderId || ''}
                  onChange={(e) => setFbForm({ ...fbForm, messagingSenderId: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium font-mono">measurementId</label>
                <input
                  value={fbForm.measurementId || ''}
                  onChange={(e) => setFbForm({ ...fbForm, measurementId: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
            </div>

            {fbTestResult && (
              <div
                className={`p-3 rounded-lg border flex items-center gap-2 ${
                  fbTestResult.ok
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                    : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                }`}
              >
                {fbTestResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                <span>{fbTestResult.message}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={fbTesting}
                onClick={handleTestFirebase}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${fbTesting ? 'animate-spin' : ''}`} />
                {lang === 'bn' ? 'সংযোগ পরীক্ষা করুন' : 'Test Connection'}
              </button>

              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                <Shield className="w-4 h-4" />
                {saving
                  ? '...'
                  : lang === 'bn'
                    ? 'পাসওয়ার্ড যাচাই করে Firebase পরিবর্তন করুন'
                    : 'Verify Password & Switch Firebase'}
              </button>

              {isCustomFirebaseConfig && activeFirebaseSource === 'ui_override' && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleResetFirebase}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-rose-300 text-rose-700 dark:text-rose-400 font-medium hover:bg-rose-50 dark:hover:bg-rose-950/40"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {lang === 'bn' ? 'ডিফল্ট Firebase ফিরিয়ে আনুন' : 'Reset to Default / Env Firebase'}
                </button>
              )}
            </div>
          </form>

          {/* Rollback Snapshots Section */}
          <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-950 dark:text-white flex items-center gap-2">
                  <RotateCcw className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  <span>
                    {lang === 'bn'
                      ? 'আগের Firebase কনফিগারেশন ব্যাকআপ ও Rollback'
                      : 'Previous Firebase Configurations (One-Click Rollback)'}
                  </span>
                </h3>
                <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                  {lang === 'bn'
                    ? 'ভুল কনফিগারেশন সংরক্ষিত হলে এখান থেকে আগের যেকোনো কনফিগারেশনে ফিরে যেতে পারবেন (পাসওয়ার্ড যাচাইসহ)।'
                    : 'Restore any previously active encrypted snapshot if a new configuration fails (Super Admin password required).'}
                </p>
              </div>
              <span className="font-mono text-[11px] text-slate-500">
                {fbHistory.length} {lang === 'bn' ? 'টি ব্যাকআপ' : 'snapshots'}
              </span>
            </div>

            {fbHistory.length === 0 ? (
              <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950/50 text-slate-500 text-center">
                {fbAdminLoading
                  ? lang === 'bn'
                    ? 'ব্যাকআপ তালিকা লোড হচ্ছে...'
                    : 'Loading configuration snapshots...'
                  : lang === 'bn'
                    ? 'এখনো কোনো পূর্ববর্তী কনফিগারেশন ব্যাকআপ তৈরি হয়নি। প্রথম পরিবর্তনের সময় স্বয়ংক্রিয়ভাবে ব্যাকআপ সংরক্ষিত হবে।'
                    : 'No previous snapshots recorded yet. A backup is saved automatically before every Firebase change.'}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                {fbHistory.map((snap, idx) => (
                  <div
                    key={snap.id}
                    className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-slate-900 dark:text-white">
                          {snap.projectId}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">
                          DB: {snap.firestoreDatabaseId || '(default)'}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          Key: {snap.apiKeyMasked}
                        </span>
                        {idx === 0 && (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                            {lang === 'bn' ? 'সর্বশেষ' : 'Latest'}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {snap.reason} · {snap.savedBy || 'Super Admin'} ·{' '}
                        {snap.savedAt ? new Date(snap.savedAt).toLocaleString() : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleRollbackFirebase(snap)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 font-medium shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{lang === 'bn' ? 'Rollback করুন' : 'Rollback'}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Server-side Persistent Configuration Audit Log */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden text-xs">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-950 dark:text-white flex items-center gap-2">
                  <Activity className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  <span>
                    {lang === 'bn'
                      ? 'Firebase ও কনফিগারেশন পরিবর্তনের অডিট লগ'
                      : 'Configuration Change & Security Audit Log'}
                  </span>
                </h3>
                <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                  {lang === 'bn'
                    ? 'Firebase প্রজেক্ট পরিবর্তন হলেও এই সার্ভার অডিট লগ এনক্রিপ্টেড অবস্থায় সংরক্ষিত থাকে।'
                    : 'Encrypted server-side log persisted across Firebase project switches and failed password re-verifications.'}
                </p>
              </div>
              <span className="font-mono text-[11px] text-slate-500">
                {serverConfigAuditLogs.length} {lang === 'bn' ? 'টি রেকর্ড' : 'entries'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left">
                <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Time</th>
                    <th className="py-2.5 px-4 font-medium">Action</th>
                    <th className="py-2.5 px-4 font-medium">Summary</th>
                    <th className="py-2.5 px-4 font-medium">Actor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {serverConfigAuditLogs.map((entry) => {
                    const isAlert =
                      entry.action.includes('FAILED') || entry.action.includes('REJECTED');
                    return (
                      <tr key={entry.id}>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                          {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : '—'}
                        </td>
                        <td
                          className={`py-2.5 px-4 font-mono font-semibold whitespace-nowrap ${
                            isAlert
                              ? 'text-rose-700 dark:text-rose-400'
                              : 'text-emerald-800 dark:text-emerald-400'
                          }`}
                        >
                          {entry.action}
                        </td>
                        <td className="py-2.5 px-4">{entry.summary}</td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                          {entry.actorEmail || entry.actorUid || 'System'}
                        </td>
                      </tr>
                    );
                  })}
                  {serverConfigAuditLogs.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-500">
                        {fbAdminLoading
                          ? lang === 'bn'
                            ? 'অডিট লগ লোড হচ্ছে...'
                            : 'Loading configuration audit logs...'
                          : lang === 'bn'
                            ? 'এখনো কোনো কনফিগারেশন পরিবর্তনের অডিট লগ নেই।'
                            : 'No configuration audit logs recorded yet.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'whatsapp' && (() => {
        const sortedQueue = [...notifications].sort(
          (a, b) => getQueueTimestampMs(b.createdAt) - getQueueTimestampMs(a.createdAt)
        );
        const waCount = sortedQueue.filter((n) => getQueueChannels(n).waActive).length;
        const msCount = sortedQueue.filter((n) => getQueueChannels(n).msActive).length;
        const puCount = sortedQueue.filter((n) => getQueueChannels(n).puActive).length;

        const filteredQueue = sortedQueue.filter((n) => {
          const ch = getQueueChannels(n);
          if (queueChannelFilter === 'whatsapp' && !ch.waActive) return false;
          if (queueChannelFilter === 'messenger' && !ch.msActive) return false;
          if (queueChannelFilter === 'push' && !ch.puActive) return false;

          if (queueStatusFilter !== 'all') {
            if (queueStatusFilter === 'Sent') {
              const anySent =
                n.status === 'Sent' ||
                n.status === 'Delivered' ||
                n.messengerStatus === 'Sent' ||
                n.pushStatus === 'Sent';
              if (!anySent) return false;
            } else if (queueStatusFilter === 'Pending') {
              const anyPending =
                n.status === 'Pending' ||
                n.messengerStatus === 'Pending' ||
                n.pushStatus === 'Pending';
              if (!anyPending) return false;
            } else if (queueStatusFilter === 'Failed') {
              const anyFailed =
                n.status === 'Failed' ||
                n.messengerStatus === 'Failed' ||
                n.pushStatus === 'Failed';
              if (!anyFailed) return false;
            }
          }
          return true;
        });

        const badgeColor = (st: string) =>
          st === 'Sent' || st === 'Delivered'
            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
            : st === 'Failed'
              ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
              : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800';

        return (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto text-xs">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-950 dark:text-white tracking-wide">
                    MASSEGE QUEUE
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'bn'
                      ? 'সক্রিয় (ON) WhatsApp, Facebook Messenger এবং Push Notification-এর সকল মেসেজ এখানে Queue হিসেবে সংরক্ষিত থাকে।'
                      : 'All messages dispatched across enabled (ON) WhatsApp, Facebook Messenger, and Push Notification channels.'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSubTab('general')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 font-medium"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    {lang === 'bn' ? 'মেসেজ নমুনা সম্পাদনা করুন' : 'Edit Message Templates'}
                  </button>

                  {isAdmin && notifications.length > 0 && (
                    <div className="flex items-center gap-2">
                      {!confirmClearWhatsapp ? (
                        <button
                          type="button"
                          onClick={() => setConfirmClearWhatsapp(true)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 font-medium"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {lang === 'bn' ? 'সকল Queue মুছুন' : 'Clear All Queue'}
                        </button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="text-rose-600 font-medium">
                            {lang === 'bn' ? 'নিশ্চিত করুন?' : 'Confirm clear?'}
                          </span>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void handleClearAllNotifications()}
                            className="px-2.5 py-1 rounded-md bg-rose-700 text-white font-medium"
                          >
                            {lang === 'bn' ? 'হ্যাঁ, মুছুন' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmClearWhatsapp(false)}
                            className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700"
                          >
                            {t('cancel')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['all', lang === 'bn' ? `সকল (${sortedQueue.length})` : `All (${sortedQueue.length})`],
                      [
                        'whatsapp',
                        `WhatsApp: ${form.whatsappEnabled ? 'ON' : 'OFF'} (${waCount})`,
                      ],
                      [
                        'messenger',
                        `Facebook Messenger: ${form.messengerEnabled ? 'ON' : 'OFF'} (${msCount})`,
                      ],
                      [
                        'push',
                        `Push Notification: ${form.pushEnabled ? 'ON' : 'OFF'} (${puCount})`,
                      ],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setQueueChannelFilter(k)}
                      className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition ${
                        queueChannelFilter === k
                          ? 'bg-emerald-900 text-white border-emerald-900'
                          : 'bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-slate-500">
                    WA API: <strong>{serverCapabilities.whatsappReady ? 'Connected' : 'Pending'}</strong>
                    {' · '}Messenger: <strong>{serverCapabilities.messengerReady ? 'Connected' : 'Pending'}</strong>
                    {' · '}Push: <strong>{serverCapabilities.pushReady ? 'Ready' : 'Active'}</strong>
                  </span>
                  <select
                    value={queueStatusFilter}
                    onChange={(e) =>
                      setQueueStatusFilter(e.target.value as 'all' | 'Sent' | 'Pending' | 'Failed')
                    }
                    className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                  >
                    <option value="all">{lang === 'bn' ? 'সব স্ট্যাটাস' : 'All Status'}</option>
                    <option value="Sent">Sent / Delivered</option>
                    <option value="Pending">Pending</option>
                    <option value="Failed">Failed</option>
                  </select>
                </div>
              </div>
            </div>

            <table className="w-full min-w-[820px] text-left">
              <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-medium">Recipient</th>
                  <th className="py-3 px-4 font-medium">Channels</th>
                  <th className="py-3 px-4 font-medium">Template &amp; Message</th>
                  <th className="py-3 px-4 font-medium">Channel Delivery Status</th>
                  <th className="py-3 px-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredQueue.map((n) => {
                  const phoneValid = isValidWhatsappPhone(n.recipientPhone);
                  const { waActive, msActive, puActive } = getQueueChannels(n);
                  const msStat = n.messengerStatus && n.messengerStatus !== 'None' ? n.messengerStatus : msActive ? 'Pending' : 'None';
                  const puStat = n.pushStatus && n.pushStatus !== 'None' ? n.pushStatus : puActive ? 'Pending' : 'None';
                  const createdMs = getQueueTimestampMs(n.createdAt);
                  const timeStr = createdMs
                    ? new Date(createdMs).toLocaleString(lang === 'bn' ? 'bn-BD' : 'en-GB', {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : '';

                  return (
                    <tr key={n.id}>
                      <td className="py-3 px-4 align-top">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">{n.recipientName}</p>
                        {n.recipientPhone || waActive ? (
                          <p
                            className={`font-mono ${
                              phoneValid
                                ? 'text-slate-500'
                                : waActive
                                  ? 'text-rose-600 dark:text-rose-400 font-semibold'
                                  : 'text-slate-400'
                            }`}
                          >
                            {n.recipientPhone || '-'}
                            {!phoneValid && waActive && (
                              <span className="ml-1.5 text-[10px]">
                                ({lang === 'bn' ? 'অসম্পূর্ণ নম্বর' : 'Incomplete'})
                              </span>
                            )}
                          </p>
                        ) : (
                          <p className="text-[11px] text-slate-400">
                            {msActive && puActive
                              ? 'Messenger + Push'
                              : msActive
                                ? 'Facebook Messenger'
                                : 'Push Notification'}
                          </p>
                        )}
                        {timeStr && <p className="text-[10px] text-slate-400 mt-0.5">{timeStr}</p>}
                      </td>

                      <td className="py-3 px-4 align-top">
                        <div className="flex flex-col gap-1 items-start">
                          {waActive && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[10px] font-semibold">
                              <MessageCircle className="w-3 h-3" />
                              WhatsApp
                            </span>
                          )}
                          {msActive && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-[10px] font-semibold">
                              <MessageSquare className="w-3 h-3" />
                              Messenger
                            </span>
                          )}
                          {puActive && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-50 dark:bg-violet-950/60 text-violet-800 dark:text-violet-300 border border-violet-200 dark:border-violet-800 text-[10px] font-semibold">
                              <Bell className="w-3 h-3" />
                              Push
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4 max-w-md align-top">
                        <span className="inline-block mb-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                          {n.templateType}
                        </span>
                        <p className="text-slate-800 dark:text-slate-200">
                          {lang === 'bn' ? n.messageBn : n.messageEn}
                        </p>
                        {n.errorReason && (
                          <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                            {n.errorReason}
                          </p>
                        )}
                      </td>

                      <td className="py-3 px-4 align-top">
                        <div className="flex flex-col gap-1.5 items-start">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {waActive && (
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-semibold ${badgeColor(n.status)}`}
                              >
                                WA: {n.status}
                              </span>
                            )}
                            {msActive && (
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-semibold ${badgeColor(msStat)}`}
                              >
                                Messenger: {msStat}
                              </span>
                            )}
                            {puActive && (
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-semibold ${badgeColor(puStat)}`}
                              >
                                Push: {puStat}
                              </span>
                            )}
                          </div>
                          {(waActive || phoneValid) && (
                            <button
                              type="button"
                              onClick={() => openWaCompose(n)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-700 text-white hover:bg-emerald-600 text-[11px] font-medium whitespace-nowrap"
                            >
                              <MessageCircle className="w-3 h-3" />
                              <span>WhatsApp</span>
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4 text-right align-top">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={retryingQueueId === n.id}
                            onClick={() => void handleRetryNotification(n)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${retryingQueueId === n.id ? 'animate-spin' : ''}`} />
                            Retry
                          </button>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteNotification(n)}
                              title={t('delete')}
                              className="p-1.5 rounded-md hover:bg-rose-50 text-rose-600"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredQueue.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-500">
                      {lang === 'bn'
                        ? 'MASSEGE QUEUE-তে কোনো মেসেজ নেই।'
                        : 'No messages in MASSEGE QUEUE yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        );
      })()}

      {subTab === 'messenger' && canManageSettings && (() => {
        const callbackUrl =
          messengerApiStatus?.callbackUrl ||
          (typeof window !== 'undefined'
            ? `${window.location.origin}/api/webhooks/messenger`
            : '/api/webhooks/messenger');

        const apiConnected = Boolean(
          messengerApiStatus?.apiConnected ?? serverCapabilities.messengerReady
        );
        const resolvedPageId =
          messengerApiStatus?.pageId || messengerSettings?.pageId || 'Not set';
        const resolvedPageName =
          messengerApiStatus?.pageName ||
          messengerSettings?.pageName ||
          form.messengerPageUsername ||
          form.nameEn;
        const webhookVerified = Boolean(
          messengerApiStatus?.webhookVerified ?? messengerSettings?.webhookVerified
        );
        const lastWebhookAt =
          messengerApiStatus?.lastWebhookEventAt || messengerSettings?.lastWebhookEventAt || '';
        const lastSuccessAt =
          messengerApiStatus?.lastSuccessfulSendAt || messengerSettings?.lastSuccessfulSendAt || '';
        const lastErrorText =
          messengerApiStatus?.lastError || messengerSettings?.lastError || '';

        // Merge Firestore & server mappings by PSID
        const mergedMap = new Map<string, GuardianMessengerRecord>();
        [...serverMessengerMappings, ...guardianMessengerRecords].forEach((m) => {
          if (!m.psid) return;
          const prev = mergedMap.get(m.psid);
          if (!prev) {
            mergedMap.set(m.psid, m);
          } else {
            const stuSet = new Set([...(prev.studentIds || []), ...(m.studentIds || [])].filter(Boolean));
            const nameSet = new Set([...(prev.studentNames || []), ...(m.studentNames || [])].filter(Boolean));
            mergedMap.set(m.psid, {
              ...prev,
              ...m,
              studentIds: Array.from(stuSet),
              studentNames: Array.from(nameSet),
            });
          }
        });
        const allMappings = Array.from(mergedMap.values()).sort((a, b) =>
          String(b.lastInteractionAt || '').localeCompare(String(a.lastInteractionAt || ''))
        );

        // Merge Firestore & server logs by id
        const mergedLogMap = new Map<string, MessengerLogItem>();
        [...serverMessengerLogs, ...messengerLogs].forEach((l) => {
          if (!l.id) return;
          if (!mergedLogMap.has(l.id)) mergedLogMap.set(l.id, l);
        });
        const allLogs = Array.from(mergedLogMap.values()).sort(
          (a, b) => getQueueTimestampMs(b.createdAt) - getQueueTimestampMs(a.createdAt)
        );

        const filteredLogs = allLogs.filter((l) => {
          if (messengerHistoryFilter === 'inbound' && l.direction !== 'inbound') return false;
          if (
            messengerHistoryFilter !== 'all' &&
            messengerHistoryFilter !== 'inbound' &&
            l.status !== messengerHistoryFilter
          ) {
            return false;
          }
          if (messengerHistorySearch.trim()) {
            const q = messengerHistorySearch.trim().toLowerCase();
            const hay = `${l.studentName || ''} ${l.studentCode || ''} ${l.guardianName || ''} ${l.psid || ''} ${l.moduleType || ''} ${l.subject || ''} ${l.messageText || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        const logStatusClass = (st: string, dir?: string) => {
          if (dir === 'inbound') {
            return 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800';
          }
          if (st === 'Sent') {
            return 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
          }
          if (st === 'Failed') {
            return 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800';
          }
          if (st === 'Skipped') {
            return 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700';
          }
          return 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800';
        };

        const handleTestConn = async () => {
          setMessengerConnBusy(true);
          setMessengerConnResult(null);
          const res = await testMessengerApiConnection(portalToken);
          setMessengerConnResult({
            ok: Boolean(res.ok && res.connected),
            text:
              res.ok && res.connected
                ? lang === 'bn'
                  ? `সংযোগ সফল! Page: ${res.pageName || 'Connected'} (ID: ${res.pageId || '-'})`
                  : `Connected successfully to Page: ${res.pageName || 'Facebook Page'} (ID: ${res.pageId || '-'})`
                : res.error ||
                  (lang === 'bn'
                    ? 'Meta Graph API সংযোগ ব্যর্থ হয়েছে। PAGE_ACCESS_TOKEN পরীক্ষা করুন।'
                    : 'Meta Graph API connection failed. Verify PAGE_ACCESS_TOKEN.'),
          });
          setMessengerConnBusy(false);
          void loadMessengerDashboard();
        };

        const handleCheckWebhookEndpoint = async () => {
          setWebhookCheckBusy(true);
          setWebhookCheckMsg(null);
          try {
            const bearer = await getActiveBearerToken(portalToken);
            const r = await fetch('/api/messenger/webhook-check', {
              headers: bearer ? { Authorization: `Bearer ${bearer}` } : undefined,
            });
            if (r.ok) {
              const j = (await r.json()) as {
                ok?: boolean;
                verifyTokenConfigured?: boolean;
                appSecretConfigured?: boolean;
              };
              setWebhookCheckMsg({
                ok: Boolean(j.ok),
                text: lang === 'bn'
                  ? `Webhook Endpoint সক্রিয় আছে। Verify Token: ${j.verifyTokenConfigured ? 'Configured' : 'Missing'}, App Secret HMAC: ${j.appSecretConfigured ? 'Configured' : 'Optional'}`
                  : `Webhook Endpoint live. Verify Token: ${j.verifyTokenConfigured ? 'Configured' : 'Missing'}, App Secret HMAC: ${j.appSecretConfigured ? 'Configured' : 'Optional'}`,
              });
            } else {
              // Fallback probe directly on GET /api/webhooks/messenger (expect 403/400 JSON rather than HTML 404)
              const probe = await fetch('/api/webhooks/messenger?hub.mode=subscribe&hub.verify_token=__probe__&hub.challenge=1');
              const ctype = probe.headers.get('content-type') || '';
              if (!ctype.includes('text/html') && (probe.status === 403 || probe.status === 400)) {
                setWebhookCheckMsg({
                  ok: true,
                  text:
                    lang === 'bn'
                      ? 'Webhook রুট সঠিকভাবে রেসপন্স করছে (404 HTML নয়)।'
                      : 'Webhook route responds cleanly (non-HTML verification endpoint live).',
                });
              } else {
                setWebhookCheckMsg({
                  ok: false,
                  text: lang === 'bn'
                    ? `Webhook চেক ব্যর্থ (HTTP ${probe.status})`
                    : `Webhook probe returned HTTP ${probe.status}`,
                });
              }
            }
          } catch (err) {
            setWebhookCheckMsg({
              ok: false,
              text: err instanceof Error ? err.message : 'Webhook check failed',
            });
          } finally {
            setWebhookCheckBusy(false);
          }
        };

        const handleSendTestMsg = async (e: React.FormEvent) => {
          e.preventDefault();
          const cleanPsid = messengerTestPsid.trim();
          if (!/^\d{6,40}$/.test(cleanPsid)) {
            setMessengerTestResult({
              ok: false,
              text:
                lang === 'bn'
                  ? 'অনুগ্রহ করে সঠিক সংখ্যাসূচক Facebook PSID দিন (ফোন নম্বর নয়)।'
                  : 'Enter a valid numeric Facebook PSID (not a phone number).',
            });
            return;
          }
          setMessengerTestSending(true);
          setMessengerTestResult(null);
          const matchedMap = allMappings.find((m) => m.psid === cleanPsid);
          const res = await sendMessengerApiTestMessage({
            portalToken,
            psid: cleanPsid,
            messageText: messengerTestText.trim(),
            studentId: matchedMap?.studentIds?.[0],
            studentName: matchedMap?.studentNames?.[0],
            tag: messengerTestTag.trim() || undefined,
            bypassPolicy: true,
          });
          setMessengerTestResult({
            ok: Boolean(res.ok),
            text: res.ok
              ? lang === 'bn'
                ? `টেস্ট মেসেজ পাঠানো হয়েছে! Message ID: ${res.fbMessageId || 'Sent'}`
                : `Test message sent! FB Message ID: ${res.fbMessageId || 'Sent'}`
              : `${res.errorCode ? `[Meta ${res.errorCode}] ` : ''}${res.errorMessage || 'Send failed'}`,
          });
          setMessengerTestSending(false);
          void loadMessengerDashboard();
        };

        const handleSaveManualMapping = async (e: React.FormEvent) => {
          e.preventDefault();
          const cleanPsid = linkPsid.trim();
          if (!/^\d{6,40}$/.test(cleanPsid)) {
            setLinkFeedback({
              ok: false,
              text: lang === 'bn' ? 'সঠিক numeric PSID লিখুন।' : 'Valid numeric PSID is required.',
            });
            return;
          }
          const stu = students.find((s) => s.id === linkStudentId);
          if (!stu) {
            setLinkFeedback({
              ok: false,
              text: lang === 'bn' ? 'একজন শিক্ষার্থী নির্বাচন করুন।' : 'Please select a student.',
            });
            return;
          }
          setLinkBusy(true);
          setLinkFeedback(null);
          const existing = allMappings.find((m) => m.psid === cleanPsid);
          const nextIds = Array.from(new Set([...(existing?.studentIds || []), stu.id]));
          const nextNames = Array.from(
            new Set([
              ...(existing?.studentNames || []),
              `${stu.studentCode} ${stu.nameBn || stu.nameEn}`,
            ])
          );
          const res = await linkGuardianMessengerMapping({
            portalToken,
            psid: cleanPsid,
            guardianName: linkGuardianName.trim() || existing?.guardianName || stu.guardianName || '',
            studentIds: nextIds,
            studentNames: nextNames,
            consent: linkConsent,
            status: 'active',
          });
          setLinkFeedback({
            ok: Boolean(res.ok),
            text: res.ok
              ? lang === 'bn'
                ? `${stu.nameBn || stu.nameEn}-এর সাথে PSID (${cleanPsid}) যুক্ত হয়েছে।`
                : `Linked PSID ${cleanPsid} to ${stu.nameEn || stu.nameBn}.`
              : res.error || 'Failed to save mapping.',
          });
          if (res.ok) {
            setLinkStudentId('');
            void onPortalSyncSuccess?.();
            void loadMessengerDashboard();
          }
          setLinkBusy(false);
        };

        const handleToggleMappingStatus = async (m: GuardianMessengerRecord) => {
          const nextStatus: 'active' | 'disconnected' =
            m.status === 'active' ? 'disconnected' : 'active';
          const res = await linkGuardianMessengerMapping({
            portalToken,
            psid: m.psid,
            guardianName: m.guardianName || '',
            studentIds: m.studentIds || [],
            studentNames: m.studentNames || [],
            consent: nextStatus === 'active',
            status: nextStatus,
          });
          if (res.ok) {
            void loadMessengerDashboard();
          }
        };

        const formatIsoOrTs = (val: unknown): string => {
          const ms = getQueueTimestampMs(val);
          if (!ms) return '-';
          return new Date(ms).toLocaleString(lang === 'bn' ? 'bn-BD' : 'en-GB', {
            year: 'numeric',
            month: 'short',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          });
        };

        const isWithin24h = (iso?: string): boolean => {
          if (!iso) return false;
          const tMs = Date.parse(iso);
          if (Number.isNaN(tMs)) return false;
          return Date.now() - tMs <= 24 * 60 * 60 * 1000;
        };

        return (
          <div className="space-y-6 text-xs">
            {/* Section 1: Facebook Messenger Settings */}
            <div className="p-5 sm:p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
                <div className="space-y-1">
                  <h2 className="text-base font-bold text-slate-950 dark:text-white flex items-center gap-2">
                    <MessageSquare className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span>
                      {lang === 'bn'
                        ? 'Facebook Messenger Settings (Meta Page API & Webhook)'
                        : 'Facebook Messenger Settings (Meta Page API & Webhook)'}
                    </span>
                  </h2>
                  <p className="text-slate-500 dark:text-slate-400">
                    {lang === 'bn'
                      ? 'Cloudflare Pages Functions + Meta Graph API সংযোগ, Webhook ভেরিফিকেশন, ২৪ ঘণ্টার নীতি ও অভিভাবক PSID ম্যাপিং।'
                      : 'Cloudflare Pages Functions + Meta Graph API connection, webhook verification, 24h messaging policy, and guardian PSID mapping.'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={messengerApiLoading}
                    onClick={() => void loadMessengerDashboard()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${messengerApiLoading ? 'animate-spin' : ''}`} />
                    <span>{lang === 'bn' ? 'রিফ্রেশ' : 'Refresh'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={messengerConnBusy}
                    onClick={() => void handleTestConn()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-600 text-white font-semibold disabled:opacity-50"
                  >
                    <Activity className="w-3.5 h-3.5" />
                    <span>
                      {messengerConnBusy
                        ? '...'
                        : lang === 'bn'
                          ? 'Test Connection'
                          : 'Test Connection'}
                    </span>
                  </button>

                  {canManageSystem && (
                    <button
                      type="button"
                      onClick={() => setSubTab('integrations')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 font-medium"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>{lang === 'bn' ? 'API Token সেটআপ' : 'API Secrets'}</span>
                    </button>
                  )}
                </div>
              </div>

              {messengerConnResult && (
                <div
                  className={`p-3 rounded-lg border flex items-center gap-2 ${
                    messengerConnResult.ok
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                      : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                  }`}
                >
                  {messengerConnResult.ok ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0" />
                  )}
                  <span>{messengerConnResult.text}</span>
                </div>
              )}

              {/* Status Overview Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-slate-500 font-medium">API Connection Status</span>
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${
                        apiConnected
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                      }`}
                    >
                      {apiConnected ? 'Connected' : 'Pending Token'}
                    </span>
                  </div>
                  <p className="font-bold text-slate-950 dark:text-white truncate">
                    {resolvedPageName}
                  </p>
                  <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                    Page ID: {resolvedPageId}
                  </p>
                </div>

                <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-slate-500 font-medium">Webhook Status</span>
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${
                        webhookVerified
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {webhookVerified ? 'Verified' : 'Ready to Verify'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-700 dark:text-slate-300 tabular-nums">
                    Last Event: {lastWebhookAt ? formatIsoOrTs(lastWebhookAt) : 'None yet'}
                  </p>
                  <button
                    type="button"
                    disabled={webhookCheckBusy}
                    onClick={() => void handleCheckWebhookEndpoint()}
                    className="inline-flex items-center gap-1 text-[11px] text-blue-700 dark:text-blue-400 hover:underline font-medium"
                  >
                    <Webhook className="w-3 h-3" />
                    <span>{webhookCheckBusy ? 'Checking...' : 'Check Webhook Endpoint'}</span>
                  </button>
                </div>

                <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-1.5">
                  <span className="text-[11px] text-slate-500 font-medium block">
                    Server Environment Flags
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <span
                      className={`px-1.5 py-0.5 rounded-md border text-[10px] font-mono ${
                        messengerApiStatus?.hasVerifyToken ?? true
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-rose-50 text-rose-700 border-rose-200'
                      }`}
                    >
                      VERIFY_TOKEN
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded-md border text-[10px] font-mono ${
                        messengerApiStatus?.hasPageAccessToken ?? apiConnected
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                      }`}
                    >
                      PAGE_TOKEN
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded-md border text-[10px] font-mono ${
                        messengerApiStatus?.hasAppSecret
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      APP_SECRET
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded-md border text-[10px] font-mono ${
                        messengerApiStatus?.hasServiceAccount
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      FIREBASE_SA
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 tabular-nums">
                    Connected Guardians: <strong>{allMappings.filter((m) => m.status === 'active').length}</strong>
                  </p>
                </div>

                <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-1.5">
                  <span className="text-[11px] text-slate-500 font-medium block">
                    Delivery Diagnostics
                  </span>
                  <p className="text-[11px] text-slate-700 dark:text-slate-300 tabular-nums">
                    Last Send: {lastSuccessAt ? formatIsoOrTs(lastSuccessAt) : 'Not sent yet'}
                  </p>
                  <p className="text-[11px] text-rose-600 dark:text-rose-400 line-clamp-2">
                    {lastErrorText ? `Error: ${lastErrorText}` : 'No active Messenger API error'}
                  </p>
                </div>
              </div>

              {webhookCheckMsg && (
                <div
                  className={`p-3 rounded-lg border flex items-center gap-2 ${
                    webhookCheckMsg.ok
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                      : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                  }`}
                >
                  <Webhook className="w-4 h-4 shrink-0" />
                  <span>{webhookCheckMsg.text}</span>
                </div>
              )}

              {/* Callback URL Bar */}
              <div className="p-3.5 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <p className="font-semibold text-slate-900 dark:text-white">
                    Meta Webhook Callback URL (Subscribed Fields: messages, messaging_postbacks, messaging_optins, message_deliveries)
                  </p>
                  <p className="font-mono text-[11px] text-blue-800 dark:text-blue-300 truncate">
                    {callbackUrl}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined' && navigator.clipboard) {
                      void navigator.clipboard.writeText(callbackUrl);
                      setWebhookCopied(true);
                      setTimeout(() => setWebhookCopied(false), 2000);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300 font-medium hover:bg-blue-50"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{webhookCopied ? 'Copied!' : 'Copy Callback URL'}</span>
                </button>
              </div>

              {/* Policy, Module Toggles & Test Message Grid */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2">
                {/* Left: Messenger Policy & Module Settings */}
                <form
                  onSubmit={handleSaveSettings}
                  className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-slate-900 dark:text-white">
                      {lang === 'bn'
                        ? 'Messenger চ্যানেল ও ২৪ ঘণ্টার নীতি'
                        : 'Messenger Channel & 24-Hour Window Policy'}
                    </h3>
                    <button
                      type="button"
                      onClick={() =>
                        setForm((prev) => ({ ...prev, messengerEnabled: !prev.messengerEnabled }))
                      }
                      className={`px-3 py-1 rounded-md text-xs font-bold border ${
                        form.messengerEnabled
                          ? 'bg-blue-700 text-white border-blue-700'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      Messenger: {form.messengerEnabled ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  <div>
                    <label className="block mb-1 font-medium">
                      Facebook Page Username / m.me Link
                    </label>
                    <input
                      value={form.messengerPageUsername || ''}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, messengerPageUsername: e.target.value }))
                      }
                      placeholder="e.g. bmarhschool1"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                    />
                  </div>

                  <div className="space-y-2.5 pt-1">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.messengerEnforce24hWindow ?? true}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            messengerEnforce24hWindow: e.target.checked,
                          }))
                        }
                        className="mt-0.5"
                      />
                      <span>
                        <strong className="block text-slate-900 dark:text-white">
                          {lang === 'bn'
                            ? '২৪ ঘণ্টার Standard Window যাচাই করুন (সুপারিশকৃত)'
                            : 'Enforce 24-Hour Standard Messaging Window (Recommended)'}
                        </strong>
                        <span className="text-[11px] text-slate-500">
                          {lang === 'bn'
                            ? 'অভিভাবকের শেষ মেসেজের ২৪ ঘণ্টার মধ্যে RESPONSE টাইপে পাঠাবে, সময় পেরিয়ে গেলে স্কিপ বা অনুমোদিত Tag ব্যবহার করবে।'
                            : 'Sends RESPONSE within 24h of guardian interaction; skips or uses approved Tag if expired.'}
                        </span>
                      </span>
                    </label>

                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(form.messengerAllowTagFallback)}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            messengerAllowTagFallback: e.target.checked,
                          }))
                        }
                        className="mt-0.5"
                      />
                      <span>
                        <strong className="block text-slate-900 dark:text-white">
                          {lang === 'bn'
                            ? '২৪ ঘণ্টা পেরিয়ে গেলে Meta Message Tag Fallback চালু রাখুন'
                            : 'Allow Approved Meta MESSAGE_TAG Fallback After 24h'}
                        </strong>
                        <span className="text-[11px] text-slate-500">
                          {lang === 'bn'
                            ? 'Meta-অনুমোদিত ট্যাগ যেমন CONFIRMED_EVENT_UPDATE / ACCOUNT_UPDATE দিয়ে ২৪ ঘণ্টার বাইরেও পাঠাবে।'
                            : 'Only enable if your Meta App has approved Human Agent / Event Update tags.'}
                        </span>
                      </span>
                    </label>

                    {form.messengerAllowTagFallback && (
                      <div>
                        <label className="block mb-1 font-medium text-[11px]">
                          Default Meta Message Tag
                        </label>
                        <select
                          value={form.messengerDefaultTag || 'CONFIRMED_EVENT_UPDATE'}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, messengerDefaultTag: e.target.value }))
                          }
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                        >
                          <option value="CONFIRMED_EVENT_UPDATE">CONFIRMED_EVENT_UPDATE</option>
                          <option value="ACCOUNT_UPDATE">ACCOUNT_UPDATE</option>
                          <option value="POST_PURCHASE_UPDATE">POST_PURCHASE_UPDATE</option>
                          <option value="HUMAN_AGENT">HUMAN_AGENT</option>
                        </select>
                      </div>
                    )}
                  </div>

                  {/* Module-wise On/Off Grid */}
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {lang === 'bn'
                          ? 'স্কুল মডিউল ভিত্তিক অটো-নোটিফিকেশন সুইচ'
                          : 'Module Notification Toggles'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSubTab('general')}
                        className="text-[11px] text-blue-700 dark:text-blue-400 hover:underline"
                      >
                        {lang === 'bn' ? 'নমুনা লেখা সম্পাদনা →' : 'Edit Templates →'}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-1">
                      {WHATSAPP_TEMPLATE_META.map((meta) => {
                        const enabled = !form.whatsappTemplatesDisabled?.[meta.key];
                        return (
                          <button
                            key={meta.key}
                            type="button"
                            onClick={() =>
                              setForm((prev) => {
                                const nextDisabled = { ...(prev.whatsappTemplatesDisabled || {}) };
                                if (enabled) nextDisabled[meta.key] = true;
                                else delete nextDisabled[meta.key];
                                return { ...prev, whatsappTemplatesDisabled: nextDisabled };
                              })
                            }
                            className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-left transition ${
                              enabled
                                ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-slate-900 dark:text-slate-100'
                                : 'bg-slate-50 dark:bg-slate-950/30 border-slate-200 dark:border-slate-800 text-slate-400'
                            }`}
                          >
                            <span className="text-[11px] font-medium truncate">
                              {lang === 'bn' ? meta.labelBn : meta.labelEn}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold shrink-0 ${
                                enabled
                                  ? 'bg-emerald-700 text-white'
                                  : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              {enabled ? 'ON' : 'OFF'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>{saving ? '...' : lang === 'bn' ? 'Messenger সেটিংস সংরক্ষণ করুন' : 'Save Messenger Settings'}</span>
                  </button>
                </form>

                {/* Right: Test Message + Manual PSID Mapping */}
                <div className="space-y-4">
                  <form
                    onSubmit={handleSendTestMsg}
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3"
                  >
                    <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Send className="w-3.5 h-3.5 text-blue-600" />
                      <span>{lang === 'bn' ? 'টেস্ট Messenger মেসেজ পাঠান' : 'Send Test Messenger Message'}</span>
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block mb-1 font-medium text-[11px]">
                          Guardian PSID (Numeric)
                        </label>
                        <input
                          value={messengerTestPsid}
                          onChange={(e) => setMessengerTestPsid(e.target.value)}
                          placeholder="e.g. 2658491029384756"
                          className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block mb-1 font-medium text-[11px]">
                          Quick Pick Linked Guardian
                        </label>
                        <select
                          value=""
                          onChange={(e) => {
                            if (e.target.value) setMessengerTestPsid(e.target.value);
                          }}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          <option value="">-- Select PSID --</option>
                          {allMappings.map((m) => (
                            <option key={m.psid} value={m.psid}>
                              {(m.guardianName || m.studentNames?.[0] || 'Guardian')} ({m.psid})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block mb-1 font-medium text-[11px]">Test Message Text</label>
                      <textarea
                        rows={2}
                        value={messengerTestText}
                        onChange={(e) => setMessengerTestText(e.target.value)}
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        value={messengerTestTag}
                        onChange={(e) => setMessengerTestTag(e.target.value)}
                        placeholder="Optional Meta Tag (leave blank for RESPONSE)"
                        className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono text-[11px]"
                      />
                      <button
                        type="submit"
                        disabled={messengerTestSending}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-600 text-white font-semibold disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>{messengerTestSending ? 'Sending...' : 'Send Test Message'}</span>
                      </button>
                    </div>

                    {messengerTestResult && (
                      <div
                        className={`p-2.5 rounded-lg border text-[11px] ${
                          messengerTestResult.ok
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                            : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                        }`}
                      >
                        {messengerTestResult.text}
                      </div>
                    )}
                  </form>

                  {/* Link PSID to Student (Multi-student support) */}
                  <form
                    onSubmit={handleSaveManualMapping}
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3"
                  >
                    <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5 text-emerald-700" />
                      <span>
                        {lang === 'bn'
                          ? 'অভিভাবক PSID ↔ শিক্ষার্থী সংযোগ (Multi-Student)'
                          : 'Link Guardian PSID to Student (Multi-Student Supported)'}
                      </span>
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        value={linkPsid}
                        onChange={(e) => setLinkPsid(e.target.value)}
                        placeholder="Facebook Numeric PSID"
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono tabular-nums"
                      />
                      <input
                        value={linkGuardianName}
                        onChange={(e) => setLinkGuardianName(e.target.value)}
                        placeholder="Guardian Name (Optional)"
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={linkStudentId}
                        onChange={(e) => setLinkStudentId(e.target.value)}
                        className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        <option value="">-- Select Student to Link --</option>
                        {students.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.studentCode} — {s.nameBn || s.nameEn} ({s.className})
                          </option>
                        ))}
                      </select>
                      <label className="inline-flex items-center gap-1.5 text-[11px]">
                        <input
                          type="checkbox"
                          checked={linkConsent}
                          onChange={(e) => setLinkConsent(e.target.checked)}
                        />
                        <span>Consent</span>
                      </label>
                      <button
                        type="submit"
                        disabled={linkBusy}
                        className="px-3 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50"
                      >
                        {linkBusy ? '...' : lang === 'bn' ? 'সংযোগ দিন' : 'Link PSID'}
                      </button>
                    </div>

                    {linkFeedback && (
                      <p
                        className={`text-[11px] ${
                          linkFeedback.ok
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {linkFeedback.text}
                      </p>
                    )}
                  </form>
                </div>
              </div>

              {/* Connected Guardians Mapping Table */}
              {allMappings.length > 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
                  <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <span className="font-bold text-slate-800 dark:text-slate-200">
                      {lang === 'bn'
                        ? `সংযুক্ত অভিভাবক তালিকা (guardian_messenger: ${allMappings.length})`
                        : `Connected Guardian Mappings (${allMappings.length})`}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {lang === 'bn'
                        ? 'একই PSID-তে একাধিক সন্তান যুক্ত থাকতে পারে'
                        : 'Supports multiple students per guardian PSID'}
                    </span>
                  </div>
                  <table className="w-full min-w-[700px] text-left tabular-nums">
                    <thead className="bg-slate-50/70 dark:bg-slate-950/30 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2.5 px-3 font-medium">Guardian</th>
                        <th className="py-2.5 px-3 font-medium">PSID</th>
                        <th className="py-2.5 px-3 font-medium">Linked Students</th>
                        <th className="py-2.5 px-3 font-medium">24h Window</th>
                        <th className="py-2.5 px-3 font-medium">Status</th>
                        <th className="py-2.5 px-3 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {allMappings.map((m) => {
                        const winOk = isWithin24h(m.lastInteractionAt);
                        return (
                          <tr key={m.psid}>
                            <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">
                              {m.guardianName || '-'}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                              {m.psid}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="flex flex-wrap gap-1">
                                {(m.studentNames && m.studentNames.length > 0
                                  ? m.studentNames
                                  : m.studentIds || []
                                ).map((lbl, idx) => (
                                  <span
                                    key={`${m.psid}_${idx}`}
                                    className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[10px] font-medium"
                                  >
                                    {lbl}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${
                                  winOk
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                    : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                                }`}
                              >
                                {winOk ? 'Inside 24h' : 'Expired (>24h)'}
                              </span>
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${
                                  m.status === 'active'
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
                                }`}
                              >
                                {m.status}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => void handleToggleMappingStatus(m)}
                                className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px]"
                              >
                                {m.status === 'active' ? 'Disconnect' : 'Reactivate'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Section 2: Messenger Message History */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-950 dark:text-white flex items-center gap-2">
                    <CheckCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                    <span>
                      {lang === 'bn'
                        ? 'Messenger Message History (মেসেজ পাঠানোর পূর্ণ ইতিহাস)'
                        : 'Messenger Message History'}
                    </span>
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'bn'
                      ? 'প্রেরিত ও আগত সকল Facebook Messenger বার্তা, শিক্ষার্থী/অভিভাবক তথ্য, মডিউল এবং Meta API ত্রুটি বিবরণ।'
                      : 'All outbound and inbound Messenger dispatches with student/guardian details, module/subject, and Meta API errors.'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={messengerHistorySearch}
                      onChange={(e) => setMessengerHistorySearch(e.target.value)}
                      placeholder={lang === 'bn' ? 'নাম, ID, PSID খুঁজুন...' : 'Search student, PSID, module...'}
                      className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent text-xs w-52"
                    />
                  </div>
                  <select
                    value={messengerHistoryFilter}
                    onChange={(e) =>
                      setMessengerHistoryFilter(
                        e.target.value as 'all' | 'Sent' | 'Failed' | 'Pending' | 'inbound'
                      )
                    }
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  >
                    <option value="all">{lang === 'bn' ? 'সকল স্ট্যাটাস' : 'All Logs'} ({allLogs.length})</option>
                    <option value="Sent">Sent</option>
                    <option value="Failed">Failed</option>
                    <option value="Pending">Pending</option>
                    <option value="inbound">Inbound Replies</option>
                  </select>
                </div>
              </div>

              <table className="w-full min-w-[920px] text-left tabular-nums">
                <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-3 px-4 font-medium">Student Name &amp; ID</th>
                    <th className="py-3 px-4 font-medium">Guardian Name</th>
                    <th className="py-3 px-4 font-medium">Messenger PSID</th>
                    <th className="py-3 px-4 font-medium">Module / Subject</th>
                    <th className="py-3 px-4 font-medium">Date &amp; Time</th>
                    <th className="py-3 px-4 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium">Message / Meta API Error</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredLogs.map((log) => (
                    <tr key={log.id} className="align-top">
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">
                          {log.studentName || '-'}
                        </p>
                        {log.studentCode && (
                          <p className="font-mono text-[11px] text-slate-500">{log.studentCode}</p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                        {log.guardianName || '-'}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        {log.psid}
                      </td>
                      <td className="py-3 px-4">
                        <span className="inline-block px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium text-[11px]">
                          {log.moduleType || '-'}
                        </span>
                        {log.subject && log.subject !== log.moduleType && (
                          <p className="text-[11px] text-slate-500 mt-0.5">{log.subject}</p>
                        )}
                        {log.sentByName && (
                          <p className="text-[10px] text-slate-400 mt-0.5">
                            By: {log.sentByName}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-[11px] text-slate-500 whitespace-nowrap">
                        {formatIsoOrTs(log.createdAt)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-semibold ${logStatusClass(
                            log.status,
                            log.direction
                          )}`}
                        >
                          {log.direction === 'inbound' ? 'Inbound' : log.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 max-w-sm">
                        {log.messageText && (
                          <p className="text-slate-700 dark:text-slate-300 line-clamp-2">
                            {log.messageText}
                          </p>
                        )}
                        {log.errorMessage && (
                          <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                            {log.errorCode ? `[Meta ${log.errorCode}] ` : ''}
                            {log.errorMessage}
                          </p>
                        )}
                        {log.fbMessageId && !log.errorMessage && (
                          <p className="mt-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-400 truncate">
                            mid: {log.fbMessageId}
                          </p>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredLogs.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-500">
                        {lang === 'bn'
                          ? 'এখনও কোনো Facebook Messenger লগ পাওয়া যায়নি।'
                          : 'No Facebook Messenger logs recorded yet.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {subTab === 'roles' && (
        <div className="space-y-6">
          {/* Dynamic Role-Permission Matrix (Super/System Admin) */}
          {canManageSystem && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden text-xs">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Shield className="w-4 h-4 text-emerald-800 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                      {lang === 'bn'
                        ? 'ভূমিকা ভিত্তিক অনুমতি নিয়ন্ত্রণ (Role Permissions Matrix)'
                        : 'Dynamic Role Permissions Control (Super/System Admin)'}
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {lang === 'bn'
                        ? 'যেকোনো ভূমিকা (School Admin, Head Teacher, Teacher, Accountant, Receptionist, Student, Parent, Scanner Device)-এর জন্য নতুন কাজ যোগ বা বাতিল করুন।'
                        : 'Add or revoke module permissions dynamically for any school role.'}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setForm((prev) => ({ ...prev, rolePermissions: {} }));
                      void persistPermissionsMatrix(
                        {},
                        form.userPermissionOverrides || {},
                        lang === 'bn'
                          ? 'সব ভূমিকার অনুমতি ডিফল্টে ফিরিয়ে আনা হয়েছে।'
                          : 'Reset all roles to default permissions.'
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{lang === 'bn' ? 'ডিফল্ট ফিরিয়ে আনুন' : 'Reset Defaults'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void persistPermissionsMatrix(
                        form.rolePermissions || {},
                        form.userPermissionOverrides || {}
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-900 text-white hover:bg-emerald-800 font-medium disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saving ? '...' : lang === 'bn' ? 'অনুমতি সংরক্ষণ করুন' : 'Save Permissions'}</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[920px] text-left">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="py-2.5 px-3 font-semibold sticky left-0 bg-slate-50 dark:bg-slate-950/90 z-10 min-w-[210px]">
                        {lang === 'bn' ? 'কাজ / মডিউল অনুমতি' : 'Permission / Capability'}
                      </th>
                      {MANAGEABLE_ROLES.map((rm) => (
                        <th key={rm.role} className="py-2.5 px-2 text-center font-semibold min-w-[90px]" title={lang === 'bn' ? rm.summaryBn : rm.summaryEn}>
                          <span className="block text-[11px]">{lang === 'bn' ? rm.labelBn.split(' (')[0] : rm.labelEn}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {PERMISSION_CATALOG.map((perm) => (
                      <tr key={perm.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="py-2 px-3 sticky left-0 bg-white dark:bg-slate-900 z-10 border-r border-slate-100 dark:border-slate-800">
                          <p className="font-semibold text-slate-900 dark:text-slate-100">
                            {lang === 'bn' ? perm.labelBn : perm.labelEn}
                          </p>
                          <p className="text-[10px] text-slate-500">{lang === 'bn' ? perm.descBn : perm.descEn}</p>
                        </td>
                        {MANAGEABLE_ROLES.map((rm) => {
                          const isLockedSuperPerm = perm.key === 'system_settings';
                          const effectiveList = getRoleEffectivePermissions(rm.role, form);
                          const checked = !isLockedSuperPerm && effectiveList.includes(perm.key);
                          return (
                            <td key={rm.role} className="py-2 px-2 text-center">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={isLockedSuperPerm}
                                title={
                                  isLockedSuperPerm
                                    ? lang === 'bn'
                                      ? 'শুধুমাত্র Super Admin-এর জন্য সংরক্ষিত'
                                      : 'Reserved strictly for Super Admin'
                                    : undefined
                                }
                                aria-label={`${rm.role} - ${perm.key}`}
                                onChange={(e) => {
                                  if (isLockedSuperPerm) return;
                                  const current = new Set(getRoleEffectivePermissions(rm.role, form));
                                  if (e.target.checked) current.add(perm.key);
                                  else current.delete(perm.key);
                                  const updatedArr = Array.from(current);
                                  const defaultArr = getRoleDefaultPermissions(rm.role);
                                  const isSameAsDefault =
                                    updatedArr.length === defaultArr.length &&
                                    updatedArr.every((k) => defaultArr.includes(k));
                                  setForm((prev) => {
                                    const nextMap = { ...(prev.rolePermissions || {}) };
                                    if (isSameAsDefault) {
                                      delete nextMap[rm.role];
                                    } else {
                                      nextMap[rm.role] = updatedArr;
                                    }
                                    return { ...prev, rolePermissions: nextMap };
                                  });
                                }}
                                className="w-4 h-4 accent-emerald-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Portal User ID & Direct Firebase User Provisioning */}
          {(() => {
            const teacherProfiles = teachers.filter((tch) =>
              ['teacher', 'head_teacher', 'school_admin', 'super_admin'].includes(
                tch.roleType || 'teacher'
              )
            );
            const staffProfiles = teachers.filter((tch) =>
              ['staff', 'accountant', 'receptionist', 'scanner'].includes(tch.roleType || '')
            );

            // Merge live Firestore usersList with server-synced Auth users
            const mergedUserMap = new Map<string, UserAccount>();
            syncedUsers.forEach((su) => {
              if (su.uid) mergedUserMap.set(su.uid, su);
            });
            usersList.forEach((lu) => {
              if (!lu.uid) return;
              const prev = mergedUserMap.get(lu.uid);
              mergedUserMap.set(lu.uid, {
                ...prev,
                ...lu,
                isPrimarySuperAdmin: Boolean(lu.isPrimarySuperAdmin ?? prev?.isPrimarySuperAdmin),
                accountStatus: lu.accountStatus || prev?.accountStatus || 'active',
                emailVerified: lu.emailVerified ?? prev?.emailVerified,
                providerId: lu.providerId || prev?.providerId,
                lastLoginAt: lu.lastLoginAt || prev?.lastLoginAt,
              });
            });

            const allDirectoryUsers = Array.from(mergedUserMap.values()).sort((a, b) => {
              const aPrimary = a.isPrimarySuperAdmin ? 1 : 0;
              const bPrimary = b.isPrimarySuperAdmin ? 1 : 0;
              if (aPrimary !== bPrimary) return bPrimary - aPrimary;
              return (a.displayName || a.email || '').localeCompare(b.displayName || b.email || '');
            });

            const getUserAssignmentState = (u: UserAccount): 'pending' | 'assigned' | 'linked' => {
              if (isTargetPrimarySuperAdmin(u)) return 'linked';
              const hasLink = Boolean(
                u.linkedTeacherId ||
                  u.linkedStudentId ||
                  (Array.isArray(u.linkedStudentIds) && u.linkedStudentIds.length > 0)
              );
              if (hasLink) return 'linked';
              if (u.assignmentStatus === 'pending') return 'pending';
              if (u.assignmentStatus === 'assigned' || u.assignmentStatus === 'linked') {
                return u.assignmentStatus;
              }
              return 'assigned';
            };

            const qSearch = userSearch.trim().toLowerCase();
            const filteredDirectoryUsers = allDirectoryUsers.filter((u) => {
              if (userRoleFilter !== 'all' && u.role !== userRoleFilter) return false;
              const assignState = getUserAssignmentState(u);
              const hasLink = assignState === 'linked';
              if (userLinkFilter === 'pending' && assignState !== 'pending') return false;
              if (userLinkFilter === 'assigned' && assignState !== 'assigned') return false;
              if (userLinkFilter === 'connected' && !hasLink) return false;
              if (userLinkFilter === 'unconnected' && hasLink) return false;
              if (qSearch) {
                const hay = [u.displayName, u.email, u.uid, u.userId]
                  .filter(Boolean)
                  .join(' ')
                  .toLowerCase();
                if (!hay.includes(qSearch)) return false;
              }
              return true;
            });

            const pendingUsersCount = allDirectoryUsers.filter(
              (u) => getUserAssignmentState(u) === 'pending'
            ).length;
            const guidedSelectedUser =
              allDirectoryUsers.find((u) => u.uid === guidedUserUid) || null;

            const getDefaultProfileTab = (u: UserAccount): 'teacher' | 'staff' | 'student' => {
              if (u.linkedStudentId) return 'student';
              if (u.linkedTeacherId) {
                const linkedTch = teachers.find((item) => item.id === u.linkedTeacherId);
                if (
                  linkedTch &&
                  ['staff', 'accountant', 'receptionist', 'scanner'].includes(
                    linkedTch.roleType || ''
                  )
                ) {
                  return 'staff';
                }
                return 'teacher';
              }
              if (['student', 'parent'].includes(u.role)) return 'student';
              if (['staff', 'accountant', 'receptionist', 'scanner'].includes(u.role)) {
                return 'staff';
              }
              return 'teacher';
            };

            const formatUserDate = (val: unknown): string => {
              if (!val) return '-';
              const ms = getQueueTimestampMs(val);
              if (!ms) return typeof val === 'string' ? val.slice(0, 16) : '-';
              return new Date(ms).toLocaleDateString(lang === 'bn' ? 'bn-BD' : 'en-US', {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
              });
            };

            return (
              <>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto text-xs">
                  <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-slate-700 dark:text-slate-200">
                    <div className="flex items-center gap-2 font-semibold">
                      <KeyRound className="w-4 h-4 text-emerald-800 dark:text-emerald-400 shrink-0" />
                      <span>
                        {lang === 'bn'
                          ? 'পোর্টাল User ID ব্যবহারকারী (নতুন Firebase User যোগ করুন)'
                          : 'Portal User ID Accounts (Add Firebase User)'}
                      </span>
                    </div>
                    {portalCredsLoading && <span className="text-[11px] text-slate-400">Loading...</span>}
                  </div>

                  {canMutateUsers && (
                    <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-3">
                      <div className="flex items-center gap-2 text-slate-800 dark:text-slate-200 font-semibold">
                        <UserPlus className="w-4 h-4 text-emerald-800 dark:text-emerald-400 shrink-0" />
                        <span>
                          {lang === 'bn'
                            ? 'সরাসরি নতুন Firebase User যোগ করুন (User ID / Email ও Password)'
                            : 'Add New Firebase User Directly (User ID / Email & Password)'}
                        </span>
                      </div>

                      <form onSubmit={handleCreateFirebaseUser} className="space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                          <div>
                            <label className="block mb-1 font-medium text-slate-600 dark:text-slate-400">
                              {lang === 'bn' ? 'User ID / Email' : 'User ID / Email'}
                            </label>
                            <input
                              required
                              value={fbNewIdentifier}
                              onChange={(e) => setFbNewIdentifier(e.target.value)}
                              placeholder="TCH-105 / name@school.edu"
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                            />
                            {fbNewIdentifier.trim() && !fbNewIdentifier.includes('@') && (
                              <p className="mt-1 text-[10px] font-mono text-emerald-700 dark:text-emerald-400">
                                Firebase Login: {normalizePortalIdentifierToEmail(fbNewIdentifier).email}
                              </p>
                            )}
                          </div>

                          <div>
                            <label className="block mb-1 font-medium text-slate-600 dark:text-slate-400">
                              {lang === 'bn' ? 'Password (কমপক্ষে ৬ অক্ষর)' : 'Password (min 6 chars)'}
                            </label>
                            <div className="relative">
                              <input
                                required
                                minLength={6}
                                type={fbShowPassword ? 'text' : 'password'}
                                value={fbNewPassword}
                                onChange={(e) => setFbNewPassword(e.target.value)}
                                placeholder="••••••"
                                className="w-full px-3 py-2 pr-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                              />
                              <button
                                type="button"
                                onClick={() => setFbShowPassword((v) => !v)}
                                aria-label={fbShowPassword ? 'Hide password' : 'Show password'}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                              >
                                {fbShowPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                              </button>
                            </div>
                          </div>

                          <div>
                            <label className="block mb-1 font-medium text-slate-600 dark:text-slate-400">
                              {lang === 'bn' ? 'নাম (Display Name)' : 'Display Name'}
                            </label>
                            <input
                              required
                              value={fbNewName}
                              onChange={(e) => setFbNewName(e.target.value)}
                              placeholder={lang === 'bn' ? 'পূর্ণ নাম' : 'Full name'}
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                            />
                          </div>

                          <div>
                            <label className="block mb-1 font-medium text-slate-600 dark:text-slate-400">
                              {lang === 'bn' ? 'ভূমিকা (Role)' : 'Role'}
                            </label>
                            <select
                              value={fbNewRole}
                              onChange={(e) => {
                                const nextRole = e.target.value as UserRole;
                                setFbNewRole(nextRole);
                                if (!isSelectionCompatibleWithRole(nextRole, fbNewLink)) {
                                  setFbNewLink('none');
                                }
                              }}
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                            >
                              {isPrimarySuperAdminUser && (
                                <option value="super_admin">{getCategoryLabel('super_admin', lang)}</option>
                              )}
                              <option value="school_admin">{getCategoryLabel('school_admin', lang)}</option>
                              <option value="head_teacher">{getCategoryLabel('head_teacher', lang)}</option>
                              <option value="teacher">{getCategoryLabel('teacher', lang)}</option>
                              <option value="staff">{getCategoryLabel('staff', lang)}</option>
                              <option value="accountant">{getCategoryLabel('accountant', lang)}</option>
                              <option value="receptionist">{getCategoryLabel('receptionist', lang)}</option>
                              <option value="student">{getCategoryLabel('student', lang)}</option>
                              <option value="parent">{getCategoryLabel('parent', lang)}</option>
                              <option value="scanner">{getCategoryLabel('scanner', lang)}</option>
                            </select>
                          </div>

                          <div>
                            <label className="block mb-1 font-medium text-slate-600 dark:text-slate-400">
                              {lang === 'bn' ? 'প্রোফাইল কানেক্ট (ঐচ্ছিক)' : 'Connect Profile (Optional)'}
                            </label>
                            <select
                              value={fbNewLink}
                              onChange={(e) => setFbNewLink(e.target.value)}
                              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                            >
                              <option value="none">{lang === 'bn' ? 'সংযুক্ত নয়' : 'Not connected'}</option>
                              {!['student', 'parent', 'staff', 'accountant', 'receptionist', 'scanner'].includes(fbNewRole) &&
                                teacherProfiles.length > 0 && (
                                  <optgroup label={lang === 'bn' ? 'শিক্ষক প্রোফাইল (Teachers)' : 'Teacher Profiles'}>
                                    {teacherProfiles.map((tch) => (
                                      <option key={tch.id} value={`tch:${tch.id}`}>
                                        {tch.teacherCode} · {lang === 'bn' ? tch.nameBn : tch.nameEn}
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                              {!['student', 'parent'].includes(fbNewRole) &&
                                staffProfiles.length > 0 && (
                                  <optgroup label={lang === 'bn' ? 'কর্মচারী প্রোফাইল (Staff / Employee)' : 'Staff / Employee Profiles'}>
                                    {staffProfiles.map((tch) => (
                                      <option key={tch.id} value={`tch:${tch.id}`}>
                                        {tch.teacherCode} · {lang === 'bn' ? tch.nameBn : tch.nameEn} ({getCategoryLabel(tch.roleType, 'en')})
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                              {['student', 'parent'].includes(fbNewRole) &&
                                students.length > 0 && (
                                  <optgroup label={lang === 'bn' ? 'শিক্ষার্থী প্রোফাইল (Students)' : 'Student Profiles'}>
                                    {students.map((stu) => (
                                      <option key={stu.id} value={`stu:${stu.id}`}>
                                        {stu.studentCode} · {lang === 'bn' ? stu.nameBn : stu.nameEn} ({stu.className}-{stu.section})
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                            </select>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          {fbUserFeedback ? (
                            <span
                              className={`text-[11px] font-medium ${
                                fbUserFeedback.ok
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {fbUserFeedback.text}
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-500">
                              {lang === 'bn'
                                ? 'এখান থেকে যোগকৃত User ID/Email ও পাসওয়ার্ড দিয়ে সরাসরি Firebase User হিসেবে লগইন করা যাবে এবং স্বয়ংক্রিয়ভাবে তালিকায় দেখাবে।'
                                : 'Users created here are provisioned in Firebase Auth and immediately appear in the directory below.'}
                            </span>
                          )}

                          <button
                            type="submit"
                            disabled={fbCreatingUser}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>
                              {fbCreatingUser
                                ? '...'
                                : lang === 'bn'
                                  ? 'Firebase User যোগ করুন'
                                  : 'Create Firebase User'}
                            </span>
                          </button>
                        </div>
                      </form>
                    </div>
                  )}

                  <table className="w-full min-w-[680px] text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2.5 px-4 font-medium">User ID</th>
                        <th className="py-2.5 px-4 font-medium">{lang === 'bn' ? 'নাম' : 'Name'}</th>
                        <th className="py-2.5 px-4 font-medium">{lang === 'bn' ? 'ভূমিকা / ক্যাটাগরি' : 'Role'}</th>
                        <th className="py-2.5 px-4 font-medium">{lang === 'bn' ? 'বিশেষ অনুমতি' : 'Custom Overrides'}</th>
                        {canManageSystem && (
                          <th className="py-2.5 px-4 font-medium text-right">{lang === 'bn' ? 'নিয়ন্ত্রণ' : 'Configure'}</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {portalCreds.map((pc) => {
                        const ov = form.userPermissionOverrides?.[pc.userId];
                        const allowCount = ov?.allow?.length || 0;
                        const denyCount = ov?.deny?.length || 0;
                        return (
                          <tr key={pc.key}>
                            <td className="py-2.5 px-4 font-mono font-semibold text-emerald-800 dark:text-emerald-400">
                              {pc.userId}
                            </td>
                            <td className="py-2.5 px-4">{pc.displayName || '-'}</td>
                            <td className="py-2.5 px-4">{getCategoryLabel(pc.role, lang)}</td>
                            <td className="py-2.5 px-4 font-mono text-[11px]">
                              {allowCount || denyCount ? (
                                <span>
                                  +{allowCount} allow / -{denyCount} deny
                                </span>
                              ) : (
                                <span className="text-slate-400">Role Default</span>
                              )}
                            </td>
                            {canManageSystem && (
                              <td className="py-2.5 px-4 text-right">
                                {pc.role !== 'super_admin' ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setOverrideTarget({
                                        key: pc.userId,
                                        label: `${pc.displayName || pc.userId} (${pc.userId})`,
                                        role: pc.role,
                                      })
                                    }
                                    className="px-2.5 py-1 rounded-md border border-emerald-700 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 font-medium"
                                  >
                                    {lang === 'bn' ? 'অনুমতি সম্পাদনা' : 'Edit Permissions'}
                                  </button>
                                ) : (
                                  <span className="text-slate-400">Full Access</span>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                      {portalCreds.length === 0 && (
                        <tr>
                          <td colSpan={canManageSystem ? 5 : 4} className="py-6 text-center text-slate-500">
                            {lang === 'bn'
                              ? 'এখনও কোনো পোর্টাল User ID তালিকা পাওয়া যায়নি।'
                              : 'No portal User ID credentials configured yet.'}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Firebase Users Directory, Role Assignment & Profile Connection */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden text-xs">
                  <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-start gap-2 text-slate-700 dark:text-slate-300">
                        <Link2 className="w-4 h-4 text-emerald-800 dark:text-emerald-400 shrink-0 mt-0.5" />
                        <div>
                          <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                            {lang === 'bn'
                              ? `সকল Firebase ব্যবহারকারী ও প্রোফাইল সংযোগ (${allDirectoryUsers.length})`
                              : `Firebase User Directory & Profile Connections (${allDirectoryUsers.length})`}
                          </h3>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {lang === 'bn'
                              ? 'ভবিষ্যতে তৈরি হওয়া বা প্রথমবার লগইন করা প্রতিটি নতুন User স্বয়ংক্রিয়ভাবে এখানে যুক্ত হবে। রোল পরিবর্তন, অ্যাকাউন্ট সক্রিয়/নিষ্ক্রিয় এবং শিক্ষক/কর্মচারী/শিক্ষার্থী প্রোফাইলের সাথে সংযুক্ত বা বিচ্ছিন্ন করুন।'
                              : 'Existing and future Firebase users appear automatically. Manage roles, Active/Disabled status, and Connect/Disconnect Teacher, Staff, or Student profiles.'}
                          </p>
                        </div>
                      </div>

                      {!portalToken && (
                        <div className="flex flex-wrap items-center gap-2">
                          {authSyncMeta?.lastSyncedAt && (
                            <span className="text-[11px] text-slate-400 font-mono">
                              {lang === 'bn' ? 'সর্বশেষ সিঙ্ক:' : 'Synced:'} {authSyncMeta.lastSyncedAt}
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={userSyncLoading}
                            onClick={() => void syncUsersDirectory(true)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-700 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 font-medium disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${userSyncLoading ? 'animate-spin' : ''}`} />
                            <span>
                              {userSyncLoading
                                ? lang === 'bn'
                                  ? 'সিঙ্ক হচ্ছে...'
                                  : 'Syncing...'
                                : lang === 'bn'
                                  ? 'ইউজার সিঙ্ক করুন'
                                  : 'Sync Users'}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>

                    {!isPrimarySuperAdminUser && (
                      <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 flex items-center gap-2 text-[11px]">
                        <Lock className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {lang === 'bn'
                            ? 'নিরাপত্তা নীতি: Primary Super Admin-এর বিশেষ ক্ষমতা (System Config, Role Permissions, Super Admin নির্ধারণ ও অডিট লগ মোছা) সম্পূর্ণ সুরক্ষিত।'
                            : 'Security policy: Primary Super Admin privileges (System Config, Role Matrix, assigning Super Admin, and modifying Primary Super Admin) are locked and protected.'}
                        </span>
                      </div>
                    )}

                    {authSyncMeta && !authSyncMeta.authSyncAvailable && !portalToken && (
                      <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 text-[11px]">
                        {lang === 'bn'
                          ? 'নোট: ইন-অ্যাপ তৈরি বা লগইন করা প্রতিটি নতুন User স্বয়ংক্রিয়ভাবে এই তালিকায় যুক্ত হবে। সরাসরি Firebase Console থেকে তৈরি করা User লগইন করার আগেই তালিকাভুক্ত করতে চাইলে Cloudflare Secrets-এ FIREBASE_SERVICE_ACCOUNT_JSON যুক্ত করুন।'
                          : 'Note: All in-app and signed-in users appear automatically. Add FIREBASE_SERVICE_ACCOUNT_JSON in Cloudflare Secrets to also pre-sync users created directly in Firebase Console before their first sign-in.'}
                      </div>
                    )}

                    {canMutateUsers && (
                      <div className="p-3.5 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 font-semibold text-emerald-950 dark:text-emerald-200">
                            <Link2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                            <span>
                              {lang === 'bn'
                                ? 'ধাপে ধাপে রোল ও প্রোফাইল সংযোগ (Step-by-Step Assignment)'
                                : 'Guided User Role & Profile Connection'}
                            </span>
                          </div>
                          {pendingUsersCount > 0 && (
                            <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-900 dark:text-amber-300 font-semibold text-[11px]">
                              {lang === 'bn'
                                ? `অপেক্ষমান (Pending / Unassigned): ${pendingUsersCount} জন`
                                : `Pending / Unassigned: ${pendingUsersCount}`}
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end">
                          <div>
                            <label className="block mb-1 font-medium text-slate-600 dark:text-slate-400">
                              {lang === 'bn' ? '১. User নির্বাচন করুন' : '1. Select User'}
                            </label>
                            <select
                              value={guidedUserUid}
                              onChange={(e) => {
                                const nextUid = e.target.value;
                                setGuidedUserUid(nextUid);
                                const found = allDirectoryUsers.find((u) => u.uid === nextUid);
                                if (found) {
                                  const nextRole = found.role || 'student';
                                  setGuidedRole(nextRole);
                                  const nextType = getDefaultProfileTab(found);
                                  setGuidedProfileType(nextType);
                                  setGuidedProfileId(
                                    nextType === 'student'
                                      ? found.linkedStudentId || 'none'
                                      : found.linkedTeacherId || 'none'
                                  );
                                }
                              }}
                              className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                            >
                              <option value="">
                                {lang === 'bn' ? '-- Firebase User বাছুন --' : '-- Choose User --'}
                              </option>
                              {allDirectoryUsers
                                .filter((u) => !isTargetPrimarySuperAdmin(u) && (isPrimarySuperAdminUser || u.role !== 'super_admin'))
                                .map((u) => {
                                  const st = getUserAssignmentState(u);
                                  const tag =
                                    st === 'pending'
                                      ? ' [Pending]'
                                      : st === 'assigned'
                                        ? ' [Unlinked]'
                                        : ' [Linked]';
                                  return (
                                    <option key={u.uid} value={u.uid}>
                                      {u.displayName || u.email} ({u.email}){tag}
                                    </option>
                                  );
                                })}
                            </select>
                          </div>

                          <div>
                            <label className="block mb-1 font-medium text-slate-600 dark:text-slate-400">
                              {lang === 'bn' ? '২. Role নির্বাচন করুন' : '2. Select Role'}
                            </label>
                            <select
                              disabled={!guidedSelectedUser}
                              value={guidedRole}
                              onChange={(e) => {
                                const nextRole = e.target.value as UserRole;
                                setGuidedRole(nextRole);
                                if (['student', 'parent'].includes(nextRole)) {
                                  setGuidedProfileType('student');
                                } else if (['staff', 'accountant', 'receptionist', 'scanner'].includes(nextRole)) {
                                  setGuidedProfileType('staff');
                                } else {
                                  setGuidedProfileType('teacher');
                                }
                                setGuidedProfileId('none');
                              }}
                              className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-50"
                            >
                              {isPrimarySuperAdminUser && <option value="super_admin">super_admin</option>}
                              <option value="school_admin">school_admin</option>
                              <option value="head_teacher">head_teacher</option>
                              <option value="teacher">teacher</option>
                              <option value="staff">staff</option>
                              <option value="accountant">accountant</option>
                              <option value="receptionist">receptionist</option>
                              <option value="student">student</option>
                              <option value="parent">parent</option>
                              <option value="scanner">scanner</option>
                            </select>
                          </div>

                          <div>
                            <label className="block mb-1 font-medium text-slate-600 dark:text-slate-400">
                              {lang === 'bn' ? '৩. Profile Type' : '3. Profile Type'}
                            </label>
                            <select
                              disabled={!guidedSelectedUser}
                              value={guidedProfileType}
                              onChange={(e) => {
                                setGuidedProfileType(
                                  e.target.value as 'none' | 'teacher' | 'staff' | 'student'
                                );
                                setGuidedProfileId('none');
                              }}
                              className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-50"
                            >
                              <option value="none">
                                {lang === 'bn' ? 'শুধু Role (প্রোফাইল নেই)' : 'Role Only (No Link)'}
                              </option>
                              {!['student', 'parent'].includes(guidedRole) && (
                                <>
                                  <option value="teacher">
                                    {lang === 'bn' ? 'শিক্ষক (Teacher / Head)' : 'Teacher / Head Profile'}
                                  </option>
                                  <option value="staff">
                                    {lang === 'bn' ? 'কর্মচারী (Staff / Employee)' : 'Staff / Employee Profile'}
                                  </option>
                                </>
                              )}
                              {['student', 'parent'].includes(guidedRole) && (
                                <option value="student">
                                  {lang === 'bn' ? 'শিক্ষার্থী (Student / Child)' : 'Student / Child Profile'}
                                </option>
                              )}
                            </select>
                          </div>

                          <div>
                            <label className="block mb-1 font-medium text-slate-600 dark:text-slate-400">
                              {lang === 'bn' ? '৪. প্রোফাইল নির্বাচন' : '4. Select Profile'}
                            </label>
                            <select
                              disabled={!guidedSelectedUser || guidedProfileType === 'none'}
                              value={guidedProfileId}
                              onChange={(e) => setGuidedProfileId(e.target.value)}
                              className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-50"
                            >
                              <option value="none">
                                {lang === 'bn' ? '-- প্রোফাইল বাছুন --' : '-- Choose Profile --'}
                              </option>
                              {guidedProfileType === 'student' &&
                                students.map((stu) => (
                                  <option key={stu.id} value={stu.id}>
                                    {stu.studentCode} · {lang === 'bn' ? stu.nameBn : stu.nameEn} ({stu.className}-{stu.section})
                                  </option>
                                ))}
                              {guidedProfileType === 'teacher' &&
                                teacherProfiles.map((tch) => (
                                  <option key={tch.id} value={tch.id}>
                                    {tch.teacherCode} · {lang === 'bn' ? tch.nameBn : tch.nameEn} ({getCategoryLabel(tch.roleType, 'en')})
                                  </option>
                                ))}
                              {guidedProfileType === 'staff' &&
                                staffProfiles.map((tch) => (
                                  <option key={tch.id} value={tch.id}>
                                    {tch.teacherCode} · {lang === 'bn' ? tch.nameBn : tch.nameEn} ({getCategoryLabel(tch.roleType, 'en')})
                                  </option>
                                ))}
                            </select>
                          </div>

                          <div>
                            <button
                              type="button"
                              disabled={!guidedSelectedUser || guidedBusy}
                              onClick={() =>
                                guidedSelectedUser && void handleGuidedAssignAndLink(guidedSelectedUser)
                              }
                              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-900 text-white font-semibold hover:bg-emerald-800 disabled:opacity-50"
                            >
                              <Link2 className="w-3.5 h-3.5" />
                              <span>
                                {guidedBusy
                                  ? '...'
                                  : lang === 'bn'
                                    ? '৫. Connect / Assign'
                                    : '5. Connect / Assign'}
                              </span>
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Search & Filters */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          value={userSearch}
                          onChange={(e) => setUserSearch(e.target.value)}
                          placeholder={
                            lang === 'bn'
                              ? 'নাম, Email, UID বা User ID খুঁজুন...'
                              : 'Search by Name, Email, UID, or User ID...'
                          }
                          className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                        />
                      </div>
                      <select
                        value={userRoleFilter}
                        onChange={(e) => setUserRoleFilter(e.target.value as 'all' | UserRole)}
                        className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        <option value="all">{lang === 'bn' ? 'সকল ভূমিকা (All Roles)' : 'All Roles'}</option>
                        <option value="super_admin">super_admin</option>
                        <option value="school_admin">school_admin</option>
                        <option value="head_teacher">head_teacher</option>
                        <option value="teacher">teacher</option>
                        <option value="staff">staff</option>
                        <option value="accountant">accountant</option>
                        <option value="receptionist">receptionist</option>
                        <option value="student">student</option>
                        <option value="parent">parent</option>
                        <option value="scanner">scanner</option>
                      </select>
                      <select
                        value={userLinkFilter}
                        onChange={(e) =>
                          setUserLinkFilter(
                            e.target.value as
                              | 'all'
                              | 'pending'
                              | 'assigned'
                              | 'connected'
                              | 'unconnected'
                          )
                        }
                        className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        <option value="all">
                          {lang === 'bn' ? 'সকল প্রোফাইল অবস্থা' : 'All Assignment States'}
                        </option>
                        <option value="pending">
                          {lang === 'bn'
                            ? `অপেক্ষমান (Pending / Unassigned: ${pendingUsersCount})`
                            : `Pending / Unassigned (${pendingUsersCount})`}
                        </option>
                        <option value="assigned">
                          {lang === 'bn' ? 'Role নির্ধারিত (সংযোগ বাকি)' : 'Role Assigned (Not Linked)'}
                        </option>
                        <option value="connected">
                          {lang === 'bn' ? 'প্রোফাইল সংযুক্ত (Connected)' : 'Connected to Profile'}
                        </option>
                        <option value="unconnected">
                          {lang === 'bn' ? 'সংযুক্ত নয় (Unconnected)' : 'Not Connected'}
                        </option>
                      </select>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[1040px] text-left">
                      <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <tr>
                          <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'ব্যবহারকারী ও UID' : 'User & UID'}</th>
                          <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'Email ও তথ্য' : 'Email & Metadata'}</th>
                          <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'স্ট্যাটাস' : 'Account Status'}</th>
                          <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'ভূমিকা (Role)' : 'Assigned Role'}</th>
                          <th className="py-3 px-4 font-medium">
                            {lang === 'bn' ? 'প্রোফাইল সংযোগ (শিক্ষক / কর্মচারী / শিক্ষার্থী)' : 'Connect / Disconnect Profile'}
                          </th>
                          <th className="py-3 px-4 font-medium text-right">
                            {lang === 'bn' ? 'অ্যাকশন' : 'Actions'}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {filteredDirectoryUsers.map((u) => {
                          const targetIsPrimary = isTargetPrimarySuperAdmin(u);
                          const targetIsSuper = u.role === 'super_admin';
                          const isDisabled = !targetIsPrimary && u.accountStatus === 'disabled';
                          const canChangeRole =
                            canMutateUsers &&
                            !targetIsPrimary &&
                            (!targetIsSuper || isPrimarySuperAdminUser);
                          const canToggleStatus =
                            canMutateUsers &&
                            !targetIsPrimary &&
                            u.uid !== user.uid &&
                            (!targetIsSuper || isPrimarySuperAdminUser);
                          const canDeleteUser =
                            canMutateUsers &&
                            !targetIsPrimary &&
                            !targetIsSuper &&
                            u.uid !== user.uid;

                          const linkedTeacher = u.linkedTeacherId
                            ? teachers.find((item) => item.id === u.linkedTeacherId)
                            : undefined;
                          const allLinkedChildIds = Array.from(
                            new Set(
                              [
                                u.linkedStudentId || '',
                                ...(Array.isArray(u.linkedStudentIds) ? u.linkedStudentIds : []),
                              ].filter(Boolean)
                            )
                          );
                          const linkedChildren = allLinkedChildIds
                            .map((sid) => students.find((item) => item.id === sid))
                            .filter((item): item is StudentPrivateRecord => Boolean(item));
                          const linkedStudent = linkedChildren[0];
                          const hasProfileConnection = Boolean(
                            u.linkedTeacherId || allLinkedChildIds.length > 0
                          );
                          const activeProfileCategory =
                            userProfileTabMap[u.uid] || getDefaultProfileTab(u);

                          const currentCategorySelectVal =
                            activeProfileCategory === 'student'
                              ? u.role === 'parent'
                                ? 'none'
                                : u.linkedStudentId
                                  ? `stu:${u.linkedStudentId}`
                                  : 'none'
                              : u.linkedTeacherId
                                ? `tch:${u.linkedTeacherId}`
                                : 'none';

                          const categoryProfilesList =
                            activeProfileCategory === 'teacher'
                              ? teacherProfiles
                              : activeProfileCategory === 'staff'
                                ? staffProfiles
                                : [];

                          return (
                            <tr
                              key={u.uid}
                              className={isDisabled ? 'bg-rose-50/30 dark:bg-rose-950/10' : undefined}
                            >
                              <td className="py-3 px-4 align-top space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-semibold text-slate-950 dark:text-white">
                                    {u.displayName || u.email?.split('@')[0] || 'User'}
                                  </span>
                                  {targetIsPrimary && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-900 dark:text-emerald-300 text-[10px] font-semibold">
                                      <Lock className="w-2.5 h-2.5" />
                                      Primary Super Admin
                                    </span>
                                  )}
                                  {!targetIsPrimary && targetIsSuper && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-900 dark:text-amber-300 text-[10px] font-semibold">
                                      Super Admin
                                    </span>
                                  )}
                                  {!targetIsPrimary && getUserAssignmentState(u) === 'pending' && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-900 dark:text-amber-300 text-[10px] font-semibold">
                                      {lang === 'bn' ? 'Pending / Unassigned' : 'Pending / Unassigned'}
                                    </span>
                                  )}
                                </div>
                                {u.userId && (
                                  <p className="text-[11px] font-mono text-emerald-800 dark:text-emerald-400">
                                    ID: {u.userId}
                                  </p>
                                )}
                                <div className="flex items-center gap-1 text-[10px] font-mono text-slate-500">
                                  <span title={u.uid}>UID: {u.uid.slice(0, 14)}…</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void navigator.clipboard?.writeText(u.uid).catch(() => {});
                                      setCopiedUid(u.uid);
                                      window.setTimeout(() => setCopiedUid((c) => (c === u.uid ? null : c)), 1500);
                                    }}
                                    title={lang === 'bn' ? 'UID কপি করুন' : 'Copy UID'}
                                    className="p-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
                                  >
                                    {copiedUid === u.uid ? (
                                      <Check className="w-3 h-3 text-emerald-700" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                  </button>
                                </div>
                              </td>

                              <td className="py-3 px-4 align-top space-y-1">
                                <p className="font-mono text-slate-800 dark:text-slate-200 break-all">
                                  {u.email || '-'}
                                </p>
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                  <span
                                    className={`px-1.5 py-0.5 rounded font-medium ${
                                      u.emailVerified
                                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                                    }`}
                                  >
                                    {u.emailVerified
                                      ? lang === 'bn'
                                        ? 'Verified'
                                        : 'Verified'
                                      : lang === 'bn'
                                        ? 'Unverified'
                                        : 'Unverified'}
                                  </span>
                                  {u.providerId && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-mono">
                                      {u.providerId === 'google.com'
                                        ? 'Google'
                                        : u.providerId === 'password'
                                          ? 'Email/Pass'
                                          : u.providerId}
                                    </span>
                                  )}
                                  {Boolean(u.lastLoginAt || u.createdAt) && (
                                    <span className="text-slate-400">
                                      {u.lastLoginAt
                                        ? `${lang === 'bn' ? 'লগইন:' : 'Login:'} ${formatUserDate(u.lastLoginAt)}`
                                        : `${lang === 'bn' ? 'তৈরি:' : 'Created:'} ${formatUserDate(u.createdAt)}`}
                                    </span>
                                  )}
                                </div>
                              </td>

                              <td className="py-3 px-4 align-top space-y-1.5">
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                                    isDisabled
                                      ? 'bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300'
                                      : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'
                                  }`}
                                >
                                  {isDisabled ? (
                                    <UserX className="w-3 h-3" />
                                  ) : (
                                    <UserCheck className="w-3 h-3" />
                                  )}
                                  <span>
                                    {isDisabled
                                      ? lang === 'bn'
                                        ? 'নিষ্ক্রিয় (Disabled)'
                                        : 'Disabled'
                                      : lang === 'bn'
                                        ? 'সক্রিয় (Active)'
                                        : 'Active'}
                                  </span>
                                </span>
                                {canToggleStatus && (
                                  <div>
                                    <button
                                      type="button"
                                      disabled={statusBusyUid === u.uid}
                                      onClick={() => void handleToggleAccountStatus(u)}
                                      className={`text-[11px] font-medium underline underline-offset-2 disabled:opacity-50 ${
                                        isDisabled
                                          ? 'text-emerald-700 dark:text-emerald-400'
                                          : 'text-rose-700 dark:text-rose-400'
                                      }`}
                                    >
                                      {statusBusyUid === u.uid
                                        ? '...'
                                        : isDisabled
                                          ? lang === 'bn'
                                            ? 'সক্রিয় করুন'
                                            : 'Activate'
                                          : lang === 'bn'
                                            ? 'নিষ্ক্রিয় করুন'
                                            : 'Disable'}
                                    </button>
                                  </div>
                                )}
                              </td>

                              <td className="py-3 px-4 align-top">
                                <select
                                  disabled={!canChangeRole || roleBusyUid === u.uid}
                                  value={u.role}
                                  onChange={(e) => void handleRoleUpdate(u, e.target.value as UserRole)}
                                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-60"
                                >
                                  {(isPrimarySuperAdminUser || targetIsSuper) && (
                                    <option value="super_admin">super_admin</option>
                                  )}
                                  <option value="school_admin">school_admin</option>
                                  <option value="head_teacher">head_teacher</option>
                                  <option value="teacher">teacher</option>
                                  <option value="staff">staff</option>
                                  <option value="accountant">accountant</option>
                                  <option value="receptionist">receptionist</option>
                                  <option value="student">student</option>
                                  <option value="parent">parent</option>
                                  <option value="scanner">scanner</option>
                                </select>
                              </td>

                              <td className="py-3 px-4 align-top space-y-1.5 min-w-[280px]">
                                {/* Current Profile Connection Summary */}
                                {linkedTeacher ? (
                                  <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[11px]">
                                    <span className="truncate font-medium text-emerald-900 dark:text-emerald-200">
                                      [
                                      {['staff', 'accountant', 'receptionist', 'scanner'].includes(
                                        linkedTeacher.roleType || ''
                                      )
                                        ? lang === 'bn'
                                          ? 'কর্মচারী'
                                          : 'Staff'
                                        : lang === 'bn'
                                          ? 'শিক্ষক'
                                          : 'Teacher'}
                                      ] {lang === 'bn' ? linkedTeacher.nameBn : linkedTeacher.nameEn} (
                                      {linkedTeacher.teacherCode})
                                    </span>
                                    {canMutateUsers && (
                                      <button
                                        type="button"
                                        disabled={linkBusyUid === u.uid}
                                        onClick={() => void handleLinkProfile(u, 'none')}
                                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 hover:bg-rose-200 shrink-0 font-medium"
                                      >
                                        <Unlink className="w-3 h-3" />
                                        <span>{lang === 'bn' ? 'বিচ্ছিন্ন' : 'Disconnect'}</span>
                                      </button>
                                    )}
                                  </div>
                                ) : linkedChildren.length > 0 ? (
                                  <div className="space-y-1">
                                    {linkedChildren.map((child) => (
                                      <div
                                        key={child.id}
                                        className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-sky-50 dark:bg-sky-950/50 border border-sky-200 dark:border-sky-800 text-[11px]"
                                      >
                                        <span className="truncate font-medium text-sky-900 dark:text-sky-200">
                                          [{u.role === 'parent' ? (lang === 'bn' ? 'সন্তান' : 'Child') : (lang === 'bn' ? 'শিক্ষার্থী' : 'Student')}]{' '}
                                          {lang === 'bn' ? child.nameBn : child.nameEn} (
                                          {child.className}-{child.section}, {child.studentCode})
                                        </span>
                                        {canMutateUsers && (
                                          <button
                                            type="button"
                                            disabled={linkBusyUid === u.uid}
                                            onClick={() =>
                                              void handleLinkProfile(
                                                u,
                                                u.role === 'parent' ? `unlink_stu:${child.id}` : 'none'
                                              )
                                            }
                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 hover:bg-rose-200 shrink-0 font-medium"
                                          >
                                            <Unlink className="w-3 h-3" />
                                            <span>{lang === 'bn' ? 'বিচ্ছিন্ন' : 'Disconnect'}</span>
                                          </button>
                                        )}
                                      </div>
                                    ))}
                                    {u.role === 'parent' && linkedChildren.length > 1 && canMutateUsers && (
                                      <button
                                        type="button"
                                        disabled={linkBusyUid === u.uid}
                                        onClick={() => void handleLinkProfile(u, 'none')}
                                        className="text-[10px] text-rose-700 dark:text-rose-400 underline underline-offset-2"
                                      >
                                        {lang === 'bn' ? 'সব সন্তান বিচ্ছিন্ন করুন' : 'Disconnect all children'}
                                      </button>
                                    )}
                                  </div>
                                ) : hasProfileConnection ? (
                                  <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px]">
                                    <span className="truncate text-amber-900 dark:text-amber-200 font-mono">
                                      {u.linkedTeacherId || allLinkedChildIds.join(', ')}
                                    </span>
                                    {canMutateUsers && (
                                      <button
                                        type="button"
                                        disabled={linkBusyUid === u.uid}
                                        onClick={() => void handleLinkProfile(u, 'none')}
                                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 shrink-0 font-medium"
                                      >
                                        <Unlink className="w-3 h-3" />
                                        <span>{lang === 'bn' ? 'বিচ্ছিন্ন' : 'Disconnect'}</span>
                                      </button>
                                    )}
                                  </div>
                                ) : (
                                  <span className="inline-block text-[11px] text-slate-400">
                                    {lang === 'bn' ? 'কোনো প্রোফাইল সংযুক্ত নয়' : 'Not Connected'}
                                  </span>
                                )}

                                {/* Category Switcher + Profile Connect Selector */}
                                {canMutateUsers && (
                                  <div className="space-y-1">
                                    <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden text-[10px]">
                                      {(
                                        [
                                          ['teacher', lang === 'bn' ? 'শিক্ষক' : 'Teacher'],
                                          ['staff', lang === 'bn' ? 'কর্মচারী' : 'Staff'],
                                          ['student', lang === 'bn' ? 'শিক্ষার্থী' : 'Student'],
                                        ] as const
                                      ).map(([catKey, catLabel]) => (
                                        <button
                                          key={catKey}
                                          type="button"
                                          onClick={() =>
                                            setUserProfileTabMap((prev) => ({
                                              ...prev,
                                              [u.uid]: catKey,
                                            }))
                                          }
                                          className={`px-2 py-0.5 font-medium ${
                                            activeProfileCategory === catKey
                                              ? 'bg-emerald-900 text-white'
                                              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                                          }`}
                                        >
                                          {catLabel}
                                        </button>
                                      ))}
                                    </div>
                                    <select
                                      disabled={linkBusyUid === u.uid}
                                      value={currentCategorySelectVal}
                                      onChange={(e) => void handleLinkProfile(u, e.target.value)}
                                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-60"
                                    >
                                      <option value="none">
                                        {activeProfileCategory === 'teacher'
                                          ? lang === 'bn'
                                            ? '-- শিক্ষক প্রোফাইল নির্বাচন করুন --'
                                            : '-- Select Teacher Profile --'
                                          : activeProfileCategory === 'staff'
                                            ? lang === 'bn'
                                              ? '-- কর্মচারী প্রোফাইল নির্বাচন করুন --'
                                              : '-- Select Staff Profile --'
                                            : u.role === 'parent'
                                              ? lang === 'bn'
                                                ? '+ সন্তান যুক্ত করুন (একাধিক সম্ভব)'
                                                : '+ Add Child Profile (Multi-link)'
                                              : lang === 'bn'
                                                ? '-- শিক্ষার্থী প্রোফাইল নির্বাচন করুন --'
                                                : '-- Select Student Profile --'}
                                      </option>
                                      {activeProfileCategory === 'student'
                                        ? students.map((stu) => (
                                            <option key={stu.id} value={`stu:${stu.id}`}>
                                              {allLinkedChildIds.includes(stu.id) ? '✓ ' : ''}
                                              {stu.studentCode} · {lang === 'bn' ? stu.nameBn : stu.nameEn} ({stu.className}-{stu.section})
                                            </option>
                                          ))
                                        : categoryProfilesList.map((tch) => (
                                            <option key={tch.id} value={`tch:${tch.id}`}>
                                              {tch.teacherCode} · {lang === 'bn' ? tch.nameBn : tch.nameEn} ({getCategoryLabel(tch.roleType, 'en')})
                                            </option>
                                          ))}
                                    </select>
                                  </div>
                                )}
                              </td>

                              <td className="py-3 px-4 align-top text-right whitespace-nowrap space-x-2">
                                {canMutateUsers && !targetIsPrimary && u.role !== 'super_admin' && u.uid !== user.uid && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setOverrideTarget({
                                        key: u.uid,
                                        label: `${u.displayName} (${u.email})`,
                                        role: u.role,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-700 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                                  >
                                    {lang === 'bn' ? 'অনুমতি' : 'Perms'}
                                  </button>
                                )}
                                {canDeleteUser ? (
                                  confirmDeleteUserUid === u.uid ? (
                                    <div className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={saving}
                                        onClick={() => void handleDeleteUser(u)}
                                        className="px-2.5 py-1 rounded-md bg-rose-700 text-white font-medium hover:bg-rose-600 disabled:opacity-50"
                                      >
                                        {lang === 'bn' ? 'নিশ্চিত' : 'Confirm'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteUserUid(null)}
                                        className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700"
                                      >
                                        {t('cancel')}
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteUserUid(u.uid)}
                                      title={t('delete')}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      <span>{t('delete')}</span>
                                    </button>
                                  )
                                ) : (
                                  !canManageSystem &&
                                  targetIsPrimary && (
                                    <span className="text-[11px] text-slate-400">
                                      {lang === 'bn' ? 'সুরক্ষিত' : 'Protected'}
                                    </span>
                                  )
                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {filteredDirectoryUsers.length === 0 && (
                          <tr>
                            <td colSpan={6} className="py-10 text-center text-slate-500">
                              {lang === 'bn'
                                ? 'কোনো ব্যবহারকারী পাওয়া যায়নি।'
                                : 'No matching users found.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            );
          })()}
        </div>
      )}

      {subTab === 'centralMessenger' && canManageSettings && (
        <CentralNotificationAdminPanel
          lang={lang}
          settings={settings}
          students={students}
          bootstrap={centralBootstrap}
          onRefreshBootstrap={async () => {
            if (onRefreshCentralBootstrap) await onRefreshCentralBootstrap();
          }}
          onSavePolicy={handleSaveCentralPolicy}
          getAuthHeaders={async (): Promise<Record<string, string>> => {
            const bearer = await getActiveBearerToken(portalToken);
            return bearer ? { Authorization: `Bearer ${bearer}` } : {};
          }}
        />
      )}

      {subTab === 'audit' && (
        <div className="space-y-6 text-xs">
          {canManageSystem && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Shield className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                    <span>
                      {lang === 'bn'
                        ? `সিস্টেম ও Firebase কনফিগারেশন অডিট লগ (${serverConfigAuditLogs.length})`
                        : `System & Firebase Configuration Audit Logs (${serverConfigAuditLogs.length})`}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {lang === 'bn'
                      ? 'Firebase পরিবর্তন, Rollback এবং ব্যর্থ পাসওয়ার্ড যাচাইয়ের স্থায়ী সার্ভার লগ।'
                      : 'Persistent server-side audit log for Firebase changes, rollbacks, and failed password checks.'}
                  </p>
                </div>
              </div>
              <table className="w-full min-w-[640px] text-left">
                <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Time</th>
                    <th className="py-2.5 px-4 font-medium">Action</th>
                    <th className="py-2.5 px-4 font-medium">Module</th>
                    <th className="py-2.5 px-4 font-medium">Summary</th>
                    <th className="py-2.5 px-4 font-medium">Actor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {serverConfigAuditLogs.map((entry) => (
                    <tr key={entry.id}>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-4 font-mono font-semibold whitespace-nowrap ${
                          entry.action.includes('FAILED') || entry.action.includes('REJECTED')
                            ? 'text-rose-700 dark:text-rose-400'
                            : 'text-emerald-800 dark:text-emerald-400'
                        }`}
                      >
                        {entry.action}
                      </td>
                      <td className="py-2.5 px-4 font-mono">{entry.module}</td>
                      <td className="py-2.5 px-4">{entry.summary}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-500">
                        {entry.actorEmail || entry.actorUid || 'System'}
                      </td>
                    </tr>
                  ))}
                  {serverConfigAuditLogs.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        {fbAdminLoading
                          ? '...'
                          : lang === 'bn'
                            ? 'কোনো সার্ভার কনফিগারেশন লগ পাওয়া যায়নি।'
                            : 'No server configuration audit logs found.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto text-xs">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                {lang === 'bn' ? `মোট অডিট লগ: ${auditLogs.length}` : `Audit Logs (${auditLogs.length})`}
              </span>
            {canManageSystem && auditLogs.length > 0 && (
              <div className="flex items-center gap-2">
                {!confirmClearAudit ? (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAudit(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 font-medium"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {lang === 'bn' ? 'সকল লগ মুছুন' : 'Clear All Logs'}
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="text-rose-600 font-medium">
                      {lang === 'bn' ? 'নিশ্চিত করুন?' : 'Confirm delete all?'}
                    </span>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleClearAllAuditLogs()}
                      className="px-2.5 py-1 rounded-md bg-rose-700 text-white font-medium"
                    >
                      {lang === 'bn' ? 'হ্যাঁ, মুছুন' : 'Confirm'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearAudit(false)}
                      className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700"
                    >
                      {t('cancel')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
          <table className="w-full min-w-[680px] text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <tr>
                <th className="py-3 px-4 font-medium">Action</th>
                <th className="py-3 px-4 font-medium">Module</th>
                <th className="py-3 px-4 font-medium">Summary</th>
                <th className="py-3 px-4 font-medium">Actor</th>
                {canManageSystem && <th className="py-3 px-4 font-medium text-right">Delete</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {auditLogs.map((log) => (
                <tr key={log.id}>
                  <td className="py-3 px-4 font-mono font-semibold">{log.action}</td>
                  <td className="py-3 px-4 font-mono">{log.module}</td>
                  <td className="py-3 px-4">{log.summary}</td>
                  <td className="py-3 px-4 font-mono text-slate-500">
                    {log.actorEmail || log.actorUid} ({log.actorRole})
                  </td>
                  {canManageSystem && (
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => void handleDeleteAuditLog(log)}
                        title={t('delete')}
                        className="p-1.5 rounded-md hover:bg-rose-50 text-rose-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
              {auditLogs.length === 0 && (
                <tr>
                  <td colSpan={canManageSystem ? 5 : 4} className="py-10 text-center text-slate-500">
                    {lang === 'bn' ? 'কোনো অডিট লগ নেই।' : 'No audit logs found.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {/* WhatsApp Direct Send & Number Correction Modal */}
      {waComposeItem && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSendWaModal}
            className="max-w-lg w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <MessageCircle className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                  {lang === 'bn'
                    ? `WhatsApp মেসেজ পাঠান — ${waComposeItem.recipientName}`
                    : `Send WhatsApp — ${waComposeItem.recipientName}`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setWaComposeItem(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn'
                  ? 'প্রাপকের WhatsApp / মোবাইল নম্বর (যেমন: +88017XXXXXXXX)'
                  : 'Recipient WhatsApp / Phone (e.g. +88017XXXXXXXX)'}
              </label>
              <input
                required
                type="tel"
                value={waComposePhone}
                onChange={(e) => setWaComposePhone(e.target.value)}
                placeholder="+88017XXXXXXXX"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>

            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'বার্তা (Message)' : 'Message'}
              </label>
              <textarea
                required
                rows={4}
                value={waComposeMsg}
                onChange={(e) => setWaComposeMsg(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            </div>

            {waFeedback && (
              <div
                className={`p-3 rounded-lg border ${
                  waFeedback.ok
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                    : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                }`}
              >
                {waFeedback.text}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              {normalizeWhatsappDigits(waComposePhone) ? (
                <a
                  href={`https://wa.me/${normalizeWhatsappDigits(waComposePhone)}?text=${encodeURIComponent(waComposeMsg)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-600 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 font-medium"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{lang === 'bn' ? 'WhatsApp অ্যাপে পাঠান' : 'Open in WhatsApp'}</span>
                </a>
              ) : (
                <span className="text-slate-400">
                  {lang === 'bn' ? 'বৈধ নম্বর দিলে সরাসরি লিংক চালু হবে' : 'Enter valid digits for direct link'}
                </span>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setWaComposeItem(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={waSending}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {waSending
                      ? '...'
                      : lang === 'bn'
                        ? 'সংরক্ষণ ও API দিয়ে পাঠান'
                        : 'Save & Dispatch'}
                  </span>
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Individual User Permission Override Modal (Super Admin & School Admin within limits) */}
      {overrideTarget && (canManageSystem || canMutateUsers) && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-2xl w-full max-h-[88vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 text-xs">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-950 dark:text-white">
                  {lang === 'bn' ? 'ব্যক্তিগত অনুমতি নিয়ন্ত্রণ' : 'Individual User Permission Overrides'}
                </h3>
                <p className="text-[11px] text-slate-500">
                  {overrideTarget.label} · Role: {getCategoryLabel(overrideTarget.role, lang)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOverrideTarget(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!isPrimarySuperAdminUser && (
              <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-[11px]">
                {lang === 'bn'
                  ? 'স্কুল অ্যাডমিন শুধুমাত্র নিজের অনুমোদিত সীমার মধ্যে থাকা কাজগুলোর অনুমতি দিতে পারবেন। Super Admin-এর বিশেষ ক্ষমতা ও নিজের অনুমতি পরিবর্তন সুরক্ষিত।'
                  : 'School Admin can only grant permissions within their own authority. Super Admin privileges and self-modification are locked.'}
              </div>
            )}

            <div className="space-y-1.5">
              {PERMISSION_CATALOG.map((perm) => {
                const isLockedSuperPerm = perm.key === 'system_settings';
                const callerLacksPerm =
                  !isPrimarySuperAdminUser && !hasPermission(user, settings, perm.key);
                const isPermLocked = isLockedSuperPerm || callerLacksPerm;
                const roleHas = !isLockedSuperPerm && getRoleEffectivePermissions(overrideTarget.role, form).includes(perm.key);
                const ov = form.userPermissionOverrides?.[overrideTarget.key] || {};
                const mode: 'default' | 'allow' | 'deny' = isLockedSuperPerm
                  ? 'default'
                  : ov.allow?.includes(perm.key)
                    ? 'allow'
                    : ov.deny?.includes(perm.key)
                      ? 'deny'
                      : 'default';

                const setMode = (nextMode: 'default' | 'allow' | 'deny') => {
                  if (isLockedSuperPerm) return;
                  if (nextMode === 'allow' && callerLacksPerm) return;
                  setForm((prev) => {
                    const allOverrides = { ...(prev.userPermissionOverrides || {}) };
                    const cur = allOverrides[overrideTarget.key] || {};
                    const nextAllow = (cur.allow || []).filter((k) => k !== perm.key);
                    const nextDeny = (cur.deny || []).filter((k) => k !== perm.key);
                    if (nextMode === 'allow') nextAllow.push(perm.key);
                    if (nextMode === 'deny') nextDeny.push(perm.key);
                    if (nextAllow.length === 0 && nextDeny.length === 0) {
                      delete allOverrides[overrideTarget.key];
                    } else {
                      allOverrides[overrideTarget.key] = { allow: nextAllow, deny: nextDeny };
                    }
                    return { ...prev, userPermissionOverrides: allOverrides };
                  });
                };

                return (
                  <div
                    key={perm.key}
                    className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        {lang === 'bn' ? perm.labelBn : perm.labelEn}
                      </p>
                      <p className="text-[10px] text-slate-500">
                        {isLockedSuperPerm ? (
                          <strong className="text-amber-700 dark:text-amber-400">
                            {lang === 'bn'
                              ? 'শুধুমাত্র Primary Super Admin-এর জন্য সংরক্ষিত'
                              : 'Reserved strictly for Primary Super Admin'}
                          </strong>
                        ) : callerLacksPerm ? (
                          <strong className="text-slate-500">
                            {lang === 'bn'
                              ? 'আপনার অনুমোদিত সীমার বাইরে'
                              : 'Outside your authority'}
                          </strong>
                        ) : (
                          <>
                            {lang === 'bn' ? 'ডিফল্ট রোল:' : 'Role default:'}{' '}
                            <strong className={roleHas ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'}>
                              {roleHas ? (lang === 'bn' ? 'অনুমোদিত' : 'Allowed') : lang === 'bn' ? 'সীমাবদ্ধ' : 'Denied'}
                            </strong>
                          </>
                        )}
                      </p>
                    </div>
                    <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px]">
                      {(['default', 'allow', 'deny'] as const).map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          disabled={isLockedSuperPerm || (opt === 'allow' && isPermLocked)}
                          onClick={() => setMode(opt)}
                          className={`px-2.5 py-1 font-medium disabled:opacity-40 disabled:cursor-not-allowed ${
                            mode === opt
                              ? opt === 'allow'
                                ? 'bg-emerald-800 text-white'
                                : opt === 'deny'
                                  ? 'bg-rose-700 text-white'
                                  : 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900'
                              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {opt === 'default'
                            ? lang === 'bn'
                              ? 'ডিফল্ট'
                              : 'Default'
                            : opt === 'allow'
                              ? lang === 'bn'
                                ? 'যোগ (+)'
                                : 'Allow (+)'
                              : lang === 'bn'
                                ? 'বাতিল (-)'
                                : 'Deny (-)'}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setOverrideTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={saving || overrideBusy}
                onClick={() => {
                  const target = overrideTarget;
                  setOverrideTarget(null);
                  void handleSaveUserPermissionOverrides(
                    target.key,
                    form.userPermissionOverrides || {},
                    lang === 'bn'
                      ? `${target.label}-এর ব্যক্তিগত অনুমতি সংরক্ষিত হয়েছে।`
                      : `Saved custom permissions for ${target.label}.`
                  );
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving || overrideBusy ? '...' : lang === 'bn' ? 'সংরক্ষণ করুন' : 'Save User Permissions'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Super Admin Password Re-Verification Modal */}
      {reauthModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitReauthModal}
            className="max-w-md w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 text-xs shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-slate-950 dark:text-white flex items-center gap-2">
                  <Lock
                    className={`w-4 h-4 ${
                      reauthModal.danger
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  />
                  <span>{reauthModal.title}</span>
                </h3>
                <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                  {reauthModal.description}
                </p>
              </div>
              <button
                type="button"
                disabled={reauthSubmitting}
                onClick={() => setReauthModal(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block mb-1.5 font-medium text-slate-700 dark:text-slate-300">
                {lang === 'bn'
                  ? `Super Admin পাসওয়ার্ড (${user.email})`
                  : `Super Admin Password (${user.email})`}
              </label>
              <div className="relative">
                <input
                  autoFocus
                  required
                  type={reauthShowPass ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={reauthPassword}
                  onChange={(e) => setReauthPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-3 pr-10 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent font-mono"
                />
                <button
                  type="button"
                  onClick={() => setReauthShowPass((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  {reauthShowPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {reauthError && (
              <div className="p-2.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{reauthError}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                disabled={reauthSubmitting}
                onClick={() => setReauthModal(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={reauthSubmitting}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-white font-medium disabled:opacity-50 ${
                  reauthModal.danger
                    ? 'bg-rose-700 hover:bg-rose-600'
                    : 'bg-emerald-900 hover:bg-emerald-800'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>
                  {reauthSubmitting
                    ? lang === 'bn'
                      ? 'যাচাই হচ্ছে...'
                      : 'Verifying...'
                    : reauthModal.confirmLabel}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
