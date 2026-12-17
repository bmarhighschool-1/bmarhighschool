import type { Language, SchoolNotificationPolicy, UserRole } from '../types/school';

export const MAX_MESSAGE_WORDS = 200;
export const MAX_MESSENGER_WORDS = MAX_MESSAGE_WORDS;
export const MAX_MESSAGE_CHARS = 3000;

export type MessengerCenterCategory =
  | 'all'
  | 'unread'
  | 'read'
  | 'personal'
  | 'group'
  | 'class_broadcast'
  | 'official_announcement'
  | 'system'
  | 'gate_in'
  | 'gate_out'
  | 'attendance'
  | 'class_absence'
  | 'school_absence'
  | 'daily_evaluation'
  | 'homework'
  | 'notice'
  | 'fees'
  | 'results'
  | 'failed';

export interface MessengerCategoryMeta {
  key: MessengerCenterCategory;
  labelBn: string;
  labelEn: string;
}

export const MESSENGER_CATEGORY_LIST: MessengerCategoryMeta[] = [
  { key: 'all', labelBn: 'সব বার্তা', labelEn: 'All Messages' },
  { key: 'unread', labelBn: 'অপঠিত (Unread)', labelEn: 'Unread' },
  { key: 'read', labelBn: 'পঠিত (Read)', labelEn: 'Read' },
  { key: 'personal', labelBn: 'ব্যক্তিগত (Personal)', labelEn: 'Personal' },
  { key: 'group', labelBn: 'গ্রুপ চ্যাট (Group)', labelEn: 'Group' },
  { key: 'class_broadcast', labelBn: 'ক্লাস ব্রডকাস্ট', labelEn: 'Class Broadcast' },
  { key: 'official_announcement', labelBn: 'অফিসিয়াল স্কুল বার্তা', labelEn: 'Official School' },
  { key: 'system', labelBn: 'সিস্টেম বার্তা', labelEn: 'System' },
  { key: 'gate_in', labelBn: 'গেট ইন (Gate In)', labelEn: 'Gate In' },
  { key: 'gate_out', labelBn: 'গেট আউট (Gate Out)', labelEn: 'Gate Out' },
  { key: 'attendance', labelBn: 'উপস্থিতি (Attendance)', labelEn: 'Attendance' },
  { key: 'class_absence', labelBn: 'ক্লাস অনুপস্থিতি', labelEn: 'Class Absence' },
  { key: 'school_absence', labelBn: 'স্কুল অনুপস্থিতি', labelEn: 'School Absence' },
  { key: 'daily_evaluation', labelBn: 'দৈনিক মূল্যায়ন', labelEn: 'Daily Evaluation' },
  { key: 'homework', labelBn: 'বাড়ির কাজ (Homework)', labelEn: 'Homework' },
  { key: 'notice', labelBn: 'নোটিশ (Notice)', labelEn: 'Notice' },
  { key: 'fees', labelBn: 'ফি ও পেমেন্ট (Fees)', labelEn: 'Fees' },
  { key: 'results', labelBn: 'পরীক্ষার ফলাফল (Results)', labelEn: 'Results' },
  { key: 'failed', labelBn: 'ব্যর্থ ডেলিভারি (Failed)', labelEn: 'Failed Delivery' },
];

export function normalizePlainTextWhitespace(raw: string): string {
  return String(raw || '')
    .replace(/\u200B|\u200C|\u200D|\uFEFF/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function countUnicodeWords(raw: string): number {
  const clean = normalizePlainTextWhitespace(raw);
  if (!clean) return 0;

  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    try {
      const seg = new (Intl as unknown as {
        Segmenter: new (
          locale: string | undefined,
          opts: { granularity: 'word' }
        ) => Iterable<{ isWordLike?: boolean; segment: string }>;
      }).Segmenter(undefined, { granularity: 'word' });
      let count = 0;
      for (const item of seg as unknown as {
        segment: string;
        isWordLike?: boolean;
      }[]) {
        if (item.isWordLike && item.segment.trim().length > 0) {
          count += 1;
        }
      }
      if (count > 0) return count;
    } catch {
      // Fallback below
    }
  }

  // Fallback supporting Bangla, Latin, Arabic/Indic marks & digits cleanly
  const tokens = clean.split(/[\s.,!?;:()\[\]{}"'“”‘’|/\\<>+=*~`^]+/).filter(Boolean);
  return tokens.length;
}

const DISALLOWED_HTML_OR_SCRIPT_RE =
  /<\s*\/?\s*(script|iframe|object|embed|svg|img|video|audio|source|style|link|meta|form|input|button|a|div|span|p|br|hr|table|body|html|head)\b[^>]*>|<\s*!--|javascript:|vbscript:|data\s*:|on(?:click|load|error|mouseover|focus|blur|submit|input|change)\s*=|<\/?[a-zA-Z][a-zA-Z0-9:-]*(\s+[^>]*)?>/i;

export interface TextValidationResult {
  ok: boolean;
  text: string;
  wordCount: number;
  errorCode?:
    | 'empty'
    | 'too_many_words'
    | 'too_long_chars'
    | 'html_or_script_blocked'
    | 'attachment_not_allowed';
  errorBn?: string;
  errorEn?: string;
}

export function validateTextOnlyMessage(raw: unknown, maxWords = MAX_MESSAGE_WORDS): TextValidationResult {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      text: '',
      wordCount: 0,
      errorCode: 'empty',
      errorBn: 'শুধুমাত্র লিখিত টেক্সট বার্তা গ্রহণযোগ্য।',
      errorEn: 'Only plain written text messages are allowed.',
    };
  }

  const normalized = normalizePlainTextWhitespace(raw);
  if (!normalized) {
    return {
      ok: false,
      text: '',
      wordCount: 0,
      errorCode: 'empty',
      errorBn: 'মেসেজ খালি রাখা যাবে না।',
      errorEn: 'Message cannot be empty.',
    };
  }

  if (DISALLOWED_HTML_OR_SCRIPT_RE.test(raw) || DISALLOWED_HTML_OR_SCRIPT_RE.test(normalized)) {
    return {
      ok: false,
      text: normalized,
      wordCount: countUnicodeWords(normalized),
      errorCode: 'html_or_script_blocked',
      errorBn: 'মেসেজে কোনো HTML, Script বা Executable কোড পাঠানো যাবে না।',
      errorEn: 'HTML tags, scripts, or executable code are strictly blocked.',
    };
  }

  if (normalized.length > MAX_MESSAGE_CHARS) {
    return {
      ok: false,
      text: normalized,
      wordCount: countUnicodeWords(normalized),
      errorCode: 'too_long_chars',
      errorBn: `বার্তাটি সর্বোচ্চ ${MAX_MESSAGE_CHARS} অক্ষরের মধ্যে হতে হবে।`,
      errorEn: `Message must not exceed ${MAX_MESSAGE_CHARS} characters.`,
    };
  }

  const wordCount = countUnicodeWords(normalized);
  if (wordCount > maxWords) {
    return {
      ok: false,
      text: normalized,
      wordCount,
      errorCode: 'too_many_words',
      errorBn: `মেসেজ সর্বোচ্চ ${maxWords} শব্দের হতে পারবে (বর্তমানে ${wordCount} শব্দ)।`,
      errorEn: `Message cannot exceed ${maxWords} words (currently ${wordCount} words).`,
    };
  }

  return {
    ok: true,
    text: normalized,
    wordCount,
  };
}

export function sanitizePlainTextDisplay(raw: unknown, maxLen = MAX_MESSAGE_CHARS): string {
  const str = String(raw ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/javascript:/gi, '')
    .replace(/data\s*:/gi, '');
  return normalizePlainTextWhitespace(str).slice(0, maxLen);
}

export function hasClipboardOrDragFiles(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.files && dataTransfer.files.length > 0) return true;
  if (dataTransfer.items) {
    for (let i = 0; i < dataTransfer.items.length; i += 1) {
      const item = dataTransfer.items[i];
      if (item.kind === 'file' || /^image\/|^video\/|^audio\/|^application\//i.test(item.type || '')) {
        return true;
      }
    }
  }
  return false;
}

const ADMIN_ROLES = new Set<UserRole>(['super_admin', 'school_admin', 'head_teacher']);
const TEACHER_ROLES = new Set<UserRole>(['teacher', 'head_teacher', 'school_admin', 'super_admin']);
const STAFF_OR_TEACHER_ROLES = new Set<UserRole>([
  'super_admin',
  'school_admin',
  'head_teacher',
  'teacher',
  'staff',
  'accountant',
  'receptionist',
]);

export function canInitiatePersonalChat(
  senderRole: UserRole | string,
  targetRole: UserRole | string,
  policy?: SchoolNotificationPolicy | null
): boolean {
  const sRole = senderRole as UserRole;
  const tRole = targetRole as UserRole;
  if (sRole === 'scanner' || tRole === 'scanner') return false;
  if (sRole === 'super_admin') return true;
  if (ADMIN_ROLES.has(sRole)) {
    return true;
  }

  const allowS2S = policy?.allowStudentToStudent !== false;
  const allowS2T = policy?.allowStudentToTeacher !== false;
  const allowP2T = policy?.allowParentToTeacher !== false;

  if (sRole === 'student') {
    if (tRole === 'student') return allowS2S;
    if (TEACHER_ROLES.has(tRole)) return allowS2T;
    return false;
  }

  if (sRole === 'parent') {
    if (ADMIN_ROLES.has(tRole)) return true;
    if (tRole === 'teacher') return allowP2T;
    return false;
  }

  if (sRole === 'teacher') {
    if (tRole === 'student' || tRole === 'parent' || STAFF_OR_TEACHER_ROLES.has(tRole)) {
      return true;
    }
    return false;
  }

  if (STAFF_OR_TEACHER_ROLES.has(sRole)) {
    return STAFF_OR_TEACHER_ROLES.has(tRole);
  }

  return false;
}

export function normalizeClassToken(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^class[\s_-]*/i, '')
    .replace(/\s+/g, '');
}

export function canCreateGroupChat(
  role?: UserRole | string,
  policy?: SchoolNotificationPolicy | null
): boolean {
  if (!role || role === 'scanner' || role === 'parent') return false;
  if (ADMIN_ROLES.has(role as UserRole)) return true;
  if (STAFF_OR_TEACHER_ROLES.has(role as UserRole)) {
    return policy?.allowStaffGroupChat !== false;
  }
  if (role === 'student') {
    return Boolean(policy?.allowStudentClassGroup);
  }
  return false;
}

export function isAutomaticInboxCategory(category: string | undefined | null): boolean {
  const clean = String(category || '').trim().toLowerCase();
  if (!clean) return true;
  return clean !== 'personal' && clean !== 'group';
}

export function canSendClassBroadcast(role: UserRole | string): boolean {
  return ADMIN_ROLES.has(role as UserRole) || role === 'teacher';
}

export function canSendOfficialAnnouncement(role: UserRole | string): boolean {
  return ADMIN_ROLES.has(role as UserRole);
}

export function getWordCounterText(wordCount: number, lang: Language): string {
  return lang === 'bn'
    ? `${wordCount} / ${MAX_MESSAGE_WORDS} শব্দ`
    : `${wordCount} / ${MAX_MESSAGE_WORDS} Words`;
}

export function makeDirectConversationId(uidA: string, uidB: string): string {
  const cleanA = String(uidA || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 56);
  const cleanB = String(uidB || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 56);
  const pair = [cleanA, cleanB].sort();
  return `dm_${pair[0]}__${pair[1]}`.slice(0, 128);
}
