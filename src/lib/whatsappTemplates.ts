import type {
  MessageTypeAdminConfig,
  MessageTypePolicyKey,
  MessengerCategory,
  SchoolNotificationPolicy,
  SchoolSettings,
  WhatsAppTemplates,
} from '../types/school';

export const STANDARD_SCHOOL_SUBJECTS: string[] = [
  'বাংলা',
  'বাংলা ১ম পত্র',
  'বাংলা ২য় পত্র',
  'ইংরেজি',
  'ইংরেজি ১ম পত্র',
  'ইংরেজি ২য় পত্র',
  'গণিত',
  'সাধারণ গণিত',
  'উচ্চতর গণিত',
  'বিজ্ঞান',
  'সাধারণ বিজ্ঞান',
  'পদার্থবিজ্ঞান',
  'রসায়ন',
  'জীববিজ্ঞান',
  'তথ্য ও যোগাযোগ প্রযুক্তি',
  'বাংলাদেশ ও বিশ্বপরিচয়',
  'ইসলাম ও নৈতিক শিক্ষা',
  'হিন্দুধর্ম ও নৈতিক শিক্ষা',
  'বৌদ্ধধর্ম ও নৈতিক শিক্ষা',
  'খ্রিস্টধর্ম ও নৈতিক শিক্ষা',
  'কৃষিশিক্ষা',
  'গার্হস্থ্য বিজ্ঞান',
  'ইতিহাস ও বিশ্বসভ্যতা',
  'ভূগোল ও পরিবেশ',
  'পৌরনীতি ও নাগরিকতা',
  'অর্থনীতি',
  'হিসাববিজ্ঞান',
  'ব্যবসায় উদ্যোগ',
  'ফিন্যান্স ও ব্যাংকিং',
  'শারীরিক শিক্ষা ও স্বাস্থ্য',
  'চারু ও কারুকলা',
  'কর্ম ও জীবনমুখী শিক্ষা',
];

export const DEFAULT_WHATSAPP_TEMPLATES: Required<WhatsAppTemplates> = {
  studentEntryBn:
    'প্রিয় অভিভাবক, আপনার সন্তান {name} আজ {date} {time}-এ {school}-এ প্রবেশ করেছে।',
  studentExitBn:
    'প্রিয় অভিভাবক, আপনার সন্তান {name} আজ {time}-এ স্কুল ত্যাগ করেছে।{evaluationSummary}',
  staffScanBn:
    'স্কুল এলার্ট: {name} ({designation}) আজ {date} {time}-এ {school}-এ {action} স্ক্যান করেছেন।',
  homeworkIncompleteBn:
    'আপনার সন্তান {name}, {date}-এ {subject} বিষয়ের বাড়ির কাজ সম্পন্ন করেনি। শিক্ষক: {teacher}। বিস্তারিত দেখতে অ্যাপ খুলুন।',
  classAbsentGuardianBn:
    'আপনার সন্তান {name} {date} {subject} ক্লাশে অনুপস্থিত।',
  classAbsentHeadBn:
    '{className} {section} {studentCode} {roll} {name} ক্লাশে অনুপস্থিত।',
  examResultBn:
    'পরীক্ষার ফলাফল: {name} ({className}) {examName}-এর {subject} বিষয়ে {marks}/{fullMarks} (গ্রেড: {grade}, GPA: {gpa}) অর্জন করেছে।',
  feeUpdateBn:
    'ফি রসিদ ({receiptNo}): {name} ({className})-এর {month} {feeType} বাবদ ৳{paid} জমা হয়েছে। অবস্থা: {status}।',
  noticeAlertBn:
    'নতুন নোটিশ: {title}। প্রকাশের তারিখ: {date}।',
  directMessageBn:
    '[{subject}] {body} — {sender}',
};

export interface WhatsAppTemplateMeta {
  key: keyof WhatsAppTemplates;
  labelBn: string;
  labelEn: string;
  placeholders: string[];
}

export const WHATSAPP_TEMPLATE_META: WhatsAppTemplateMeta[] = [
  {
    key: 'studentEntryBn',
    labelBn: '১. শিক্ষার্থী গেটে প্রবেশ (QR Entry)',
    labelEn: '1. Student Gate Entry (QR)',
    placeholders: ['{name}', '{date}', '{time}', '{school}', '{className}', '{section}', '{roll}', '{studentCode}'],
  },
  {
    key: 'studentExitBn',
    labelBn: '২. শিক্ষার্থী গেট প্রস্থান ও মূল্যায়ন (QR Exit)',
    labelEn: '2. Student Gate Exit & Evaluation',
    placeholders: ['{name}', '{date}', '{time}', '{school}', '{evaluationSummary}'],
  },
  {
    key: 'staffScanBn',
    labelBn: '৩. শিক্ষক ও কর্মচারী QR স্ক্যান এলার্ট',
    labelEn: '3. Teacher & Staff QR Scan Alert',
    placeholders: ['{name}', '{designation}', '{date}', '{time}', '{school}', '{action}'],
  },
  {
    key: 'homeworkIncompleteBn',
    labelBn: '৪. বাড়ির কাজ অসম্পন্ন এলার্ট (দৈনিক মূল্যায়ন)',
    labelEn: '4. Homework Incomplete Alert',
    placeholders: ['{name}', '{date}', '{subject}', '{teacher}', '{className}', '{section}', '{roll}'],
  },
  {
    key: 'classAbsentGuardianBn',
    labelBn: '৫. ক্লাসে অনুপস্থিত এলার্ট (অভিভাবককে)',
    labelEn: '5. Class Absent Alert (Guardian)',
    placeholders: ['{name}', '{date}', '{subject}', '{className}', '{section}', '{roll}', '{studentCode}', '{teacher}'],
  },
  {
    key: 'classAbsentHeadBn',
    labelBn: '৬. স্কুলে প্রবেশ করেও ক্লাসে অনুপস্থিত এলার্ট (প্রধান শিক্ষককে)',
    labelEn: '6. Present at Gate but Absent in Class (Head Teacher)',
    placeholders: ['{className}', '{section}', '{studentCode}', '{roll}', '{name}', '{date}', '{subject}', '{school}'],
  },
  {
    key: 'examResultBn',
    labelBn: '৭. পরীক্ষার ফলাফল প্রকাশ এলার্ট',
    labelEn: '7. Exam Results Published Alert',
    placeholders: ['{name}', '{className}', '{examName}', '{subject}', '{marks}', '{fullMarks}', '{grade}', '{gpa}', '{school}'],
  },
  {
    key: 'feeUpdateBn',
    labelBn: '৮. বেতন ও ফি রসিদ আপডেট এলার্ট',
    labelEn: '8. Tuition & Fee Payment Update',
    placeholders: ['{name}', '{className}', '{feeType}', '{month}', '{paid}', '{due}', '{status}', '{receiptNo}', '{school}'],
  },
  {
    key: 'noticeAlertBn',
    labelBn: '৯. নতুন নোটিশ প্রকাশ এলার্ট',
    labelEn: '9. Notice Publication Alert',
    placeholders: ['{title}', '{date}', '{category}', '{audience}', '{school}'],
  },
  {
    key: 'directMessageBn',
    labelBn: '১০. সরাসরি বার্তা (শিক্ষক/কর্মচারী/শিক্ষার্থী)',
    labelEn: '10. Direct Portal Message',
    placeholders: ['{subject}', '{body}', '{sender}', '{recipient}', '{school}'],
  },
];

export const DEFAULT_SCHOOL_CLASSES: string[] = [
  'Class 6',
  'Class 7',
  'Class 8',
  'Class 9',
  'Class 10',
];

export function mapWhatsappKeyToCentralPolicy(
  key: keyof WhatsAppTemplates
): MessageTypePolicyKey {
  switch (key) {
    case 'studentEntryBn':
      return 'gate_in';
    case 'studentExitBn':
      return 'gate_out';
    case 'staffScanBn':
      return 'staff_scan';
    case 'homeworkIncompleteBn':
      return 'homework_incomplete';
    case 'classAbsentGuardianBn':
      return 'class_absence_guardian';
    case 'classAbsentHeadBn':
      return 'class_absence_head';
    case 'examResultBn':
      return 'exam_result';
    case 'feeUpdateBn':
      return 'fee_update';
    case 'noticeAlertBn':
      return 'notice_alert';
    case 'directMessageBn':
    default:
      return 'direct_message';
  }
}

export function isWhatsappTemplateEnabled(
  key: keyof WhatsAppTemplates,
  settings: SchoolSettings | undefined
): boolean {
  if (!settings?.whatsappEnabled) return false;
  const policyKey = mapWhatsappKeyToCentralPolicy(key);
  const policyCfg = settings.notificationPolicy?.messageTypes?.[policyKey];
  if (policyCfg && policyCfg.enabled === false) return false;
  if (policyCfg && policyCfg.enabled === true) return true;
  return !settings.whatsappTemplatesDisabled?.[key];
}

export function isAnyChannelTemplateEnabled(
  key: keyof WhatsAppTemplates,
  settings: SchoolSettings | undefined
): boolean {
  const policyKey = mapWhatsappKeyToCentralPolicy(key);
  const policyCfg = settings?.notificationPolicy?.messageTypes?.[policyKey];
  if (policyCfg) {
    if (policyCfg.enabled === false) return false;
    if (policyCfg.enabled === true) return true;
  }
  if (settings?.whatsappTemplatesDisabled?.[key]) {
    return false;
  }
  // Built-in Central Messenger inbox is always enabled unless explicitly turned off by Admin policy
  return true;
}

export function getSchoolClassOptions(
  settings?: SchoolSettings,
  students?: { className?: string }[],
  extras?: (string | undefined)[]
): string[] {
  const set = new Set<string>(DEFAULT_SCHOOL_CLASSES);
  if (settings?.classSubjects) {
    Object.keys(settings.classSubjects).forEach((cls) => {
      const clean = cls.trim();
      if (clean) set.add(clean);
    });
  }
  students?.forEach((s) => {
    const clean = (s.className || '').trim();
    if (clean) set.add(clean);
  });
  extras?.forEach((ex) => {
    const clean = (ex || '').trim();
    if (clean) set.add(clean);
  });
  return Array.from(set);
}

export function getConfiguredSubjectsEntry(
  settings: SchoolSettings | undefined,
  className: string
): string[] | null {
  if (!settings?.classSubjects || !className.trim()) return null;
  const target = className.trim();
  if (Array.isArray(settings.classSubjects[target])) {
    return settings.classSubjects[target].map((s) => s.trim()).filter(Boolean);
  }
  const lower = target.toLowerCase();
  for (const [k, list] of Object.entries(settings.classSubjects)) {
    if (k.trim().toLowerCase() === lower && Array.isArray(list)) {
      return list.map((s) => s.trim()).filter(Boolean);
    }
  }
  return null;
}

export function getSubjectsForClass(
  settings: SchoolSettings | undefined,
  className: string,
  fallbackExtras?: (string | undefined)[]
): string[] {
  const configured = getConfiguredSubjectsEntry(settings, className);
  if (configured && configured.length > 0) {
    return Array.from(new Set(configured));
  }
  const set = new Set<string>(STANDARD_SCHOOL_SUBJECTS);
  fallbackExtras?.forEach((ex) => {
    const clean = (ex || '').trim();
    if (clean) set.add(clean);
  });
  return Array.from(set);
}

export function getAllConfiguredSubjects(settings: SchoolSettings | undefined): string[] {
  const set = new Set<string>(STANDARD_SCHOOL_SUBJECTS);
  if (settings?.classSubjects) {
    Object.values(settings.classSubjects).forEach((list) => {
      if (Array.isArray(list)) {
        list.forEach((s) => {
          const clean = s.trim();
          if (clean) set.add(clean);
        });
      }
    });
  }
  return Array.from(set);
}

export function formatWhatsappTemplate(
  key: keyof WhatsAppTemplates,
  settings: SchoolSettings | undefined,
  vars: Record<string, string | undefined>
): string {
  const policyKey = mapWhatsappKeyToCentralPolicy(key);
  const policyTpl = settings?.notificationPolicy?.messageTypes?.[policyKey]?.templateBn;
  const custom = settings?.whatsappTemplates?.[key];
  const raw =
    (policyTpl && policyTpl.trim()) ||
    (custom && custom.trim()) ||
    DEFAULT_WHATSAPP_TEMPLATES[key];
  return raw.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, token: string) => {
    const val = vars[token];
    return val !== undefined && val !== null ? String(val) : '';
  }).replace(/\s{2,}/g, ' ').trim();
}

export interface CentralMessageTypeMeta {
  key: MessageTypePolicyKey;
  legacyWhatsappKey?: keyof WhatsAppTemplates;
  labelBn: string;
  labelEn: string;
  defaultTemplateBn: string;
  defaultTemplateEn: string;
  defaultRoles: string[];
  placeholders: string[];
  category: MessengerCategory;
}

export const CENTRAL_MESSAGE_TYPE_CATALOG: CentralMessageTypeMeta[] = [
  {
    key: 'gate_in',
    legacyWhatsappKey: 'studentEntryBn',
    labelBn: 'গেট ইন (Gate In - QR Entry)',
    labelEn: 'Gate In (QR Entry)',
    defaultTemplateBn: DEFAULT_WHATSAPP_TEMPLATES.studentEntryBn || '',
    defaultTemplateEn: 'Dear Guardian, your child {name} entered {school} on {date} at {time}.',
    defaultRoles: ['student', 'parent'],
    placeholders: ['{name}', '{date}', '{time}', '{school}', '{className}', '{section}', '{roll}', '{studentCode}'],
    category: 'gate_in',
  },
  {
    key: 'gate_out',
    legacyWhatsappKey: 'studentExitBn',
    labelBn: 'গেট আউট (Gate Out - QR Exit)',
    labelEn: 'Gate Out (QR Exit)',
    defaultTemplateBn: DEFAULT_WHATSAPP_TEMPLATES.studentExitBn || '',
    defaultTemplateEn: 'Dear Guardian, your child {name} exited {school} at {time}.{evaluationSummary}',
    defaultRoles: ['student', 'parent'],
    placeholders: ['{name}', '{date}', '{time}', '{school}', '{evaluationSummary}'],
    category: 'gate_out',
  },
  {
    key: 'staff_scan',
    legacyWhatsappKey: 'staffScanBn',
    labelBn: 'শিক্ষক ও স্টাফ QR স্ক্যান',
    labelEn: 'Teacher & Staff QR Scan',
    defaultTemplateBn: DEFAULT_WHATSAPP_TEMPLATES.staffScanBn || '',
    defaultTemplateEn: 'School Alert: {name} ({designation}) scanned {action} at {school} on {date} {time}.',
    defaultRoles: ['head_teacher', 'school_admin'],
    placeholders: ['{name}', '{designation}', '{date}', '{time}', '{school}', '{action}'],
    category: 'attendance',
  },
  {
    key: 'class_absence_guardian',
    legacyWhatsappKey: 'classAbsentGuardianBn',
    labelBn: 'ক্লাস অনুপস্থিতি (অভিভাবক ও শিক্ষার্থী)',
    labelEn: 'Class Absence (Guardian & Student)',
    defaultTemplateBn: DEFAULT_WHATSAPP_TEMPLATES.classAbsentGuardianBn || '',
    defaultTemplateEn: 'Absence Alert: {name} was absent from {subject} class on {date}.',
    defaultRoles: ['student', 'parent'],
    placeholders: ['{name}', '{date}', '{subject}', '{className}', '{section}', '{roll}', '{studentCode}', '{teacher}'],
    category: 'class_absence',
  },
  {
    key: 'class_absence_head',
    legacyWhatsappKey: 'classAbsentHeadBn',
    labelBn: 'স্কুল/ক্লাস অনুপস্থিতি এলার্ট (প্রধান শিক্ষক/অ্যাডমিন)',
    labelEn: 'School/Class Absence Alert (Head/Admin)',
    defaultTemplateBn: DEFAULT_WHATSAPP_TEMPLATES.classAbsentHeadBn || '',
    defaultTemplateEn: '{className} {section} {studentCode} {roll} {name} is absent in {subject} class on {date}.',
    defaultRoles: ['head_teacher', 'school_admin'],
    placeholders: ['{className}', '{section}', '{studentCode}', '{roll}', '{name}', '{date}', '{subject}', '{school}'],
    category: 'school_absence',
  },
  {
    key: 'homework_incomplete',
    legacyWhatsappKey: 'homeworkIncompleteBn',
    labelBn: 'বাড়ির কাজ অসম্পন্ন ও দৈনিক মূল্যায়ন',
    labelEn: 'Homework Incomplete & Daily Evaluation',
    defaultTemplateBn: DEFAULT_WHATSAPP_TEMPLATES.homeworkIncompleteBn || '',
    defaultTemplateEn: '{name} did not complete {subject} homework on {date}. Teacher: {teacher}.',
    defaultRoles: ['student', 'parent'],
    placeholders: ['{name}', '{date}', '{subject}', '{teacher}', '{className}', '{section}', '{roll}'],
    category: 'homework',
  },
  {
    key: 'exam_result',
    legacyWhatsappKey: 'examResultBn',
    labelBn: 'পরীক্ষার ফলাফল প্রকাশ',
    labelEn: 'Examination Result Published',
    defaultTemplateBn: DEFAULT_WHATSAPP_TEMPLATES.examResultBn || '',
    defaultTemplateEn: 'Exam Result: {name} ({className}) scored {marks}/{fullMarks} (Grade: {grade}, GPA: {gpa}) in {subject} ({examName}).',
    defaultRoles: ['student', 'parent'],
    placeholders: ['{name}', '{className}', '{examName}', '{subject}', '{marks}', '{fullMarks}', '{grade}', '{gpa}', '{school}'],
    category: 'results',
  },
  {
    key: 'fee_update',
    legacyWhatsappKey: 'feeUpdateBn',
    labelBn: 'ফি ও পেমেন্ট নিশ্চিতকরণ',
    labelEn: 'Fees & Payment Confirmation',
    defaultTemplateBn: DEFAULT_WHATSAPP_TEMPLATES.feeUpdateBn || '',
    defaultTemplateEn: 'Fee Receipt ({receiptNo}): Paid {paid} BDT for {name} ({className}) - {month} {feeType}. Status: {status}.',
    defaultRoles: ['student', 'parent'],
    placeholders: ['{name}', '{className}', '{feeType}', '{month}', '{paid}', '{due}', '{status}', '{receiptNo}', '{school}'],
    category: 'fees',
  },
  {
    key: 'notice_alert',
    legacyWhatsappKey: 'noticeAlertBn',
    labelBn: 'নোটিশ প্রকাশনা এলার্ট',
    labelEn: 'Notice Publication Alert',
    defaultTemplateBn: DEFAULT_WHATSAPP_TEMPLATES.noticeAlertBn || '',
    defaultTemplateEn: 'New Notice: {title}. Published on {date}.',
    defaultRoles: ['student', 'parent', 'teacher', 'staff'],
    placeholders: ['{title}', '{date}', '{category}', '{audience}', '{school}'],
    category: 'notice',
  },
  {
    key: 'official_announcement',
    labelBn: 'অফিসিয়াল স্কুল ঘোষণা (School Admin)',
    labelEn: 'Official School Announcement',
    defaultTemplateBn: '[{school}] {title}: {body}',
    defaultTemplateEn: '[{school}] {title}: {body}',
    defaultRoles: ['student', 'parent', 'teacher', 'staff'],
    placeholders: ['{school}', '{title}', '{body}', '{date}'],
    category: 'official_announcement',
  },
  {
    key: 'class_broadcast',
    labelBn: 'শিক্ষকের ক্লাস ব্রডকাস্ট',
    labelEn: 'Teacher Class Broadcast',
    defaultTemplateBn: '[{className}] {body} — {sender}',
    defaultTemplateEn: '[{className}] {body} — {sender}',
    defaultRoles: ['student', 'parent'],
    placeholders: ['{className}', '{section}', '{body}', '{sender}'],
    category: 'class_broadcast',
  },
  {
    key: 'direct_message',
    legacyWhatsappKey: 'directMessageBn',
    labelBn: 'ব্যক্তিগত ও গ্রুপ মেসেজ',
    labelEn: 'Personal & Group Messages',
    defaultTemplateBn: DEFAULT_WHATSAPP_TEMPLATES.directMessageBn || '',
    defaultTemplateEn: '[{subject}] {body} — {sender}',
    defaultRoles: ['student', 'parent', 'teacher', 'staff', 'school_admin'],
    placeholders: ['{subject}', '{body}', '{sender}', '{recipient}', '{school}'],
    category: 'personal',
  },
];

export function resolveMessageTypeConfig(
  key: MessageTypePolicyKey,
  settings: SchoolSettings | undefined
): MessageTypeAdminConfig {
  const meta = CENTRAL_MESSAGE_TYPE_CATALOG.find((m) => m.key === key);
  const existing = settings?.notificationPolicy?.messageTypes?.[key];
  const legacyDisabled = meta?.legacyWhatsappKey
    ? Boolean(settings?.whatsappTemplatesDisabled?.[meta.legacyWhatsappKey])
    : false;
  const legacyBn = meta?.legacyWhatsappKey
    ? settings?.whatsappTemplates?.[meta.legacyWhatsappKey]
    : undefined;

  return {
    enabled: existing?.enabled !== undefined ? existing.enabled : !legacyDisabled,
    pushEnabled:
      existing?.pushEnabled !== undefined
        ? existing.pushEnabled
        : settings?.pushEnabled !== false,
    showPopup: existing?.showPopup !== undefined ? existing.showPopup : key === 'official_announcement' || key === 'gate_in' || key === 'gate_out',
    templateBn:
      (existing?.templateBn && existing.templateBn.trim()) ||
      (legacyBn && legacyBn.trim()) ||
      meta?.defaultTemplateBn ||
      '',
    templateEn:
      (existing?.templateEn && existing.templateEn.trim()) ||
      meta?.defaultTemplateEn ||
      '',
    recipientRoles:
      Array.isArray(existing?.recipientRoles) && existing.recipientRoles.length > 0
        ? existing.recipientRoles
        : meta?.defaultRoles || ['student', 'parent'],
    triggerMode: existing?.triggerMode || 'auto',
    notifyAdminOnTrigger: Boolean(existing?.notifyAdminOnTrigger),
  };
}

export function isCentralMessageTypeEnabled(
  key: MessageTypePolicyKey,
  settings: SchoolSettings | undefined
): boolean {
  const cfg = resolveMessageTypeConfig(key, settings);
  return cfg.enabled !== false;
}

export function formatCentralBilingualMessage(
  key: MessageTypePolicyKey,
  settings: SchoolSettings | undefined,
  vars: Record<string, string | undefined>
): { messageBn: string; messageEn: string } {
  const cfg = resolveMessageTypeConfig(key, settings);
  const fill = (raw: string) =>
    raw
      .replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, tok: string) => {
        const val = vars[tok];
        return val !== undefined && val !== null ? String(val) : '';
      })
      .replace(/\s{2,}/g, ' ')
      .trim();

  return {
    messageBn: fill(cfg.templateBn),
    messageEn: fill(cfg.templateEn || cfg.templateBn),
  };
}

export function getDefaultNotificationPolicy(): SchoolNotificationPolicy {
  const messageTypes: Partial<Record<MessageTypePolicyKey, MessageTypeAdminConfig>> = {};
  for (const item of CENTRAL_MESSAGE_TYPE_CATALOG) {
    messageTypes[item.key] = {
      enabled: true,
      pushEnabled: true,
      showPopup: item.key === 'official_announcement' || item.key === 'gate_in' || item.key === 'gate_out',
      templateBn: item.defaultTemplateBn,
      templateEn: item.defaultTemplateEn,
      recipientRoles: item.defaultRoles,
      triggerMode: 'auto',
      notifyAdminOnTrigger: false,
    };
  }
  return {
    allowStudentToStudent: true,
    allowStudentToTeacher: true,
    allowParentToTeacher: true,
    allowTeacherClassBroadcastParentCopy: true,
    allowStaffGroupChat: true,
    gateNotifyAdmin: false,
    messageTypes,
  };
}
