import React, { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Search,
  Download,
  QrCode,
  Edit3,
  Trash2,
  X,
  Eye,
  EyeOff,
  CheckCircle2,
} from 'lucide-react';
import QRCode from 'qrcode';
import {
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  normalizePortalIdentifierToEmail,
  OperationType,
  provisionPortalFirebaseAccount,
  validatePortalUserId,
  type ProvisionPortalAccountResult,
} from '../../lib/firebase';
import { useT } from '../../i18n/translations';
import { hasPermission } from '../../lib/permissions';
import { getSchoolClassOptions } from '../../lib/whatsappTemplates';
import { enqueueOperation, type SecondaryWriteSpec } from '../../lib/offlineSync';
import { CloudinaryImageUpload } from '../CloudinaryImageUpload';
import { ExamMarksheetSection } from '../ExamMarksheetSection';
import { StandardIdCard } from '../StandardIdCard';
import { MessengerPushCard } from '../MessengerPushCard';
import { downloadIdCardA4SheetPdf } from '../../lib/idCardPdf';
import { isValidWhatsappPhone, pickValidPhone } from '../../lib/phone';
import type {
  AttendanceEvent,
  DailyEvaluation,
  ExamMark,
  Language,
  QrToken,
  SchoolSettings,
  StudentFee,
  StudentPrivateRecord,
  UserAccount,
} from '../../types/school';

interface StudentsViewProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  students: StudentPrivateRecord[];
  qrTokens: QrToken[];
  attendance: AttendanceEvent[];
  evaluations: DailyEvaluation[];
  examMarks: ExamMark[];
  fees: StudentFee[];
  portalToken?: string | null;
  isOffline?: boolean;
  onPortalSyncSuccess?: () => void | Promise<void>;
  onPendingChanged?: () => void | Promise<void>;
  onLocalStudentsChange?: React.Dispatch<React.SetStateAction<StudentPrivateRecord[]>>;
  onLocalQrTokensChange?: React.Dispatch<React.SetStateAction<QrToken[]>>;
  onOpenSettings: () => void;
}

export const StudentsView: React.FC<StudentsViewProps> = ({
  lang,
  user,
  settings,
  students,
  qrTokens,
  attendance,
  evaluations,
  examMarks,
  fees,
  portalToken,
  isOffline = false,
  onPortalSyncSuccess,
  onPendingChanged,
  onLocalStudentsChange,
  onLocalQrTokensChange,
  onOpenSettings,
}) => {
  const t = useT(lang);
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('All');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<StudentPrivateRecord | null>(null);
  const [selectedStudent, setSelectedStudent] = useState<StudentPrivateRecord | null>(null);
  const [profileTab, setProfileTab] = useState<'info' | 'attendance' | 'eval' | 'marks' | 'fees' | 'idcard'>('info');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [exportingBatchCards, setExportingBatchCards] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [showStudentPass, setShowStudentPass] = useState(false);
  const [showParentPass, setShowParentPass] = useState(false);
  const [attMonthFilter, setAttMonthFilter] = useState<string>(() =>
    new Date().toISOString().slice(0, 7)
  );
  const [evalDateFilter, setEvalDateFilter] = useState<string>(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [showAllEvalDates, setShowAllEvalDates] = useState(false);

  const [form, setForm] = useState({
    studentCode: '',
    admissionNo: '',
    nameBn: '',
    nameEn: '',
    className: 'Class 9',
    section: 'A',
    roll: '01',
    academicYear: settings.academicYear || '2026',
    gender: 'Male' as 'Male' | 'Female' | 'Other',
    bloodGroup: 'O+',
    dob: '2011-01-01',
    address: '',
    guardianName: '',
    guardianRelation: 'Father',
    guardianPhone: '',
    guardianWhatsapp: '',
    guardianFacebookUrl: '',
    guardianOptIn: true,
    birthRegNo: '',
    portalUserId: '',
    portalPassword: '',
    parentPortalUserId: '',
    parentPortalPassword: '',
    photoUrl: '',
    cloudinaryPublicId: '',
    status: 'Active' as 'Active' | 'Leave' | 'Transferred',
  });

  const canEditStudents = hasPermission(user, settings, 'students_admission');
  const effectiveOffline = isOffline || (typeof navigator !== 'undefined' && !navigator.onLine);

  const activeToken = selectedStudent
    ? qrTokens.find((q) => q.studentId === selectedStudent.id && q.active)
    : undefined;

  const hasSaturdaySchool = useMemo(
    () =>
      attendance.some((a) => {
        if (!a.date) return false;
        const dt = new Date(`${a.date}T00:00:00`);
        return !Number.isNaN(dt.getTime()) && dt.getDay() === 6;
      }),
    [attendance]
  );

  const studentMonthlyAttendance = useMemo(() => {
    if (!selectedStudent) {
      return { workingDays: 0, offDays: 0, presentDays: 0, dailyRows: [] };
    }
    const [yrStr, moStr] = (attMonthFilter || new Date().toISOString().slice(0, 7)).split('-');
    const year = Number(yrStr) || new Date().getFullYear();
    const monthNum = Number(moStr) || new Date().getMonth() + 1;
    const daysInMonth = new Date(year, monthNum, 0).getDate();
    const now = new Date();
    const currentYm = now.toISOString().slice(0, 7);
    const limitDay =
      attMonthFilter === currentYm
        ? now.getDate()
        : attMonthFilter > currentYm
          ? 0
          : daysInMonth;

    const weeklyOffSet = new Set<number>(
      Array.isArray(settings.weeklyHolidays)
        ? settings.weeklyHolidays
        : hasSaturdaySchool
          ? [5]
          : [5, 6]
    );
    const manualHolidaySet = new Set<string>(
      Array.isArray(settings.holidayDates) ? settings.holidayDates : []
    );

    let offDays = 0;
    let workingDays = 0;
    const offDateSet = new Set<string>();
    for (let d = 1; d <= limitDay; d++) {
      const dt = new Date(year, monthNum - 1, d);
      const dow = dt.getDay();
      const dateIso = `${year}-${String(monthNum).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const isOffDay = weeklyOffSet.has(dow) || manualHolidaySet.has(dateIso);
      if (isOffDay) {
        offDays += 1;
        offDateSet.add(dateIso);
      } else {
        workingDays += 1;
      }
    }

    const monthEvents = attendance.filter(
      (a) => a.studentId === selectedStudent.id && (a.date || '').startsWith(attMonthFilter)
    );
    const byDate = new Map<string, AttendanceEvent[]>();
    monthEvents.forEach((ev) => {
      const list = byDate.get(ev.date) || [];
      list.push(ev);
      byDate.set(ev.date, list);
    });

    const dailyRows = Array.from(byDate.entries())
      .map(([date, evs]) => {
        const sorted = [...evs].sort((a, b) =>
          (a.timeLabel || '').localeCompare(b.timeLabel || '')
        );
        const dtObj = new Date(`${date}T00:00:00`);
        const isHoliday =
          offDateSet.has(date) ||
          manualHolidaySet.has(date) ||
          (!Number.isNaN(dtObj.getTime()) && weeklyOffSet.has(dtObj.getDay()));
        const hasPresent = sorted.some(
          (e) =>
            e.eventType === 'Entry' ||
            e.eventType === 'Exit' ||
            e.eventType === 'Manual_Present' ||
            e.eventType === 'Manual_Late'
        );
        const entryEv = sorted.find(
          (e) =>
            e.eventType === 'Entry' ||
            e.eventType === 'Manual_Present' ||
            e.eventType === 'Manual_Late'
        );
        const exitEv = [...sorted].reverse().find((e) => e.eventType === 'Exit');
        const isLate = sorted.some((e) => Boolean(e.isLate) || e.eventType === 'Manual_Late');
        return {
          date,
          events: sorted,
          isHoliday,
          hasPresent,
          entryTime: entryEv?.timeLabel || '',
          exitTime: exitEv?.timeLabel || '',
          isLate,
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date));

    const presentDays = dailyRows.filter((r) => r.hasPresent && !r.isHoliday).length;
    return { workingDays, offDays, presentDays, dailyRows };
  }, [
    selectedStudent,
    attendance,
    attMonthFilter,
    hasSaturdaySchool,
    settings.weeklyHolidays,
    settings.holidayDates,
  ]);

  const studentFilteredEvals = useMemo(() => {
    if (!selectedStudent) return [];
    return evaluations
      .filter((ev) => {
        if (ev.studentId !== selectedStudent.id) return false;
        if (!showAllEvalDates && evalDateFilter) {
          return ev.date === evalDateFilter;
        }
        return true;
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [selectedStudent, evaluations, evalDateFilter, showAllEvalDates]);

  useEffect(() => {
    if (!activeToken) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(activeToken.token, { width: 380, margin: 2 })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''));
  }, [activeToken]);

  const schoolClasses = useMemo(
    () => getSchoolClassOptions(settings, students),
    [settings, students]
  );
  const classes = ['All', ...schoolClasses];

  const filtered = students.filter((s) => {
    if (classFilter !== 'All' && s.className !== classFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      s.nameBn.toLowerCase().includes(q) ||
      s.nameEn.toLowerCase().includes(q) ||
      s.studentCode.toLowerCase().includes(q) ||
      s.roll.toLowerCase().includes(q)
    );
  });

  const openCreate = () => {
    setEditing(null);
    setFormError(null);
    setShowStudentPass(false);
    setShowParentPass(false);
    const nextNum = String(students.length + 1).padStart(3, '0');
    const code = `STD-${settings.academicYear}-${nextNum}`;
    setForm({
      studentCode: code,
      admissionNo: `ADM-${settings.academicYear}-${nextNum}`,
      nameBn: '',
      nameEn: '',
      className: 'Class 9',
      section: 'A',
      roll: nextNum,
      academicYear: settings.academicYear || '2026',
      gender: 'Male',
      bloodGroup: 'O+',
      dob: '2011-01-01',
      address: '',
      guardianName: '',
      guardianRelation: 'Father',
      guardianPhone: '',
      guardianWhatsapp: '',
      guardianFacebookUrl: '',
      guardianOptIn: true,
      birthRegNo: '',
      portalUserId: code,
      portalPassword: '',
      parentPortalUserId: '',
      parentPortalPassword: '',
      photoUrl: '',
      cloudinaryPublicId: '',
      status: 'Active',
    });
    setShowModal(true);
  };

  const openEdit = (stu: StudentPrivateRecord) => {
    setEditing(stu);
    setFormError(null);
    setShowStudentPass(false);
    setShowParentPass(false);
    const cleanPhone = stu.guardianPhone === '+8801' ? '' : stu.guardianPhone;
    const cleanWhatsapp =
      pickValidPhone(stu.guardianWhatsapp) ||
      (stu.guardianWhatsapp === '+8801' ? '' : stu.guardianWhatsapp || '');
    setForm({
      studentCode: stu.studentCode,
      admissionNo: stu.admissionNo,
      nameBn: stu.nameBn,
      nameEn: stu.nameEn,
      className: stu.className,
      section: stu.section,
      roll: stu.roll,
      academicYear: stu.academicYear,
      gender: stu.gender || 'Male',
      bloodGroup: stu.bloodGroup || '',
      dob: stu.dob || '',
      address: stu.address || '',
      guardianName: stu.guardianName,
      guardianRelation: stu.guardianRelation || 'Father',
      guardianPhone: cleanPhone,
      guardianWhatsapp: cleanWhatsapp,
      guardianFacebookUrl: stu.guardianFacebookUrl || '',
      guardianOptIn: stu.guardianOptIn,
      birthRegNo: stu.birthRegNo || '',
      portalUserId: stu.portalUserId || stu.studentCode,
      portalPassword: '',
      parentPortalUserId: stu.parentPortalUserId || '',
      parentPortalPassword: '',
      photoUrl: stu.photoUrl || '',
      cloudinaryPublicId: stu.cloudinaryPublicId || '',
      status: stu.status,
    });
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const studentIdCheck = validatePortalUserId(
      form.portalUserId.trim() || form.studentCode.trim(),
      lang
    );
    if (!studentIdCheck.ok) {
      setFormError(studentIdCheck.error);
      return;
    }
    const trimmedPortalUserId = studentIdCheck.userId;
    const trimmedPassword = form.portalPassword.trim();

    const rawParentId = form.parentPortalUserId.trim();
    let trimmedParentId = '';
    let parentNormalizedEmail = '';
    if (rawParentId) {
      const parentIdCheck = validatePortalUserId(rawParentId, lang);
      if (!parentIdCheck.ok) {
        setFormError(parentIdCheck.error);
        return;
      }
      if (parentIdCheck.email === studentIdCheck.email) {
        setFormError(
          lang === 'bn'
            ? 'শিক্ষার্থী এবং অভিভাবকের পোর্টাল User ID একই হতে পারবে না। অনুগ্রহ করে ভিন্ন User ID দিন।'
            : 'Student and Guardian Portal User IDs cannot be identical. Please use different User IDs.'
        );
        return;
      }
      trimmedParentId = parentIdCheck.userId;
      parentNormalizedEmail = parentIdCheck.email;
    }
    const trimmedParentPass = form.parentPortalPassword.trim();

    const needsStudentAuthCreate = !editing || !editing.ownerUid;
    const wantsStudentCredentialChange = Boolean(
      editing?.ownerUid &&
        (trimmedPassword.length > 0 ||
          (editing.portalUserId && trimmedPortalUserId !== editing.portalUserId))
    );
    const isParentIdChanged = Boolean(
      trimmedParentId && trimmedParentId !== (editing?.parentPortalUserId || '')
    );
    const needsParentAuthCreateOrLink = Boolean(
      trimmedParentId && (!editing?.parentUid || isParentIdChanged)
    );
    const wantsParentPasswordChange = Boolean(
      editing?.parentUid && !isParentIdChanged && trimmedParentPass.length > 0
    );

    if (!isValidWhatsappPhone(form.guardianPhone)) {
      setFormError(
        lang === 'bn'
          ? 'সঠিক অভিভাবকের মোবাইল নম্বর দিন (যেমন: 017XXXXXXXX বা +88017XXXXXXXX)।'
          : 'Please enter a valid full guardian mobile number (e.g. 017XXXXXXXX or +88017XXXXXXXX).'
      );
      return;
    }
    if (needsStudentAuthCreate && trimmedPassword.length < 6) {
      setFormError(
        lang === 'bn'
          ? 'শিক্ষার্থীর Firebase Auth অ্যাকাউন্টের জন্য পোর্টাল User ID এবং কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড আবশ্যক।'
          : 'Portal User ID and a password (min 6 chars) are required to create the student Firebase Auth account.'
      );
      return;
    }
    if (trimmedPassword.length > 0 && trimmedPassword.length < 6) {
      setFormError(
        lang === 'bn'
          ? 'শিক্ষার্থীর পোর্টাল পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।'
          : 'Student portal password must be at least 6 characters.'
      );
      return;
    }
    if (trimmedParentPass.length > 0 && trimmedParentPass.length < 6) {
      setFormError(
        lang === 'bn'
          ? 'অভিভাবক পোর্টাল পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।'
          : 'Parent portal password must be at least 6 characters.'
      );
      return;
    }
    if (
      effectiveOffline &&
      (needsStudentAuthCreate ||
        wantsStudentCredentialChange ||
        needsParentAuthCreateOrLink ||
        wantsParentPasswordChange)
    ) {
      setFormError(
        lang === 'bn'
          ? 'অফলাইন অবস্থায় নতুন User ID ও পাসওয়ার্ড দিয়ে শিক্ষার্থী বা অভিভাবকের Firebase Auth অ্যাকাউন্ট তৈরি বা পরিবর্তন করা যাবে না। অনুগ্রহ করে ইন্টারনেট সংযোগ চালু করে আবার চেষ্টা করুন।'
          : 'Cannot create or update student/guardian Firebase Auth accounts while offline. Please connect to the internet and try again.'
      );
      return;
    }

    const isAdminUser = user.role === 'super_admin' || user.role === 'school_admin';
    if (!isAdminUser && (needsStudentAuthCreate || needsParentAuthCreateOrLink)) {
      setFormError(
        lang === 'bn'
          ? 'নতুন শিক্ষার্থী বা অভিভাবকের Firebase Auth অ্যাকাউন্ট তৈরি করতে School Admin বা Super Admin হিসেবে লগইন করুন।'
          : 'Only School Admin or Super Admin can create Firebase Auth accounts for students and guardians.'
      );
      return;
    }
    if (wantsStudentCredentialChange || wantsParentPasswordChange) {
      setFormError(
        lang === 'bn'
          ? 'ইতিমধ্যে তৈরি Firebase Auth অ্যাকাউন্টের পাসওয়ার্ড বা শিক্ষার্থীর User ID এখান থেকে পরিবর্তন করা যাবে না। অনুগ্রহ করে পাসওয়ার্ড খালি রাখুন অথবা Firebase Console থেকে পাসওয়ার্ড রিসেট করুন।'
          : 'Cannot modify the password or student User ID of an already-linked Firebase Auth account here. Leave password blank or reset via Firebase Console.'
      );
      return;
    }

    setSaving(true);
    try {
      const id = editing ? editing.id : `stu_${Date.now()}`;
      const privatePayload: Record<string, unknown> = {
        studentCode: form.studentCode.trim().slice(0, 40),
        admissionNo: form.admissionNo.trim().slice(0, 40),
        nameBn: form.nameBn.trim().slice(0, 160),
        nameEn: form.nameEn.trim().slice(0, 160),
        photoUrl: form.photoUrl.trim(),
        cloudinaryPublicId: form.cloudinaryPublicId.trim(),
        dob: form.dob,
        gender: form.gender,
        bloodGroup: form.bloodGroup,
        address: form.address.trim().slice(0, 300),
        className: form.className.trim().slice(0, 40),
        section: form.section.trim().slice(0, 40),
        roll: form.roll.trim().slice(0, 20),
        academicYear: form.academicYear.trim().slice(0, 20),
        guardianName: form.guardianName.trim().slice(0, 160),
        guardianRelation: form.guardianRelation.trim().slice(0, 60),
        guardianPhone: (pickValidPhone(form.guardianPhone) || form.guardianPhone.trim()).slice(0, 40),
        guardianWhatsapp: pickValidPhone(form.guardianWhatsapp, form.guardianPhone).slice(0, 40),
        guardianFacebookUrl: form.guardianFacebookUrl.trim().slice(0, 300),
        guardianOptIn: form.guardianOptIn,
        birthRegNo: form.birthRegNo.trim().slice(0, 80),
        portalUserId: trimmedPortalUserId,
        parentPortalUserId: trimmedParentId,
        status: form.status,
      };

      const tokenId = `QR_${form.studentCode.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now().toString(36)}`;
      const qrTokenPayload = !editing
        ? {
            id: tokenId,
            token: tokenId,
            holderType: 'student',
            studentId: id,
            studentCode: privatePayload.studentCode,
            nameBn: privatePayload.nameBn,
            nameEn: privatePayload.nameEn,
            className: privatePayload.className,
            section: privatePayload.section,
            roll: privatePayload.roll,
            ownerUid: '',
            photoUrl: privatePayload.photoUrl,
            active: true,
          }
        : undefined;

      if (portalToken) {
        const resp = await fetch('/api/portal/students', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({
            docId: id,
            payload: {
              ...privatePayload,
              createdBy: editing?.createdBy || user.uid,
              createdAt: editing?.createdAt || new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            qrToken: qrTokenPayload,
            portalCredential:
              trimmedPortalUserId &&
              (trimmedPassword.length >= 6 || trimmedPortalUserId !== editing?.portalUserId)
                ? {
                    userId: trimmedPortalUserId,
                    password: trimmedPassword || undefined,
                    displayName: form.nameBn.trim() || form.nameEn.trim(),
                  }
                : undefined,
            parentCredential:
              trimmedParentId &&
              (trimmedParentPass.length >= 6 || trimmedParentId !== editing?.parentPortalUserId)
                ? {
                    userId: trimmedParentId,
                    password: trimmedParentPass || undefined,
                    displayName: form.guardianName.trim() || `${form.nameBn.trim()} অভিভাবক`,
                  }
                : undefined,
          }),
        });
        const respJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (!resp.ok || !respJson.ok) {
          setFormError(respJson.error || 'Failed to save student record.');
          setSaving(false);
          return;
        }
        await onPortalSyncSuccess?.();
        if (editing && selectedStudent?.id === id) {
          setSelectedStudent({
            ...editing,
            ...(privatePayload as Partial<StudentPrivateRecord>),
            id,
          });
        }
        setShowModal(false);
        return;
      }

      // অফলাইন মোডে pending_ops কিউতে সংরক্ষণ ও লোকাল স্টেট আপডেট
      if (effectiveOffline) {
        const secondaryWrites: SecondaryWriteSpec[] = [
          {
            collection: 'student_public_profiles',
            docId: id,
            data: {
              studentCode: privatePayload.studentCode,
              nameBn: privatePayload.nameBn,
              nameEn: privatePayload.nameEn,
              className: privatePayload.className,
              section: privatePayload.section,
              roll: privatePayload.roll,
              academicYear: privatePayload.academicYear,
              photoUrl: privatePayload.photoUrl,
              cloudinaryPublicId: privatePayload.cloudinaryPublicId,
              status: privatePayload.status,
              updatedBy: user.uid,
            },
          },
        ];

        if (!editing && qrTokenPayload) {
          const { id: _dropQrId, ...qrFirestoreFields } = qrTokenPayload;
          void _dropQrId;
          secondaryWrites.push({
            collection: 'qr_tokens',
            docId: tokenId,
            data: {
              ...qrFirestoreFields,
              createdBy: user.uid,
            },
          });
        }

        await enqueueOperation({
          type: 'student',
          action: editing ? 'update' : 'create',
          docId: id,
          payload: {
            ...privatePayload,
            createdBy: editing?.createdBy || user.uid,
            updatedBy: user.uid,
          },
          secondaryWrites,
        });

        const nextStudentRecord: StudentPrivateRecord = {
          ...(editing || ({} as StudentPrivateRecord)),
          ...(privatePayload as unknown as StudentPrivateRecord),
          id,
        };

        onLocalStudentsChange?.((prev) => {
          const exists = prev.some((item) => item.id === id);
          if (exists) {
            return prev.map((item) => (item.id === id ? nextStudentRecord : item));
          }
          return [nextStudentRecord, ...prev];
        });

        if (!editing && qrTokenPayload) {
          onLocalQrTokensChange?.((prev) => [
            {
              ...(qrTokenPayload as unknown as QrToken),
              id: tokenId,
            },
            ...prev,
          ]);
        }

        if (selectedStudent?.id === id) {
          setSelectedStudent(nextStudentRecord);
        }

        await onPendingChanged?.();
        setShowModal(false);
        return;
      }

      const idToken = await auth?.currentUser?.getIdToken().catch(() => null);

      // Pre-check guardian existing account or password requirement BEFORE provisioning student Auth
      if (needsParentAuthCreateOrLink && trimmedParentId) {
        const checkEmail =
          parentNormalizedEmail || normalizePortalIdentifierToEmail(trimmedParentId).email;
        const parentSnap = checkEmail
          ? await getDocs(
              query(collection(db, 'users'), where('email', '==', checkEmail), limit(1))
            ).catch(() => null)
          : null;
        const existingParent = parentSnap && !parentSnap.empty
          ? (parentSnap.docs[0].data() as UserAccount)
          : null;

        if (existingParent && existingParent.role !== 'parent') {
          setFormError(
            lang === 'bn'
              ? `অভিভাবক User ID "${trimmedParentId}" ইতিমধ্যে "${existingParent.role}" অ্যাকাউন্টে ব্যবহৃত হয়েছে। ভিন্ন User ID দিন।`
              : `Guardian User ID "${trimmedParentId}" already belongs to a "${existingParent.role}" account. Please use a different User ID.`
          );
          setSaving(false);
          return;
        }
        if (!existingParent && trimmedParentPass.length < 6) {
          setFormError(
            lang === 'bn'
              ? `নতুন অভিভাবক অ্যাকাউন্ট "${trimmedParentId}" তৈরি করতে কমপক্ষে ৬ অক্ষরের অভিভাবক পাসওয়ার্ড দিন।`
              : `Please enter at least a 6-character password to create the new guardian account "${trimmedParentId}".`
          );
          setSaving(false);
          return;
        }
      }

      let studentUid = editing?.ownerUid || '';
      let studentProvision: ProvisionPortalAccountResult | null = null;
      if (needsStudentAuthCreate) {
        try {
          studentProvision = await provisionPortalFirebaseAccount({
            rawUserId: trimmedPortalUserId,
            password: trimmedPassword,
            displayName: form.nameBn.trim() || form.nameEn.trim() || trimmedPortalUserId,
            role: 'student',
            lang,
            idToken,
          });
          studentUid = studentProvision.uid;
          privatePayload.portalUserId = studentProvision.userId;
        } catch (stuAuthErr) {
          setFormError(
            stuAuthErr instanceof Error
              ? stuAuthErr.message
              : lang === 'bn'
                ? 'শিক্ষার্থীর Firebase Auth অ্যাকাউন্ট তৈরি ব্যর্থ হয়েছে।'
                : 'Failed to create student Firebase Auth account.'
          );
          setSaving(false);
          return;
        }
      }

      let parentUid = editing?.parentUid || '';
      let parentProvision: ProvisionPortalAccountResult | null = null;
      if (needsParentAuthCreateOrLink && trimmedParentId) {
        try {
          parentProvision = await provisionPortalFirebaseAccount({
            rawUserId: trimmedParentId,
            password: trimmedParentPass,
            displayName:
              form.guardianName.trim() || `${form.nameBn.trim() || form.nameEn.trim()} অভিভাবক`,
            role: 'parent',
            lang,
            allowExistingParentReuse: true,
            idToken,
          });
          parentUid = parentProvision.uid;
          privatePayload.parentPortalUserId = parentProvision.userId;
        } catch (parAuthErr) {
          setFormError(
            parAuthErr instanceof Error
              ? parAuthErr.message
              : lang === 'bn'
                ? 'অভিভাবকের Firebase Auth অ্যাকাউন্ট তৈরি ব্যর্থ হয়েছে।'
                : 'Failed to create guardian Firebase Auth account.'
          );
          setSaving(false);
          return;
        }
      }

      if (studentUid) {
        privatePayload.ownerUid = studentUid;
        if (qrTokenPayload) {
          qrTokenPayload.ownerUid = studentUid;
        }
      }
      if (parentUid) {
        privatePayload.parentUid = parentUid;
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();
      const studentDisplayName = (
        form.nameBn.trim() ||
        form.nameEn.trim() ||
        trimmedPortalUserId
      ).slice(0, 160);
      const parentDisplayName = (
        form.guardianName.trim() ||
        `${form.nameBn.trim() || form.nameEn.trim()} অভিভাবক`
      ).slice(0, 160);
      const cleanPhotoUrl =
        form.photoUrl.trim() &&
        (/^https?:\/\//i.test(form.photoUrl.trim()) || form.photoUrl.trim().startsWith('/src/assets/'))
          ? form.photoUrl.trim()
          : '';
      const studentAccountStatus = form.status === 'Transferred' ? 'disabled' : 'active';

      if (studentProvision && studentUid) {
        if (studentProvision.needsClientUserDocWrite) {
          const stuUserPayload: Record<string, unknown> = {
            uid: studentUid,
            userId: studentProvision.userId.slice(0, 80),
            displayName: studentDisplayName,
            email: studentProvision.email,
            role: 'student',
            assignmentStatus: 'linked',
            isPrimarySuperAdmin: false,
            accountStatus: studentAccountStatus,
            emailVerified: false,
            providerId: 'password',
            linkedStudentId: id,
            linkedStudentIds: [id],
            createdAt: now,
            updatedAt: now,
          };
          if (cleanPhotoUrl) {
            stuUserPayload.photoUrl = cleanPhotoUrl;
          }
          batch.set(doc(db, 'users', studentUid), stuUserPayload);
        } else {
          batch.update(doc(db, 'users', studentUid), {
            userId: studentProvision.userId.slice(0, 80),
            displayName: studentDisplayName,
            linkedStudentId: id,
            linkedStudentIds: arrayUnion(id),
            assignmentStatus: 'linked',
            accountStatus: studentAccountStatus,
            updatedAt: now,
          });
        }
      } else if (editing && studentUid && isAdminUser) {
        const stuUserSnap = await getDoc(doc(db, 'users', studentUid)).catch(() => null);
        if (stuUserSnap?.exists()) {
          const stuUserData = stuUserSnap.data() as UserAccount;
          const updates: Record<string, unknown> = {
            displayName: studentDisplayName,
            linkedStudentId: id,
            linkedStudentIds: arrayUnion(id),
            assignmentStatus: 'linked',
            updatedAt: now,
          };
          if (cleanPhotoUrl) {
            updates.photoUrl = cleanPhotoUrl;
          }
          if (!stuUserData.isPrimarySuperAdmin) {
            updates.accountStatus = studentAccountStatus;
          }
          batch.update(doc(db, 'users', studentUid), updates);
        }
      }

      if (parentProvision && parentUid) {
        if (parentProvision.needsClientUserDocWrite) {
          batch.set(doc(db, 'users', parentUid), {
            uid: parentUid,
            userId: parentProvision.userId.slice(0, 80),
            displayName: parentDisplayName,
            email: parentProvision.email,
            role: 'parent',
            assignmentStatus: 'linked',
            isPrimarySuperAdmin: false,
            accountStatus: 'active',
            emailVerified: false,
            providerId: 'password',
            linkedStudentId: id,
            linkedStudentIds: [id],
            createdAt: now,
            updatedAt: now,
          });
        } else {
          batch.update(doc(db, 'users', parentUid), {
            userId: parentProvision.userId.slice(0, 80),
            linkedStudentId: parentProvision.existingUser?.linkedStudentId || id,
            linkedStudentIds: arrayUnion(id),
            assignmentStatus: 'linked',
            updatedAt: now,
          });
        }
      }

      const hasFirestoreCreatedAt = Boolean(
        editing?.createdAt &&
          typeof (editing.createdAt as { toMillis?: unknown }).toMillis === 'function'
      );

      privatePayload.updatedAt = now;
      if (editing) {
        privatePayload.createdBy = editing.createdBy || user.uid;
        privatePayload.createdAt = hasFirestoreCreatedAt ? editing.createdAt : now;
      } else {
        privatePayload.createdBy = user.uid;
        privatePayload.createdAt = now;
      }

      batch.set(doc(db, 'students', id), privatePayload);

      // Sync existing active QR tokens if student UID was newly linked
      if (studentUid && editing) {
        qrTokens
          .filter((q) => q.studentId === id && q.active && q.ownerUid !== studentUid)
          .forEach((existingQr) => {
            batch.update(doc(db, 'qr_tokens', existingQr.id), {
              ownerUid: studentUid,
              updatedAt: now,
            });
          });
      }

      // Zero-PII Public Directory Sync
      batch.set(doc(db, 'student_public_profiles', id), {
        studentCode: privatePayload.studentCode,
        nameBn: privatePayload.nameBn,
        nameEn: privatePayload.nameEn,
        className: privatePayload.className,
        section: privatePayload.section,
        roll: privatePayload.roll,
        academicYear: privatePayload.academicYear,
        photoUrl: privatePayload.photoUrl,
        cloudinaryPublicId: privatePayload.cloudinaryPublicId,
        status: privatePayload.status,
        updatedBy: user.uid,
        updatedAt: now,
      });

      // Ensure active QR token exists for new student
      if (!editing && qrTokenPayload) {
        const { id: _dropQrId, ...qrFirestoreFields } = qrTokenPayload;
        void _dropQrId;
        batch.set(doc(db, 'qr_tokens', tokenId), {
          ...qrFirestoreFields,
          createdBy: user.uid,
          createdAt: now,
          updatedAt: now,
        });
      }

      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: editing ? 'UPDATE_STUDENT' : 'CREATE_STUDENT',
        module: 'students',
        targetId: id,
        summary: `${editing ? 'Updated' : 'Created'} student ${form.nameEn} (${form.studentCode})`,
        actorUid: user.uid,
        actorEmail: user.email,
        actorRole: user.role,
        createdAt: now,
      });

      await batch.commit();
      if (editing && selectedStudent?.id === id) {
        setSelectedStudent({
          ...editing,
          ...(privatePayload as Partial<StudentPrivateRecord>),
          id,
        });
      }
      setShowModal(false);
    } catch (err) {
      if (effectiveOffline && editing?.ownerUid) {
        await enqueueOperation({
          type: 'student',
          action: 'update',
          docId: editing.id,
          payload: {
            studentCode: form.studentCode.trim(),
            nameBn: form.nameBn.trim(),
            nameEn: form.nameEn.trim(),
            className: form.className.trim(),
            section: form.section.trim(),
            roll: form.roll.trim(),
            guardianName: form.guardianName.trim(),
            guardianPhone: form.guardianPhone.trim(),
            status: form.status,
            createdBy: user.uid,
          },
        });
        await onPendingChanged?.();
        setShowModal(false);
      } else {
        handleFirestoreError(err, OperationType.WRITE, 'students');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRegenerateQr = async (stu: StudentPrivateRecord) => {
    const newToken = `QR_${stu.studentCode.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now().toString(36)}`;
    const activeOldTokens = qrTokens.filter((q) => q.studentId === stu.id && q.active);

    if (effectiveOffline) {
      const secondaryWrites: SecondaryWriteSpec[] = activeOldTokens.map((oldToken) => ({
        collection: 'qr_tokens',
        docId: oldToken.id,
        data: { active: false },
      }));

      await enqueueOperation({
        type: 'student',
        action: 'update',
        docId: stu.id,
        payload: {
          updatedBy: user.uid,
          qrToken: newToken,
        },
        secondaryWrites: [
          ...secondaryWrites,
          {
            collection: 'qr_tokens',
            docId: newToken,
            data: {
              token: newToken,
              studentId: stu.id,
              studentCode: stu.studentCode,
              nameBn: stu.nameBn,
              nameEn: stu.nameEn,
              className: stu.className,
              section: stu.section,
              roll: stu.roll,
              photoUrl: stu.photoUrl || '',
              active: true,
              createdBy: user.uid,
            },
          },
        ],
      });

      onLocalQrTokensChange?.((prev) => [
        {
          id: newToken,
          token: newToken,
          studentId: stu.id,
          studentCode: stu.studentCode,
          nameBn: stu.nameBn,
          nameEn: stu.nameEn,
          className: stu.className,
          section: stu.section,
          roll: stu.roll,
          photoUrl: stu.photoUrl || '',
          active: true,
        },
        ...prev.map((q) => (q.studentId === stu.id ? { ...q, active: false } : q)),
      ]);

      await onPendingChanged?.();
      return;
    }

    try {
      const batch = writeBatch(db);
      const now = serverTimestamp();

      activeOldTokens.forEach((oldToken) => {
        batch.update(doc(db, 'qr_tokens', oldToken.id), {
          active: false,
          updatedAt: now,
        });
      });

      batch.set(doc(db, 'qr_tokens', newToken), {
        token: newToken,
        studentId: stu.id,
        studentCode: stu.studentCode,
        nameBn: stu.nameBn,
        nameEn: stu.nameEn,
        className: stu.className,
        section: stu.section,
        roll: stu.roll,
        photoUrl: stu.photoUrl || '',
        active: true,
        createdBy: user.uid,
        createdAt: now,
        updatedAt: now,
      });

      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'REGENERATE_QR_TOKEN',
        module: 'qr_tokens',
        targetId: stu.id,
        summary: `Revoked previous QR token and issued ${newToken} for ${stu.studentCode}`,
        actorUid: user.uid,
        actorEmail: user.email,
        actorRole: user.role,
        createdAt: now,
      });

      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'qr_tokens');
    }
  };

  const handleDelete = async (stu: StudentPrivateRecord) => {
    if (effectiveOffline) {
      const secondaryWrites: SecondaryWriteSpec[] = [
        {
          collection: 'student_public_profiles',
          docId: stu.id,
          data: {},
          deleteDoc: true,
        },
        ...qrTokens
          .filter((q) => q.studentId === stu.id)
          .map((tok) => ({
            collection: 'qr_tokens',
            docId: tok.id,
            data: {},
            deleteDoc: true,
          })),
      ];

      await enqueueOperation({
        type: 'student',
        action: 'delete',
        docId: stu.id,
        payload: {
          studentCode: stu.studentCode,
          nameEn: stu.nameEn,
        },
        secondaryWrites,
      });

      onLocalStudentsChange?.((prev) => prev.filter((item) => item.id !== stu.id));
      onLocalQrTokensChange?.((prev) => prev.filter((item) => item.studentId !== stu.id));
      if (selectedStudent?.id === stu.id) {
        setSelectedStudent(null);
      }
      await onPendingChanged?.();
      return;
    }

    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'students', stu.id));
      batch.delete(doc(db, 'student_public_profiles', stu.id));
      qrTokens
        .filter((q) => q.studentId === stu.id)
        .forEach((tok) => {
          batch.delete(doc(db, 'qr_tokens', tok.id));
        });
      batch.set(doc(db, 'audit_logs', `log_del_stu_${Date.now()}`), {
        action: 'DELETE_STUDENT',
        module: 'students',
        targetId: stu.id,
        summary: `Deleted student ${stu.nameEn || stu.nameBn} (${stu.studentCode})`,
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: user.role,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      if (selectedStudent?.id === stu.id) {
        setSelectedStudent(null);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `students/${stu.id}`);
    }
  };

  const exportCsv = () => {
    const header = ['Student Code', 'Name (EN)', 'Name (BN)', 'Class', 'Section', 'Roll', 'Guardian', 'Phone', 'Status'];
    const rows = filtered.map((s) => [
      s.studentCode,
      s.nameEn,
      s.nameBn,
      s.className,
      s.section,
      s.roll,
      s.guardianName,
      s.guardianPhone,
      s.status,
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `students_${settings.academicYear}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleBatchIdCardsPdf = async () => {
    if (filtered.length === 0) return;
    setExportingBatchCards(true);
    try {
      const list = filtered.map((stu) => {
        const tok = qrTokens.find((q) => q.studentId === stu.id && q.active);
        return {
          category: 'student' as const,
          code: stu.studentCode,
          nameBn: stu.nameBn,
          nameEn: stu.nameEn,
          photoUrl: stu.photoUrl,
          subtitleBn: `${stu.className}-${stu.section} · রোল ${stu.roll}`,
          subtitleEn: `${stu.className}-${stu.section} · Roll ${stu.roll}`,
          bloodGroup: stu.bloodGroup,
          dob: stu.dob,
          joiningOrAdmissionDate: stu.admissionDate,
          phone: stu.guardianPhone || stu.guardianWhatsapp,
          guardianName: stu.guardianName,
          guardianPhone: stu.guardianPhone || stu.guardianWhatsapp,
          address: stu.address,
          academicYear: stu.academicYear,
          qrToken: tok?.token,
        };
      });
      await downloadIdCardA4SheetPdf(
        list,
        settings,
        lang,
        'portrait',
        `Student_ID_Cards_CR80_${classFilter === 'All' ? 'All' : classFilter}`
      );
    } finally {
      setExportingBatchCards(false);
    }
  };

  const isAdmin = user.role === 'super_admin' || user.role === 'school_admin';

  return (
    <div className="space-y-6">
      <div className={selectedStudent ? 'no-print space-y-6' : 'space-y-6'}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
            {t('students')}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {lang === 'bn'
              ? 'শিক্ষার্থীর ব্যক্তিগত ও অভিভাবকের তথ্য, Cloudinary ছবি ও QR আইডি কার্ড ব্যবস্থাপনা'
              : 'Manage private student records, Cloudinary portraits, and QR ID cards.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleBatchIdCardsPdf}
            disabled={exportingBatchCards || filtered.length === 0}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200 text-xs font-medium hover:bg-emerald-100 dark:hover:bg-emerald-900/50 disabled:opacity-50 whitespace-nowrap"
          >
            <QrCode className="w-3.5 h-3.5" />
            {exportingBatchCards
              ? '...'
              : lang === 'bn'
                ? 'আইডি কার্ড PDF শিট (CR80)'
                : 'ID Card Sheet PDF (CR80)'}
          </button>
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {t('exportCsv')}
          </button>
          {canEditStudents && (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              {t('addStudent')}
            </button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('searchPlaceholder')}
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
          />
        </div>
        <select
          value={classFilter}
          onChange={(e) => setClassFilter(e.target.value)}
          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
        >
          {classes.map((cls) => (
            <option key={cls} value={cls}>
              {cls === 'All' ? t('allClasses') : cls}
            </option>
          ))}
        </select>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
            <tr>
              <th className="py-3 px-4 font-medium">ID</th>
              <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'শিক্ষার্থী' : 'Student'}</th>
              <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'শ্রেণি ও রোল' : 'Class & Roll'}</th>
              <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'অভিভাবক' : 'Guardian'}</th>
              <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'স্ট্যাটাস' : 'Status'}</th>
              <th className="py-3 px-4 font-medium text-right">{lang === 'bn' ? 'কার্যক্রম' : 'Actions'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {filtered.map((stu) => (
              <tr key={stu.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {stu.studentCode}
                </td>
                <td className="py-3 px-4">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-800 shrink-0 flex items-center justify-center font-bold text-emerald-900 dark:text-emerald-400">
                      {stu.photoUrl ? (
                        <img
                          src={stu.photoUrl}
                          alt={stu.nameEn}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        stu.nameEn.slice(0, 2)
                      )}
                    </div>
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">{stu.nameBn}</p>
                      <p className="text-slate-500">{stu.nameEn}</p>
                    </div>
                  </div>
                </td>
                <td className="py-3 px-4 font-mono tabular-nums">
                  {stu.className}-{stu.section} · Roll {stu.roll}
                </td>
                <td className="py-3 px-4">
                  <p className="font-medium text-slate-900 dark:text-slate-200">{stu.guardianName}</p>
                  <p className="font-mono text-slate-500">{stu.guardianPhone}</p>
                </td>
                <td className="py-3 px-4 font-medium text-emerald-700 dark:text-emerald-400">
                  {stu.status}
                </td>
                <td className="py-3 px-4 text-right">
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedStudent(stu);
                        setProfileTab('idcard');
                      }}
                      title={t('idCard')}
                      className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-emerald-800 dark:text-emerald-400"
                    >
                      <QrCode className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedStudent(stu);
                        setProfileTab('info');
                      }}
                      title="Profile"
                      className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    >
                      <Eye className="w-4 h-4" />
                    </button>
                    {canEditStudents && (
                      <button
                        type="button"
                        onClick={() => openEdit(stu)}
                        title={t('edit')}
                        className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                    )}
                    {isAdmin && canEditStudents && !portalToken && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(stu)}
                        title={t('delete')}
                        className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={6} className="py-10 text-center text-slate-500">
                  {lang === 'bn' ? 'কোনো শিক্ষার্থী পাওয়া যায়নি।' : 'No student records found.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      </div>

      {/* Add / Edit Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="max-w-2xl w-full max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-950 dark:text-white">
                {editing ? t('edit') : t('addStudent')}
              </h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <CloudinaryImageUpload
              lang={lang}
              folder="school/students"
              currentUrl={form.photoUrl}
              cloudName={settings.cloudinaryCloudName}
              uploadPreset={settings.cloudinaryUploadPreset}
              label={lang === 'bn' ? 'শিক্ষার্থীর ছবি (Cloudinary)' : 'Student Portrait (Cloudinary)'}
              onUploaded={(res) =>
                setForm((prev) => ({
                  ...prev,
                  photoUrl: res.secureUrl,
                  cloudinaryPublicId: res.publicId,
                }))
              }
              onOpenSettings={() => {
                setShowModal(false);
                onOpenSettings();
              }}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <label className="block mb-1 font-medium">Student ID</label>
                <input
                  required
                  value={form.studentCode}
                  onChange={(e) => setForm({ ...form, studentCode: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Admission No</label>
                <input
                  required
                  value={form.admissionNo}
                  onChange={(e) => setForm({ ...form, admissionNo: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">নাম (বাংলা)</label>
                <input
                  required
                  value={form.nameBn}
                  onChange={(e) => setForm({ ...form, nameBn: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Name (English)</label>
                <input
                  required
                  value={form.nameEn}
                  onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Class</label>
                <input
                  required
                  list="student-class-suggestions"
                  value={form.className}
                  onChange={(e) => setForm({ ...form, className: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
                <datalist id="student-class-suggestions">
                  {schoolClasses.map((cls) => (
                    <option key={cls} value={cls} />
                  ))}
                </datalist>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block mb-1 font-medium">Section</label>
                  <input
                    required
                    value={form.section}
                    onChange={(e) => setForm({ ...form, section: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                  />
                </div>
                <div>
                  <label className="block mb-1 font-medium">Roll</label>
                  <input
                    required
                    value={form.roll}
                    onChange={(e) => setForm({ ...form, roll: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block mb-1 font-medium">Guardian Name</label>
                <input
                  required
                  value={form.guardianName}
                  onChange={(e) => setForm({ ...form, guardianName: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'অভিভাবকের মোবাইল' : 'Guardian Phone'}
                </label>
                <input
                  required
                  type="tel"
                  value={form.guardianPhone}
                  onChange={(e) => setForm({ ...form, guardianPhone: e.target.value })}
                  placeholder="+88017XXXXXXXX"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'WhatsApp নম্বর (ঐচ্ছিক)' : 'WhatsApp Number (Optional)'}
                </label>
                <input
                  type="tel"
                  value={form.guardianWhatsapp}
                  onChange={(e) => setForm({ ...form, guardianWhatsapp: e.target.value })}
                  placeholder={form.guardianPhone || '+88017XXXXXXXX'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'অভিভাবকের Facebook প্রোফাইল লিংক (ঐচ্ছিক)' : 'Guardian Facebook Profile Link (Optional)'}
                </label>
                <input
                  type="url"
                  value={form.guardianFacebookUrl}
                  onChange={(e) => setForm({ ...form, guardianFacebookUrl: e.target.value })}
                  placeholder="https://facebook.com/..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'শিক্ষার্থীর ছবির লিংক / URL (ঐচ্ছিক)' : 'Student Profile Pic Link / URL (Optional)'}
                </label>
                <input
                  type="url"
                  value={form.photoUrl}
                  onChange={(e) => setForm({ ...form, photoUrl: e.target.value })}
                  placeholder="https://example.com/student-photo.jpg"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Blood Group</label>
                <input
                  value={form.bloodGroup}
                  onChange={(e) => setForm({ ...form, bloodGroup: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'জন্ম নিবন্ধন নম্বর (Birth Reg No)' : 'Birth Reg No'}
                </label>
                <input
                  value={form.birthRegNo}
                  onChange={(e) => setForm({ ...form, birthRegNo: e.target.value })}
                  placeholder={lang === 'bn' ? '১৭ সংখ্যার জন্ম নিবন্ধন নম্বর' : '17-digit Birth Registration No'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Status</label>
                <select
                  value={form.status}
                  onChange={(e) =>
                    setForm({ ...form, status: e.target.value as 'Active' | 'Leave' | 'Transferred' })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="Active">Active</option>
                  <option value="Leave">Leave</option>
                  <option value="Transferred">Transferred</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'ঠিকানা (Address)' : 'Address'}
                </label>
                <input
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  placeholder={lang === 'bn' ? 'গ্রাম/বাসা, ডাকঘর, উপজেলা, জেলা' : 'House/Village, Post, Upazila, District'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div className="sm:col-span-2 pt-2 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    {lang === 'bn'
                      ? 'Firebase পোর্টাল লগইন পরিচয় (শিক্ষার্থী ও অভিভাবক)'
                      : 'Firebase Portal Login Credentials (Student & Guardian)'}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {editing?.ownerUid && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                        <CheckCircle2 className="w-3 h-3" />
                        {lang === 'bn' ? 'শিক্ষার্থী Auth সংযুক্ত' : 'Student Auth Linked'}
                      </span>
                    )}
                    {editing?.parentUid &&
                      form.parentPortalUserId.trim() === (editing.parentPortalUserId || '') && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                          <CheckCircle2 className="w-3 h-3" />
                          {lang === 'bn' ? 'অভিভাবক Auth সংযুক্ত' : 'Guardian Auth Linked'}
                        </span>
                      )}
                  </div>
                </div>
                {effectiveOffline &&
                  (!editing ||
                    !editing.ownerUid ||
                    (Boolean(form.parentPortalUserId.trim()) &&
                      (!editing.parentUid ||
                        form.parentPortalUserId.trim() !== (editing.parentPortalUserId || '')))) && (
                    <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-300">
                      {lang === 'bn'
                        ? 'সতর্কতা: আপনি বর্তমানে অফলাইনে আছেন। ইন্টারনেট সংযোগ ছাড়া শিক্ষার্থী বা অভিভাবকের নতুন Firebase Auth অ্যাকাউন্ট তৈরি করা যাবে না।'
                        : 'Warning: You are currently offline. Creating new student or guardian Firebase Auth accounts requires an active internet connection.'}
                    </div>
                  )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block mb-1 font-medium">
                      {lang === 'bn' ? 'শিক্ষার্থী পোর্টাল ইউজার আইডি (User ID) *' : 'Student Portal User ID *'}
                    </label>
                    <input
                      required
                      readOnly={Boolean(editing?.ownerUid)}
                      value={form.portalUserId}
                      onChange={(e) => setForm({ ...form, portalUserId: e.target.value })}
                      placeholder="STD-2026-001"
                      className={`w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-mono ${
                        editing?.ownerUid
                          ? 'bg-slate-100 dark:bg-slate-800/60 text-slate-500 cursor-not-allowed'
                          : 'bg-transparent'
                      }`}
                    />
                  </div>
                  <div>
                    <label className="block mb-1 font-medium">
                      {lang === 'bn'
                        ? editing?.ownerUid
                          ? 'শিক্ষার্থী পাসওয়ার্ড (Firebase-এ সংরক্ষিত)'
                          : 'শিক্ষার্থী পোর্টাল পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর) *'
                        : editing?.ownerUid
                          ? 'Student Password (Managed in Firebase Auth)'
                          : 'Student Portal Password (min 6 chars) *'}
                    </label>
                    <div className="relative">
                      <input
                        type={showStudentPass ? 'text' : 'password'}
                        required={!editing || !editing.ownerUid}
                        minLength={!editing || !editing.ownerUid ? 6 : undefined}
                        disabled={Boolean(editing?.ownerUid)}
                        value={form.portalPassword}
                        onChange={(e) => setForm({ ...form, portalPassword: e.target.value })}
                        placeholder={
                          editing?.ownerUid
                            ? lang === 'bn'
                              ? 'ইতিমধ্যে Firebase Auth-এ সংযুক্ত'
                              : 'Already linked in Firebase Auth'
                            : '••••••'
                        }
                        className={`w-full pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-mono ${
                          editing?.ownerUid
                            ? 'bg-slate-100 dark:bg-slate-800/60 text-slate-500 cursor-not-allowed'
                            : 'bg-transparent'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowStudentPass((v) => !v)}
                        aria-label={showStudentPass ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                      >
                        {showStudentPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block mb-1 font-medium">
                      {lang === 'bn' ? 'অভিভাবক পোর্টাল ইউজার আইডি (ঐচ্ছিক)' : 'Parent/Guardian User ID (Optional)'}
                    </label>
                    <input
                      value={form.parentPortalUserId}
                      onChange={(e) => setForm({ ...form, parentPortalUserId: e.target.value })}
                      placeholder={`PAR-${form.studentCode || '2026-001'}`}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 font-medium">
                      {lang === 'bn'
                        ? editing?.parentUid &&
                          form.parentPortalUserId.trim() === (editing.parentPortalUserId || '')
                          ? 'অভিভাবক পাসওয়ার্ড (Firebase-এ সংরক্ষিত)'
                          : 'অভিভাবক পোর্টাল পাসওয়ার্ড (নতুন হলে ৬+ অক্ষর)'
                        : editing?.parentUid &&
                            form.parentPortalUserId.trim() === (editing.parentPortalUserId || '')
                          ? 'Guardian Password (Managed in Firebase Auth)'
                          : 'Parent Portal Password (6+ chars if new)'}
                    </label>
                    <div className="relative">
                      <input
                        type={showParentPass ? 'text' : 'password'}
                        disabled={Boolean(
                          editing?.parentUid &&
                            form.parentPortalUserId.trim() === (editing.parentPortalUserId || '')
                        )}
                        value={form.parentPortalPassword}
                        onChange={(e) => setForm({ ...form, parentPortalPassword: e.target.value })}
                        placeholder={
                          editing?.parentUid &&
                          form.parentPortalUserId.trim() === (editing.parentPortalUserId || '')
                            ? lang === 'bn'
                              ? 'ইতিমধ্যে Firebase Auth-এ সংযুক্ত'
                              : 'Already linked in Firebase Auth'
                            : '••••••'
                        }
                        className={`w-full pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-mono ${
                          editing?.parentUid &&
                          form.parentPortalUserId.trim() === (editing.parentPortalUserId || '')
                            ? 'bg-slate-100 dark:bg-slate-800/60 text-slate-500 cursor-not-allowed'
                            : 'bg-transparent'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowParentPass((v) => !v)}
                        aria-label={showParentPass ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                      >
                        {showParentPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {lang === 'bn'
                    ? 'টিপস: একই অভিভাবকের একাধিক সন্তান হলে আগের অভিভাবক User ID দিন (পাসওয়ার্ড খালি রাখলে আগের অ্যাকাউন্টেই সন্তান যুক্ত হবে)।'
                    : 'Tip: For siblings under the same guardian, reuse the existing Parent User ID (leave password blank to link this student).'}
                </p>
              </div>
            </div>

            {formError && (
              <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                {formError}
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={form.guardianOptIn}
                onChange={(e) => setForm({ ...form, guardianOptIn: e.target.checked })}
              />
              <span>
                {lang === 'bn'
                  ? 'অভিভাবক WhatsApp বার্তা পেতে সম্মতি দিয়েছেন (Opt-in)'
                  : 'Guardian opted in for WhatsApp notifications'}
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                {saving ? '...' : t('save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Detailed Student Profile & Printable QR ID Card / Exam Marksheet Modal */}
      {selectedStudent && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 print:static print:bg-transparent print:p-0 print:block">
          <div className="max-w-4xl w-full max-h-[92vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5 print:max-w-none print:max-h-none print:overflow-visible print:border-0 print:p-0 print:bg-white">
            <div className="flex items-start justify-between gap-4 no-print">
              <div>
                <h2 className="text-lg font-bold text-slate-950 dark:text-white">
                  {lang === 'bn' ? selectedStudent.nameBn : selectedStudent.nameEn}
                </h2>
                <p className="text-xs font-mono text-slate-500">
                  {selectedStudent.studentCode} · {selectedStudent.className}-{selectedStudent.section} · Roll{' '}
                  {selectedStudent.roll}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedStudent(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 no-print">
              {(
                [
                  ['info', lang === 'bn' ? 'ব্যক্তিগত ও অভিভাবক' : 'Personal & Guardian'],
                  ['idcard', t('idCard')],
                  ['attendance', lang === 'bn' ? 'উপস্থিতি' : 'Attendance'],
                  ['eval', lang === 'bn' ? 'মূল্যায়ন' : 'Evaluations'],
                  ['marks', lang === 'bn' ? 'ফলাফল' : 'Results'],
                  ['fees', lang === 'bn' ? 'ফি' : 'Fees'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setProfileTab(key)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                    profileTab === key
                      ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {profileTab === 'idcard' && (
              <StandardIdCard
                lang={lang}
                settings={settings}
                person={{
                  category: 'student',
                  code: selectedStudent.studentCode,
                  nameBn: selectedStudent.nameBn,
                  nameEn: selectedStudent.nameEn,
                  photoUrl: selectedStudent.photoUrl,
                  subtitleBn: `${selectedStudent.className}-${selectedStudent.section} · রোল ${selectedStudent.roll}`,
                  subtitleEn: `${selectedStudent.className}-${selectedStudent.section} · Roll ${selectedStudent.roll}`,
                  bloodGroup: selectedStudent.bloodGroup,
                  dob: selectedStudent.dob,
                  joiningOrAdmissionDate: selectedStudent.admissionDate,
                  phone: selectedStudent.guardianPhone || selectedStudent.guardianWhatsapp,
                  guardianName: selectedStudent.guardianName,
                  guardianPhone: selectedStudent.guardianPhone || selectedStudent.guardianWhatsapp,
                  address: selectedStudent.address,
                  academicYear: selectedStudent.academicYear,
                  qrToken: activeToken?.token,
                }}
                qrDataUrl={qrDataUrl}
                onRegenerateQr={() => void handleRegenerateQr(selectedStudent)}
                qrActionLabel={t('regenerateQr')}
              />
            )}

            {profileTab === 'info' && (
              <div className="space-y-3 text-xs">
                {canEditStudents && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => openEdit(selectedStudent)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-700 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 font-medium"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>{lang === 'bn' ? 'তথ্য ইডিট করুন' : 'Edit Info'}</span>
                    </button>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                    <p className="text-slate-500">Admission No</p>
                    <p className="font-mono font-semibold">{selectedStudent.admissionNo}</p>
                    <p className="text-slate-500 pt-2">
                      {lang === 'bn' ? 'ঠিকানা (Address)' : 'Address'}
                    </p>
                    <p>{selectedStudent.address || '-'}</p>
                    <p className="text-slate-500 pt-2">
                      {lang === 'bn' ? 'জন্ম নিবন্ধন নম্বর (Birth Reg No)' : 'Birth Reg No'}
                    </p>
                    <p className="font-mono">{selectedStudent.birthRegNo || '-'}</p>
                    <p className="text-slate-500 pt-2">
                      {lang === 'bn' ? 'পোর্টাল ইউজার আইডি' : 'Portal Login User ID'}
                    </p>
                    <p className="font-mono font-semibold text-emerald-800 dark:text-emerald-400">
                      {selectedStudent.portalUserId || selectedStudent.studentCode}
                    </p>
                  </div>
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                    <p className="text-slate-500">Guardian</p>
                    <p className="font-semibold">
                      {selectedStudent.guardianName} ({selectedStudent.guardianRelation})
                    </p>
                    <p className="text-slate-500 pt-2">Phone / WhatsApp</p>
                    <p className="font-mono">{selectedStudent.guardianPhone}</p>
                    <p className="text-slate-500 pt-2">WhatsApp Consent</p>
                    <p>{selectedStudent.guardianOptIn ? 'Opted-in' : 'Opted-out'}</p>
                  </div>
                </div>
                <MessengerPushCard
                  variant="card"
                  lang={lang}
                  settings={settings}
                  user={user}
                  portalToken={portalToken}
                  studentId={selectedStudent.id}
                  personCode={selectedStudent.studentCode || selectedStudent.id}
                  personName={selectedStudent.nameEn || selectedStudent.nameBn}
                  initialConnected={Boolean(selectedStudent.guardianMessengerId)}
                  onRefresh={onPortalSyncSuccess}
                  onOpenSettings={hasPermission(user, settings, 'settings_manage') ? onOpenSettings : undefined}
                />
              </div>
            )}

            {profileTab === 'attendance' && (
              <div className="space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <label className="block mb-1 text-[11px] font-medium text-slate-500">
                      {lang === 'bn' ? 'মাস নির্বাচন করুন' : 'Select Month'}
                    </label>
                    <input
                      type="month"
                      value={attMonthFilter}
                      onChange={(e) =>
                        setAttMonthFilter(e.target.value || new Date().toISOString().slice(0, 7))
                      }
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                    />
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {lang === 'bn'
                      ? 'সাপ্তাহিক বন্ধের দিন ব্যতীত মাসভিত্তিক উপস্থিতির হিসাব'
                      : 'Monthly attendance excluding weekly holidays'}
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                    <p className="text-[11px] text-slate-500">
                      {lang === 'bn' ? 'কার্যদিবস (বন্ধ ব্যতীত)' : 'Working Days'}
                    </p>
                    <p className="text-sm font-bold font-mono">{studentMonthlyAttendance.workingDays}</p>
                  </div>
                  <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900">
                    <p className="text-[11px] text-slate-500">
                      {lang === 'bn' ? 'মোট উপস্থিত দিন' : 'Days Present'}
                    </p>
                    <p className="text-sm font-bold font-mono text-emerald-800 dark:text-emerald-300">
                      {studentMonthlyAttendance.presentDays}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900">
                    <p className="text-[11px] text-slate-500">
                      {lang === 'bn' ? 'বন্ধের দিন' : 'Off Days'}
                    </p>
                    <p className="text-sm font-bold font-mono text-amber-800 dark:text-amber-300">
                      {studentMonthlyAttendance.offDays}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900">
                    <p className="text-[11px] text-slate-500">
                      {lang === 'bn' ? 'উপস্থিতির হার' : 'Rate'}
                    </p>
                    <p className="text-sm font-bold font-mono text-sky-800 dark:text-sky-300">
                      {studentMonthlyAttendance.workingDays > 0
                        ? Math.round(
                            (studentMonthlyAttendance.presentDays /
                              studentMonthlyAttendance.workingDays) *
                              100
                          )
                        : 0}
                      %
                    </p>
                  </div>
                </div>

                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {studentMonthlyAttendance.dailyRows.map((row) => (
                    <div
                      key={row.date}
                      className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {row.date}
                        </span>
                        {row.isHoliday && (
                          <span className="ml-2 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] text-slate-500">
                            {lang === 'bn' ? 'বন্ধের দিন' : 'Holiday'}
                          </span>
                        )}
                        {row.isLate && (
                          <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-[10px] text-amber-800 dark:text-amber-300 font-semibold">
                            {lang === 'bn' ? 'বিলম্ব' : 'Late'}
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-slate-600 dark:text-slate-300 flex items-center gap-3">
                        {row.entryTime && (
                          <span className="text-emerald-700 dark:text-emerald-400">
                            {lang === 'bn' ? 'প্রবেশ:' : 'In:'} {row.entryTime}
                          </span>
                        )}
                        {row.exitTime && (
                          <span className="text-sky-700 dark:text-sky-400">
                            {lang === 'bn' ? 'প্রস্থান:' : 'Out:'} {row.exitTime}
                          </span>
                        )}
                        {!row.entryTime && !row.exitTime && (
                          <span className="text-rose-600">{row.events[0]?.eventType || '-'}</span>
                        )}
                      </div>
                    </div>
                  ))}
                  {studentMonthlyAttendance.dailyRows.length === 0 && (
                    <p className="py-6 text-center text-slate-500">
                      {lang === 'bn'
                        ? `${attMonthFilter} মাসে কোনো উপস্থিতি রেকর্ড পাওয়া যায়নি।`
                        : `No attendance records found for ${attMonthFilter}.`}
                    </p>
                  )}
                </div>
              </div>
            )}

            {profileTab === 'eval' && (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <label className="block mb-1 text-[11px] font-medium text-slate-500">
                      {lang === 'bn' ? 'মূল্যায়নের তারিখ' : 'Evaluation Date'}
                    </label>
                    <input
                      type="date"
                      value={evalDateFilter}
                      onChange={(e) => {
                        setEvalDateFilter(e.target.value || new Date().toISOString().slice(0, 10));
                        setShowAllEvalDates(false);
                      }}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAllEvalDates((v) => !v)}
                    className={`px-3 py-1.5 rounded-lg border text-[11px] font-medium ${
                      showAllEvalDates
                        ? 'bg-emerald-900 text-white border-emerald-900'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {showAllEvalDates
                      ? lang === 'bn'
                        ? 'নির্বাচিত তারিখে ফিরুন'
                        : 'Filter by Date'
                      : lang === 'bn'
                        ? 'সকল তারিখ দেখুন'
                        : 'Show All Dates'}
                  </button>
                </div>

                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {studentFilteredEvals.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1"
                    >
                      <div className="flex justify-between font-semibold">
                        <span>{ev.subject}</span>
                        <span className="font-mono">{ev.date}</span>
                      </div>
                      <p className="text-slate-500">
                        HW: {ev.homeworkStatus} · CW: {ev.classworkStatus} · Behavior: {ev.behavior}
                      </p>
                      {ev.comment && <p className="text-slate-700 dark:text-slate-300">{ev.comment}</p>}
                    </div>
                  ))}
                  {studentFilteredEvals.length === 0 && (
                    <p className="py-6 text-center text-slate-500">
                      {lang === 'bn'
                        ? showAllEvalDates
                          ? 'এই শিক্ষার্থীর কোনো দৈনিক মূল্যায়ন রেকর্ড নেই।'
                          : `${evalDateFilter} তারিখে কোনো মূল্যায়ন রেকর্ড পাওয়া যায়নি।`
                        : showAllEvalDates
                          ? 'No daily evaluation records found for this student.'
                          : `No daily evaluations recorded on ${evalDateFilter}.`}
                    </p>
                  )}
                </div>
              </div>
            )}

            {profileTab === 'marks' && (
              <ExamMarksheetSection
                lang={lang}
                settings={settings}
                student={selectedStudent}
                examMarks={examMarks}
              />
            )}

            {profileTab === 'fees' && (
              <div className="space-y-2 text-xs">
                {fees
                  .filter((f) => f.studentId === selectedStudent.id)
                  .map((f) => (
                    <div
                      key={f.id}
                      className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 flex justify-between"
                    >
                      <span>
                        {f.feeType} · {f.monthLabel}
                      </span>
                      <span className="font-mono font-semibold">
                        ৳{f.amountPaid} / ৳{f.amountDue} ({f.status})
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
