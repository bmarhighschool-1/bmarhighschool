import type { SchoolSettings, WhatsAppTemplates } from '../types/school';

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

export function isWhatsappTemplateEnabled(
  key: keyof WhatsAppTemplates,
  settings: SchoolSettings | undefined
): boolean {
  if (!settings?.whatsappEnabled) return false;
  return !settings.whatsappTemplatesDisabled?.[key];
}

export function isAnyChannelTemplateEnabled(
  key: keyof WhatsAppTemplates,
  settings: SchoolSettings | undefined
): boolean {
  if (!settings?.whatsappEnabled && !settings?.messengerEnabled && !settings?.pushEnabled) {
    return false;
  }
  return !settings?.whatsappTemplatesDisabled?.[key];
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
  const custom = settings?.whatsappTemplates?.[key];
  const raw = (custom && custom.trim()) || DEFAULT_WHATSAPP_TEMPLATES[key];
  return raw.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, token: string) => {
    const val = vars[token];
    return val !== undefined && val !== null ? String(val) : '';
  }).replace(/\s{2,}/g, ' ').trim();
}
