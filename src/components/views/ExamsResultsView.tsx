import React, { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Printer,
  CheckCircle2,
  Eye,
  Edit3,
  Trash2,
  X,
  Award,
  Search,
} from 'lucide-react';
import { deleteDoc, doc, getDoc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../../lib/firebase';
import { useT } from '../../i18n/translations';
import {
  formatWhatsappTemplate,
  getConfiguredSubjectsEntry,
  getSchoolClassOptions,
  getSubjectsForClass,
  isAnyChannelTemplateEnabled,
  isWhatsappTemplateEnabled,
} from '../../lib/whatsappTemplates';
import {
  buildInitialQueueState,
  dispatchMultiChannelNotification,
} from '../../lib/notifications';
import { enqueueOperation } from '../../lib/offlineSync';
import { ExamMarksheetSection } from '../ExamMarksheetSection';
import type {
  ExamMark,
  Language,
  SchoolSettings,
  StudentPrivateRecord,
  UserAccount,
} from '../../types/school';

interface ExamsResultsViewProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  students: StudentPrivateRecord[];
  examMarks: ExamMark[];
  portalToken?: string | null;
  isOffline?: boolean;
  onPortalSyncSuccess?: () => void | Promise<void>;
  onPendingChanged?: () => void | Promise<void>;
  onLocalExamMarksChange?: React.Dispatch<React.SetStateAction<ExamMark[]>>;
}

function toBnDigits(input: string): string {
  const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return input.replace(/[0-9]/g, (d) => bn[Number(d)] ?? d);
}

function shortHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function toSafeSlug(input: string, prefix: string, maxAscii = 28): string {
  const ascii = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxAscii);
  const hash = shortHash(input.trim().toLowerCase());
  return ascii ? `${ascii}_${hash}` : `${prefix}_${hash}`;
}

function computeGrade(marks: number, full: number, pass = 33): { grade: string; gpa: number } {
  if (marks < pass) return { grade: 'F', gpa: 0.0 };
  const pct = (marks / Math.max(1, full)) * 100;
  if (pct >= 80) return { grade: 'A+', gpa: 5.0 };
  if (pct >= 70) return { grade: 'A', gpa: 4.0 };
  if (pct >= 60) return { grade: 'A-', gpa: 3.5 };
  if (pct >= 50) return { grade: 'B', gpa: 3.0 };
  if (pct >= 40) return { grade: 'C', gpa: 2.0 };
  if (pct >= 33) return { grade: 'D', gpa: 1.0 };
  return { grade: 'F', gpa: 0.0 };
}

function gpaToLetterGrade(gpa: number): string {
  if (gpa >= 5.0) return 'A+';
  if (gpa >= 4.0) return 'A';
  if (gpa >= 3.5) return 'A-';
  if (gpa >= 3.0) return 'B';
  if (gpa >= 2.0) return 'C';
  if (gpa >= 1.0) return 'D';
  return 'F';
}

const STANDARD_SUBJECTS = [
  { value: 'বাংলা', label: 'বাংলা (Bangla)' },
  { value: 'বাংলা প্রথম পত্র', label: 'বাংলা প্রথম পত্র (Bangla 1st Paper)' },
  { value: 'বাংলা দ্বিতীয় পত্র', label: 'বাংলা দ্বিতীয় পত্র (Bangla 2nd Paper)' },
  { value: 'ইংরেজি', label: 'ইংরেজি (English)' },
  { value: 'ইংরেজি প্রথম পত্র', label: 'ইংরেজি প্রথম পত্র (English 1st Paper)' },
  { value: 'ইংরেজি দ্বিতীয় পত্র', label: 'ইংরেজি দ্বিতীয় পত্র (English 2nd Paper)' },
  { value: 'গণিত', label: 'গণিত (Mathematics)' },
  { value: 'উচ্চতর গণিত', label: 'উচ্চতর গণিত (Higher Mathematics)' },
  { value: 'বিজ্ঞান', label: 'বিজ্ঞান (General Science)' },
  { value: 'পদার্থবিজ্ঞান', label: 'পদার্থবিজ্ঞান (Physics)' },
  { value: 'রসায়ন', label: 'রসায়ন (Chemistry)' },
  { value: 'জীববিজ্ঞান', label: 'জীববিজ্ঞান (Biology)' },
  { value: 'তথ্য ও যোগাযোগ প্রযুক্তি', label: 'তথ্য ও যোগাযোগ প্রযুক্তি (ICT)' },
  { value: 'বাংলাদেশ ও বিশ্বপরিচয়', label: 'বাংলাদেশ ও বিশ্বপরিচয় (BGS)' },
  { value: 'ধর্ম ও নৈতিক শিক্ষা', label: 'ধর্ম ও নৈতিক শিক্ষা (Religion & Moral)' },
  { value: 'কৃষি শিক্ষা', label: 'কৃষি শিক্ষা (Agriculture)' },
];

export const ExamsResultsView: React.FC<ExamsResultsViewProps> = ({
  lang,
  user,
  settings,
  students,
  examMarks,
  portalToken,
  isOffline = false,
  onPortalSyncSuccess,
  onPendingChanged,
  onLocalExamMarksChange,
}) => {
  const t = useT(lang);
  const yearEn = (settings.academicYear || '2026').trim();
  const yearBn = toBnDigits(yearEn);
  const effectiveOffline = isOffline || (typeof navigator !== 'undefined' && !navigator.onLine);

  const examPresets = useMemo(() => {
    const base = [
      { bn: `প্রথম সাময়িক পরীক্ষা ${yearBn}`, en: `First Terminal Examination ${yearEn}` },
      { bn: `অর্ধবার্ষিক পরীক্ষা ${yearBn}`, en: `Half-Yearly Examination ${yearEn}` },
      { bn: `দ্বিতীয় সাময়িক পরীক্ষা ${yearBn}`, en: `Second Terminal Examination ${yearEn}` },
      { bn: `বার্ষিক পরীক্ষা ${yearBn}`, en: `Annual Examination ${yearEn}` },
      { bn: `প্রাক-নির্বাচনী পরীক্ষা ${yearBn}`, en: `Pre-Test Examination ${yearEn}` },
      { bn: `নির্বাচনী (টেস্ট) পরীক্ষা ${yearBn}`, en: `Test Examination ${yearEn}` },
      { bn: `মাসিক মূল্যায়ন পরীক্ষা ${yearBn}`, en: `Monthly Assessment ${yearEn}` },
    ];
    for (const m of examMarks) {
      if (
        m.examNameBn &&
        m.examNameEn &&
        !base.some((p) => p.en === m.examNameEn || p.bn === m.examNameBn)
      ) {
        base.push({ bn: m.examNameBn, en: m.examNameEn });
      }
    }
    return base;
  }, [yearBn, yearEn, examMarks]);

  const effectiveClasses = useMemo(
    () => getSchoolClassOptions(settings, students),
    [settings, students]
  );

  const [selectedClass, setSelectedClass] = useState(effectiveClasses[0] || 'Class 9');

  const subjectOptions = useMemo(() => {
    const standardLabelMap = new Map(STANDARD_SUBJECTS.map((s) => [s.value, s.label]));
    const hasConfigured = (getConfiguredSubjectsEntry(settings, selectedClass)?.length ?? 0) > 0;
    const rawList = hasConfigured
      ? getSubjectsForClass(settings, selectedClass)
      : getSubjectsForClass(settings, selectedClass, examMarks.map((m) => m.subject));
    return rawList.map((val) => ({
      value: val,
      label: standardLabelMap.get(val) || val,
    }));
  }, [settings, selectedClass, examMarks]);

  const classStudents = students.filter((s) => s.className === selectedClass);

  const [selectedStudentId, setSelectedStudentId] = useState(
    () => students.find((s) => s.className === (effectiveClasses[0] || 'Class 9'))?.id || ''
  );

  useEffect(() => {
    if (!selectedStudentId && classStudents.length > 0) {
      setSelectedStudentId(classStudents[0].id);
    }
  }, [selectedStudentId, classStudents]);

  const [examNameBn, setExamNameBn] = useState(`বার্ষিক পরীক্ষা ${yearBn}`);
  const [examNameEn, setExamNameEn] = useState(`Annual Examination ${yearEn}`);
  const [customExamMode, setCustomExamMode] = useState(false);

  const [subject, setSubject] = useState('গণিত');
  const [customSubjectMode, setCustomSubjectMode] = useState(false);

  useEffect(() => {
    if (customSubjectMode || subjectOptions.length === 0) return;
    if (!subjectOptions.some((s) => s.value === subject)) {
      setSubject(subjectOptions[0].value);
    }
  }, [subjectOptions, subject, customSubjectMode]);

  const [marksObtained, setMarksObtained] = useState(84);
  const [fullMarks, setFullMarks] = useState(100);
  const [passMarks, setPassMarks] = useState(33);
  const [published, setPublished] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tableClassFilter, setTableClassFilter] = useState<string>('All');
  const [filterExamEn, setFilterExamEn] = useState('All');
  const [tableSearch, setTableSearch] = useState('');
  const [inspectStudentId, setInspectStudentId] = useState<string | null>(null);
  const [inspectTab, setInspectTab] = useState<'subjects' | 'marksheet'>('subjects');
  const [confirmDeleteMarkId, setConfirmDeleteMarkId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const isAdmin = user.role === 'super_admin' || user.role === 'school_admin';
  const canPublish =
    isAdmin || user.role === 'head_teacher';

  const handleClassChange = (nextClass: string) => {
    setSelectedClass(nextClass);
    setTableClassFilter(nextClass);
    const firstInClass = students.find((s) => s.className === nextClass);
    setSelectedStudentId(firstInClass?.id || '');
    const nextConfigured = getConfiguredSubjectsEntry(settings, nextClass);
    if (!customSubjectMode && nextConfigured && nextConfigured.length > 0 && !nextConfigured.includes(subject)) {
      setSubject(nextConfigured[0]);
    }
  };

  const handleExamBnSelect = (val: string) => {
    if (val === '__custom__') {
      setCustomExamMode(true);
      return;
    }
    setCustomExamMode(false);
    const match = examPresets.find((p) => p.bn === val);
    setExamNameBn(val);
    if (match) setExamNameEn(match.en);
  };

  const handleExamEnSelect = (val: string) => {
    if (val === '__custom__') {
      setCustomExamMode(true);
      return;
    }
    setCustomExamMode(false);
    const match = examPresets.find((p) => p.en === val);
    setExamNameEn(val);
    if (match) setExamNameBn(match.bn);
  };

  const handleSubjectSelect = (val: string) => {
    if (val === '__custom__') {
      setCustomSubjectMode(true);
      setSubject('');
      return;
    }
    setCustomSubjectMode(false);
    setSubject(val);
  };

  const handleSaveMark = async (e: React.FormEvent) => {
    e.preventDefault();
    const stu = students.find((s) => s.id === selectedStudentId);
    const cleanExamBn = examNameBn.trim().slice(0, 160);
    const cleanExamEn = examNameEn.trim().slice(0, 160);
    const cleanSubject = subject.trim().slice(0, 100);
    if (!stu || !cleanExamBn || !cleanExamEn || !cleanSubject) return;

    setSaving(true);
    setSavedNotice(null);
    setSaveError(null);
    try {
      const safeFull = Math.min(1000, Math.max(1, Number.isFinite(fullMarks) ? Number(fullMarks) : 100));
      const safePass = Math.min(1000, Math.max(0, Number.isFinite(passMarks) ? Number(passMarks) : 33));
      const safeObtained = Math.min(1000, Math.max(0, Number.isFinite(marksObtained) ? Number(marksObtained) : 0));
      const { grade, gpa } = computeGrade(safeObtained, safeFull, safePass);

      const examId = toSafeSlug(cleanExamEn, 'exam', 36).slice(0, 60);
      const subjSlug = toSafeSlug(cleanSubject, 'subj', 24);
      const computedDocId = `${examId}_${stu.id}_${subjSlug}`
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 120);

      const matchedLocal = examMarks.find(
        (m) =>
          m.id === computedDocId ||
          (m.studentId === stu.id &&
            m.subject.trim() === cleanSubject &&
            (m.examNameEn.trim() === cleanExamEn || m.examId === examId))
      );
      const targetDocId = matchedLocal?.id || computedDocId;

      if (!canPublish && matchedLocal?.published) {
        setSaveError(
          lang === 'bn'
            ? 'প্রকাশিত নম্বর শুধুমাত্র প্রধান শিক্ষক বা অ্যাডমিন পরিবর্তন করতে পারবেন।'
            : 'Published marks can only be modified by the Head Teacher or Admin.'
        );
        setSaving(false);
        return;
      }

      const actorUid = auth.currentUser?.uid || user.uid;
      const effectivePublished = canPublish ? published : matchedLocal?.published ?? false;
      const markRecordBase: ExamMark = {
        id: targetDocId,
        examId,
        examNameBn: cleanExamBn,
        examNameEn: cleanExamEn,
        academicYear: (settings.academicYear || '2026').trim().slice(0, 20),
        studentId: stu.id,
        studentCode: (stu.studentCode || stu.id).trim().slice(0, 40),
        studentNameBn: (stu.nameBn || stu.nameEn || 'Student').trim().slice(0, 160),
        studentNameEn: (stu.nameEn || stu.nameBn || 'Student').trim().slice(0, 160),
        className: (stu.className || 'Class 9').trim().slice(0, 40),
        section: (stu.section || 'A').trim().slice(0, 40),
        roll: String(stu.roll || '01').trim().slice(0, 20),
        subject: cleanSubject,
        marksObtained: safeObtained,
        fullMarks: safeFull,
        passMarks: safePass,
        grade,
        gpa,
        published: effectivePublished,
        ownerUid: stu.ownerUid || '',
        parentUid: stu.parentUid || '',
        recordedBy: matchedLocal?.recordedBy || actorUid,
      };

      if (effectiveOffline && !portalToken) {
        const { id: _dropId, ...markPayload } = markRecordBase;
        void _dropId;
        await enqueueOperation({
          type: 'exam_mark',
          action: matchedLocal ? 'update' : 'create',
          docId: targetDocId,
          payload: markPayload,
        });
        onLocalExamMarksChange?.((prev) => {
          const idx = prev.findIndex((m) => m.id === targetDocId);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = markRecordBase;
            return next;
          }
          return [markRecordBase, ...prev];
        });
        await onPendingChanged?.();
        setSavedNotice(
          lang === 'bn'
            ? `অফলাইন কিউতে ${stu.nameBn}-এর ${cleanSubject} নম্বর সংরক্ষিত হয়েছে।`
            : `Queued ${cleanSubject} marks offline for ${stu.nameEn}.`
        );
        return;
      }

      if (portalToken) {
        const { id: _dropId, ...payload } = markRecordBase;
        void _dropId;
        const resp = await fetch('/api/portal/exam-marks', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ items: [{ docId: targetDocId, payload }] }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Failed to save exam mark.');
        }
        await onPortalSyncSuccess?.();
        if (effectivePublished && stu.guardianOptIn && isAnyChannelTemplateEnabled('examResultBn', settings)) {
          const msgBn = formatWhatsappTemplate('examResultBn', settings, {
            name: stu.nameBn || stu.nameEn,
            className: stu.className,
            examName: cleanExamBn,
            subject: cleanSubject,
            marks: String(safeObtained),
            fullMarks: String(safeFull),
            grade,
            gpa: gpa.toFixed(2),
            school: settings.nameBn,
          });
          void dispatchMultiChannelNotification({
            settings,
            portalToken,
            targetType: 'student',
            studentId: stu.id,
            psid: stu.guardianMessengerId,
            recipientName: stu.guardianName || stu.nameBn,
            recipientPhone: stu.guardianWhatsapp || stu.guardianPhone,
            titleBn: 'পরীক্ষার ফলাফল প্রকাশ',
            messageBn: msgBn,
            moduleType: 'Exam Result',
            subject: `${cleanExamBn} — ${cleanSubject}`,
            studentCode: stu.studentCode,
            studentName: stu.nameBn || stu.nameEn,
            guardianName: stu.guardianName,
            sentByName: user.displayName,
            sentByRole: user.role,
          });
        }
        setSavedNotice(
          lang === 'bn'
            ? `${stu.nameBn}-এর ${cleanSubject} নম্বর সংরক্ষিত হয়েছে এবং প্রোফাইল মার্কশিটে যুক্ত হয়েছে।`
            : `Saved ${cleanSubject} marks for ${stu.nameEn}. Updated student marksheet.`
        );
        return;
      }

      const markRef = doc(db, 'exam_marks', targetDocId);
      const existingSnap = await getDoc(markRef).catch(() => null);

      const batch = writeBatch(db);
      const now = serverTimestamp();

      if (existingSnap && existingSnap.exists()) {
        const existingData = existingSnap.data() as ExamMark;
        if (!canPublish && existingData.published) {
          setSaveError(
            lang === 'bn'
              ? 'প্রকাশিত নম্বর শুধুমাত্র প্রধান শিক্ষক বা অ্যাডমিন পরিবর্তন করতে পারবেন।'
              : 'Published marks can only be modified by the Head Teacher or Admin.'
          );
          setSaving(false);
          return;
        }

        if (isAdmin) {
          batch.update(markRef, {
            examNameBn: cleanExamBn,
            examNameEn: cleanExamEn,
            academicYear: (settings.academicYear || '2026').trim().slice(0, 20),
            marksObtained: safeObtained,
            fullMarks: safeFull,
            passMarks: safePass,
            grade,
            gpa,
            published,
            updatedAt: now,
          });
        } else if (user.role === 'head_teacher') {
          batch.update(markRef, {
            marksObtained: safeObtained,
            grade,
            gpa,
            published,
            updatedAt: now,
          });
        } else {
          batch.update(markRef, {
            marksObtained: safeObtained,
            grade,
            gpa,
            updatedAt: now,
          });
        }
      } else {
        const { id: _dropId, ...markPayload } = markRecordBase;
        void _dropId;
        batch.set(markRef, {
          ...markPayload,
          published: canPublish ? published : false,
          recordedBy: actorUid,
          createdAt: now,
          updatedAt: now,
        });
      }

      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: existingSnap?.exists() ? 'UPDATE_EXAM_MARK' : 'SAVE_EXAM_MARK',
        module: 'exam_marks',
        targetId: targetDocId,
        summary: `Saved ${safeObtained}/${safeFull} (${grade}) in ${cleanSubject} for ${stu.studentCode || stu.id}`.slice(0, 500),
        actorUid,
        actorEmail: (user.email || '').slice(0, 200),
        actorRole: user.role,
        createdAt: now,
      });

      const shouldNotifyExam =
        effectivePublished &&
        stu.guardianOptIn &&
        isAnyChannelTemplateEnabled('examResultBn', settings);
      const examMsgBn = shouldNotifyExam
        ? formatWhatsappTemplate('examResultBn', settings, {
            name: stu.nameBn || stu.nameEn,
            className: stu.className,
            examName: cleanExamBn,
            subject: cleanSubject,
            marks: String(safeObtained),
            fullMarks: String(safeFull),
            grade,
            gpa: gpa.toFixed(2),
            school: settings.nameBn,
          })
        : '';
      const phone = stu.guardianWhatsapp || stu.guardianPhone || '';
      const notifId = `notif_exam_${targetDocId}_${Date.now()}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      if (shouldNotifyExam && examMsgBn) {
        const initState = buildInitialQueueState(settings, {
          allowWhatsapp: isWhatsappTemplateEnabled('examResultBn', settings),
          hasPhone: Boolean(phone),
        });
        batch.set(doc(db, 'notification_queue', notifId), {
          eventId: targetDocId,
          recipientName: (stu.guardianName || stu.nameBn || 'Guardian').slice(0, 160),
          recipientPhone: phone.slice(0, 40),
          studentId: stu.id,
          channel: initState.channel,
          templateType: 'Exam_Result',
          messageBn: examMsgBn.slice(0, 1000),
          messageEn: `Exam Result: ${stu.nameEn} (${cleanExamEn} - ${cleanSubject}): ${safeObtained}/${safeFull} (${grade})`.slice(0, 1000),
          status: initState.status,
          messengerStatus: initState.messengerStatus,
          pushStatus: initState.pushStatus,
          errorReason: initState.errorReason,
          ownerUid: stu.ownerUid || '',
          parentUid: stu.parentUid || '',
          createdBy: actorUid,
          createdAt: now,
          updatedAt: now,
        });
      }

      await batch.commit();

      if (shouldNotifyExam && examMsgBn) {
        void dispatchMultiChannelNotification({
          settings,
          targetType: 'student',
          studentId: stu.id,
          psid: stu.guardianMessengerId,
          recipientName: stu.guardianName || stu.nameBn,
          recipientPhone: phone,
          titleBn: 'পরীক্ষার ফলাফল প্রকাশ',
          messageBn: examMsgBn,
          moduleType: 'Exam Result',
          subject: `${cleanExamBn} — ${cleanSubject}`,
          studentCode: stu.studentCode,
          studentName: stu.nameBn || stu.nameEn,
          guardianName: stu.guardianName,
          sentByName: user.displayName,
          sentByRole: user.role,
        }).then((mcRes) => {
          void updateDoc(doc(db, 'notification_queue', notifId), {
            ...(mcRes.whatsappStatus && mcRes.whatsappStatus !== 'None' ? { status: mcRes.whatsappStatus } : {}),
            messengerStatus: mcRes.messengerStatus || (settings.messengerEnabled ? 'Failed' : 'None'),
            pushStatus: mcRes.pushStatus || (settings.pushEnabled ? 'Failed' : 'None'),
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        });
      }

      setSavedNotice(
        lang === 'bn'
          ? `${stu.nameBn}-এর ${cleanSubject} নম্বর সংরক্ষিত হয়েছে এবং প্রোফাইল মার্কশিটে যুক্ত হয়েছে।`
          : `Saved ${cleanSubject} marks for ${stu.nameEn}. Updated student marksheet.`
      );
    } catch (err) {
      if (effectiveOffline && !portalToken) {
        const safeFull = Math.min(1000, Math.max(1, Number.isFinite(fullMarks) ? Number(fullMarks) : 100));
        const safePass = Math.min(1000, Math.max(0, Number.isFinite(passMarks) ? Number(passMarks) : 33));
        const safeObtained = Math.min(1000, Math.max(0, Number.isFinite(marksObtained) ? Number(marksObtained) : 0));
        const { grade, gpa } = computeGrade(safeObtained, safeFull, safePass);
        const examId = toSafeSlug(cleanExamEn, 'exam', 36).slice(0, 60);
        const subjSlug = toSafeSlug(cleanSubject, 'subj', 24);
        const fallbackDocId = `${examId}_${stu.id}_${subjSlug}`
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 120);
        const offlineRecord: ExamMark = {
          id: fallbackDocId,
          examId,
          examNameBn: cleanExamBn,
          examNameEn: cleanExamEn,
          academicYear: (settings.academicYear || '2026').trim().slice(0, 20),
          studentId: stu.id,
          studentCode: (stu.studentCode || stu.id).trim().slice(0, 40),
          studentNameBn: (stu.nameBn || stu.nameEn || 'Student').trim().slice(0, 160),
          studentNameEn: (stu.nameEn || stu.nameBn || 'Student').trim().slice(0, 160),
          className: (stu.className || 'Class 9').trim().slice(0, 40),
          section: (stu.section || 'A').trim().slice(0, 40),
          roll: String(stu.roll || '01').trim().slice(0, 20),
          subject: cleanSubject,
          marksObtained: safeObtained,
          fullMarks: safeFull,
          passMarks: safePass,
          grade,
          gpa,
          published: canPublish ? published : false,
          recordedBy: auth.currentUser?.uid || user.uid,
        };
        const { id: _dropId, ...payload } = offlineRecord;
        void _dropId;
        await enqueueOperation({
          type: 'exam_mark',
          action: 'create',
          docId: fallbackDocId,
          payload,
        });
        onLocalExamMarksChange?.((prev) => [offlineRecord, ...prev.filter((m) => m.id !== fallbackDocId)]);
        await onPendingChanged?.();
        setSavedNotice(
          lang === 'bn'
            ? 'অফলাইনে নম্বর কিউ করা হয়েছে; অনলাইনে আসলে সিঙ্ক হবে।'
            : 'Marks queued offline; will sync when online.'
        );
        return;
      }

      if (portalToken) {
        setSaveError(err instanceof Error ? err.message : 'Failed to save marks.');
      } else {
        handleFirestoreError(err, OperationType.WRITE, 'exam_marks');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleEditMarkFromStudent = (mark: ExamMark) => {
    setSelectedClass(mark.className);
    setSelectedStudentId(mark.studentId);
    setExamNameBn(mark.examNameBn);
    setExamNameEn(mark.examNameEn);
    const presetMatched = examPresets.some((p) => p.en === mark.examNameEn || p.bn === mark.examNameBn);
    setCustomExamMode(!presetMatched);
    setSubject(mark.subject);
    const subjMatched = subjectOptions.some((s) => s.value === mark.subject);
    setCustomSubjectMode(!subjMatched);
    setMarksObtained(mark.marksObtained);
    setFullMarks(mark.fullMarks);
    setPassMarks(mark.passMarks);
    setPublished(mark.published);
    setInspectStudentId(null);
    setSavedNotice(null);
    setSaveError(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePublishStudentDrafts = async (marksToPublish: ExamMark[]) => {
    if (!canPublish) return;
    const drafts = marksToPublish.filter((m) => !m.published);
    if (drafts.length === 0) return;
    setBusyAction(true);
    try {
      if (effectiveOffline && !portalToken) {
        const draftIds = new Set(drafts.map((d) => d.id));
        for (const d of drafts) {
          await enqueueOperation({
            type: 'exam_mark',
            action: 'update',
            docId: d.id,
            payload: {
              marksObtained: d.marksObtained,
              grade: d.grade,
              gpa: d.gpa,
              published: true,
            },
          });
        }
        onLocalExamMarksChange?.((prev) =>
          prev.map((m) => (draftIds.has(m.id) ? { ...m, published: true } : m))
        );
        await onPendingChanged?.();
        setSavedNotice(
          lang === 'bn'
            ? `অফলাইন কিউতে ${drafts.length}টি ফলাফল প্রকাশ মার্ক করা হয়েছে।`
            : `Queued ${drafts.length} mark record(s) for publish offline.`
        );
        return;
      }

      if (portalToken) {
        const resp = await fetch('/api/portal/exam-marks', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({
            items: drafts.map((m) => ({
              docId: m.id,
              payload: { ...m, published: true },
            })),
          }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Failed to publish draft marks.');
        }
        await onPortalSyncSuccess?.();
        const firstDraft = drafts[0];
        const stu = students.find((s) => s.id === firstDraft.studentId);
        if (stu && stu.guardianOptIn && isAnyChannelTemplateEnabled('examResultBn', settings)) {
          const summaryMsg = formatWhatsappTemplate('examResultBn', settings, {
            name: stu.nameBn || stu.nameEn,
            className: stu.className,
            examName: firstDraft.examNameBn,
            subject: drafts.map((d) => d.subject).slice(0, 4).join(', '),
            marks: String(drafts.reduce((acc, d) => acc + d.marksObtained, 0)),
            fullMarks: String(drafts.reduce((acc, d) => acc + d.fullMarks, 0)),
            grade: firstDraft.grade,
            gpa: (drafts.reduce((acc, d) => acc + d.gpa, 0) / drafts.length).toFixed(2),
            school: settings.nameBn,
          });
          void dispatchMultiChannelNotification({
            settings,
            portalToken,
            targetType: 'student',
            studentId: stu.id,
            psid: stu.guardianMessengerId,
            recipientName: stu.guardianName || stu.nameBn,
            recipientPhone: stu.guardianWhatsapp || stu.guardianPhone,
            titleBn: 'পরীক্ষার ফলাফল প্রকাশ',
            messageBn: summaryMsg,
            moduleType: 'Exam Result',
            subject: firstDraft.examNameBn,
            studentCode: stu.studentCode,
            studentName: stu.nameBn || stu.nameEn,
            guardianName: stu.guardianName,
            sentByName: user.displayName,
            sentByRole: user.role,
          });
        }
        setSavedNotice(
          lang === 'bn'
            ? `${drafts.length}টি ফলাফল অনুমোদন ও প্রকাশ করা হয়েছে।`
            : `Published ${drafts.length} mark record(s).`
        );
        return;
      }

      const now = serverTimestamp();
      const actorUid = auth.currentUser?.uid || user.uid;
      for (let i = 0; i < drafts.length; i += 350) {
        const chunk = drafts.slice(i, i + 350);
        const batch = writeBatch(db);
        chunk.forEach((m) => {
          batch.update(doc(db, 'exam_marks', m.id), {
            marksObtained: m.marksObtained,
            grade: m.grade,
            gpa: m.gpa,
            published: true,
            updatedAt: now,
          });
        });
        await batch.commit();
      }
      const logBatch = writeBatch(db);
      logBatch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'PUBLISH_STUDENT_MARKS',
        module: 'exam_marks',
        targetId: drafts[0].studentId,
        summary: `Published ${drafts.length} draft mark(s) for ${drafts[0].studentCode}`.slice(0, 500),
        actorUid,
        actorEmail: (user.email || '').slice(0, 200),
        actorRole: user.role,
        createdAt: now,
      });
      const stuPub = students.find((s) => s.id === drafts[0].studentId);
      const canNotifyPub = Boolean(
        stuPub && stuPub.guardianOptIn && isAnyChannelTemplateEnabled('examResultBn', settings)
      );
      const pubNotifId = `notif_exampub_${drafts[0].studentId}_${Date.now()}`
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 120);
      const pubMsgBn = canNotifyPub && stuPub
        ? formatWhatsappTemplate('examResultBn', settings, {
            name: stuPub.nameBn || stuPub.nameEn,
            className: stuPub.className,
            examName: drafts[0].examNameBn,
            subject: drafts.map((d) => d.subject).slice(0, 4).join(', '),
            marks: String(drafts.reduce((acc, d) => acc + d.marksObtained, 0)),
            fullMarks: String(drafts.reduce((acc, d) => acc + d.fullMarks, 0)),
            grade: drafts[0].grade,
            gpa: (drafts.reduce((acc, d) => acc + d.gpa, 0) / drafts.length).toFixed(2),
            school: settings.nameBn,
          })
        : '';
      if (canNotifyPub && stuPub && pubMsgBn) {
        const phone = stuPub.guardianWhatsapp || stuPub.guardianPhone || '';
        const initState = buildInitialQueueState(settings, {
          allowWhatsapp: isWhatsappTemplateEnabled('examResultBn', settings),
          hasPhone: Boolean(phone),
        });
        logBatch.set(doc(db, 'notification_queue', pubNotifId), {
          eventId: drafts[0].id,
          recipientName: (stuPub.guardianName || stuPub.nameBn || 'Guardian').slice(0, 160),
          recipientPhone: phone.slice(0, 40),
          studentId: stuPub.id,
          channel: initState.channel,
          templateType: 'Exam_Result',
          messageBn: pubMsgBn.slice(0, 1000),
          messageEn: `Published ${drafts.length} exam mark(s) for ${stuPub.nameEn}`.slice(0, 1000),
          status: initState.status,
          messengerStatus: initState.messengerStatus,
          pushStatus: initState.pushStatus,
          errorReason: initState.errorReason,
          ownerUid: stuPub.ownerUid || '',
          parentUid: stuPub.parentUid || '',
          createdBy: actorUid,
          createdAt: now,
          updatedAt: now,
        });
      }
      await logBatch.commit();
      if (canNotifyPub && stuPub && pubMsgBn) {
        void dispatchMultiChannelNotification({
          settings,
          targetType: 'student',
          studentId: stuPub.id,
          psid: stuPub.guardianMessengerId,
          recipientName: stuPub.guardianName || stuPub.nameBn,
          recipientPhone: stuPub.guardianWhatsapp || stuPub.guardianPhone,
          titleBn: 'পরীক্ষার ফলাফল প্রকাশ',
          messageBn: pubMsgBn,
          moduleType: 'Exam Result',
          subject: drafts[0].examNameBn,
          studentCode: stuPub.studentCode,
          studentName: stuPub.nameBn || stuPub.nameEn,
          guardianName: stuPub.guardianName,
          sentByName: user.displayName,
          sentByRole: user.role,
        }).then((mcRes) => {
          void updateDoc(doc(db, 'notification_queue', pubNotifId), {
            ...(mcRes.whatsappStatus && mcRes.whatsappStatus !== 'None' ? { status: mcRes.whatsappStatus } : {}),
            messengerStatus: mcRes.messengerStatus || (settings.messengerEnabled ? 'Failed' : 'None'),
            pushStatus: mcRes.pushStatus || (settings.pushEnabled ? 'Failed' : 'None'),
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        });
      }
      setSavedNotice(
        lang === 'bn'
          ? `${drafts.length}টি ফলাফল অনুমোদন ও প্রকাশ করা হয়েছে।`
          : `Published ${drafts.length} mark record(s).`
      );
    } catch (err) {
      if (portalToken) {
        setSaveError(err instanceof Error ? err.message : 'Failed to publish marks.');
      } else {
        handleFirestoreError(err, OperationType.UPDATE, 'exam_marks');
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteMark = async (mark: ExamMark) => {
    if (!isAdmin) return;
    setBusyAction(true);
    try {
      if (effectiveOffline && !portalToken) {
        await enqueueOperation({
          type: 'exam_mark',
          action: 'delete',
          docId: mark.id,
          payload: { subject: mark.subject, studentCode: mark.studentCode },
        });
        onLocalExamMarksChange?.((prev) => prev.filter((m) => m.id !== mark.id));
        setConfirmDeleteMarkId(null);
        await onPendingChanged?.();
        setSavedNotice(
          lang === 'bn'
            ? `অফলাইনে ${mark.subject}-এর নম্বর ডিলিট কিউ করা হয়েছে।`
            : `Queued ${mark.subject} mark deletion offline.`
        );
        return;
      }

      if (portalToken) {
        const resp = await fetch('/api/portal/exam-marks', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ deleteIds: [mark.id] }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Failed to delete mark entry.');
        }
        await onPortalSyncSuccess?.();
        setConfirmDeleteMarkId(null);
        setSavedNotice(
          lang === 'bn'
            ? `${mark.subject}-এর নম্বর মুছে ফেলা হয়েছে।`
            : `Deleted ${mark.subject} mark entry.`
        );
        return;
      }

      await deleteDoc(doc(db, 'exam_marks', mark.id));
      const actorUid = auth.currentUser?.uid || user.uid;
      const batch = writeBatch(db);
      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'DELETE_EXAM_MARK',
        module: 'exam_marks',
        targetId: mark.id,
        summary: `Deleted mark (${mark.subject}: ${mark.marksObtained}/${mark.fullMarks}) for ${mark.studentCode}`.slice(
          0,
          500
        ),
        actorUid,
        actorEmail: (user.email || '').slice(0, 200),
        actorRole: user.role,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      setConfirmDeleteMarkId(null);
      setSavedNotice(
        lang === 'bn'
          ? `${mark.subject}-এর নম্বর মুছে ফেলা হয়েছে।`
          : `Deleted ${mark.subject} mark entry.`
      );
    } catch (err) {
      if (portalToken) {
        setSaveError(err instanceof Error ? err.message : 'Failed to delete mark.');
      } else {
        handleFirestoreError(err, OperationType.DELETE, `exam_marks/${mark.id}`);
      }
    } finally {
      setBusyAction(false);
    }
  };

  const distinctSavedExams = Array.from(new Set(examMarks.map((m) => m.examNameEn).filter(Boolean)));
  const allResultClasses = Array.from(
    new Set([
      ...effectiveClasses,
      ...examMarks.map((m) => m.className).filter(Boolean),
    ])
  );

  interface ConsolidatedStudentResult {
    studentId: string;
    studentCode: string;
    studentNameBn: string;
    studentNameEn: string;
    className: string;
    section: string;
    roll: string;
    studentRecord?: StudentPrivateRecord;
    marks: ExamMark[];
    examLabels: string[];
    totalObtained: number;
    totalFull: number;
    pct: number;
    hasFail: boolean;
    overallGpa: number;
    overallGrade: string;
    publishedCount: number;
    draftCount: number;
  }

  const consolidatedStudentResults = useMemo<ConsolidatedStudentResult[]>(() => {
    const classFilteredMarks = examMarks.filter((m) => {
      if (tableClassFilter !== 'All' && m.className !== tableClassFilter) return false;
      if (filterExamEn !== 'All' && m.examNameEn !== filterExamEn) return false;
      return true;
    });

    const map = new Map<string, ConsolidatedStudentResult>();

    const seedStudents =
      tableClassFilter === 'All'
        ? students
        : students.filter((s) => s.className === tableClassFilter);

    for (const stu of seedStudents) {
      map.set(stu.id, {
        studentId: stu.id,
        studentCode: stu.studentCode,
        studentNameBn: stu.nameBn,
        studentNameEn: stu.nameEn,
        className: stu.className,
        section: stu.section,
        roll: stu.roll,
        studentRecord: stu,
        marks: [],
        examLabels: [],
        totalObtained: 0,
        totalFull: 0,
        pct: 0,
        hasFail: false,
        overallGpa: 0,
        overallGrade: '-',
        publishedCount: 0,
        draftCount: 0,
      });
    }

    for (const m of classFilteredMarks) {
      let bucket = map.get(m.studentId);
      if (!bucket) {
        const matchedStu = students.find((s) => s.id === m.studentId);
        bucket = {
          studentId: m.studentId,
          studentCode: m.studentCode,
          studentNameBn: m.studentNameBn,
          studentNameEn: m.studentNameEn,
          className: m.className,
          section: m.section,
          roll: m.roll,
          studentRecord: matchedStu,
          marks: [],
          examLabels: [],
          totalObtained: 0,
          totalFull: 0,
          pct: 0,
          hasFail: false,
          overallGpa: 0,
          overallGrade: '-',
          publishedCount: 0,
          draftCount: 0,
        };
        map.set(m.studentId, bucket);
      }
      bucket.marks.push(m);
    }

    const q = tableSearch.trim().toLowerCase();
    const list: ConsolidatedStudentResult[] = [];

    for (const entry of map.values()) {
      if (tableClassFilter === 'All' && entry.marks.length === 0 && !q) {
        continue;
      }

      if (q) {
        const matchesQuery =
          entry.studentNameBn.toLowerCase().includes(q) ||
          entry.studentNameEn.toLowerCase().includes(q) ||
          entry.studentCode.toLowerCase().includes(q) ||
          entry.roll.toLowerCase().includes(q);
        if (!matchesQuery) continue;
      }

      const examSet = new Set<string>();
      let obt = 0;
      let full = 0;
      let gpaSum = 0;
      let fail = false;
      let pubCount = 0;
      let drfCount = 0;

      for (const m of entry.marks) {
        examSet.add(lang === 'bn' ? m.examNameBn || m.examNameEn : m.examNameEn || m.examNameBn);
        obt += Number(m.marksObtained || 0);
        full += Number(m.fullMarks || 0);
        gpaSum += Number(m.gpa || 0);
        if (Number(m.marksObtained) < Number(m.passMarks) || m.grade === 'F') {
          fail = true;
        }
        if (m.published) pubCount += 1;
        else drfCount += 1;
      }

      const pct = full > 0 ? (obt / full) * 100 : 0;
      const gpa = entry.marks.length === 0 || fail ? 0 : gpaSum / entry.marks.length;
      const grade = entry.marks.length === 0 ? '-' : fail ? 'F' : gpaToLetterGrade(gpa);

      list.push({
        ...entry,
        examLabels: Array.from(examSet),
        totalObtained: obt,
        totalFull: full,
        pct,
        hasFail: fail,
        overallGpa: gpa,
        overallGrade: grade,
        publishedCount: pubCount,
        draftCount: drfCount,
      });
    }

    list.sort((a, b) => {
      const clsCmp = a.className.localeCompare(b.className);
      if (clsCmp !== 0) return clsCmp;
      return a.roll.localeCompare(b.roll, undefined, { numeric: true });
    });

    return list;
  }, [examMarks, students, tableClassFilter, filterExamEn, tableSearch, lang]);

  const classWithMarks = consolidatedStudentResults.filter((r) => r.marks.length > 0);
  const classPassedCount = classWithMarks.filter((r) => !r.hasFail).length;
  const classFailedCount = classWithMarks.filter((r) => r.hasFail).length;
  const classAvgPct =
    classWithMarks.length > 0
      ? classWithMarks.reduce((s, r) => s + r.pct, 0) / classWithMarks.length
      : 0;

  const inspectedStudentRow = inspectStudentId
    ? consolidatedStudentResults.find((r) => r.studentId === inspectStudentId) || null
    : null;

  const inspectedAllStudentMarks = useMemo(() => {
    if (!inspectStudentId) return [];
    return examMarks.filter((m) => m.studentId === inspectStudentId);
  }, [examMarks, inspectStudentId]);

  const selectedBnDropdown = customExamMode
    ? '__custom__'
    : examPresets.some((p) => p.bn === examNameBn)
      ? examNameBn
      : '__custom__';

  const selectedEnDropdown = customExamMode
    ? '__custom__'
    : examPresets.some((p) => p.en === examNameEn)
      ? examNameEn
      : '__custom__';

  const selectedSubjectDropdown = customSubjectMode
    ? '__custom__'
    : subjectOptions.some((s) => s.value === subject)
      ? subject
      : '__custom__';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 no-print">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
            {t('exams')}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {lang === 'bn'
              ? 'পরীক্ষা ও বিষয়ভিত্তিক নম্বর এন্ট্রি, স্বয়ংক্রিয় GPA/গ্রেড নির্ণয় এবং শিক্ষার্থী প্রোফাইলে পরীক্ষাভিত্তিক মার্কশিট'
              : 'Subject-wise marks entry with exam dropdowns, automatic GPA & grade, and exam-wise student marksheets.'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium"
        >
          <Printer className="w-4 h-4" />
          {t('print')}
        </button>
      </div>

      {/* Marks Entry Form */}
      <form
        onSubmit={handleSaveMark}
        className="p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 text-xs no-print"
      >
        <h2 className="text-sm font-semibold text-slate-950 dark:text-white">
          {lang === 'bn' ? 'নম্বর এন্ট্রি ফর্ম' : 'Subject Marks Entry'}
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block mb-1 font-medium">
              {lang === 'bn' ? '১. শ্রেণি (Class)' : '1. Class'}
            </label>
            <select
              required
              value={selectedClass}
              onChange={(e) => handleClassChange(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {effectiveClasses.map((cls) => (
                <option key={cls} value={cls}>
                  {cls}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block mb-1 font-medium">
              {lang === 'bn' ? '২. বিষয় (Subject)' : '2. Subject'}
            </label>
            <select
              required={!customSubjectMode}
              value={selectedSubjectDropdown}
              onChange={(e) => handleSubjectSelect(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {subjectOptions.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
              <option value="__custom__">
                {lang === 'bn' ? '+ অন্যান্য বিষয় লিখুন...' : '+ Other Subject...'}
              </option>
            </select>
            {selectedSubjectDropdown === '__custom__' && (
              <input
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={lang === 'bn' ? 'বিষয়ের নাম লিখুন...' : 'Enter subject name...'}
                className="mt-2 w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            )}
          </div>

          <div>
            <label className="block mb-1 font-medium">
              {lang === 'bn' ? '৩. শিক্ষার্থী (Student)' : '3. Student'}
            </label>
            <select
              required
              value={selectedStudentId}
              onChange={(e) => setSelectedStudentId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="">
                {lang === 'bn' ? '-- শিক্ষার্থী নির্বাচন করুন --' : '-- Select Student --'}
              </option>
              {classStudents.map((s) => (
                <option key={s.id} value={s.id}>
                  Roll {s.roll} — {lang === 'bn' ? s.nameBn : s.nameEn} ({s.studentCode})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block mb-1 font-medium">Exam Name (BN)</label>
            <select
              required={!customExamMode}
              value={selectedBnDropdown}
              onChange={(e) => handleExamBnSelect(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {examPresets.map((p) => (
                <option key={p.bn} value={p.bn}>
                  {p.bn}
                </option>
              ))}
              <option value="__custom__">
                {lang === 'bn' ? '+ নতুন পরীক্ষার নাম লিখুন...' : '+ Custom Exam Name...'}
              </option>
            </select>
            {selectedBnDropdown === '__custom__' && (
              <input
                required
                value={examNameBn}
                onChange={(e) => setExamNameBn(e.target.value)}
                placeholder="পরীক্ষার নাম (বাংলা)"
                className="mt-2 w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            )}
          </div>

          <div>
            <label className="block mb-1 font-medium">Exam Name (EN)</label>
            <select
              required={!customExamMode}
              value={selectedEnDropdown}
              onChange={(e) => handleExamEnSelect(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {examPresets.map((p) => (
                <option key={p.en} value={p.en}>
                  {p.en}
                </option>
              ))}
              <option value="__custom__">
                {lang === 'bn' ? '+ Custom English Name...' : '+ Custom Exam Name...'}
              </option>
            </select>
            {selectedEnDropdown === '__custom__' && (
              <input
                required
                value={examNameEn}
                onChange={(e) => setExamNameEn(e.target.value)}
                placeholder="Exam Name (English)"
                className="mt-2 w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            )}
          </div>

          <div>
            <label className="block mb-1 font-medium">Marks Obtained</label>
            <input
              type="number"
              min={0}
              max={1000}
              value={marksObtained}
              onChange={(e) => setMarksObtained(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
            />
          </div>
          <div>
            <label className="block mb-1 font-medium">Full Marks</label>
            <input
              type="number"
              min={1}
              max={1000}
              value={fullMarks}
              onChange={(e) => setFullMarks(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
            />
          </div>
          <div>
            <label className="block mb-1 font-medium">Pass Marks</label>
            <input
              type="number"
              min={0}
              max={1000}
              value={passMarks}
              onChange={(e) => setPassMarks(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-between gap-4 pt-1">
            {saveError ? (
              <span className="text-rose-600 dark:text-rose-400 font-medium">{saveError}</span>
            ) : savedNotice ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
                <CheckCircle2 className="w-4 h-4" />
                {savedNotice}
              </span>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-4">
              {canPublish && (
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={published}
                    onChange={(e) => setPublished(e.target.checked)}
                  />
                  <span>{t('publishResult')}</span>
                </label>
              )}
              <button
                type="submit"
                disabled={saving || !selectedStudentId}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                {saving ? '...' : t('save')}
              </button>
            </div>
          </div>
        </div>
      </form>

      {/* Class-Wise Consolidated Saved Results Register (1 Unified Row Per Student) */}
      <div
        className={`rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden ${
          inspectedStudentRow ? 'no-print' : 'print-card'
        }`}
      >
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-3 text-xs no-print">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {lang === 'bn'
                  ? 'সংরক্ষিত ফলাফল তালিকা (শ্রেণি ও শিক্ষার্থীভিত্তিক একক হিসাব)'
                  : 'Saved Results Register (Class-Wise · One Record Per Student)'}
              </h2>
              <p className="text-[11px] text-slate-500">
                {lang === 'bn'
                  ? 'ড্রপডাউন থেকে শ্রেণি নির্বাচন করে ওই শ্রেণির সকল শিক্ষার্থীর একক সমন্বিত ফলাফল ও ভেতরের সকল বিষয়ের নম্বর দেখুন।'
                  : 'Select a class to inspect every student’s single consolidated result and drill into all subjects and marksheets.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={tableClassFilter}
                onChange={(e) => setTableClassFilter(e.target.value)}
                aria-label={lang === 'bn' ? 'শ্রেণি নির্বাচন' : 'Filter by Class'}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-medium"
              >
                <option value="All">{t('allClasses')}</option>
                {allResultClasses.map((cls) => (
                  <option key={cls} value={cls}>
                    {cls}
                  </option>
                ))}
              </select>

              <select
                value={filterExamEn}
                onChange={(e) => setFilterExamEn(e.target.value)}
                aria-label={lang === 'bn' ? 'পরীক্ষা নির্বাচন' : 'Filter by Exam'}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="All">{lang === 'bn' ? 'সকল পরীক্ষা' : 'All Exams'}</option>
                {distinctSavedExams.map((en) => (
                  <option key={en} value={en}>
                    {en}
                  </option>
                ))}
              </select>

              <div className="relative min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                  placeholder={lang === 'bn' ? 'নাম / রোল / আইডি...' : 'Name / Roll / ID...'}
                  className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] text-slate-500">
                {lang === 'bn' ? 'তালিকাভুক্ত শিক্ষার্থী' : 'Students Listed'}
              </p>
              <p className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {consolidatedStudentResults.length}{' '}
                <span className="text-[11px] font-normal text-slate-500">
                  ({classWithMarks.length} {lang === 'bn' ? 'জনের নম্বর আছে' : 'with marks'})
                </span>
              </p>
            </div>
            <div className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] text-slate-500">{lang === 'bn' ? 'উত্তীর্ণ' : 'Passed'}</p>
              <p className="text-sm font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {classPassedCount}
              </p>
            </div>
            <div className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] text-slate-500">{lang === 'bn' ? 'অকৃতকার্য' : 'Failed'}</p>
              <p className="text-sm font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
                {classFailedCount}
              </p>
            </div>
            <div className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] text-slate-500">{lang === 'bn' ? 'শ্রেণির গড় হার' : 'Class Average'}</p>
              <p className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {classAvgPct.toFixed(1)}%
              </p>
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <tr>
                <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'শিক্ষার্থী ও রোল' : 'Student & Roll'}</th>
                <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'পরীক্ষা ও বিষয়' : 'Exams & Subjects'}</th>
                <th className="py-3 px-4 font-medium text-right">{lang === 'bn' ? 'মোট নম্বর' : 'Total Marks'}</th>
                <th className="py-3 px-4 font-medium text-right">{lang === 'bn' ? 'সামগ্রিক গ্রেড / GPA' : 'Overall Grade / GPA'}</th>
                <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'অবস্থা' : 'Status'}</th>
                <th className="py-3 px-4 font-medium text-right no-print">{lang === 'bn' ? 'সকল হিসাব' : 'All Details'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {consolidatedStudentResults.map((row) => (
                <tr
                  key={row.studentId}
                  className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                >
                  <td className="py-3 px-4">
                    <p className="font-semibold text-slate-900 dark:text-white">
                      {lang === 'bn' ? row.studentNameBn : row.studentNameEn}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500">
                      {row.studentCode} · {row.className}-{row.section} · Roll {row.roll}
                    </p>
                  </td>
                  <td className="py-3 px-4">
                    {row.marks.length === 0 ? (
                      <span className="text-slate-400">
                        {lang === 'bn' ? 'নম্বর এন্ট্রি হয়নি' : 'No marks entered'}
                      </span>
                    ) : (
                      <div className="space-y-0.5">
                        <p className="font-medium text-slate-800 dark:text-slate-200">
                          {lang === 'bn'
                            ? `${row.examLabels.length}টি পরীক্ষা · ${row.marks.length}টি বিষয়`
                            : `${row.examLabels.length} exam(s) · ${row.marks.length} subject(s)`}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate max-w-[240px]">
                          {row.examLabels.join(', ')}
                        </p>
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {row.marks.length > 0 ? (
                      <div>
                        <p className="font-semibold text-slate-900 dark:text-white">
                          {row.totalObtained} / {row.totalFull}
                        </p>
                        <p className="text-[11px] text-slate-500">{row.pct.toFixed(1)}%</p>
                      </div>
                    ) : (
                      <span className="text-slate-400">-</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                    {row.marks.length > 0 ? (
                      <span
                        className={
                          row.hasFail
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-emerald-800 dark:text-emerald-400'
                        }
                      >
                        {row.overallGrade} ({row.overallGpa.toFixed(2)})
                      </span>
                    ) : (
                      <span className="text-slate-400">-</span>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    {row.marks.length === 0 ? (
                      <span className="text-slate-400">-</span>
                    ) : row.draftCount === 0 ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {lang === 'bn' ? 'প্রকাশিত' : 'Published'}
                      </span>
                    ) : row.publishedCount > 0 ? (
                      <span className="text-amber-700 dark:text-amber-400 font-medium">
                        {lang === 'bn'
                          ? `আংশিক (${row.publishedCount}/${row.marks.length})`
                          : `Partial (${row.publishedCount}/${row.marks.length})`}
                      </span>
                    ) : (
                      <span className="text-amber-700 dark:text-amber-400">
                        {lang === 'bn' ? 'খসড়া (Draft)' : 'Draft'}
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right no-print">
                    <button
                      type="button"
                      onClick={() => {
                        setInspectStudentId(row.studentId);
                        setInspectTab('subjects');
                        setConfirmDeleteMarkId(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-900 text-white text-[11px] font-medium hover:bg-emerald-800 whitespace-nowrap"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {lang === 'bn' ? 'সকল হিসাব দেখুন' : 'View All Results'}
                    </button>
                  </td>
                </tr>
              ))}
              {consolidatedStudentResults.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
                    {lang === 'bn'
                      ? tableClassFilter === 'All'
                        ? 'এখনও কোনো পরীক্ষার নম্বর এন্ট্রি হয়নি।'
                        : `${tableClassFilter} শ্রেণির কোনো শিক্ষার্থী বা ফলাফল পাওয়া যায়নি।`
                      : 'No student exam records match the selected class filter.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Consolidated Student Exam Account & Marksheet Modal */}
      {inspectedStudentRow && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 print:static print:bg-transparent print:p-0 print:block">
          <div className="max-w-4xl w-full max-h-[92vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-5 text-xs print:max-w-none print:max-h-none print:overflow-visible print:border-0 print:p-0">
            <div className="flex items-start justify-between gap-4 no-print">
              <div>
                <h2 className="text-base sm:text-lg font-bold text-slate-950 dark:text-white">
                  {lang === 'bn' ? inspectedStudentRow.studentNameBn : inspectedStudentRow.studentNameEn}
                </h2>
                <p className="font-mono text-slate-500">
                  {inspectedStudentRow.studentCode} · {inspectedStudentRow.className}-
                  {inspectedStudentRow.section} · Roll {inspectedStudentRow.roll}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectStudentId(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 no-print">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                <p className="text-[11px] text-slate-500">
                  {lang === 'bn' ? 'মোট পরীক্ষা / বিষয়' : 'Exams / Subjects'}
                </p>
                <p className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                  {inspectedStudentRow.examLabels.length} / {inspectedStudentRow.marks.length}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                <p className="text-[11px] text-slate-500">
                  {lang === 'bn' ? 'মোট প্রাপ্ত নম্বর' : 'Total Obtained'}
                </p>
                <p className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                  {inspectedStudentRow.totalObtained} / {inspectedStudentRow.totalFull}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                <p className="text-[11px] text-slate-500">
                  {lang === 'bn' ? 'গ্রেড ও GPA' : 'Grade & GPA'}
                </p>
                <p
                  className={`text-sm font-bold font-mono ${
                    inspectedStudentRow.hasFail
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-800 dark:text-emerald-400'
                  }`}
                >
                  {inspectedStudentRow.overallGrade} ({inspectedStudentRow.overallGpa.toFixed(2)})
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                <p className="text-[11px] text-slate-500">
                  {lang === 'bn' ? 'শতকরা হার' : 'Percentage'}
                </p>
                <p className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                  {inspectedStudentRow.pct.toFixed(1)}%
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 no-print">
              <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setInspectTab('subjects')}
                  className={`px-3 py-1.5 rounded-md font-medium ${
                    inspectTab === 'subjects'
                      ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {lang === 'bn' ? 'সকল বিষয়ের নম্বর ও সম্পাদনা' : 'All Subject Marks & Edit'}
                </button>
                <button
                  type="button"
                  onClick={() => setInspectTab('marksheet')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium ${
                    inspectTab === 'marksheet'
                      ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Award className="w-3.5 h-3.5" />
                  {lang === 'bn' ? 'পরীক্ষাভিত্তিক অফিসিয়াল মার্কশিট' : 'Official Exam Marksheet'}
                </button>
              </div>

              {canPublish && inspectedStudentRow.draftCount > 0 && (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handlePublishStudentDrafts(inspectedStudentRow.marks)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {busyAction
                    ? '...'
                    : lang === 'bn'
                      ? `সকল খসড়া প্রকাশ করুন (${inspectedStudentRow.draftCount})`
                      : `Publish All Drafts (${inspectedStudentRow.draftCount})`}
                </button>
              )}
            </div>

            {inspectTab === 'subjects' ? (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-3 font-medium">{lang === 'bn' ? 'পরীক্ষা' : 'Exam'}</th>
                      <th className="py-2.5 px-3 font-medium">{lang === 'bn' ? 'বিষয়' : 'Subject'}</th>
                      <th className="py-2.5 px-3 font-medium text-right">{lang === 'bn' ? 'নম্বর' : 'Marks'}</th>
                      <th className="py-2.5 px-3 font-medium text-right">GPA / Grade</th>
                      <th className="py-2.5 px-3 font-medium">{lang === 'bn' ? 'অবস্থা' : 'Status'}</th>
                      <th className="py-2.5 px-3 font-medium text-right no-print">{lang === 'bn' ? 'কার্যক্রম' : 'Actions'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(filterExamEn === 'All' ? inspectedAllStudentMarks : inspectedStudentRow.marks).map((m) => (
                      <tr key={m.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3">{lang === 'bn' ? m.examNameBn : m.examNameEn}</td>
                        <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-white">{m.subject}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {m.marksObtained} / {m.fullMarks}{' '}
                          <span className="text-[10px] text-slate-400">(Pass {m.passMarks})</span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                          {m.grade} ({Number(m.gpa).toFixed(2)})
                        </td>
                        <td className="py-2.5 px-3">
                          {m.published ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {lang === 'bn' ? 'প্রকাশিত' : 'Published'}
                            </span>
                          ) : (
                            <span className="text-amber-700 dark:text-amber-400">
                              {lang === 'bn' ? 'খসড়া' : 'Draft'}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right no-print">
                          <div className="inline-flex items-center gap-1.5">
                            {(canPublish || !m.published) && (
                              <button
                                type="button"
                                onClick={() => handleEditMarkFromStudent(m)}
                                title={lang === 'bn' ? 'সম্পাদনা' : 'Edit'}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                <Edit3 className="w-3 h-3" />
                                {lang === 'bn' ? 'সম্পাদনা' : 'Edit'}
                              </button>
                            )}
                            {isAdmin &&
                              (confirmDeleteMarkId === m.id ? (
                                <button
                                  type="button"
                                  disabled={busyAction}
                                  onClick={() => void handleDeleteMark(m)}
                                  className="px-2 py-1 rounded bg-rose-700 text-white text-[11px] font-medium"
                                >
                                  {lang === 'bn' ? 'নিশ্চিত?' : 'Confirm?'}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteMarkId(m.id)}
                                  title={t('delete')}
                                  className="p-1.5 rounded hover:bg-rose-50 text-rose-600"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {(filterExamEn === 'All' ? inspectedAllStudentMarks : inspectedStudentRow.marks).length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-500">
                          {lang === 'bn'
                            ? 'এই শিক্ষার্থীর কোনো বিষয়ের নম্বর এখনও যুক্ত হয়নি।'
                            : 'No subject marks entered for this student yet.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <ExamMarksheetSection
                lang={lang}
                settings={settings}
                student={
                  inspectedStudentRow.studentRecord || {
                    id: inspectedStudentRow.studentId,
                    studentCode: inspectedStudentRow.studentCode,
                    admissionNo: inspectedStudentRow.studentCode,
                    nameBn: inspectedStudentRow.studentNameBn,
                    nameEn: inspectedStudentRow.studentNameEn,
                    className: inspectedStudentRow.className,
                    section: inspectedStudentRow.section,
                    roll: inspectedStudentRow.roll,
                    academicYear: settings.academicYear || '2026',
                    gender: 'Other',
                    dob: '',
                    address: '',
                    guardianName: '',
                    guardianRelation: '',
                    guardianPhone: '',
                    guardianWhatsapp: '',
                    guardianOptIn: true,
                    admissionDate: '',
                    status: 'Active',
                  }
                }
                examMarks={inspectedAllStudentMarks}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
};
