import React, { useEffect, useMemo, useState } from 'react';
import {
  ClipboardCheck,
  CheckSquare,
  Send,
  Mail,
  CheckCircle2,
  UserCheck,
  Users,
  User,
  AlertTriangle,
  Phone,
  MapPin,
  BookOpen,
} from 'lucide-react';
import { doc, getDoc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { auth, db } from '../../lib/firebase';
import { enqueueOfflineOperation } from '../../lib/offlineSync';
import { pickValidPhone } from '../../lib/phone';
import {
  formatWhatsappTemplate,
  getConfiguredSubjectsEntry,
  getSchoolClassOptions,
  getSubjectsForClass,
  isAnyChannelTemplateEnabled,
  isWhatsappTemplateEnabled,
} from '../../lib/whatsappTemplates';
import {
  buildActorSenderProfile,
  buildInitialQueueState,
  dispatchMultiChannelNotification,
  formatMessageDateTime,
  resolveSenderProfileDisplay,
} from '../../lib/notifications';
import { getCategoryLabel, hasPermission } from '../../lib/permissions';
import { useT } from '../../i18n/translations';
import { ExamMarksheetSection } from '../ExamMarksheetSection';
import { MessengerPushCard } from '../MessengerPushCard';
import type {
  AttendanceEvent,
  DailyEvaluation,
  ExamMark,
  Language,
  Notice,
  QrToken,
  SchoolMessage,
  SchoolSettings,
  SchoolSummary,
  StudentFee,
  StudentPrivateRecord,
  TeacherPrivateRecord,
  UserAccount,
} from '../../types/school';

interface PersonalPortalViewProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  schoolSummary?: SchoolSummary;
  myStudents: StudentPrivateRecord[];
  myTeachers: TeacherPrivateRecord[];
  peerTeachers?: TeacherPrivateRecord[];
  qrTokens: QrToken[];
  attendance: AttendanceEvent[];
  evaluations: DailyEvaluation[];
  examMarks: ExamMark[];
  fees: StudentFee[];
  notices: Notice[];
  messages: SchoolMessage[];
  portalToken?: string | null;
  serverVapidPublicKey?: string;
  isOffline?: boolean;
  onPendingChanged?: () => void;
  onStartDailyEval?: (subject?: string, classSection?: string, date?: string) => void;
  onPortalMessageSent?: () => void | Promise<void>;
  onOpenSettings?: () => void;
}

function toSubjectKey(subject: string): string {
  const ascii = subject.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20);
  let hash = 2166136261;
  const normalized = subject.trim().toLowerCase();
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(36);
  return ascii ? `${ascii}_${suffix}` : `subj_${suffix}`;
}

export const PersonalPortalView: React.FC<PersonalPortalViewProps> = ({
  lang,
  user,
  settings,
  schoolSummary,
  myStudents,
  myTeachers,
  peerTeachers = [],
  qrTokens: _qrTokens,
  attendance,
  evaluations,
  examMarks,
  fees,
  notices,
  messages,
  portalToken,
  serverVapidPublicKey,
  isOffline = false,
  onPendingChanged,
  onStartDailyEval,
  onPortalMessageSent,
  onOpenSettings,
}) => {
  const t = useT(lang);

  // Messaging state
  const [msgTargetMode, setMsgTargetMode] = useState<'staff' | 'student' | 'class_students'>('staff');
  const [msgRecipientId, setMsgRecipientId] = useState('');
  const [msgStudentClass, setMsgStudentClass] = useState('Class 9');
  const [msgStudentId, setMsgStudentId] = useState('');
  const [msgSubject, setMsgSubject] = useState('');
  const [msgBody, setMsgBody] = useState('');
  const [msgSendWa, setMsgSendWa] = useState(false);
  const [msgSending, setMsgSending] = useState(false);
  const [msgFeedback, setMsgFeedback] = useState<string | null>(null);
  const [msgError, setMsgError] = useState<string | null>(null);

  const isStaffOrTeacher = !['student', 'parent', 'scanner'].includes(user.role);
  const canConfirmAttendance = hasPermission(user, settings, 'class_attendance');
  const canDailyEval = hasPermission(user, settings, 'daily_eval');
  const canSendMessage =
    hasPermission(user, settings, 'guardian_contact') ||
    canConfirmAttendance ||
    hasPermission(user, settings, 'teachers_manage');

  const [selectedChildId, setSelectedChildId] = useState<string>('');
  useEffect(() => {
    if (isStaffOrTeacher) return;
    if (myStudents.length > 0 && !myStudents.some((s) => s.id === selectedChildId)) {
      const preferred = myStudents.find((s) => s.id === user.linkedStudentId) || myStudents[0];
      setSelectedChildId(preferred.id);
    }
  }, [isStaffOrTeacher, myStudents, selectedChildId, user.linkedStudentId]);

  const primaryStudent = !isStaffOrTeacher
    ? myStudents.find((s) => s.id === selectedChildId) ||
      myStudents.find((s) => s.id === user.linkedStudentId) ||
      myStudents[0]
    : undefined;

  const childEvaluations = useMemo(
    () => (primaryStudent ? evaluations.filter((e) => e.studentId === primaryStudent.id) : evaluations),
    [evaluations, primaryStudent]
  );
  const childAttendance = useMemo(
    () => (primaryStudent ? attendance.filter((a) => a.studentId === primaryStudent.id) : attendance),
    [attendance, primaryStudent]
  );
  const childFees = useMemo(
    () => (primaryStudent ? fees.filter((f) => f.studentId === primaryStudent.id) : fees),
    [fees, primaryStudent]
  );
  const childExamMarks = useMemo(
    () => (primaryStudent ? examMarks.filter((m) => m.studentId === primaryStudent.id) : examMarks),
    [examMarks, primaryStudent]
  );

  const primaryTeacher = isStaffOrTeacher
    ? myTeachers.find(
        (tch) =>
          tch.id === user.linkedTeacherId ||
          tch.ownerUid === user.uid ||
          (tch.portalUserId && tch.portalUserId === user.userId)
      ) || myTeachers[0]
    : undefined;

  const allClassOptions = useMemo(
    () => getSchoolClassOptions(settings, myStudents),
    [settings, myStudents]
  );

  const resolveCanonicalClass = (rawClass: string, options: string[]): string => {
    const trimmed = rawClass.trim();
    if (!trimmed) return '';
    const exact = options.find((o) => o === trimmed);
    if (exact) return exact;
    const ci = options.find((o) => o.toLowerCase() === trimmed.toLowerCase());
    return ci || trimmed;
  };

  // Class Attendance Confirmation state
  const defaultClassParts = (primaryTeacher?.assignedClasses?.[0] || '').split(' - ').map((p) => p.trim());
  const initialCanonicalClass =
    resolveCanonicalClass(defaultClassParts[0] || '', allClassOptions) ||
    myStudents.find((s) => s.status === 'Active')?.className ||
    allClassOptions[0] ||
    'Class 9';
  const [attOpen, setAttOpen] = useState(false);
  const [attClass, setAttClass] = useState(initialCanonicalClass);
  const [attSection, setAttSection] = useState(defaultClassParts[1] || 'A');
  const [attSubject, setAttSubject] = useState(primaryTeacher?.subject || 'বাংলা');
  const [attCustomSubjectMode, setAttCustomSubjectMode] = useState(false);
  const [attDate, setAttDate] = useState(new Date().toISOString().slice(0, 10));
  const [attSendAbsentAlert, setAttSendAbsentAlert] = useState(true);
  const [attChecked, setAttChecked] = useState<Record<string, boolean>>({});
  const [attSaving, setAttSaving] = useState(false);
  const [attFeedback, setAttFeedback] = useState<string | null>(null);
  const [attError, setAttError] = useState<string | null>(null);

  const attSubjectOptions = useMemo(() => {
    const extras = [
      primaryTeacher?.subject,
      ...(peerTeachers.length > 0 ? peerTeachers : myTeachers).map((tch) => tch.subject),
      ...evaluations.map((ev) => ev.subject),
      ...examMarks.map((m) => m.subject),
      ...attendance.map((a) => a.subject),
    ];
    return getSubjectsForClass(settings, attClass, extras);
  }, [settings, attClass, primaryTeacher, peerTeachers, myTeachers, evaluations, examMarks, attendance]);

  useEffect(() => {
    if (attCustomSubjectMode) return;
    const configured = getConfiguredSubjectsEntry(settings, attClass);
    if (configured && configured.length > 0 && !configured.includes(attSubject)) {
      setAttSubject(configured[0]);
    }
  }, [settings, attClass, attSubject, attCustomSubjectMode]);

  useEffect(() => {
    if (attOpen) return;
    if (primaryTeacher?.subject) {
      setAttSubject(primaryTeacher.subject);
      setAttCustomSubjectMode(false);
    }
    const firstActiveStudent = myStudents.find((s) => s.status === 'Active');
    if (primaryTeacher?.assignedClasses?.[0]) {
      const parts = primaryTeacher.assignedClasses[0].split(' - ').map((p) => p.trim());
      const resolved = resolveCanonicalClass(parts[0] || '', allClassOptions);
      if (resolved) {
        const hasStudentsInResolved = myStudents.some(
          (s) => s.status === 'Active' && s.className.toLowerCase() === resolved.toLowerCase()
        );
        if (hasStudentsInResolved || !firstActiveStudent) {
          setAttClass(resolved);
          if (parts[1]) setAttSection(parts[1]);
          return;
        }
      }
    }
    if (firstActiveStudent) {
      const hasInCurrent = myStudents.some(
        (s) => s.status === 'Active' && s.className.toLowerCase() === attClass.toLowerCase()
      );
      if (!hasInCurrent) {
        setAttClass(firstActiveStudent.className);
        if (firstActiveStudent.section) setAttSection(firstActiveStudent.section);
      }
    }
  }, [primaryTeacher, attOpen, allClassOptions, myStudents]);

  const attSectionsForClass = useMemo(() => {
    const secs = Array.from(
      new Set(
        myStudents
          .filter((s) => s.status === 'Active' && s.className.toLowerCase() === attClass.toLowerCase())
          .map((s) => s.section)
          .filter(Boolean)
      )
    );
    return secs.length > 0 ? secs : ['A', 'B'];
  }, [myStudents, attClass]);

  const handleAttClassChange = (nextClass: string) => {
    setAttClass(nextClass);
    const secs = Array.from(
      new Set(
        myStudents
          .filter((s) => s.status === 'Active' && s.className.toLowerCase() === nextClass.toLowerCase())
          .map((s) => s.section)
          .filter(Boolean)
      )
    );
    if (secs.length > 0 && !secs.some((sec) => sec.toLowerCase() === attSection.toLowerCase())) {
      setAttSection(secs[0]);
    }
    const nextSubjects = getSubjectsForClass(settings, nextClass);
    if (nextSubjects.length > 0 && !nextSubjects.includes(attSubject)) {
      setAttSubject(nextSubjects[0]);
      setAttCustomSubjectMode(false);
    }
  };

  const attClassStudents = useMemo(() => {
    return myStudents
      .filter(
        (s) =>
          s.status === 'Active' &&
          s.className.toLowerCase() === attClass.toLowerCase() &&
          s.section.toLowerCase() === attSection.toLowerCase()
      )
      .sort((a, b) => {
        const na = Number(a.roll);
        const nb = Number(b.roll);
        if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
        return String(a.roll).localeCompare(String(b.roll));
      });
  }, [myStudents, attClass, attSection]);

  // Initialize checkbox states whenever class/section/subject/date or attendance list changes
  useEffect(() => {
    const nextMap: Record<string, boolean> = {};
    const subjNorm = attSubject.trim();
    for (const stu of attClassStudents) {
      const dayEvents = attendance.filter((a) => a.studentId === stu.id && a.date === attDate);
      const subjEvent = dayEvents.find((a) => a.subject && a.subject.trim() === subjNorm);
      if (subjEvent) {
        nextMap[stu.id] = subjEvent.eventType !== 'Manual_Absent';
      } else {
        const hasPresent = dayEvents.some(
          (a) => a.eventType === 'Entry' || a.eventType === 'Manual_Present' || a.eventType === 'Manual_Late'
        );
        const hasAbsent = dayEvents.some((a) => a.eventType === 'Manual_Absent');
        nextMap[stu.id] = hasAbsent && !hasPresent ? false : true;
      }
    }
    setAttChecked(nextMap);
  }, [attClassStudents, attendance, attDate, attSubject]);

  const presentCount = useMemo(
    () => attClassStudents.filter((s) => attChecked[s.id] !== false).length,
    [attClassStudents, attChecked]
  );
  const absentCount = attClassStudents.length - presentCount;

  const recipientCandidates = peerTeachers.length > 0 ? peerTeachers : myTeachers;

  const msgClassStudents = useMemo(() => {
    const targetNorm = msgStudentClass.trim().toLowerCase();
    return myStudents
      .filter((s) => s.status === 'Active' && s.className.trim().toLowerCase() === targetNorm)
      .sort((a, b) => {
        const na = Number(a.roll);
        const nb = Number(b.roll);
        if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
        return String(a.roll).localeCompare(String(b.roll));
      });
  }, [myStudents, msgStudentClass]);

  useEffect(() => {
    const firstActiveClass = allClassOptions.find((c) =>
      myStudents.some(
        (s) => s.status === 'Active' && s.className.trim().toLowerCase() === c.trim().toLowerCase()
      )
    );
    const hasStudentsInCurrent = myStudents.some(
      (s) => s.status === 'Active' && s.className.trim().toLowerCase() === msgStudentClass.trim().toLowerCase()
    );
    if (!hasStudentsInCurrent && firstActiveClass) {
      setMsgStudentClass(firstActiveClass);
      return;
    }
    if (allClassOptions.length > 0 && !allClassOptions.some((c) => c.toLowerCase() === msgStudentClass.toLowerCase())) {
      setMsgStudentClass(firstActiveClass || allClassOptions[0]);
    }
  }, [allClassOptions, msgStudentClass, myStudents]);

  const sortedMessages = useMemo(() => {
    const getTimeMs = (m: SchoolMessage): number => {
      const raw = (m as unknown as { createdAt?: unknown }).createdAt;
      if (raw && typeof raw === 'object') {
        const tsObj = raw as { seconds?: number; toMillis?: () => number };
        if (typeof tsObj.toMillis === 'function') return tsObj.toMillis();
        if (typeof tsObj.seconds === 'number') return tsObj.seconds * 1000;
      }
      if (typeof raw === 'string') {
        const parsed = Date.parse(raw);
        if (!Number.isNaN(parsed)) return parsed;
      }
      const idMatch = String(m.id || '').match(/(\d{12,15})/);
      return idMatch ? Number(idMatch[1]) : 0;
    };
    return [...messages].sort((a, b) => getTimeMs(b) - getTimeMs(a));
  }, [messages]);

  const handleSaveClassAttendance = async () => {
    if (attClassStudents.length === 0) return;
    const cleanSubject = attSubject.trim() || 'General';
    setAttSaving(true);
    setAttFeedback(null);
    setAttError(null);

    const subjectSlug = toSubjectKey(cleanSubject);
    const nowTimeLabel = new Date().toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
    });
    const actorUid = auth.currentUser?.uid || user.uid;

    const absentStudents = attClassStudents.filter((stu) => attChecked[stu.id] === false);
    const presentCount = attClassStudents.length - absentStudents.length;

    const headTeacher = [...myTeachers, ...peerTeachers].find((tch) =>
      /head|principal|প্রধান/i.test(`${tch.designationEn || ''} ${tch.designationBn || ''}`)
    );
    const htPhone = pickValidPhone(settings.headTeacherPhone, headTeacher?.phone, settings.phone) || '';
    const htRecipientId = headTeacher?.id || 'head_teacher';
    const htRecipientUid = headTeacher?.ownerUid || '';
    const htRecipientName =
      (
        settings.headTeacherNameBn ||
        (headTeacher ? (lang === 'bn' ? headTeacher.nameBn : headTeacher.nameEn) : '') ||
        (lang === 'bn' ? 'প্রধান শিক্ষক' : 'Head Teacher')
      )
        .trim()
        .slice(0, 160) || 'Head Teacher';

    const headAbsentAlertsToSend = absentStudents
      .filter((stu) => {
        const dayEvents = attendance.filter((a) => a.studentId === stu.id && a.date === attDate);
        const hasQrEntered = dayEvents.some(
          (a) => a.eventType === 'Entry' || Boolean(a.qrToken && a.eventType !== 'Exit')
        );
        const hasExited = dayEvents.some((a) => a.eventType === 'Exit');
        return hasQrEntered && !hasExited;
      })
      .map((stu) => ({
        stu,
        messageBn:
          formatWhatsappTemplate('classAbsentHeadBn', settings, {
            className: stu.className,
            section: stu.section,
            studentCode: stu.studentCode,
            roll: stu.roll,
            name: stu.nameBn || stu.nameEn,
            date: attDate,
            subject: cleanSubject,
            school: settings.nameBn,
          }) || `${stu.className} ${stu.section} ${stu.studentCode} ${stu.roll} ${stu.nameBn || stu.nameEn} ক্লাশে অনুপস্থিত।`,
      }));

    try {
      if (portalToken) {
        const items = attClassStudents.map((stu) => {
          const isPresent = attChecked[stu.id] !== false;
          const docId = `clsatt_${attDate}_${subjectSlug}_${stu.id}`
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 120);
          return {
            docId,
            payload: {
              personType: 'student',
              studentId: stu.id,
              studentCode: (stu.studentCode || stu.id).slice(0, 40),
              studentNameBn: (stu.nameBn || stu.nameEn || 'Student').slice(0, 160),
              studentNameEn: (stu.nameEn || stu.nameBn || 'Student').slice(0, 160),
              className: (stu.className || attClass).slice(0, 40),
              section: (stu.section || attSection).slice(0, 40),
              date: attDate,
              timeLabel: nowTimeLabel,
              eventType: isPresent ? 'Manual_Present' : 'Manual_Absent',
              subject: cleanSubject.slice(0, 100),
              deviceId: 'profile_attendance',
              deviceName: `Class: ${cleanSubject}`.slice(0, 120),
              operationId: `clsatt_${docId}_${Date.now()}`.slice(0, 128),
              isLate: false,
              isEarlyExit: false,
              ownerUid: (stu.ownerUid || '').slice(0, 128),
              parentUid: (stu.parentUid || '').slice(0, 128),
            },
          };
        });

        const absentAlerts = attSendAbsentAlert
          ? absentStudents.map((stu) => ({
              studentId: stu.id,
              recipientName:
                ((lang === 'bn' ? stu.nameBn || stu.nameEn : stu.nameEn || stu.nameBn) || stu.studentCode || 'Student')
                  .trim()
                  .slice(0, 160) || 'Student',
              recipientPhone: (pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '').slice(0, 40),
              recipientUid: (stu.ownerUid || stu.parentUid || '').slice(0, 128),
              subject: cleanSubject,
              messageBn:
                formatWhatsappTemplate('classAbsentGuardianBn', settings, {
                  name: stu.nameBn || stu.nameEn,
                  date: attDate,
                  subject: cleanSubject,
                  className: stu.className,
                  section: stu.section,
                  roll: stu.roll,
                  studentCode: stu.studentCode,
                  teacher: user.displayName,
                  school: settings.nameBn,
                }) || `আপনার সন্তান ${stu.nameBn || stu.nameEn} ${attDate} ${cleanSubject} ক্লাশে অনুপস্থিত।`,
              sendWhatsapp: isWhatsappTemplateEnabled('classAbsentGuardianBn', settings),
            }))
          : [];

        const headAlerts = headAbsentAlertsToSend.map(({ stu, messageBn }) => ({
          docId: `msg_htabs_${attDate}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120),
          studentId: stu.id,
          recipientId: htRecipientId,
          recipientUid: htRecipientUid,
          recipientName: htRecipientName,
          recipientPhone: htPhone,
          subject: `${cleanSubject} — ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)`.slice(0, 160),
          messageBn,
          sendWhatsapp: Boolean(isWhatsappTemplateEnabled('classAbsentHeadBn', settings) && htPhone),
        }));

        const resp = await fetch('/api/portal/teacher-attendance', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ items, absentAlerts, headAlerts }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || `Server error (${resp.status})`);
        }
        await onPortalMessageSent?.();
      } else if (isOffline || !navigator.onLine) {
        for (const stu of attClassStudents) {
          const isPresent = attChecked[stu.id] !== false;
          const docId = `clsatt_${attDate}_${subjectSlug}_${stu.id}`
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 120);
          const operationId = `clsatt_${docId}_${Date.now()}`.slice(0, 128);
          await enqueueOfflineOperation({
            operationId,
            type: 'attendance',
            docId,
            payload: {
              personType: 'student',
              studentId: stu.id,
              studentCode: (stu.studentCode || stu.id).slice(0, 40),
              studentNameBn: (stu.nameBn || stu.nameEn || 'Student').slice(0, 160),
              studentNameEn: (stu.nameEn || stu.nameBn || 'Student').slice(0, 160),
              className: (stu.className || attClass).slice(0, 40),
              section: (stu.section || attSection).slice(0, 40),
              date: attDate,
              timeLabel: nowTimeLabel,
              eventType: isPresent ? 'Manual_Present' : 'Manual_Absent',
              subject: cleanSubject.slice(0, 100),
              deviceId: 'profile_attendance',
              deviceName: `Class: ${cleanSubject}`.slice(0, 120),
              operationId,
              isLate: false,
              isEarlyExit: false,
              ownerUid: (stu.ownerUid || '').slice(0, 128),
              parentUid: (stu.parentUid || '').slice(0, 128),
              recordedBy: actorUid,
            },
          });
        }
        onPendingChanged?.();
        setAttFeedback(
          lang === 'bn'
            ? 'অফলাইন অবস্থায় উপস্থিতি সংরক্ষিত হয়েছে। ইন্টারনেট ফিরলে স্বয়ংক্রিয়ভাবে সিঙ্ক হবে।'
            : 'Saved attendance to offline queue. Will auto-sync when online.'
        );
        return;
      } else {
        if (!auth.currentUser) {
          throw new Error(
            lang === 'bn'
              ? 'অনুগ্রহ করে পুনরায় সাইন ইন করে আবার চেষ্টা করুন।'
              : 'Please sign in again to save attendance.'
          );
        }

        const docIds = attClassStudents.map((stu) =>
          `clsatt_${attDate}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120)
        );
        const existingSnaps = await Promise.all(
          docIds.map((id) => getDoc(doc(db, 'attendance_events', id)).catch(() => null))
        );

        // Step 1: Primary attendance batch commit (chunked to stay well below Firestore 500-op limit)
        const now = serverTimestamp();
        const CHUNK_SIZE = 350;
        for (let start = 0; start < attClassStudents.length; start += CHUNK_SIZE) {
          const attBatch = writeBatch(db);
          const slice = attClassStudents.slice(start, start + CHUNK_SIZE);
          slice.forEach((stu, offset) => {
            const idx = start + offset;
            const isPresent = attChecked[stu.id] !== false;
            const docId = docIds[idx];
            const evRef = doc(db, 'attendance_events', docId);
            const operationId = `clsatt_${docId}_${Date.now()}`.slice(0, 128);
            const eventType = isPresent ? 'Manual_Present' : 'Manual_Absent';
            const existingSnap = existingSnaps[idx];
            const existsAlready = Boolean(
              existingSnap?.exists() || attendance.some((a) => a.id === docId)
            );

            if (existsAlready) {
              attBatch.update(evRef, {
                eventType,
                timeLabel: nowTimeLabel,
                subject: cleanSubject.slice(0, 100),
                deviceId: 'profile_attendance',
                deviceName: `Class: ${cleanSubject}`.slice(0, 120),
                operationId,
                isLate: false,
                isEarlyExit: false,
                recordedBy: actorUid,
              });
            } else {
              attBatch.set(evRef, {
                personType: 'student',
                studentId: stu.id,
                studentCode: (stu.studentCode || stu.id).slice(0, 40),
                studentNameBn: (stu.nameBn || stu.nameEn || 'Student').slice(0, 160),
                studentNameEn: (stu.nameEn || stu.nameBn || 'Student').slice(0, 160),
                className: (stu.className || attClass).slice(0, 40),
                section: (stu.section || attSection).slice(0, 40),
                date: attDate,
                timeLabel: nowTimeLabel,
                eventType,
                subject: cleanSubject.slice(0, 100),
                deviceId: 'profile_attendance',
                deviceName: `Class: ${cleanSubject}`.slice(0, 120),
                operationId,
                isLate: false,
                isEarlyExit: false,
                ownerUid: (stu.ownerUid || '').slice(0, 128),
                parentUid: (stu.parentUid || '').slice(0, 128),
                recordedBy: actorUid,
                createdAt: now,
              });
            }
          });
          await attBatch.commit();
        }

        // Step 2: Best-effort alerts, messages, and audit log (never roll back already-saved attendance)
        const htPendingWaDispatches: { notifId: string; messageBn: string }[] = [];
        const guardianAbsentNotifIds = new Map<string, string>();
        const headAbsentNotifIds = new Map<string, string>();
        const canSendGuardianWa = isWhatsappTemplateEnabled('classAbsentGuardianBn', settings);
        const canSendGuardianAny = isAnyChannelTemplateEnabled('classAbsentGuardianBn', settings);
        const canSendHeadWa = isWhatsappTemplateEnabled('classAbsentHeadBn', settings);
        const canSendHeadAny = isAnyChannelTemplateEnabled('classAbsentHeadBn', settings);

        try {
          const metaBatch = writeBatch(db);
          let metaOps = 0;
          const senderProfile = buildActorSenderProfile({
            user,
            teachers: [...myTeachers, ...peerTeachers],
            lang,
          });
          const safeSenderName = senderProfile.senderName;
          const safeSenderRole = senderProfile.senderRole;

          if (attSendAbsentAlert) {
            absentStudents.forEach((stu, idx) => {
              if (metaOps >= 350) return;
              const targetPhone = (pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '').slice(0, 40);
              const rawMsgBn =
                formatWhatsappTemplate('classAbsentGuardianBn', settings, {
                  name: stu.nameBn || stu.nameEn,
                  date: attDate,
                  subject: cleanSubject,
                  className: stu.className,
                  section: stu.section,
                  roll: stu.roll,
                  studentCode: stu.studentCode,
                  teacher: safeSenderName,
                  school: settings.nameBn,
                }) || `আপনার সন্তান ${stu.nameBn || stu.nameEn} ${attDate} ${cleanSubject} ক্লাশে অনুপস্থিত।`;
              const messageBn = rawMsgBn.slice(0, 1000);
              const messageEn = `Your child ${stu.nameEn || stu.nameBn || 'Student'} is absent from ${cleanSubject} class on ${attDate}.`.slice(0, 1000);

              if (
                canSendGuardianAny &&
                stu.guardianOptIn &&
                ((canSendGuardianWa && Boolean(targetPhone)) || settings.messengerEnabled || settings.pushEnabled)
              ) {
                const notifId = `notif_clsabs_${Date.now()}_${idx}_${stu.id}`
                  .replace(/[^a-zA-Z0-9_-]/g, '_')
                  .slice(0, 120);
                const qState = buildInitialQueueState(settings, {
                  allowWhatsapp: canSendGuardianWa,
                  hasPhone: Boolean(targetPhone),
                });
                metaBatch.set(doc(db, 'notification_queue', notifId), {
                  eventId: notifId,
                  recipientName: (stu.guardianName || stu.nameBn || stu.nameEn || 'Guardian').trim().slice(0, 160) || 'Guardian',
                  recipientPhone: targetPhone,
                  studentId: stu.id,
                  channel: qState.channel,
                  templateType: 'Absent',
                  messageBn,
                  messageEn,
                  status: qState.status,
                  messengerStatus: qState.messengerStatus,
                  pushStatus: qState.pushStatus,
                  errorReason: qState.errorReason,
                  ownerUid: (stu.ownerUid || '').slice(0, 128),
                  parentUid: (stu.parentUid || '').slice(0, 128),
                  createdBy: actorUid,
                  createdAt: now,
                  updatedAt: now,
                });
                guardianAbsentNotifIds.set(stu.id, notifId);
                metaOps += 1;
              }

              const msgId = `msg_abs_${Date.now()}_${idx}_${stu.id}`
                .replace(/[^a-zA-Z0-9_-]/g, '_')
                .slice(0, 120);
              metaBatch.set(doc(db, 'messages', msgId), {
                senderUid: actorUid,
                senderName: safeSenderName,
                senderRole: safeSenderRole,
                recipientType: 'student',
                recipientId: stu.id,
                recipientUid: (stu.ownerUid || stu.parentUid || '').slice(0, 128),
                recipientName: (stu.nameBn || stu.nameEn || 'Student').trim().slice(0, 160) || 'Student',
                recipientPhone: targetPhone,
                subject: `${cleanSubject} — অনুপস্থিতির বার্তা`.slice(0, 160),
                body: rawMsgBn.slice(0, 1500),
                sendWhatsapp: Boolean(canSendGuardianWa && targetPhone),
                whatsappStatus: canSendGuardianWa && targetPhone ? 'Pending' : 'None',
                messengerStatus: canSendGuardianAny && settings.messengerEnabled ? 'Pending' : 'None',
                pushStatus: canSendGuardianAny && settings.pushEnabled ? 'Pending' : 'None',
                read: false,
                createdAt: now,
              });
              metaOps += 1;
            });
          }

          for (let i = 0; i < headAbsentAlertsToSend.length; i += 1) {
            if (metaOps >= 380) break;
            const { stu, messageBn } = headAbsentAlertsToSend[i];
            const htNotifId = `notif_htabs_${attDate}_${subjectSlug}_${stu.id}`
              .replace(/[^a-zA-Z0-9_-]/g, '_')
              .slice(0, 120);
            const htNotifRef = doc(db, 'notification_queue', htNotifId);
            const htNotifSnap = await getDoc(htNotifRef).catch(() => null);
            if (!htNotifSnap || !htNotifSnap.exists()) {
              if (
                canSendHeadAny &&
                ((canSendHeadWa && Boolean(htPhone)) || settings.messengerEnabled || settings.pushEnabled)
              ) {
                const qState = buildInitialQueueState(settings, {
                  allowWhatsapp: canSendHeadWa,
                  hasPhone: Boolean(htPhone),
                });
                metaBatch.set(htNotifRef, {
                  eventId: htNotifId,
                  recipientName: htRecipientName,
                  recipientPhone: htPhone.slice(0, 40),
                  studentId: stu.id,
                  channel: qState.channel,
                  templateType: 'Absent',
                  messageBn: (messageBn || `${stu.nameBn || stu.nameEn} ক্লাশে অনুপস্থিত`).slice(0, 1000),
                  messageEn: `${stu.className} ${stu.section} ${stu.studentCode} ${stu.roll} ${stu.nameEn || stu.nameBn} absent in class.`.slice(0, 1000),
                  status: qState.status,
                  messengerStatus: qState.messengerStatus,
                  pushStatus: qState.pushStatus,
                  errorReason: qState.errorReason,
                  ownerUid: (stu.ownerUid || '').slice(0, 128),
                  parentUid: (stu.parentUid || '').slice(0, 128),
                  createdBy: actorUid,
                  createdAt: now,
                  updatedAt: now,
                });
                headAbsentNotifIds.set(stu.id, htNotifId);
                metaOps += 1;
                if (canSendHeadWa && htPhone) {
                  htPendingWaDispatches.push({ notifId: htNotifId, messageBn });
                }
              }

              const htMsgId = `msg_htabs_${Date.now()}_${i}_${stu.id}`
                .replace(/[^a-zA-Z0-9_-]/g, '_')
                .slice(0, 120);
              const htWaEnabled = Boolean(canSendHeadWa && htPhone);
              metaBatch.set(doc(db, 'messages', htMsgId), {
                senderUid: actorUid,
                senderName: safeSenderName,
                senderRole: safeSenderRole,
                recipientType: 'teacher',
                recipientId: htRecipientId,
                recipientUid: htRecipientUid,
                recipientName: htRecipientName,
                recipientPhone: htPhone.slice(0, 40),
                subject: `${cleanSubject} — ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)`.slice(0, 160),
                body: messageBn.slice(0, 1500),
                sendWhatsapp: htWaEnabled,
                whatsappStatus: htWaEnabled ? 'Pending' : 'None',
                messengerStatus: canSendHeadAny && settings.messengerEnabled ? 'Pending' : 'None',
                pushStatus: canSendHeadAny && settings.pushEnabled ? 'Pending' : 'None',
                read: false,
                createdAt: now,
              });
              metaOps += 1;
            }
          }

          metaBatch.set(doc(db, 'audit_logs', `log_att_${Date.now()}`), {
            action: 'CONFIRM_CLASS_ATTENDANCE',
            module: 'attendance_events',
            targetId: `${attClass}_${attSection}_${attDate}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
            summary: `Confirmed attendance for ${attClass}-${attSection} (${cleanSubject}): ${presentCount} present, ${absentStudents.length} absent.`.slice(0, 500),
            actorUid,
            actorEmail: (user.email || '').slice(0, 200),
            actorRole: user.role,
            createdAt: now,
          });
          await metaBatch.commit();
        } catch (metaErr) {
          console.warn('Secondary alert/log write skipped:', metaErr);
        }

        if (canSendGuardianWa || htPendingWaDispatches.length > 0) {
          const idToken = await auth.currentUser?.getIdToken().catch(() => null);
          if (idToken) {
            if (canSendGuardianWa && attSendAbsentAlert && absentStudents.length > 0) {
              for (const stu of absentStudents) {
                const targetPhone = pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone);
                if (targetPhone && stu.guardianOptIn) {
                  const messageBn = formatWhatsappTemplate('classAbsentGuardianBn', settings, {
                    name: stu.nameBn || stu.nameEn,
                    date: attDate,
                    subject: cleanSubject,
                    className: stu.className,
                    section: stu.section,
                    roll: stu.roll,
                    studentCode: stu.studentCode,
                    teacher: user.displayName,
                    school: settings.nameBn,
                  });
                  const nId = guardianAbsentNotifIds.get(stu.id);
                  void fetch('/api/whatsapp/dispatch', {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      Authorization: `Bearer ${idToken}`,
                    },
                    body: JSON.stringify({
                      to: targetPhone,
                      message: messageBn,
                    }),
                  })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((resJson: { status?: 'Pending' | 'Sent' | 'Failed'; errorReason?: string } | null) => {
                      if (nId && resJson?.status) {
                        void updateDoc(doc(db, 'notification_queue', nId), {
                          status: resJson.status,
                          errorReason: (resJson.errorReason || '').slice(0, 300),
                          updatedAt: serverTimestamp(),
                        }).catch(() => {});
                      }
                    })
                    .catch(() => {});
                }
              }
            }
            for (const htItem of htPendingWaDispatches) {
              void fetch('/api/whatsapp/dispatch', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${idToken}`,
                },
                body: JSON.stringify({
                  to: htPhone,
                  message: htItem.messageBn,
                }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((resJson: { status?: 'Pending' | 'Sent' | 'Failed'; errorReason?: string } | null) => {
                  if (resJson?.status) {
                    void updateDoc(doc(db, 'notification_queue', htItem.notifId), {
                      status: resJson.status,
                      errorReason: (resJson.errorReason || '').slice(0, 300),
                      updatedAt: serverTimestamp(),
                    }).catch(() => {});
                  }
                })
                .catch(() => {});
            }
          }
        }

        if (
          attSendAbsentAlert &&
          absentStudents.length > 0 &&
          canSendGuardianAny &&
          (settings.messengerEnabled || settings.pushEnabled)
        ) {
          for (const stu of absentStudents) {
            if (!stu.guardianOptIn) continue;
            const messageBn = formatWhatsappTemplate('classAbsentGuardianBn', settings, {
              name: stu.nameBn || stu.nameEn,
              date: attDate,
              subject: cleanSubject,
              className: stu.className,
              section: stu.section,
              roll: stu.roll,
              studentCode: stu.studentCode,
              teacher: user.displayName,
              school: settings.nameBn,
            });
            const targetPhone = pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '';
            const nId = guardianAbsentNotifIds.get(stu.id);
            void dispatchMultiChannelNotification({
              settings,
              targetType: 'student',
              studentId: stu.id,
              recipientName: (stu.guardianName || stu.nameBn || 'Guardian').trim(),
              recipientPhone: targetPhone,
              titleBn: `${cleanSubject} — ক্লাশে অনুপস্থিতি`,
              messageBn,
              skipWhatsapp: true,
            }).then((mcRes) => {
              if (!nId) return;
              const patch: Record<string, unknown> = {
                messengerStatus: mcRes.messengerStatus || (settings.messengerEnabled ? 'Failed' : 'None'),
                pushStatus: mcRes.pushStatus || (settings.pushEnabled ? 'Failed' : 'None'),
                updatedAt: serverTimestamp(),
              };
              if (!canSendGuardianWa || !targetPhone) {
                patch.status =
                  mcRes.messengerStatus === 'Sent' || mcRes.pushStatus === 'Sent'
                    ? 'Sent'
                    : mcRes.messengerStatus === 'Failed' || mcRes.pushStatus === 'Failed'
                      ? 'Failed'
                      : 'Pending';
              }
              void updateDoc(doc(db, 'notification_queue', nId), patch).catch(() => {});
            });
          }
        }

        if (
          headAbsentAlertsToSend.length > 0 &&
          canSendHeadAny &&
          (settings.messengerEnabled || settings.pushEnabled)
        ) {
          for (const { stu, messageBn } of headAbsentAlertsToSend) {
            const nId = headAbsentNotifIds.get(stu.id);
            void dispatchMultiChannelNotification({
              settings,
              targetType: 'head_teacher',
              teacherId: htRecipientId,
              recipientName: htRecipientName,
              recipientPhone: htPhone,
              titleBn: `${cleanSubject} — ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)`,
              messageBn,
              skipWhatsapp: true,
            }).then((mcRes) => {
              if (!nId) return;
              const patch: Record<string, unknown> = {
                messengerStatus: mcRes.messengerStatus || (settings.messengerEnabled ? 'Failed' : 'None'),
                pushStatus: mcRes.pushStatus || (settings.pushEnabled ? 'Failed' : 'None'),
                updatedAt: serverTimestamp(),
              };
              if (!canSendHeadWa || !htPhone) {
                patch.status =
                  mcRes.messengerStatus === 'Sent' || mcRes.pushStatus === 'Sent'
                    ? 'Sent'
                    : mcRes.messengerStatus === 'Failed' || mcRes.pushStatus === 'Failed'
                      ? 'Failed'
                      : 'Pending';
              }
              void updateDoc(doc(db, 'notification_queue', nId), patch).catch(() => {});
            });
          }
        }
      }

      setAttFeedback(
        lang === 'bn'
          ? `উপস্থিতি নিশ্চিত হয়েছে: উপস্থিত ${presentCount} জন, অনুপস্থিত ${absentStudents.length} জন${
              attSendAbsentAlert && absentStudents.length > 0
                ? ' (অভিভাবকের কাছে বার্তা পাঠানো হয়েছে)'
                : ''
            }${
              headAbsentAlertsToSend.length > 0
                ? ' এবং স্কুলে প্রবেশ করেও ক্লাসে অনুপস্থিত থাকায় প্রধান শিক্ষককে এলার্ট পাঠানো হয়েছে।'
                : '।'
            }`
          : `Attendance confirmed: ${presentCount} present, ${absentStudents.length} absent.`
      );
    } catch (err) {
      console.error('Failed to save class attendance:', err);
      const detail = err instanceof Error ? err.message : String(err);
      setAttError(
        lang === 'bn'
          ? `উপস্থিতি সংরক্ষণ ব্যর্থ হয়েছে: ${detail}`
          : `Failed to save attendance: ${detail}`
      );
    } finally {
      setAttSaving(false);
    }
  };

  const handleSendPortalMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!msgSubject.trim() || !msgBody.trim()) return;
    setMsgSending(true);
    setMsgFeedback(null);
    setMsgError(null);

    const subjectText = msgSubject.trim().slice(0, 160);
    const bodyText = msgBody.trim().slice(0, 1500);
    const senderProfile = buildActorSenderProfile({
      user,
      teachers: [...myTeachers, ...peerTeachers],
      lang,
    });
    const safeSenderName = senderProfile.senderName;
    const safeSenderRole = senderProfile.senderRole;

    const getStudentDisplayName = (stu: StudentPrivateRecord) =>
      ((lang === 'bn' ? stu.nameBn || stu.nameEn : stu.nameEn || stu.nameBn) || stu.studentCode || 'Student')
        .trim()
        .slice(0, 160) || 'Student';

    try {
      if (msgTargetMode === 'class_students') {
        if (msgClassStudents.length === 0) {
          setMsgError(
            lang === 'bn'
              ? `${msgStudentClass} শ্রেণিতে কোনো সক্রিয় শিক্ষার্থী নেই।`
              : `No active students found in ${msgStudentClass}.`
          );
          setMsgSending(false);
          return;
        }

        if (portalToken) {
          if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            throw new Error(
              lang === 'bn'
                ? 'ইন্টারনেট সংযোগ নেই। অনলাইন হয়ে আবার চেষ্টা করুন।'
                : 'You are offline. Please reconnect and try again.'
            );
          }
          const recipients = msgClassStudents.slice(0, 400).map((stu) => ({
            recipientType: 'student' as const,
            recipientId: stu.id.slice(0, 128),
            recipientUid: (stu.ownerUid || stu.parentUid || '').slice(0, 128),
            recipientName: getStudentDisplayName(stu),
            recipientPhone: (pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '').slice(0, 40),
          }));
          const resp = await fetch('/api/portal/messages', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${portalToken}`,
            },
            body: JSON.stringify({
              recipients,
              subject: subjectText,
              body: bodyText,
              sendWhatsapp: Boolean(msgSendWa && isWhatsappTemplateEnabled('directMessageBn', settings)),
              sendAlerts: Boolean(msgSendWa && isAnyChannelTemplateEnabled('directMessageBn', settings)),
            }),
          });
          if (!resp.ok) {
            const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
            throw new Error(errJson.error || `Server error (${resp.status})`);
          }
          const respJson = (await resp.json().catch(() => ({}))) as {
            count?: number;
            waSentCount?: number;
          };
          await onPortalMessageSent?.();
          setMsgSubject('');
          setMsgBody('');
          setMsgFeedback(
            lang === 'bn'
              ? `${msgStudentClass} শ্রেণির সকল শিক্ষার্থীকে (${respJson.count || recipients.length} জন) বার্তা পাঠানো হয়েছে${
                  msgSendWa && respJson.waSentCount
                    ? ` (WhatsApp পাঠানো হয়েছে ${respJson.waSentCount}টি)`
                    : '।'
                }`
              : `Message sent to all ${respJson.count || recipients.length} students of ${msgStudentClass}.`
          );
          return;
        } else {
          if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            throw new Error(
              lang === 'bn'
                ? 'ইন্টারনেট সংযোগ নেই। অনলাইন হয়ে আবার চেষ্টা করুন।'
                : 'You are offline. Please reconnect and try again.'
            );
          }
          if (!auth.currentUser) {
            throw new Error(
              lang === 'bn'
                ? 'অনুগ্রহ করে পুনরায় সাইন ইন করে আবার চেষ্টা করুন।'
                : 'Please sign in again to send messages.'
            );
          }

          const actorUid = auth.currentUser.uid;
          const waMsgOn = Boolean(msgSendWa && isWhatsappTemplateEnabled('directMessageBn', settings));
          const anyMsgOn = Boolean(msgSendWa && isAnyChannelTemplateEnabled('directMessageBn', settings));
          const waStatuses = new Map<string, 'None' | 'Pending' | 'Sent' | 'Failed'>();
          const msStatuses = new Map<string, 'None' | 'Pending' | 'Sent' | 'Failed'>();
          const psStatuses = new Map<string, 'None' | 'Pending' | 'Sent' | 'Failed'>();
          let waSentCount = 0;

          if (waMsgOn) {
            const idToken = await auth.currentUser.getIdToken().catch(() => null);
            const studentsWithPhone = msgClassStudents.filter((stu) =>
              Boolean(pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone))
            );
            if (idToken && studentsWithPhone.length > 0) {
              const WA_CONCURRENCY = 10;
              for (let i = 0; i < studentsWithPhone.length; i += WA_CONCURRENCY) {
                const slice = studentsWithPhone.slice(i, i + WA_CONCURRENCY);
                await Promise.allSettled(
                  slice.map(async (stu) => {
                    const phone = pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone);
                    if (!phone) return;
                    const recName = getStudentDisplayName(stu);
                    const controller = new AbortController();
                    const timer = window.setTimeout(() => controller.abort(), 6000);
                    try {
                      const waResp = await fetch('/api/whatsapp/dispatch', {
                        method: 'POST',
                        signal: controller.signal,
                        headers: {
                          'Content-Type': 'application/json',
                          Authorization: `Bearer ${idToken}`,
                        },
                        body: JSON.stringify({
                          to: phone,
                          message:
                            formatWhatsappTemplate('directMessageBn', settings, {
                              subject: subjectText,
                              body: bodyText,
                              sender: safeSenderName,
                              recipient: recName,
                              school: settings.nameBn,
                            }) || `[${subjectText}] ${bodyText} — ${safeSenderName}`,
                        }),
                      });
                      if (waResp.ok) {
                        const waJson = (await waResp.json()) as { status?: 'Pending' | 'Sent' | 'Failed' };
                        const st = waJson.status || 'Pending';
                        waStatuses.set(stu.id, st);
                        if (st === 'Sent') waSentCount += 1;
                      } else {
                        waStatuses.set(stu.id, 'Failed');
                      }
                    } catch {
                      waStatuses.set(stu.id, 'Pending');
                    } finally {
                      window.clearTimeout(timer);
                    }
                  })
                );
              }
            }
          }

          if (anyMsgOn && (settings.messengerEnabled || settings.pushEnabled)) {
            const MC_CONCURRENCY = 10;
            for (let i = 0; i < msgClassStudents.length; i += MC_CONCURRENCY) {
              const slice = msgClassStudents.slice(i, i + MC_CONCURRENCY);
              await Promise.allSettled(
                slice.map(async (stu) => {
                  const recName = getStudentDisplayName(stu);
                  const formattedText =
                    formatWhatsappTemplate('directMessageBn', settings, {
                      subject: subjectText,
                      body: bodyText,
                      sender: safeSenderName,
                      recipient: recName,
                      school: settings.nameBn,
                    }) || `[${subjectText}] ${bodyText} — ${safeSenderName}`;
                  const mcRes = await dispatchMultiChannelNotification({
                    settings,
                    targetType: 'student',
                    studentId: stu.id,
                    recipientName: recName,
                    recipientPhone: pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '',
                    titleBn: subjectText,
                    messageBn: formattedText,
                    skipWhatsapp: true,
                  });
                  if (settings.messengerEnabled) {
                    msStatuses.set(stu.id, mcRes.messengerStatus || 'Failed');
                  }
                  if (settings.pushEnabled) {
                    psStatuses.set(stu.id, mcRes.pushStatus || 'Failed');
                  }
                })
              );
            }
          }

          const now = serverTimestamp();
          const batchTs = Date.now();
          const CHUNK_SIZE = 180;
          for (let start = 0; start < msgClassStudents.length; start += CHUNK_SIZE) {
            const batch = writeBatch(db);
            const slice = msgClassStudents.slice(start, start + CHUNK_SIZE);
            slice.forEach((stu, offset) => {
              const idx = start + offset;
              const phone = (pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '').slice(0, 40);
              const msgDocId = `msg_${batchTs}_${idx}_${stu.id}`
                .replace(/[^a-zA-Z0-9_-]/g, '_')
                .slice(0, 120);
              const recName = getStudentDisplayName(stu);
              const whatsappStatus: 'None' | 'Pending' | 'Sent' | 'Failed' =
                waStatuses.get(stu.id) || (waMsgOn && phone ? 'Pending' : 'None');
              const messengerStatus: 'None' | 'Pending' | 'Sent' | 'Failed' =
                msStatuses.get(stu.id) || (anyMsgOn && settings.messengerEnabled ? 'Pending' : 'None');
              const pushStatus: 'None' | 'Pending' | 'Sent' | 'Failed' =
                psStatuses.get(stu.id) || (anyMsgOn && settings.pushEnabled ? 'Pending' : 'None');

              batch.set(doc(db, 'messages', msgDocId), {
                senderUid: actorUid,
                senderName: safeSenderName,
                senderRole: safeSenderRole,
                recipientType: 'student',
                recipientId: stu.id.slice(0, 128),
                recipientUid: (stu.ownerUid || stu.parentUid || '').slice(0, 128),
                recipientName: recName,
                recipientPhone: phone,
                subject: subjectText,
                body: bodyText,
                sendWhatsapp: waMsgOn,
                whatsappStatus,
                messengerStatus,
                pushStatus,
                read: false,
                createdAt: now,
              });

              if (anyMsgOn) {
                const formattedText =
                  formatWhatsappTemplate('directMessageBn', settings, {
                    subject: subjectText,
                    body: bodyText,
                    sender: safeSenderName,
                    recipient: recName,
                    school: settings.nameBn,
                  }) || `[${subjectText}] ${bodyText} — ${safeSenderName}`;
                const qState = buildInitialQueueState(settings, {
                  allowWhatsapp: waMsgOn,
                  hasPhone: Boolean(phone),
                });
                const overallStatus =
                  waMsgOn && phone
                    ? whatsappStatus === 'None'
                      ? 'Pending'
                      : whatsappStatus
                    : messengerStatus === 'Sent' || pushStatus === 'Sent'
                      ? 'Sent'
                      : messengerStatus === 'Failed' || pushStatus === 'Failed'
                        ? 'Failed'
                        : qState.status;

                batch.set(doc(db, 'notification_queue', `notif_${msgDocId}`), {
                  eventId: `notif_${msgDocId}`,
                  recipientName: recName,
                  recipientPhone: phone,
                  studentId: stu.id.slice(0, 128),
                  channel: qState.channel,
                  templateType: 'Direct_Message',
                  messageBn: formattedText.slice(0, 1000),
                  messageEn: `[${subjectText}] ${bodyText}`.slice(0, 1000),
                  status: overallStatus,
                  messengerStatus,
                  pushStatus,
                  errorReason: qState.errorReason,
                  ownerUid: (stu.ownerUid || '').slice(0, 128),
                  parentUid: (stu.parentUid || '').slice(0, 128),
                  createdBy: actorUid,
                  createdAt: now,
                  updatedAt: now,
                });
              }
            });
            await batch.commit();
          }

          setMsgSubject('');
          setMsgBody('');
          setMsgFeedback(
            lang === 'bn'
              ? `${msgStudentClass} শ্রেণির সকল শিক্ষার্থীকে (${msgClassStudents.length} জন) বার্তা পাঠানো হয়েছে${
                  waMsgOn && waSentCount > 0
                    ? ` (WhatsApp পাঠানো হয়েছে ${waSentCount}টি)`
                    : '।'
                }`
              : `Message sent to all ${msgClassStudents.length} students of ${msgStudentClass}.`
          );
          return;
        }

        setMsgSubject('');
        setMsgBody('');
        setMsgFeedback(
          lang === 'bn'
            ? `${msgStudentClass} শ্রেণির সকল শিক্ষার্থীকে (${msgClassStudents.length} জন) বার্তা পাঠানো হয়েছে।`
            : `Message sent to all ${msgClassStudents.length} students of ${msgStudentClass}.`
        );
        return;
      }

      // Single student or staff/all_staff message
      let recipientType: SchoolMessage['recipientType'] = 'teacher';
      let recipientId = '';
      let recipientUid = '';
      let recipientName = '';
      let recipientPhone = '';

      if (msgTargetMode === 'student') {
        const targetStudent = msgClassStudents.find((s) => s.id === msgStudentId);
        if (!targetStudent) {
          setMsgSending(false);
          return;
        }
        recipientType = 'student';
        recipientId = targetStudent.id.slice(0, 128);
        recipientUid = (targetStudent.ownerUid || targetStudent.parentUid || '').slice(0, 128);
        recipientName = getStudentDisplayName(targetStudent);
        recipientPhone = (pickValidPhone(targetStudent.guardianWhatsapp, targetStudent.guardianPhone) || '').slice(0, 40);
      } else {
        const targetTeacher =
          msgRecipientId === 'all_staff'
            ? null
            : recipientCandidates.find((c) => c.id === msgRecipientId);
        if (msgRecipientId !== 'all_staff' && !targetTeacher) {
          setMsgSending(false);
          return;
        }
        recipientType = msgRecipientId === 'all_staff' ? 'all_staff' : targetTeacher?.roleType || 'teacher';
        recipientId = (msgRecipientId === 'all_staff' ? 'all_staff' : targetTeacher?.id || 'admin').slice(0, 128);
        recipientUid = (targetTeacher?.ownerUid || '').slice(0, 128);
        recipientName = (
          msgRecipientId === 'all_staff'
            ? lang === 'bn'
              ? 'সকল শিক্ষক ও কর্মচারী'
              : 'All Teachers & Staff'
            : targetTeacher
              ? ((lang === 'bn' ? targetTeacher.nameBn || targetTeacher.nameEn : targetTeacher.nameEn || targetTeacher.nameBn) || targetTeacher.teacherCode || 'Staff')
              : 'School Administration'
        )
          .trim()
          .slice(0, 160) || 'School Administration';
        recipientPhone = (targetTeacher?.phone || '').slice(0, 40);
      }

      if (portalToken) {
        if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
          throw new Error(
            lang === 'bn'
              ? 'ইন্টারনেট সংযোগ নেই। অনলাইন হয়ে আবার চেষ্টা করুন।'
              : 'You are offline. Please reconnect and try again.'
          );
        }
        const resp = await fetch('/api/portal/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({
            recipientType,
            recipientId,
            recipientUid,
            recipientName,
            recipientPhone,
            subject: subjectText,
            body: bodyText,
            sendWhatsapp: Boolean(msgSendWa && isWhatsappTemplateEnabled('directMessageBn', settings)),
            sendAlerts: Boolean(msgSendWa && isAnyChannelTemplateEnabled('directMessageBn', settings)),
          }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || `Server error (${resp.status})`);
        }
        await onPortalMessageSent?.();
      } else {
        if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
          throw new Error(
            lang === 'bn'
              ? 'ইন্টারনেট সংযোগ নেই। অনলাইন হয়ে আবার চেষ্টা করুন।'
              : 'You are offline. Please reconnect and try again.'
          );
        }
        if (!auth.currentUser) {
          throw new Error(
            lang === 'bn'
              ? 'অনুগ্রহ করে পুনরায় সাইন ইন করে আবার চেষ্টা করুন।'
              : 'Please sign in again to send messages.'
          );
        }
        const directWaAllowed = isWhatsappTemplateEnabled('directMessageBn', settings);
        const directAnyAllowed = isAnyChannelTemplateEnabled('directMessageBn', settings);
        const directWaOn = Boolean(msgSendWa && recipientPhone && directWaAllowed);
        const directFormatted =
          formatWhatsappTemplate('directMessageBn', settings, {
            subject: subjectText,
            body: bodyText,
            sender: safeSenderName,
            recipient: recipientName,
            school: settings.nameBn,
          }) || `[${subjectText}] ${bodyText} — ${safeSenderName}`;
        let waStatus: 'None' | 'Pending' | 'Sent' | 'Failed' = directWaOn ? 'Pending' : 'None';
        let waErrReason = '';
        if (directWaOn) {
          const idToken = await auth.currentUser.getIdToken().catch(() => null);
          if (idToken) {
            try {
              const waResp = await fetch('/api/whatsapp/dispatch', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${idToken}`,
                },
                body: JSON.stringify({
                  to: recipientPhone,
                  message: directFormatted,
                }),
              });
              if (waResp.ok) {
                const waJson = (await waResp.json()) as {
                  status?: 'Pending' | 'Sent' | 'Failed';
                  errorReason?: string;
                };
                waStatus = waJson.status || 'Pending';
                waErrReason = waJson.errorReason || '';
              }
            } catch {
              waStatus = 'Pending';
            }
          }
        }
        let msStatus: 'None' | 'Pending' | 'Sent' | 'Failed' =
          msgSendWa && directAnyAllowed && settings.messengerEnabled ? 'Pending' : 'None';
        let psStatus: 'None' | 'Pending' | 'Sent' | 'Failed' =
          msgSendWa && directAnyAllowed && settings.pushEnabled ? 'Pending' : 'None';
        if (
          msgSendWa &&
          directAnyAllowed &&
          (settings.messengerEnabled || settings.pushEnabled)
        ) {
          const mcRes = await dispatchMultiChannelNotification({
            settings,
            targetType:
              msgRecipientId === 'all_staff'
                ? 'all_staff'
                : recipientType === 'student'
                  ? 'student'
                  : 'teacher',
            studentId: recipientType === 'student' ? recipientId : undefined,
            teacherId:
              recipientType !== 'student' && msgRecipientId !== 'all_staff'
                ? recipientId
                : undefined,
            recipientName,
            recipientPhone,
            titleBn: subjectText,
            messageBn: directFormatted,
            skipWhatsapp: true,
          });
          if (settings.messengerEnabled) msStatus = mcRes.messengerStatus || 'Failed';
          if (settings.pushEnabled) psStatus = mcRes.pushStatus || 'Failed';
        }
        const batch = writeBatch(db);
        const now = serverTimestamp();
        const singleDocId = `msg_${Date.now()}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
        batch.set(doc(db, 'messages', singleDocId), {
          senderUid: auth.currentUser.uid,
          senderName: safeSenderName,
          senderRole: safeSenderRole,
          recipientType,
          recipientId,
          recipientUid,
          recipientName,
          recipientPhone,
          subject: subjectText,
          body: bodyText,
          sendWhatsapp: Boolean(msgSendWa && directWaAllowed),
          whatsappStatus: waStatus,
          messengerStatus: msStatus,
          pushStatus: psStatus,
          read: false,
          createdAt: now,
        });
        if (msgSendWa && directAnyAllowed) {
          const qState = buildInitialQueueState(settings, {
            allowWhatsapp: directWaAllowed,
            hasPhone: Boolean(recipientPhone),
          });
          const overallStatus =
            directWaAllowed && recipientPhone
              ? waStatus === 'None'
                ? 'Pending'
                : waStatus
              : msStatus === 'Sent' || psStatus === 'Sent'
                ? 'Sent'
                : msStatus === 'Failed' || psStatus === 'Failed'
                  ? 'Failed'
                  : qState.status;
          const cleanStuId = /^[a-zA-Z0-9_-]+$/.test(recipientId) ? recipientId.slice(0, 128) : '';
          batch.set(doc(db, 'notification_queue', `notif_${singleDocId}`), {
            eventId: `notif_${singleDocId}`,
            recipientName: recipientName.slice(0, 160),
            recipientPhone: recipientPhone.slice(0, 40),
            ...(cleanStuId ? { studentId: cleanStuId } : {}),
            channel: qState.channel,
            templateType: 'Direct_Message',
            messageBn: directFormatted.slice(0, 1000),
            messageEn: `[${subjectText}] ${bodyText}`.slice(0, 1000),
            status: overallStatus,
            messengerStatus: msStatus,
            pushStatus: psStatus,
            errorReason: (waErrReason || qState.errorReason).slice(0, 300),
            createdBy: auth.currentUser.uid,
            createdAt: now,
            updatedAt: now,
          });
        }
        await batch.commit();
      }

      setMsgSubject('');
      setMsgBody('');
      setMsgFeedback(lang === 'bn' ? 'বার্তা পাঠানো হয়েছে।' : 'Message sent.');
    } catch (err) {
      console.error('Failed to send portal message:', err);
      const detail = err instanceof Error ? err.message : String(err);
      setMsgError(
        lang === 'bn' ? `বার্তা পাঠানো ব্যর্থ হয়েছে: ${detail}` : `Failed to send message: ${detail}`
      );
    } finally {
      setMsgSending(false);
    }
  };

  const canSubmitMsg =
    Boolean(msgSubject.trim() && msgBody.trim()) &&
    (msgTargetMode === 'staff'
      ? Boolean(msgRecipientId)
      : msgTargetMode === 'student'
        ? Boolean(msgStudentId)
        : msgClassStudents.length > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 no-print">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
            {isStaffOrTeacher
              ? lang === 'bn'
                ? 'শিক্ষক ও কর্মচারী প্রোফাইল'
                : 'Faculty & Staff Profile'
              : lang === 'bn'
                ? 'ব্যক্তিগত শিক্ষার্থী পোর্টাল'
                : 'Personal Academic Portal'}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {user.displayName} ({getCategoryLabel(user.role, lang)})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!isStaffOrTeacher && myStudents.length > 1 && (
            <select
              value={primaryStudent?.id || ''}
              onChange={(e) => setSelectedChildId(e.target.value)}
              aria-label={lang === 'bn' ? 'সন্তান নির্বাচন করুন' : 'Select Student'}
              className="px-3 py-2 rounded-lg border border-emerald-700 bg-white dark:bg-slate-900 text-xs font-semibold text-emerald-950 dark:text-emerald-200"
            >
              {myStudents.map((stu) => (
                <option key={stu.id} value={stu.id}>
                  {lang === 'bn' ? stu.nameBn : stu.nameEn} ({stu.className}-{stu.section} · Roll {stu.roll})
                </option>
              ))}
            </select>
          )}
          {canDailyEval && onStartDailyEval && (
            <button
              type="button"
              onClick={() =>
                onStartDailyEval(
                  primaryTeacher?.subject,
                  primaryTeacher?.assignedClasses?.[0]
                )
              }
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-900 text-white text-xs font-semibold hover:bg-emerald-800 whitespace-nowrap"
            >
              <ClipboardCheck className="w-4 h-4" />
              {lang === 'bn' ? 'প্রোফাইল থেকে দৈনিক মূল্যায়ন শুরু করুন' : 'Start Daily Evaluation from Profile'}
            </button>
          )}
          {canConfirmAttendance && (
            <button
              type="button"
              onClick={() => {
                setAttOpen((prev) => !prev);
                setAttFeedback(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold whitespace-nowrap border ${
                attOpen
                  ? 'bg-amber-700 text-white border-amber-700 hover:bg-amber-800'
                  : 'bg-white dark:bg-slate-900 text-emerald-900 dark:text-emerald-300 border-emerald-700 hover:bg-emerald-50 dark:hover:bg-slate-800'
              }`}
            >
              <CheckSquare className="w-4 h-4" />
              {lang === 'bn' ? 'উপস্থিতি নিশ্চিত করোন' : 'Confirm Attendance'}
            </button>
          )}
        </div>
      </div>

      {/* Central School-Wide Summary Strip (Non-PII, Identical Across All Portals) */}
      {schoolSummary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 no-print">
          <div className="px-4 py-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">{t('totalStudents')}</p>
            <p className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-950 dark:text-white">
              {schoolSummary.totalStudents}
            </p>
          </div>
          <div className="px-4 py-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">{t('totalTeachers')}</p>
            <p className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-950 dark:text-white">
              {schoolSummary.totalTeachers}
            </p>
          </div>
          <div className="px-4 py-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">{t('totalClasses')}</p>
            <p className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-950 dark:text-white">
              {schoolSummary.totalClasses}
            </p>
          </div>
          <div className="px-4 py-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">{t('publishedNotices')}</p>
            <p className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-950 dark:text-white">
              {schoolSummary.publishedNoticesCount}
            </p>
          </div>
        </div>
      )}

      {/* Attendance Confirmation Panel */}
      {canConfirmAttendance && attOpen && (
        <div className="p-5 sm:p-6 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/60 space-y-4 no-print">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <CheckSquare className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                <span>{lang === 'bn' ? 'উপস্থিতি নিশ্চিত করোন (শ্রেণি ও বিষয়ভিত্তিক)' : 'Confirm Class Attendance'}</span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'bn'
                  ? 'উপস্থিত শিক্ষার্থীদের টিক মার্ক দিয়ে সংরক্ষণ করুন। অনুপস্থিত শিক্ষার্থীদের মূল্যায়ন বন্ধ থাকবে এবং অভিভাবকের কাছে বার্তা যাবে।'
                  : 'Tick present students to confirm attendance. Unticked (absent) students are locked out of evaluation and receive absent alerts.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAttOpen(false)}
              className="self-start sm:self-auto px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {lang === 'bn' ? 'বন্ধ করুন' : 'Close'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block mb-1 font-medium text-slate-500">
                {lang === 'bn' ? 'শ্রেণি' : 'Class'}
              </label>
              <select
                value={attClass}
                onChange={(e) => handleAttClassChange(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {allClassOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block mb-1 font-medium text-slate-500">
                {lang === 'bn' ? 'শাখা' : 'Section'}
              </label>
              <input
                list="portal-att-section-options"
                value={attSection}
                onChange={(e) => setAttSection(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
              <datalist id="portal-att-section-options">
                {attSectionsForClass.map((sec) => (
                  <option key={sec} value={sec} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block mb-1 font-medium text-slate-500">
                {lang === 'bn' ? 'বিষয়' : 'Subject'}
              </label>
              {!attCustomSubjectMode ? (
                <select
                  value={attSubject}
                  onChange={(e) => {
                    if (e.target.value === '__custom__') {
                      setAttCustomSubjectMode(true);
                      setAttSubject('');
                    } else {
                      setAttSubject(e.target.value);
                    }
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {attSubjectOptions.map((subj) => (
                    <option key={subj} value={subj}>
                      {subj}
                    </option>
                  ))}
                  <option value="__custom__">
                    {lang === 'bn' ? '+ অন্যান্য বিষয় লিখুন...' : '+ Custom Subject...'}
                  </option>
                </select>
              ) : (
                <div className="flex gap-1.5">
                  <input
                    value={attSubject}
                    onChange={(e) => setAttSubject(e.target.value)}
                    placeholder={lang === 'bn' ? 'বিষয়ের নাম লিখুন...' : 'Enter subject...'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setAttCustomSubjectMode(false);
                      if (!attSubject.trim()) setAttSubject(attSubjectOptions[0] || 'বাংলা');
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] shrink-0 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    {lang === 'bn' ? 'তালিকা' : 'List'}
                  </button>
                </div>
              )}
            </div>
            <div>
              <label className="block mb-1 font-medium text-slate-500">
                {lang === 'bn' ? 'তারিখ' : 'Date'}
              </label>
              <input
                type="date"
                value={attDate}
                onChange={(e) => setAttDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next: Record<string, boolean> = {};
                  attClassStudents.forEach((s) => {
                    next[s.id] = true;
                  });
                  setAttChecked(next);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
              >
                {lang === 'bn' ? 'সকলকে টিক দিন' : 'Check All Present'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const next: Record<string, boolean> = {};
                  attClassStudents.forEach((s) => {
                    next[s.id] = false;
                  });
                  setAttChecked(next);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
              >
                {lang === 'bn' ? 'সব আনটিক করুন' : 'Uncheck All'}
              </button>
            </div>

            <div className="flex items-center gap-3 font-medium">
              <span className="text-emerald-700 dark:text-emerald-400">
                {lang === 'bn' ? `উপস্থিত: ${presentCount} জন` : `Present: ${presentCount}`}
              </span>
              <span className="text-rose-700 dark:text-rose-400">
                {lang === 'bn' ? `অনুপস্থিত: ${absentCount} জন` : `Absent: ${absentCount}`}
              </span>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={attSendAbsentAlert}
              onChange={(e) => setAttSendAbsentAlert(e.target.checked)}
            />
            <span>
              {lang === 'bn'
                ? 'অনুপস্থিত শিক্ষার্থীদের অভিভাবকের কাছে অনুপস্থিতির বার্তা পাঠান (আপনার সন্তান <নাম> <তারিখ> <বিষয়> ক্লাশে অনুপস্থিত)'
                : 'Send absent notification to guardians for unticked students'}
            </span>
          </label>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-2.5 px-3 w-12 text-center">{lang === 'bn' ? 'টিক' : 'Tick'}</th>
                  <th className="py-2.5 px-3">{lang === 'bn' ? 'রোল ও শিক্ষার্থী' : 'Roll & Student'}</th>
                  <th className="py-2.5 px-3">{lang === 'bn' ? 'কোড' : 'Code'}</th>
                  <th className="py-2.5 px-3">{lang === 'bn' ? 'অবস্থা' : 'Status'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {attClassStudents.map((stu) => {
                  const isPresent = attChecked[stu.id] !== false;
                  return (
                    <tr
                      key={stu.id}
                      onClick={() =>
                        setAttChecked((prev) => ({
                          ...prev,
                          [stu.id]: !(prev[stu.id] !== false),
                        }))
                      }
                      className={`cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 ${
                        !isPresent ? 'bg-rose-50/40 dark:bg-rose-950/20' : ''
                      }`}
                    >
                      <td className="py-2.5 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isPresent}
                          onChange={(e) =>
                            setAttChecked((prev) => ({
                              ...prev,
                              [stu.id]: e.target.checked,
                            }))
                          }
                          className="w-4 h-4 accent-emerald-700 cursor-pointer"
                        />
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-white">
                        <span className="font-mono text-slate-500 mr-2">#{stu.roll}</span>
                        {lang === 'bn' ? stu.nameBn : stu.nameEn}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-500">{stu.studentCode}</td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-block px-2 py-0.5 rounded font-semibold ${
                            isPresent
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                              : 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                          }`}
                        >
                          {isPresent
                            ? lang === 'bn'
                              ? 'উপস্থিত'
                              : 'Present'
                            : lang === 'bn'
                              ? 'অনুপস্থিত'
                              : 'Absent'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {attClassStudents.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-500">
                      <div className="inline-flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        <span>
                          {lang === 'bn'
                            ? `${attClass}-${attSection} শ্রেণিতে কোনো সক্রিয় শিক্ষার্থী নেই।`
                            : `No active students found in ${attClass}-${attSection}.`}
                        </span>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              disabled={attSaving || attClassStudents.length === 0}
              onClick={() => void handleSaveClassAttendance()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" />
              {attSaving
                ? '...'
                : lang === 'bn'
                  ? 'উপস্থিতি সংরক্ষণ করুন'
                  : 'Save Confirmed Attendance'}
            </button>

            {onStartDailyEval && attClassStudents.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onStartDailyEval(attSubject.trim() || 'বাংলা', `${attClass} - ${attSection}`, attDate)
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-700 text-emerald-800 dark:text-emerald-300 text-xs font-semibold hover:bg-emerald-50 dark:hover:bg-slate-800"
              >
                <ClipboardCheck className="w-3.5 h-3.5" />
                {lang === 'bn' ? 'এই শ্রেণির দৈনিক মূল্যায়নে যান' : 'Go to Daily Evaluation for Class'}
              </button>
            )}
          </div>

          {attFeedback && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{attFeedback}</span>
            </div>
          )}

          {attError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-900 dark:text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{attError}</span>
            </div>
          )}
        </div>
      )}

      {isStaffOrTeacher ? (
        !primaryTeacher ? (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 p-6 sm:p-8 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 text-sm">
              <p className="font-semibold text-slate-900 dark:text-white">
                {lang === 'bn'
                  ? 'আপনার অ্যাকাউন্টের সাথে এখনও কোনো শিক্ষক বা কর্মচারী প্রোফাইল যুক্ত করা হয়নি।'
                  : 'No teacher or staff profile is linked to this account yet.'}
              </p>
              <p className="text-xs text-slate-500">
                {lang === 'bn'
                  ? 'সেটিংস -> ব্যবহারকারী ও অনুমতি থেকে আপনার অ্যাকাউন্টকে শিক্ষক/কর্মচারী প্রোফাইলের সাথে কানেক্ট করলে এখানে সম্পূর্ণ প্রোফাইল, বায়োডাটা ও মেসেজিং দেখা যাবে।'
                  : 'Once an admin links your account in Settings -> User Roles, your full profile, biodata, and evaluation shortcuts will appear here.'}
              </p>
            </div>
            <div className="lg:col-span-1">
              <MessengerPushCard
                variant="card"
                lang={lang}
                settings={settings}
                user={user}
                portalToken={portalToken}
                serverVapidPublicKey={serverVapidPublicKey}
                personCode={user.userId || user.uid || ''}
                personName={user.displayName || user.userId || ''}
                onRefresh={onPortalMessageSent}
                onOpenSettings={hasPermission(user, settings, 'settings_manage') ? onOpenSettings : undefined}
              />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left Column: Complete Teacher/Staff Profile Details (No ID Card) */}
            <div className="lg:col-span-1 p-5 sm:p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 text-xs">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-400">
                <User className="w-4 h-4" />
                <span>{lang === 'bn' ? 'আমার সম্পূর্ণ প্রোফাইল' : 'My Full Profile'}</span>
              </div>

              <div className="flex items-center gap-3.5 pb-4 border-b border-slate-100 dark:border-slate-800">
                {primaryTeacher.photoUrl ? (
                  <img
                    src={primaryTeacher.photoUrl}
                    alt={primaryTeacher.nameEn || primaryTeacher.nameBn}
                    className="w-16 h-16 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                  />
                ) : (
                  <div className="w-16 h-16 rounded-xl bg-emerald-900/10 dark:bg-emerald-500/20 text-emerald-900 dark:text-emerald-300 flex items-center justify-center text-lg font-bold shrink-0">
                    {(primaryTeacher.nameEn || primaryTeacher.nameBn || 'T').slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 space-y-1">
                  <h2 className="text-base font-bold text-slate-950 dark:text-white leading-tight truncate">
                    {primaryTeacher.nameBn}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {primaryTeacher.nameEn}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-mono font-semibold text-[11px]">
                      {primaryTeacher.teacherCode}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium text-[11px]">
                      {getCategoryLabel(primaryTeacher.roleType, lang)}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium text-[11px]">
                      {primaryTeacher.status}
                    </span>
                  </div>
                </div>
              </div>

              <dl className="space-y-2.5">
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{lang === 'bn' ? 'পদবি' : 'Designation'}</dt>
                  <dd className="font-semibold text-right text-slate-900 dark:text-white">
                    {lang === 'bn'
                      ? primaryTeacher.designationBn || primaryTeacher.designationEn
                      : primaryTeacher.designationEn || primaryTeacher.designationBn}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500 flex items-center gap-1">
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>{lang === 'bn' ? 'বিষয় / বিভাগ' : 'Subject / Dept'}</span>
                  </dt>
                  <dd className="font-semibold text-right">{primaryTeacher.subject || '-'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500 flex items-center gap-1">
                    <Phone className="w-3.5 h-3.5" />
                    <span>{lang === 'bn' ? 'মোবাইল / WhatsApp' : 'Phone / WhatsApp'}</span>
                  </dt>
                  <dd className="font-mono text-right">{primaryTeacher.phone || '-'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{lang === 'bn' ? 'ইমেইল' : 'Email'}</dt>
                  <dd className="font-mono text-right truncate max-w-[190px]">
                    {primaryTeacher.email || user.email || '-'}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{lang === 'bn' ? 'পোর্টাল ইউজার আইডি' : 'Portal User ID'}</dt>
                  <dd className="font-mono text-right">{primaryTeacher.portalUserId || user.userId || '-'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{lang === 'bn' ? 'রক্তের গ্রুপ' : 'Blood Group'}</dt>
                  <dd className="font-semibold text-right">{primaryTeacher.bloodGroup || '-'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{lang === 'bn' ? 'জন্ম তারিখ' : 'Date of Birth'}</dt>
                  <dd className="font-mono text-right">{primaryTeacher.dob || '-'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{lang === 'bn' ? 'NID / নিবন্ধন নং' : 'NID / Reg No'}</dt>
                  <dd className="font-mono text-right">{primaryTeacher.nidNumber || '-'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{lang === 'bn' ? 'যোগদানের তারিখ' : 'Joining Date'}</dt>
                  <dd className="font-mono text-right">{primaryTeacher.joiningDate || '-'}</dd>
                </div>
                {typeof primaryTeacher.salaryAmount === 'number' && primaryTeacher.salaryAmount > 0 && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">{lang === 'bn' ? 'বেতন (মাসিক)' : 'Monthly Salary'}</dt>
                    <dd className="font-mono font-semibold text-right">৳{primaryTeacher.salaryAmount.toLocaleString()}</dd>
                  </div>
                )}
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                  <dt className="text-slate-500 flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5" />
                    <span>{lang === 'bn' ? 'ঠিকানা' : 'Address'}</span>
                  </dt>
                  <dd className="text-slate-800 dark:text-slate-200">{primaryTeacher.address || '-'}</dd>
                </div>
              </dl>

              <MessengerPushCard
                lang={lang}
                settings={settings}
                user={user}
                portalToken={portalToken}
                serverVapidPublicKey={serverVapidPublicKey}
                teacherId={primaryTeacher.id}
                personCode={primaryTeacher.teacherCode || primaryTeacher.portalUserId || primaryTeacher.id}
                personName={primaryTeacher.nameEn || primaryTeacher.nameBn}
                initialConnected={Boolean(primaryTeacher.messengerId)}
                onRefresh={onPortalMessageSent}
                onOpenSettings={hasPermission(user, settings, 'settings_manage') ? onOpenSettings : undefined}
              />
            </div>

            {/* Right 2 Columns: Biodata + Daily Eval History + Gate Log */}
            <div className="lg:col-span-2 space-y-6">
              <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                <h3 className="text-sm font-semibold flex items-center gap-2">
                  <UserCheck className="w-4 h-4 text-emerald-800 dark:text-emerald-400" />
                  <span>{lang === 'bn' ? 'প্রোফাইল বায়োডাটা ও পাঠদান তথ্য' : 'Biodata & Teaching Assignments'}</span>
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <p className="text-slate-500">{lang === 'bn' ? 'শিক্ষাগত যোগ্যতা' : 'Qualification'}</p>
                    <p className="font-semibold">{primaryTeacher.qualification || '-'}</p>
                  </div>
                  <div>
                    <p className="text-slate-500">{lang === 'bn' ? 'অভিজ্ঞতা ও যোগদান' : 'Experience & Joining'}</p>
                    <p className="font-medium">
                      {primaryTeacher.experience || '-'} · {primaryTeacher.joiningDate || '-'}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">{lang === 'bn' ? 'নির্ধারিত শ্রেণিসমূহ' : 'Assigned Classes'}</p>
                    <p className="font-medium">{(primaryTeacher.assignedClasses || []).join(', ') || '-'}</p>
                  </div>
                  <div>
                    <p className="text-slate-500">{lang === 'bn' ? 'ফোন / ইমেইল' : 'Phone / Email'}</p>
                    <p className="font-mono">
                      {primaryTeacher.phone || '-'}
                      {(primaryTeacher.email || user.email) ? ` · ${primaryTeacher.email || user.email}` : ''}
                    </p>
                  </div>
                </div>
                {Array.isArray(primaryTeacher.linkedStudentIds) && primaryTeacher.linkedStudentIds.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                    <p className="text-slate-500 mb-1">
                      {lang === 'bn' ? 'সংযুক্ত শিক্ষার্থী' : 'Linked Students'}
                    </p>
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      {primaryTeacher.linkedStudentIds
                        .map((sid) => {
                          const s = myStudents.find((st) => st.id === sid);
                          return s ? `${lang === 'bn' ? s.nameBn : s.nameEn} (${s.className}-${s.section})` : sid;
                        })
                        .join(', ')}
                    </p>
                  </div>
                )}
                {(primaryTeacher.bioBn || primaryTeacher.bioEn) && (
                  <p className="pt-2 border-t border-slate-100 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                    {lang === 'bn' ? primaryTeacher.bioBn || primaryTeacher.bioEn : primaryTeacher.bioEn || primaryTeacher.bioBn}
                  </p>
                )}
              </div>

              {/* Teacher/Staff Gate Attendance Log */}
              <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                <h3 className="text-sm font-semibold">
                  {lang === 'bn' ? 'আমার উপস্থিতি স্ক্যান লগ' : 'My QR Attendance Log'}
                </h3>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {attendance
                    .filter((a) => a.studentId === primaryTeacher.id)
                    .slice(0, 6)
                    .map((a) => (
                      <div key={a.id} className="py-2 flex justify-between">
                        <span className="font-mono">{a.date} {a.timeLabel}</span>
                        <span className="font-semibold">{a.eventType}</span>
                      </div>
                    ))}
                  {attendance.filter((a) => a.studentId === primaryTeacher.id).length === 0 && (
                    <p className="py-2 text-slate-500">
                      {lang === 'bn' ? 'এখনও কোনো স্ক্যান রেকর্ড নেই।' : 'No QR scan events recorded yet.'}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>
        )
      ) : !primaryStudent ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 p-6 sm:p-8 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 text-sm">
            <p className="font-semibold text-slate-900 dark:text-white">
              {lang === 'bn'
                ? 'আপনার অ্যাকাউন্টের সাথে এখনও কোনো শিক্ষার্থী প্রোফাইল যুক্ত করা হয়নি।'
                : 'No student profile is linked to this account yet.'}
            </p>
            <p className="text-xs text-slate-500">
              {lang === 'bn'
                ? 'স্কুল অ্যাডমিন আপনার অ্যাকাউন্টের সাথে শিক্ষার্থী আইডি যুক্ত করলে এখানে সম্পূর্ণ প্রোফাইল, উপস্থিতি, দৈনিক মূল্যায়ন, ফলাফল ও ফি দেখা যাবে।'
                : 'Once a School Admin links your Student ID or assigns your role, your full profile, attendance, daily evaluations, results, and fees will appear here.'}
            </p>
          </div>
          <div className="lg:col-span-1">
            <MessengerPushCard
              variant="card"
              lang={lang}
              settings={settings}
              user={user}
              portalToken={portalToken}
              serverVapidPublicKey={serverVapidPublicKey}
              personCode={user.linkedStudentId || user.userId || user.uid || ''}
              personName={user.displayName || user.userId || ''}
              onRefresh={onPortalMessageSent}
            />
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column: Full Student & Guardian Profile (No ID Card) */}
          <div className="lg:col-span-1 p-5 sm:p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 text-xs">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-400">
              <User className="w-4 h-4" />
              <span>{lang === 'bn' ? 'শিক্ষার্থীর সম্পূর্ণ প্রোফাইল' : 'Student Full Profile'}</span>
            </div>

            <div className="flex items-center gap-3.5 pb-4 border-b border-slate-100 dark:border-slate-800">
              {primaryStudent.photoUrl ? (
                <img
                  src={primaryStudent.photoUrl}
                  alt={primaryStudent.nameEn || primaryStudent.nameBn}
                  className="w-16 h-16 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                />
              ) : (
                <div className="w-16 h-16 rounded-xl bg-emerald-900/10 dark:bg-emerald-500/20 text-emerald-900 dark:text-emerald-300 flex items-center justify-center text-lg font-bold shrink-0">
                  {(primaryStudent.nameEn || primaryStudent.nameBn || 'S').slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 space-y-1">
                <h2 className="text-base font-bold text-slate-950 dark:text-white leading-tight truncate">
                  {primaryStudent.nameBn}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {primaryStudent.nameEn}
                </p>
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-mono font-semibold text-[11px]">
                    {primaryStudent.studentCode}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium text-[11px]">
                    {primaryStudent.className}-{primaryStudent.section} · #{primaryStudent.roll}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium text-[11px]">
                    {primaryStudent.status}
                  </span>
                </div>
              </div>
            </div>

            <dl className="space-y-2">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{lang === 'bn' ? 'ভর্তি নম্বর' : 'Admission No'}</dt>
                <dd className="font-mono font-semibold text-right">{primaryStudent.admissionNo || '-'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{lang === 'bn' ? 'শিক্ষাবর্ষ' : 'Academic Year'}</dt>
                <dd className="font-mono text-right">{primaryStudent.academicYear || '-'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{lang === 'bn' ? 'ভর্তির তারিখ' : 'Admission Date'}</dt>
                <dd className="font-mono text-right">{primaryStudent.admissionDate || '-'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{lang === 'bn' ? 'জন্ম তারিখ' : 'Date of Birth'}</dt>
                <dd className="font-mono text-right">{primaryStudent.dob || '-'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{lang === 'bn' ? 'লিঙ্গ / রক্তের গ্রুপ' : 'Gender / Blood'}</dt>
                <dd className="font-medium text-right">
                  {primaryStudent.gender || '-'} · {primaryStudent.bloodGroup || '-'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{lang === 'bn' ? 'জন্ম নিবন্ধন নং' : 'Birth Reg No'}</dt>
                <dd className="font-mono text-right">{primaryStudent.birthRegNo || '-'}</dd>
              </div>
              {primaryStudent.previousSchool && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{lang === 'bn' ? 'পূর্ববর্তী স্কুল' : 'Previous School'}</dt>
                  <dd className="text-right">{primaryStudent.previousSchool}</dd>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{lang === 'bn' ? 'পোর্টাল ইউজার আইডি' : 'Portal User ID'}</dt>
                <dd className="font-mono text-right">{primaryStudent.portalUserId || user.userId || '-'}</dd>
              </div>
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                <p className="font-semibold text-slate-800 dark:text-slate-200">
                  {lang === 'bn' ? 'অভিভাবকের তথ্য' : 'Guardian Information'}
                </p>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{lang === 'bn' ? 'নাম ও সম্পর্ক' : 'Name & Relation'}</dt>
                  <dd className="font-medium text-right">
                    {primaryStudent.guardianName}
                    {primaryStudent.guardianRelation ? ` (${primaryStudent.guardianRelation})` : ''}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">{lang === 'bn' ? 'মোবাইল' : 'Phone'}</dt>
                  <dd className="font-mono text-right">{primaryStudent.guardianPhone || '-'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">WhatsApp</dt>
                  <dd className="font-mono text-right">{primaryStudent.guardianWhatsapp || primaryStudent.guardianPhone || '-'}</dd>
                </div>
                {primaryStudent.emergencyContact && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">{lang === 'bn' ? 'জরুরি যোগাযোগ' : 'Emergency'}</dt>
                    <dd className="font-mono text-right">{primaryStudent.emergencyContact}</dd>
                  </div>
                )}
                {primaryStudent.guardianEmail && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">{lang === 'bn' ? 'অভিভাবক ইমেইল' : 'Guardian Email'}</dt>
                    <dd className="font-mono text-right truncate max-w-[180px]">{primaryStudent.guardianEmail}</dd>
                  </div>
                )}
                {primaryStudent.parentPortalUserId && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">{lang === 'bn' ? 'অভিভাবক ইউজার আইডি' : 'Parent User ID'}</dt>
                    <dd className="font-mono text-right">{primaryStudent.parentPortalUserId}</dd>
                  </div>
                )}
              </div>
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                <dt className="text-slate-500 flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5" />
                  <span>{lang === 'bn' ? 'ঠিকানা' : 'Address'}</span>
                </dt>
                <dd className="text-slate-800 dark:text-slate-200">{primaryStudent.address || '-'}</dd>
              </div>
            </dl>

            <MessengerPushCard
              lang={lang}
              settings={settings}
              user={user}
              portalToken={portalToken}
              serverVapidPublicKey={serverVapidPublicKey}
              studentId={primaryStudent.id}
              personCode={primaryStudent.studentCode || primaryStudent.id}
              personName={primaryStudent.nameEn || primaryStudent.nameBn}
              initialConnected={Boolean(primaryStudent.guardianMessengerId)}
              onRefresh={onPortalMessageSent}
            />
          </div>

          <div className="lg:col-span-2 space-y-6 no-print-during-cr80">
            <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
              <h3 className="text-sm font-semibold">
                {lang === 'bn' ? 'দৈনিক বিষয়ভিত্তিক মূল্যায়ন' : 'Daily Subject Evaluations'}
              </h3>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {childEvaluations.slice(0, 8).map((ev) => (
                  <div key={ev.id} className="py-2.5 flex justify-between gap-4">
                    <div>
                      <p className="font-semibold">{ev.subject}</p>
                      <p className="text-slate-500">
                        HW: {ev.homeworkStatus} · CW: {ev.classworkStatus} · Behavior: {ev.behavior}
                      </p>
                    </div>
                    <span className="font-mono text-slate-500">{ev.date}</span>
                  </div>
                ))}
                {childEvaluations.length === 0 && (
                  <p className="py-4 text-slate-500">No evaluations recorded yet.</p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                <h3 className="text-sm font-semibold">{lang === 'bn' ? 'উপস্থিতি' : 'Attendance'}</h3>
                {childAttendance.slice(0, 6).map((a) => (
                  <div key={a.id} className="flex justify-between">
                    <span className="font-mono">{a.date} {a.timeLabel}</span>
                    <span className="font-semibold">{a.eventType}</span>
                  </div>
                ))}
                {childAttendance.length === 0 && (
                  <p className="text-slate-500">
                    {lang === 'bn' ? 'কোনো উপস্থিতি রেকর্ড নেই।' : 'No attendance records yet.'}
                  </p>
                )}
              </div>
              <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                <h3 className="text-sm font-semibold">{lang === 'bn' ? 'ফি ও লেনদেন' : 'Fee Ledger'}</h3>
                {childFees.slice(0, 6).map((f) => (
                  <div key={f.id} className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>{f.monthLabel}{f.subject ? ` (${f.subject})` : ''}</span>
                    <span className="font-mono">৳{f.amountPaid} ({f.status})</span>
                  </div>
                ))}
                {childFees.length === 0 && (
                  <p className="text-slate-500">
                    {lang === 'bn' ? 'কোনো ফি রেকর্ড নেই।' : 'No fee records yet.'}
                  </p>
                )}
              </div>
            </div>

            <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
              <h3 className="text-sm font-semibold">
                {lang === 'bn' ? 'পরীক্ষাভিত্তিক ফলাফল ও মার্কশিট' : 'Exam-Wise Results & Marksheet'}
              </h3>
              <ExamMarksheetSection
                lang={lang}
                settings={settings}
                student={primaryStudent}
                examMarks={childExamMarks}
              />
            </div>
          </div>
        </div>
      )}

      {/* Messaging Section (Inbox + Send Message for Staff/Teachers) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 no-print">
        <div className={`${canSendMessage ? 'lg:col-span-6' : 'lg:col-span-12'} p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs`}>
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Mail className="w-4 h-4 text-emerald-800 dark:text-emerald-400" />
            <span>{t('messages')}</span>
          </h3>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
            {sortedMessages.slice(0, 25).map((m) => {
              const senderInfo = resolveSenderProfileDisplay({
                msg: m,
                teachers: [...myTeachers, ...peerTeachers],
                user,
                lang,
              });
              const dateLabel = formatMessageDateTime(m, lang);
              return (
                <div key={m.id} className="py-2.5 space-y-1">
                  <div className="flex flex-wrap items-start justify-between gap-2 font-semibold text-slate-900 dark:text-white">
                    <span>{m.subject}</span>
                    {dateLabel && (
                      <span className="font-mono text-[11px] font-normal text-slate-500 dark:text-slate-400">
                        {dateLabel}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-emerald-900 dark:text-emerald-300 font-medium">
                    <span>
                      {lang === 'bn' ? 'প্রেরক: ' : 'From: '}
                      {senderInfo.name}
                    </span>
                    {senderInfo.designation && (
                      <span className="text-slate-600 dark:text-slate-400 font-normal">
                        {' '}
                        ({senderInfo.designation})
                      </span>
                    )}
                    <span className="text-slate-500 dark:text-slate-400 font-normal">
                      {' '}
                      → {m.recipientName}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">{m.body}</p>
                </div>
              );
            })}
            {messages.length === 0 && (
              <p className="py-4 text-slate-500">
                {lang === 'bn' ? 'কোনো বার্তা পাওয়া যায়নি।' : 'No messages yet.'}
              </p>
            )}
          </div>
        </div>

        {canSendMessage && (
          <form
            onSubmit={handleSendPortalMessage}
            className="lg:col-span-6 p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs"
          >
            <h3 className="text-sm font-semibold">
              {lang === 'bn' ? 'নতুন বার্তা পাঠান (শিক্ষক ও কর্মচারী)' : 'Send Message'}
            </h3>

            {/* Recipient Category Toggle */}
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => {
                  setMsgTargetMode('staff');
                  setMsgFeedback(null);
                  setMsgError(null);
                }}
                className={`py-1.5 px-2 rounded-md font-medium flex items-center justify-center gap-1 ${
                  msgTargetMode === 'staff'
                    ? 'bg-emerald-900 text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <UserCheck className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{lang === 'bn' ? 'শিক্ষক/কর্মচারী' : 'Staff'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMsgTargetMode('student');
                  setMsgStudentId('');
                  setMsgFeedback(null);
                  setMsgError(null);
                }}
                className={`py-1.5 px-2 rounded-md font-medium flex items-center justify-center gap-1 ${
                  msgTargetMode === 'student'
                    ? 'bg-emerald-900 text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <User className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{lang === 'bn' ? 'নির্দিষ্ট শিক্ষার্থী' : 'Student'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMsgTargetMode('class_students');
                  setMsgFeedback(null);
                  setMsgError(null);
                }}
                className={`py-1.5 px-2 rounded-md font-medium flex items-center justify-center gap-1 ${
                  msgTargetMode === 'class_students'
                    ? 'bg-emerald-900 text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <Users className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{lang === 'bn' ? 'শ্রেণির সকল' : 'Whole Class'}</span>
              </button>
            </div>

            {msgTargetMode === 'staff' && (
              <select
                required
                value={msgRecipientId}
                onChange={(e) => setMsgRecipientId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">
                  {lang === 'bn' ? '-- প্রাপক নির্বাচন করুন --' : '-- Select Recipient --'}
                </option>
                <option value="all_staff">
                  {lang === 'bn' ? 'সকল শিক্ষক ও কর্মচারী' : 'All Teachers & Staff'}
                </option>
                {recipientCandidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {lang === 'bn' ? c.nameBn : c.nameEn} ({c.teacherCode})
                  </option>
                ))}
              </select>
            )}

            {msgTargetMode === 'student' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <select
                  value={msgStudentClass}
                  onChange={(e) => {
                    setMsgStudentClass(e.target.value);
                    setMsgStudentId('');
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {allClassOptions.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <select
                  required
                  value={msgStudentId}
                  onChange={(e) => setMsgStudentId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">
                    {lang === 'bn' ? '-- শিক্ষার্থী নির্বাচন করুন --' : '-- Select Student --'}
                  </option>
                  {msgClassStudents.map((stu) => (
                    <option key={stu.id} value={stu.id}>
                      #{stu.roll} · {lang === 'bn' ? stu.nameBn : stu.nameEn} ({stu.section})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {msgTargetMode === 'class_students' && (
              <div className="space-y-1.5">
                <select
                  value={msgStudentClass}
                  onChange={(e) => setMsgStudentClass(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {allClassOptions.map((c) => {
                    const count = myStudents.filter(
                      (s) => s.status === 'Active' && s.className.trim().toLowerCase() === c.trim().toLowerCase()
                    ).length;
                    return (
                      <option key={c} value={c}>
                        {c} ({lang === 'bn' ? `${count} জন শিক্ষার্থী` : `${count} students`})
                      </option>
                    );
                  })}
                </select>
                <p className="text-[11px] text-slate-500">
                  {lang === 'bn'
                    ? `${msgStudentClass} শ্রেণির সকল সক্রিয় শিক্ষার্থীর (${msgClassStudents.length} জন) কাছে একসাথে বার্তা যাবে।`
                    : `Will send to all ${msgClassStudents.length} active students in ${msgStudentClass}.`}
                </p>
              </div>
            )}

            <input
              required
              value={msgSubject}
              onChange={(e) => setMsgSubject(e.target.value)}
              placeholder={lang === 'bn' ? 'বিষয়...' : 'Subject...'}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
            />
            <textarea
              required
              rows={2}
              value={msgBody}
              onChange={(e) => setMsgBody(e.target.value)}
              placeholder={lang === 'bn' ? 'বার্তা লিখুন...' : 'Write your message...'}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={msgSendWa}
                  onChange={(e) => setMsgSendWa(e.target.checked)}
                />
                <span>
                  {lang === 'bn'
                    ? 'WhatsApp / Messenger / Push-এ পাঠান'
                    : 'Also send via WhatsApp / Messenger / Push'}
                </span>
              </label>
              <button
                type="submit"
                disabled={msgSending || !canSubmitMsg}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                {msgSending ? '...' : lang === 'bn' ? 'পাঠান' : 'Send'}
              </button>
            </div>
            {msgFeedback && (
              <p className="text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{msgFeedback}</span>
              </p>
            )}
            {msgError && (
              <p className="text-rose-700 dark:text-rose-400 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{msgError}</span>
              </p>
            )}
          </form>
        )}
      </div>

      {/* Notices */}
      <div className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs no-print-during-cr80">
        <h3 className="text-sm font-semibold">{lang === 'bn' ? 'সর্বশেষ নোটিশ' : 'Notices'}</h3>
        {notices.slice(0, 5).map((n) => (
          <div key={n.id} className="py-2 border-b border-slate-100 dark:border-slate-800 last:border-0">
            <p className="font-semibold text-sm">{lang === 'bn' ? n.titleBn : n.titleEn}</p>
            <p className="text-slate-500 mt-0.5">{lang === 'bn' ? n.bodyBn : n.bodyEn}</p>
          </div>
        ))}
      </div>
    </div>
  );
};
