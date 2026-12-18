import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  ClipboardCheck,
} from 'lucide-react';
import { doc, getDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { enqueueOfflineOperation } from '../lib/offlineSync';
import { pickValidPhone } from '../lib/phone';
import {
  STANDARD_SCHOOL_SUBJECTS,
  formatWhatsappTemplate,
  isAnyChannelTemplateEnabled,
  isWhatsappTemplateEnabled,
  resolveMessageTypeConfig,
} from '../lib/whatsappTemplates';
import { triggerCentralNotificationAlert } from '../lib/notifications';
import type {
  AttendanceEvent,
  DailyEvaluation,
  ExamMark,
  Language,
  SchoolSettings,
  StudentPrivateRecord,
  TeacherPrivateRecord,
  UserAccount,
} from '../types/school';

const DEFAULT_CLASSES = ['Class 6', 'Class 7', 'Class 8', 'Class 9', 'Class 10'];

function toSubjectKey(subject: string): string {
  const ascii = subject
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  let hash = 2166136261;
  const normalized = subject.trim().toLowerCase();
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(36);
  return ascii ? `${ascii}_${suffix}` : `subj_${suffix}`;
}

interface ClassAttendanceConfirmationPanelProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  students: StudentPrivateRecord[];
  teachers?: TeacherPrivateRecord[];
  primaryTeacher?: TeacherPrivateRecord;
  attendance: AttendanceEvent[];
  evaluations?: DailyEvaluation[];
  examMarks?: ExamMark[];
  portalToken?: string | null;
  isOffline?: boolean;
  onPendingChanged?: () => void;
  onSaved?: () => void | Promise<void>;
  onClose?: () => void;
  onStartDailyEval?: (subject?: string, classSection?: string, date?: string) => void;
  // Controlled selector overrides (e.g. synced with DailyEvaluationView selector bar)
  controlledClass?: string;
  controlledSection?: string;
  controlledSubject?: string;
  controlledDate?: string;
  onControlledClassChange?: (nextClass: string) => void;
  onControlledSectionChange?: (nextSection: string) => void;
  onControlledSubjectChange?: (nextSubject: string) => void;
  onControlledDateChange?: (nextDate: string) => void;
  hideSelectors?: boolean;
}

export const ClassAttendanceConfirmationPanel: React.FC<
  ClassAttendanceConfirmationPanelProps
> = ({
  lang,
  user,
  settings,
  students,
  teachers = [],
  primaryTeacher,
  attendance,
  evaluations = [],
  examMarks = [],
  portalToken,
  isOffline = false,
  onPendingChanged,
  onSaved,
  onClose,
  onStartDailyEval,
  controlledClass,
  controlledSection,
  controlledSubject,
  controlledDate,
  onControlledClassChange,
  onControlledSectionChange,
  onControlledSubjectChange,
  onControlledDateChange,
  hideSelectors = false,
}) => {
  const allClassOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_CLASSES);
    students.forEach((s) => {
      if (s.className) set.add(s.className);
    });
    return Array.from(set);
  }, [students]);

  const resolveCanonicalClass = (rawClass: string, options: string[]): string => {
    const trimmed = rawClass.trim();
    if (!trimmed) return '';
    const exact = options.find((o) => o === trimmed);
    if (exact) return exact;
    const ci = options.find((o) => o.toLowerCase() === trimmed.toLowerCase());
    return ci || trimmed;
  };

  const defaultClassParts = (primaryTeacher?.assignedClasses?.[0] || '')
    .split(' - ')
    .map((p) => p.trim());
  const initialCanonicalClass =
    resolveCanonicalClass(defaultClassParts[0] || '', allClassOptions) ||
    students.find((s) => s.status === 'Active')?.className ||
    allClassOptions[0] ||
    'Class 9';

  const [internalClass, setInternalClass] = useState(initialCanonicalClass);
  const [internalSection, setInternalSection] = useState(defaultClassParts[1] || 'A');
  const [internalSubject, setInternalSubject] = useState(primaryTeacher?.subject || 'বাংলা');
  const [attCustomSubjectMode, setAttCustomSubjectMode] = useState(false);
  const [internalDate, setInternalDate] = useState(new Date().toISOString().slice(0, 10));

  const attClass = controlledClass !== undefined ? controlledClass : internalClass;
  const attSection = controlledSection !== undefined ? controlledSection : internalSection;
  const attSubject = controlledSubject !== undefined ? controlledSubject : internalSubject;
  const attDate = controlledDate !== undefined ? controlledDate : internalDate;

  const setAttClass = (val: string) => {
    if (onControlledClassChange) onControlledClassChange(val);
    else setInternalClass(val);
  };
  const setAttSection = (val: string) => {
    if (onControlledSectionChange) onControlledSectionChange(val);
    else setInternalSection(val);
  };
  const setAttSubject = (val: string) => {
    if (onControlledSubjectChange) onControlledSubjectChange(val);
    else setInternalSubject(val);
  };
  const setAttDate = (val: string) => {
    if (onControlledDateChange) onControlledDateChange(val);
    else setInternalDate(val);
  };

  const [attSendAbsentAlert, setAttSendAbsentAlert] = useState(true);
  const [attChecked, setAttChecked] = useState<Record<string, boolean>>({});
  const [attSaving, setAttSaving] = useState(false);
  const [attFeedback, setAttFeedback] = useState<string | null>(null);
  const [attError, setAttError] = useState<string | null>(null);

  const attSubjectOptions = useMemo(() => {
    const set = new Set<string>(STANDARD_SCHOOL_SUBJECTS);
    if (primaryTeacher?.subject?.trim()) set.add(primaryTeacher.subject.trim());
    teachers.forEach((tch) => {
      if (tch.subject?.trim()) set.add(tch.subject.trim());
    });
    evaluations.forEach((ev) => {
      if (ev.subject?.trim()) set.add(ev.subject.trim());
    });
    examMarks.forEach((m) => {
      if (m.subject?.trim()) set.add(m.subject.trim());
    });
    attendance.forEach((a) => {
      if (a.subject?.trim()) set.add(a.subject.trim());
    });
    if (attSubject.trim()) set.add(attSubject.trim());
    return Array.from(set);
  }, [primaryTeacher, teachers, evaluations, examMarks, attendance, attSubject]);

  const attSectionsForClass = useMemo(() => {
    const secs = Array.from(
      new Set(
        students
          .filter(
            (s) => s.status === 'Active' && s.className.toLowerCase() === attClass.toLowerCase()
          )
          .map((s) => s.section)
          .filter(Boolean)
      )
    );
    return secs.length > 0 ? secs : ['A', 'B'];
  }, [students, attClass]);

  const handleAttClassChange = (nextClass: string) => {
    setAttClass(nextClass);
    const secs = Array.from(
      new Set(
        students
          .filter(
            (s) => s.status === 'Active' && s.className.toLowerCase() === nextClass.toLowerCase()
          )
          .map((s) => s.section)
          .filter(Boolean)
      )
    );
    if (secs.length > 0 && !secs.some((sec) => sec.toLowerCase() === attSection.toLowerCase())) {
      setAttSection(secs[0]);
    }
  };

  const attClassStudents = useMemo(() => {
    return students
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
  }, [students, attClass, attSection]);

  // Initialize checkbox states whenever class/section/subject/date or attendance list changes
  useEffect(() => {
    const nextMap: Record<string, boolean> = {};
    const subjNorm = attSubject.trim();
    for (const stu of attClassStudents) {
      const dayEvents = attendance.filter((a) => a.studentId === stu.id && a.date === attDate);
      const subjEvents = dayEvents.filter((a) => a.subject && a.subject.trim() === subjNorm);
      if (subjEvents.length > 0) {
        const latestSubj = [...subjEvents].sort((a, b) =>
          String(a.operationId || '').localeCompare(String(b.operationId || ''))
        )[subjEvents.length - 1];
        nextMap[stu.id] = latestSubj.eventType !== 'Manual_Absent';
      } else {
        const hasPresent = dayEvents.some(
          (a) =>
            a.eventType === 'Entry' ||
            a.eventType === 'Manual_Present' ||
            a.eventType === 'Manual_Late'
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
    const savedPresentCount = attClassStudents.length - absentStudents.length;

    const headTeacher = teachers.find((tch) =>
      /head|principal|প্রধান/i.test(`${tch.designationEn || ''} ${tch.designationBn || ''}`)
    );
    const htPhone =
      pickValidPhone(settings.headTeacherPhone, headTeacher?.phone, settings.phone) || '';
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
          }) ||
          `${stu.className} ${stu.section} ${stu.studentCode} ${stu.roll} ${stu.nameBn || stu.nameEn} ক্লাশে অনুপস্থিত।`,
      }));

    try {
      if (portalToken && !isOffline && (typeof navigator === 'undefined' || navigator.onLine)) {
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
                (
                  (lang === 'bn' ? stu.nameBn || stu.nameEn : stu.nameEn || stu.nameBn) ||
                  stu.studentCode ||
                  'Student'
                )
                  .trim()
                  .slice(0, 160) || 'Student',
              recipientPhone: (
                pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || ''
              ).slice(0, 40),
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
                }) ||
                `আপনার সন্তান ${stu.nameBn || stu.nameEn} ${attDate} ${cleanSubject} ক্লাশে অনুপস্থিত।`,
              sendWhatsapp: Boolean(settings.whatsappEnabled),
            }))
          : [];

        const headAlerts = headAbsentAlertsToSend.map(({ stu, messageBn }) => ({
          docId: `msg_htabs_${attDate}_${subjectSlug}_${stu.id}`
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 120),
          studentId: stu.id,
          recipientId: htRecipientId,
          recipientUid: htRecipientUid,
          recipientName: htRecipientName,
          recipientPhone: htPhone,
          subject: `${cleanSubject} — ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)`.slice(0, 160),
          messageBn,
          sendWhatsapp: Boolean(settings.whatsappEnabled && htPhone),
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
        await onSaved?.();

        const guardianPolicy = resolveMessageTypeConfig('class_absence_guardian', settings);
        if (attSendAbsentAlert && guardianPolicy.enabled) {
          for (const a of absentAlerts) {
            void triggerCentralNotificationAlert({
              portalToken,
              messageType: 'class_absence_guardian',
              category: 'class_absence',
              studentId: a.studentId,
              targetUid: a.recipientUid || undefined,
              recipientName: a.recipientName,
              titleBn: `${cleanSubject} — ক্লাস অনুপস্থিতি`,
              titleEn: `${cleanSubject} — Class Absence`,
              messageBn: a.messageBn,
              messageEn: `Your child is absent from ${cleanSubject} class on ${attDate}.`,
              eventId: `clsabs_${attDate}_${subjectSlug}_${a.studentId}`,
              eventTime: new Date().toISOString(),
              showPopup: guardianPolicy.showPopup,
              pushEnabled: guardianPolicy.pushEnabled,
            });
          }
        }
        const headPolicy = resolveMessageTypeConfig('class_absence_head', settings);
        if (headPolicy.enabled) {
          for (const h of headAlerts) {
            void triggerCentralNotificationAlert({
              portalToken,
              messageType: 'class_absence_head',
              category: 'school_absence',
              studentId: h.studentId,
              targetUid: h.recipientUid || undefined,
              targetRole: 'head_teacher',
              recipientName: h.recipientName,
              titleBn: `${cleanSubject} — স্কুলে প্রবেশ করে ক্লাসে অনুপস্থিত`,
              titleEn: `${cleanSubject} — Present at Gate, Absent in Class`,
              messageBn: h.messageBn,
              eventId: h.docId,
              eventTime: new Date().toISOString(),
              showPopup: headPolicy.showPopup,
              pushEnabled: headPolicy.pushEnabled,
            });
          }
        }
      } else if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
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
          `clsatt_${attDate}_${subjectSlug}_${stu.id}`
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 120)
        );
        const existingSnaps = await Promise.all(
          docIds.map((id) => getDoc(doc(db, 'attendance_events', id)).catch(() => null))
        );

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

        const htPendingWaDispatches: string[] = [];
        try {
          const metaBatch = writeBatch(db);
          let metaOps = 0;
          const safeSenderName =
            (user.displayName || 'Teacher').trim().slice(0, 160) || 'Teacher';

          if (attSendAbsentAlert) {
            absentStudents.forEach((stu, idx) => {
              if (metaOps >= 350) return;
              const targetPhone = (
                pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || ''
              ).slice(0, 40);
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
                }) ||
                `আপনার সন্তান ${stu.nameBn || stu.nameEn} ${attDate} ${cleanSubject} ক্লাশে অনুপস্থিত।`;
              const messageBn = rawMsgBn.slice(0, 1000);
              const messageEn = `Your child ${stu.nameEn || stu.nameBn || 'Student'} is absent from ${cleanSubject} class on ${attDate}.`.slice(
                0,
                1000
              );
              const notifId = `notif_clsabs_${Date.now()}_${idx}_${stu.id}`
                .replace(/[^a-zA-Z0-9_-]/g, '_')
                .slice(0, 120);

              metaBatch.set(doc(db, 'notification_queue', notifId), {
                eventId: notifId,
                recipientName:
                  (stu.guardianName || stu.nameBn || stu.nameEn || 'Guardian')
                    .trim()
                    .slice(0, 160) || 'Guardian',
                recipientPhone: targetPhone,
                studentId: stu.id,
                channel: 'WhatsApp',
                templateType: 'Daily_Evaluation',
                messageBn,
                messageEn,
                status: 'Pending',
                ownerUid: (stu.ownerUid || '').slice(0, 128),
                parentUid: (stu.parentUid || '').slice(0, 128),
                createdBy: actorUid,
                createdAt: now,
                updatedAt: now,
              });
              metaOps += 1;

              const msgId = `msg_abs_${Date.now()}_${idx}_${stu.id}`
                .replace(/[^a-zA-Z0-9_-]/g, '_')
                .slice(0, 120);
              metaBatch.set(doc(db, 'messages', msgId), {
                senderUid: actorUid,
                senderName: safeSenderName,
                senderRole: user.role,
                recipientType: 'student',
                recipientId: stu.id,
                recipientUid: (stu.ownerUid || stu.parentUid || '').slice(0, 128),
                recipientName:
                  (stu.nameBn || stu.nameEn || 'Student').trim().slice(0, 160) || 'Student',
                recipientPhone: targetPhone,
                subject: `${cleanSubject} — অনুপস্থিতির বার্তা`.slice(0, 160),
                body: rawMsgBn.slice(0, 1500),
                sendWhatsapp: Boolean(settings.whatsappEnabled && targetPhone),
                whatsappStatus:
                  settings.whatsappEnabled && targetPhone ? 'Pending' : 'None',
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
              metaBatch.set(htNotifRef, {
                eventId: htNotifId,
                recipientName: htRecipientName,
                recipientPhone: htPhone.slice(0, 40),
                studentId: stu.id,
                channel: 'WhatsApp',
                templateType: 'Daily_Evaluation',
                messageBn: messageBn.slice(0, 1000),
                messageEn: `${stu.className} ${stu.section} ${stu.studentCode} ${stu.roll} ${stu.nameEn || stu.nameBn} absent in class.`.slice(
                  0,
                  1000
                ),
                status: 'Pending',
                ownerUid: (stu.ownerUid || '').slice(0, 128),
                parentUid: (stu.parentUid || '').slice(0, 128),
                createdBy: actorUid,
                createdAt: now,
                updatedAt: now,
              });
              metaOps += 1;

              const htMsgId = `msg_htabs_${Date.now()}_${i}_${stu.id}`
                .replace(/[^a-zA-Z0-9_-]/g, '_')
                .slice(0, 120);
              metaBatch.set(doc(db, 'messages', htMsgId), {
                senderUid: actorUid,
                senderName: safeSenderName,
                senderRole: user.role,
                recipientType: 'teacher',
                recipientId: htRecipientId,
                recipientUid: htRecipientUid,
                recipientName: htRecipientName,
                recipientPhone: htPhone.slice(0, 40),
                subject: `${cleanSubject} — ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)`.slice(0, 160),
                body: messageBn.slice(0, 1500),
                sendWhatsapp: Boolean(settings.whatsappEnabled && htPhone),
                whatsappStatus: settings.whatsappEnabled && htPhone ? 'Pending' : 'None',
                read: false,
                createdAt: now,
              });
              metaOps += 1;

              if (settings.whatsappEnabled && htPhone) {
                htPendingWaDispatches.push(messageBn);
              }
            }
          }

          metaBatch.set(doc(db, 'audit_logs', `log_att_${Date.now()}`), {
            action: 'CONFIRM_CLASS_ATTENDANCE',
            module: 'attendance_events',
            targetId: `${attClass}_${attSection}_${attDate}`
              .replace(/[^a-zA-Z0-9_-]/g, '_')
              .slice(0, 128),
            summary: `Confirmed attendance for ${attClass}-${attSection} (${cleanSubject}): ${savedPresentCount} present, ${absentStudents.length} absent.`.slice(
              0,
              500
            ),
            actorUid,
            actorEmail: (user.email || '').slice(0, 200),
            actorRole: user.role,
            createdAt: now,
          });
          await metaBatch.commit();
        } catch (metaErr) {
          console.warn('Secondary alert/log write skipped:', metaErr);
        }

        const waGuardianAllowed = isWhatsappTemplateEnabled('classAbsentGuardianBn', settings);
        const anyGuardianAllowed = isAnyChannelTemplateEnabled('classAbsentGuardianBn', settings);
        const guardianPolicy = resolveMessageTypeConfig('class_absence_guardian', settings);
        const waHeadAllowed = isWhatsappTemplateEnabled('classAbsentHeadBn', settings);
        const anyHeadAllowed = isAnyChannelTemplateEnabled('classAbsentHeadBn', settings);
        const headPolicy = resolveMessageTypeConfig('class_absence_head', settings);

        if (settings.whatsappEnabled) {
          const idToken = await auth.currentUser?.getIdToken().catch(() => null);
          if (idToken) {
            if (attSendAbsentAlert && waGuardianAllowed && absentStudents.length > 0) {
              for (const stu of absentStudents) {
                const targetPhone = pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone);
                if (targetPhone) {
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
                  });
                }
              }
            }
            if (waHeadAllowed) {
              for (const htMsg of htPendingWaDispatches) {
                void fetch('/api/whatsapp/dispatch', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${idToken}`,
                  },
                  body: JSON.stringify({
                    to: htPhone,
                    message: htMsg,
                  }),
                });
              }
            }
          }
        }

        if (attSendAbsentAlert && anyGuardianAllowed && absentStudents.length > 0) {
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
            void triggerCentralNotificationAlert({
              messageType: 'class_absence_guardian',
              category: 'class_absence',
              studentId: stu.id,
              targetUid: stu.parentUid || stu.ownerUid || undefined,
              recipientName: stu.guardianName || stu.nameBn || stu.nameEn || 'Guardian',
              titleBn: `${cleanSubject} — ক্লাস অনুপস্থিতি`,
              titleEn: `${cleanSubject} — Class Absence`,
              messageBn,
              messageEn: `Your child ${stu.nameEn || stu.nameBn} is absent from ${cleanSubject} class on ${attDate}.`,
              eventId: `clsabs_${attDate}_${subjectSlug}_${stu.id}`,
              eventTime: new Date().toISOString(),
              showPopup: guardianPolicy.showPopup,
              pushEnabled: guardianPolicy.pushEnabled,
            });
          }
        }

        if (anyHeadAllowed && headAbsentAlertsToSend.length > 0) {
          for (const { stu, messageBn } of headAbsentAlertsToSend) {
            void triggerCentralNotificationAlert({
              messageType: 'class_absence_head',
              category: 'school_absence',
              studentId: stu.id,
              targetUid: htRecipientUid || undefined,
              targetRole: 'head_teacher',
              recipientName: htRecipientName,
              titleBn: `${cleanSubject} — স্কুলে প্রবেশ করে ক্লাসে অনুপস্থিত`,
              titleEn: `${cleanSubject} — Present at Gate, Absent in Class`,
              messageBn,
              eventId: `notif_htabs_${attDate}_${subjectSlug}_${stu.id}`,
              eventTime: new Date().toISOString(),
              showPopup: headPolicy.showPopup,
              pushEnabled: headPolicy.pushEnabled,
            });
          }
        }
      }

      setAttFeedback(
        lang === 'bn'
          ? `উপস্থিতি নিশ্চিত হয়েছে: উপস্থিত ${savedPresentCount} জন, অনুপস্থিত ${absentStudents.length} জন${
              attSendAbsentAlert && absentStudents.length > 0
                ? ' (অভিভাবকের কাছে বার্তা পাঠানো হয়েছে)'
                : ''
            }${
              headAbsentAlertsToSend.length > 0
                ? ' এবং স্কুলে প্রবেশ করেও ক্লাসে অনুপস্থিত থাকায় প্রধান শিক্ষককে এলার্ট পাঠানো হয়েছে।'
                : '।'
            }`
          : `Attendance confirmed: ${savedPresentCount} present, ${absentStudents.length} absent.`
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

  return (
    <div className="p-5 sm:p-6 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/60 space-y-4 no-print">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2 flex-wrap">
            <CheckSquare className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
            <span>
              {lang === 'bn'
                ? 'উপস্থিতি নিশ্চিত করোন (শ্রেণি ও বিষয়ভিত্তিক)'
                : 'Confirm Class Attendance'}
            </span>
            {hideSelectors && (
              <span className="text-xs font-mono font-normal text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 rounded">
                {attClass} - {attSection} · {attSubject || (lang === 'bn' ? 'সাধারণ' : 'General')} · {attDate}
              </span>
            )}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {lang === 'bn'
              ? 'উপস্থিত শিক্ষার্থীদের টিক মার্ক দিয়ে সংরক্ষণ করুন। অনুপস্থিত শিক্ষার্থীদের মূল্যায়ন বন্ধ থাকবে এবং অভিভাবকের কাছে বার্তা যাবে।'
              : 'Tick present students to confirm attendance. Unticked (absent) students are locked out of evaluation and receive absent alerts.'}
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="self-start sm:self-auto px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            {lang === 'bn' ? 'বন্ধ করুন' : 'Close'}
          </button>
        )}
      </div>

      {!hideSelectors && (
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
      )}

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
              <th className="py-2.5 px-3 w-12 text-center">
                {lang === 'bn' ? 'টিক' : 'Tick'}
              </th>
              <th className="py-2.5 px-3">
                {lang === 'bn' ? 'রোল ও শিক্ষার্থী' : 'Roll & Student'}
              </th>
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
                  <td
                    className="py-2.5 px-3 text-center"
                    onClick={(e) => e.stopPropagation()}
                  >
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
                  <td className="py-2.5 px-3 font-mono text-slate-500">
                    {stu.studentCode}
                  </td>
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
              onStartDailyEval(
                attSubject.trim() || 'বাংলা',
                `${attClass} - ${attSection}`,
                attDate
              )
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
  );
};
