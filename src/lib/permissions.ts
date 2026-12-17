import type { SchoolSettings, TeacherRoleType, UserAccount, UserRole } from '../types/school';

export type PermissionKey =
  | 'view_dashboard'
  | 'students_view'
  | 'students_admission'
  | 'teachers_manage'
  | 'class_attendance'
  | 'daily_eval'
  | 'exams_marks'
  | 'finance_fees'
  | 'finance_ledger'
  | 'qr_scan'
  | 'scanner_status'
  | 'guardian_contact'
  | 'notices_manage'
  | 'library_access'
  | 'personal_portal'
  | 'settings_manage'
  | 'system_settings';

export interface PermissionMeta {
  key: PermissionKey;
  labelBn: string;
  labelEn: string;
  descBn: string;
  descEn: string;
}

export const PERMISSION_CATALOG: PermissionMeta[] = [
  {
    key: 'view_dashboard',
    labelBn: 'ড্যাশবোর্ড ও রিপোর্ট',
    labelEn: 'Dashboard & Reports',
    descBn: 'স্কুলের সারসংক্ষেপ ও উপস্থিতি/ফি রিপোর্ট দেখা',
    descEn: 'View school summary cards and overview reports',
  },
  {
    key: 'students_view',
    labelBn: 'শিক্ষার্থী অনুসন্ধান ও তালিকা',
    labelEn: 'View & Search Students',
    descBn: 'অনুমোদিত শিক্ষার্থী খুঁজতে ও প্রোফাইল দেখতে পারবে',
    descEn: 'Search and view approved student profiles',
  },
  {
    key: 'students_admission',
    labelBn: 'ভর্তি ও শিক্ষার্থী সম্পাদনা',
    labelEn: 'Admission & Edit Students',
    descBn: 'নতুন শিক্ষার্থী ভর্তি, তথ্য সম্পাদনা ও আইডি দেওয়া',
    descEn: 'Admit new students, edit records, and assign portal IDs',
  },
  {
    key: 'teachers_manage',
    labelBn: 'শিক্ষক ও কর্মী ব্যবস্থাপনা',
    labelEn: 'Manage Teachers & Staff',
    descBn: 'নতুন শিক্ষক/কর্মী যোগ ও ইউজার আইডি/পাসওয়ার্ড দেওয়া',
    descEn: 'Add/edit teachers, staff, and portal credentials',
  },
  {
    key: 'class_attendance',
    labelBn: 'শ্রেণি উপস্থিতি নিশ্চিতকরণ',
    labelEn: 'Class Attendance Confirm',
    descBn: 'শ্রেণি ও বিষয়ভিত্তিক উপস্থিতি সংরক্ষণ করা',
    descEn: 'Mark and save class-wise attendance',
  },
  {
    key: 'daily_eval',
    labelBn: 'দৈনিক মূল্যায়ন এন্ট্রি',
    labelEn: 'Daily Evaluation Entry',
    descBn: 'দৈনিক হোমওয়ার্ক ও শ্রেণি মূল্যায়ন সংরক্ষণ',
    descEn: 'Record daily homework and classwork evaluations',
  },
  {
    key: 'exams_marks',
    labelBn: 'পরীক্ষার নম্বর এন্ট্রি ও ফলাফল',
    labelEn: 'Exam Marks & Results',
    descBn: 'বিষয়ভিত্তিক নম্বর এন্ট্রি ও রেজাল্ট দেখা',
    descEn: 'Enter exam marks and view tabulations',
  },
  {
    key: 'finance_fees',
    labelBn: 'ফি সংগ্রহ, বকেয়া ও রসিদ',
    labelEn: 'Fees, Dues & Receipts',
    descBn: 'শিক্ষার্থীর ফি গ্রহণ, বকেয়া দেখা ও রসিদ প্রিন্ট',
    descEn: 'Collect student fees, view dues, and print receipts',
  },
  {
    key: 'finance_ledger',
    labelBn: 'আয়-ব্যয় ও আর্থিক হিসাব',
    labelEn: 'Income & Expense Ledger',
    descBn: 'স্কুলের আয়-ব্যয় খাতা ও আর্থিক হিসাব পরিচালনা',
    descEn: 'Manage school income and expense ledger',
  },
  {
    key: 'qr_scan',
    labelBn: 'QR স্ক্যান ও উপস্থিতি ইভেন্ট',
    labelEn: 'QR Scan Attendance',
    descBn: 'QR কোড স্ক্যান করে উপস্থিতি ইভেন্ট তৈরি করা',
    descEn: 'Scan QR codes and record attendance events',
  },
  {
    key: 'scanner_status',
    labelBn: 'স্ক্যানার ডিভাইস ও স্ট্যাটাস',
    labelEn: 'Scanner Device & Status',
    descBn: 'স্ক্যানার ডিভাইস নিবন্ধন ও অনলাইন/মোড নিয়ন্ত্রণ',
    descEn: 'Register scanner devices and toggle status/mode',
  },
  {
    key: 'guardian_contact',
    labelBn: 'অভিভাবক যোগাযোগ ও বার্তা',
    labelEn: 'Guardian Contact & Messaging',
    descBn: 'অভিভাবক/শিক্ষার্থী/সহকর্মীকে বার্তা ও হোয়াটসঅ্যাপ পাঠানো',
    descEn: 'Send portal and WhatsApp messages to guardians/users',
  },
  {
    key: 'notices_manage',
    labelBn: 'নোটিশ ও ব্যানার প্রকাশনা',
    labelEn: 'Notices & Banners',
    descBn: 'হোম ব্যানার ও নোটিশ বোর্ড পরিচালনা',
    descEn: 'Publish and manage notices and home banners',
  },
  {
    key: 'library_access',
    labelBn: 'আমাদের লাইব্রেরি ব্যবহার',
    labelEn: 'Library Access',
    descBn: 'ডিজিটাল লাইব্রেরির বই পড়া ও ডাউনলোড করা',
    descEn: 'Read and download approved digital library books',
  },
  {
    key: 'personal_portal',
    labelBn: 'নিজস্ব পোর্টাল ও প্রোফাইল',
    labelEn: 'Personal Portal',
    descBn: 'নিজের ড্যাশবোর্ড, উপস্থিতি, রেজাল্ট, ফি ও বার্তা দেখা',
    descEn: 'Access personal profile, attendance, results, fees, and notices',
  },
  {
    key: 'settings_manage',
    labelBn: 'স্কুল সেটিংস ও বার্তা টেমপ্লেট',
    labelEn: 'School Settings & Templates',
    descBn: 'প্রতিষ্ঠানের তথ্য, ছুটির দিন ও WhatsApp টেমপ্লেট পরিবর্তন',
    descEn: 'Configure school profile, holidays, and WhatsApp templates',
  },
  {
    key: 'system_settings',
    labelBn: 'সিস্টেম কনফিগারেশন, নিরাপত্তা ও অনুমতি নিয়ন্ত্রণ',
    labelEn: 'System Config, Security & Role Control',
    descBn: 'Firebase, Cloudinary, ব্যাকআপ, নিরাপত্তা ও ব্যবহারকারী অনুমতি যোগ/বাতিল',
    descEn: 'Manage system integrations, security, backups, and dynamic role/user permissions',
  },
];

export const ALL_PERMISSION_KEYS: PermissionKey[] = PERMISSION_CATALOG.map((p) => p.key);

export const MANAGEABLE_ROLES: {
  role: UserRole;
  labelBn: string;
  labelEn: string;
  summaryBn: string;
  summaryEn: string;
}[] = [
  {
    role: 'school_admin',
    labelBn: 'School Admin (স্কুল অ্যাডমিন)',
    labelEn: 'School Admin',
    summaryBn: 'প্রধান কাজ: স্কুলের সব মডিউল, নোটিশ, বিজ্ঞাপন, ব্যবহারকারী ও রিপোর্ট | সীমাবদ্ধতা: সিস্টেম-লেভেল সেটিংস নয়',
    summaryEn: 'School modules, notices, banners, users, and reports (no system-level settings)',
  },
  {
    role: 'head_teacher',
    labelBn: 'Head Teacher (প্রধান শিক্ষক)',
    labelEn: 'Head Teacher',
    summaryBn: 'প্রধান কাজ: স্কুলের একাডেমিক ও প্রশাসনিক তদারকি, নোটিশ, শিক্ষক ও শিক্ষার্থী ব্যবস্থাপনা',
    summaryEn: 'Academic & school administration, notices, teachers, students, and reports',
  },
  {
    role: 'teacher',
    labelBn: 'Teacher (শিক্ষক)',
    labelEn: 'Teacher',
    summaryBn: 'প্রধান কাজ: নিজের ক্লাস/বিষয়, উপস্থিতি, দৈনিক মূল্যায়ন, নম্বর এন্ট্রি | সীমাবদ্ধতা: অনুমোদিত শিক্ষার্থী ও একাডেমিক কাজ',
    summaryEn: 'Own classes/subjects, attendance, daily evaluation, marks entry (academic tasks only)',
  },
  {
    role: 'staff',
    labelBn: 'Staff (কর্মচারী)',
    labelEn: 'Staff',
    summaryBn: 'প্রধান কাজ: নিজস্ব পোর্টাল, উপস্থিতি ও সাধারণ স্টাফ কার্যক্রম | সীমাবদ্ধতা: প্রশাসনিক বা আর্থিক অনুমতি নয়',
    summaryEn: 'Personal portal, attendance, and general staff tasks only',
  },
  {
    role: 'accountant',
    labelBn: 'Accountant (হিসাবরক্ষক)',
    labelEn: 'Accountant',
    summaryBn: 'প্রধান কাজ: ফি, পেমেন্ট, বকেয়া, আয়-ব্যয়, রসিদ | সীমাবদ্ধতা: অনুমোদিত আর্থিক মডিউল',
    summaryEn: 'Fees, payments, dues, income-expense ledger, and receipts only',
  },
  {
    role: 'receptionist',
    labelBn: 'Receptionist (রিসেপশনিস্ট)',
    labelEn: 'Receptionist',
    summaryBn: 'প্রধান কাজ: ভর্তি, শিক্ষার্থী অনুসন্ধান, অভিভাবক যোগাযোগ, রিসিপ্ট | সীমাবদ্ধতা: সংবেদনশীল তথ্য সীমিত',
    summaryEn: 'Admission, student search, guardian contact, receipts (restricted sensitive data)',
  },
  {
    role: 'student',
    labelBn: 'Student (শিক্ষার্থী)',
    labelEn: 'Student',
    summaryBn: 'প্রধান কাজ: নিজের ড্যাশবোর্ড, ফলাফল, উপস্থিতি, নোটিশ ও অনুমোদিত প্রোফাইল | সীমাবদ্ধতা: অন্যের তথ্য নয়',
    summaryEn: 'Own dashboard, results, attendance, notices, and public profile only',
  },
  {
    role: 'parent',
    labelBn: 'Parent/Guardian (অভিভাবক)',
    labelEn: 'Parent/Guardian',
    summaryBn: 'প্রধান কাজ: নিজ সন্তানের উপস্থিতি, মূল্যায়ন, ফলাফল, ফি, নোটিশ | সীমাবদ্ধতা: শুধু সংযুক্ত সন্তানের তথ্য',
    summaryEn: "Linked child(ren)'s attendance, evaluations, results, fees, and notices only",
  },
  {
    role: 'scanner',
    labelBn: 'Scanner Device (স্ক্যানার ডিভাইস)',
    labelEn: 'Scanner Device',
    summaryBn: 'প্রধান কাজ: QR স্ক্যান, উপস্থিতি ইভেন্ট তৈরি, ডিভাইস স্ট্যাটাস | সীমাবদ্ধতা: অন্য কোনো প্রশাসনিক তথ্য নয়',
    summaryEn: 'QR scan, attendance events, and device status only',
  },
];

export const DEFAULT_ROLE_PERMISSIONS: Record<UserRole, PermissionKey[]> = {
  super_admin: [...ALL_PERMISSION_KEYS],
  school_admin: ALL_PERMISSION_KEYS.filter((k) => k !== 'system_settings'),
  head_teacher: ALL_PERMISSION_KEYS.filter((k) => k !== 'system_settings'),
  teacher: [
    'view_dashboard',
    'students_view',
    'class_attendance',
    'daily_eval',
    'exams_marks',
    'qr_scan',
    'guardian_contact',
    'library_access',
    'personal_portal',
  ],
  staff: [
    'view_dashboard',
    'students_view',
    'qr_scan',
    'library_access',
    'personal_portal',
  ],
  accountant: [
    'view_dashboard',
    'students_view',
    'finance_fees',
    'finance_ledger',
    'library_access',
    'personal_portal',
  ],
  receptionist: [
    'view_dashboard',
    'students_view',
    'students_admission',
    'finance_fees',
    'qr_scan',
    'guardian_contact',
    'library_access',
    'personal_portal',
  ],
  student: ['library_access', 'personal_portal'],
  parent: ['library_access', 'personal_portal'],
  scanner: ['qr_scan', 'scanner_status'],
};

const VALID_PERMISSION_SET = new Set<PermissionKey>(ALL_PERMISSION_KEYS);

export function getRoleDefaultPermissions(role: UserRole): PermissionKey[] {
  return DEFAULT_ROLE_PERMISSIONS[role] || ['personal_portal'];
}

export function getRoleEffectivePermissions(
  role: UserRole,
  settings?: SchoolSettings | null
): PermissionKey[] {
  if (role === 'super_admin') {
    return [...ALL_PERMISSION_KEYS];
  }
  const configured = settings?.rolePermissions?.[role];
  if (Array.isArray(configured)) {
    return Array.from(
      new Set(
        configured.filter(
          (k): k is PermissionKey =>
            k !== 'system_settings' && VALID_PERMISSION_SET.has(k as PermissionKey)
        )
      )
    );
  }
  return [...getRoleDefaultPermissions(role)].filter((k) => k !== 'system_settings');
}

export function resolveUserPermissions(
  user?: Pick<UserAccount, 'uid' | 'userId' | 'role' | 'isPrimarySuperAdmin'> | null,
  settings?: SchoolSettings | null
): Set<PermissionKey> {
  if (!user) return new Set();
  if (user.role === 'super_admin') {
    if (user.isPrimarySuperAdmin) {
      return new Set(ALL_PERMISSION_KEYS);
    }
    return new Set(ALL_PERMISSION_KEYS.filter((k) => k !== 'system_settings'));
  }

  const base = new Set<PermissionKey>(getRoleEffectivePermissions(user.role, settings));
  const overridesMap = settings?.userPermissionOverrides;
  if (overridesMap) {
    const candidateKeys = [user.userId, user.uid].filter((v): v is string => Boolean(v));
    for (const key of candidateKeys) {
      const ov = overridesMap[key];
      if (!ov) continue;
      if (Array.isArray(ov.allow)) {
        for (const p of ov.allow) {
          if (p !== 'system_settings' && VALID_PERMISSION_SET.has(p as PermissionKey)) {
            base.add(p as PermissionKey);
          }
        }
      }
      if (Array.isArray(ov.deny)) {
        for (const p of ov.deny) {
          base.delete(p as PermissionKey);
        }
      }
    }
  }
  base.delete('system_settings');
  return base;
}

export function hasPermission(
  user: Pick<UserAccount, 'uid' | 'userId' | 'role' | 'isPrimarySuperAdmin'> | null | undefined,
  settings: SchoolSettings | null | undefined,
  permission: PermissionKey
): boolean {
  return resolveUserPermissions(user, settings).has(permission);
}

export function hasAnyPermission(
  user: Pick<UserAccount, 'uid' | 'userId' | 'role' | 'isPrimarySuperAdmin'> | null | undefined,
  settings: SchoolSettings | null | undefined,
  permissions: PermissionKey[]
): boolean {
  const resolved = resolveUserPermissions(user, settings);
  return permissions.some((p) => resolved.has(p));
}

export function mapTeacherCategoryToUserRole(category: TeacherRoleType | string): UserRole {
  switch (category) {
    case 'super_admin':
      return 'super_admin';
    case 'school_admin':
      return 'school_admin';
    case 'head_teacher':
      return 'head_teacher';
    case 'accountant':
      return 'accountant';
    case 'receptionist':
      return 'receptionist';
    case 'parent':
      return 'parent';
    case 'scanner':
      return 'scanner';
    case 'staff':
      return 'staff';
    case 'teacher':
    default:
      return 'teacher';
  }
}

export function getCategoryLabel(
  category: TeacherRoleType | string,
  lang: 'bn' | 'en'
): string {
  switch (category) {
    case 'super_admin':
      return lang === 'bn' ? 'সুপার / সিস্টেম অ্যাডমিন (Super/System Admin)' : 'Super/System Admin';
    case 'school_admin':
      return lang === 'bn' ? 'স্কুল অ্যাডমিন (School Admin)' : 'School Admin';
    case 'head_teacher':
      return lang === 'bn' ? 'প্রধান শিক্ষক (Head Teacher)' : 'Head Teacher';
    case 'teacher':
      return lang === 'bn' ? 'শিক্ষক (Teacher)' : 'Teacher';
    case 'accountant':
      return lang === 'bn' ? 'হিসাবরক্ষক (Accountant)' : 'Accountant';
    case 'receptionist':
      return lang === 'bn' ? 'রিসেপশনিস্ট (Receptionist)' : 'Receptionist';
    case 'parent':
      return lang === 'bn' ? 'অভিভাবক (Parent/Guardian)' : 'Parent/Guardian';
    case 'scanner':
      return lang === 'bn' ? 'স্ক্যানার ডিভাইস (Scanner Device)' : 'Scanner Device';
    case 'staff':
    default:
      return lang === 'bn' ? 'কর্মচারী (Staff)' : 'Staff';
  }
}

export function getDefaultTabForUser(
  user: Pick<UserAccount, 'uid' | 'userId' | 'role'> | null | undefined,
  settings: SchoolSettings | null | undefined
):
  | 'dashboard'
  | 'students'
  | 'teachers'
  | 'dailyEval'
  | 'qrScanner'
  | 'exams'
  | 'finance'
  | 'bannersNotices'
  | 'settings'
  | 'library'
  | 'myPortal' {
  if (!user) return 'myPortal';
  if (user.role === 'scanner') return 'qrScanner';
  if (user.role === 'student' || user.role === 'parent') return 'myPortal';
  if (hasPermission(user, settings, 'view_dashboard')) return 'dashboard';
  if (hasPermission(user, settings, 'personal_portal')) return 'myPortal';
  if (hasPermission(user, settings, 'qr_scan')) return 'qrScanner';
  return 'library';
}
