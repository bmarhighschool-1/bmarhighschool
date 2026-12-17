import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Plus,
  Search,
  Edit3,
  Trash2,
  X,
  QrCode,
  Eye,
  EyeOff,
  Send,
  ClipboardCheck,
  CheckCircle2,
} from 'lucide-react';
import { doc, getDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  provisionPortalFirebaseAccount,
  validatePortalUserId,
  type ProvisionPortalAccountResult,
} from '../../lib/firebase';
import { useT } from '../../i18n/translations';
import {
  formatWhatsappTemplate,
  getAllConfiguredSubjects,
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
import {
  getCategoryLabel,
  hasPermission,
  mapTeacherCategoryToUserRole,
} from '../../lib/permissions';
import { enqueueOperation, type SecondaryWriteSpec } from '../../lib/offlineSync';
import { CloudinaryImageUpload } from '../CloudinaryImageUpload';
import { StandardIdCard } from '../StandardIdCard';
import { MessengerPushCard } from '../MessengerPushCard';
import { downloadIdCardA4SheetPdf } from '../../lib/idCardPdf';
import { isValidWhatsappPhone, pickValidPhone } from '../../lib/phone';
import type {
  Language,
  QrToken,
  SchoolMessage,
  SchoolSettings,
  StudentPrivateRecord,
  TeacherPrivateRecord,
  TeacherRoleType,
  UserAccount,
} from '../../types/school';

interface TeachersViewProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  teachers: TeacherPrivateRecord[];
  students?: StudentPrivateRecord[];
  qrTokens: QrToken[];
  messages: SchoolMessage[];
  portalToken?: string | null;
  isOffline?: boolean;
  onPortalSyncSuccess?: () => void | Promise<void>;
  onPendingChanged?: () => void | Promise<void>;
  onLocalTeachersChange?: React.Dispatch<React.SetStateAction<TeacherPrivateRecord[]>>;
  onLocalQrTokensChange?: React.Dispatch<React.SetStateAction<QrToken[]>>;
  onOpenSettings: () => void;
  onStartDailyEval?: (subject?: string, classSection?: string) => void;
}

export const TeachersView: React.FC<TeachersViewProps> = ({
  lang,
  user,
  settings,
  teachers,
  students = [],
  qrTokens,
  messages,
  portalToken,
  isOffline = false,
  onPortalSyncSuccess,
  onPendingChanged,
  onLocalTeachersChange,
  onLocalQrTokensChange,
  onOpenSettings,
  onStartDailyEval,
}) => {
  const t = useT(lang);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | TeacherRoleType>('all');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<TeacherPrivateRecord | null>(null);
  const [selectedTeacher, setSelectedTeacher] = useState<TeacherPrivateRecord | null>(null);
  const [profileTab, setProfileTab] = useState<'biodata' | 'idcard' | 'message'>('biodata');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [exportingBatchCards, setExportingBatchCards] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [showPortalPassword, setShowPortalPassword] = useState(false);
  const [studentLinkSearch, setStudentLinkSearch] = useState('');

  // Message compose state
  const [msgSubject, setMsgSubject] = useState('');
  const [msgBody, setMsgBody] = useState('');
  const [msgSendWa, setMsgSendWa] = useState(false);
  const [msgStatus, setMsgStatus] = useState<string | null>(null);

  const [form, setForm] = useState({
    teacherCode: '',
    roleType: 'teacher' as TeacherRoleType,
    nameBn: '',
    nameEn: '',
    designationBn: '',
    designationEn: '',
    subject: '',
    qualification: '',
    experience: '',
    joiningDate: '',
    bloodGroup: '',
    dob: '',
    nidNumber: '',
    address: '',
    bioBn: '',
    bioEn: '',
    phone: '',
    email: '',
    facebookProfileUrl: '',
    salaryAmount: 30000,
    assignedClassesText: 'Class 9 - A, Class 10 - A',
    linkedStudentIds: [] as string[],
    portalUserId: '',
    portalPassword: '',
    photoUrl: '',
    cloudinaryPublicId: '',
    status: 'Active' as 'Active' | 'OnLeave' | 'Inactive',
  });

  const canManageTeachers = hasPermission(user, settings, 'teachers_manage');
  const isSuperAdmin = user.role === 'super_admin';
  const effectiveOffline = isOffline || (typeof navigator !== 'undefined' && !navigator.onLine);

  const activeToken = selectedTeacher
    ? qrTokens.find((q) => q.studentId === selectedTeacher.id && q.active)
    : undefined;

  useEffect(() => {
    if (!activeToken) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(activeToken.token, { width: 380, margin: 2 })
      .then((u) => setQrDataUrl(u))
      .catch(() => setQrDataUrl(''));
  }, [activeToken]);

  const filtered = teachers.filter((item) => {
    if (roleFilter !== 'all' && item.roleType !== roleFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      item.nameBn.toLowerCase().includes(q) ||
      item.nameEn.toLowerCase().includes(q) ||
      item.teacherCode.toLowerCase().includes(q) ||
      item.subject.toLowerCase().includes(q) ||
      (item.qualification || '').toLowerCase().includes(q)
    );
  });

  const openCreate = () => {
    setEditing(null);
    setFormError(null);
    setShowPortalPassword(false);
    setStudentLinkSearch('');
    const nextNum = String(teachers.length + 101);
    const code = `TCH-${nextNum}`;
    setForm({
      teacherCode: code,
      roleType: 'teacher',
      nameBn: '',
      nameEn: '',
      designationBn: 'সহকারী শিক্ষক',
      designationEn: 'Assistant Teacher',
      subject: 'গণিত',
      qualification: '',
      experience: '',
      joiningDate: new Date().toISOString().slice(0, 10),
      bloodGroup: 'O+',
      dob: '',
      nidNumber: '',
      address: '',
      bioBn: '',
      bioEn: '',
      phone: '',
      email: '',
      facebookProfileUrl: '',
      salaryAmount: 30000,
      assignedClassesText: 'Class 9 - A',
      linkedStudentIds: [],
      portalUserId: code,
      portalPassword: '',
      photoUrl: '',
      cloudinaryPublicId: '',
      status: 'Active',
    });
    setShowModal(true);
  };

  const openEdit = (item: TeacherPrivateRecord) => {
    setEditing(item);
    setFormError(null);
    setShowPortalPassword(false);
    setStudentLinkSearch('');
    setForm({
      teacherCode: item.teacherCode,
      roleType: item.roleType,
      nameBn: item.nameBn,
      nameEn: item.nameEn,
      designationBn: item.designationBn,
      designationEn: item.designationEn,
      subject: item.subject,
      qualification: item.qualification || '',
      experience: item.experience || '',
      joiningDate: item.joiningDate || '',
      bloodGroup: item.bloodGroup || '',
      dob: item.dob || '',
      nidNumber: item.nidNumber || '',
      address: item.address || '',
      bioBn: item.bioBn || '',
      bioEn: item.bioEn || '',
      phone: item.phone === '+8801' ? '' : item.phone,
      email: item.email || '',
      facebookProfileUrl: item.facebookProfileUrl || '',
      salaryAmount: item.salaryAmount ?? 0,
      assignedClassesText: (item.assignedClasses || []).join(', '),
      linkedStudentIds: Array.isArray(item.linkedStudentIds) ? item.linkedStudentIds : [],
      portalUserId: item.portalUserId || item.teacherCode,
      portalPassword: '',
      photoUrl: item.photoUrl || '',
      cloudinaryPublicId: item.cloudinaryPublicId || '',
      status: item.status,
    });
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (form.roleType === 'super_admin' && !isSuperAdmin) {
      setFormError(
        lang === 'bn'
          ? 'শুধুমাত্র Super Admin নতুন Super/System Admin তৈরি বা সম্পাদনা করতে পারেন।'
          : 'Only Super Admin can create or edit Super/System Admin accounts.'
      );
      return;
    }

    if (!editing && form.roleType === 'parent') {
      setFormError(
        lang === 'bn'
          ? 'অভিভাবক অ্যাকাউন্ট শুধুমাত্র শিক্ষার্থী (Students) ভর্তি ফর্ম থেকে তৈরি করা যাবে।'
          : 'Guardian accounts can only be created from the Student admission form.'
      );
      return;
    }

    const idValidation = validatePortalUserId(form.portalUserId, lang);
    if (!idValidation.ok) {
      setFormError(idValidation.error);
      return;
    }
    const trimmedPortalId = idValidation.userId;
    const trimmedPassword = form.portalPassword.trim();
    const needsNewAuthAccount = !editing || !editing.ownerUid;
    const wantsCredentialChange = Boolean(
      editing?.ownerUid &&
        (trimmedPassword.length > 0 ||
          (editing.portalUserId && trimmedPortalId !== editing.portalUserId))
    );

    if (form.roleType !== 'scanner' && !isValidWhatsappPhone(form.phone)) {
      setFormError(
        lang === 'bn'
          ? 'সঠিক মোবাইল / WhatsApp নম্বর দিন (যেমন: 017XXXXXXXX বা +88017XXXXXXXX)।'
          : 'Please enter a valid full phone / WhatsApp number (e.g. 017XXXXXXXX).'
      );
      return;
    }
    if (needsNewAuthAccount && trimmedPassword.length < 6) {
      setFormError(
        lang === 'bn'
          ? 'Firebase Auth অ্যাকাউন্ট তৈরির জন্য কমপক্ষে ৬ অক্ষরের পোর্টাল পাসওয়ার্ড দিন।'
          : 'A portal password (min 6 characters) is required to create the Firebase Auth account.'
      );
      return;
    }
    if (trimmedPassword.length > 0 && trimmedPassword.length < 6) {
      setFormError(
        lang === 'bn'
          ? 'পোর্টাল পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।'
          : 'Portal password must be at least 6 characters.'
      );
      return;
    }
    if (effectiveOffline && (needsNewAuthAccount || wantsCredentialChange)) {
      setFormError(
        lang === 'bn'
          ? 'অফলাইন অবস্থায় নতুন User ID ও পাসওয়ার্ড দিয়ে Firebase Auth অ্যাকাউন্ট তৈরি বা পরিবর্তন করা যাবে না। অনুগ্রহ করে ইন্টারনেট সংযোগ চালু করে আবার চেষ্টা করুন।'
          : 'Cannot create or update Firebase Auth accounts while offline. Please connect to the internet and try again.'
      );
      return;
    }

    setSaving(true);
    try {
      const id = editing ? editing.id : `tch_${Date.now()}`;
      const assignedClasses = form.assignedClassesText
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
        .slice(0, 10);

      const portalRole = mapTeacherCategoryToUserRole(form.roleType);
      const linkedStudentsClean = form.roleType === 'parent' ? form.linkedStudentIds : [];

      const isAdminUser = user.role === 'super_admin' || user.role === 'school_admin';
      const fallbackDesignationBn = form.designationBn.trim() || getCategoryLabel(form.roleType, 'bn');
      const fallbackDesignationEn = form.designationEn.trim() || getCategoryLabel(form.roleType, 'en');
      const resolvedPhone =
        pickValidPhone(form.phone) || form.phone.trim() || (form.roleType === 'scanner' ? 'N/A' : '');

      const privatePayload: Record<string, unknown> = {
        teacherCode: form.teacherCode.trim().slice(0, 40),
        roleType: form.roleType,
        nameBn: form.nameBn.trim().slice(0, 160),
        nameEn: form.nameEn.trim().slice(0, 160),
        designationBn: fallbackDesignationBn.slice(0, 120),
        designationEn: fallbackDesignationEn.slice(0, 120),
        subject: (form.subject.trim() || getCategoryLabel(form.roleType, 'en')).slice(0, 120),
        qualification: form.qualification.trim().slice(0, 200),
        experience: form.experience.trim().slice(0, 200),
        joiningDate: form.joiningDate.trim().slice(0, 20),
        bloodGroup: form.bloodGroup.trim().slice(0, 10),
        dob: form.dob.trim().slice(0, 20),
        nidNumber: form.nidNumber.trim().slice(0, 60),
        address: form.address.trim().slice(0, 300),
        bioBn: form.bioBn.trim().slice(0, 400),
        bioEn: form.bioEn.trim().slice(0, 400),
        portalUserId: trimmedPortalId,
        phone: resolvedPhone.slice(0, 40),
        email: form.email.trim().slice(0, 160),
        facebookProfileUrl: form.facebookProfileUrl.trim().slice(0, 300),
        assignedClasses,
        linkedStudentIds: linkedStudentsClean,
        photoUrl: form.photoUrl.trim(),
        cloudinaryPublicId: form.cloudinaryPublicId.trim(),
        status: form.status,
      };
      if (isAdminUser || !editing) {
        privatePayload.salaryAmount = Math.max(0, Number(form.salaryAmount) || 0);
      } else if (editing.salaryAmount !== undefined) {
        privatePayload.salaryAmount = editing.salaryAmount;
      }

      const hasExistingQr = qrTokens.some((q) => q.studentId === id && q.active);
      const qrTokenId = `QR_${(form.teacherCode.replace(/[^a-zA-Z0-9]/g, '_') || 'STAFF').slice(0, 40)}_${Date.now().toString(36)}`;
      const qrPayload =
        !editing || !hasExistingQr
          ? {
              id: qrTokenId,
              token: qrTokenId,
              holderType: form.roleType,
              studentId: id,
              studentCode: privatePayload.teacherCode,
              nameBn: privatePayload.nameBn,
              nameEn: privatePayload.nameEn,
              className: (form.roleType === 'teacher' ? 'Faculty' : getCategoryLabel(form.roleType, 'en')).slice(0, 40),
              section: String(privatePayload.subject).slice(0, 35) || 'General',
              roll: String(privatePayload.teacherCode).slice(0, 20) || 'STAFF',
              designationBn: privatePayload.designationBn,
              designationEn: privatePayload.designationEn,
              subject: privatePayload.subject,
              ownerUid: editing?.ownerUid || '',
              photoUrl: privatePayload.photoUrl,
              active: true,
            }
          : undefined;

      if (portalToken) {
        const resp = await fetch('/api/portal/teachers', {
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
            qrToken: qrPayload,
            portalCredential: trimmedPortalId
              ? {
                  userId: trimmedPortalId,
                  password: trimmedPassword || undefined,
                  role: portalRole,
                  displayName: form.nameBn.trim() || form.nameEn.trim(),
                  subject: form.subject.trim(),
                  linkedStudentIds: linkedStudentsClean,
                }
              : undefined,
          }),
        });
        const respJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (!resp.ok || !respJson.ok) {
          setFormError(respJson.error || 'Failed to save staff/teacher record.');
          setSaving(false);
          return;
        }
        await onPortalSyncSuccess?.();
        setShowModal(false);
        return;
      }

      // অফলাইন মোডে pending_ops কিউতে সংরক্ষণ ও লোকাল স্টেট আপডেট
      if (effectiveOffline) {
        const secondaryWrites: SecondaryWriteSpec[] = [
          {
            collection: 'teacher_public_profiles',
            docId: id,
            data: {
              teacherCode: privatePayload.teacherCode,
              roleType: form.roleType,
              nameBn: privatePayload.nameBn,
              nameEn: privatePayload.nameEn,
              designationBn: privatePayload.designationBn,
              designationEn: privatePayload.designationEn,
              subject: privatePayload.subject,
              qualification: privatePayload.qualification,
              experience: privatePayload.experience,
              joiningDate: privatePayload.joiningDate,
              bioBn: privatePayload.bioBn,
              bioEn: privatePayload.bioEn,
              photoUrl: privatePayload.photoUrl,
              cloudinaryPublicId: privatePayload.cloudinaryPublicId,
              assignedClasses,
              status:
                form.status === 'Active' && (form.roleType === 'scanner' || form.roleType === 'parent')
                  ? 'Inactive'
                  : privatePayload.status,
              updatedBy: user.uid,
            },
          },
        ];

        if (qrPayload) {
          const { id: _dropQrId, ...qrFirestoreFields } = qrPayload;
          void _dropQrId;
          secondaryWrites.push({
            collection: 'qr_tokens',
            docId: qrTokenId,
            data: {
              ...qrFirestoreFields,
              createdBy: user.uid,
            },
          });
        }

        await enqueueOperation({
          type: 'teacher',
          action: editing ? 'update' : 'create',
          docId: id,
          payload: {
            ...privatePayload,
            createdBy: editing?.createdBy || user.uid,
            updatedBy: user.uid,
          },
          secondaryWrites,
        });

        const nextTeacherRecord: TeacherPrivateRecord = {
          ...(editing || ({} as TeacherPrivateRecord)),
          ...(privatePayload as unknown as TeacherPrivateRecord),
          id,
        };

        onLocalTeachersChange?.((prev) => {
          const exists = prev.some((item) => item.id === id);
          if (exists) {
            return prev.map((item) => (item.id === id ? nextTeacherRecord : item));
          }
          return [nextTeacherRecord, ...prev];
        });

        if (qrPayload) {
          onLocalQrTokensChange?.((prev) => [
            {
              ...(qrPayload as unknown as QrToken),
              id: qrTokenId,
            },
            ...prev,
          ]);
        }

        if (selectedTeacher?.id === id) {
          setSelectedTeacher(nextTeacherRecord);
        }

        await onPendingChanged?.();
        setShowModal(false);
        return;
      }

      if (!isAdminUser && needsNewAuthAccount) {
        setFormError(
          lang === 'bn'
            ? 'নতুন শিক্ষক বা কর্মচারীর Firebase Auth অ্যাকাউন্ট তৈরি করতে School Admin বা Super Admin হিসেবে লগইন করুন।'
            : 'Only School Admin or Super Admin can create Firebase Auth accounts for teachers/staff.'
        );
        setSaving(false);
        return;
      }

      if (wantsCredentialChange) {
        setFormError(
          lang === 'bn'
            ? 'ইতিমধ্যে তৈরি Firebase Auth অ্যাকাউন্টের User ID বা পাসওয়ার্ড এখান থেকে পরিবর্তন করা যাবে না। অনুগ্রহ করে পুরনো User ID অপরিবর্তিত রাখুন ও পাসওয়ার্ড খালি রাখুন, অথবা Firebase Console থেকে পাসওয়ার্ড রিসেট করুন।'
            : 'Cannot change the User ID or password of an already-linked Firebase Auth account here. Leave password blank and keep User ID unchanged, or reset via Firebase Console.'
        );
        setSaving(false);
        return;
      }

      let staffUid = editing?.ownerUid || '';
      let provisionResult: ProvisionPortalAccountResult | null = null;

      if (needsNewAuthAccount) {
        const idToken = await auth?.currentUser?.getIdToken().catch(() => null);
        try {
          provisionResult = await provisionPortalFirebaseAccount({
            rawUserId: trimmedPortalId,
            password: trimmedPassword,
            displayName: form.nameBn.trim() || form.nameEn.trim() || trimmedPortalId,
            role: portalRole,
            lang,
            idToken,
          });
          staffUid = provisionResult.uid;
          privatePayload.portalUserId = provisionResult.userId;
        } catch (authErr) {
          setFormError(
            authErr instanceof Error
              ? authErr.message
              : lang === 'bn'
                ? 'Firebase Auth অ্যাকাউন্ট তৈরি ব্যর্থ হয়েছে।'
                : 'Failed to create Firebase Auth account.'
          );
          setSaving(false);
          return;
        }
      }

      if (staffUid) {
        privatePayload.ownerUid = staffUid;
        if (qrPayload) {
          qrPayload.ownerUid = staffUid;
        }
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();
      const displayNameClean = (
        form.nameBn.trim() ||
        form.nameEn.trim() ||
        trimmedPortalId
      ).slice(0, 160);
      const cleanPhotoUrl =
        form.photoUrl.trim() &&
        (/^https?:\/\//i.test(form.photoUrl.trim()) || form.photoUrl.trim().startsWith('/src/assets/'))
          ? form.photoUrl.trim()
          : '';
      const targetAccountStatus = form.status === 'Inactive' ? 'disabled' : 'active';

      if (provisionResult && staffUid) {
        if (provisionResult.needsClientUserDocWrite) {
          const userDocPayload: Record<string, unknown> = {
            uid: staffUid,
            userId: provisionResult.userId.slice(0, 80),
            displayName: displayNameClean,
            email: provisionResult.email,
            role: portalRole,
            assignmentStatus: 'linked',
            isPrimarySuperAdmin: false,
            accountStatus: targetAccountStatus,
            emailVerified: false,
            providerId: 'password',
            linkedTeacherId: id,
            createdAt: now,
            updatedAt: now,
          };
          if (cleanPhotoUrl) {
            userDocPayload.photoUrl = cleanPhotoUrl;
          }
          batch.set(doc(db, 'users', staffUid), userDocPayload);

          if (portalRole === 'school_admin' || portalRole === 'super_admin') {
            batch.set(doc(db, 'admins', staffUid), {
              uid: staffUid,
              email: provisionResult.email,
              role: portalRole,
              createdAt: now,
            });
          }
        } else {
          batch.update(doc(db, 'users', staffUid), {
            userId: provisionResult.userId.slice(0, 80),
            displayName: displayNameClean,
            linkedTeacherId: id,
            assignmentStatus: 'linked',
            accountStatus: targetAccountStatus,
            updatedAt: now,
          });
        }
      } else if (editing && staffUid && isAdminUser) {
        const existingUserSnap = await getDoc(doc(db, 'users', staffUid)).catch(() => null);
        if (existingUserSnap?.exists()) {
          const existingUserData = existingUserSnap.data() as UserAccount;
          const canUpdateRole =
            !existingUserData.isPrimarySuperAdmin &&
            (existingUserData.role !== 'super_admin' || isSuperAdmin) &&
            (portalRole !== 'super_admin' || isSuperAdmin);

          const userUpdates: Record<string, unknown> = {
            displayName: displayNameClean,
            linkedTeacherId: id,
            assignmentStatus: 'linked',
            updatedAt: now,
          };
          if (cleanPhotoUrl) {
            userUpdates.photoUrl = cleanPhotoUrl;
          }
          if (!existingUserData.isPrimarySuperAdmin) {
            userUpdates.accountStatus = targetAccountStatus;
          }
          if (canUpdateRole && !(staffUid === user.uid && !isSuperAdmin)) {
            userUpdates.role = portalRole;
          }
          batch.update(doc(db, 'users', staffUid), userUpdates);

          const existingAdminSnap = await getDoc(doc(db, 'admins', staffUid)).catch(() => null);
          if (portalRole === 'school_admin' || portalRole === 'super_admin') {
            if (!existingAdminSnap?.exists()) {
              batch.set(doc(db, 'admins', staffUid), {
                uid: staffUid,
                email: existingUserData.email || form.email.trim() || `${trimmedPortalId.toLowerCase()}@provati.school`,
                role: portalRole,
                createdAt: now,
              });
            } else if (canUpdateRole) {
              batch.update(doc(db, 'admins', staffUid), { role: portalRole });
            }
          } else if (existingAdminSnap?.exists() && canUpdateRole && staffUid !== user.uid) {
            batch.delete(doc(db, 'admins', staffUid));
          }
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

      batch.set(doc(db, 'teachers', id), privatePayload);

      // Sync existing active QR token ownerUid if newly provisioned
      if (staffUid && editing && hasExistingQr) {
        qrTokens
          .filter((q) => q.studentId === id && q.active && q.ownerUid !== staffUid)
          .forEach((existingQr) => {
            batch.update(doc(db, 'qr_tokens', existingQr.id), {
              ownerUid: staffUid,
              updatedAt: now,
            });
          });
      }

      // Sync non-PII public biodata to directory (skip scanner device entries from public staff roster)
      batch.set(doc(db, 'teacher_public_profiles', id), {
        teacherCode: privatePayload.teacherCode,
        roleType: form.roleType,
        nameBn: privatePayload.nameBn,
        nameEn: privatePayload.nameEn,
        designationBn: privatePayload.designationBn,
        designationEn: privatePayload.designationEn,
        subject: privatePayload.subject,
        qualification: privatePayload.qualification,
        experience: privatePayload.experience,
        joiningDate: privatePayload.joiningDate,
        bioBn: privatePayload.bioBn,
        bioEn: privatePayload.bioEn,
        photoUrl: privatePayload.photoUrl,
        cloudinaryPublicId: privatePayload.cloudinaryPublicId,
        assignedClasses,
        status:
          form.status === 'Active' && (form.roleType === 'scanner' || form.roleType === 'parent')
            ? 'Inactive'
            : privatePayload.status,
        updatedBy: user.uid,
        updatedAt: now,
      });

      if (qrPayload) {
        const { id: _dropQrId, ...qrFirestoreFields } = qrPayload;
        void _dropQrId;
        batch.set(doc(db, 'qr_tokens', qrTokenId), {
          ...qrFirestoreFields,
          createdBy: user.uid,
          createdAt: now,
          updatedAt: now,
        });
      }

      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: editing ? 'UPDATE_TEACHER' : 'CREATE_TEACHER',
        module: 'teachers',
        targetId: id,
        summary: `${editing ? 'Updated' : 'Created'} ${form.roleType} ${form.nameEn} (${form.teacherCode})`,
        actorUid: user.uid,
        actorEmail: user.email,
        actorRole: user.role,
        createdAt: now,
      });

      await batch.commit();
      setShowModal(false);
    } catch (err) {
      if (effectiveOffline && editing?.ownerUid) {
        await enqueueOperation({
          type: 'teacher',
          action: 'update',
          docId: editing.id,
          payload: {
            teacherCode: form.teacherCode.trim(),
            roleType: form.roleType,
            nameBn: form.nameBn.trim(),
            nameEn: form.nameEn.trim(),
            designationBn: form.designationBn.trim(),
            designationEn: form.designationEn.trim(),
            subject: form.subject.trim(),
            phone: form.phone.trim(),
            status: form.status,
            createdBy: user.uid,
          },
        });
        await onPendingChanged?.();
        setShowModal(false);
      } else {
        handleFirestoreError(err, OperationType.WRITE, 'teachers');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRegenerateTeacherQr = async (item: TeacherPrivateRecord) => {
    const newToken = `QR_${item.teacherCode.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now().toString(36)}`;
    const qrTokenPayload = {
      id: newToken,
      token: newToken,
      holderType: item.roleType,
      studentId: item.id,
      studentCode: item.teacherCode,
      nameBn: item.nameBn,
      nameEn: item.nameEn,
      className: item.roleType === 'teacher' ? 'Faculty' : getCategoryLabel(item.roleType, 'en'),
      section: item.subject.slice(0, 35) || 'General',
      roll: item.teacherCode.slice(0, 20),
      designationBn: item.designationBn,
      designationEn: item.designationEn,
      subject: item.subject,
      ownerUid: item.ownerUid || '',
      photoUrl: item.photoUrl || '',
      active: true,
    };

    if (effectiveOffline && !portalToken) {
      const oldActiveTokens = qrTokens.filter((q) => q.studentId === item.id && q.active);
      const secondaryWrites: SecondaryWriteSpec[] = [
        ...oldActiveTokens.map((oldToken) => ({
          collection: 'qr_tokens',
          docId: oldToken.id,
          data: { active: false },
        })),
        {
          collection: 'qr_tokens',
          docId: newToken,
          data: {
            ...qrTokenPayload,
            createdBy: user.uid,
          },
        },
      ];

      await enqueueOperation({
        type: 'teacher',
        action: 'update',
        docId: item.id,
        payload: {
          updatedBy: user.uid,
          qrToken: newToken,
        },
        secondaryWrites,
      });

      onLocalQrTokensChange?.((prev) => [
        {
          ...(qrTokenPayload as unknown as QrToken),
          id: newToken,
        },
        ...prev.map((q) => (q.studentId === item.id ? { ...q, active: false } : q)),
      ]);

      await onPendingChanged?.();
      return;
    }

    try {
      if (portalToken) {
        const resp = await fetch('/api/portal/teachers', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({
            docId: item.id,
            payload: item,
            deactivatePreviousQr: true,
            qrToken: qrTokenPayload,
          }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || 'Failed to regenerate QR token.');
        }
        await onPortalSyncSuccess?.();
        return;
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();

      qrTokens
        .filter((q) => q.studentId === item.id && q.active)
        .forEach((oldToken) => {
          batch.update(doc(db, 'qr_tokens', oldToken.id), {
            active: false,
            updatedAt: now,
          });
        });

      batch.set(doc(db, 'qr_tokens', newToken), {
        ...qrTokenPayload,
        createdBy: user.uid,
        createdAt: now,
        updatedAt: now,
      });

      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: 'REGENERATE_STAFF_QR_TOKEN',
        module: 'qr_tokens',
        targetId: item.id,
        summary: `Issued new QR ID token ${newToken} for ${item.teacherCode}`,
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

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTeacher || !msgSubject.trim() || !msgBody.trim()) return;
    setSaving(true);
    setMsgStatus(null);
    try {
      if (portalToken) {
        const resp = await fetch('/api/portal/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${portalToken}`,
          },
          body: JSON.stringify({
            recipientType: selectedTeacher.roleType,
            recipientId: selectedTeacher.id,
            recipientName: lang === 'bn' ? selectedTeacher.nameBn : selectedTeacher.nameEn,
            recipientPhone: selectedTeacher.phone || '',
            subject: msgSubject.trim().slice(0, 160),
            body: msgBody.trim().slice(0, 1500),
            sendWhatsapp: msgSendWa,
          }),
        });
        const rJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (!resp.ok || !rJson.ok) {
          setMsgStatus(rJson.error || 'Failed to send message.');
          setSaving(false);
          return;
        }
        await onPortalSyncSuccess?.();
        setMsgSubject('');
        setMsgBody('');
        setMsgStatus(
          lang === 'bn' ? 'বার্তা সফলভাবে পাঠানো হয়েছে।' : 'Message delivered successfully.'
        );
        return;
      }

      const senderProfile = buildActorSenderProfile({
        user,
        teachers,
        lang,
      });
      const waAllowed = isWhatsappTemplateEnabled('directMessageBn', settings);
      const anyAllowed = isAnyChannelTemplateEnabled('directMessageBn', settings);
      const directMsgFormatted =
        formatWhatsappTemplate('directMessageBn', settings, {
          subject: msgSubject.trim(),
          body: msgBody.trim(),
          sender: senderProfile.senderName,
          recipient: selectedTeacher.nameBn || selectedTeacher.nameEn,
          school: settings.nameBn,
        }) || `[${msgSubject.trim()}] ${msgBody.trim()} — ${senderProfile.senderName}`;

      let waStatus: 'None' | 'Pending' | 'Sent' | 'Failed' =
        msgSendWa && waAllowed ? 'Pending' : 'None';
      let waErrReason = '';
      if (msgSendWa && selectedTeacher.phone && waAllowed) {
        const idToken = await auth.currentUser?.getIdToken().catch(() => null);
        if (idToken) {
          const waResp = await fetch('/api/whatsapp/dispatch', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              to: selectedTeacher.phone,
              message: directMsgFormatted,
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
        }
      }

      let msStatus: 'None' | 'Pending' | 'Sent' | 'Failed' =
        msgSendWa && anyAllowed && settings.messengerEnabled ? 'Pending' : 'None';
      let psStatus: 'None' | 'Pending' | 'Sent' | 'Failed' =
        msgSendWa && anyAllowed && settings.pushEnabled ? 'Pending' : 'None';

      if (msgSendWa && anyAllowed && (settings.messengerEnabled || settings.pushEnabled)) {
        const mcRes = await dispatchMultiChannelNotification({
          settings,
          targetType: 'teacher',
          teacherId: selectedTeacher.id,
          recipientName: lang === 'bn' ? selectedTeacher.nameBn : selectedTeacher.nameEn,
          recipientPhone: selectedTeacher.phone || '',
          titleBn: msgSubject.trim(),
          messageBn: directMsgFormatted,
          skipWhatsapp: true,
        });
        if (settings.messengerEnabled) {
          msStatus = mcRes.messengerStatus || 'Failed';
        }
        if (settings.pushEnabled) {
          psStatus = mcRes.pushStatus || 'Failed';
        }
      }

      const msgId = `msg_${Date.now()}`;
      const batch = writeBatch(db);
      const now = serverTimestamp();
      const recName = (lang === 'bn' ? selectedTeacher.nameBn : selectedTeacher.nameEn || selectedTeacher.teacherCode || 'Teacher').slice(0, 160);

      batch.set(doc(db, 'messages', msgId), {
        senderUid: user.uid,
        senderName: senderProfile.senderName,
        senderRole: senderProfile.senderRole,
        recipientType: selectedTeacher.roleType,
        recipientId: selectedTeacher.id,
        recipientUid: selectedTeacher.ownerUid || '',
        recipientName: recName,
        recipientPhone: (selectedTeacher.phone || '').slice(0, 40),
        subject: msgSubject.trim().slice(0, 160),
        body: msgBody.trim().slice(0, 1500),
        sendWhatsapp: msgSendWa,
        whatsappStatus: waStatus,
        messengerStatus: msStatus,
        pushStatus: psStatus,
        read: false,
        createdAt: now,
      });

      if (msgSendWa && anyAllowed) {
        const qState = buildInitialQueueState(settings, {
          allowWhatsapp: waAllowed,
          hasPhone: Boolean(selectedTeacher.phone),
        });
        const overallStatus =
          waAllowed && selectedTeacher.phone
            ? waStatus === 'None'
              ? 'Pending'
              : waStatus
            : msStatus === 'Sent' || psStatus === 'Sent'
              ? 'Sent'
              : msStatus === 'Failed' || psStatus === 'Failed'
                ? 'Failed'
                : qState.status;

        batch.set(doc(db, 'notification_queue', `notif_${msgId}`), {
          eventId: `notif_${msgId}`,
          recipientName: recName,
          recipientPhone: (selectedTeacher.phone || '').slice(0, 40),
          studentId: selectedTeacher.id,
          channel: qState.channel,
          templateType: 'Direct_Message',
          messageBn: directMsgFormatted.slice(0, 1000),
          messageEn: `[${msgSubject.trim()}] ${msgBody.trim()}`.slice(0, 1000),
          status: overallStatus,
          messengerStatus: msStatus,
          pushStatus: psStatus,
          errorReason: waErrReason.slice(0, 300),
          ownerUid: (selectedTeacher.ownerUid || '').slice(0, 128),
          parentUid: '',
          createdBy: user.uid,
          createdAt: now,
          updatedAt: now,
        });
      }

      await batch.commit();
      setMsgSubject('');
      setMsgBody('');
      setMsgStatus(
        lang === 'bn'
          ? 'বার্তা সফলভাবে পাঠানো হয়েছে।'
          : 'Message delivered successfully.'
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'messages');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: TeacherPrivateRecord) => {
    if (!canManageTeachers) return;
    if (item.roleType === 'super_admin' && !isSuperAdmin) return;

    if (effectiveOffline) {
      const secondaryWrites: SecondaryWriteSpec[] = [
        {
          collection: 'teacher_public_profiles',
          docId: item.id,
          data: {},
          deleteDoc: true,
        },
        ...qrTokens
          .filter((q) => q.studentId === item.id)
          .map((tok) => ({
            collection: 'qr_tokens',
            docId: tok.id,
            data: {},
            deleteDoc: true,
          })),
      ];

      await enqueueOperation({
        type: 'teacher',
        action: 'delete',
        docId: item.id,
        payload: {
          teacherCode: item.teacherCode,
          nameEn: item.nameEn,
        },
        secondaryWrites,
      });

      onLocalTeachersChange?.((prev) => prev.filter((tItem) => tItem.id !== item.id));
      onLocalQrTokensChange?.((prev) => prev.filter((qItem) => qItem.studentId !== item.id));
      if (selectedTeacher?.id === item.id) {
        setSelectedTeacher(null);
      }
      await onPendingChanged?.();
      return;
    }

    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'teachers', item.id));
      batch.delete(doc(db, 'teacher_public_profiles', item.id));
      qrTokens
        .filter((q) => q.studentId === item.id)
        .forEach((tok) => {
          batch.delete(doc(db, 'qr_tokens', tok.id));
        });
      batch.set(doc(db, 'audit_logs', `log_del_tch_${Date.now()}`), {
        action: 'DELETE_TEACHER',
        module: 'teachers',
        targetId: item.id,
        summary: `Deleted ${item.roleType} ${item.nameEn || item.nameBn} (${item.teacherCode})`,
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: user.role,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      if (selectedTeacher?.id === item.id) {
        setSelectedTeacher(null);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `teachers/${item.id}`);
    }
  };

  const isAdmin = canManageTeachers;

  const handleBatchIdCardsPdf = async () => {
    if (filtered.length === 0) return;
    setExportingBatchCards(true);
    try {
      const list = filtered.map((item) => {
        const tok = qrTokens.find((q) => q.studentId === item.id && q.active);
        return {
          category: (item.roleType === 'staff' ? 'staff' : 'teacher') as 'teacher' | 'staff',
          code: item.teacherCode,
          nameBn: item.nameBn,
          nameEn: item.nameEn,
          photoUrl: item.photoUrl,
          subtitleBn: item.designationBn || item.designationEn,
          subtitleEn: item.designationEn || item.designationBn,
          detailLine: item.subject,
          bloodGroup: item.bloodGroup,
          dob: item.dob,
          joiningOrAdmissionDate: item.joiningDate,
          phone: item.phone,
          address: item.address,
          qrToken: tok?.token,
        };
      });
      await downloadIdCardA4SheetPdf(
        list,
        settings,
        lang,
        'portrait',
        `Teacher_Staff_ID_Cards_CR80_${roleFilter}`
      );
    } finally {
      setExportingBatchCards(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className={selectedTeacher ? 'no-print space-y-6' : 'space-y-6'}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
            {t('teachers')}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {lang === 'bn'
              ? 'শিক্ষক-কর্মচারীর বিস্তারিত বায়োডাটা, পোর্টাল আইডি, QR আইডি কার্ড, বার্তা ও দৈনিক মূল্যায়ন'
              : 'Detailed faculty & staff biodata, portal login IDs, QR ID cards, messaging, and evaluations.'}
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
            onClick={openCreate}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {t('addTeacher')}
          </button>
        </div>
      </div>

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
        <div className="flex flex-wrap gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800 text-xs">
          {(
            [
              ['all', lang === 'bn' ? 'সকল' : 'All'],
              ['teacher', lang === 'bn' ? 'শিক্ষক' : 'Teacher'],
              ['head_teacher', lang === 'bn' ? 'প্রধান শিক্ষক' : 'Head Teacher'],
              ['accountant', lang === 'bn' ? 'হিসাবরক্ষক' : 'Accountant'],
              ['receptionist', lang === 'bn' ? 'রিসেপশনিস্ট' : 'Receptionist'],
              ['parent', lang === 'bn' ? 'অভিভাবক' : 'Parent'],
              ['scanner', lang === 'bn' ? 'স্ক্যানার' : 'Scanner'],
              ['school_admin', lang === 'bn' ? 'স্কুল অ্যাডমিন' : 'School Admin'],
              ['staff', lang === 'bn' ? 'কর্মচারী' : 'Staff'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setRoleFilter(k)}
              className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap ${
                roleFilter === k
                  ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
            <tr>
              <th className="py-3 px-4 font-medium">ID</th>
              <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'নাম ও পদবি' : 'Name & Role'}</th>
              <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'বিষয় ও যোগ্যতা' : 'Subject & Qual.'}</th>
              <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'যোগাযোগ' : 'Contact'}</th>
              <th className="py-3 px-4 font-medium">{lang === 'bn' ? 'বেতন' : 'Salary'}</th>
              <th className="py-3 px-4 font-medium text-right">{lang === 'bn' ? 'কার্যক্রম' : 'Actions'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {filtered.map((item) => (
              <tr key={item.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                <td className="py-3 px-4 font-mono">
                  <p>{item.teacherCode}</p>
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-sans">
                    {getCategoryLabel(item.roleType, lang)}
                  </p>
                </td>
                <td className="py-3 px-4">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-800 shrink-0 flex items-center justify-center font-bold text-emerald-900 dark:text-emerald-400">
                      {item.photoUrl ? (
                        <img
                          src={item.photoUrl}
                          alt={item.nameEn}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        item.nameEn.slice(0, 2)
                      )}
                    </div>
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">{item.nameBn}</p>
                      <p className="text-slate-500">
                        {lang === 'bn' ? item.designationBn : item.designationEn}
                      </p>
                    </div>
                  </div>
                </td>
                <td className="py-3 px-4">
                  <p className="font-medium text-slate-900 dark:text-slate-200">{item.subject}</p>
                  <p className="text-slate-500 truncate max-w-[200px]">
                    {item.qualification || '-'}
                  </p>
                </td>
                <td className="py-3 px-4 font-mono">{item.phone}</td>
                <td className="py-3 px-4 font-mono tabular-nums">
                  ৳{(item.salaryAmount ?? 0).toLocaleString()}
                </td>
                <td className="py-3 px-4 text-right">
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTeacher(item);
                        setProfileTab('idcard');
                        setMsgStatus(null);
                      }}
                      title={t('teacherQrCard')}
                      className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-emerald-800 dark:text-emerald-400"
                    >
                      <QrCode className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTeacher(item);
                        setProfileTab('biodata');
                        setMsgStatus(null);
                      }}
                      title={lang === 'bn' ? 'প্রোফাইল ও বায়োডাটা' : 'Profile & Biodata'}
                      className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    >
                      <Eye className="w-4 h-4" />
                    </button>
                    {canManageTeachers && (item.roleType !== 'super_admin' || isSuperAdmin) && (
                      <button
                        type="button"
                        onClick={() => openEdit(item)}
                        title={t('edit')}
                        className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                    )}
                    {isAdmin && !portalToken && (item.roleType !== 'super_admin' || isSuperAdmin) && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(item)}
                        title={t('delete')}
                        className="p-1.5 rounded-lg hover:bg-rose-50 text-rose-600"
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
                  {lang === 'bn' ? 'কোনো তথ্য পাওয়া যায়নি।' : 'No teacher or staff records found.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      </div>

      {/* Add / Edit Detailed Biodata Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="max-w-3xl w-full max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-950 dark:text-white">
                {editing ? t('edit') : t('addTeacher')}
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
              folder="school/teachers"
              currentUrl={form.photoUrl}
              cloudName={settings.cloudinaryCloudName}
              uploadPreset={settings.cloudinaryUploadPreset}
              label={lang === 'bn' ? 'ছবি (Cloudinary)' : 'Portrait Photo (Cloudinary)'}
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
                <label className="block mb-1 font-medium">Teacher / Staff ID</label>
                <input
                  required
                  value={form.teacherCode}
                  onChange={(e) => setForm({ ...form, teacherCode: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Category *</label>
                <select
                  value={form.roleType}
                  onChange={(e) => setForm({ ...form, roleType: e.target.value as TeacherRoleType })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="teacher">{getCategoryLabel('teacher', lang)}</option>
                  <option value="accountant">{getCategoryLabel('accountant', lang)}</option>
                  <option value="receptionist">{getCategoryLabel('receptionist', lang)}</option>
                  {editing?.roleType === 'parent' && (
                    <option value="parent">{getCategoryLabel('parent', lang)}</option>
                  )}
                  <option value="scanner">{getCategoryLabel('scanner', lang)}</option>
                  <option value="head_teacher">{getCategoryLabel('head_teacher', lang)}</option>
                  <option value="school_admin">{getCategoryLabel('school_admin', lang)}</option>
                  {isSuperAdmin && (
                    <option value="super_admin">{getCategoryLabel('super_admin', lang)}</option>
                  )}
                  <option value="staff">{getCategoryLabel('staff', lang)}</option>
                </select>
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
                <label className="block mb-1 font-medium">পদবি (বাংলা)</label>
                <input
                  required
                  value={form.designationBn}
                  onChange={(e) => setForm({ ...form, designationBn: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Designation (English)</label>
                <input
                  required
                  value={form.designationEn}
                  onChange={(e) => setForm({ ...form, designationEn: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'কি বিষয়ে ক্লাস নেন / বিভাগ' : 'Teaching Subject / Department'}
                </label>
                <input
                  required={form.roleType === 'teacher'}
                  list="teacher-subject-suggestions"
                  value={form.subject}
                  onChange={(e) => setForm({ ...form, subject: e.target.value })}
                  placeholder="যেমন: গণিত ও পদার্থবিজ্ঞান"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
                <datalist id="teacher-subject-suggestions">
                  {getAllConfiguredSubjects(settings).map((subj) => (
                    <option key={subj} value={subj} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'শিক্ষাগত যোগ্যতা (Qualification)' : 'Educational Qualification'}
                </label>
                <input
                  required={form.roleType === 'teacher'}
                  value={form.qualification}
                  onChange={(e) => setForm({ ...form, qualification: e.target.value })}
                  placeholder="M.Sc in Mathematics, B.Ed"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'অভিজ্ঞতা (Experience)' : 'Teaching / Work Experience'}
                </label>
                <input
                  value={form.experience}
                  onChange={(e) => setForm({ ...form, experience: e.target.value })}
                  placeholder="৮ বছর / 8 Years"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'যোগদানের তারিখ' : 'Joining Date'}
                </label>
                <input
                  type="date"
                  value={form.joiningDate}
                  onChange={(e) => setForm({ ...form, joiningDate: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'নির্ধারিত শ্রেণি ও শাখা' : 'Assigned Classes (comma separated)'}
                </label>
                <input
                  value={form.assignedClassesText}
                  onChange={(e) => setForm({ ...form, assignedClassesText: e.target.value })}
                  placeholder="Class 9 - A, Class 10 - A"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  Phone / WhatsApp {form.roleType === 'scanner' ? (lang === 'bn' ? '(ঐচ্ছিক)' : '(Optional)') : ''}
                </label>
                <input
                  required={form.roleType !== 'scanner'}
                  type="tel"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  placeholder="+88017XXXXXXXX"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Email</label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'Facebook প্রোফাইল লিংক (ঐচ্ছিক)' : 'Facebook Profile Link (Optional)'}
                </label>
                <input
                  type="url"
                  value={form.facebookProfileUrl}
                  onChange={(e) => setForm({ ...form, facebookProfileUrl: e.target.value })}
                  placeholder="https://facebook.com/..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'প্রোফাইল ছবির লিংক / URL (ঐচ্ছিক)' : 'Profile Pic Link / URL (Optional)'}
                </label>
                <input
                  type="url"
                  value={form.photoUrl}
                  onChange={(e) => setForm({ ...form, photoUrl: e.target.value })}
                  placeholder="https://example.com/photo.jpg"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block mb-1 font-medium">Blood Group</label>
                  <input
                    value={form.bloodGroup}
                    onChange={(e) => setForm({ ...form, bloodGroup: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                  />
                </div>
                <div>
                  <label className="block mb-1 font-medium">Date of Birth</label>
                  <input
                    type="date"
                    value={form.dob}
                    onChange={(e) => setForm({ ...form, dob: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block mb-1 font-medium">NID / Registration No</label>
                <input
                  value={form.nidNumber}
                  onChange={(e) => setForm({ ...form, nidNumber: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">Monthly Salary (BDT)</label>
                <input
                  type="number"
                  min={0}
                  value={form.salaryAmount}
                  onChange={(e) => setForm({ ...form, salaryAmount: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'বর্তমান ঠিকানা' : 'Address'}
                </label>
                <input
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'সংক্ষিপ্ত পরিচিতি ও বায়োডাটা (বাংলা)' : 'Public Bio & Details (BN)'}
                </label>
                <textarea
                  rows={2}
                  value={form.bioBn}
                  onChange={(e) => setForm({ ...form, bioBn: e.target.value })}
                  placeholder="শিক্ষকতা ও বিশেষ দায়িত্বের বিবরণ..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'সংক্ষিপ্ত পরিচিতি (ইংরেজি)' : 'Public Bio & Details (EN)'}
                </label>
                <textarea
                  rows={2}
                  value={form.bioEn}
                  onChange={(e) => setForm({ ...form, bioEn: e.target.value })}
                  placeholder="Teaching specialization & responsibilities..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              {form.roleType === 'parent' && (
                <div className="sm:col-span-2 p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-semibold text-emerald-950 dark:text-emerald-200">
                      {lang === 'bn'
                        ? `সন্তান / শিক্ষার্থী নির্বাচন করুন (${form.linkedStudentIds.length} জন সংযুক্ত)`
                        : `Link Child / Student Accounts (${form.linkedStudentIds.length} selected)`}
                    </label>
                    <input
                      type="text"
                      value={studentLinkSearch}
                      onChange={(e) => setStudentLinkSearch(e.target.value)}
                      placeholder={lang === 'bn' ? 'নাম বা রোল দিয়ে খুঁজুন...' : 'Search student...'}
                      className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                    />
                  </div>
                  <div className="max-h-40 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
                    {students
                      .filter((s) => {
                        const sq = studentLinkSearch.trim().toLowerCase();
                        if (!sq) return true;
                        return (
                          s.nameBn.toLowerCase().includes(sq) ||
                          s.nameEn.toLowerCase().includes(sq) ||
                          s.studentCode.toLowerCase().includes(sq) ||
                          s.roll.toLowerCase().includes(sq)
                        );
                      })
                      .map((stu) => {
                        const checked = form.linkedStudentIds.includes(stu.id);
                        return (
                          <label
                            key={stu.id}
                            className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer text-[11px] ${
                              checked
                                ? 'border-emerald-600 bg-emerald-100/70 dark:bg-emerald-900/40'
                                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const next = e.target.checked
                                  ? [...form.linkedStudentIds, stu.id]
                                  : form.linkedStudentIds.filter((sid) => sid !== stu.id);
                                setForm((prev) => ({ ...prev, linkedStudentIds: next }));
                              }}
                            />
                            <span className="truncate font-medium">
                              {lang === 'bn' ? stu.nameBn : stu.nameEn} ({stu.className}-{stu.section}, {stu.studentCode})
                            </span>
                          </label>
                        );
                      })}
                    {students.length === 0 && (
                      <p className="text-slate-500 col-span-2">
                        {lang === 'bn' ? 'কোনো শিক্ষার্থী তালিকা পাওয়া যায়নি।' : 'No students available.'}
                      </p>
                    )}
                  </div>
                </div>
              )}

              <div className="sm:col-span-2 pt-2 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    {lang === 'bn'
                      ? 'Firebase পোর্টাল লগইন পরিচয় (User ID ও পাসওয়ার্ড)'
                      : 'Firebase Portal Login Credentials (User ID & Password)'}
                  </p>
                  {editing?.ownerUid && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                      <CheckCircle2 className="w-3 h-3" />
                      {lang === 'bn' ? 'Firebase Auth সংযুক্ত' : 'Firebase Auth Linked'}
                    </span>
                  )}
                </div>
                {effectiveOffline && (!editing || !editing.ownerUid) && (
                  <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-300">
                    {lang === 'bn'
                      ? 'সতর্কতা: আপনি বর্তমানে অফলাইনে আছেন। ইন্টারনেট সংযোগ ছাড়া নতুন Firebase Auth অ্যাকাউন্ট তৈরি করা যাবে না।'
                      : 'Warning: You are currently offline. Creating a new Firebase Auth account requires an active internet connection.'}
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block mb-1 font-medium">
                      {lang === 'bn' ? 'পোর্টাল ইউজার আইডি (User ID) *' : 'Portal Login User ID *'}
                    </label>
                    <input
                      required
                      readOnly={Boolean(editing?.ownerUid)}
                      value={form.portalUserId}
                      onChange={(e) => setForm({ ...form, portalUserId: e.target.value })}
                      placeholder="TCH-101"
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
                          ? 'পোর্টাল পাসওয়ার্ড (Firebase-এ সংরক্ষিত)'
                          : 'পোর্টাল পাসওয়ার্ড (আবশ্যক, কমপক্ষে ৬ অক্ষর) *'
                        : editing?.ownerUid
                          ? 'Portal Password (Managed in Firebase Auth)'
                          : 'Portal Password (min 6 chars) *'}
                    </label>
                    <div className="relative">
                      <input
                        type={showPortalPassword ? 'text' : 'password'}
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
                        onClick={() => setShowPortalPassword((v) => !v)}
                        aria-label={showPortalPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                      >
                        {showPortalPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {formError && (
              <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                {formError}
              </div>
            )}

            <div className="flex justify-end gap-2">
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

      {/* Teacher / Staff Detailed Profile, QR ID Card & Messaging Modal */}
      {selectedTeacher && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 print:static print:bg-transparent print:p-0 print:block">
          <div className="max-w-3xl w-full max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5 print:max-w-none print:max-h-none print:overflow-visible print:border-0 print:p-0 print:bg-white">
            <div className="flex items-start justify-between gap-4 no-print">
              <div>
                <h2 className="text-lg font-bold text-slate-950 dark:text-white">
                  {lang === 'bn' ? selectedTeacher.nameBn : selectedTeacher.nameEn}
                </h2>
                <p className="text-xs font-mono text-slate-500">
                  {selectedTeacher.teacherCode} · {selectedTeacher.roleType} ·{' '}
                  {lang === 'bn' ? selectedTeacher.designationBn : selectedTeacher.designationEn}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTeacher(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 no-print">
              <div className="flex flex-wrap gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                {(
                  [
                    ['biodata', lang === 'bn' ? 'বায়োডাটা ও প্রোফাইল' : 'Biodata'],
                    ['idcard', t('teacherQrCard')],
                    ['message', t('messages')],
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

              {onStartDailyEval && selectedTeacher.roleType === 'teacher' && (
                <button
                  type="button"
                  onClick={() => {
                    onStartDailyEval(
                      selectedTeacher.subject,
                      selectedTeacher.assignedClasses?.[0]
                    );
                    setSelectedTeacher(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800"
                >
                  <ClipboardCheck className="w-4 h-4" />
                  {lang === 'bn' ? 'প্রোফাইল থেকে দৈনিক মূল্যায়ন' : 'Open Daily Evaluation'}
                </button>
              )}
            </div>

            {profileTab === 'biodata' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                  <p className="text-slate-500">{lang === 'bn' ? 'শিক্ষাগত যোগ্যতা' : 'Qualification'}</p>
                  <p className="font-semibold">{selectedTeacher.qualification || '-'}</p>
                  <p className="text-slate-500 pt-1">{lang === 'bn' ? 'পাঠদানের বিষয়' : 'Subject'}</p>
                  <p className="font-semibold">{selectedTeacher.subject}</p>
                  <p className="text-slate-500 pt-1">{lang === 'bn' ? 'নির্ধারিত শ্রেণি' : 'Assigned Classes'}</p>
                  <p>{(selectedTeacher.assignedClasses || []).join(', ') || '-'}</p>
                  <p className="text-slate-500 pt-1">{lang === 'bn' ? 'অভিজ্ঞতা ও যোগদান' : 'Experience & Joining'}</p>
                  <p>
                    {selectedTeacher.experience || '-'} · {selectedTeacher.joiningDate || '-'}
                  </p>
                </div>
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                  <p className="text-slate-500">{lang === 'bn' ? 'ফোন ও ইমেইল' : 'Contact'}</p>
                  <p className="font-mono">{selectedTeacher.phone}</p>
                  <p className="font-mono text-slate-600 dark:text-slate-400">
                    {selectedTeacher.email || '-'}
                  </p>
                  <p className="text-slate-500 pt-1">{lang === 'bn' ? 'রক্তের গ্রুপ / ঠিকানা' : 'Blood Group / Address'}</p>
                  <p>
                    {selectedTeacher.bloodGroup || '-'} · {selectedTeacher.address || '-'}
                  </p>
                  <p className="text-slate-500 pt-1">{lang === 'bn' ? 'পোর্টাল আইডি' : 'Portal User ID'}</p>
                  <p className="font-mono font-semibold text-emerald-800 dark:text-emerald-400">
                    {selectedTeacher.portalUserId || selectedTeacher.teacherCode}
                  </p>
                </div>
                {(selectedTeacher.bioBn || selectedTeacher.bioEn) && (
                  <div className="sm:col-span-2 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                    <p className="text-slate-500 mb-1">{lang === 'bn' ? 'সংক্ষিপ্ত বায়োডাটা' : 'Bio Summary'}</p>
                    <p className="text-slate-800 dark:text-slate-200 leading-relaxed">
                      {lang === 'bn'
                        ? selectedTeacher.bioBn || selectedTeacher.bioEn
                        : selectedTeacher.bioEn || selectedTeacher.bioBn}
                    </p>
                  </div>
                )}
                <div className="sm:col-span-2">
                  <MessengerPushCard
                    variant="card"
                    lang={lang}
                    settings={settings}
                    user={user}
                    portalToken={portalToken}
                    teacherId={selectedTeacher.id}
                    personCode={selectedTeacher.teacherCode || selectedTeacher.portalUserId || selectedTeacher.id}
                    personName={selectedTeacher.nameEn || selectedTeacher.nameBn}
                    initialConnected={Boolean(selectedTeacher.messengerId)}
                    onRefresh={onPortalSyncSuccess}
                    onOpenSettings={hasPermission(user, settings, 'settings_manage') ? onOpenSettings : undefined}
                  />
                </div>
              </div>
            )}

            {profileTab === 'idcard' && (
              <StandardIdCard
                lang={lang}
                settings={settings}
                person={{
                  category: selectedTeacher.roleType === 'staff' ? 'staff' : 'teacher',
                  code: selectedTeacher.teacherCode,
                  nameBn: selectedTeacher.nameBn,
                  nameEn: selectedTeacher.nameEn,
                  photoUrl: selectedTeacher.photoUrl,
                  subtitleBn: selectedTeacher.designationBn || selectedTeacher.designationEn,
                  subtitleEn: selectedTeacher.designationEn || selectedTeacher.designationBn,
                  detailLine: selectedTeacher.subject,
                  bloodGroup: selectedTeacher.bloodGroup,
                  dob: selectedTeacher.dob,
                  joiningOrAdmissionDate: selectedTeacher.joiningDate,
                  phone: selectedTeacher.phone,
                  address: selectedTeacher.address,
                  qrToken: activeToken?.token,
                }}
                qrDataUrl={qrDataUrl}
                onRegenerateQr={() => void handleRegenerateTeacherQr(selectedTeacher)}
                qrActionLabel={
                  activeToken ? t('regenerateQr') : lang === 'bn' ? 'QR তৈরি করুন' : 'Issue QR Token'
                }
              />
            )}

            {profileTab === 'message' && (
              <div className="space-y-4 text-xs">
                <form
                  onSubmit={handleSendMessage}
                  className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3"
                >
                  <h3 className="font-semibold text-sm">
                    {lang === 'bn'
                      ? `${selectedTeacher.nameBn}-কে বার্তা পাঠান`
                      : `Send Message to ${selectedTeacher.nameEn}`}
                  </h3>
                  <input
                    required
                    value={msgSubject}
                    onChange={(e) => setMsgSubject(e.target.value)}
                    placeholder={lang === 'bn' ? 'বার্তার বিষয়...' : 'Message subject...'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                  />
                  <textarea
                    required
                    rows={3}
                    value={msgBody}
                    onChange={(e) => setMsgBody(e.target.value)}
                    placeholder={lang === 'bn' ? 'বিস্তারিত বার্তা লিখুন...' : 'Write your message...'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={msgSendWa}
                        onChange={(e) => setMsgSendWa(e.target.checked)}
                      />
                      <span>
                        {lang === 'bn'
                          ? 'WhatsApp / Messenger / Push-এ পাঠান'
                          : 'Also dispatch via WhatsApp / Messenger / Push'}
                      </span>
                    </label>
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {lang === 'bn' ? 'পাঠান' : 'Send'}
                    </button>
                  </div>
                  {msgStatus && (
                    <p className="text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{msgStatus}</span>
                    </p>
                  )}
                </form>

                <div className="space-y-2">
                  <p className="font-semibold text-slate-600 dark:text-slate-400">
                    {lang === 'bn' ? 'সাম্প্রতিক বার্তা' : 'Recent Messages'}
                  </p>
                  {messages
                    .filter(
                      (m) =>
                        m.recipientId === selectedTeacher.id ||
                        m.recipientType === 'all_staff'
                    )
                    .slice(0, 6)
                    .map((m) => {
                      const senderInfo = resolveSenderProfileDisplay({
                        msg: m,
                        teachers,
                        user,
                        lang,
                      });
                      const dateLabel = formatMessageDateTime(m, lang);
                      return (
                        <div
                          key={m.id}
                          className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1"
                        >
                          <div className="flex flex-wrap justify-between gap-2 font-semibold">
                            <span>{m.subject}</span>
                            {dateLabel && (
                              <span className="font-mono text-[11px] font-normal text-slate-500">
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
                          </div>
                          <p className="text-slate-600 dark:text-slate-300">{m.body}</p>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
