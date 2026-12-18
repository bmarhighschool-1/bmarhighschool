import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Save,
  AlertTriangle,
  Ban,
  CheckSquare,
  ClipboardCheck,
  X,
  Check,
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
} from '../../lib/notifications';
import { useT } from '../../i18n/translations';
import type {
  AttendanceEvent,
  DailyEvaluation,
  ExamMark,
  Language,
  SchoolSettings,
  StudentPrivateRecord,
  TeacherPrivateRecord,
  UserAccount,
} from '../../types/school';

interface DailyEvaluationViewProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  students: StudentPrivateRecord[];
  teachers?: TeacherPrivateRecord[];
  evaluations: DailyEvaluation[];
  examMarks?: ExamMark[];
  attendance: AttendanceEvent[];
  isOffline: boolean;
  onPendingChanged: () => void;
  initialClass?: string;
  initialSection?: string;
  initialSubject?: string;
  initialDate?: string;
  fromProfile?: boolean;
  portalToken?: string | null;
  onPortalEvalSuccess?: () => void | Promise<void>;
}

interface DraftRow {
  homeworkStatus: 'Done' | 'Incomplete' | 'NA';
  classworkStatus: 'Done' | 'Incomplete' | 'NA';
  participation: 'Good' | 'Satisfactory' | 'Needs_Improvement';
  behavior: 'Good' | 'Satisfactory' | 'Needs_Improvement';
  comment: string;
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

export const DailyEvaluationView: React.FC<DailyEvaluationViewProps> = ({
  lang,
  user,
  settings,
  students,
  teachers = [],
  evaluations,
  examMarks = [],
  attendance,
  isOffline,
  onPendingChanged,
  initialClass,
  initialSection,
  initialSubject,
  initialDate,
  fromProfile,
  portalToken,
  onPortalEvalSuccess,
}) => {
  const t = useT(lang);
  const classOptions = useMemo(
    () => getSchoolClassOptions(settings, students, [initialClass]),
    [settings, students, initialClass]
  );

  const [selectedClass, setSelectedClass] = useState(initialClass || classOptions[0] || 'Class 9');
  const [selectedSection, setSelectedSection] = useState(initialSection || 'A');
  const [subject, setSubject] = useState(initialSubject || 'বাংলা');
  const [customSubjectMode, setCustomSubjectMode] = useState(false);
  const [date, setDate] = useState(initialDate || new Date().toISOString().slice(0, 10));
  const [sendImmediateAlert, setSendImmediateAlert] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, DraftRow>>({});
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Two popup modal controls inside Daily Evaluation
  const [attendanceModalOpen, setAttendanceModalOpen] = useState(false);
  const [evaluationModalOpen, setEvaluationModalOpen] = useState(false);
  const [attDrafts, setAttDrafts] = useState<Record<string, 'Present' | 'Late' | 'Absent'>>({});
  const [attSendWhatsapp, setAttSendWhatsapp] = useState(true);
  const [attSaving, setAttSaving] = useState(false);
  const [attFeedback, setAttFeedback] = useState<string | null>(null);
  const [attError, setAttError] = useState<string | null>(null);

  const subjectOptions = useMemo(() => {
    const hasConfigured = (getConfiguredSubjectsEntry(settings, selectedClass)?.length ?? 0) > 0;
    if (hasConfigured) {
      return getSubjectsForClass(settings, selectedClass);
    }
    return getSubjectsForClass(settings, selectedClass, [
      ...teachers.map((tch) => tch.subject),
      ...evaluations.map((ev) => ev.subject),
      ...examMarks.map((m) => m.subject),
      ...attendance.map((a) => a.subject),
      initialSubject,
    ]);
  }, [settings, selectedClass, teachers, evaluations, examMarks, attendance, initialSubject]);

  useEffect(() => {
    if (customSubjectMode || subjectOptions.length === 0) return;
    if (!subjectOptions.includes(subject)) {
      setSubject(subjectOptions[0]);
    }
  }, [subjectOptions, subject, customSubjectMode]);

  useEffect(() => {
    if (initialClass) setSelectedClass(initialClass);
    if (initialSection) setSelectedSection(initialSection);
    if (initialSubject) {
      setSubject(initialSubject);
      setCustomSubjectMode(false);
    }
    if (initialDate) setDate(initialDate);
  }, [initialClass, initialSection, initialSubject, initialDate]);

  const sectionOptions = useMemo(() => {
    const secs = Array.from(
      new Set(
        students
          .filter((s) => s.status === 'Active' && s.className === selectedClass)
          .map((s) => s.section)
          .filter(Boolean)
      )
    );
    return secs.length > 0 ? secs : ['A', 'B'];
  }, [students, selectedClass]);

  const handleClassChange = (nextClass: string) => {
    setSelectedClass(nextClass);
    const secs = Array.from(
      new Set(
        students
          .filter((s) => s.status === 'Active' && s.className === nextClass)
          .map((s) => s.section)
          .filter(Boolean)
      )
    );
    if (secs.length > 0 && !secs.some((sec) => sec.toLowerCase() === selectedSection.toLowerCase())) {
      setSelectedSection(secs[0]);
    }
    const nextConfigured = getConfiguredSubjectsEntry(settings, nextClass);
    if (!customSubjectMode && nextConfigured && nextConfigured.length > 0 && !nextConfigured.includes(subject)) {
      setSubject(nextConfigured[0]);
    }
  };

  const classStudents = useMemo(
    () =>
      students
        .filter(
          (s) =>
            s.status === 'Active' &&
            s.className === selectedClass &&
            s.section.toLowerCase() === selectedSection.toLowerCase()
        )
        .sort((a, b) => {
          const na = Number(a.roll);
          const nb = Number(b.roll);
          if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
          return String(a.roll).localeCompare(String(b.roll));
        }),
    [students, selectedClass, selectedSection]
  );

  // Determine students marked absent for (date, subject) or overall on date
  const absentStudentIds = useMemo(() => {
    const absentSet = new Set<string>();
    const subjNorm = subject.trim();
    for (const stu of classStudents) {
      const dayEvents = attendance.filter((a) => a.studentId === stu.id && a.date === date);
      const subjEvents = dayEvents.filter((a) => a.subject && a.subject.trim() === subjNorm);
      if (subjEvents.length > 0) {
        const latestSubj = [...subjEvents].sort((a, b) =>
          String(a.operationId || '').localeCompare(String(b.operationId || ''))
        )[subjEvents.length - 1];
        if (latestSubj.eventType === 'Manual_Absent') {
          absentSet.add(stu.id);
        }
        continue;
      }
      const generalEvents = dayEvents.filter((a) => !a.subject);
      const hasPresent = generalEvents.some(
        (a) => a.eventType === 'Entry' || a.eventType === 'Manual_Present' || a.eventType === 'Manual_Late'
      );
      const hasAbsent = generalEvents.some((a) => a.eventType === 'Manual_Absent');
      if (hasAbsent && !hasPresent) {
        absentSet.add(stu.id);
      }
    }
    return absentSet;
  }, [classStudents, attendance, date, subject]);

  const presentStudents = useMemo(
    () => classStudents.filter((s) => !absentStudentIds.has(s.id)),
    [classStudents, absentStudentIds]
  );
  const absentStudents = useMemo(
    () => classStudents.filter((s) => absentStudentIds.has(s.id)),
    [classStudents, absentStudentIds]
  );

  const getRow = (stuId: string): DraftRow => {
    if (drafts[stuId]) return drafts[stuId];
    const existing = evaluations.find(
      (e) => e.studentId === stuId && e.date === date && e.subject === subject
    );
    if (existing) {
      return {
        homeworkStatus: existing.homeworkStatus,
        classworkStatus: existing.classworkStatus,
        participation: existing.participation,
        behavior: existing.behavior,
        comment: '',
      };
    }
    return {
      homeworkStatus: 'Done',
      classworkStatus: 'Done',
      participation: 'Good',
      behavior: 'Good',
      comment: '',
    };
  };

  const updateRow = (stuId: string, patch: Partial<DraftRow>) => {
    const current = getRow(stuId);
    setDrafts((prev) => ({
      ...prev,
      [stuId]: { ...current, ...patch },
    }));
  };

  const getInitialStudentAttStatus = (stuId: string): 'Present' | 'Late' | 'Absent' => {
    if (attDrafts[stuId]) return attDrafts[stuId];
    const subjNorm = subject.trim();
    const dayEvents = attendance.filter((a) => a.studentId === stuId && a.date === date);
    const subjEvents = dayEvents.filter((a) => a.subject && a.subject.trim() === subjNorm);
    if (subjEvents.length > 0) {
      const latest = [...subjEvents].sort((a, b) =>
        String(a.operationId || '').localeCompare(String(b.operationId || ''))
      )[subjEvents.length - 1];
      if (latest.eventType === 'Manual_Absent') return 'Absent';
      if (latest.eventType === 'Manual_Late' || latest.isLate) return 'Late';
      return 'Present';
    }
    const generalEvents = dayEvents.filter((a) => !a.subject);
    const hasAbsent = generalEvents.some((a) => a.eventType === 'Manual_Absent');
    const hasPresent = generalEvents.some(
      (a) => a.eventType === 'Entry' || a.eventType === 'Manual_Present' || a.eventType === 'Manual_Late'
    );
    if (hasAbsent && !hasPresent) return 'Absent';
    if (generalEvents.some((a) => a.eventType === 'Manual_Late' || a.isLate)) return 'Late';
    return 'Present';
  };

  const handleSaveClassAttendance = async () => {
    if (classStudents.length === 0) return;
    setAttSaving(true);
    setAttFeedback(null);
    setAttError(null);
    const cleanSubject = subject.trim() || 'বাংলা';
    const subjectSlug = toSubjectKey(cleanSubject);
    const nowIso = new Date().toISOString();

    const headTeacher = teachers.find((tch) =>
      /head|principal|প্রধান/i.test(`${tch.designationEn || ''} ${tch.designationBn || ''}`)
    );
    const htPhone = pickValidPhone(settings.headTeacherPhone, headTeacher?.phone, settings.phone) || '';
    const htRecipientId = headTeacher?.id || 'head_teacher';
    const htRecipientUid = headTeacher?.ownerUid || '';
    const htRecipientName =
      settings.headTeacherNameBn ||
      (headTeacher ? (lang === 'bn' ? headTeacher.nameBn : headTeacher.nameEn) : '') ||
      (lang === 'bn' ? 'প্রধান শিক্ষক' : 'Head Teacher');

    const resolvedRows = classStudents.map((stu) => {
      const st = getInitialStudentAttStatus(stu.id);
      const docId = `clsatt_${date}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      const eventType =
        st === 'Absent' ? 'Manual_Absent' : st === 'Late' ? 'Manual_Late' : 'Manual_Present';
      const dayEvents = attendance.filter((a) => a.studentId === stu.id && a.date === date);
      const hasQrEntered = dayEvents.some(
        (a) => a.eventType === 'Entry' || Boolean(a.qrToken && a.eventType !== 'Exit')
      );
      const hasExited = dayEvents.some((a) => a.eventType === 'Exit');
      return {
        stu,
        status: st,
        docId,
        eventType,
        qrEnteredNoExit: st === 'Absent' && hasQrEntered && !hasExited,
      };
    });

    const absentRows = resolvedRows.filter((r) => r.status === 'Absent');
    const headAlertRows = resolvedRows.filter((r) => r.qrEnteredNoExit);

    try {
      if (portalToken && !isOffline) {
        const items = resolvedRows.map(({ stu, status, docId, eventType }) => ({
          docId,
          payload: {
            studentId: stu.id,
            studentCode: stu.studentCode,
            studentName: stu.nameBn || stu.nameEn,
            className: stu.className,
            section: stu.section,
            subject: cleanSubject,
            date,
            eventType,
            status,
            isLate: status === 'Late',
            source: 'Teacher_Portal',
            timeLabel: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
            timestamp: nowIso,
            operationId: `att_${docId}_${Date.now()}`,
            ownerUid: stu.ownerUid || '',
            parentUid: stu.parentUid || '',
          },
        }));

        const absentAlerts = absentRows.map(({ stu }) => ({
          studentId: stu.id,
          recipientName: stu.guardianName || stu.nameBn || stu.nameEn,
          recipientPhone: pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '',
          recipientUid: stu.parentUid || stu.ownerUid || '',
          subject: cleanSubject,
          messageBn: formatWhatsappTemplate('classAbsentGuardianBn', settings, {
            name: stu.nameBn || stu.nameEn,
            date,
            subject: cleanSubject,
            className: stu.className,
            section: stu.section,
            roll: stu.roll,
            studentCode: stu.studentCode,
            school: settings.nameBn,
          }),
          sendWhatsapp: Boolean(
            attSendWhatsapp &&
              isWhatsappTemplateEnabled('classAbsentGuardianBn', settings) &&
              stu.guardianOptIn
          ),
        }));

        const headAlerts = headAlertRows.map(({ stu }) => ({
          docId: `msg_htabs_${date}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120),
          studentId: stu.id,
          recipientId: htRecipientId,
          recipientUid: htRecipientUid,
          recipientName: htRecipientName,
          recipientPhone: htPhone,
          subject: `${cleanSubject} — ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)`,
          messageBn: formatWhatsappTemplate('classAbsentHeadBn', settings, {
            className: stu.className,
            section: stu.section,
            studentCode: stu.studentCode,
            roll: stu.roll,
            name: stu.nameBn || stu.nameEn,
            date,
            subject: cleanSubject,
            school: settings.nameBn,
          }),
          sendWhatsapp: Boolean(isWhatsappTemplateEnabled('classAbsentHeadBn', settings) && htPhone),
        }));

        let resp = await fetch('/api/portal/teacher-attendance', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ items, absentAlerts, headAlerts }),
        });

        if (resp.status === 404) {
          resp = await fetch('/api/portal/teacher-eval', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${portalToken}`,
            },
            body: JSON.stringify({ items: [], attendanceItems: items, absentAlerts, headAlerts }),
          });
        }

        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || `Server error (${resp.status})`);
        }
        await onPortalEvalSuccess?.();
        setAttFeedback(
          lang === 'bn'
            ? `${resolvedRows.length} জন শিক্ষার্থীর উপস্থিতি নিশ্চিত করা হয়েছে (অনুপস্থিত: ${absentRows.length} জন)।`
            : `Confirmed attendance for ${resolvedRows.length} students (${absentRows.length} absent).`
        );
        return;
      }

      if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        for (const { stu, status, docId, eventType } of resolvedRows) {
          const opId = `att_${docId}_${Date.now()}`;
          await enqueueOfflineOperation({
            operationId: opId,
            type: 'attendance',
            docId,
            payload: {
              studentId: stu.id,
              studentCode: stu.studentCode,
              studentName: stu.nameBn || stu.nameEn,
              className: stu.className,
              section: stu.section,
              subject: cleanSubject,
              date,
              eventType,
              status,
              isLate: status === 'Late',
              source: 'Teacher_Portal',
              timeLabel: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
              operationId: opId,
              ownerUid: stu.ownerUid || '',
              parentUid: stu.parentUid || '',
            },
          });
        }
        onPendingChanged();
        setAttFeedback(
          lang === 'bn'
            ? 'অফলাইনে উপস্থিতি সংরক্ষিত হয়েছে; অনলাইনে আসলে সিঙ্ক হবে।'
            : 'Attendance queued offline; will sync when online.'
        );
        return;
      }

      if (!auth.currentUser) {
        throw new Error(lang === 'bn' ? 'পুনরায় লগইন করুন।' : 'Please sign in again.');
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();
      const actorUid = auth.currentUser.uid;
      const attSenderProfile = buildActorSenderProfile({ user, teachers, lang });
      const safeActorName = attSenderProfile.senderName;
      const safeActorRole = attSenderProfile.senderRole;

      resolvedRows.forEach(({ stu, docId, eventType }) => {
        batch.set(doc(db, 'attendance_events', docId), {
          studentId: stu.id,
          studentCode: (stu.studentCode || stu.id).slice(0, 40),
          studentName: (stu.nameBn || stu.nameEn || 'Student').slice(0, 160),
          className: (stu.className || selectedClass).slice(0, 40),
          section: (stu.section || selectedSection).slice(0, 40),
          subject: cleanSubject.slice(0, 100),
          date,
          eventType,
          source: 'Manual',
          timeLabel: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
          isLate: eventType === 'Manual_Late',
          recordedBy: actorUid,
          operationId: `att_${docId}_${Date.now()}`.slice(0, 128),
          ownerUid: (stu.ownerUid || '').slice(0, 128),
          parentUid: (stu.parentUid || '').slice(0, 128),
          createdAt: now,
          updatedAt: now,
        });
      });

      const waDispatches: { notifId: string; phone: string; message: string }[] = [];
      const guardianAbsentNotifIds = new Map<string, string>();
      const guardianAbsentWaOn = isWhatsappTemplateEnabled('classAbsentGuardianBn', settings);
      const guardianAbsentAnyOn = isAnyChannelTemplateEnabled('classAbsentGuardianBn', settings);
      const headAbsentNotifIds = new Map<string, string>();

      absentRows.forEach(({ stu }, i) => {
        const messageBn = formatWhatsappTemplate('classAbsentGuardianBn', settings, {
          name: stu.nameBn || stu.nameEn,
          date,
          subject: cleanSubject,
          className: stu.className,
          section: stu.section,
          roll: stu.roll,
          studentCode: stu.studentCode,
          school: settings.nameBn,
        });
        const phone = (pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '').slice(0, 40);
        const msgId = `msg_abs_${date}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
        batch.set(doc(db, 'messages', msgId), {
          senderUid: actorUid,
          senderName: safeActorName,
          senderRole: safeActorRole,
          recipientType: 'student',
          recipientId: stu.id,
          recipientUid: (stu.parentUid || stu.ownerUid || '').slice(0, 128),
          recipientName: (stu.nameBn || stu.nameEn).slice(0, 160),
          recipientPhone: phone,
          subject: `${cleanSubject} — অনুপস্থিতির বার্তা`.slice(0, 160),
          body: messageBn.slice(0, 1500),
          sendWhatsapp: Boolean(attSendWhatsapp && guardianAbsentWaOn && phone),
          whatsappStatus: attSendWhatsapp && guardianAbsentWaOn && phone ? 'Pending' : 'None',
          messengerStatus: attSendWhatsapp && guardianAbsentAnyOn && settings.messengerEnabled ? 'Pending' : 'None',
          pushStatus: attSendWhatsapp && guardianAbsentAnyOn && settings.pushEnabled ? 'Pending' : 'None',
          read: false,
          createdAt: now,
        });
        const canQueueGuardianAbsent =
          attSendWhatsapp &&
          guardianAbsentAnyOn &&
          stu.guardianOptIn &&
          ((guardianAbsentWaOn && Boolean(phone)) || settings.messengerEnabled || settings.pushEnabled);
        if (canQueueGuardianAbsent) {
          const notifId = `notif_abs_${date}_${subjectSlug}_${stu.id}_${i}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
          const qState = buildInitialQueueState(settings, {
            allowWhatsapp: guardianAbsentWaOn,
            hasPhone: Boolean(phone),
          });
          batch.set(doc(db, 'notification_queue', notifId), {
            eventId: notifId,
            recipientName: (stu.guardianName || stu.nameBn || 'Guardian').slice(0, 160),
            recipientPhone: phone,
            studentId: stu.id,
            channel: qState.channel,
            templateType: 'Absent',
            messageBn: (messageBn || `${stu.nameBn || stu.nameEn} অনুপস্থিত`).slice(0, 1000),
            messageEn: `Your child ${stu.nameEn || stu.nameBn} was absent in ${cleanSubject} on ${date}.`.slice(0, 1000),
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
          if (guardianAbsentWaOn && phone) {
            waDispatches.push({ notifId, phone, message: messageBn });
          }
        }
      });

      const headAlertWaOn = isWhatsappTemplateEnabled('classAbsentHeadBn', settings);
      const headAlertAnyOn = isAnyChannelTemplateEnabled('classAbsentHeadBn', settings);
      headAlertRows.forEach(({ stu }) => {
        const messageBn = formatWhatsappTemplate('classAbsentHeadBn', settings, {
          className: stu.className,
          section: stu.section,
          studentCode: stu.studentCode,
          roll: stu.roll,
          name: stu.nameBn || stu.nameEn,
          date,
          subject: cleanSubject,
          school: settings.nameBn,
        });
        const htMsgId = `msg_htabs_${date}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
        batch.set(doc(db, 'messages', htMsgId), {
          senderUid: actorUid,
          senderName: safeActorName,
          senderRole: safeActorRole,
          recipientType: 'teacher',
          recipientId: htRecipientId,
          recipientUid: htRecipientUid,
          recipientName: htRecipientName.slice(0, 160),
          recipientPhone: htPhone.slice(0, 40),
          subject: `${cleanSubject} — ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)`.slice(0, 160),
          body: messageBn.slice(0, 1500),
          sendWhatsapp: Boolean(headAlertWaOn && htPhone),
          whatsappStatus: headAlertWaOn && htPhone ? 'Pending' : 'None',
          messengerStatus: headAlertAnyOn && settings.messengerEnabled ? 'Pending' : 'None',
          pushStatus: headAlertAnyOn && settings.pushEnabled ? 'Pending' : 'None',
          read: false,
          createdAt: now,
        });
        if (
          headAlertAnyOn &&
          ((headAlertWaOn && Boolean(htPhone)) || settings.messengerEnabled || settings.pushEnabled)
        ) {
          const htNotifId = `notif_htabs_${date}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
          const qState = buildInitialQueueState(settings, {
            allowWhatsapp: headAlertWaOn,
            hasPhone: Boolean(htPhone),
          });
          batch.set(doc(db, 'notification_queue', htNotifId), {
            eventId: htNotifId,
            recipientName: htRecipientName.slice(0, 160),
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
          if (headAlertWaOn && htPhone) {
            waDispatches.push({ notifId: htNotifId, phone: htPhone, message: messageBn });
          }
        }
      });

      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'CONFIRM_CLASS_ATTENDANCE',
        module: 'attendance_events',
        targetId: `${selectedClass}_${selectedSection}_${date}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
        summary: `Confirmed attendance for ${resolvedRows.length} students (${absentRows.length} absent) in ${cleanSubject}`,
        actorUid,
        actorEmail: (user.email || '').slice(0, 200),
        actorRole: user.role,
        createdAt: now,
      });

      await batch.commit();

      if (waDispatches.length > 0) {
        const idToken = await auth.currentUser.getIdToken().catch(() => null);
        if (idToken) {
          for (const d of waDispatches) {
            void fetch('/api/whatsapp/dispatch', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({ to: d.phone, message: d.message }),
            })
              .then((r) => (r.ok ? r.json() : null))
              .then((resJson: { status?: 'Pending' | 'Sent' | 'Failed'; errorReason?: string } | null) => {
                if (resJson?.status) {
                  void updateDoc(doc(db, 'notification_queue', d.notifId), {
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

      if (attSendWhatsapp && guardianAbsentAnyOn && (settings.messengerEnabled || settings.pushEnabled)) {
        for (const { stu } of absentRows) {
          if (!stu.guardianOptIn) continue;
          const messageBn = formatWhatsappTemplate('classAbsentGuardianBn', settings, {
            name: stu.nameBn || stu.nameEn,
            date,
            subject: cleanSubject,
            className: stu.className,
            section: stu.section,
            roll: stu.roll,
            studentCode: stu.studentCode,
            school: settings.nameBn,
          });
          const phone = pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '';
          const notifId = guardianAbsentNotifIds.get(stu.id);
          void dispatchMultiChannelNotification({
            settings,
            targetType: 'student',
            studentId: stu.id,
            recipientName: (stu.guardianName || stu.nameBn || 'Guardian').trim(),
            recipientPhone: phone,
            titleBn: `${cleanSubject} — ক্লাশে অনুপস্থিতি`,
            messageBn,
            skipWhatsapp: true,
          }).then((mcRes) => {
            if (!notifId) return;
            const patch: Record<string, unknown> = {
              messengerStatus: mcRes.messengerStatus || (settings.messengerEnabled ? 'Failed' : 'None'),
              pushStatus: mcRes.pushStatus || (settings.pushEnabled ? 'Failed' : 'None'),
              updatedAt: serverTimestamp(),
            };
            if (!guardianAbsentWaOn || !phone) {
              patch.status =
                mcRes.messengerStatus === 'Sent' || mcRes.pushStatus === 'Sent'
                  ? 'Sent'
                  : mcRes.messengerStatus === 'Failed' || mcRes.pushStatus === 'Failed'
                    ? 'Failed'
                    : 'Pending';
            }
            void updateDoc(doc(db, 'notification_queue', notifId), patch).catch(() => {});
          });
        }
      }

      if (headAlertAnyOn && headAlertRows.length > 0 && (settings.messengerEnabled || settings.pushEnabled)) {
        for (const { stu } of headAlertRows) {
          const messageBn = formatWhatsappTemplate('classAbsentHeadBn', settings, {
            className: stu.className,
            section: stu.section,
            studentCode: stu.studentCode,
            roll: stu.roll,
            name: stu.nameBn || stu.nameEn,
            date,
            subject: cleanSubject,
            school: settings.nameBn,
          });
          const notifId = headAbsentNotifIds.get(stu.id);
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
            if (!notifId) return;
            const patch: Record<string, unknown> = {
              messengerStatus: mcRes.messengerStatus || (settings.messengerEnabled ? 'Failed' : 'None'),
              pushStatus: mcRes.pushStatus || (settings.pushEnabled ? 'Failed' : 'None'),
              updatedAt: serverTimestamp(),
            };
            if (!headAlertWaOn || !htPhone) {
              patch.status =
                mcRes.messengerStatus === 'Sent' || mcRes.pushStatus === 'Sent'
                  ? 'Sent'
                  : mcRes.messengerStatus === 'Failed' || mcRes.pushStatus === 'Failed'
                    ? 'Failed'
                    : 'Pending';
            }
            void updateDoc(doc(db, 'notification_queue', notifId), patch).catch(() => {});
          });
        }
      }

      setAttFeedback(
        lang === 'bn'
          ? `${resolvedRows.length} জন শিক্ষার্থীর উপস্থিতি সংরক্ষণ করা হয়েছে (অনুপস্থিত: ${absentRows.length} জন)।`
          : `Saved attendance for ${resolvedRows.length} students (${absentRows.length} absent).`
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setAttError(
        lang === 'bn' ? `উপস্থিতি সংরক্ষণ ব্যর্থ হয়েছে: ${detail}` : `Failed to save attendance: ${detail}`
      );
    } finally {
      setAttSaving(false);
    }
  };

  const handleBulkSave = async () => {
    const cleanSubject = subject.trim() || 'বাংলা';
    const subjectSlug = toSubjectKey(cleanSubject);

    const headTeacher = teachers.find((tch) =>
      /head|principal|প্রধান/i.test(`${tch.designationEn || ''} ${tch.designationBn || ''}`)
    );
    const htPhone = pickValidPhone(settings.headTeacherPhone, headTeacher?.phone, settings.phone) || '';
    const htRecipientId = headTeacher?.id || 'head_teacher';
    const htRecipientUid = headTeacher?.ownerUid || '';
    const htRecipientName =
      settings.headTeacherNameBn ||
      (headTeacher ? (lang === 'bn' ? headTeacher.nameBn : headTeacher.nameEn) : '') ||
      (lang === 'bn' ? 'প্রধান শিক্ষক' : 'Head Teacher');

    const headAbsentAlertsToSend = absentStudents
      .filter((stu) => {
        const dayEvents = attendance.filter((a) => a.studentId === stu.id && a.date === date);
        const hasQrEntered = dayEvents.some(
          (a) => a.eventType === 'Entry' || Boolean(a.qrToken && a.eventType !== 'Exit')
        );
        const hasExited = dayEvents.some((a) => a.eventType === 'Exit');
        return hasQrEntered && !hasExited;
      })
      .map((stu) => ({
        stu,
        messageBn: formatWhatsappTemplate('classAbsentHeadBn', settings, {
          className: stu.className,
          section: stu.section,
          studentCode: stu.studentCode,
          roll: stu.roll,
          name: stu.nameBn || stu.nameEn,
          date,
          subject: cleanSubject,
          school: settings.nameBn,
        }),
      }));

    if (presentStudents.length === 0 && headAbsentAlertsToSend.length === 0) {
      setFeedback(
        lang === 'bn'
          ? 'এই শ্রেণিতে মূল্যায়নের জন্য কোনো উপস্থিত শিক্ষার্থী নেই।'
          : 'No present students to evaluate in this class.'
      );
      return;
    }
    setSaving(true);
    setFeedback(null);
    setError(null);

    const clearCommentDrafts = () => {
      setDrafts((prev) => {
        const next: Record<string, DraftRow> = { ...prev };
        for (const stu of presentStudents) {
          const cur = next[stu.id] || getRow(stu.id);
          next[stu.id] = { ...cur, comment: '' };
        }
        return next;
      });
    };

    try {
      if (portalToken && !isOffline) {
        const items = presentStudents.map((stu) => {
          const row = getRow(stu.id);
          const existingLocal = evaluations.find(
            (ev) => ev.studentId === stu.id && ev.date === date && ev.subject === cleanSubject
          );
          const typedComment = row.comment.trim().slice(0, 400);
          const docId = `${date}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
          const operationId = `eval_${docId}_${Date.now()}`;
          return {
            docId,
            payload: {
              date,
              className: stu.className,
              section: stu.section,
              subject: cleanSubject,
              studentId: stu.id,
              studentCode: stu.studentCode,
              studentNameBn: stu.nameBn,
              studentNameEn: stu.nameEn,
              homeworkStatus: row.homeworkStatus,
              classworkStatus: row.classworkStatus,
              participation: row.participation,
              behavior: row.behavior,
              comment: typedComment || existingLocal?.comment || '',
              teacherUid: user.uid,
              teacherName: user.displayName,
              operationId,
              ownerUid: stu.ownerUid || '',
              parentUid: stu.parentUid || '',
            },
          };
        });
        const headAlerts = headAbsentAlertsToSend.map(({ stu, messageBn }) => ({
          docId: `msg_htabs_${date}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120),
          studentId: stu.id,
          recipientId: htRecipientId,
          recipientUid: htRecipientUid,
          recipientName: htRecipientName,
          recipientPhone: htPhone,
          subject: `${cleanSubject} — ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)`,
          messageBn,
          sendWhatsapp: Boolean(isWhatsappTemplateEnabled('classAbsentHeadBn', settings) && htPhone),
        }));
        const resp = await fetch('/api/portal/teacher-eval', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ items, headAlerts }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || `Server error (${resp.status})`);
        }
        clearCommentDrafts();
        await onPortalEvalSuccess?.();
        setFeedback(
          lang === 'bn'
            ? `${presentStudents.length} জন উপস্থিত শিক্ষার্থীর দৈনিক মূল্যায়ন সংরক্ষিত হয়েছে${headAlerts.length > 0 ? ' এবং প্রধান শিক্ষককে এলার্ট পাঠানো হয়েছে।' : '।'}`
            : `Saved daily evaluations for ${presentStudents.length} present students.`
        );
        return;
      }

      if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        for (const stu of presentStudents) {
          const row = getRow(stu.id);
          const existingLocal = evaluations.find(
            (ev) => ev.studentId === stu.id && ev.date === date && ev.subject === subject
          );
          const typedComment = row.comment.trim().slice(0, 400);
          const docId = `${date}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
          const operationId = `eval_${docId}_${Date.now()}`;
          await enqueueOfflineOperation({
            operationId,
            type: 'evaluation',
            docId,
            payload: {
              date,
              className: stu.className,
              section: stu.section,
              subject,
              studentId: stu.id,
              studentCode: stu.studentCode,
              studentNameBn: stu.nameBn,
              studentNameEn: stu.nameEn,
              homeworkStatus: row.homeworkStatus,
              classworkStatus: row.classworkStatus,
              participation: row.participation,
              behavior: row.behavior,
              comment: typedComment || existingLocal?.comment || '',
              teacherUid: user.uid,
              teacherName: user.displayName,
              operationId,
              ownerUid: stu.ownerUid || '',
              parentUid: stu.parentUid || '',
            },
          });
        }
        clearCommentDrafts();
        onPendingChanged();
        setFeedback(
          lang === 'bn'
            ? 'অফলাইন অবস্থায় মূল্যায়ন সংরক্ষিত হয়েছে। ইন্টারনেট ফিরলে স্বয়ংক্রিয়ভাবে সার্ভারে সিঙ্ক হবে।'
            : 'Saved to Offline Pending Queue. Will auto-sync when online.'
        );
        return;
      }

      if (!auth.currentUser) {
        throw new Error(
          lang === 'bn'
            ? 'অনুগ্রহ করে পুনরায় সাইন ইন করে আবার চেষ্টা করুন।'
            : 'Please sign in again to save evaluations.'
        );
      }

      const now = serverTimestamp();
      const actorUid = auth.currentUser.uid;
      const evalSenderProfile = buildActorSenderProfile({ user, teachers, lang });
      const safeTeacherName = evalSenderProfile.senderName;
      const safeTeacherRole = evalSenderProfile.senderRole;

      const targetRows = presentStudents.map((stu) => {
        const computedDocId = `${date}_${subjectSlug}_${stu.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
        const existingLocal = evaluations.find(
          (ev) => ev.id === computedDocId || (ev.studentId === stu.id && ev.date === date && ev.subject === cleanSubject)
        );
        const docId = existingLocal?.id || computedDocId;
        return { stu, docId, existingLocal };
      });

      const existingSnaps = await Promise.all(
        targetRows.map(({ docId }) => getDoc(doc(db, 'daily_evaluations', docId)).catch(() => null))
      );

      // Step 1: Primary daily_evaluations batch commit (chunked below 500-op Firestore limit)
      const CHUNK_SIZE = 350;
      for (let start = 0; start < targetRows.length; start += CHUNK_SIZE) {
        const evalBatch = writeBatch(db);
        const slice = targetRows.slice(start, start + CHUNK_SIZE);
        slice.forEach(({ stu, docId, existingLocal }, offset) => {
          const idx = start + offset;
          const row = getRow(stu.id);
          const evalRef = doc(db, 'daily_evaluations', docId);
          const existingSnap = existingSnaps[idx];
          const operationId = `eval_${docId}_${Date.now()}`.slice(0, 128);
          const existsAlready = Boolean(existingSnap?.exists() || existingLocal);

          if (existsAlready) {
            const existingComment = ((existingSnap?.data()?.comment as string) || existingLocal?.comment || '').slice(0, 400);
            const typedComment = row.comment.trim().slice(0, 400);
            evalBatch.update(evalRef, {
              homeworkStatus: row.homeworkStatus,
              classworkStatus: row.classworkStatus,
              participation: row.participation,
              behavior: row.behavior,
              comment: typedComment || existingComment,
              operationId,
              updatedAt: now,
            });
          } else {
            evalBatch.set(evalRef, {
              date,
              className: (stu.className || selectedClass || 'Class 9').slice(0, 40),
              section: (stu.section || selectedSection || 'A').slice(0, 40),
              subject: cleanSubject.slice(0, 100),
              studentId: stu.id,
              studentCode: (stu.studentCode || stu.id).slice(0, 40),
              studentNameBn: (stu.nameBn || stu.nameEn || 'Student').slice(0, 160),
              studentNameEn: (stu.nameEn || stu.nameBn || 'Student').slice(0, 160),
              homeworkStatus: row.homeworkStatus,
              classworkStatus: row.classworkStatus,
              participation: row.participation,
              behavior: row.behavior,
              comment: row.comment.trim().slice(0, 400),
              teacherUid: actorUid,
              teacherName: safeTeacherName,
              operationId,
              ownerUid: (stu.ownerUid || '').slice(0, 128),
              parentUid: (stu.parentUid || '').slice(0, 128),
              createdAt: now,
              updatedAt: now,
            });
          }
        });
        await evalBatch.commit();
      }

      // Step 2: Best-effort notifications, messages, and audit log (never rolls back saved evaluations)
      const htPendingWaDispatches: { notifId: string; messageBn: string }[] = [];
      const hwNotifIdMap = new Map<string, string>();
      const htEvalNotifIdMap = new Map<string, string>();
      const hwWaEnabled = isWhatsappTemplateEnabled('homeworkIncompleteBn', settings);
      const hwAnyEnabled = isAnyChannelTemplateEnabled('homeworkIncompleteBn', settings);
      const headAlertWaEnabled = isWhatsappTemplateEnabled('classAbsentHeadBn', settings);
      const headAlertAnyEnabled = isAnyChannelTemplateEnabled('classAbsentHeadBn', settings);

      try {
        const metaBatch = writeBatch(db);
        let metaOps = 0;

        if (sendImmediateAlert && hwAnyEnabled) {
          for (const { stu, docId } of targetRows) {
            if (metaOps >= 350) break;
            const row = getRow(stu.id);
            if (!stu.guardianOptIn || row.homeworkStatus !== 'Incomplete') continue;
            const targetPhone = (pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '').slice(0, 40);
            if (!(hwWaEnabled && targetPhone) && !settings.messengerEnabled && !settings.pushEnabled) continue;

            const eventId = `notif_hw_${docId}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
            hwNotifIdMap.set(stu.id, eventId);
            const notifRef = doc(db, 'notification_queue', eventId);
            const notifSnap = await getDoc(notifRef).catch(() => null);
            if (!notifSnap || !notifSnap.exists()) {
              const qState = buildInitialQueueState(settings, {
                allowWhatsapp: hwWaEnabled,
                hasPhone: Boolean(targetPhone),
              });
              const messageBn = (
                formatWhatsappTemplate('homeworkIncompleteBn', settings, {
                  name: stu.nameBn || stu.nameEn,
                  date,
                  subject: cleanSubject,
                  teacher: safeTeacherName,
                  className: stu.className,
                  section: stu.section,
                  roll: stu.roll,
                  studentCode: stu.studentCode,
                  school: settings.nameBn,
                }) || `${stu.nameBn || stu.nameEn} (${date}) ${cleanSubject} বিষয়ের বাড়ির কাজ অসম্পন্ন।`
              ).slice(0, 1000);
              const messageEn = `Your child ${stu.nameEn || stu.nameBn || 'Student'} did not complete ${cleanSubject} homework on ${date}. Teacher: ${safeTeacherName}.`.slice(0, 1000);
              metaBatch.set(notifRef, {
                eventId,
                recipientName: (stu.guardianName || stu.nameBn || 'Guardian').trim().slice(0, 160) || 'Guardian',
                recipientPhone: targetPhone,
                studentId: stu.id,
                channel: qState.channel,
                templateType: 'Daily_Evaluation',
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
              metaOps += 1;
            }
          }
        }

        for (let i = 0; i < headAbsentAlertsToSend.length; i += 1) {
          if (metaOps >= 380) break;
          const { stu, messageBn } = headAbsentAlertsToSend[i];
          if (
            headAlertAnyEnabled &&
            ((headAlertWaEnabled && Boolean(htPhone)) || settings.messengerEnabled || settings.pushEnabled)
          ) {
            const htNotifId = `notif_htabs_${date}_${subjectSlug}_${stu.id}`
              .replace(/[^a-zA-Z0-9_-]/g, '_')
              .slice(0, 120);
            htEvalNotifIdMap.set(stu.id, htNotifId);
            const htNotifRef = doc(db, 'notification_queue', htNotifId);
            const htNotifSnap = await getDoc(htNotifRef).catch(() => null);
            if (!htNotifSnap || !htNotifSnap.exists()) {
              const qState = buildInitialQueueState(settings, {
                allowWhatsapp: headAlertWaEnabled,
                hasPhone: Boolean(htPhone),
              });
              metaBatch.set(htNotifRef, {
                eventId: htNotifId,
                recipientName: htRecipientName.trim().slice(0, 160) || 'Head Teacher',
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
              metaOps += 1;
              if (headAlertWaEnabled && htPhone) {
                htPendingWaDispatches.push({ notifId: htNotifId, messageBn });
              }
            }
          }

          const htMsgId = `msg_htabs_${Date.now()}_${i}_${stu.id}`
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 120);
          metaBatch.set(doc(db, 'messages', htMsgId), {
            senderUid: actorUid,
            senderName: safeTeacherName,
            senderRole: safeTeacherRole,
            recipientType: 'teacher',
            recipientId: htRecipientId,
            recipientUid: htRecipientUid,
            recipientName: htRecipientName.trim().slice(0, 160) || 'Head Teacher',
            recipientPhone: htPhone.slice(0, 40),
            subject: `${cleanSubject} — ক্লাশে অনুপস্থিত (প্রধান শিক্ষক এলার্ট)`.slice(0, 160),
            body: messageBn.slice(0, 1500),
            sendWhatsapp: Boolean(headAlertWaEnabled && htPhone),
            whatsappStatus: headAlertWaEnabled && htPhone ? 'Pending' : 'None',
            messengerStatus: headAlertAnyEnabled && settings.messengerEnabled ? 'Pending' : 'None',
            pushStatus: headAlertAnyEnabled && settings.pushEnabled ? 'Pending' : 'None',
            read: false,
            createdAt: now,
          });
          metaOps += 1;
        }

        metaBatch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
          action: 'SUBMIT_DAILY_EVALUATION',
          module: 'daily_evaluations',
          targetId: `${selectedClass}_${selectedSection}_${date}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
          summary: `Saved ${presentStudents.length} evaluations for ${selectedClass}-${selectedSection} (${cleanSubject})`.slice(0, 500),
          actorUid,
          actorEmail: (user.email || '').slice(0, 200),
          actorRole: user.role,
          createdAt: now,
        });

        await metaBatch.commit();
      } catch (metaErr) {
        console.warn('Secondary evaluation alert/log write skipped:', metaErr);
      }

      if (hwWaEnabled || (headAlertWaEnabled && htPendingWaDispatches.length > 0)) {
        const idToken = await auth.currentUser?.getIdToken().catch(() => null);
        if (idToken) {
          if (sendImmediateAlert && hwWaEnabled) {
            for (const stu of presentStudents) {
              const row = getRow(stu.id);
              const targetPhone = pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone);
              if (stu.guardianOptIn && row.homeworkStatus === 'Incomplete' && targetPhone) {
                const messageBn = formatWhatsappTemplate('homeworkIncompleteBn', settings, {
                  name: stu.nameBn || stu.nameEn,
                  date,
                  subject: cleanSubject,
                  teacher: safeTeacherName,
                  className: stu.className,
                  section: stu.section,
                  roll: stu.roll,
                  studentCode: stu.studentCode,
                  school: settings.nameBn,
                });
                const nId = hwNotifIdMap.get(stu.id);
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
          if (headAlertWaEnabled && htPhone) {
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
      }

      if (sendImmediateAlert && hwAnyEnabled && (settings.messengerEnabled || settings.pushEnabled)) {
        for (const stu of presentStudents) {
          const row = getRow(stu.id);
          if (stu.guardianOptIn && row.homeworkStatus === 'Incomplete') {
            const messageBn = formatWhatsappTemplate('homeworkIncompleteBn', settings, {
              name: stu.nameBn || stu.nameEn,
              date,
              subject: cleanSubject,
              teacher: safeTeacherName,
              className: stu.className,
              section: stu.section,
              roll: stu.roll,
              studentCode: stu.studentCode,
              school: settings.nameBn,
            });
            const targetPhone = pickValidPhone(stu.guardianWhatsapp, stu.guardianPhone) || '';
            const nId = hwNotifIdMap.get(stu.id);
            void dispatchMultiChannelNotification({
              settings,
              targetType: 'student',
              studentId: stu.id,
              recipientName: stu.guardianName || stu.nameBn,
              recipientPhone: targetPhone,
              titleBn: `${cleanSubject} — বাড়ির কাজ অসম্পন্ন`,
              messageBn,
              skipWhatsapp: true,
            }).then((mcRes) => {
              if (!nId) return;
              const patch: Record<string, unknown> = {
                messengerStatus: mcRes.messengerStatus || (settings.messengerEnabled ? 'Failed' : 'None'),
                pushStatus: mcRes.pushStatus || (settings.pushEnabled ? 'Failed' : 'None'),
                updatedAt: serverTimestamp(),
              };
              if (!hwWaEnabled || !targetPhone) {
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

      if (headAlertAnyEnabled && headAbsentAlertsToSend.length > 0 && (settings.messengerEnabled || settings.pushEnabled)) {
        for (const { stu, messageBn } of headAbsentAlertsToSend) {
          const nId = htEvalNotifIdMap.get(stu.id);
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
            if (!headAlertWaEnabled || !htPhone) {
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

      clearCommentDrafts();
      setFeedback(
        lang === 'bn'
          ? `${presentStudents.length} জন উপস্থিত শিক্ষার্থীর দৈনিক মূল্যায়ন সংরক্ষিত হয়েছে${
              htPendingWaDispatches.length > 0 || headAbsentAlertsToSend.length > 0
                ? ' এবং স্কুলে প্রবেশ করেও ক্লাসে অনুপস্থিত শিক্ষার্থীদের বিষয়ে প্রধান শিক্ষককে বার্তা পাঠানো হয়েছে।'
                : '।'
            }`
          : `Saved daily evaluations for ${presentStudents.length} present students.`
      );
    } catch (err) {
      console.error('Failed to save daily evaluations:', err);
      const detail = err instanceof Error ? err.message : String(err);
      setError(
        lang === 'bn'
          ? `মূল্যায়ন সংরক্ষণ ব্যর্থ হয়েছে: ${detail}`
          : `Failed to save evaluations: ${detail}`
      );
    } finally {
      setSaving(false);
    }
  };

  const classSelectorBar = (
    <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
      <div>
        <label className="block mb-1 font-medium text-slate-500">
          {lang === 'bn' ? 'শ্রেণি (সকল শ্রেণি)' : 'Class (All Classes)'}
        </label>
        <select
          value={selectedClass}
          onChange={(e) => handleClassChange(e.target.value)}
          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
        >
          {classOptions.map((c) => (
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
          list="daily-eval-section-options"
          value={selectedSection}
          onChange={(e) => setSelectedSection(e.target.value)}
          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
        />
        <datalist id="daily-eval-section-options">
          {sectionOptions.map((sec) => (
            <option key={sec} value={sec} />
          ))}
        </datalist>
      </div>

      <div>
        <label className="block mb-1 font-medium text-slate-500">
          {lang === 'bn' ? 'বিষয়' : 'Subject'}
        </label>
        {!customSubjectMode ? (
          <select
            value={subject}
            onChange={(e) => {
              if (e.target.value === '__custom__') {
                setCustomSubjectMode(true);
                setSubject('');
              } else {
                setSubject(e.target.value);
              }
            }}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
          >
            {subjectOptions.map((subj) => (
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
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={lang === 'bn' ? 'বিষয়ের নাম লিখুন...' : 'Enter subject...'}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <button
              type="button"
              onClick={() => {
                setCustomSubjectMode(false);
                if (!subject.trim()) setSubject(subjectOptions[0] || 'বাংলা');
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
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
        />
      </div>
    </div>
  );

  const savedEvalCountForClass = presentStudents.filter((stu) =>
    evaluations.some((ev) => ev.studentId === stu.id && ev.date === date && ev.subject === subject)
  ).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
            {t('dailyEval')}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {lang === 'bn'
              ? 'উপস্থিতি নিশ্চিতকরণ এবং শ্রেণি ও বিষয়ভিত্তিক দৈনিক মূল্যায়ন — নিচের যেকোনো বাটনে ক্লিক করে পপআপে কাজ সম্পন্ন করুন।'
              : 'Confirm class attendance and record daily subject evaluations using the popup actions below.'}
          </p>
        </div>
      </div>

      {/* Primary Action Buttons (Open in Dedicated Popup Modals) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <button
          type="button"
          onClick={() => {
            setAttFeedback(null);
            setAttError(null);
            setAttendanceModalOpen(true);
          }}
          className="p-5 rounded-2xl border-2 border-emerald-200 dark:border-emerald-900/70 bg-white dark:bg-slate-900 hover:border-emerald-700 dark:hover:border-emerald-500 hover:bg-emerald-50/40 dark:hover:bg-emerald-950/30 transition-all text-left flex items-center justify-between gap-4 shadow-xs"
        >
          <div className="space-y-1">
            <span className="inline-flex items-center gap-2 text-base font-bold text-emerald-900 dark:text-emerald-300">
              <CheckSquare className="w-5 h-5" />
              {lang === 'bn' ? 'উপস্থিতি নিশ্চিত করোন' : 'Confirm Attendance'}
            </span>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {lang === 'bn'
                ? 'টিক মার্ক দিয়ে শ্রেণি ও বিষয়ভিত্তিক উপস্থিতি নিশ্চিত ও অনুপস্থিত এলার্ট পাঠান (পপআপ)'
                : 'Mark tick-check class attendance and trigger absent guardian alerts'}
            </p>
          </div>
          <span className="px-3.5 py-2 rounded-lg bg-emerald-900 text-white text-xs font-semibold shrink-0">
            {lang === 'bn' ? 'খুলুন' : 'Open'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setFeedback(null);
            setError(null);
            setEvaluationModalOpen(true);
          }}
          className="p-5 rounded-2xl border-2 border-sky-200 dark:border-sky-900/70 bg-white dark:bg-slate-900 hover:border-sky-700 dark:hover:border-sky-500 hover:bg-sky-50/40 dark:hover:bg-sky-950/30 transition-all text-left flex items-center justify-between gap-4 shadow-xs"
        >
          <div className="space-y-1">
            <span className="inline-flex items-center gap-2 text-base font-bold text-sky-900 dark:text-sky-300">
              <ClipboardCheck className="w-5 h-5" />
              {lang === 'bn' ? 'দৈনিক মূল্যায়ন করোন' : 'Daily Evaluation'}
            </span>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {lang === 'bn'
                ? 'উপস্থিত শিক্ষার্থীদের বাড়ির কাজ, ক্লাসওয়ার্ক, অংশগ্রহণ ও মন্তব্য মূল্যায়ন করুন (পপআপ)'
                : 'Evaluate present students homework, classwork, participation, and notes'}
            </p>
          </div>
          <span className="px-3.5 py-2 rounded-lg bg-sky-900 text-white text-xs font-semibold shrink-0">
            {lang === 'bn' ? 'খুলুন' : 'Open'}
          </span>
        </button>
      </div>

      {/* Selector Bar & Quick Summary Overview */}
      {classSelectorBar}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-slate-500">{lang === 'bn' ? 'মোট সক্রিয় শিক্ষার্থী' : 'Total Students'}</p>
          <p className="text-xl font-bold font-mono text-slate-950 dark:text-white mt-1">
            {classStudents.length}
          </p>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-slate-500">{lang === 'bn' ? 'উপস্থিত' : 'Present'}</p>
          <p className="text-xl font-bold font-mono text-emerald-700 dark:text-emerald-400 mt-1">
            {presentStudents.length}
          </p>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-slate-500">{lang === 'bn' ? 'অনুপস্থিত' : 'Absent'}</p>
          <p className="text-xl font-bold font-mono text-rose-700 dark:text-rose-400 mt-1">
            {absentStudents.length}
          </p>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-slate-500">{lang === 'bn' ? 'মূল্যায়িত' : 'Evaluated'}</p>
          <p className="text-xl font-bold font-mono text-sky-700 dark:text-sky-400 mt-1">
            {savedEvalCountForClass}
          </p>
        </div>
      </div>

      {feedback && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
          {isOffline ? <Clock className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
          <span>{feedback}</span>
        </div>
      )}

      {attFeedback && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{attFeedback}</span>
        </div>
      )}

      {/* Popup Modal 1: Confirm Attendance (উপস্থিতি নিশ্চিত করোন) */}
      {attendanceModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="max-w-4xl w-full max-h-[92vh] flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base sm:text-lg font-bold text-slate-950 dark:text-white flex items-center gap-2">
                  <CheckSquare className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
                  <span>{lang === 'bn' ? 'উপস্থিতি নিশ্চিত করোন (শ্রেণি ও বিষয়ভিত্তিক)' : 'Confirm Class Attendance'}</span>
                </h2>
                <p className="text-xs text-slate-500">
                  {selectedClass} · {selectedSection} · {subject} · {date}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAttendanceModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
              {classSelectorBar}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={attSendWhatsapp}
                    onChange={(e) => setAttSendWhatsapp(e.target.checked)}
                  />
                  <span>
                    {lang === 'bn'
                      ? 'অনুপস্থিত থাকলে অভিভাবকের কাছে মেসেজ ও WhatsApp বার্তা পাঠান'
                      : 'Send absent notification & WhatsApp alerts to guardians'}
                  </span>
                </label>

                <button
                  type="button"
                  onClick={() => {
                    const next: Record<string, 'Present' | 'Late' | 'Absent'> = {};
                    classStudents.forEach((s) => {
                      next[s.id] = 'Present';
                    });
                    setAttDrafts(next);
                  }}
                  className="px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 font-medium hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                >
                  {lang === 'bn' ? 'সকলকে উপস্থিত মার্ক করুন' : 'Mark All Present'}
                </button>
              </div>

              {attFeedback && (
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{attFeedback}</span>
                </div>
              )}

              {attError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{attError}</span>
                </div>
              )}

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">{lang === 'bn' ? 'রোল ও শিক্ষার্থী' : 'Roll & Student'}</th>
                      <th className="py-2.5 px-4 font-medium">{lang === 'bn' ? 'উপস্থিতি (টিক মার্ক)' : 'Attendance Check'}</th>
                      <th className="py-2.5 px-4 font-medium">{lang === 'bn' ? 'QR গেট অবস্থা' : 'QR Gate Status'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {classStudents.map((stu) => {
                      const st = getInitialStudentAttStatus(stu.id);
                      const dayEvs = attendance.filter((a) => a.studentId === stu.id && a.date === date);
                      const hasQrIn = dayEvs.some((a) => a.eventType === 'Entry');
                      const hasQrOut = dayEvs.some((a) => a.eventType === 'Exit');
                      return (
                        <tr key={stu.id}>
                          <td className="py-2.5 px-4">
                            <p className="font-semibold text-slate-900 dark:text-white">
                              <span className="font-mono text-slate-500 mr-2">#{stu.roll}</span>
                              {lang === 'bn' ? stu.nameBn : stu.nameEn}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500">{stu.studentCode}</p>
                          </td>
                          <td className="py-2.5 px-4">
                            <div className="inline-flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => setAttDrafts((prev) => ({ ...prev, [stu.id]: 'Present' }))}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium border ${
                                  st === 'Present'
                                    ? 'bg-emerald-800 text-white border-emerald-800'
                                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                <Check className="w-3.5 h-3.5" />
                                {lang === 'bn' ? 'উপস্থিত' : 'Present'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setAttDrafts((prev) => ({ ...prev, [stu.id]: 'Late' }))}
                                className={`px-2.5 py-1 rounded-md font-medium border ${
                                  st === 'Late'
                                    ? 'bg-amber-600 text-white border-amber-600'
                                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {lang === 'bn' ? 'বিলম্ব' : 'Late'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setAttDrafts((prev) => ({ ...prev, [stu.id]: 'Absent' }))}
                                className={`px-2.5 py-1 rounded-md font-medium border ${
                                  st === 'Absent'
                                    ? 'bg-rose-700 text-white border-rose-700'
                                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {lang === 'bn' ? 'অনুপস্থিত' : 'Absent'}
                              </button>
                            </div>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-[11px]">
                            {hasQrOut
                              ? lang === 'bn'
                                ? 'প্রস্থান সম্পন্ন'
                                : 'Exited'
                              : hasQrIn
                                ? lang === 'bn'
                                  ? 'স্কুলে প্রবেশ করেছে'
                                  : 'Entered School'
                                : lang === 'bn'
                                  ? 'স্ক্যান নেই'
                                  : 'No Scan'}
                          </td>
                        </tr>
                      );
                    })}
                    {classStudents.length === 0 && (
                      <tr>
                        <td colSpan={3} className="py-8 text-center text-slate-500">
                          {lang === 'bn'
                            ? `${selectedClass}-${selectedSection} শ্রেণিতে কোনো শিক্ষার্থী নেই।`
                            : 'No students found.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2 bg-slate-50 dark:bg-slate-950/50">
              <button
                type="button"
                onClick={() => setAttendanceModalOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={attSaving || classStudents.length === 0}
                onClick={handleSaveClassAttendance}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                {attSaving ? '...' : lang === 'bn' ? 'উপস্থিতি সংরক্ষণ করুন' : 'Save Attendance'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Popup Modal 2: Daily Evaluation (দৈনিক মূল্যায়ন করোন) */}
      {evaluationModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="max-w-5xl w-full max-h-[92vh] flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base sm:text-lg font-bold text-slate-950 dark:text-white flex items-center gap-2">
                  <ClipboardCheck className="w-5 h-5 text-sky-700 dark:text-sky-400" />
                  <span>{lang === 'bn' ? 'দৈনিক মূল্যায়ন করোন' : 'Record Daily Evaluation'}</span>
                </h2>
                <p className="text-xs text-slate-500">
                  {selectedClass} · {selectedSection} · {subject} · {date}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEvaluationModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
              {classSelectorBar}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={sendImmediateAlert}
                    onChange={(e) => setSendImmediateAlert(e.target.checked)}
                  />
                  <span>
                    {lang === 'bn'
                      ? 'বাড়ির কাজ অসম্পন্ন থাকলে অভিভাবকের MASSEGE QUEUE-তে তাৎক্ষণিক বার্তা যোগ করুন'
                      : 'Queue immediate alert in MASSEGE QUEUE when homework is marked Incomplete'}
                  </span>
                </label>

                {classStudents.length > 0 && (
                  <div className="flex items-center gap-3 font-medium">
                    <span className="text-emerald-700 dark:text-emerald-400">
                      {lang === 'bn' ? `উপস্থিত: ${presentStudents.length} জন` : `Present: ${presentStudents.length}`}
                    </span>
                    {absentStudents.length > 0 && (
                      <span className="text-rose-700 dark:text-rose-400">
                        {lang === 'bn'
                          ? `অনুপস্থিত: ${absentStudents.length} জন (মূল্যায়ন বন্ধ)`
                          : `Absent: ${absentStudents.length} (Disabled)`}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {(fromProfile || absentStudents.length > 0) && absentStudents.length > 0 && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-900 dark:text-rose-200 flex items-center gap-2">
                  <Ban className="w-4 h-4 shrink-0" />
                  <span>
                    {lang === 'bn'
                      ? `অনুপস্থিত ${absentStudents.length} জন শিক্ষার্থীর জন্য দৈনিক মূল্যায়নের কোনো অপশন রাখা হয়নি।`
                      : `${absentStudents.length} absent students have evaluation options disabled.`}
                  </span>
                </div>
              )}

              {feedback && (
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
                  {isOffline ? <Clock className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
                  <span>{feedback}</span>
                </div>
              )}

              {error && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-3 px-4 font-medium">Roll & Student</th>
                      <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'বাড়ির কাজ' : 'Homework'}</th>
                      <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'ক্লাসওয়ার্ক' : 'Classwork'}</th>
                      <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'অংশগ্রহণ' : 'Participation'}</th>
                      <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'আচরণ' : 'Behavior'}</th>
                      <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'মন্তব্য' : 'Comment'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {classStudents.map((stu) => {
                      const isAbsent = absentStudentIds.has(stu.id);
                      if (isAbsent) {
                        return (
                          <tr key={stu.id} className="bg-rose-50/40 dark:bg-rose-950/20">
                            <td className="py-3 px-4">
                              <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-2 flex-wrap">
                                <span>
                                  <span className="font-mono text-slate-500 mr-2">#{stu.roll}</span>
                                  {lang === 'bn' ? stu.nameBn : stu.nameEn}
                                </span>
                                <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 text-[11px] font-semibold">
                                  {lang === 'bn' ? 'অনুপস্থিত' : 'Absent'}
                                </span>
                              </p>
                              <p className="font-mono text-[11px] text-slate-500">{stu.studentCode}</p>
                            </td>
                            <td colSpan={5} className="py-3 px-4 text-rose-800 dark:text-rose-300 font-medium">
                              <div className="inline-flex items-center gap-2">
                                <Ban className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  {lang === 'bn'
                                    ? 'অনুপস্থিত — মূল্যায়নের কোনো অপশন নেই'
                                    : 'Absent — Evaluation disabled'}
                                </span>
                              </div>
                            </td>
                          </tr>
                        );
                      }

                      const row = getRow(stu.id);
                      return (
                        <tr key={stu.id}>
                          <td className="py-3 px-4">
                            <p className="font-semibold text-slate-900 dark:text-white">
                              <span className="font-mono text-slate-500 mr-2">#{stu.roll}</span>
                              {lang === 'bn' ? stu.nameBn : stu.nameEn}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500">{stu.studentCode}</p>
                          </td>
                          <td className="py-3 px-4">
                            <div className="inline-flex rounded-lg p-0.5 bg-slate-100 dark:bg-slate-800">
                              <button
                                type="button"
                                onClick={() => updateRow(stu.id, { homeworkStatus: 'Done' })}
                                className={`px-2.5 py-1 rounded-md font-medium ${
                                  row.homeworkStatus === 'Done'
                                    ? 'bg-emerald-800 text-white'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {lang === 'bn' ? 'সম্পন্ন' : 'Done'}
                              </button>
                              <button
                                type="button"
                                onClick={() => updateRow(stu.id, { homeworkStatus: 'Incomplete' })}
                                className={`px-2.5 py-1 rounded-md font-medium ${
                                  row.homeworkStatus === 'Incomplete'
                                    ? 'bg-rose-700 text-white'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {lang === 'bn' ? 'অসম্পন্ন' : 'Incomplete'}
                              </button>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="inline-flex rounded-lg p-0.5 bg-slate-100 dark:bg-slate-800">
                              <button
                                type="button"
                                onClick={() => updateRow(stu.id, { classworkStatus: 'Done' })}
                                className={`px-2.5 py-1 rounded-md font-medium ${
                                  row.classworkStatus === 'Done'
                                    ? 'bg-emerald-800 text-white'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {lang === 'bn' ? 'সম্পন্ন' : 'Done'}
                              </button>
                              <button
                                type="button"
                                onClick={() => updateRow(stu.id, { classworkStatus: 'Incomplete' })}
                                className={`px-2.5 py-1 rounded-md font-medium ${
                                  row.classworkStatus === 'Incomplete'
                                    ? 'bg-rose-700 text-white'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {lang === 'bn' ? 'অসম্পন্ন' : 'Incomplete'}
                              </button>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <select
                              value={row.participation}
                              onChange={(e) =>
                                updateRow(stu.id, {
                                  participation: e.target.value as DraftRow['participation'],
                                })
                              }
                              className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                            >
                              <option value="Good">{lang === 'bn' ? 'ভালো' : 'Good'}</option>
                              <option value="Satisfactory">{lang === 'bn' ? 'সন্তোষজনক' : 'Satisfactory'}</option>
                              <option value="Needs_Improvement">{lang === 'bn' ? 'উন্নতি প্রয়োজন' : 'Needs Work'}</option>
                            </select>
                          </td>
                          <td className="py-3 px-4">
                            <select
                              value={row.behavior}
                              onChange={(e) =>
                                updateRow(stu.id, { behavior: e.target.value as DraftRow['behavior'] })
                              }
                              className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                            >
                              <option value="Good">{lang === 'bn' ? 'ভালো' : 'Good'}</option>
                              <option value="Satisfactory">{lang === 'bn' ? 'সন্তোষজনক' : 'Satisfactory'}</option>
                              <option value="Needs_Improvement">{lang === 'bn' ? 'উন্নতি প্রয়োজন' : 'Needs Work'}</option>
                            </select>
                          </td>
                          <td className="py-3 px-4">
                            <input
                              type="text"
                              value={row.comment}
                              onChange={(e) => updateRow(stu.id, { comment: e.target.value })}
                              placeholder={lang === 'bn' ? 'সংক্ষিপ্ত মন্তব্য...' : 'Short note...'}
                              className="w-40 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                            />
                          </td>
                        </tr>
                      );
                    })}
                    {classStudents.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-slate-500">
                          <div className="inline-flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 text-amber-600" />
                            <span>
                              {lang === 'bn'
                                ? `${selectedClass}-${selectedSection} শ্রেণিতে কোনো সক্রিয় শিক্ষার্থী নেই।`
                                : `No active students found in ${selectedClass}-${selectedSection}.`}
                            </span>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2 bg-slate-50 dark:bg-slate-950/50">
              <button
                type="button"
                onClick={() => setEvaluationModalOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={saving || classStudents.length === 0}
                onClick={handleBulkSave}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                {saving ? '...' : t('saveEvaluations')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
