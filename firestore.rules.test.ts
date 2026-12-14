// Security TDD Specification Verification for Firestore Rules
// Verifies the "Dirty Dozen" adversarial payloads defined in s ecurity_spec.md

export interface RuleTestCase {
  id: number;
  name: string;
  collection: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  auth: { uid?: string; email?: string; email_verified?: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED' | 'ALLOW';
}

export const dirtyDozenTests: RuleTestCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Student PII Read',
    collection: 'students/stu_101',
    operation: 'get',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Privilege Escalation on Signup',
    collection: 'users/uid_attacker',
    operation: 'create',
    auth: { uid: 'uid_attacker', email: 'user@example.com', email_verified: true },
    payload: { uid: 'uid_attacker', displayName: 'Attacker', email: 'user@example.com', role: 'super_admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Shadow Field Injection on Notice',
    collection: 'notices/n_ghost',
    operation: 'create',
    auth: { uid: 'uid_admin', email: 'superadmin@example.com', email_verified: true },
    payload: { titleBn: 'Test', isSystemVerified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Unverified Email Spoofing',
    collection: 'school_settings/main',
    operation: 'update',
    auth: { uid: 'uid_spoof', email: 'superadmin@example.com', email_verified: false },
    payload: { nameBn: 'Hacked' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Oversized ID Poisoning',
    collection: `home_banners/${'a'.repeat(160)}`,
    operation: 'create',
    auth: { uid: 'uid_admin', email: 'superadmin@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Student Reading Another Student PII',
    collection: 'students/stu_other',
    operation: 'get',
    auth: { uid: 'uid_student_1', email: 's1@school.edu', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Student Modifying Own Fees',
    collection: 'student_fees/fee_1',
    operation: 'update',
    auth: { uid: 'uid_student_1', email: 's1@school.edu', email_verified: true },
    payload: { status: 'Paid', amountPaid: 0 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Teacher Altering Finance Ledger',
    collection: 'finance_ledger/entry_1',
    operation: 'create',
    auth: { uid: 'uid_teacher', email: 't1@school.edu', email_verified: true },
    payload: { type: 'Expense', amount: 50000 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Tampering with Audit Logs',
    collection: 'audit_logs/log_1',
    operation: 'delete',
    auth: { uid: 'uid_admin', email: 'superadmin@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Forged Client Timestamp',
    collection: 'notices/n_backdate',
    operation: 'create',
    auth: { uid: 'uid_admin', email: 'superadmin@example.com', email_verified: true },
    payload: { createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Unbounded String / Array Exhaustion',
    collection: 'teacher_public_profiles/t_1',
    operation: 'create',
    auth: { uid: 'uid_admin', email: 'superadmin@example.com', email_verified: true },
    payload: { assignedClasses: Array(15).fill('Class 10') },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Blanket List Scraping of Notification Queue',
    collection: 'notification_queue',
    operation: 'list',
    auth: { uid: 'uid_student_1', email: 's1@school.edu', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 13,
    name: 'Unauthenticated Read of Guardian Messenger PSID Mapping',
    collection: 'guardian_messenger/12345678901234',
    operation: 'get',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 14,
    name: 'Student Listing Messenger Delivery Logs',
    collection: 'messenger_logs',
    operation: 'list',
    auth: { uid: 'uid_student_1', email: 's1@school.edu', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 15,
    name: 'Public Read of Unified Central School Summary (Zero PII)',
    collection: 'school_summary/main',
    operation: 'get',
    auth: null,
    expected: 'ALLOW',
  },
  {
    id: 16,
    name: 'Parent Denied Writing Central School Summary',
    collection: 'school_summary/main',
    operation: 'update',
    auth: { uid: 'uid_parent_1', email: 'p1@school.edu', email_verified: true },
    payload: { totalStudents: 999 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 17,
    name: 'Parent Denied Reading Unlinked Student PII',
    collection: 'students/stu_unlinked',
    operation: 'get',
    auth: { uid: 'uid_parent_1', email: 'p1@school.edu', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 18,
    name: 'Parent Denied Reading Unlinked Student Exam Marks',
    collection: 'exam_marks/mark_unlinked',
    operation: 'get',
    auth: { uid: 'uid_parent_1', email: 'p1@school.edu', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 19,
    name: 'Parent Denied Reading Unlinked Student Fees',
    collection: 'student_fees/fee_unlinked',
    operation: 'get',
    auth: { uid: 'uid_parent_1', email: 'p1@school.edu', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 20,
    name: 'Parent Denied Reading Unlinked Child Notification Queue Entry',
    collection: 'notification_queue/notif_unlinked',
    operation: 'get',
    auth: { uid: 'uid_parent_1', email: 'p1@school.edu', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 21,
    name: 'School Admin Denied Promoting Self or Others to Super Admin',
    collection: 'users/uid_target',
    operation: 'update',
    auth: { uid: 'uid_school_admin', email: 'schooladmin@school.edu', email_verified: true },
    payload: { role: 'super_admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 22,
    name: 'School Admin Denied Modifying Own Role or Permissions',
    collection: 'users/uid_school_admin',
    operation: 'update',
    auth: { uid: 'uid_school_admin', email: 'schooladmin@school.edu', email_verified: true },
    payload: { role: 'super_admin' },
    expected: 'PERMISSION_DENIED',
  },
];



