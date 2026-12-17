export const SCHOOL_ADMIN_DESK = 'school_admin_desk' as const;
export const HEAD_TEACHER_DESK = 'head_teacher_desk' as const;

export function toFirestoreSafeId(raw: unknown, fallbackPrefix?: string): string;
export function sanitizePlainText(raw?: unknown, maxLen?: number): string;
export function normalizePrefVolume(raw: unknown): number;
export function deriveDeskScope(participantUids?: string[]): string;
export function isSchoolAdminActor(actor: any): boolean;
export function isHeadTeacherActor(actor: any): boolean;
export function getActorDeskAliases(actor: any): string[];
export function canActorAccessConversation(conv: Record<string, any>, actor: any): boolean;
export function canActorAccessNotification(notif: Record<string, any>, actor: any): boolean;
export function isAutomaticInboxCategory(category?: string): boolean;
export function canCreateGroupChatCf(role: string, policy?: Record<string, any>): boolean;

export function toConversationDoc(c?: Record<string, any>): Record<string, any>;
export function toGroupMemberDoc(g?: Record<string, any>): Record<string, any>;
export function toMessageDoc(m?: Record<string, any>): Record<string, any>;
export function toClassBroadcastDoc(b?: Record<string, any>): Record<string, any>;
export function toSchoolAnnouncementDoc(a?: Record<string, any>): Record<string, any>;
export function toUserNotificationDoc(n?: Record<string, any>): Record<string, any>;
export function toPreferenceDoc(p?: Record<string, any>, uidOverride?: string): Record<string, any>;
export function toBlockedUserDoc(b?: Record<string, any>): Record<string, any>;
export function toMuteSettingDoc(m?: Record<string, any>): Record<string, any>;
export function toDeviceTokenDoc(d?: Record<string, any>): Record<string, any>;
export function toDeliveryLogDoc(l?: Record<string, any>): Record<string, any>;

export function normalizeClassToken(val?: unknown): string;
export function resolveAuthoritativeTeacherClasses(actor: any, snap?: Record<string, any>, fsUsers?: Record<string, any>[]): string[];
export function resolveVerifiedParentsMap(snap?: Record<string, any>, fsUsers?: Record<string, any>[]): {
  byStudent: Map<string, Array<{ uid: string; name: string; email?: string; source: string }>>;
  byParentUid: Map<string, { uid: string; name: string; email?: string; linkedStudentIds: string[] }>;
  validParentUserIds: Set<string>;
};
export function resolveVerifiedRecipientsForStudents(
  studentsList: Record<string, any>[],
  snap?: Record<string, any>,
  fsUsers?: Record<string, any>[],
  includeParents?: boolean
): {
  studentUids: string[];
  guardianUids: string[];
  recipientUids: string[];
  recipientCount: number;
  skippedUnlinkedStudents: number;
};
export function canTeacherDirectMessageTarget(
  actor: any,
  targetUid: string,
  targetRole: string,
  snap?: Record<string, any>,
  fsUsers?: Record<string, any>[]
): { allowed: boolean; error?: string };
export function hasDuplicateNotification(existingNotifs: Record<string, any>[], duplicateKey: string, recipientUid?: string): boolean;

export function fetchAllFsUsersBestEffort(fsAuth: any): Promise<Record<string, any>[]>;
export function queryActorConversationsFromFs(fsAuth: any, actor: any): Promise<{ ok: boolean; docs: Record<string, any>[] }>;
export function queryConversationMessagesPaginated(params: {
  fsAuth: any;
  snap?: Record<string, any>;
  actor: any;
  conversationId: string;
  cursor?: string;
  limit?: number;
}): Promise<{
  conversationId: string;
  messages: Record<string, any>[];
  hasMore: boolean;
  nextCursor: string | null;
  count: number;
}>;
export function queryActorNotificationsPaginated(params: {
  fsAuth: any;
  snap?: Record<string, any>;
  actor: any;
  cursor?: string;
  limit?: number;
  category?: string;
}): Promise<{
  notifications: Record<string, any>[];
  hasMore: boolean;
  nextCursor: string | null;
}>;
export function stampDeliveredReceipts(params: {
  fsAuth: any;
  snap?: Record<string, any>;
  actor: any;
  messages?: Record<string, any>[];
}): Promise<{
  messages: Record<string, any>[];
  stampedIds: string[];
  nextSnap: Record<string, any> | null;
}>;
export function markConversationMessagesSeen(params: {
  fsAuth: any;
  snap?: Record<string, any>;
  conversationId: string;
  actor: any;
  nowIso?: string;
}): Promise<{
  seenPatches: Map<string, Record<string, any>>;
  fsWrites: Record<string, any>[];
}>;
export function queryMessengerDeltaSync(params: {
  fsAuth: any;
  snap?: Record<string, any>;
  actor: any;
  since?: string;
}): Promise<{
  ok: boolean;
  since: string;
  syncTimestamp: string;
  conversations: Record<string, any>[];
  messages: Record<string, any>[];
  groupMembers?: Record<string, any>[];
  notifications: Record<string, any>[];
  blockedUsers: Record<string, any>[];
  preferences: Record<string, any> | null;
  _stampedSnap?: Record<string, any> | null;
}>;
export function runHistoricalBackfill(params: {
  fsAuth: any;
  snap?: Record<string, any>;
  writeSnap?: (next: Record<string, any>) => void;
  dryRun?: boolean;
}): Promise<Record<string, any>>;
export function syncMessengerWritesBestEffort(
  fsAuth: any,
  writes?: Record<string, any>[]
): Promise<{ ok: boolean; written?: number; duplicate?: boolean; skipped?: boolean }>;
