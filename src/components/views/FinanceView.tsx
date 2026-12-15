import React, { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Download,
  Printer,
  CheckCircle2,
  AlertCircle,
  FileText,
  X,
  Edit3,
  Trash2,
  ShieldAlert,
  Eye,
  Search,
} from 'lucide-react';
import { deleteDoc, doc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../../lib/firebase';
import { downloadFeeReceiptPdf } from '../../lib/pdfReceipt';
import { hasPermission } from '../../lib/permissions';
import {
  formatWhatsappTemplate,
  getSchoolClassOptions,
  isAnyChannelTemplateEnabled,
  isWhatsappTemplateEnabled,
} from '../../lib/whatsappTemplates';
import {
  buildInitialQueueState,
  dispatchMultiChannelNotification,
} from '../../lib/notifications';
import { enqueueOperation, type SecondaryWriteSpec } from '../../lib/offlineSync';
import { useT } from '../../i18n/translations';
import type {
  FinanceLedgerEntry,
  Language,
  SchoolSettings,
  StudentFee,
  StudentPrivateRecord,
  UserAccount,
} from '../../types/school';

interface FinanceViewProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  students: StudentPrivateRecord[];
  fees: StudentFee[];
  ledger: FinanceLedgerEntry[];
  portalToken?: string | null;
  isOffline?: boolean;
  onPortalSyncSuccess?: () => void | Promise<void>;
  onPendingChanged?: () => void | Promise<void>;
  onLocalFeesChange?: React.Dispatch<React.SetStateAction<StudentFee[]>>;
  onLocalLedgerChange?: React.Dispatch<React.SetStateAction<FinanceLedgerEntry[]>>;
}

export const FinanceView: React.FC<FinanceViewProps> = ({
  lang,
  user,
  settings,
  students,
  fees,
  ledger,
  portalToken,
  isOffline = false,
  onPortalSyncSuccess,
  onPendingChanged,
  onLocalFeesChange,
  onLocalLedgerChange,
}) => {
  const t = useT(lang);
  const isSuperAdmin = user.role === 'super_admin';
  const isAdmin = isSuperAdmin || user.role === 'school_admin';
  const canViewLedger = hasPermission(user, settings, 'finance_ledger');
  const canManageSystem = !portalToken && isSuperAdmin && hasPermission(user, settings, 'system_settings');
  const effectiveOffline = isOffline || (typeof navigator !== 'undefined' && !navigator.onLine);
  const [tab, setTab] = useState<'fees' | 'ledger'>('fees');

  const classOptions = Array.from(
    new Set([
      ...students.map((s) => s.className).filter(Boolean),
      ...fees.map((f) => f.className).filter(Boolean),
    ])
  );
  const effectiveClasses = getSchoolClassOptions(settings, students, fees.map((f) => f.className));

  const [selectedClass, setSelectedClass] = useState<string>('All');
  const [tableClassFilter, setTableClassFilter] = useState<string>('All');
  const [feeTableSearch, setFeeTableSearch] = useState<string>('');
  const [inspectFeeStudentId, setInspectFeeStudentId] = useState<string | null>(null);
  const [subject, setSubject] = useState('সকল বিষয় / General');
  const classStudents =
    selectedClass === 'All'
      ? students
      : students.filter((s) => s.className === selectedClass);

  const [studentId, setStudentId] = useState('');
  const [feeType, setFeeType] = useState<StudentFee['feeType']>('Monthly_Tuition');
  const [monthLabel, setMonthLabel] = useState('December 2026');
  const [amountDue, setAmountDue] = useState(1800);
  const [discount, setDiscount] = useState(0);
  const [amountPaid, setAmountPaid] = useState(1800);
  const [paymentMethod, setPaymentMethod] = useState('Cash');

  const [ledgerType, setLedgerType] = useState<'Income' | 'Expense'>('Expense');
  const [ledgerCategory, setLedgerCategory] = useState('Electricity & Utilities');
  const [ledgerDescription, setLedgerDescription] = useState('');
  const [ledgerAmount, setLedgerAmount] = useState(2500);
  const [accountType, setAccountType] = useState<'Cash' | 'Bank'>('Cash');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [activeReceipt, setActiveReceipt] = useState<StudentFee | null>(null);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);

  // Edit / Partial Payment Fee Modal state
  const [editingFee, setEditingFee] = useState<StudentFee | null>(null);
  const [editFeeDue, setEditFeeDue] = useState(0);
  const [editFeeDiscount, setEditFeeDiscount] = useState(0);
  const [editFeeAddPaid, setEditFeeAddPaid] = useState(0);
  const [editFeeMethod, setEditFeeMethod] = useState('Cash');
  const [confirmDeleteFeeId, setConfirmDeleteFeeId] = useState<string | null>(null);

  // Cashbook Ledger Edit & Delete state
  const [editingLedger, setEditingLedger] = useState<FinanceLedgerEntry | null>(null);
  const [editLedgerType, setEditLedgerType] = useState<'Income' | 'Expense'>('Expense');
  const [editLedgerCategory, setEditLedgerCategory] = useState('');
  const [editLedgerDescription, setEditLedgerDescription] = useState('');
  const [editLedgerAmount, setEditLedgerAmount] = useState(0);
  const [editLedgerAccount, setEditLedgerAccount] = useState<'Cash' | 'Bank'>('Cash');
  const [editLedgerDate, setEditLedgerDate] = useState('');
  const [editLedgerRef, setEditLedgerRef] = useState('');
  const [confirmDeleteLedgerId, setConfirmDeleteLedgerId] = useState<string | null>(null);

  // Super Admin Purge All Accounts Modal state
  const [purgeModalOpen, setPurgeModalOpen] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [purgeBusy, setPurgeBusy] = useState(false);

  // Keep selectedClass and studentId synchronized when Firestore students snapshot arrives or class changes
  useEffect(() => {
    if (students.length === 0) {
      setStudentId('');
      return;
    }
    const pool =
      selectedClass === 'All'
        ? students
        : students.filter((s) => s.className === selectedClass);
    if (pool.length === 0 && classOptions.length > 0) {
      const nextCls = classOptions[0];
      setSelectedClass(nextCls);
      const firstInCls = students.find((s) => s.className === nextCls);
      setStudentId(firstInCls?.id || '');
      return;
    }
    if (!pool.some((s) => s.id === studentId)) {
      setStudentId(pool[0]?.id || '');
    }
  }, [students, selectedClass, studentId, classOptions]);

  const handleClassChange = (nextClass: string) => {
    setSelectedClass(nextClass);
    setTableClassFilter(nextClass);
    const pool =
      nextClass === 'All'
        ? students
        : students.filter((s) => s.className === nextClass);
    setStudentId(pool[0]?.id || '');
  };

  const filteredFees = useMemo(
    () =>
      tableClassFilter === 'All'
        ? fees
        : fees.filter((f) => f.className === tableClassFilter),
    [fees, tableClassFilter]
  );

  const classFeeDueTotal = filteredFees.reduce(
    (sum, f) => sum + Math.max(0, (f.amountDue || 0) - (f.discount || 0) + (f.fine || 0)),
    0
  );
  const classFeePaidTotal = filteredFees.reduce((sum, f) => sum + (f.amountPaid || 0), 0);
  const classFeeBalanceTotal = Math.max(0, classFeeDueTotal - classFeePaidTotal);

  interface ConsolidatedStudentFeeAccount {
    studentId: string;
    studentNameBn: string;
    studentNameEn: string;
    studentCode: string;
    className: string;
    section: string;
    roll?: string;
    fees: StudentFee[];
    totalDue: number;
    totalPaid: number;
    totalBalance: number;
    overallStatus: 'Paid' | 'Partial' | 'Unpaid' | 'None';
    latestFee?: StudentFee;
  }

  const consolidatedStudentFees = useMemo<ConsolidatedStudentFeeAccount[]>(() => {
    const feesByStudent = new Map<string, StudentFee[]>();
    for (const f of filteredFees) {
      const list = feesByStudent.get(f.studentId) || [];
      list.push(f);
      feesByStudent.set(f.studentId, list);
    }

    const studentLookup = new Map<string, StudentPrivateRecord>();
    for (const s of students) {
      studentLookup.set(s.id, s);
    }

    const accountMap = new Map<string, ConsolidatedStudentFeeAccount>();

    const buildAccount = (
      sid: string,
      stu: StudentPrivateRecord | undefined,
      stuFees: StudentFee[]
    ): ConsolidatedStudentFeeAccount => {
      const sortedFees = [...stuFees].sort((a, b) => {
        const dA = a.paidDate || a.monthLabel || '';
        const dB = b.paidDate || b.monthLabel || '';
        if (dA !== dB) return dB.localeCompare(dA);
        return (b.id || '').localeCompare(a.id || '');
      });

      const totalDue = sortedFees.reduce(
        (sum, f) => sum + Math.max(0, (f.amountDue || 0) - (f.discount || 0) + (f.fine || 0)),
        0
      );
      const totalPaid = sortedFees.reduce((sum, f) => sum + (f.amountPaid || 0), 0);
      const totalBalance = sortedFees.reduce(
        (sum, f) =>
          sum +
          Math.max(
            0,
            (f.amountDue || 0) - (f.discount || 0) + (f.fine || 0) - (f.amountPaid || 0)
          ),
        0
      );

      let overallStatus: ConsolidatedStudentFeeAccount['overallStatus'] = 'None';
      if (sortedFees.length > 0) {
        if (totalBalance <= 0) overallStatus = 'Paid';
        else if (totalPaid > 0) overallStatus = 'Partial';
        else overallStatus = 'Unpaid';
      }

      const fallback = sortedFees[0];
      return {
        studentId: sid,
        studentNameBn: stu?.nameBn || fallback?.studentNameBn || '',
        studentNameEn: stu?.nameEn || fallback?.studentNameEn || '',
        studentCode: stu?.studentCode || fallback?.studentCode || '',
        className: stu?.className || fallback?.className || '',
        section: stu?.section || '',
        roll: stu?.roll,
        fees: sortedFees,
        totalDue,
        totalPaid,
        totalBalance,
        overallStatus,
        latestFee: sortedFees[0],
      };
    };

    if (tableClassFilter !== 'All') {
      const classStudents = students.filter((s) => s.className === tableClassFilter);
      for (const stu of classStudents) {
        accountMap.set(stu.id, buildAccount(stu.id, stu, feesByStudent.get(stu.id) || []));
      }
    }

    for (const [sid, stuFees] of feesByStudent.entries()) {
      if (!accountMap.has(sid)) {
        accountMap.set(sid, buildAccount(sid, studentLookup.get(sid), stuFees));
      }
    }

    const q = feeTableSearch.trim().toLowerCase();
    const list = Array.from(accountMap.values()).filter((acct) => {
      if (!q) return true;
      return (
        acct.studentNameBn.toLowerCase().includes(q) ||
        acct.studentNameEn.toLowerCase().includes(q) ||
        acct.studentCode.toLowerCase().includes(q) ||
        (acct.roll !== undefined && String(acct.roll).toLowerCase().includes(q)) ||
        acct.fees.some((f) => (f.receiptNo || '').toLowerCase().includes(q))
      );
    });

    list.sort((a, b) => {
      const clsCmp = a.className.localeCompare(b.className);
      if (clsCmp !== 0) return clsCmp;
      if (a.roll && b.roll) {
        const rollDiff = Number(a.roll) - Number(b.roll);
        if (!Number.isNaN(rollDiff) && rollDiff !== 0) return rollDiff;
      }
      return (a.studentNameEn || a.studentNameBn).localeCompare(
        b.studentNameEn || b.studentNameBn
      );
    });

    return list;
  }, [filteredFees, students, tableClassFilter, feeTableSearch]);

  const inspectedStudentFeeAccount = useMemo(() => {
    if (!inspectFeeStudentId) return null;
    const found = consolidatedStudentFees.find((a) => a.studentId === inspectFeeStudentId);
    if (found) return found;
    const stu = students.find((s) => s.id === inspectFeeStudentId);
    const stuFees = fees
      .filter((f) => f.studentId === inspectFeeStudentId)
      .sort((a, b) => (b.paidDate || b.monthLabel || '').localeCompare(a.paidDate || a.monthLabel || ''));
    if (!stu && stuFees.length === 0) return null;
    const totalDue = stuFees.reduce(
      (sum, f) => sum + Math.max(0, (f.amountDue || 0) - (f.discount || 0) + (f.fine || 0)),
      0
    );
    const totalPaid = stuFees.reduce((sum, f) => sum + (f.amountPaid || 0), 0);
    const totalBalance = stuFees.reduce(
      (sum, f) =>
        sum +
        Math.max(
          0,
          (f.amountDue || 0) - (f.discount || 0) + (f.fine || 0) - (f.amountPaid || 0)
        ),
      0
    );
    return {
      studentId: inspectFeeStudentId,
      studentNameBn: stu?.nameBn || stuFees[0]?.studentNameBn || '',
      studentNameEn: stu?.nameEn || stuFees[0]?.studentNameEn || '',
      studentCode: stu?.studentCode || stuFees[0]?.studentCode || '',
      className: stu?.className || stuFees[0]?.className || '',
      section: stu?.section || '',
      roll: stu?.roll,
      fees: stuFees,
      totalDue,
      totalPaid,
      totalBalance,
      overallStatus:
        stuFees.length === 0
          ? ('None' as const)
          : totalBalance <= 0
            ? ('Paid' as const)
            : totalPaid > 0
              ? ('Partial' as const)
              : ('Unpaid' as const),
      latestFee: stuFees[0],
    };
  }, [inspectFeeStudentId, consolidatedStudentFees, students, fees]);

  const totalIncome = ledger
    .filter((l) => l.type === 'Income')
    .reduce((sum, l) => sum + l.amount, 0);
  const totalExpense = ledger
    .filter((l) => l.type === 'Expense')
    .reduce((sum, l) => sum + l.amount, 0);

  const handleCollectFee = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const stu = students.find((s) => s.id === studentId);
    if (!stu) {
      setFeedback({
        type: 'err',
        text:
          lang === 'bn'
            ? 'অনুগ্রহ করে একজন শিক্ষার্থী নির্বাচন করুন।'
            : 'Please select a student before collecting a fee.',
      });
      return;
    }

    const actorUid = auth?.currentUser?.uid || user.uid;
    if (!actorUid) {
      setFeedback({
        type: 'err',
        text:
          lang === 'bn'
            ? 'সাইন-ইন সেশন পাওয়া যায়নি। পুনরায় লগইন করুন।'
            : 'Active session not found. Please sign in again.',
      });
      return;
    }

    const cleanDue = Number.isFinite(Number(amountDue)) ? Math.max(0, Number(amountDue)) : 0;
    const cleanDiscount = Number.isFinite(Number(discount)) ? Math.max(0, Number(discount)) : 0;
    const cleanPaid = Number.isFinite(Number(amountPaid)) ? Math.max(0, Number(amountPaid)) : 0;
    const cleanMonth = (monthLabel.trim() || new Date().toISOString().slice(0, 7)).slice(0, 40);

    setSaving(true);
    try {
      const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const feeId = `fee_${uniqueSuffix}`;
      const ledgerId = `inc_${uniqueSuffix}`;
      const receiptNo = `RCP-${Date.now().toString().slice(-6)}`;
      const netDue = Math.max(0, cleanDue - cleanDiscount);
      const status: StudentFee['status'] =
        cleanPaid >= netDue ? 'Paid' : cleanPaid > 0 ? 'Partial' : 'Unpaid';
      const todayStr = new Date().toISOString().slice(0, 10);

      const feeDocBase: Omit<StudentFee, 'id'> = {
        studentId: stu.id,
        studentCode: (stu.studentCode || stu.id).slice(0, 40),
        studentNameBn: (stu.nameBn || stu.nameEn || 'Student').slice(0, 160),
        studentNameEn: (stu.nameEn || stu.nameBn || 'Student').slice(0, 160),
        className: (stu.className || 'Class 9').slice(0, 40),
        subject: subject.trim().slice(0, 100),
        feeType,
        monthLabel: cleanMonth,
        amountDue: cleanDue,
        discount: cleanDiscount,
        fine: 0,
        amountPaid: cleanPaid,
        status,
        receiptNo: receiptNo.slice(0, 60),
        paymentMethod: (paymentMethod || 'Cash').slice(0, 40),
        paidDate: todayStr,
        ownerUid: (stu.ownerUid || '').slice(0, 128),
        parentUid: (stu.parentUid || '').slice(0, 128),
        collectedBy: actorUid,
      };

      if (effectiveOffline && !portalToken) {
        const secondaryWrites: SecondaryWriteSpec[] = [];
        const ledgerEntry: FinanceLedgerEntry = {
          id: ledgerId,
          type: 'Income',
          category: `Student Fee (${feeType})`.slice(0, 100),
          description: `${feeDocBase.studentCode} (${feeDocBase.className}) — ${cleanMonth}`.slice(0, 400),
          amount: cleanPaid,
          accountType: paymentMethod === 'Bank' ? 'Bank' : 'Cash',
          date: todayStr,
          referenceNo: receiptNo,
          recordedBy: actorUid,
        };

        if (cleanPaid > 0) {
          const { id: _dropLedId, ...ledgerPayload } = ledgerEntry;
          void _dropLedId;
          secondaryWrites.push({
            collection: 'finance_ledger',
            docId: ledgerId,
            data: ledgerPayload,
          });
        }

        await enqueueOperation({
          type: 'fee',
          action: 'create',
          docId: feeId,
          payload: {
            ...feeDocBase,
            createdBy: actorUid,
          },
          secondaryWrites,
        });

        const recordedReceipt: StudentFee = {
          id: feeId,
          ...feeDocBase,
        };
        onLocalFeesChange?.((prev) => [recordedReceipt, ...prev]);
        if (cleanPaid > 0) {
          onLocalLedgerChange?.((prev) => [ledgerEntry, ...prev]);
        }
        await onPendingChanged?.();
        setActiveReceipt(recordedReceipt);
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? `অফলাইন কিউতে ফি সংরক্ষিত হয়েছে! রসিদ নং ${receiptNo} — ${stu.nameBn} (৳${cleanPaid})`
              : `Fee queued offline! Receipt ${receiptNo} — ${stu.nameEn} (৳${cleanPaid})`,
        });
        return;
      }

      if (portalToken) {
        const feeResp = await fetch('/api/portal/fees', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ docId: feeId, payload: feeDocBase }),
        });
        if (!feeResp.ok) {
          const errJson = (await feeResp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Failed to record fee.');
        }
        if (cleanPaid > 0 && canViewLedger) {
          await fetch('/api/portal/ledger', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${portalToken}`,
            },
            body: JSON.stringify({
              docId: ledgerId,
              payload: {
                type: 'Income',
                category: `Student Fee (${feeType})`.slice(0, 100),
                description: `${feeDocBase.studentCode} (${feeDocBase.className}) — ${cleanMonth}`.slice(0, 400),
                amount: cleanPaid,
                accountType: paymentMethod === 'Bank' ? 'Bank' : 'Cash',
                date: todayStr,
                referenceNo: receiptNo,
                recordedBy: actorUid,
              },
            }),
          }).catch(() => {});
        }
        await onPortalSyncSuccess?.();
        if (stu.guardianOptIn && isAnyChannelTemplateEnabled('feeUpdateBn', settings)) {
          const feeMsgBn = formatWhatsappTemplate('feeUpdateBn', settings, {
            name: stu.nameBn || stu.nameEn,
            className: stu.className,
            feeType,
            month: cleanMonth,
            paid: String(cleanPaid),
            due: String(Math.max(0, netDue - cleanPaid)),
            status,
            receiptNo,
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
            titleBn: 'বেতন ও ফি রসিদ',
            messageBn: feeMsgBn,
            moduleType: 'Fees & Payments',
            subject: `${feeType} — ${cleanMonth}`,
            studentCode: stu.studentCode,
            studentName: stu.nameBn || stu.nameEn,
            guardianName: stu.guardianName,
            sentByName: user.displayName,
            sentByRole: user.role,
          });
        }
        setActiveReceipt({ id: feeId, ...feeDocBase });
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? `ফি সংগ্রহ সফল হয়েছে! রসিদ নং ${receiptNo} — ${stu.nameBn} (৳${cleanPaid})`
              : `Fee recorded successfully! Receipt ${receiptNo} — ${stu.nameEn} (৳${cleanPaid})`,
        });
        return;
      }

      const now = serverTimestamp();
      const feeDocPayload = {
        ...feeDocBase,
        createdAt: now,
        updatedAt: now,
      };

      const batch = writeBatch(db);
      batch.set(doc(db, 'student_fees', feeId), feeDocPayload);

      if (cleanPaid > 0) {
        batch.set(doc(db, 'finance_ledger', ledgerId), {
          type: 'Income',
          category: `Student Fee (${feeType})`.slice(0, 100),
          description: `${feeDocPayload.studentCode} (${feeDocPayload.className}) — ${cleanMonth}`.slice(0, 400),
          amount: cleanPaid,
          accountType: paymentMethod === 'Bank' ? 'Bank' : 'Cash',
          date: todayStr,
          referenceNo: receiptNo,
          recordedBy: actorUid,
          createdAt: now,
        });
      }

      batch.set(doc(db, 'audit_logs', `log_${uniqueSuffix}`), {
        action: 'COLLECT_FEE',
        module: 'student_fees',
        targetId: feeId,
        summary: `Recorded ৳${cleanPaid} (${status}) for ${feeDocPayload.studentCode} · Receipt ${receiptNo}`.slice(
          0,
          500
        ),
        actorUid,
        actorEmail: (user.email || '').slice(0, 200),
        actorRole: user.role.slice(0, 60),
        createdAt: now,
      });

      const shouldNotifyFee =
        stu.guardianOptIn && isAnyChannelTemplateEnabled('feeUpdateBn', settings);
      const feeMsgBn = shouldNotifyFee
        ? formatWhatsappTemplate('feeUpdateBn', settings, {
            name: stu.nameBn || stu.nameEn,
            className: stu.className,
            feeType,
            month: cleanMonth,
            paid: String(cleanPaid),
            due: String(Math.max(0, netDue - cleanPaid)),
            status,
            receiptNo,
            school: settings.nameBn,
          })
        : '';
      const notifId = `notif_fee_${uniqueSuffix}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      const phone = stu.guardianWhatsapp || stu.guardianPhone || '';
      if (shouldNotifyFee && feeMsgBn) {
        const initState = buildInitialQueueState(settings, {
          allowWhatsapp: isWhatsappTemplateEnabled('feeUpdateBn', settings),
          hasPhone: Boolean(phone),
        });
        batch.set(doc(db, 'notification_queue', notifId), {
          eventId: feeId,
          recipientName: (stu.guardianName || stu.nameBn || 'Guardian').slice(0, 160),
          recipientPhone: phone.slice(0, 40),
          studentId: stu.id,
          channel: initState.channel,
          templateType: 'Fee_Update',
          messageBn: feeMsgBn.slice(0, 1000),
          messageEn: `Fee Receipt ${receiptNo}: ${stu.nameEn} paid ৳${cleanPaid} (${status})`.slice(0, 1000),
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

      if (shouldNotifyFee && feeMsgBn) {
        void dispatchMultiChannelNotification({
          settings,
          targetType: 'student',
          studentId: stu.id,
          psid: stu.guardianMessengerId,
          recipientName: stu.guardianName || stu.nameBn,
          recipientPhone: phone,
          titleBn: 'বেতন ও ফি রসিদ',
          messageBn: feeMsgBn,
          moduleType: 'Fees & Payments',
          subject: `${feeType} — ${cleanMonth}`,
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

      const recordedReceipt: StudentFee = {
        id: feeId,
        ...feeDocBase,
      };
      setActiveReceipt(recordedReceipt);
      setFeedback({
        type: 'ok',
        text:
          lang === 'bn'
            ? `ফি সংগ্রহ সফল হয়েছে! রসিদ নং ${receiptNo} — ${stu.nameBn} (৳${cleanPaid})`
            : `Fee recorded successfully! Receipt ${receiptNo} — ${stu.nameEn} (৳${cleanPaid})`,
      });
    } catch (err) {
      if (effectiveOffline && !portalToken) {
        const offlineFeeId = `fee_off_${Date.now()}`;
        const offlineFee: StudentFee = {
          id: offlineFeeId,
          studentId: stu.id,
          studentCode: stu.studentCode || stu.id,
          studentNameBn: stu.nameBn || stu.nameEn || 'Student',
          studentNameEn: stu.nameEn || stu.nameBn || 'Student',
          className: stu.className || 'Class 9',
          subject: subject.trim(),
          feeType,
          monthLabel: cleanMonth,
          amountDue: cleanDue,
          discount: cleanDiscount,
          fine: 0,
          amountPaid: cleanPaid,
          status:
            cleanPaid >= Math.max(0, cleanDue - cleanDiscount)
              ? 'Paid'
              : cleanPaid > 0
                ? 'Partial'
                : 'Unpaid',
          receiptNo: `RCP-${Date.now().toString().slice(-6)}`,
          paymentMethod: paymentMethod || 'Cash',
          paidDate: new Date().toISOString().slice(0, 10),
          collectedBy: actorUid,
        };
        await enqueueOperation({
          type: 'fee',
          action: 'create',
          docId: offlineFeeId,
          payload: offlineFee as unknown as Record<string, unknown>,
        });
        onLocalFeesChange?.((prev) => [offlineFee, ...prev]);
        await onPendingChanged?.();
        setActiveReceipt(offlineFee);
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? 'অফলাইনে ফি কিউ করা হয়েছে; অনলাইনে আসলে সিঙ্ক হবে।'
              : 'Fee queued offline; will sync when online.',
        });
        return;
      }

      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({
        type: 'err',
        text:
          lang === 'bn'
            ? `ফি সংরক্ষণ ব্যর্থ হয়েছে: ${msg}`
            : `Failed to record fee: ${msg}`,
      });
      if (!portalToken && (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient'))) {
        handleFirestoreError(err, OperationType.WRITE, 'student_fees');
      }
    } finally {
      setSaving(false);
    }
  };

  const openEditFee = (f: StudentFee) => {
    const remaining = Math.max(0, (f.amountDue || 0) - (f.discount || 0) - (f.amountPaid || 0));
    setEditingFee(f);
    setEditFeeDue(f.amountDue || 0);
    setEditFeeDiscount(f.discount || 0);
    setEditFeeAddPaid(remaining);
    setEditFeeMethod(f.paymentMethod || 'Cash');
  };

  const handleSaveEditFee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingFee) return;
    const actorUid = auth?.currentUser?.uid || user.uid;
    if (!actorUid) return;

    const cleanDue = isAdmin ? Math.max(0, Number(editFeeDue) || 0) : editingFee.amountDue;
    const cleanDiscount = Math.max(0, Number(editFeeDiscount) || 0);
    const cleanAddPaid = Math.max(0, Number(editFeeAddPaid) || 0);
    const nextTotalPaid = Math.max(0, (editingFee.amountPaid || 0) + cleanAddPaid);
    const netDue = Math.max(0, cleanDue - cleanDiscount);
    const nextStatus: StudentFee['status'] =
      nextTotalPaid >= netDue ? 'Paid' : nextTotalPaid > 0 ? 'Partial' : 'Unpaid';
    const todayStr = new Date().toISOString().slice(0, 10);
    const receiptNo = editingFee.receiptNo || `RCP-${Date.now().toString().slice(-6)}`;

    setSaving(true);
    try {
      const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const ledgerId = `inc_${uniqueSuffix}`;
      const feePatch: Record<string, unknown> = {
        discount: cleanDiscount,
        amountPaid: nextTotalPaid,
        status: nextStatus,
        receiptNo: receiptNo.slice(0, 60),
        paymentMethod: (editFeeMethod || 'Cash').slice(0, 40),
        paidDate: todayStr,
      };
      if (isAdmin) {
        feePatch.amountDue = cleanDue;
      }

      if (effectiveOffline && !portalToken) {
        const secondaryWrites: SecondaryWriteSpec[] = [];
        const ledgerEntry: FinanceLedgerEntry = {
          id: ledgerId,
          type: 'Income',
          category: `Due Payment (${editingFee.feeType})`.slice(0, 100),
          description: `${editingFee.studentCode} (${editingFee.className}) — ${editingFee.monthLabel}`.slice(0, 400),
          amount: cleanAddPaid,
          accountType: editFeeMethod === 'Bank' ? 'Bank' : 'Cash',
          date: todayStr,
          referenceNo: receiptNo,
          recordedBy: actorUid,
        };
        if (cleanAddPaid > 0) {
          const { id: _dropLedId, ...ledgerPayload } = ledgerEntry;
          void _dropLedId;
          secondaryWrites.push({
            collection: 'finance_ledger',
            docId: ledgerId,
            data: ledgerPayload,
          });
        }

        await enqueueOperation({
          type: 'fee',
          action: 'update',
          docId: editingFee.id,
          payload: feePatch,
          secondaryWrites,
        });

        onLocalFeesChange?.((prev) =>
          prev.map((item) =>
            item.id === editingFee.id
              ? ({ ...item, ...feePatch } as StudentFee)
              : item
          )
        );
        if (cleanAddPaid > 0) {
          onLocalLedgerChange?.((prev) => [ledgerEntry, ...prev]);
        }
        await onPendingChanged?.();
        setEditingFee(null);
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? `অফলাইনে ফি আপডেট হয়েছে (মোট পরিশোধিত: ৳${nextTotalPaid}, স্ট্যাটাস: ${nextStatus})`
              : `Fee updated offline (Total paid: ৳${nextTotalPaid}, Status: ${nextStatus})`,
        });
        return;
      }

      if (portalToken) {
        const feePayload = {
          ...editingFee,
          ...feePatch,
        };
        const resp = await fetch('/api/portal/fees', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ docId: editingFee.id, payload: feePayload }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Failed to update fee.');
        }
        if (cleanAddPaid > 0 && canViewLedger) {
          await fetch('/api/portal/ledger', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${portalToken}`,
            },
            body: JSON.stringify({
              docId: ledgerId,
              payload: {
                type: 'Income',
                category: `Due Payment (${editingFee.feeType})`.slice(0, 100),
                description: `${editingFee.studentCode} (${editingFee.className}) — ${editingFee.monthLabel}`.slice(0, 400),
                amount: cleanAddPaid,
                accountType: editFeeMethod === 'Bank' ? 'Bank' : 'Cash',
                date: todayStr,
                referenceNo: receiptNo,
                recordedBy: actorUid,
              },
            }),
          }).catch(() => {});
        }
        await onPortalSyncSuccess?.();
        const stuEdit = students.find((s) => s.id === editingFee.studentId);
        if (stuEdit && stuEdit.guardianOptIn && isAnyChannelTemplateEnabled('feeUpdateBn', settings)) {
          const feeMsgBn = formatWhatsappTemplate('feeUpdateBn', settings, {
            name: stuEdit.nameBn || stuEdit.nameEn,
            className: stuEdit.className,
            feeType: editingFee.feeType,
            month: editingFee.monthLabel,
            paid: String(nextTotalPaid),
            due: String(Math.max(0, netDue - nextTotalPaid)),
            status: nextStatus,
            receiptNo,
            school: settings.nameBn,
          });
          void dispatchMultiChannelNotification({
            settings,
            portalToken,
            targetType: 'student',
            studentId: stuEdit.id,
            psid: stuEdit.guardianMessengerId,
            recipientName: stuEdit.guardianName || stuEdit.nameBn,
            recipientPhone: stuEdit.guardianWhatsapp || stuEdit.guardianPhone,
            titleBn: 'ফি আপডেট',
            messageBn: feeMsgBn,
            moduleType: 'Fees & Payments',
            subject: `${editingFee.feeType} — ${editingFee.monthLabel}`,
            studentCode: stuEdit.studentCode,
            studentName: stuEdit.nameBn || stuEdit.nameEn,
            guardianName: stuEdit.guardianName,
            sentByName: user.displayName,
            sentByRole: user.role,
          });
        }
        setEditingFee(null);
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? `ফি ও বকেয়া আপডেট হয়েছে (মোট পরিশোধিত: ৳${nextTotalPaid}, স্ট্যাটাস: ${nextStatus})`
              : `Fee updated (Total paid: ৳${nextTotalPaid}, Status: ${nextStatus})`,
        });
        return;
      }

      const now = serverTimestamp();
      const batch = writeBatch(db);

      batch.update(doc(db, 'student_fees', editingFee.id), {
        ...feePatch,
        updatedAt: now,
      });

      if (cleanAddPaid > 0) {
        batch.set(doc(db, 'finance_ledger', ledgerId), {
          type: 'Income',
          category: `Due Payment (${editingFee.feeType})`.slice(0, 100),
          description: `${editingFee.studentCode} (${editingFee.className}) — ${editingFee.monthLabel}`.slice(0, 400),
          amount: cleanAddPaid,
          accountType: editFeeMethod === 'Bank' ? 'Bank' : 'Cash',
          date: todayStr,
          referenceNo: receiptNo,
          recordedBy: actorUid,
          createdAt: now,
        });
      }

      batch.set(doc(db, 'audit_logs', `log_${uniqueSuffix}`), {
        action: 'UPDATE_FEE_PAYMENT',
        module: 'student_fees',
        targetId: editingFee.id,
        summary: `Updated fee ${editingFee.studentCode}: +৳${cleanAddPaid} (Total paid ৳${nextTotalPaid}, ${nextStatus})`.slice(0, 500),
        actorUid,
        actorEmail: (user.email || '').slice(0, 200),
        actorRole: user.role.slice(0, 60),
        createdAt: now,
      });

      const stuEdit = students.find((s) => s.id === editingFee.studentId);
      const shouldNotifyEdit = Boolean(
        stuEdit && stuEdit.guardianOptIn && isAnyChannelTemplateEnabled('feeUpdateBn', settings)
      );
      const editMsgBn = shouldNotifyEdit && stuEdit
        ? formatWhatsappTemplate('feeUpdateBn', settings, {
            name: stuEdit.nameBn || stuEdit.nameEn,
            className: stuEdit.className,
            feeType: editingFee.feeType,
            month: editingFee.monthLabel,
            paid: String(nextTotalPaid),
            due: String(Math.max(0, netDue - nextTotalPaid)),
            status: nextStatus,
            receiptNo,
            school: settings.nameBn,
          })
        : '';
      const editNotifId = `notif_fee_upd_${uniqueSuffix}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      if (shouldNotifyEdit && stuEdit && editMsgBn) {
        const phone = stuEdit.guardianWhatsapp || stuEdit.guardianPhone || '';
        const initState = buildInitialQueueState(settings, {
          allowWhatsapp: isWhatsappTemplateEnabled('feeUpdateBn', settings),
          hasPhone: Boolean(phone),
        });
        batch.set(doc(db, 'notification_queue', editNotifId), {
          eventId: editingFee.id,
          recipientName: (stuEdit.guardianName || stuEdit.nameBn || 'Guardian').slice(0, 160),
          recipientPhone: phone.slice(0, 40),
          studentId: stuEdit.id,
          channel: initState.channel,
          templateType: 'Fee_Update',
          messageBn: editMsgBn.slice(0, 1000),
          messageEn: `Fee Updated ${receiptNo}: ${stuEdit.nameEn} total paid ৳${nextTotalPaid} (${nextStatus})`.slice(0, 1000),
          status: initState.status,
          messengerStatus: initState.messengerStatus,
          pushStatus: initState.pushStatus,
          errorReason: initState.errorReason,
          ownerUid: stuEdit.ownerUid || '',
          parentUid: stuEdit.parentUid || '',
          createdBy: actorUid,
          createdAt: now,
          updatedAt: now,
        });
      }

      await batch.commit();

      if (shouldNotifyEdit && stuEdit && editMsgBn) {
        void dispatchMultiChannelNotification({
          settings,
          targetType: 'student',
          studentId: stuEdit.id,
          psid: stuEdit.guardianMessengerId,
          recipientName: stuEdit.guardianName || stuEdit.nameBn,
          recipientPhone: stuEdit.guardianWhatsapp || stuEdit.guardianPhone,
          titleBn: 'ফি আপডেট',
          messageBn: editMsgBn,
          moduleType: 'Fees & Payments',
          subject: `${editingFee.feeType} — ${editingFee.monthLabel}`,
          studentCode: stuEdit.studentCode,
          studentName: stuEdit.nameBn || stuEdit.nameEn,
          guardianName: stuEdit.guardianName,
          sentByName: user.displayName,
          sentByRole: user.role,
        }).then((mcRes) => {
          void updateDoc(doc(db, 'notification_queue', editNotifId), {
            ...(mcRes.whatsappStatus && mcRes.whatsappStatus !== 'None' ? { status: mcRes.whatsappStatus } : {}),
            messengerStatus: mcRes.messengerStatus || (settings.messengerEnabled ? 'Failed' : 'None'),
            pushStatus: mcRes.pushStatus || (settings.pushEnabled ? 'Failed' : 'None'),
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        });
      }

      setEditingFee(null);
      setFeedback({
        type: 'ok',
        text:
          lang === 'bn'
            ? `ফি ও বকেয়া আপডেট হয়েছে (মোট পরিশোধিত: ৳${nextTotalPaid}, স্ট্যাটাস: ${nextStatus})`
            : `Fee updated (Total paid: ৳${nextTotalPaid}, Status: ${nextStatus})`,
      });
    } catch (err) {
      if (portalToken) {
        setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Update failed.' });
      } else {
        handleFirestoreError(err, OperationType.UPDATE, `student_fees/${editingFee.id}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteFee = async (fee: StudentFee) => {
    if (!isAdmin) return;
    setSaving(true);
    try {
      if (effectiveOffline && !portalToken) {
        await enqueueOperation({
          type: 'fee',
          action: 'delete',
          docId: fee.id,
          payload: { receiptNo: fee.receiptNo || fee.studentCode },
        });
        onLocalFeesChange?.((prev) => prev.filter((f) => f.id !== fee.id));
        setConfirmDeleteFeeId(null);
        if (activeReceipt?.id === fee.id) setActiveReceipt(null);
        await onPendingChanged?.();
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? `অফলাইনে ফি রেকর্ড (${fee.receiptNo || fee.studentCode}) ডিলিট কিউ করা হয়েছে।`
              : `Queued fee deletion offline (${fee.receiptNo || fee.studentCode}).`,
        });
        return;
      }

      if (portalToken) {
        const resp = await fetch('/api/portal/fees', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ action: 'delete', docId: fee.id }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Delete failed.');
        }
        await onPortalSyncSuccess?.();
        setConfirmDeleteFeeId(null);
        if (activeReceipt?.id === fee.id) setActiveReceipt(null);
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? `ফি রেকর্ড (${fee.receiptNo || fee.studentCode}) মুছে ফেলা হয়েছে।`
              : `Deleted fee record (${fee.receiptNo || fee.studentCode}).`,
        });
        return;
      }

      await deleteDoc(doc(db, 'student_fees', fee.id));
      setConfirmDeleteFeeId(null);
      if (activeReceipt?.id === fee.id) setActiveReceipt(null);
      setFeedback({
        type: 'ok',
        text:
          lang === 'bn'
            ? `ফি রেকর্ড (${fee.receiptNo || fee.studentCode}) মুছে ফেলা হয়েছে।`
            : `Deleted fee record (${fee.receiptNo || fee.studentCode}).`,
      });
    } catch (err) {
      if (portalToken) {
        setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Delete failed.' });
      } else {
        handleFirestoreError(err, OperationType.DELETE, `student_fees/${fee.id}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleAddLedger = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!canViewLedger || !ledgerDescription.trim()) return;
    const actorUid = auth?.currentUser?.uid || user.uid;
    if (!actorUid) return;

    setSaving(true);
    try {
      const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const entryId = `led_${uniqueSuffix}`;
      const cleanAmt = Number.isFinite(Number(ledgerAmount)) ? Math.max(0, Number(ledgerAmount)) : 0;
      const entryBase: Omit<FinanceLedgerEntry, 'id'> = {
        type: ledgerType,
        category: (ledgerCategory.trim() || 'General').slice(0, 100),
        description: ledgerDescription.trim().slice(0, 400),
        amount: cleanAmt,
        accountType,
        date: new Date().toISOString().slice(0, 10),
        referenceNo: `TXN-${Date.now().toString().slice(-5)}`,
        recordedBy: actorUid,
      };

      if (effectiveOffline && !portalToken) {
        await enqueueOperation({
          type: 'ledger',
          action: 'create',
          docId: entryId,
          payload: entryBase,
        });
        onLocalLedgerChange?.((prev) => [{ id: entryId, ...entryBase }, ...prev]);
        await onPendingChanged?.();
        setLedgerDescription('');
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? `অফলাইনে ${ledgerType === 'Income' ? 'আয়' : 'ব্যয়'} এন্ট্রি কিউ করা হয়েছে।`
              : `${ledgerType} entry queued offline.`,
        });
        return;
      }

      if (portalToken) {
        const resp = await fetch('/api/portal/ledger', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ docId: entryId, payload: entryBase }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Failed to save ledger entry.');
        }
        await onPortalSyncSuccess?.();
        setLedgerDescription('');
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? `${ledgerType === 'Income' ? 'আয়' : 'ব্যয়'} এন্ট্রি সফলভাবে সংরক্ষিত হয়েছে।`
              : `${ledgerType} entry recorded successfully.`,
        });
        return;
      }

      const now = serverTimestamp();
      const batch = writeBatch(db);
      batch.set(doc(db, 'finance_ledger', entryId), {
        ...entryBase,
        createdAt: now,
      });
      await batch.commit();
      setLedgerDescription('');
      setFeedback({
        type: 'ok',
        text:
          lang === 'bn'
            ? `${ledgerType === 'Income' ? 'আয়' : 'ব্যয়'} এন্ট্রি সফলভাবে সংরক্ষিত হয়েছে।`
            : `${ledgerType} entry recorded successfully.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({ type: 'err', text: msg });
      if (!portalToken && msg.toLowerCase().includes('permission')) {
        handleFirestoreError(err, OperationType.WRITE, 'finance_ledger');
      }
    } finally {
      setSaving(false);
    }
  };

  const openEditLedger = (entry: FinanceLedgerEntry) => {
    setEditingLedger(entry);
    setEditLedgerType(entry.type);
    setEditLedgerCategory(entry.category);
    setEditLedgerDescription(entry.description);
    setEditLedgerAmount(entry.amount);
    setEditLedgerAccount(entry.accountType);
    setEditLedgerDate(entry.date);
    setEditLedgerRef(entry.referenceNo || '');
  };

  const handleSaveEditLedger = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLedger || !canViewLedger) return;
    const actorUid = auth?.currentUser?.uid || user.uid;
    if (!actorUid) return;

    setSaving(true);
    try {
      const cleanAmt = Number.isFinite(Number(editLedgerAmount))
        ? Math.max(0, Number(editLedgerAmount))
        : 0;
      const patch: Partial<FinanceLedgerEntry> = {
        type: editLedgerType,
        category: (editLedgerCategory.trim() || 'General').slice(0, 100),
        description: editLedgerDescription.trim().slice(0, 400),
        amount: cleanAmt,
        accountType: editLedgerAccount,
        date: (editLedgerDate.trim() || editingLedger.date).slice(0, 20),
        referenceNo: editLedgerRef.trim().slice(0, 60),
      };

      if (effectiveOffline && !portalToken) {
        await enqueueOperation({
          type: 'ledger',
          action: 'update',
          docId: editingLedger.id,
          payload: patch,
        });
        onLocalLedgerChange?.((prev) =>
          prev.map((item) => (item.id === editingLedger.id ? { ...item, ...patch } : item))
        );
        await onPendingChanged?.();
        setEditingLedger(null);
        setFeedback({
          type: 'ok',
          text: lang === 'bn' ? 'অফলাইনে ক্যাশবুক এন্ট্রি আপডেট হয়েছে।' : 'Cashbook entry updated offline.',
        });
        return;
      }

      if (portalToken) {
        const resp = await fetch('/api/portal/ledger', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ docId: editingLedger.id, payload: { ...editingLedger, ...patch } }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Failed to update ledger.');
        }
        await onPortalSyncSuccess?.();
        setEditingLedger(null);
        setFeedback({
          type: 'ok',
          text: lang === 'bn' ? 'দৈনিক ক্যাশবুক এন্ট্রি আপডেট হয়েছে।' : 'Cashbook entry updated.',
        });
        return;
      }

      const batch = writeBatch(db);
      batch.update(doc(db, 'finance_ledger', editingLedger.id), patch);
      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'UPDATE_LEDGER_ENTRY',
        module: 'finance_ledger',
        targetId: editingLedger.id,
        summary: `Edited cashbook entry (${editLedgerType}): ৳${cleanAmt} — ${editLedgerDescription.trim()}`.slice(0, 500),
        actorUid,
        actorEmail: (user.email || '').slice(0, 200),
        actorRole: user.role.slice(0, 60),
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      setEditingLedger(null);
      setFeedback({
        type: 'ok',
        text: lang === 'bn' ? 'দৈনিক ক্যাশবুক এন্ট্রি আপডেট হয়েছে।' : 'Cashbook entry updated.',
      });
    } catch (err) {
      if (portalToken) {
        setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Update failed.' });
      } else {
        handleFirestoreError(err, OperationType.UPDATE, `finance_ledger/${editingLedger.id}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLedger = async (entry: FinanceLedgerEntry) => {
    if (!canViewLedger) return;
    const actorUid = auth?.currentUser?.uid || user.uid;
    if (!actorUid) return;
    setSaving(true);
    try {
      if (effectiveOffline && !portalToken) {
        await enqueueOperation({
          type: 'ledger',
          action: 'delete',
          docId: entry.id,
          payload: { description: entry.description, amount: entry.amount },
        });
        onLocalLedgerChange?.((prev) => prev.filter((item) => item.id !== entry.id));
        setConfirmDeleteLedgerId(null);
        await onPendingChanged?.();
        setFeedback({
          type: 'ok',
          text: lang === 'bn' ? 'অফলাইনে ক্যাশবুক এন্ট্রি ডিলিট কিউ করা হয়েছে।' : 'Cashbook entry deletion queued offline.',
        });
        return;
      }

      if (portalToken) {
        const resp = await fetch('/api/portal/ledger', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({ action: 'delete', docId: entry.id }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Failed to delete ledger.');
        }
        await onPortalSyncSuccess?.();
        setConfirmDeleteLedgerId(null);
        setFeedback({
          type: 'ok',
          text: lang === 'bn' ? 'ক্যাশবুক এন্ট্রি মুছে ফেলা হয়েছে।' : 'Cashbook entry deleted.',
        });
        return;
      }

      const batch = writeBatch(db);
      batch.delete(doc(db, 'finance_ledger', entry.id));
      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'DELETE_LEDGER_ENTRY',
        module: 'finance_ledger',
        targetId: entry.id,
        summary: `Deleted cashbook entry (${entry.type}): ৳${entry.amount} — ${entry.description}`.slice(0, 500),
        actorUid,
        actorEmail: (user.email || '').slice(0, 200),
        actorRole: user.role.slice(0, 60),
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      setConfirmDeleteLedgerId(null);
      setFeedback({
        type: 'ok',
        text: lang === 'bn' ? 'ক্যাশবুক এন্ট্রি মুছে ফেলা হয়েছে।' : 'Cashbook entry deleted.',
      });
    } catch (err) {
      if (portalToken) {
        setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Delete failed.' });
      } else {
        handleFirestoreError(err, OperationType.DELETE, `finance_ledger/${entry.id}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const openPurgeModal = () => {
    if (!isSuperAdmin) return;
    setPurgeModalOpen(true);
    setPurgeError(null);
  };

  const handlePurgeAllRecords = async () => {
    if (!isSuperAdmin) return;
    if (!navigator.onLine) {
      setPurgeError(
        lang === 'bn'
          ? 'ইন্টারনেট সংযোগ নেই। অনলাইনে যুক্ত হয়ে আবার চেষ্টা করুন।'
          : 'No internet connection. Go online and try again.'
      );
      return;
    }

    setPurgeError(null);
    setPurgeBusy(true);
    try {
      const verifiedUid = user.uid;
      const verifiedEmail = (user.email || '').toLowerCase();

      const targets: { col: 'student_fees' | 'finance_ledger'; id: string }[] = [
        ...fees.map((f) => ({ col: 'student_fees' as const, id: f.id })),
        ...ledger.map((l) => ({ col: 'finance_ledger' as const, id: l.id })),
      ];

      for (let i = 0; i < targets.length; i += 350) {
        const chunk = targets.slice(i, i + 350);
        const batch = writeBatch(db);
        chunk.forEach((tItem) => {
          batch.delete(doc(db, tItem.col, tItem.id));
        });
        await batch.commit();
      }

      const logBatch = writeBatch(db);
      logBatch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'CLEAR_ALL_FINANCE_ACCOUNTS',
        module: 'finance_ledger',
        targetId: 'all_accounts',
        summary: `Super Admin (${verifiedEmail || verifiedUid}) purged all ${fees.length} student fee records and ${ledger.length} cashbook entries`.slice(
          0,
          500
        ),
        actorUid: verifiedUid,
        actorEmail: verifiedEmail.slice(0, 200),
        actorRole: 'super_admin',
        createdAt: serverTimestamp(),
      });
      await logBatch.commit();

      setPurgeModalOpen(false);
      setActiveReceipt(null);
      setFeedback({
        type: 'ok',
        text:
          lang === 'bn'
            ? `Super Admin অনুমোদনের মাধ্যমে সকল হিসাব (${fees.length}টি ফি ও ${ledger.length}টি ক্যাশবুক এন্ট্রি) স্থায়ীভাবে মুছে ফেলা হয়েছে।`
            : `Permanently cleared ${fees.length} fee records and ${ledger.length} cashbook entries.`,
      });
    } catch (err) {
      setPurgeError(err instanceof Error ? err.message : 'Failed to clear accounts.');
    } finally {
      setPurgeBusy(false);
    }
  };

  const handleDownloadPdf = async (fee: StudentFee) => {
    setDownloadingPdfId(fee.id);
    try {
      await downloadFeeReceiptPdf(fee, settings, lang);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'PDF export failed.',
      });
    } finally {
      setDownloadingPdfId(null);
    }
  };

  const exportFinanceCsv = () => {
    const header = ['Date', 'Type', 'Category', 'Description', 'Account', 'Amount', 'Ref'];
    const rows = ledger.map((l) => [
      l.date,
      l.type,
      l.category,
      l.description,
      l.accountType,
      l.amount,
      l.referenceNo || '',
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `school_cashbook_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className={activeReceipt ? 'no-print space-y-6' : 'space-y-6'}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 no-print">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
              {t('finance')}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {lang === 'bn'
                ? 'শ্রেণিভিত্তিক শিক্ষার্থী ফি সংগ্রহ, আংশিক পেমেন্ট, PDF রসিদ ডাউনলোড, প্রিন্ট ও দৈনিক ক্যাশবুক সম্পাদনা'
                : 'Class-wise fee collection, partial due payment, PDF receipt download & print, and cashbook editing.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canViewLedger && (
              <button
                type="button"
                onClick={exportFinanceCsv}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium min-h-[40px]"
              >
                <Download className="w-3.5 h-3.5" />
                {t('exportCsv')}
              </button>
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium min-h-[40px]"
            >
              <Printer className="w-3.5 h-3.5" />
              {t('print')}
            </button>
            {canManageSystem && (
              <button
                type="button"
                onClick={() => void openPurgeModal()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-xs font-semibold min-h-[40px]"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>{lang === 'bn' ? 'সকল হিসাব মুছুন' : 'Clear All Accounts'}</span>
              </button>
            )}
          </div>
        </div>

        {feedback && (
          <div
            className={`p-3.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-3 no-print ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {feedback.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-700 dark:text-rose-400" />
              )}
              <span className="font-medium">{feedback.text}</span>
            </div>
            {feedback.type === 'ok' && activeReceipt && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleDownloadPdf(activeReceipt)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800"
                >
                  <Download className="w-3.5 h-3.5" />
                  {lang === 'bn' ? 'PDF রসিদ ডাউনলোড' : 'Download PDF Receipt'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Balance Summary (only for users with finance_ledger permission) */}
        {canViewLedger && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 no-print">
            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">{lang === 'bn' ? 'মোট আয়' : 'Total Income'}</p>
              <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                ৳{totalIncome.toLocaleString()}
              </p>
            </div>
            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">{lang === 'bn' ? 'মোট ব্যয়' : 'Total Expense'}</p>
              <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-rose-700 dark:text-rose-400">
                ৳{totalExpense.toLocaleString()}
              </p>
            </div>
            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500">{lang === 'bn' ? 'নিট ব্যালেন্স' : 'Net Cash / Bank Balance'}</p>
              <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                ৳{(totalIncome - totalExpense).toLocaleString()}
              </p>
            </div>
          </div>
        )}

        <div className="inline-flex items-center p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800 no-print">
          <button
            type="button"
            onClick={() => setTab('fees')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium ${
              tab === 'fees'
                ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            {t('collectFee')}
          </button>
          {canViewLedger && (
            <button
              type="button"
              onClick={() => setTab('ledger')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium ${
                tab === 'ledger'
                  ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {lang === 'bn' ? 'দৈনিক ক্যাশবুক ও আয়-ব্যয়' : t('addExpense')}
            </button>
          )}
        </div>

        {tab === 'fees' || !canViewLedger ? (
          <div className="space-y-6">
            <form
              onSubmit={handleCollectFee}
              className="p-5 sm:p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 text-xs no-print"
            >
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? '১. শ্রেণি (Class)' : '1. Class'}
                </label>
                <select
                  value={selectedClass}
                  onChange={(e) => handleClassChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="All">{t('allClasses')}</option>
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
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="সকল বিষয় / General">সকল বিষয় / General</option>
                  <option value="বাংলা">বাংলা (Bangla)</option>
                  <option value="ইংরেজি">ইংরেজি (English)</option>
                  <option value="গণিত">গণিত (Mathematics)</option>
                  <option value="বিজ্ঞান">বিজ্ঞান (Science)</option>
                  <option value="তথ্য ও যোগাযোগ প্রযুক্তি">ICT / Practical</option>
                </select>
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? '৩. শিক্ষার্থী (Student)' : '3. Student'}
                </label>
                <select
                  required
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {classStudents.length === 0 && (
                    <option value="">
                      {lang === 'bn' ? '-- কোনো শিক্ষার্থী নেই --' : '-- No students --'}
                    </option>
                  )}
                  {classStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.className} Roll {s.roll} — {lang === 'bn' ? s.nameBn : s.nameEn} ({s.studentCode})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'ফির ধরন' : 'Fee Type'}
                </label>
                <select
                  value={feeType}
                  onChange={(e) => setFeeType(e.target.value as StudentFee['feeType'])}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="Monthly_Tuition">Monthly Tuition</option>
                  <option value="Admission">Admission Fee</option>
                  <option value="Exam">Exam Fee</option>
                  <option value="Session">Session Fee</option>
                  <option value="Transport">Transport</option>
                  <option value="Other">Other</option>
                </select>
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'মাস / সময়কাল' : 'Month / Period'}
                </label>
                <input
                  required
                  value={monthLabel}
                  onChange={(e) => setMonthLabel(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'পেমেন্ট মাধ্যম' : 'Payment Method'}
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank / Mobile Banking</option>
                </select>
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'নির্ধারিত ফি (৳)' : 'Amount Due (৳)'}
                </label>
                <input
                  type="number"
                  min={0}
                  value={amountDue}
                  onChange={(e) => setAmountDue(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'ছাড় (৳)' : 'Discount (৳)'}
                </label>
                <input
                  type="number"
                  min={0}
                  value={discount}
                  onChange={(e) => setDiscount(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'প্রদেয় / আদায়কৃত (৳)' : 'Amount Paid (৳)'}
                </label>
                <input
                  type="number"
                  min={0}
                  value={amountPaid}
                  onChange={(e) => setAmountPaid(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="submit"
                  disabled={saving || !studentId}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50 min-h-[38px]"
                >
                  <Plus className="w-4 h-4" />
                  {saving ? '...' : t('collectFee')}
                </button>
              </div>
            </form>

            {/* Class-wise Consolidated Fee Filter & Summary Strip */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3 text-xs no-print">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    {lang === 'bn'
                      ? 'সংরক্ষিত ফি তালিকা (শ্রেণি ও শিক্ষার্থীভিত্তিক একক হিসাব)'
                      : 'Saved Fee Records (Class-Wise · One Account Per Student)'}
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    {lang === 'bn'
                      ? 'ড্রপডাউন থেকে শ্রেণি নির্বাচন করে ওই শ্রেণির সকল শিক্ষার্থীর একক ফি হিসাব দেখুন; ভেতরে প্রবেশ করলে ওই শিক্ষার্থীর সকল ফি ও রসিদ দেখা যাবে।'
                      : 'Select a class to view one consolidated fee account per student, with full receipt & fee history inside.'}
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
                    {effectiveClasses.map((cls) => (
                      <option key={cls} value={cls}>
                        {cls}
                      </option>
                    ))}
                  </select>

                  <div className="relative min-w-[180px]">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={feeTableSearch}
                      onChange={(e) => setFeeTableSearch(e.target.value)}
                      placeholder={lang === 'bn' ? 'নাম / রোল / রসিদ...' : 'Name / Roll / Receipt...'}
                      className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 sm:gap-6 font-mono tabular-nums pt-1 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <span className="text-slate-500">{lang === 'bn' ? 'শিক্ষার্থী:' : 'Students:'}</span>{' '}
                  <strong>{consolidatedStudentFees.length}</strong>{' '}
                  <span className="text-slate-400">({filteredFees.length} {lang === 'bn' ? 'টি ফি' : 'entries'})</span>
                </div>
                <div>
                  <span className="text-slate-500">{lang === 'bn' ? 'মোট প্রদেয়:' : 'Net Due:'}</span>{' '}
                  <strong>৳{classFeeDueTotal.toLocaleString()}</strong>
                </div>
                <div className="text-emerald-700 dark:text-emerald-400">
                  <span>{lang === 'bn' ? 'মোট আদায়:' : 'Paid:'}</span>{' '}
                  <strong>৳{classFeePaidTotal.toLocaleString()}</strong>
                </div>
                <div className="text-amber-700 dark:text-amber-400">
                  <span>{lang === 'bn' ? 'মোট বকেয়া:' : 'Balance:'}</span>{' '}
                  <strong>৳{classFeeBalanceTotal.toLocaleString()}</strong>
                </div>
              </div>
            </div>

            <div
              className={`rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto ${
                inspectedStudentFeeAccount || activeReceipt ? 'no-print' : 'print-card'
              }`}
            >
              <table className="w-full min-w-[780px] text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'শিক্ষার্থী ও রোল' : 'Student & Roll'}</th>
                    <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'হিসাব সংখ্যা ও রসিদ' : 'Fee Entries & Receipts'}</th>
                    <th className="py-3 px-4 font-medium text-right">{lang === 'bn' ? 'মোট প্রদেয়' : 'Net Payable'}</th>
                    <th className="py-3 px-4 font-medium text-right">{lang === 'bn' ? 'মোট পরিশোধ' : 'Total Paid'}</th>
                    <th className="py-3 px-4 font-medium text-right">{lang === 'bn' ? 'মোট বকেয়া' : 'Balance Due'}</th>
                    <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'অবস্থা' : 'Status'}</th>
                    <th className="py-3 px-4 font-medium text-right no-print">
                      {lang === 'bn' ? 'সকল হিসাব ও রসিদ' : 'All Fees & Receipts'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {consolidatedStudentFees.map((acct) => (
                    <tr key={acct.studentId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900 dark:text-white">
                          {lang === 'bn' ? acct.studentNameBn : acct.studentNameEn}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {acct.studentCode} · {acct.className}
                          {acct.section ? `-${acct.section}` : ''}
                          {acct.roll ? ` · Roll ${acct.roll}` : ''}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        {acct.fees.length === 0 ? (
                          <span className="text-slate-400">
                            {lang === 'bn' ? 'কোনো ফি এন্ট্রি নেই' : 'No fee entries'}
                          </span>
                        ) : (
                          <div>
                            <p className="font-medium text-slate-800 dark:text-slate-200">
                              {lang === 'bn'
                                ? `${acct.fees.length}টি ফি হিসাব`
                                : `${acct.fees.length} fee entry(s)`}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500 truncate max-w-[220px]">
                              {acct.fees
                                .slice(0, 3)
                                .map((f) => f.receiptNo || f.monthLabel)
                                .join(', ')}
                            </p>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">
                        {acct.fees.length > 0 ? `৳${acct.totalDue.toLocaleString()}` : '-'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                        {acct.fees.length > 0 ? `৳${acct.totalPaid.toLocaleString()}` : '-'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-amber-700 dark:text-amber-400">
                        {acct.fees.length > 0 ? `৳${acct.totalBalance.toLocaleString()}` : '-'}
                      </td>
                      <td className="py-3 px-4 font-semibold">
                        {acct.overallStatus === 'None' ? (
                          <span className="text-slate-400 font-normal">-</span>
                        ) : acct.overallStatus === 'Paid' ? (
                          <span className="text-emerald-700 dark:text-emerald-400">Paid</span>
                        ) : acct.overallStatus === 'Partial' ? (
                          <span className="text-amber-700 dark:text-amber-400">Partial</span>
                        ) : (
                          <span className="text-rose-700 dark:text-rose-400">Unpaid</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right no-print">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setInspectFeeStudentId(acct.studentId)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-900 text-white hover:bg-emerald-800 text-[11px] font-medium whitespace-nowrap"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>
                              {lang === 'bn'
                                ? `সকল হিসাব (${acct.fees.length})`
                                : `View All (${acct.fees.length})`}
                            </span>
                          </button>
                          {acct.latestFee && (
                            <button
                              type="button"
                              onClick={() => void handleDownloadPdf(acct.latestFee!)}
                              disabled={downloadingPdfId === acct.latestFee.id}
                              title={lang === 'bn' ? 'সর্বশেষ PDF রসিদ' : 'Latest PDF Receipt'}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-medium disabled:opacity-50"
                            >
                              <Download className="w-3 h-3" />
                              <span>{downloadingPdfId === acct.latestFee.id ? '...' : 'PDF'}</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {consolidatedStudentFees.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-500">
                        {lang === 'bn'
                          ? tableClassFilter === 'All'
                            ? 'এখনও কোনো ফি রেকর্ড যুক্ত হয়নি। উপরের ফর্ম থেকে ফি সংগ্রহ করুন।'
                            : `${tableClassFilter} শ্রেণির কোনো শিক্ষার্থী বা ফি রেকর্ড পাওয়া যায়নি।`
                          : 'No student fee records match the selected class filter.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Consolidated Single-Student Fee Account Modal (All Fees, Receipts, Partial Pay, Edit, Delete) */}
            {inspectedStudentFeeAccount && (
              <div className="fixed inset-0 z-40 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 no-print">
                <div className="max-w-4xl w-full max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-5 text-xs">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h2 className="text-base sm:text-lg font-bold text-slate-950 dark:text-white">
                        {lang === 'bn'
                          ? inspectedStudentFeeAccount.studentNameBn
                          : inspectedStudentFeeAccount.studentNameEn}
                      </h2>
                      <p className="font-mono text-slate-500">
                        {inspectedStudentFeeAccount.studentCode} · {inspectedStudentFeeAccount.className}
                        {inspectedStudentFeeAccount.section ? `-${inspectedStudentFeeAccount.section}` : ''}
                        {inspectedStudentFeeAccount.roll ? ` · Roll ${inspectedStudentFeeAccount.roll}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setInspectFeeStudentId(null)}
                      className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                      <p className="text-[11px] text-slate-500">
                        {lang === 'bn' ? 'মোট হিসাব' : 'Total Entries'}
                      </p>
                      <p className="text-sm font-bold font-mono">{inspectedStudentFeeAccount.fees.length}</p>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                      <p className="text-[11px] text-slate-500">
                        {lang === 'bn' ? 'মোট প্রদেয়' : 'Net Payable'}
                      </p>
                      <p className="text-sm font-bold font-mono">
                        ৳{inspectedStudentFeeAccount.totalDue.toLocaleString()}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                      <p className="text-[11px] text-slate-500">
                        {lang === 'bn' ? 'মোট পরিশোধিত' : 'Total Paid'}
                      </p>
                      <p className="text-sm font-bold font-mono text-emerald-700 dark:text-emerald-400">
                        ৳{inspectedStudentFeeAccount.totalPaid.toLocaleString()}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                      <p className="text-[11px] text-slate-500">
                        {lang === 'bn' ? 'মোট বকেয়া' : 'Balance Due'}
                      </p>
                      <p className="text-sm font-bold font-mono text-amber-700 dark:text-amber-400">
                        ৳{inspectedStudentFeeAccount.totalBalance.toLocaleString()}
                      </p>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
                    <table className="w-full min-w-[680px] text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <tr>
                          <th className="py-2.5 px-3 font-medium">Receipt</th>
                          <th className="py-2.5 px-3 font-medium">Fee &amp; Period</th>
                          <th className="py-2.5 px-3 font-medium text-right">Due</th>
                          <th className="py-2.5 px-3 font-medium text-right">Paid</th>
                          <th className="py-2.5 px-3 font-medium">Status</th>
                          <th className="py-2.5 px-3 font-medium text-right">
                            {lang === 'bn' ? 'রসিদ (PDF / প্রিন্ট)' : 'Receipt & Actions'}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {inspectedStudentFeeAccount.fees.map((f) => {
                          const balance = Math.max(
                            0,
                            (f.amountDue || 0) - (f.discount || 0) + (f.fine || 0) - (f.amountPaid || 0)
                          );
                          const canEditFee = isAdmin || f.status !== 'Paid';
                          return (
                            <tr key={f.id}>
                              <td className="py-2.5 px-3 font-mono">{f.receiptNo || '-'}</td>
                              <td className="py-2.5 px-3">
                                {f.feeType} · {f.monthLabel}
                                {f.subject ? ` · ${f.subject}` : ''}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                                <p>৳{f.amountDue}</p>
                                {balance > 0 && (
                                  <p className="text-[10px] text-amber-700 dark:text-amber-400">
                                    {lang === 'bn' ? `বকেয়া ৳${balance}` : `Bal ৳${balance}`}
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                                ৳{f.amountPaid}
                              </td>
                              <td
                                className={`py-2.5 px-3 font-semibold ${
                                  f.status === 'Paid'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : f.status === 'Partial'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : 'text-rose-700 dark:text-rose-400'
                                }`}
                              >
                                {f.status}
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleDownloadPdf(f)}
                                    disabled={downloadingPdfId === f.id}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-900 text-white hover:bg-emerald-800 text-[11px] font-medium disabled:opacity-50"
                                  >
                                    <Download className="w-3 h-3" />
                                    <span>{downloadingPdfId === f.id ? '...' : 'PDF'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setActiveReceipt(f)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-medium"
                                  >
                                    <FileText className="w-3 h-3" />
                                    <span>{lang === 'bn' ? 'প্রিন্ট' : 'Receipt'}</span>
                                  </button>
                                  {canEditFee && (
                                    <button
                                      type="button"
                                      onClick={() => openEditFee(f)}
                                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-medium"
                                    >
                                      <Edit3 className="w-3 h-3" />
                                      <span>{balance > 0 ? (lang === 'bn' ? 'বকেয়া' : 'Pay') : t('edit')}</span>
                                    </button>
                                  )}
                                  {isAdmin &&
                                    (confirmDeleteFeeId === f.id ? (
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          disabled={saving}
                                          onClick={() => void handleDeleteFee(f)}
                                          className="px-2 py-1 rounded-md bg-rose-700 text-white text-[11px]"
                                        >
                                          {lang === 'bn' ? 'হ্যাঁ' : 'Yes'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteFeeId(null)}
                                          className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px]"
                                        >
                                          {t('cancel')}
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteFeeId(f.id)}
                                        title={t('delete')}
                                        className="p-1.5 rounded-md hover:bg-rose-50 text-rose-600"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    ))}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                        {inspectedStudentFeeAccount.fees.length === 0 && (
                          <tr>
                            <td colSpan={6} className="py-8 text-center text-slate-500">
                              {lang === 'bn'
                                ? 'এই শিক্ষার্থীর কোনো ফি রেকর্ড এখনও যুক্ত হয়নি।'
                                : 'No fee records found for this student.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            <form
              onSubmit={handleAddLedger}
              className="p-5 sm:p-6 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 text-xs no-print"
            >
              <div>
                <label className="block mb-1 font-medium">Type</label>
                <select
                  value={ledgerType}
                  onChange={(e) => setLedgerType(e.target.value as 'Income' | 'Expense')}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="Income">Income</option>
                  <option value="Expense">Expense</option>
                </select>
              </div>
              <div>
                <label className="block mb-1 font-medium">Category</label>
                <input
                  required
                  value={ledgerCategory}
                  onChange={(e) => setLedgerCategory(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Description</label>
                <input
                  required
                  value={ledgerDescription}
                  onChange={(e) => setLedgerDescription(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Amount (৳)</label>
                <input
                  type="number"
                  min={0}
                  value={ledgerAmount}
                  onChange={(e) => setLedgerAmount(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div className="flex items-end gap-2">
                <select
                  value={accountType}
                  onChange={(e) => setAccountType(e.target.value as 'Cash' | 'Bank')}
                  className="px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank</option>
                </select>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800"
                >
                  {t('save')}
                </button>
              </div>
            </form>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto print-card">
              <table className="w-full min-w-[700px] text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-3 px-4 font-medium">Date</th>
                    <th className="py-3 px-4 font-medium">Type</th>
                    <th className="py-3 px-4 font-medium">Category &amp; Details</th>
                    <th className="py-3 px-4 font-medium">Account</th>
                    <th className="py-3 px-4 font-medium text-right">Amount</th>
                    <th className="py-3 px-4 font-medium text-right no-print">
                      {lang === 'bn' ? 'ইডিট / ডিলিট' : 'Action'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {ledger.map((l) => (
                    <tr key={l.id}>
                      <td className="py-3 px-4 font-mono">{l.date}</td>
                      <td
                        className={`py-3 px-4 font-semibold ${
                          l.type === 'Income'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {l.type}
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold">{l.category}</p>
                        <p className="text-slate-500">{l.description}</p>
                      </td>
                      <td className="py-3 px-4">{l.accountType}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                        ৳{l.amount.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right no-print whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditLedger(l)}
                            title={t('edit')}
                            className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          {confirmDeleteLedgerId === l.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void handleDeleteLedger(l)}
                                className="px-2 py-1 rounded-md bg-rose-700 text-white text-[11px]"
                              >
                                {lang === 'bn' ? 'নিশ্চিত' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteLedgerId(null)}
                                className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px]"
                              >
                                {t('cancel')}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteLedgerId(l.id)}
                              title={t('delete')}
                              className="p-1.5 rounded-md hover:bg-rose-50 text-rose-600"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {ledger.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-500">
                        {lang === 'bn' ? 'দৈনিক ক্যাশবুকে কোনো এন্ট্রি নেই।' : 'No cashbook entries recorded yet.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Collect Partial Payment / Edit Student Fee Modal */}
      {editingFee && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 no-print">
          <form
            onSubmit={handleSaveEditFee}
            className="max-w-md w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                  {lang === 'bn' ? 'আংশিক পেমেন্ট / ফি সম্পাদনা' : 'Collect Due / Edit Fee'}
                </h3>
                <p className="text-slate-500 font-mono">
                  {editingFee.studentNameBn} · {editingFee.receiptNo || editingFee.studentCode}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingFee(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 flex justify-between font-mono">
              <span>{lang === 'bn' ? 'পূর্বের পরিশোধ:' : 'Already Paid:'}</span>
              <strong>৳{editingFee.amountPaid}</strong>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {isAdmin && (
                <div>
                  <label className="block mb-1 font-medium">
                    {lang === 'bn' ? 'নির্ধারিত ফি (৳)' : 'Amount Due (৳)'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={editFeeDue}
                    onChange={(e) => setEditFeeDue(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                  />
                </div>
              )}
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'ছাড় (৳)' : 'Discount (৳)'}
                </label>
                <input
                  type="number"
                  min={0}
                  value={editFeeDiscount}
                  onChange={(e) => setEditFeeDiscount(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'নতুন জমা (৳)' : 'Additional Payment Now (৳)'}
                </label>
                <input
                  type="number"
                  min={0}
                  value={editFeeAddPaid}
                  onChange={(e) => setEditFeeAddPaid(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'পেমেন্ট মাধ্যম' : 'Payment Method'}
                </label>
                <select
                  value={editFeeMethod}
                  onChange={(e) => setEditFeeMethod(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank / Mobile Banking</option>
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingFee(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                {saving ? '...' : t('save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Daily Cashbook Entry Modal */}
      {editingLedger && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 no-print">
          <form
            onSubmit={handleSaveEditLedger}
            className="max-w-md w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                {lang === 'bn' ? 'ক্যাশবুক এন্ট্রি ইডিট করুন' : 'Edit Cashbook Entry'}
              </h3>
              <button
                type="button"
                onClick={() => setEditingLedger(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block mb-1 font-medium">Type</label>
                <select
                  value={editLedgerType}
                  onChange={(e) => setEditLedgerType(e.target.value as 'Income' | 'Expense')}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="Income">Income</option>
                  <option value="Expense">Expense</option>
                </select>
              </div>
              <div>
                <label className="block mb-1 font-medium">Account</label>
                <select
                  value={editLedgerAccount}
                  onChange={(e) => setEditLedgerAccount(e.target.value as 'Cash' | 'Bank')}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="Cash">Cash</option>
                  <option value="Bank">Bank</option>
                </select>
              </div>
              <div>
                <label className="block mb-1 font-medium">Date</label>
                <input
                  type="date"
                  required
                  value={editLedgerDate}
                  onChange={(e) => setEditLedgerDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Amount (৳)</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={editLedgerAmount}
                  onChange={(e) => setEditLedgerAmount(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block mb-1 font-medium">Category</label>
                <input
                  required
                  value={editLedgerCategory}
                  onChange={(e) => setEditLedgerCategory(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block mb-1 font-medium">Description</label>
                <input
                  required
                  value={editLedgerDescription}
                  onChange={(e) => setEditLedgerDescription(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block mb-1 font-medium">Reference No</label>
                <input
                  value={editLedgerRef}
                  onChange={(e) => setEditLedgerRef(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingLedger(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                {saving ? '...' : t('save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Super Admin Clear All Accounts Confirmation Modal */}
      {purgeModalOpen && isSuperAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 no-print">
          <div className="max-w-md w-full rounded-2xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900 p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-rose-700 dark:text-rose-400">
                <ShieldAlert className="w-5 h-5" />
                <h3 className="text-sm font-bold">
                  {lang === 'bn'
                    ? 'Super Admin — সকল হিসাব মুছুন'
                    : 'Super Admin — Clear All Accounts'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPurgeModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-900 dark:text-rose-200 leading-relaxed">
              {lang === 'bn'
                ? `সতর্কতা: এটি ${fees.length}টি শিক্ষার্থী ফি রেকর্ড এবং ${ledger.length}টি দৈনিক ক্যাশবুক এন্ট্রি স্থায়ীভাবে মুছে ফেলবে।`
                : `Warning: This will permanently delete all ${fees.length} student fee records and ${ledger.length} daily cashbook entries.`}
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 space-y-1.5 text-slate-700 dark:text-slate-300 leading-relaxed">
              <p className="font-semibold text-slate-900 dark:text-white">
                {lang === 'bn'
                  ? 'স্থায়ীভাবে মুছে ফেলার অনুমোদন'
                  : 'Super Admin Confirmation'}
              </p>
              <p>
                {lang === 'bn'
                  ? 'আপনি বর্তমানে Super Admin হিসেবে লগইন করা আছেন। নিচের বাটনে ক্লিক করলে সকল ফি ও ক্যাশবুক রেকর্ড মুছে ফেলা হবে।'
                  : 'You are authorized as Primary Super Admin. Click below to permanently clear all fee and cashbook records.'}
              </p>
              {user.email && (
                <p className="font-mono text-[11px] text-emerald-800 dark:text-emerald-400 pt-1">
                  Super Admin: {user.email}
                </p>
              )}
            </div>

            {purgeError && <p className="text-rose-600 font-medium">{purgeError}</p>}

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPurgeModalOpen(false)}
                disabled={purgeBusy}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-50"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handlePurgeAllRecords()}
                disabled={purgeBusy}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-700 text-white font-semibold hover:bg-rose-600 disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
                {purgeBusy
                  ? lang === 'bn'
                    ? 'মুছে ফেলা হচ্ছে...'
                    : 'Clearing...'
                  : lang === 'bn'
                    ? 'সকল হিসাব স্থায়ীভাবে মুছুন'
                    : 'Permanently Clear All Records'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Printable & Downloadable Official Fee Receipt Modal */}
      {activeReceipt && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-xl w-full max-h-[92vh] overflow-y-auto rounded-2xl bg-white text-slate-900 border border-slate-200 p-6 space-y-5 print-card">
            <div className="flex items-start justify-between gap-4 no-print">
              <h2 className="text-sm font-bold text-slate-900">
                {lang === 'bn' ? 'অফিসিয়াল ফি রসিদ' : 'Official Fee Receipt'}
              </h2>
              <button
                type="button"
                onClick={() => setActiveReceipt(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="border-2 border-emerald-900 rounded-xl p-6 space-y-5 bg-white">
              <div className="text-center border-b border-slate-200 pb-4 space-y-1">
                <h3 className="text-lg font-bold text-emerald-950">{settings.nameBn}</h3>
                <p className="text-xs font-semibold text-slate-700">{settings.nameEn}</p>
                <p className="text-[11px] text-slate-500">
                  {settings.addressBn || settings.addressEn} · EIIN {settings.eiin}
                </p>
                <div className="pt-2">
                  <span className="inline-block px-4 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-900">
                    {lang === 'bn' ? 'বেতন ও ফি প্রদানের রসিদ' : 'FEE PAYMENT RECEIPT'}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between text-xs font-mono text-slate-600">
                <span>
                  {lang === 'bn' ? 'রসিদ নং:' : 'Receipt:'} <strong>{activeReceipt.receiptNo}</strong>
                </span>
                <span>
                  {lang === 'bn' ? 'তারিখ:' : 'Date:'} <strong>{activeReceipt.paidDate || '-'}</strong>
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                <div>
                  <p className="text-slate-500">{lang === 'bn' ? 'শিক্ষার্থীর নাম' : 'Student'}</p>
                  <p className="font-bold text-slate-900">
                    {activeReceipt.studentNameBn} ({activeReceipt.studentNameEn})
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">{lang === 'bn' ? 'আইডি ও শ্রেণি' : 'ID & Class'}</p>
                  <p className="font-mono font-semibold text-slate-900">
                    {activeReceipt.studentCode} · {activeReceipt.className}
                  </p>
                </div>
              </div>

              <table className="w-full text-xs border border-slate-200">
                <thead className="bg-slate-900 text-white">
                  <tr>
                    <th className="py-2 px-3 text-left">{lang === 'bn' ? 'বিবরণ' : 'Description'}</th>
                    <th className="py-2 px-3 text-right">{lang === 'bn' ? 'টাকা' : 'Amount'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <tr>
                    <td className="py-2 px-3">
                      {activeReceipt.feeType} — {activeReceipt.monthLabel}
                      {activeReceipt.subject ? ` (${activeReceipt.subject})` : ''}
                    </td>
                    <td className="py-2 px-3 text-right font-mono">৳{activeReceipt.amountDue}</td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3">{lang === 'bn' ? 'ছাড় / ডিসকাউন্ট' : 'Discount'}</td>
                    <td className="py-2 px-3 text-right font-mono">- ৳{activeReceipt.discount}</td>
                  </tr>
                  <tr className="font-bold bg-emerald-50 text-emerald-950">
                    <td className="py-2.5 px-3">{lang === 'bn' ? 'পরিশোধিত' : 'Amount Paid'}</td>
                    <td className="py-2.5 px-3 text-right font-mono">৳{activeReceipt.amountPaid}</td>
                  </tr>
                  <tr className="font-semibold">
                    <td className="py-2 px-3">{lang === 'bn' ? 'বকেয়া' : 'Balance Due'}</td>
                    <td className="py-2 px-3 text-right font-mono">
                      ৳{Math.max(0, activeReceipt.amountDue - activeReceipt.discount - activeReceipt.amountPaid)}
                    </td>
                  </tr>
                </tbody>
              </table>

              <div className="pt-4 flex items-end justify-between text-xs">
                <div className="px-3 py-1 rounded border-2 border-emerald-700 text-emerald-800 font-bold">
                  {activeReceipt.status.toUpperCase()} ({activeReceipt.paymentMethod || 'Cash'})
                </div>
                <div className="text-center">
                  <div className="w-40 border-t border-slate-400 pt-1 text-[11px] text-slate-600">
                    {lang === 'bn' ? 'আদায়কারীর স্বাক্ষর' : 'Collector Signature'}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 no-print">
              <button
                type="button"
                onClick={() => void handleDownloadPdf(activeReceipt)}
                disabled={downloadingPdfId === activeReceipt.id}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                {lang === 'bn' ? 'PDF ডাউনলোড করুন' : 'Download PDF'}
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 text-slate-800 text-xs font-medium hover:bg-slate-50"
              >
                <Printer className="w-4 h-4" />
                {lang === 'bn' ? 'প্রিন্ট করুন' : 'Print Receipt'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
