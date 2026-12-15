export type Language = 'bn' | 'en';

export type UserRole =
  | 'super_admin'
  | 'school_admin'
  | 'head_teacher'
  | 'teacher'
  | 'staff'
  | 'accountant'
  | 'receptionist'
  | 'student'
  | 'parent'
  | 'scanner';

export type TeacherRoleType =
  | 'teacher'
  | 'staff'
  | 'accountant'
  | 'receptionist'
  | 'parent'
  | 'scanner'
  | 'head_teacher'
  | 'school_admin'
  | 'super_admin';

export const LIMITS = {
  NAME_MAX: 160,
  TITLE_MAX: 240,
  BODY_MAX: 3000,
  COMMENT_MAX: 400,
  URL_MAX: 1000,
  CODE_MAX: 40,
  PHONE_MAX: 40,
  EMAIL_MAX: 160,
  ASSIGNED_CLASSES_MAX: 10,
} as const;

export interface UserAccount {
  uid: string;
  userId?: string;
  displayName: string;
  email: string;
  role: UserRole;
  assignmentStatus?: 'pending' | 'assigned' | 'linked';
  isPrimarySuperAdmin?: boolean;
  accountStatus?: 'active' | 'disabled';
  emailVerified?: boolean;
  providerId?: string;
  lastLoginAt?: unknown;
  linkedStudentId?: string;
  linkedStudentIds?: string[];
  linkedTeacherId?: string;
  photoUrl?: string;
  messengerId?: string;
  pushTokens?: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserPermissionOverride {
  allow?: string[];
  deny?: string[];
}

export interface SchoolSettings {
  nameBn: string;
  nameEn: string;
  eiin: string;
  established?: string;
  addressBn?: string;
  addressEn?: string;
  phone?: string;
  email?: string;
  website?: string;
  logoUrl?: string;
  headTeacherNameBn?: string;
  headTeacherNameEn?: string;
  headTeacherPhotoUrl?: string;
  missionBn?: string;
  missionEn?: string;
  aboutBn?: string;
  aboutEn?: string;
  academicYear: string;
  lateEntryTime?: string;
  earlyExitTime?: string;
  duplicateScanWindowSec: number;
  weeklyHolidays?: number[];
  holidayDates?: string[];
  cloudinaryCloudName?: string;
  cloudinaryUploadPreset?: string;
  whatsappEnabled: boolean;
  messengerEnabled?: boolean;
  pushEnabled?: boolean;
  messengerPageUsername?: string;
  messengerEnforce24hWindow?: boolean;
  messengerAllowTagFallback?: boolean;
  messengerDefaultTag?: string;
  pushConfig?: {
    apiKey?: string;
    projectId?: string;
    vapidKey?: string;
    messagingSenderId?: string;
    appId?: string;
  };
  headTeacherPhone?: string;
  staffAlertPhones?: string;
  whatsappTemplates?: WhatsAppTemplates;
  whatsappTemplatesDisabled?: Partial<Record<keyof WhatsAppTemplates, boolean>>;
  classSubjects?: Record<string, string[]>;
  rolePermissions?: Partial<Record<UserRole, string[]>>;
  userPermissionOverrides?: Record<string, UserPermissionOverride>;
  updatedBy?: string;
  updatedAt?: unknown;
}

export interface WhatsAppTemplates {
  studentEntryBn?: string;
  studentExitBn?: string;
  staffScanBn?: string;
  homeworkIncompleteBn?: string;
  classAbsentGuardianBn?: string;
  classAbsentHeadBn?: string;
  examResultBn?: string;
  feeUpdateBn?: string;
  noticeAlertBn?: string;
  directMessageBn?: string;
}

export interface HomeBanner {
  id: string;
  titleBn: string;
  titleEn: string;
  descriptionBn?: string;
  descriptionEn?: string;
  imageUrl: string;
  cloudinaryPublicId?: string;
  linkUrl?: string;
  order: number;
  active: boolean;
  startDate?: string;
  endDate?: string;
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Notice {
  id: string;
  titleBn: string;
  titleEn: string;
  bodyBn: string;
  bodyEn: string;
  category: 'General' | 'Important' | 'Emergency';
  audience: 'All' | 'Teachers' | 'Students' | 'Guardians';
  targetClass?: string;
  pinned: boolean;
  imageUrl?: string;
  cloudinaryPublicId?: string;
  publishDate: string;
  expiryDate?: string;
  status: 'Published' | 'Archived';
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StudentPublicProfile {
  id: string;
  studentCode: string;
  nameBn: string;
  nameEn: string;
  className: string;
  section: string;
  roll: string;
  academicYear: string;
  photoUrl?: string;
  cloudinaryPublicId?: string;
  bioBn?: string;
  bioEn?: string;
  status: 'Active' | 'Leave' | 'Transferred';
  updatedBy?: string;
  updatedAt?: unknown;
}

export interface StudentPrivateRecord {
  id: string;
  studentCode: string;
  admissionNo: string;
  nameBn: string;
  nameEn: string;
  photoUrl?: string;
  cloudinaryPublicId?: string;
  dob?: string;
  gender?: 'Male' | 'Female' | 'Other';
  bloodGroup?: string;
  address?: string;
  className: string;
  section: string;
  roll: string;
  academicYear: string;
  admissionDate?: string;
  previousSchool?: string;
  guardianName: string;
  guardianRelation?: string;
  guardianPhone: string;
  guardianWhatsapp?: string;
  guardianFacebookUrl?: string;
  guardianMessengerId?: string;
  pushTokens?: string[];
  guardianOptIn: boolean;
  guardianEmail?: string;
  emergencyContact?: string;
  birthRegNo?: string;
  portalUserId?: string;
  parentPortalUserId?: string;
  status: 'Active' | 'Leave' | 'Transferred';
  ownerUid?: string;
  parentUid?: string;
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TeacherPublicProfile {
  id: string;
  teacherCode: string;
  roleType?: TeacherRoleType;
  nameBn: string;
  nameEn: string;
  designationBn: string;
  designationEn: string;
  subject: string;
  qualification?: string;
  experience?: string;
  joiningDate?: string;
  photoUrl?: string;
  cloudinaryPublicId?: string;
  bioBn?: string;
  bioEn?: string;
  assignedClasses?: string[];
  status: 'Active' | 'OnLeave' | 'Inactive';
  updatedBy?: string;
  updatedAt?: unknown;
}

export interface TeacherPrivateRecord {
  id: string;
  teacherCode: string;
  roleType: TeacherRoleType;
  nameBn: string;
  nameEn: string;
  designationBn: string;
  designationEn: string;
  subject: string;
  qualification?: string;
  experience?: string;
  joiningDate?: string;
  bloodGroup?: string;
  address?: string;
  dob?: string;
  nidNumber?: string;
  bioBn?: string;
  bioEn?: string;
  portalUserId?: string;
  linkedStudentIds?: string[];
  phone: string;
  facebookProfileUrl?: string;
  messengerId?: string;
  pushTokens?: string[];
  email?: string;
  salaryAmount?: number;
  assignedClasses?: string[];
  photoUrl?: string;
  cloudinaryPublicId?: string;
  ownerUid?: string;
  status: 'Active' | 'OnLeave' | 'Inactive';
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface QrToken {
  id: string;
  token: string;
  holderType?: 'student' | TeacherRoleType;
  studentId: string;
  studentCode: string;
  nameBn: string;
  nameEn: string;
  className: string;
  section: string;
  roll: string;
  designationBn?: string;
  designationEn?: string;
  subject?: string;
  ownerUid?: string;
  photoUrl?: string;
  active: boolean;
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ScannerDevice {
  id: string;
  deviceCode: string;
  name: string;
  location: string;
  mode: 'Entry' | 'Exit' | 'General';
  active: boolean;
  online: boolean;
  lastSeenAt?: string;
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AttendanceEvent {
  id: string;
  personType?: 'student' | TeacherRoleType;
  studentId: string;
  studentCode: string;
  studentNameBn: string;
  studentNameEn: string;
  className: string;
  section: string;
  date: string;
  timeLabel: string;
  eventType: 'Entry' | 'Exit' | 'Manual_Present' | 'Manual_Absent' | 'Manual_Late';
  subject?: string;
  deviceId?: string;
  deviceName?: string;
  qrToken?: string;
  operationId: string;
  isLate?: boolean;
  isEarlyExit?: boolean;
  ownerUid?: string;
  parentUid?: string;
  recordedBy?: string;
  createdAt?: unknown;
}

export interface DailyEvaluation {
  id: string;
  date: string;
  className: string;
  section: string;
  subject: string;
  studentId: string;
  studentCode: string;
  studentNameBn: string;
  studentNameEn: string;
  homeworkStatus: 'Done' | 'Incomplete' | 'NA';
  classworkStatus: 'Done' | 'Incomplete' | 'NA';
  participation: 'Good' | 'Satisfactory' | 'Needs_Improvement';
  preparation?: 'Good' | 'Needs_Improvement';
  behavior: 'Good' | 'Satisfactory' | 'Needs_Improvement';
  comment?: string;
  teacherUid: string;
  teacherName: string;
  operationId: string;
  ownerUid?: string;
  parentUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExamMark {
  id: string;
  examId: string;
  examNameBn: string;
  examNameEn: string;
  academicYear: string;
  studentId: string;
  studentCode: string;
  studentNameBn: string;
  studentNameEn: string;
  className: string;
  section: string;
  roll: string;
  subject: string;
  marksObtained: number;
  fullMarks: number;
  passMarks: number;
  grade: string;
  gpa: number;
  published: boolean;
  ownerUid?: string;
  parentUid?: string;
  recordedBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StudentFee {
  id: string;
  studentId: string;
  studentCode: string;
  studentNameBn: string;
  studentNameEn: string;
  className: string;
  subject?: string;
  feeType: 'Admission' | 'Monthly_Tuition' | 'Exam' | 'Session' | 'Transport' | 'Other';
  monthLabel: string;
  amountDue: number;
  discount: number;
  fine: number;
  amountPaid: number;
  status: 'Unpaid' | 'Partial' | 'Paid';
  receiptNo?: string;
  paymentMethod?: string;
  paidDate?: string;
  ownerUid?: string;
  parentUid?: string;
  collectedBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface FinanceLedgerEntry {
  id: string;
  type: 'Income' | 'Expense';
  category: string;
  description: string;
  amount: number;
  accountType: 'Cash' | 'Bank';
  date: string;
  referenceNo?: string;
  recordedBy?: string;
  createdAt?: unknown;
}

export interface NotificationQueueItem {
  id: string;
  eventId: string;
  recipientName: string;
  recipientPhone?: string;
  studentId?: string;
  channel: 'WhatsApp' | 'Messenger' | 'Push' | 'Both' | 'All';
  templateType:
    | 'Attendance_Entry'
    | 'Attendance_Exit_Evaluation'
    | 'Daily_Evaluation'
    | 'Absent'
    | 'Exam_Result'
    | 'Notice'
    | 'Fee_Update'
    | 'Direct_Message';
  messageBn: string;
  messageEn: string;
  status: 'Pending' | 'Sent' | 'Delivered' | 'Failed';
  messengerStatus?: 'None' | 'Pending' | 'Sent' | 'Failed';
  pushStatus?: 'None' | 'Pending' | 'Sent' | 'Failed';
  errorReason?: string;
  ownerUid?: string;
  parentUid?: string;
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AuditLog {
  id: string;
  action: string;
  module: string;
  targetId: string;
  summary: string;
  actorUid: string;
  actorEmail?: string;
  actorRole: string;
  createdAt?: unknown;
}

export interface SchoolMessage {
  id: string;
  senderUid: string;
  senderName: string;
  senderRole: string;
  recipientType: 'student' | 'all_staff' | TeacherRoleType;
  recipientId: string;
  recipientUid?: string;
  recipientName: string;
  recipientPhone?: string;
  subject: string;
  body: string;
  sendWhatsapp: boolean;
  whatsappStatus: 'None' | 'Pending' | 'Sent' | 'Failed';
  messengerStatus?: 'None' | 'Pending' | 'Sent' | 'Failed';
  pushStatus?: 'None' | 'Pending' | 'Sent' | 'Failed';
  read: boolean;
  createdAt?: unknown;
}

export type LibraryVisibility = 'Public' | 'All' | 'Students' | 'Teachers' | 'Specific_Class';

export type LibraryCategory =
  | 'Textbook'
  | 'Reference'
  | 'Literature'
  | 'Science'
  | 'Exam_Guide'
  | 'Other';

export interface LibraryBook {
  id: string;
  titleBn: string;
  titleEn: string;
  author?: string;
  category: LibraryCategory;
  description?: string;
  visibility: LibraryVisibility;
  targetClass?: string;
  coverUrl?: string;
  coverPublicId?: string;
  pdfUrl: string;
  pdfFileName?: string;
  pdfSizeBytes?: number;
  published: boolean;
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface GuardianMessengerRecord {
  id: string;
  psid: string;
  guardianName?: string;
  studentIds?: string[];
  studentNames?: string[];
  teacherId?: string;
  consent: boolean;
  status: 'active' | 'disconnected' | 'blocked';
  lastInteractionAt?: string;
  lastMessagePreview?: string;
  linkedSource?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MessengerLogItem {
  id: string;
  studentId?: string;
  studentCode?: string;
  studentName?: string;
  guardianName?: string;
  psid: string;
  moduleType: string;
  subject?: string;
  messageText?: string;
  direction: 'inbound' | 'outbound';
  status: 'Pending' | 'Sent' | 'Failed' | 'Skipped';
  messagingType?: string;
  tag?: string;
  fbMessageId?: string;
  errorCode?: string;
  errorMessage?: string;
  sentByName?: string;
  sentByRole?: string;
  createdAt?: unknown;
}

export interface MessengerSettingsDoc {
  id?: string;
  pageId?: string;
  pageName?: string;
  pageUsername?: string;
  webhookVerified?: boolean;
  enforce24hWindow?: boolean;
  allowMessageTagFallback?: boolean;
  defaultMessageTag?: string;
  enabledModules?: Record<string, boolean>;
  lastWebhookEventAt?: string;
  lastConnectionTestAt?: string;
  lastSuccessfulSendAt?: string;
  lastError?: string;
  lastErrorAt?: string;
  updatedAt?: unknown;
}

export interface MessengerTemplateDoc {
  id: string;
  key: string;
  titleBn?: string;
  bodyBn: string;
  enabled: boolean;
  updatedAt?: unknown;
}

export interface SchoolSummary {
  totalStudents: number;
  activeStudents: number;
  totalTeachers: number;
  activeTeachers: number;
  totalClasses: number;
  classList: string[];
  publishedNoticesCount: number;
  activeBannersCount: number;
  todayDate: string;
  todayAttendanceCount: number;
  todayEvaluationsCount: number;
  syncedAt?: string;
  updatedBy?: string;
  updatedAt?: unknown;
}
