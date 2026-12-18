// Pure, shared Year/Month matching, media extraction, protection rules, and summary helpers
// Used by both Cloudflare Pages Functions (localBackupCf.js) and Node Express (serverLocalBackupRoutes.ts)

export const PROTECTED_COLLECTIONS = new Set([
  'admins',
  'users',
  'school_settings',
  'school_summary',
  'scanner_devices',
  'messenger_settings',
  'messenger_templates',
  'audit_logs',
  'deletion_history',
]);

export const BACKUP_EXPORT_MODULES = [
  { key: 'students', collection: 'students', snapKey: 'students' },
  { key: 'studentPublicProfiles', collection: 'student_public_profiles', snapKey: null },
  { key: 'teachers', collection: 'teachers', snapKey: 'teachers' },
  { key: 'teacherPublicProfiles', collection: 'teacher_public_profiles', snapKey: null },
  { key: 'qrTokens', collection: 'qr_tokens', snapKey: 'qrTokens' },
  { key: 'scanners', collection: 'scanner_devices', snapKey: 'scanners' },
  { key: 'attendance', collection: 'attendance_events', snapKey: 'attendance' },
  { key: 'evaluations', collection: 'daily_evaluations', snapKey: 'evaluations' },
  { key: 'examMarks', collection: 'exam_marks', snapKey: 'examMarks' },
  { key: 'fees', collection: 'student_fees', snapKey: 'fees' },
  { key: 'ledger', collection: 'finance_ledger', snapKey: 'ledger' },
  { key: 'notices', collection: 'notices', snapKey: 'notices' },
  { key: 'banners', collection: 'home_banners', snapKey: 'banners' },
  { key: 'libraryBooks', collection: 'library_books', snapKey: 'libraryBooks' },
  { key: 'messages', collection: 'messages', snapKey: 'messages' },
  { key: 'notifications', collection: 'notification_queue', snapKey: 'notifications' },
  { key: 'guardianMessenger', collection: 'guardian_messenger', snapKey: null },
  { key: 'messengerLogs', collection: 'messenger_logs', snapKey: null },
  { key: 'messengerQueue', collection: 'messenger_queue', snapKey: null },
  { key: 'conversations', collection: 'conversations', snapKey: 'conversations' },
  { key: 'messengerMessages', collection: 'messenger_messages', snapKey: 'messengerMessages' },
  { key: 'groupMembers', collection: 'group_members', snapKey: 'groupMembers' },
  { key: 'classBroadcasts', collection: 'class_broadcasts', snapKey: 'classBroadcasts' },
  { key: 'schoolAnnouncements', collection: 'school_announcements', snapKey: 'schoolAnnouncements' },
  { key: 'userNotifications', collection: 'user_notifications', snapKey: 'userNotifications' },
  { key: 'messageDeliveryLogs', collection: 'message_delivery_logs', snapKey: 'messageDeliveryLogs' },
  { key: 'auditLogs', collection: 'audit_logs', snapKey: null },
  { key: 'deletionHistory', collection: 'deletion_history', snapKey: null },
];

export const DELETABLE_MODULES = [
  { key: 'students', labelBn: 'শিক্ষার্থী ও প্রোফাইল', labelEn: 'Students & Public Profiles', collection: 'students', pairedCollection: 'student_public_profiles', snapKey: 'students' },
  { key: 'teachers', labelBn: 'শিক্ষক ও কর্মচারী (নন-অ্যাডমিন)', labelEn: 'Teachers & Staff (Non-Admin)', collection: 'teachers', pairedCollection: 'teacher_public_profiles', snapKey: 'teachers' },
  { key: 'qrTokens', labelBn: 'QR আইডি টোকেন', labelEn: 'QR ID Tokens', collection: 'qr_tokens', snapKey: 'qrTokens' },
  { key: 'attendance', labelBn: 'উপস্থিতি ও Gate In/Out', labelEn: 'Attendance & Gate In/Out', collection: 'attendance_events', snapKey: 'attendance' },
  { key: 'evaluations', labelBn: 'দৈনিক মূল্যায়ন', labelEn: 'Daily Evaluations', collection: 'daily_evaluations', snapKey: 'evaluations' },
  { key: 'examMarks', labelBn: 'পরীক্ষার নম্বর ও ফলাফল', labelEn: 'Exam Marks & Results', collection: 'exam_marks', snapKey: 'examMarks' },
  { key: 'fees', labelBn: 'শিক্ষার্থীর ফি ও রসিদ', labelEn: 'Student Fees & Receipts', collection: 'student_fees', snapKey: 'fees' },
  { key: 'ledger', labelBn: 'আয়-ব্যয় হিসাব (লেজার)', labelEn: 'Finance Income/Expense Ledger', collection: 'finance_ledger', snapKey: 'ledger' },
  { key: 'notices', labelBn: 'নোটিশ', labelEn: 'Notices', collection: 'notices', snapKey: 'notices' },
  { key: 'banners', labelBn: 'হোম ব্যানার', labelEn: 'Home Banners', collection: 'home_banners', snapKey: 'banners' },
  { key: 'libraryBooks', labelBn: 'ডিজিটাল লাইব্রেরি বই', labelEn: 'Digital Library Books', collection: 'library_books', snapKey: 'libraryBooks' },
  { key: 'messages', labelBn: 'সরাসরি ও স্টাফ মেসেজ', labelEn: 'Direct & Staff Messages', collection: 'messages', snapKey: 'messages' },
  { key: 'notifications', labelBn: 'নোটিফিকেশন কিউ', labelEn: 'Notification Queue', collection: 'notification_queue', snapKey: 'notifications' },
  { key: 'conversations', labelBn: 'কেন্দ্রীয় মেসেঞ্জার কথোপকথন', labelEn: 'Messenger Conversations', collection: 'conversations', snapKey: 'conversations' },
  { key: 'messengerMessages', labelBn: 'কেন্দ্রীয় মেসেঞ্জার বার্তা', labelEn: 'Messenger Messages', collection: 'messenger_messages', snapKey: 'messengerMessages' },
  { key: 'classBroadcasts', labelBn: 'ক্লাস ব্রডকাস্ট', labelEn: 'Class Broadcasts', collection: 'class_broadcasts', snapKey: 'classBroadcasts' },
  { key: 'schoolAnnouncements', labelBn: 'স্কুল ঘোষণা (Announcements)', labelEn: 'School Announcements', collection: 'school_announcements', snapKey: 'schoolAnnouncements' },
  { key: 'userNotifications', labelBn: 'ইউজার নোটিফিকেশন ইনবক্স', labelEn: 'User Notifications', collection: 'user_notifications', snapKey: 'userNotifications' },
  { key: 'messageDeliveryLogs', labelBn: 'মেসেজ ডেলিভারি লগ', labelEn: 'Message Delivery Logs', collection: 'message_delivery_logs', snapKey: 'messageDeliveryLogs' },
  { key: 'messengerLogs', labelBn: 'ফেসবুক মেসেঞ্জার লগ', labelEn: 'Messenger Logs', collection: 'messenger_logs', snapKey: null },
  { key: 'messengerQueue', labelBn: 'মেসেঞ্জার ওয়েবহুক কিউ', labelEn: 'Messenger Queue', collection: 'messenger_queue', snapKey: null },
];

const MONTH_NAME_MAP = {
  january: '01', jan: '01', 'জানুয়ারি': '01', 'জানুয়ারি': '01',
  february: '02', feb: '02', 'ফেব্রুয়ারি': '02', 'ফেব্রুয়ারি': '02',
  march: '03', mar: '03', 'মার্চ': '03',
  april: '04', apr: '04', 'এপ্রিল': '04',
  may: '05', 'মে': '05',
  june: '06', jun: '06', 'জুন': '06',
  july: '07', jul: '07', 'জুলাই': '07',
  august: '08', aug: '08', 'আগস্ট': '08',
  september: '09', sep: '09', sept: '09', 'সেপ্টেম্বর': '09',
  october: '10', oct: '10', 'অক্টোবর': '10',
  november: '11', nov: '11', 'নভেম্বর': '11',
  december: '12', dec: '12', 'ডিসেম্বর': '12',
};

export function getDhakaDateParts(dateObj = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = {};
  for (const p of fmt.formatToParts(dateObj)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const year = parts.year || String(dateObj.getUTCFullYear());
  const month = parts.month || String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const day = parts.day || String(dateObj.getUTCDate()).padStart(2, '0');
  const hour = parts.hour === '24' ? '00' : (parts.hour || '00');
  const minute = parts.minute || '00';
  const second = parts.second || '00';
  return {
    year,
    month,
    day,
    dateStr: `${year}-${month}-${day}`,
    timeStr: `${hour}-${minute}-${second}`,
  };
}

export function extractYearMonthFromTimestamp(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && raw !== null) {
    if (typeof raw.toDate === 'function') {
      const d = raw.toDate();
      if (d instanceof Date && !Number.isNaN(d.getTime())) {
        const p = getDhakaDateParts(d);
        return { year: p.year, month: p.month };
      }
    }
    if (typeof raw._seconds === 'number' || typeof raw.seconds === 'number') {
      const secs = Number(raw._seconds ?? raw.seconds);
      if (Number.isFinite(secs)) {
        const p = getDhakaDateParts(new Date(secs * 1000));
        return { year: p.year, month: p.month };
      }
    }
    return null;
  }
  const s = String(raw).trim();
  if (!s) return null;

  // Exact YYYY-MM-DD or YYYY-MM prefix (already local/school date)
  const ymd = s.match(/^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?/);
  if (ymd && !s.includes('T')) {
    const mNum = Number(ymd[2]);
    if (mNum >= 1 && mNum <= 12) {
      return { year: ymd[1], month: String(mNum).padStart(2, '0') };
    }
  }

  // ISO timestamp -> convert to Asia/Dhaka date so midnight boundaries match school day
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) {
    const p = getDhakaDateParts(new Date(parsed));
    return { year: p.year, month: p.month };
  }
  return null;
}

export function parseFeeMonthLabel(monthLabel, fallbackYear = '') {
  const s = String(monthLabel || '').trim();
  if (!s) return null;

  // e.g. "2026-12" or "2026/12"
  const ym = s.match(/^(\d{4})[-/](\d{1,2})$/);
  if (ym) {
    const mNum = Number(ym[2]);
    if (mNum >= 1 && mNum <= 12) {
      return { year: ym[1], month: String(mNum).padStart(2, '0') };
    }
  }
  // e.g. "12-2026" or "12/2026"
  const my = s.match(/^(\d{1,2})[-/](\d{4})$/);
  if (my) {
    const mNum = Number(my[1]);
    if (mNum >= 1 && mNum <= 12) {
      return { year: my[2], month: String(mNum).padStart(2, '0') };
    }
  }

  const lower = s.toLowerCase();
  const yearMatch = lower.match(/\b(20\d{2})\b/);
  let foundMonth = '';
  for (const [name, mm] of Object.entries(MONTH_NAME_MAP)) {
    if (lower.includes(name)) {
      foundMonth = mm;
      break;
    }
  }
  if (foundMonth) {
    return {
      year: yearMatch ? yearMatch[1] : (fallbackYear || ''),
      month: foundMonth,
    };
  }
  return yearMatch ? { year: yearMatch[1], month: '' } : null;
}

export function resolveRecordYearMonth(moduleKey, doc) {
  if (!doc || typeof doc !== 'object') return { year: '', month: '' };

  if (moduleKey === 'students' || moduleKey === 'studentPublicProfiles') {
    const adm = extractYearMonthFromTimestamp(doc.admissionDate);
    const crt = extractYearMonthFromTimestamp(doc.createdAt || doc.updatedAt);
    const acad = String(doc.academicYear || '').trim().match(/^(20\d{2})$/)?.[1] || '';
    const year = acad || adm?.year || crt?.year || '';
    const month = adm?.month || crt?.month || '';
    return { year, month };
  }

  if (moduleKey === 'teachers' || moduleKey === 'teacherPublicProfiles') {
    const join = extractYearMonthFromTimestamp(doc.joiningDate);
    const crt = extractYearMonthFromTimestamp(doc.createdAt || doc.updatedAt);
    return {
      year: join?.year || crt?.year || '',
      month: join?.month || crt?.month || '',
    };
  }

  if (moduleKey === 'examMarks') {
    const acad = String(doc.academicYear || '').trim().match(/^(20\d{2})$/)?.[1] || '';
    const ts = extractYearMonthFromTimestamp(doc.createdAt || doc.updatedAt);
    return {
      year: acad || ts?.year || '',
      month: ts?.month || '',
    };
  }

  if (moduleKey === 'attendance' || moduleKey === 'evaluations' || moduleKey === 'ledger') {
    const dt = extractYearMonthFromTimestamp(doc.date);
    const crt = extractYearMonthFromTimestamp(doc.createdAt || doc.updatedAt);
    return {
      year: dt?.year || crt?.year || '',
      month: dt?.month || crt?.month || '',
    };
  }

  if (moduleKey === 'fees') {
    const paid = extractYearMonthFromTimestamp(doc.paidDate);
    const crt = extractYearMonthFromTimestamp(doc.createdAt || doc.updatedAt);
    const lbl = parseFeeMonthLabel(doc.monthLabel, paid?.year || crt?.year || '');
    return {
      year: lbl?.year || paid?.year || crt?.year || '',
      month: lbl?.month || paid?.month || crt?.month || '',
    };
  }

  if (moduleKey === 'notices') {
    const pub = extractYearMonthFromTimestamp(doc.publishDate);
    const crt = extractYearMonthFromTimestamp(doc.createdAt || doc.updatedAt);
    return {
      year: pub?.year || crt?.year || '',
      month: pub?.month || crt?.month || '',
    };
  }

  if (moduleKey === 'banners') {
    const st = extractYearMonthFromTimestamp(doc.startDate);
    const crt = extractYearMonthFromTimestamp(doc.createdAt || doc.updatedAt);
    return {
      year: st?.year || crt?.year || '',
      month: st?.month || crt?.month || '',
    };
  }

  if (moduleKey === 'conversations') {
    const lm = extractYearMonthFromTimestamp(doc.lastMessageAt || doc.updatedAt || doc.createdAt);
    return { year: lm?.year || '', month: lm?.month || '' };
  }

  if (moduleKey === 'guardianMessenger') {
    const li = extractYearMonthFromTimestamp(doc.lastInteractionAt || doc.createdAt || doc.updatedAt);
    return { year: li?.year || '', month: li?.month || '' };
  }

  const fallback = extractYearMonthFromTimestamp(
    doc.eventTime || doc.createdAt || doc.updatedAt || doc.serverSyncTime
  );
  return { year: fallback?.year || '', month: fallback?.month || '' };
}

export function isProtectedStaffRecord(doc) {
  if (!doc || typeof doc !== 'object') return false;
  const roleType = String(doc.roleType || '').trim().toLowerCase();
  return roleType === 'super_admin' || roleType === 'school_admin';
}

export function recordMatchesExportYear(moduleKey, doc, targetYear) {
  if (!targetYear || targetYear === 'all') return true;
  // Core supporting config & active devices always included for reliable restore
  if (moduleKey === 'scanners' || moduleKey === 'auditLogs' || moduleKey === 'deletionHistory') {
    return true;
  }
  const ym = resolveRecordYearMonth(moduleKey, doc);
  // Active teachers from earlier joining years are preserved in yearly backups so restored school remains operational
  if ((moduleKey === 'teachers' || moduleKey === 'teacherPublicProfiles') && (!ym.year || Number(ym.year) <= Number(targetYear))) {
    return true;
  }
  if (!ym.year) return false;
  return ym.year === String(targetYear);
}

export function recordMatchesDeleteYearMonth(moduleKey, doc, targetYear, targetMonth, extraContext = {}) {
  const y = String(targetYear || '').trim();
  const m = String(targetMonth || '').trim().padStart(2, '0');
  if (!/^\d{4}$/.test(y) || !/^(0[1-9]|1[0-2])$/.test(m)) return false;

  if (moduleKey === 'teachers' || moduleKey === 'teacherPublicProfiles') {
    if (isProtectedStaffRecord(doc)) return false;
  }

  if (moduleKey === 'qrTokens' && extraContext.deletedPersonIds instanceof Set) {
    if (extraContext.deletedPersonIds.has(String(doc.studentId || ''))) {
      return true;
    }
  }

  const ym = resolveRecordYearMonth(moduleKey, doc);
  return ym.year === y && ym.month === m;
}

export function isValidMediaBackupUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 1000) return false;
  if (trimmed.startsWith('/api/library/pdf/')) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'res.cloudinary.com' || host.endsWith('.cloudinary.com');
  } catch {
    return false;
  }
}

export function collectMediaAssetsFromPayload(dataObj) {
  const seen = new Map();
  const addAsset = (url, publicId, sourceModule, docId, field) => {
    if (!isValidMediaBackupUrl(url)) return;
    const cleanUrl = url.trim();
    if (seen.has(cleanUrl)) return;
    const extMatch = cleanUrl.split('?')[0].match(/\.([a-zA-Z0-9]{2,5})$/);
    const ext = extMatch ? extMatch[1].toLowerCase() : field === 'pdfUrl' ? 'pdf' : 'jpg';
    const safeModule = String(sourceModule || 'misc').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeId = String(docId || seen.size).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    seen.set(cleanUrl, {
      url: cleanUrl,
      publicId: typeof publicId === 'string' ? publicId.trim() : '',
      sourceModule: safeModule,
      docId: String(docId || ''),
      field,
      ext,
      zipPath: `media/${safeModule}/${safeId}_${field}.${ext}`,
    });
  };

  const settings = dataObj.settings || {};
  addAsset(settings.logoUrl, '', 'school_settings', 'main', 'logoUrl');
  addAsset(settings.headTeacherPhotoUrl, '', 'school_settings', 'main', 'headTeacherPhotoUrl');

  const scanList = (list, modName, fields) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      for (const f of fields) {
        addAsset(
          item[f.urlField],
          f.idField ? item[f.idField] : '',
          modName,
          item.id || item.studentCode || item.teacherCode || '',
          f.urlField
        );
      }
    }
  };

  scanList(dataObj.students, 'students', [{ urlField: 'photoUrl', idField: 'cloudinaryPublicId' }]);
  scanList(dataObj.studentPublicProfiles, 'student_public_profiles', [{ urlField: 'photoUrl', idField: 'cloudinaryPublicId' }]);
  scanList(dataObj.teachers, 'teachers', [{ urlField: 'photoUrl', idField: 'cloudinaryPublicId' }]);
  scanList(dataObj.teacherPublicProfiles, 'teacher_public_profiles', [{ urlField: 'photoUrl', idField: 'cloudinaryPublicId' }]);
  scanList(dataObj.notices, 'notices', [{ urlField: 'imageUrl', idField: 'cloudinaryPublicId' }]);
  scanList(dataObj.banners, 'banners', [{ urlField: 'imageUrl', idField: 'cloudinaryPublicId' }]);
  scanList(dataObj.libraryBooks, 'library_books', [
    { urlField: 'coverUrl', idField: 'coverPublicId' },
    { urlField: 'pdfUrl', idField: '' },
  ]);

  return Array.from(seen.values());
}

export function buildServerSchoolSummaryFromData({ settings, students = [], teachers = [], notices = [], banners = [], attendance = [], evaluations = [] }) {
  const { dateStr: todayDate } = getDhakaDateParts();
  const excludedFaculty = new Set(['parent', 'scanner']);
  const realTeachers = teachers.filter((t) => !excludedFaculty.has(String(t.roleType || 'teacher').toLowerCase()));
  const classSet = new Set();
  const configuredClasses = settings?.classSubjects ? Object.keys(settings.classSubjects) : [];
  for (const c of configuredClasses) if (c) classSet.add(c);
  for (const s of students) if (s.className) classSet.add(String(s.className));
  const classList = Array.from(classSet).slice(0, 40);

  return {
    totalStudents: students.length,
    activeStudents: students.filter((s) => (s.status || 'Active') === 'Active').length,
    totalTeachers: realTeachers.length,
    activeTeachers: realTeachers.filter((t) => (t.status || 'Active') === 'Active').length,
    totalClasses: classList.length,
    classList,
    publishedNoticesCount: notices.filter((n) => (n.status || 'Published') === 'Published').length,
    activeBannersCount: banners.filter((b) => b.active !== false).length,
    todayDate,
    todayAttendanceCount: attendance.filter(
      (a) => a.date === todayDate && (a.eventType === 'Entry' || a.eventType === 'Manual_Present' || a.eventType === 'Manual_Late')
    ).length,
    todayEvaluationsCount: evaluations.filter((e) => e.date === todayDate).length,
    syncedAt: new Date().toISOString(),
  };
}
