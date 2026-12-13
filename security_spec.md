# Security Specification & Threat Model (Payload-First TDD)

## 1. Data Invariants
1. **Default-Deny Catch-All**: Every unmatched path under `/databases/{database}/documents` is denied.
2. **PII Isolation (Split Collections)**: `student_public_profiles` and `teacher_public_profiles` contain strictly school-approved non-PII directory data. Sensitive PII (`students`, `teachers`, `student_fees`, `finance_ledger`, `audit_logs`, `notification_queue`) is strictly gated to authorized Staff/Admin or the verified owning Student/Parent (`ownerUid` / `parentUid`).
3. **Privilege Escalation Prevention**: Self-registered `users/{uid}` documents may only claim `'student'` or `'parent'` roles; elevated roles (`super_admin`, `school_admin`, `head_teacher`, `teacher`, `accountant`, `receptionist`) require `isAdmin()`.
4. **Path Variable & Payload Sizing Guard**: All document IDs match `^[a-zA-Z0-9_\\-]+$` (`<= 128` chars), and every string/array field enforces explicit size bounds.
5. **Temporal Integrity & Immutability**: `createdAt == request.time` on create, `updatedAt == request.time` on update, and `createdAt`/`createdBy` remain immutable.
6. **Audit Log Immutability**: `audit_logs` are append-only (`allow update, delete: if false;`).
7. **QR Token Safety**: `qr_tokens` never store passwords or guardian contact info, and token creation/revocation is restricted to staff/admin.

## 2. The "Dirty Dozen" Attack Payloads
1. **Unauthenticated Student PII Read**: Anonymous `get /students/stu_101` -> `PERMISSION_DENIED`.
2. **Privilege Escalation on Signup**: Non-admin creates `/users/{uid}` with `role: "super_admin"` -> `PERMISSION_DENIED`.
3. **Shadow Field Injection on Notice**: Non-admin or admin writes `notices/n1` with extra ghost field `isSystemVerified: true` -> `PERMISSION_DENIED`.
4. **Unverified Email Spoofing**: Unverified Firebase token (`email_verified: false`) with admin email attempts write -> `PERMISSION_DENIED`.
5. **Oversized ID Poisoning**: Document ID of 200 chars or containing `/` / `$` -> `PERMISSION_DENIED`.
6. **Student Reading Another Student's PII**: Student A attempts `get /students/stu_B` or blanket `list /students` -> `PERMISSION_DENIED`.
7. **Student Modifying Own Fees**: Student attempts `update /student_fees/fee_1` to set `status: "Paid"` -> `PERMISSION_DENIED`.
8. **Teacher Altering Finance Ledger**: Teacher role attempts `create /finance_ledger/entry_1` -> `PERMISSION_DENIED`.
9. **Tampering with Audit Logs**: Even Admin attempts `delete /audit_logs/log_1` or `update /audit_logs/log_1` -> `PERMISSION_DENIED`.
10. **Forged Client Timestamp**: Write with backdated `createdAt` instead of `request.time` -> `PERMISSION_DENIED`.
11. **Unbounded String / Payload Exhaustion**: Write `bodyBn` exceeding `3000` chars or `assignedClasses` exceeding `10` items -> `PERMISSION_DENIED`.
12. **Blanket List Scraping of Notification Queue**: Student attempts `list /notification_queue` without `ownerUid == auth.uid` filter -> `PERMISSION_DENIED`.
