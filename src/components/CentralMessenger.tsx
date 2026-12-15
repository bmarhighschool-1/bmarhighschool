import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Bell,
  BellOff,
  Building2,
  CheckCheck,
  Clock,
  Info,
  Lock,
  Megaphone,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  UserPlus,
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
  MAX_MESSENGER_WORDS,
  MESSENGER_CATEGORY_LIST,
  validateTextOnlyMessage,
} from '../lib/messagePolicy';
import {
  playMessengerSound,
  SOUND_PRESET_OPTIONS,
  unlockMessengerAudio,
} from '../lib/messengerSound';
import {
  enqueuePendingMessengerMessage,
  listPendingMessengerMessages,
  removePendingMessengerMessage,
  type PendingMessengerMessage,
} from '../lib/offlineSync';
import type {
  BlockedUserRecord,
  CentralMessengerBootstrapResponse,
  GroupMemberRecord,
  Language,
  MessageMuteSetting,
  MessengerCategory,
  MessengerConversation,
  MessengerDirectoryUser,
  MessengerMessageItem,
  MessengerSoundPreset,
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
  initialCategory?: MessengerCategory;
  initialConversationId?: string;
  onRefresh: () => Promise<void>;
  getAuthHeaders: () => Promise<Record<string, string>>;
}

type MessengerTab = 'inbox' | 'chats' | 'groups' | 'broadcast' | 'settings';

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
  initialCategory = 'all',
  initialConversationId = '',
  onRefresh,
  getAuthHeaders,
}) => {
  const [activeTab, setActiveTab] = useState<MessengerTab>('inbox');
  const [selectedCategory, setSelectedCategory] = useState<MessengerCategory>(initialCategory);
  const [selectedConvId, setSelectedConvId] = useState<string>(initialConversationId);
  const [searchTerm, setSearchTerm] = useState('');
  const [composerText, setComposerText] = useState('');
  const [composerError, setComposerError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [pendingOfflineMsgs, setPendingOfflineMsgs] = useState<PendingMessengerMessage[]>([]);

  // New group modal
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupMembers, setNewGroupMembers] = useState<string[]>([]);

  // Group member management
  const [showManageGroup, setShowManageGroup] = useState(false);
  const [addMemberUid, setAddMemberUid] = useState('');

  // Broadcast state
  const [broadcastClass, setBroadcastClass] = useState('');
  const [broadcastSection, setBroadcastSection] = useState('');
  const [broadcastIncludeParents, setBroadcastIncludeParents] = useState(true);

  // Block confirmation state
  const [confirmBlockTarget, setConfirmBlockTarget] = useState<{
    uid: string;
    name: string;
    role: string;
  } | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedCategory(initialCategory || 'all');
      if (initialConversationId) {
        setSelectedConvId(initialConversationId);
        const conv = bootstrap?.conversations?.find((c) => c.id === initialConversationId);
        if (conv?.type === 'group') setActiveTab('groups');
        else if (conv?.type === 'class_broadcast') setActiveTab('broadcast');
        else setActiveTab('chats');
      } else {
        setActiveTab('inbox');
      }
      void listPendingMessengerMessages().then(setPendingOfflineMsgs);
    }
  }, [open, initialCategory, initialConversationId, bootstrap?.conversations]);

  const conversations = useMemo(() => bootstrap?.conversations || [], [bootstrap?.conversations]);
  const messages = useMemo(() => bootstrap?.messages || [], [bootstrap?.messages]);
  const groupMembers = useMemo(() => bootstrap?.groupMembers || [], [bootstrap?.groupMembers]);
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
  const preferences: NotificationPreferenceDoc | null =
    bootstrap?.notificationPreference || null;

  const soundEnabled = preferences?.soundEnabled !== false;
  const soundPreset: MessengerSoundPreset =
    preferences?.soundPreset || preferences?.selectedPreset || 'default_chime';
  const soundVolume = typeof preferences?.volume === 'number' ? preferences.volume : 0.75;
  const muteAll = Boolean(preferences?.muteAll);
  const mutedCategories = useMemo(
    () => preferences?.mutedCategories || [],
    [preferences?.mutedCategories]
  );

  useEffect(() => {
    if (open) {
      void listPendingMessengerMessages().then(setPendingOfflineMsgs);
    }
  }, [open, bootstrap]);

  // Compute unread counts across categories
  const unreadCountsByCategory = useMemo(() => {
    const map: Record<string, number> = { all: 0, unread: 0, read: 0 };
    for (const n of notifications) {
      if (!n.read) {
        map.all = (map.all || 0) + 1;
        map.unread = (map.unread || 0) + 1;
        map[n.category] = (map[n.category] || 0) + 1;
      } else {
        map.read = (map.read || 0) + 1;
      }
    }
    for (const c of conversations) {
      const cUnread = Number(c.unreadByUid?.[user.uid] || 0);
      if (cUnread > 0) {
        const cat = c.type === 'group' ? 'group' : c.type === 'class_broadcast' ? 'class_broadcast' : 'personal';
        map.all = (map.all || 0) + cUnread;
        map.unread = (map.unread || 0) + cUnread;
        map[cat] = (map[cat] || 0) + cUnread;
      }
    }
    return map;
  }, [notifications, conversations, user.uid]);

  // Filtered Inbox items
  const filteredNotifications = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return notifications
      .filter((n) => {
        if (selectedCategory === 'unread') return !n.read;
        if (selectedCategory === 'read') return n.read;
        if (selectedCategory === 'failed') return n.deliveryStatus === 'Failed' || n.pushStatus === 'Failed';
        if (selectedCategory !== 'all') return n.category === selectedCategory;
        return true;
      })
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
  }, [notifications, selectedCategory, searchTerm]);

  const personalConvs = useMemo(
    () =>
      conversations
        .filter((c) => c.type === 'direct')
        .sort(
          (a, b) =>
            new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime()
        ),
    [conversations]
  );

  const groupConvs = useMemo(
    () =>
      conversations
        .filter((c) => c.type === 'group')
        .sort(
          (a, b) =>
            new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime()
        ),
    [conversations]
  );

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
        eventTime: p.clientCreatedAt,
        serverSyncTime: '',
        pendingOffline: true,
        createdAt: p.clientCreatedAt,
      }));
    const seen = new Set(serverMsgs.map((m) => m.clientMessageId || m.id));
    const merged = [
      ...serverMsgs,
      ...localQueued.filter((l) => !seen.has(l.clientMessageId || l.id)),
    ];
    return merged.sort(
      (a, b) =>
        new Date(a.eventTime || a.serverSyncTime || a.createdAt || 0).getTime() -
        new Date(b.eventTime || b.serverSyncTime || b.createdAt || 0).getTime()
    );
  }, [selectedConvId, messages, pendingOfflineMsgs, user]);

  useEffect(() => {
    if (selectedConvMessages.length > 0) {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [selectedConvMessages.length, selectedConvId]);

  const allowedContacts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return directory.filter((entry) => {
      if (entry.uid === user.uid) return false;
      if (!canInitiatePersonalChat(user.role, entry.role, settings.notificationPolicy)) {
        return false;
      }
      if (!q) return true;
      return (
        entry.nameBn.toLowerCase().includes(q) ||
        entry.nameEn.toLowerCase().includes(q) ||
        String(entry.role).toLowerCase().includes(q) ||
        (entry.className || '').toLowerCase().includes(q)
      );
    });
  }, [directory, user.uid, user.role, settings.notificationPolicy, searchTerm]);

  const otherParticipantForDm = useMemo(() => {
    if (!selectedConv || selectedConv.type !== 'direct') return null;
    const otherUid = selectedConv.participantUids.find((u) => u !== user.uid);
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
  }, [selectedConv, user.uid, directory, lang]);

  const isOtherBlocked = useMemo(() => {
    if (!otherParticipantForDm) return false;
    return blockedUsers.some(
      (b) => b.active !== false && b.blockerUid === user.uid && b.blockedUid === otherParticipantForDm.uid
    );
  }, [blockedUsers, otherParticipantForDm, user.uid]);

  const isConvMuted = useCallback(
    (targetId: string) => {
      const m = muteSettings.find((x) => x.targetId === targetId);
      if (!m || (m.soundEnabled !== false && !m.muted)) return false;
      if (m.mutedUntil && new Date(m.mutedUntil).getTime() < Date.now()) return false;
      return true;
    },
    [muteSettings]
  );

  // Teacher Class Broadcast available classes
  const availableBroadcastClasses = useMemo(() => {
    const allClasses = Array.from(
      new Set([
        ...Object.keys(settings.classSubjects || {}),
        ...students.map((s) => s.className).filter(Boolean),
      ])
    ).sort();
    if (['super_admin', 'school_admin', 'head_teacher'].includes(user.role)) {
      return allClasses;
    }
    const assigned = user.assignedClasses || bootstrap?.actor?.assignedClasses || [];
    return assigned.length > 0 ? allClasses.filter((c) => assigned.includes(c)) : [];
  }, [settings.classSubjects, students, user.role, user.assignedClasses, bootstrap?.actor?.assignedClasses]);

  useEffect(() => {
    if (!broadcastClass && availableBroadcastClasses.length > 0) {
      setBroadcastClass(availableBroadcastClasses[0]);
    }
  }, [broadcastClass, availableBroadcastClasses]);

  const availableBroadcastSections = useMemo(() => {
    if (!broadcastClass) return [];
    return Array.from(
      new Set(
        students
          .filter((s) => s.className === broadcastClass)
          .map((s) => s.section)
          .filter(Boolean)
      )
    ).sort();
  }, [students, broadcastClass]);

  const broadcastRecipientPreview = useMemo(() => {
    if (!broadcastClass) return { studentCount: 0, parentCount: 0, total: 0 };
    const matched = students.filter(
      (s) =>
        s.status === 'Active' &&
        s.className === broadcastClass &&
        (!broadcastSection || s.section === broadcastSection)
    );
    const parentUids = new Set(
      matched
        .filter((s) => Boolean(s.parentUid || s.guardianName))
        .map((s) => s.parentUid || `parent_${s.id}`)
    );
    const allowParentCopy =
      broadcastIncludeParents &&
      settings.notificationPolicy?.allowTeacherClassBroadcastParentCopy !== false;
    const parentCount = allowParentCopy ? parentUids.size : 0;
    return {
      studentCount: matched.length,
      parentCount,
      total: matched.length + parentCount,
    };
  }, [students, broadcastClass, broadcastSection, broadcastIncludeParents, settings.notificationPolicy]);

  const wordCount = useMemo(() => countUnicodeWords(composerText), [composerText]);
  const textValidation = useMemo(() => validateTextOnlyMessage(composerText), [composerText]);
  const isOverWordLimit = wordCount > MAX_MESSENGER_WORDS;
  const isNearWordLimit = wordCount >= 180 && wordCount <= MAX_MESSENGER_WORDS;

  const markRead = async (payload: {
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
      await onRefresh();
    } catch {
      // ignore offline
    }
  };

  const handleOpenConversation = async (conv: MessengerConversation) => {
    setSelectedConvId(conv.id);
    setComposerError(null);
    if ((conv.unreadByUid?.[user.uid] || 0) > 0) {
      void markRead({ conversationId: conv.id });
    }
  };

  const handleOpenPersonalContact = async (contact: MessengerDirectoryUser) => {
    setStatusNotice(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/central-messenger/conversation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          type: 'direct',
          targetUid: contact.uid,
          targetRole: contact.role,
          targetName: lang === 'bn' ? contact.nameBn || contact.nameEn : contact.nameEn || contact.nameBn,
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
          text: resJson.error || (lang === 'bn' ? 'কথোপকথন শুরু করা যায়নি।' : 'Failed to start chat.'),
        });
        return;
      }
      await onRefresh();
      setSelectedConvId(resJson.conversation.id);
      setActiveTab('chats');
    } catch {
      setStatusNotice({
        ok: false,
        text: lang === 'bn' ? 'অফলাইন বা নেটওয়ার্ক ত্রুটি।' : 'Network/offline error.',
      });
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim() || newGroupMembers.length === 0) return;
    try {
      const participantNames: Record<string, string> = {};
      for (const uid of newGroupMembers) {
        const d = directory.find((x) => x.uid === uid);
        if (d) participantNames[uid] = lang === 'bn' ? d.nameBn || d.nameEn : d.nameEn || d.nameBn;
      }
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/central-messenger/conversation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          type: 'group',
          title: newGroupName.trim(),
          memberUids: newGroupMembers,
          participantNames,
        }),
      });
      const resJson = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        conversation?: MessengerConversation;
        error?: string;
      };
      if (!resp.ok || !resJson.ok || !resJson.conversation) {
        setStatusNotice({ ok: false, text: resJson.error || 'Failed to create group.' });
        return;
      }
      setShowCreateGroup(false);
      setNewGroupName('');
      setNewGroupMembers([]);
      await onRefresh();
      setSelectedConvId(resJson.conversation.id);
      setActiveTab('groups');
    } catch {
      setStatusNotice({ ok: false, text: 'Network error creating group.' });
    }
  };

  const handleGroupMemberAction = async (
    action: 'add' | 'remove' | 'set_moderator',
    targetUid: string,
    isModerator?: boolean
  ) => {
    if (!selectedConv) return;
    const found = directory.find((d) => d.uid === targetUid);
    const targetName = found
      ? lang === 'bn'
        ? found.nameBn || found.nameEn
        : found.nameEn || found.nameBn
      : targetUid;
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/central-messenger/group-member', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          groupId: selectedConv.id,
          action,
          targetUid,
          targetName,
          isModerator,
        }),
      });
      const resJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!resp.ok || !resJson.ok) {
        setStatusNotice({ ok: false, text: resJson.error || 'Action failed' });
        return;
      }
      setAddMemberUid('');
      await onRefresh();
    } catch {
      setStatusNotice({ ok: false, text: 'Network error' });
    }
  };

  const handleSendTextMessage = async (e: React.FormEvent) => {
    e.preventDefault();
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

    const isBroadcastMode = activeTab === 'broadcast';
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

    const queueOffline = async () => {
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
        setComposerError(resJson.error || `Error ${resp.status}`);
        return;
      }
      await removePendingMessengerMessage(clientMessageId).catch(() => {});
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
      await onRefresh();
      if (resJson.conversation?.id && isBroadcastMode) {
        setSelectedConvId(resJson.conversation.id);
      }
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
      await onRefresh();
    } catch {
      setStatusNotice({ ok: false, text: 'Network error' });
    }
  };

  const handleUpdateSoundPref = async (patch: {
    soundEnabled?: boolean;
    soundPreset?: MessengerSoundPreset;
    volume?: number;
    muteAll?: boolean;
    mutedCategories?: string[];
  }) => {
    try {
      const headers = await getAuthHeaders();
      await fetch('/api/central-messenger/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          soundEnabled: patch.soundEnabled !== undefined ? patch.soundEnabled : soundEnabled,
          soundPreset: patch.soundPreset ?? soundPreset,
          volume: patch.volume !== undefined ? patch.volume : soundVolume,
          muteAll: patch.muteAll !== undefined ? patch.muteAll : muteAll,
          mutedCategories: patch.mutedCategories ?? mutedCategories,
        }),
      });
      await onRefresh();
    } catch {
      // ignore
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
      await fetch('/api/central-messenger/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          soundEnabled,
          soundPreset,
          volume: soundVolume,
          muteAll,
          mutedCategories,
          muteTarget: {
            targetType,
            targetId,
            unmute: currentlyMuted,
            durationMinutes: durationHours ? durationHours * 60 : 0,
            mutePush: !currentlyMuted,
          },
        }),
      });
      await onRefresh();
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

  const currentGroupMembers: GroupMemberRecord[] = selectedConv
    ? groupMembers.filter(
        (m) => (m.groupId || m.conversationId) === selectedConv.id
      )
    : [];
  const myGroupMembership = currentGroupMembers.find(
    (m) => (m.uid || m.userUid) === user.uid
  );
  const canManageSelectedGroup = Boolean(
    ['super_admin', 'school_admin', 'head_teacher'].includes(user.role) ||
      myGroupMembership?.role === 'admin' ||
      myGroupMembership?.role === 'moderator' ||
      myGroupMembership?.groupRole === 'admin' ||
      myGroupMembership?.groupRole === 'moderator'
  );

  const renderTextComposer = (placeholderBn: string, placeholderEn: string, disabled?: boolean) => (
    <form
      onSubmit={(e) => void handleSendTextMessage(e)}
      className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2 shrink-0"
    >
      {composerError && (
        <div className="px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-[11px] flex items-center gap-1.5">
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
        onPaste={handleDropOrPasteCheck}
        onDrop={handleDropOrPasteCheck}
        onDragOver={(e) => e.preventDefault()}
        placeholder={lang === 'bn' ? placeholderBn : placeholderEn}
        className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white resize-none focus:outline-none focus:ring-2 focus:ring-emerald-700"
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2">
          <span
            className={`font-mono font-semibold ${
              isOverWordLimit
                ? 'text-rose-600 dark:text-rose-400'
                : isNearWordLimit
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-slate-500'
            }`}
          >
            {wordCount} / {MAX_MESSENGER_WORDS} {lang === 'bn' ? 'শব্দ' : 'Words'}
          </span>
          {isOverWordLimit && (
            <span className="text-rose-600 dark:text-rose-400 font-medium">
              {lang === 'bn' ? '(২০০ শব্দের সীমা অতিক্রম করেছে!)' : '(Exceeds 200 words!)'}
            </span>
          )}
          <span className="hidden sm:inline text-slate-400">
            · {lang === 'bn' ? 'শুধু টেক্সট (ফাইল/ছবি নয়)' : 'Text-only'}
          </span>
        </div>
        <button
          type="submit"
          disabled={disabled || sending || !textValidation.ok}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-900 hover:bg-emerald-800 text-white text-xs font-semibold disabled:opacity-40"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{sending ? '...' : lang === 'bn' ? 'পাঠান' : 'Send'}</span>
        </button>
      </div>
    </form>
  );

  return (
    <div
      className="fixed inset-0 sm:inset-auto sm:bottom-4 sm:right-4 sm:w-[780px] sm:max-w-[95vw] sm:h-[640px] sm:max-h-[88vh] z-50 flex flex-col bg-white dark:bg-slate-950 sm:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
      onClick={() => unlockMessengerAudio()}
    >
      {/* Top Header */}
      <div className="bg-emerald-900 text-white px-4 py-3 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <MessageCircle className="w-5 h-5 text-emerald-200 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-sm font-bold truncate">
              {lang === 'bn' ? 'কেন্দ্রীয় স্কুল মেসেঞ্জার' : 'Central School Messenger'}
            </h2>
            <p className="text-[11px] text-emerald-200 truncate">
              {lang === 'bn' ? settings.nameBn : settings.nameEn} ·{' '}
              {lang === 'bn' ? 'শুধু টেক্সট (সর্বোচ্চ ২০০ শব্দ)' : 'Text-Only (Max 200 Words)'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {pendingOfflineMsgs.length > 0 && (
            <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-300/40 text-amber-100 text-[10px] font-semibold">
              {pendingOfflineMsgs.length} Offline
            </span>
          )}
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={loading || isOffline}
            aria-label="Refresh Messenger"
            className="p-1.5 rounded-lg hover:bg-emerald-800 text-emerald-100 disabled:opacity-40"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Messenger"
            className="p-1.5 rounded-lg hover:bg-emerald-800 text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Primary Tabs */}
      <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center gap-1.5 overflow-x-auto shrink-0">
        {(
          [
            ['inbox', lang === 'bn' ? 'ইনবক্স ও এলার্ট' : 'Inbox & Alerts', unreadCountsByCategory.all || 0],
            ['chats', lang === 'bn' ? 'ব্যক্তিগত চ্যাট' : 'Personal Chats', unreadCountsByCategory.personal || 0],
            ['groups', lang === 'bn' ? 'গ্রুপ মেসেজ' : 'Groups', unreadCountsByCategory.group || 0],
            ...(canSendClassBroadcast(user.role)
              ? [['broadcast', lang === 'bn' ? 'ক্লাস ব্রডকাস্ট' : 'Class Broadcast', 0] as const]
              : []),
            ['settings', lang === 'bn' ? 'সাউন্ড ও ব্লক' : 'Sound & Block', 0],
          ] as const
        ).map(([tabKey, label, badge]) => (
          <button
            key={tabKey}
            type="button"
            onClick={() => {
              setActiveTab(tabKey);
              setStatusNotice(null);
              setComposerError(null);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
              activeTab === tabKey
                ? 'bg-emerald-900 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            <span>{label}</span>
            {badge > 0 && (
              <span className="px-1.5 py-0.2 rounded bg-rose-600 text-white text-[10px]">
                {badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {statusNotice && (
        <div
          className={`mx-3 mt-2 px-3 py-2 rounded-lg text-xs flex items-center justify-between gap-2 shrink-0 ${
            statusNotice.ok
              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800'
              : 'bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800'
          }`}
        >
          <span>{statusNotice.text}</span>
          <button type="button" onClick={() => setStatusNotice(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* TAB 1: INBOX & ALL 19 CATEGORIES */}
      {activeTab === 'inbox' && (
        <div className="flex-1 min-h-0 flex flex-col">
          {/* Search + Mark All Read */}
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2 shrink-0">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder={lang === 'bn' ? 'বার্তা খুঁজুন...' : 'Search messages...'}
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent text-xs"
              />
            </div>
            {(unreadCountsByCategory.all || 0) > 0 && (
              <button
                type="button"
                onClick={() => void markRead({ markAll: true })}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <CheckCheck className="w-3.5 h-3.5 text-emerald-700" />
                <span>{lang === 'bn' ? 'সব পঠিত' : 'Mark all read'}</span>
              </button>
            )}
          </div>

          {/* 19 Categories Filter */}
          <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto shrink-0">
            {MESSENGER_CATEGORY_LIST.map((cat) => {
              const count = unreadCountsByCategory[cat.key] || 0;
              const active = selectedCategory === cat.key;
              return (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => setSelectedCategory(cat.key)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap border ${
                    active
                      ? 'bg-emerald-900 border-emerald-900 text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <span>{lang === 'bn' ? cat.labelBn : cat.labelEn}</span>
                  {count > 0 && (
                    <span
                      className={`px-1 rounded text-[10px] ${
                        active ? 'bg-emerald-700 text-white' : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Inbox Feed */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {filteredNotifications.map((item: UserNotificationItem) => {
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
                    if (item.conversationId) {
                      const c = conversations.find((x) => x.id === item.conversationId);
                      if (c) {
                        setSelectedConvId(c.id);
                        setActiveTab(
                          c.type === 'group'
                            ? 'groups'
                            : c.type === 'class_broadcast'
                              ? 'broadcast'
                              : 'chats'
                        );
                      }
                    }
                  }}
                  className={`p-3.5 cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-slate-900/70 ${
                    !item.read ? 'bg-emerald-50/60 dark:bg-emerald-950/20' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {!item.read && (
                        <span className="w-2 h-2 rounded-full bg-emerald-600 shrink-0" />
                      )}
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-semibold text-slate-700 dark:text-slate-300">
                        {catMeta ? (lang === 'bn' ? catMeta.labelBn : catMeta.labelEn) : item.category}
                      </span>
                      {isOfficial && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/60 text-[10px] font-bold text-emerald-900 dark:text-emerald-200">
                          <Building2 className="w-3 h-3" />
                          {item.senderName || settings.nameBn}
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-slate-500 whitespace-nowrap">
                      {item.eventTime
                        ? new Date(item.eventTime).toLocaleString(
                            lang === 'bn' ? 'bn-BD' : 'en-US',
                            { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                          )
                        : ''}
                    </span>
                  </div>
                  <h4 className="mt-1 text-xs font-bold text-slate-900 dark:text-white">
                    {lang === 'bn' ? item.titleBn || item.titleEn : item.titleEn || item.titleBn}
                  </h4>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 whitespace-pre-line break-words">
                    {lang === 'bn' ? item.bodyBn || item.bodyEn : item.bodyEn || item.bodyBn}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[10px] text-slate-500">
                    {!isOfficial && item.senderName && (
                      <span>
                        {lang === 'bn' ? 'প্রেরক:' : 'From:'} {item.senderName}
                      </span>
                    )}
                    {hasSyncLag && (
                      <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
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
            {filteredNotifications.length === 0 && (
              <div className="py-16 text-center text-xs text-slate-500">
                {lang === 'bn'
                  ? 'এই বিভাগে কোনো বার্তা বা নোটিফিকেশন নেই।'
                  : 'No messages or alerts in this category.'}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2 & 3: PERSONAL CHATS & GROUPS SPLIT VIEW */}
      {(activeTab === 'chats' || activeTab === 'groups') && (
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row">
          {/* Left Sidebar List */}
          <div
            className={`${
              selectedConvId ? 'hidden sm:flex' : 'flex'
            } sm:w-64 border-r border-slate-200 dark:border-slate-800 flex-col min-h-0 bg-slate-50/70 dark:bg-slate-900/40`}
          >
            <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={lang === 'bn' ? 'ব্যবহারকারী খুঁজুন...' : 'Find user/group...'}
                  className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
              {activeTab === 'groups' && canCreateGroupChat(user.role, settings.notificationPolicy) && (
                <button
                  type="button"
                  onClick={() => setShowCreateGroup(true)}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-900 text-white text-xs font-semibold hover:bg-emerald-800"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{lang === 'bn' ? 'নতুন গ্রুপ খুলুন' : 'New Group'}</span>
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {activeTab === 'chats' ? (
                <>
                  {personalConvs.map((c) => {
                    const unread = Number(c.unreadByUid?.[user.uid] || 0);
                    const otherUid = c.participantUids.find((u) => u !== user.uid) || '';
                    const other = directory.find((d) => d.uid === otherUid);
                    const displayTitle = other
                      ? lang === 'bn'
                        ? other.nameBn || other.nameEn
                        : other.nameEn || other.nameBn
                      : c.participantNames?.[otherUid] || c.title;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => void handleOpenConversation(c)}
                        className={`w-full text-left p-2.5 hover:bg-white dark:hover:bg-slate-900 transition-colors ${
                          selectedConvId === c.id ? 'bg-white dark:bg-slate-900 font-semibold' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs text-slate-900 dark:text-white truncate">
                            {displayTitle}
                          </span>
                          {unread > 0 && (
                            <span className="px-1.5 rounded bg-rose-600 text-white text-[10px]">
                              {unread}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {c.lastMessageText || other?.role || ''}
                        </p>
                      </button>
                    );
                  })}
                  <div className="px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800/80 text-[10px] font-bold uppercase text-slate-500">
                    {lang === 'bn' ? 'অনুমোদিত ব্যবহারকারী' : 'Allowed Contacts'}
                  </div>
                  {allowedContacts.map((contact) => (
                    <button
                      key={contact.uid}
                      type="button"
                      onClick={() => void handleOpenPersonalContact(contact)}
                      className="w-full text-left p-2.5 hover:bg-white dark:hover:bg-slate-900 transition-colors"
                    >
                      <div className="text-xs font-medium text-slate-900 dark:text-white truncate">
                        {lang === 'bn' ? contact.nameBn || contact.nameEn : contact.nameEn || contact.nameBn}
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">
                        {contact.role}
                        {contact.className ? ` · ${contact.className}` : ''}
                      </div>
                    </button>
                  ))}
                  {allowedContacts.length === 0 && personalConvs.length === 0 && (
                    <div className="p-4 text-center text-xs text-slate-500">
                      {lang === 'bn' ? 'অনুমোদিত কোনো প্রাপক পাওয়া যায়নি।' : 'No permitted contacts found.'}
                    </div>
                  )}
                </>
              ) : (
                <>
                  {groupConvs.map((g) => {
                    const unread = Number(g.unreadByUid?.[user.uid] || 0);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => void handleOpenConversation(g)}
                        className={`w-full text-left p-2.5 hover:bg-white dark:hover:bg-slate-900 transition-colors ${
                          selectedConvId === g.id ? 'bg-white dark:bg-slate-900 font-semibold' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs text-slate-900 dark:text-white truncate">
                            {g.title}
                          </span>
                          {unread > 0 && (
                            <span className="px-1.5 rounded bg-rose-600 text-white text-[10px]">
                              {unread}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {g.participantUids.length} {lang === 'bn' ? 'সদস্য' : 'members'} ·{' '}
                          {g.lastMessageText || ''}
                        </p>
                      </button>
                    );
                  })}
                  {groupConvs.length === 0 && (
                    <div className="p-4 text-center text-xs text-slate-500">
                      {lang === 'bn' ? 'কোনো গ্রুপ চ্যাট নেই।' : 'No group chats yet.'}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Right Conversation Thread */}
          <div
            className={`${
              selectedConvId ? 'flex' : 'hidden sm:flex'
            } flex-1 min-w-0 flex-col min-h-0`}
          >
            {selectedConv ? (
              <>
                <div className="p-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => setSelectedConvId('')}
                      className="sm:hidden px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs"
                    >
                      ←
                    </button>
                    <div className="min-w-0">
                      <h3 className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {otherParticipantForDm?.name || selectedConv.title}
                      </h3>
                      <p className="text-[10px] text-slate-500 truncate">
                        {selectedConv.type === 'group'
                          ? `${currentGroupMembers.length} ${lang === 'bn' ? 'সদস্য' : 'members'}`
                          : otherParticipantForDm?.role || selectedConv.type}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        void handleToggleMuteTarget(
                          'conversation',
                          selectedConv.id,
                          isConvMuted(selectedConv.id),
                          isConvMuted(selectedConv.id) ? null : 24
                        )
                      }
                      title={lang === 'bn' ? 'মিউট টগল করুন' : 'Toggle Mute'}
                      className={`p-1.5 rounded-lg border text-xs ${
                        isConvMuted(selectedConv.id)
                          ? 'border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {isConvMuted(selectedConv.id) ? (
                        <BellOff className="w-3.5 h-3.5" />
                      ) : (
                        <Bell className="w-3.5 h-3.5" />
                      )}
                    </button>
                    {selectedConv.type === 'group' && (
                      <button
                        type="button"
                        onClick={() => setShowManageGroup((v) => !v)}
                        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium"
                      >
                        <Users className="w-3.5 h-3.5" />
                        <span>{lang === 'bn' ? 'সদস্য' : 'Members'}</span>
                      </button>
                    )}
                    {selectedConv.type === 'direct' && otherParticipantForDm && (
                      <button
                        type="button"
                        onClick={() => {
                          if (isOtherBlocked) {
                            void handleToggleBlock(
                              otherParticipantForDm.uid,
                              false,
                              otherParticipantForDm.name,
                              otherParticipantForDm.role
                            );
                          } else {
                            setConfirmBlockTarget({
                              uid: otherParticipantForDm.uid,
                              name: otherParticipantForDm.name,
                              role: otherParticipantForDm.role,
                            });
                          }
                        }}
                        className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11px] font-medium ${
                          isOtherBlocked
                            ? 'border-emerald-300 text-emerald-800 bg-emerald-50'
                            : 'border-rose-200 text-rose-700 hover:bg-rose-50'
                        }`}
                      >
                        <Ban className="w-3.5 h-3.5" />
                        <span>{isOtherBlocked ? 'Unblock' : 'Block'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Group Member Drawer */}
                {showManageGroup && selectedConv.type === 'group' && (
                  <div className="p-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 space-y-2 text-xs max-h-48 overflow-y-auto">
                    <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center justify-between">
                      <span>{lang === 'bn' ? 'গ্রুপ সদস্য তালিকা' : 'Group Members'}</span>
                      <button type="button" onClick={() => setShowManageGroup(false)}>
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {canManageSelectedGroup && (
                      <div className="flex gap-1.5">
                        <select
                          value={addMemberUid}
                          onChange={(e) => setAddMemberUid(e.target.value)}
                          className="flex-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        >
                          <option value="">
                            {lang === 'bn' ? '-- সদস্য যোগ করুন --' : '-- Add Member --'}
                          </option>
                          {directory
                            .filter(
                              (d) =>
                                !currentGroupMembers.some((m) => (m.uid || m.userUid) === d.uid) &&
                                d.role !== 'student' &&
                                d.role !== 'parent'
                            )
                            .map((d) => (
                              <option key={d.uid} value={d.uid}>
                                {lang === 'bn' ? d.nameBn || d.nameEn : d.nameEn || d.nameBn} ({d.role})
                              </option>
                            ))}
                        </select>
                        <button
                          type="button"
                          disabled={!addMemberUid}
                          onClick={() => void handleGroupMemberAction('add', addMemberUid)}
                          className="px-2.5 py-1 rounded bg-emerald-900 text-white font-semibold disabled:opacity-40"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                    <div className="space-y-1">
                      {currentGroupMembers.map((m) => {
                        const mUid = m.uid || m.userUid || '';
                        const isMod = m.role === 'moderator' || m.groupRole === 'moderator';
                        return (
                          <div
                            key={m.id}
                            className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                          >
                            <span className="truncate">
                              {m.displayName}{' '}
                              <span className="text-[10px] text-slate-500">
                                ({m.groupRole || m.role})
                              </span>
                            </span>
                            {canManageSelectedGroup && mUid !== user.uid && (
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleGroupMemberAction('set_moderator', mUid, !isMod)
                                  }
                                  className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[10px]"
                                >
                                  {isMod ? 'Demote' : 'Mod'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleGroupMemberAction('remove', mUid)}
                                  className="px-1.5 py-0.5 rounded text-rose-600 hover:bg-rose-50 text-[10px]"
                                >
                                  {lang === 'bn' ? 'বাদ' : 'Remove'}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Messages */}
                <div className="flex-1 overflow-y-auto p-3 space-y-2.5 bg-slate-50/40 dark:bg-slate-950">
                  {selectedConvMessages.map((msg) => {
                    const isMine = msg.senderUid === user.uid;
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                      >
                        <div
                          className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-xs shadow-xs ${
                            isMine
                              ? 'bg-emerald-900 text-white'
                              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {!isMine && (
                            <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 mb-0.5">
                              {msg.senderName}
                            </div>
                          )}
                          <p className="whitespace-pre-line break-words leading-relaxed">
                            {msg.text}
                          </p>
                          <div
                            className={`mt-1 flex items-center justify-end gap-1.5 text-[10px] ${
                              isMine ? 'text-emerald-200' : 'text-slate-400'
                            }`}
                          >
                            <span>
                              {msg.eventTime || msg.createdAt
                                ? new Date(msg.eventTime || msg.createdAt).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })
                                : ''}
                            </span>
                            {msg.pendingOffline && (
                              <span className="px-1 rounded bg-amber-500/30 text-amber-100">
                                Pending Sync
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {selectedConvMessages.length === 0 && (
                    <div className="py-12 text-center text-xs text-slate-500">
                      {lang === 'bn'
                        ? 'এখনও কোনো বার্তা নেই। লিখিত বার্তা পাঠিয়ে কথোপকথন শুরু করুন।'
                        : 'No messages yet. Start the text-only conversation below.'}
                    </div>
                  )}
                  <div ref={threadEndRef} />
                </div>

                {isOtherBlocked ? (
                  <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200 flex items-center justify-between">
                    <span>
                      {lang === 'bn'
                        ? 'আপনি এই ব্যবহারকারীকে ব্লক করেছেন। বার্তা পাঠাতে আগে Unblock করুন।'
                        : 'You blocked this user. Unblock to send personal messages.'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        otherParticipantForDm &&
                        void handleToggleBlock(otherParticipantForDm.uid, false)
                      }
                      className="px-3 py-1 rounded bg-rose-700 text-white font-semibold"
                    >
                      Unblock
                    </button>
                  </div>
                ) : (
                  renderTextComposer(
                    'শুধুমাত্র লিখিত টেক্সট মেসেজ লিখুন (সর্বোচ্চ ২০০ শব্দ)...',
                    'Type text-only message (max 200 words)...'
                  )
                )}
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-slate-500 gap-2">
                <MessageCircle className="w-8 h-8 text-slate-300" />
                <p>
                  {lang === 'bn'
                    ? 'বাম পাশ থেকে কোনো কথোপকথন বা ব্যবহারকারী নির্বাচন করুন।'
                    : 'Select a conversation or contact from the left panel.'}
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: TEACHER CLASS BROADCAST (Separate from Group Chat) */}
      {activeTab === 'broadcast' && canSendClassBroadcast(user.role) && (
        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
          <div className="p-4 space-y-4">
            <div className="p-3 rounded-xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-xs text-sky-900 dark:text-sky-200 flex items-start gap-2">
              <Megaphone className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">
                  {lang === 'bn'
                    ? 'শিক্ষকের অনুমোদিত ক্লাস ব্রডকাস্ট (গ্রুপ চ্যাট থেকে আলাদা)'
                    : 'Teacher Assigned Class Broadcast (Separate from Group Chat)'}
                </div>
                <p className="text-[11px] opacity-90 mt-0.5">
                  {lang === 'bn'
                    ? 'শুধুমাত্র আপনার অনুমোদিত ক্লাসের শিক্ষার্থী ও (নীতিমালা অনুযায়ী) অভিভাবকদের কাছে একসঙ্গে টেক্সট বার্তা পাঠান।'
                    : 'Send text-only announcements strictly to your assigned classes and optionally their linked parents.'}
                </p>
              </div>
            </div>

            {availableBroadcastClasses.length === 0 ? (
              <div className="p-6 text-center rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs">
                {lang === 'bn'
                  ? 'আপনার অ্যাকাউন্টে এখনো কোনো Assigned Class নির্ধারণ করা হয়নি।'
                  : 'No assigned classes are configured on your teacher account.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block mb-1 font-medium">
                    {lang === 'bn' ? 'অনুমোদিত ক্লাস' : 'Assigned Class'}
                  </label>
                  <select
                    value={broadcastClass}
                    onChange={(e) => {
                      setBroadcastClass(e.target.value);
                      setBroadcastSection('');
                    }}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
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
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="">{lang === 'bn' ? 'সকল সেকশন' : 'All Sections'}</option>
                    {availableBroadcastSections.map((sec) => (
                      <option key={sec} value={sec}>
                        {sec}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50">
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
                  <span className="font-bold text-emerald-800 dark:text-emerald-400">
                    {lang === 'bn'
                      ? `প্রাপক সংখ্যা: ${broadcastRecipientPreview.total} (${broadcastRecipientPreview.studentCount} শিক্ষার্থী + ${broadcastRecipientPreview.parentCount} অভিভাবক)`
                      : `Recipients: ${broadcastRecipientPreview.total} (${broadcastRecipientPreview.studentCount} students + ${broadcastRecipientPreview.parentCount} parents)`}
                  </span>
                </div>
              </div>
            )}

            {/* Recent Class Broadcast History */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300">
                {lang === 'bn' ? 'সাম্প্রতিক ক্লাস ব্রডকাস্ট' : 'Recent Class Broadcasts'}
              </h4>
              <div className="space-y-2 max-h-40 overflow-y-auto">
                {(bootstrap?.classBroadcasts || []).map((c) => (
                  <div
                    key={c.id}
                    className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs bg-white dark:bg-slate-900"
                  >
                    <div className="flex items-center justify-between font-semibold">
                      <span>
                        {c.className}
                        {c.section ? ` (${c.section})` : ''} — {c.recipientCount}{' '}
                        {lang === 'bn' ? 'প্রাপক' : 'recipients'}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {c.createdAt ? new Date(c.createdAt).toLocaleString() : ''}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300 mt-1">{c.text}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
          {availableBroadcastClasses.length > 0 &&
            renderTextComposer(
              'ক্লাসের সকল শিক্ষার্থীর জন্য লিখিত ব্রডকাস্ট বার্তা লিখুন (সর্বোচ্চ ২০০ শব্দ)...',
              'Write class broadcast message (text-only, max 200 words)...'
            )}
        </div>
      )}

      {/* TAB 5: SOUND SETTINGS & BLOCKED USERS */}
      {activeTab === 'settings' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-5 text-xs">
          {/* Sound Controls */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-white dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
                {soundEnabled && !muteAll ? (
                  <Volume2 className="w-4 h-4 text-emerald-700" />
                ) : (
                  <VolumeX className="w-4 h-4 text-slate-400" />
                )}
                <span>{lang === 'bn' ? 'নোটিফিকেশন সাউন্ড সেটিংস' : 'Sound & Mute Settings'}</span>
              </div>
              <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={soundEnabled}
                  onChange={(e) => void handleUpdateSoundPref({ soundEnabled: e.target.checked })}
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
                      void handleUpdateSoundPref({ soundPreset: preset });
                      void playMessengerSound(preset, Math.round(soundVolume * 100));
                    }}
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent"
                  >
                    {SOUND_PRESET_OPTIONS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {lang === 'bn' ? p.labelBn : p.labelEn}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void playMessengerSound(soundPreset, Math.round(soundVolume * 100))}
                    className="px-3 py-1.5 rounded-lg border border-emerald-700 text-emerald-800 dark:text-emerald-300 font-semibold"
                  >
                    {lang === 'bn' ? 'শুনুন' : 'Test'}
                  </button>
                </div>
              </div>

              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'ভলিউম' : 'Volume'} ({Math.round(soundVolume * 100)}%)
                </label>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.1}
                  value={soundVolume}
                  onChange={(e) =>
                    void handleUpdateSoundPref({ volume: Number(e.target.value) })
                  }
                  className="w-full"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 cursor-pointer text-amber-800 dark:text-amber-300 font-medium">
              <input
                type="checkbox"
                checked={muteAll}
                onChange={(e) => void handleUpdateSoundPref({ muteAll: e.target.checked })}
              />
              <span>
                {lang === 'bn' ? 'সকল সাউন্ড সাময়িকভাবে নিঃশব্দ (Mute All)' : 'Mute All Sounds'}
              </span>
            </label>

            <div>
              <div className="font-medium mb-1.5">
                {lang === 'bn' ? 'বিভাগভিত্তিক সাউন্ড মিউট:' : 'Mute Sounds by Category:'}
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
                        void handleUpdateSoundPref({ mutedCategories: Array.from(cur) });
                      }}
                      className={`px-2 py-1 rounded border text-[11px] ${
                        muted
                          ? 'bg-amber-100 border-amber-300 text-amber-900'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {muted ? '🔇 ' : '🔔 '}
                      {lang === 'bn' ? cat.labelBn : cat.labelEn}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 flex items-start gap-2">
              <Info className="w-4 h-4 shrink-0 text-sky-600 mt-0.5" />
              <span>
                {lang === 'bn'
                  ? 'নোট: ব্রাউজারের নিয়ম অনুযায়ী ইন-অ্যাপ সাউন্ড প্রথম ক্লিকের পর বাজে এবং অ্যাপ/ট্যাব সম্পূর্ণ বন্ধ থাকলে ডিভাইসের OS/ব্যাটারি সেভার নিয়ম অনুযায়ী সিস্টেম নোটিফিকেশন টোন বাজবে।'
                  : 'Note: Browser autoplay rules activate in-app sound after user interaction; when backgrounded/closed, system push tone depends on device OS and battery optimization settings.'}
              </span>
            </div>
          </div>

          {/* Blocked Users Management */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-white dark:bg-slate-900">
            <div className="flex items-center gap-2 font-bold text-sm text-slate-900 dark:text-white">
              <ShieldAlert className="w-4 h-4 text-rose-600" />
              <span>{lang === 'bn' ? 'ব্লক করা ব্যবহারকারী (Blocked Users)' : 'Blocked Users'}</span>
            </div>
            <p className="text-[11px] text-slate-500">
              {lang === 'bn'
                ? 'ব্লক করলে ব্যক্তিগত মেসেজ, পপআপ ও সাউন্ড বন্ধ হবে। তবে পূর্বের ইতিহাস সংরক্ষিত থাকবে এবং অফিসিয়াল স্কুল ঘোষণা বা সিস্টেম এলার্ট বন্ধ হবে না।'
                : 'Blocking stops personal messages, popups, and sound from that user while preserving chat history and keeping Official School Announcements & System Alerts active.'}
            </p>
            {blockedUsers.filter((b) => b.active !== false && b.blockerUid === user.uid).length === 0 ? (
              <div className="py-4 text-center text-slate-400">
                {lang === 'bn' ? 'কোনো ব্যবহারকারী ব্লক করা নেই।' : 'No blocked users.'}
              </div>
            ) : (
              <div className="space-y-2">
                {blockedUsers
                  .filter((b) => b.active !== false && b.blockerUid === user.uid)
                  .map((b) => (
                    <div
                      key={b.id}
                      className="flex items-center justify-between p-2.5 rounded-lg border border-slate-200 dark:border-slate-800"
                    >
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {b.blockedName || b.blockedUid}
                        </div>
                        <div className="text-[10px] text-slate-500">{b.blockedRole}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleToggleBlock(b.blockedUid, false)}
                        className="px-3 py-1 rounded-lg border border-emerald-700 text-emerald-800 dark:text-emerald-300 font-semibold"
                      >
                        Unblock
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* CREATE GROUP MODAL */}
      {showCreateGroup && (
        <div className="fixed inset-0 z-[70] bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCreateGroup(e)}
            className="max-w-md w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">
                {lang === 'bn' ? 'নতুন গ্রুপ তৈরি করুন' : 'Create Group Chat'}
              </h3>
              <button type="button" onClick={() => setShowCreateGroup(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'গ্রুপের নাম' : 'Group Name'}
              </label>
              <input
                required
                type="text"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder={lang === 'bn' ? 'যেমন: শিক্ষক সমন্বয় গ্রুপ' : 'e.g. Teachers Room'}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent"
              />
            </div>
            <div>
              <label className="block mb-1 font-medium">
                {lang === 'bn' ? 'সদস্য নির্বাচন করুন' : 'Select Members'}
              </label>
              <div className="max-h-48 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-lg p-2 space-y-1">
                {directory
                  .filter(
                    (d) => d.uid !== user.uid && d.role !== 'student' && d.role !== 'parent'
                  )
                  .map((d) => {
                    const checked = newGroupMembers.includes(d.uid);
                    return (
                      <label
                        key={d.uid}
                        className="flex items-center gap-2 px-2 py-1 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setNewGroupMembers((prev) => [...prev, d.uid]);
                            } else {
                              setNewGroupMembers((prev) => prev.filter((x) => x !== d.uid));
                            }
                          }}
                        />
                        <span>
                          {lang === 'bn' ? d.nameBn || d.nameEn : d.nameEn || d.nameBn}{' '}
                          <span className="text-slate-400">({d.role})</span>
                        </span>
                      </label>
                    );
                  })}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateGroup(false)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700"
              >
                {lang === 'bn' ? 'বাতিল' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={!newGroupName.trim() || newGroupMembers.length === 0}
                className="px-4 py-1.5 rounded-lg bg-emerald-900 text-white font-semibold disabled:opacity-40"
              >
                {lang === 'bn' ? 'তৈরি করুন' : 'Create'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* BLOCK CONFIRMATION MODAL */}
      {confirmBlockTarget && (
        <div className="fixed inset-0 z-[70] bg-slate-950/60 flex items-center justify-center p-4">
          <div className="max-w-sm w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs">
            <div className="flex items-center gap-2 text-rose-700 font-bold text-sm">
              <Lock className="w-4 h-4" />
              <span>
                {lang === 'bn'
                  ? `${confirmBlockTarget.name}-কে ব্লক করবেন?`
                  : `Block ${confirmBlockTarget.name}?`}
              </span>
            </div>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              {lang === 'bn'
                ? 'ব্লক করলে ব্যক্তিগত মেসেজ, পপআপ এবং সাউন্ড বন্ধ থাকবে। তবে পুরোনো কথোপকথনের ইতিহাস মুছবে না এবং স্কুলের অফিসিয়াল ঘোষণা বা জরুরি সিস্টেম এলার্ট স্বাভাবিকভাবেই চালু থাকবে।'
                : 'Personal messages, popups, and sound from this user will be suppressed. Past message history remains visible, and Official School Announcements / System Alerts remain unaffected.'}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmBlockTarget(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700"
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
