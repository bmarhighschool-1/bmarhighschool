import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Database,
  Megaphone,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Shield,
} from 'lucide-react';
import {
  countUnicodeWords,
  MAX_MESSENGER_WORDS,
  validateTextOnlyMessage,
} from '../../lib/messagePolicy';
import {
  CENTRAL_MESSAGE_TYPE_CATALOG,
  getDefaultNotificationPolicy,
  getSchoolClassOptions,
  resolveMessageTypeConfig,
} from '../../lib/whatsappTemplates';
import type {
  AnnouncementAudienceType,
  CentralMessengerBootstrapResponse,
  Language,
  MessageDeliveryLogDoc,
  MessageTypeAdminConfig,
  MessageTypePolicyKey,
  MessengerMigrationStatusResponse,
  SchoolNotificationPolicy,
  SchoolSettings,
  StudentPrivateRecord,
} from '../../types/school';

interface CentralNotificationAdminPanelProps {
  lang: Language;
  settings: SchoolSettings;
  students: StudentPrivateRecord[];
  bootstrap: CentralMessengerBootstrapResponse | null;
  onRefreshBootstrap: () => Promise<void>;
  onSavePolicy: (nextPolicy: SchoolNotificationPolicy) => Promise<void>;
  getAuthHeaders: () => Promise<Record<string, string>>;
}

const ROLE_CHOICES = [
  { id: 'student', labelBn: 'শিক্ষার্থী', labelEn: 'Student' },
  { id: 'parent', labelBn: 'অভিভাবক', labelEn: 'Parent' },
  { id: 'teacher', labelBn: 'শিক্ষক', labelEn: 'Teacher' },
  { id: 'staff', labelBn: 'স্টাফ', labelEn: 'Staff' },
  { id: 'head_teacher', labelBn: 'প্রধান শিক্ষক', labelEn: 'Head Teacher' },
  { id: 'school_admin', labelBn: 'স্কুল অ্যাডমিন', labelEn: 'School Admin' },
];

export const CentralNotificationAdminPanel: React.FC<CentralNotificationAdminPanelProps> = ({
  lang,
  settings,
  students,
  bootstrap,
  onRefreshBootstrap,
  onSavePolicy,
  getAuthHeaders,
}) => {
  const [policy, setPolicy] = useState<SchoolNotificationPolicy>(() => {
    const def = getDefaultNotificationPolicy();
    const cur = settings.notificationPolicy;
    const mergedTypes: Partial<Record<MessageTypePolicyKey, MessageTypeAdminConfig>> = {};
    for (const item of CENTRAL_MESSAGE_TYPE_CATALOG) {
      mergedTypes[item.key] = resolveMessageTypeConfig(item.key, settings);
    }
    return {
      allowStudentToStudent: cur?.allowStudentToStudent ?? def.allowStudentToStudent,
      allowStudentToTeacher: cur?.allowStudentToTeacher ?? def.allowStudentToTeacher,
      allowParentToTeacher: cur?.allowParentToTeacher ?? def.allowParentToTeacher,
      allowTeacherClassBroadcastParentCopy:
        cur?.allowTeacherClassBroadcastParentCopy ?? def.allowTeacherClassBroadcastParentCopy,
      allowStaffGroupChat: cur?.allowStaffGroupChat ?? def.allowStaffGroupChat,
      gateNotifyAdmin: cur?.gateNotifyAdmin ?? def.gateNotifyAdmin,
      messageTypes: mergedTypes,
    };
  });

  const [savingPolicy, setSavingPolicy] = useState(false);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  // Official Announcement Composer state
  const [audienceType, setAudienceType] = useState<AnnouncementAudienceType>('all_students');
  const [targetClass, setTargetClass] = useState('');
  const [targetSection, setTargetSection] = useState('');
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [annTitleBn, setAnnTitleBn] = useState('');
  const [annBodyBn, setAnnBodyBn] = useState('');
  const [annPush, setAnnPush] = useState(true);
  const [annPopup, setAnnPopup] = useState(true);
  const [previewResult, setPreviewResult] = useState<{
    recipientCount: number;
    sampleRecipients: { name: string; role: string }[];
  } | null>(null);
  const [sendingAnn, setSendingAnn] = useState(false);

  // Logs filter
  const [logFilterStatus, setLogFilterStatus] = useState<'all' | 'Sent' | 'Failed' | 'Skipped'>(
    'all'
  );
  const [retryingLogId, setRetryingLogId] = useState<string | null>(null);

  // Migration status & historical backfill state
  const [migrationStatus, setMigrationStatus] = useState<MessengerMigrationStatusResponse | null>(null);
  const [loadingMigration, setLoadingMigration] = useState(false);
  const [runningBackfill, setRunningBackfill] = useState(false);

  const canRunBackfill =
    bootstrap?.actor?.role === 'super_admin' || bootstrap?.actor?.role === 'school_admin';

  const fetchMigrationStatus = useCallback(async () => {
    setLoadingMigration(true);
    try {
      const headers = await getAuthHeaders();
      if (!headers.Authorization) return;
      const resp = await fetch('/api/central-messenger/migration-status', { headers });
      if (!resp.ok) return;
      const data = (await resp.json()) as MessengerMigrationStatusResponse;
      if (data?.ok) setMigrationStatus(data);
    } catch {
      // ignore offline
    } finally {
      setLoadingMigration(false);
    }
  }, [getAuthHeaders]);

  useEffect(() => {
    void fetchMigrationStatus();
  }, [fetchMigrationStatus]);

  const handleRunHistoricalBackfill = async () => {
    setBanner(null);
    setRunningBackfill(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/central-messenger/migrate-backfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ dryRun: false }),
      });
      const resJson = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        report?: MessengerMigrationStatusResponse;
        error?: string;
      };
      if (!resp.ok || !resJson.ok) {
        setBanner({
          ok: false,
          text: resJson.error || (lang === 'bn' ? 'মাইগ্রেশন ব্যর্থ হয়েছে।' : 'Backfill failed.'),
        });
        return;
      }
      const written = resJson.report?.written ?? 0;
      const failed = resJson.report?.failed ?? 0;
      setBanner({
        ok: failed === 0,
        text:
          lang === 'bn'
            ? `ঐতিহাসিক মেসেজ মাইগ্রেশন সম্পন্ন: ${written} টি ডকুমেন্ট Firestore-এ সংরক্ষিত হয়েছে${failed > 0 ? ` (${failed} ব্যর্থ)` : ''}।`
            : `Historical backfill complete: ${written} documents synced to Firestore${failed > 0 ? ` (${failed} failed)` : ''}.`,
      });
      await Promise.all([fetchMigrationStatus(), onRefreshBootstrap()]);
    } catch {
      setBanner({
        ok: false,
        text: lang === 'bn' ? 'নেটওয়ার্ক ত্রুটি।' : 'Network error running migration.',
      });
    } finally {
      setRunningBackfill(false);
    }
  };

  const classOptions = useMemo(() => getSchoolClassOptions(settings, students), [settings, students]);
  const sectionOptions = useMemo(
    () =>
      Array.from(
        new Set(
          students
            .filter((s) => !targetClass || s.className === targetClass)
            .map((s) => s.section)
            .filter(Boolean)
        )
      ).sort(),
    [students, targetClass]
  );

  const annWordCount = useMemo(() => countUnicodeWords(annBodyBn), [annBodyBn]);
  const annValidation = useMemo(() => validateTextOnlyMessage(annBodyBn), [annBodyBn]);

  const deliveryLogs: MessageDeliveryLogDoc[] = useMemo(
    () =>
      (bootstrap?.deliveryLogs || []).filter((l) =>
        logFilterStatus === 'all' ? true : l.status === logFilterStatus
      ),
    [bootstrap?.deliveryLogs, logFilterStatus]
  );

  const updateMessageType = (
    key: MessageTypePolicyKey,
    patch: Partial<MessageTypeAdminConfig>
  ) => {
    setPolicy((prev) => {
      const current = prev.messageTypes?.[key] || resolveMessageTypeConfig(key, settings);
      return {
        ...prev,
        messageTypes: {
          ...prev.messageTypes,
          [key]: { ...current, ...patch },
        },
      };
    });
  };

  const handleSaveAllPolicy = async () => {
    setBanner(null);
    for (const item of CENTRAL_MESSAGE_TYPE_CATALOG) {
      const cfg = policy.messageTypes?.[item.key];
      if (!cfg) continue;
      if (cfg.templateBn) {
        const chk = validateTextOnlyMessage(cfg.templateBn);
        if (!chk.ok) {
          setBanner({
            ok: false,
            text: `${item.labelBn}: ${lang === 'bn' ? chk.errorBn : chk.errorEn}`,
          });
          return;
        }
      }
    }
    setSavingPolicy(true);
    try {
      await onSavePolicy(policy);
      setBanner({
        ok: true,
        text:
          lang === 'bn'
            ? 'কেন্দ্রীয় মেসেজ নীতিমালা ও টেমপ্লেট সফলভাবে সংরক্ষিত হয়েছে। ব্যাকএন্ড ডেলিভারি সাথে সাথে আপডেট হয়েছে।'
            : 'Central message policy and templates saved. Backend delivery updated.',
      });
    } catch (err) {
      setBanner({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to save policy.',
      });
    } finally {
      setSavingPolicy(false);
    }
  };

  const handlePreviewAnnouncement = async () => {
    setBanner(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/central-messenger/announcement/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          audience: audienceType,
          targetClass,
          targetSection,
          selectedIds: selectedStudentIds,
        }),
      });
      const resJson = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        recipientCount?: number;
        previewNames?: { name: string; role: string }[];
        error?: string;
      };
      if (!resp.ok || !resJson.ok) {
        setBanner({ ok: false, text: resJson.error || 'Preview failed' });
        return;
      }
      setPreviewResult({
        recipientCount: resJson.recipientCount || 0,
        sampleRecipients: resJson.previewNames || [],
      });
    } catch {
      setBanner({ ok: false, text: 'Network error previewing audience.' });
    }
  };

  const handleSendOfficialAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const check = validateTextOnlyMessage(annBodyBn);
    if (!check.ok || !annTitleBn.trim()) {
      setBanner({
        ok: false,
        text:
          (lang === 'bn' ? check.errorBn : check.errorEn) ||
          (lang === 'bn' ? 'শিরোনাম ও বার্তা লিখুন।' : 'Enter title and body.'),
      });
      return;
    }
    setSendingAnn(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/central-messenger/announcement', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          audience: audienceType,
          targetClass,
          targetSection,
          selectedIds: selectedStudentIds,
          titleBn: annTitleBn.trim(),
          titleEn: annTitleBn.trim(),
          bodyBn: check.text,
          bodyEn: check.text,
          sendPush: annPush,
          showPopup: annPopup,
        }),
      });
      const resJson = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        recipientCount?: number;
        error?: string;
      };
      if (!resp.ok || !resJson.ok) {
        setBanner({ ok: false, text: resJson.error || 'Announcement failed' });
        return;
      }
      setAnnTitleBn('');
      setAnnBodyBn('');
      setPreviewResult(null);
      setBanner({
        ok: true,
        text:
          lang === 'bn'
            ? `অফিসিয়াল স্কুল ঘোষণা পাঠানো হয়েছে (${resJson.recipientCount || 0} জন প্রাপক, প্রেরক: ${settings.nameBn})।`
            : `Official school announcement published to ${resJson.recipientCount || 0} recipients.`,
      });
      await onRefreshBootstrap();
    } catch {
      setBanner({ ok: false, text: 'Network error sending announcement.' });
    } finally {
      setSendingAnn(false);
    }
  };

  const handleRetryLog = async (logId: string) => {
    setRetryingLogId(logId);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/central-messenger/retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ logId }),
      });
      const resJson = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!resp.ok || !resJson.ok) {
        setBanner({ ok: false, text: resJson.error || 'Retry failed' });
      } else {
        setBanner({
          ok: true,
          text: lang === 'bn' ? 'ব্যর্থ বার্তা পুনরায় পাঠানো হয়েছে।' : 'Failed message retried.',
        });
      }
      await onRefreshBootstrap();
    } finally {
      setRetryingLogId(null);
    }
  };

  return (
    <div className="space-y-6 text-xs">
      {banner && (
        <div
          className={`p-3.5 rounded-xl border flex items-center gap-2 ${
            banner.ok
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
          }`}
        >
          {banner.ok ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* 1. OFFICIAL SCHOOL ANNOUNCEMENT COMPOSER */}
      <form
        onSubmit={(e) => void handleSendOfficialAnnouncement(e)}
        className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-white dark:bg-slate-900 p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Megaphone className="w-5 h-5 text-emerald-800 dark:text-emerald-400" />
            <div>
              <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                {lang === 'bn'
                  ? 'অফিসিয়াল স্কুল ঘোষণা ও পপআপ নোটিফিকেশন (School Admin)'
                  : 'Official School Announcement & Popup Notification'}
              </h3>
              <p className="text-[11px] text-slate-500">
                {lang === 'bn'
                  ? 'প্রেরকের নাম হিসেবে স্কুলের প্রকৃত নাম স্বয়ংক্রিয়ভাবে যুক্ত হবে (সর্বোচ্চ ২০০ শব্দ, শুধু টেক্সট)।'
                  : 'Sender name is locked on the server to your official School Name (Text-Only, max 200 words).'}
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 font-semibold">
            <Building2 className="w-3.5 h-3.5" />
            <span>{lang === 'bn' ? settings.nameBn : settings.nameEn}</span>
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block mb-1 font-medium">
              {lang === 'bn' ? 'প্রাপক তালিকা (Audience)' : 'Target Audience'}
            </label>
            <select
              value={audienceType}
              onChange={(e) => {
                setAudienceType(e.target.value as AnnouncementAudienceType);
                setPreviewResult(null);
              }}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent"
            >
              <option value="all_students">{lang === 'bn' ? 'সকল শিক্ষার্থী' : 'All Students'}</option>
              <option value="all_parents">{lang === 'bn' ? 'সকল অভিভাবক' : 'All Parents'}</option>
              <option value="all_teachers">{lang === 'bn' ? 'সকল শিক্ষক' : 'All Teachers'}</option>
              <option value="all_staff">{lang === 'bn' ? 'সকল স্টাফ' : 'All Staff'}</option>
              <option value="specific_class">{lang === 'bn' ? 'নির্দিষ্ট ক্লাস' : 'Specific Class'}</option>
              <option value="specific_section">{lang === 'bn' ? 'নির্দিষ্ট ক্লাস ও সেকশন' : 'Specific Section'}</option>
              <option value="selected_students">{lang === 'bn' ? 'নির্বাচিত শিক্ষার্থী' : 'Selected Students'}</option>
              <option value="selected_parents">{lang === 'bn' ? 'নির্বাচিত অভিভাবক' : 'Selected Parents'}</option>
            </select>
          </div>

          {(audienceType === 'specific_class' || audienceType === 'specific_section') && (
            <div>
              <label className="block mb-1 font-medium">{lang === 'bn' ? 'ক্লাস' : 'Class'}</label>
              <select
                value={targetClass}
                onChange={(e) => setTargetClass(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent"
              >
                <option value="">-- Class --</option>
                {classOptions.map((cls) => (
                  <option key={cls} value={cls}>
                    {cls}
                  </option>
                ))}
              </select>
            </div>
          )}

          {audienceType === 'specific_section' && (
            <div>
              <label className="block mb-1 font-medium">{lang === 'bn' ? 'সেকশন' : 'Section'}</label>
              <select
                value={targetSection}
                onChange={(e) => setTargetSection(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent"
              >
                <option value="">-- Section --</option>
                {sectionOptions.map((sec) => (
                  <option key={sec} value={sec}>
                    {sec}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {(audienceType === 'selected_students' || audienceType === 'selected_parents') && (
          <div className="border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1">
            {students.map((s) => (
              <label key={s.id} className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedStudentIds.includes(s.id)}
                  onChange={(e) => {
                    if (e.target.checked) setSelectedStudentIds((p) => [...p, s.id]);
                    else setSelectedStudentIds((p) => p.filter((x) => x !== s.id));
                  }}
                />
                <span className="truncate">
                  {s.nameBn || s.nameEn} ({s.className}-{s.section})
                </span>
              </label>
            ))}
          </div>
        )}

        <div className="space-y-2">
          <input
            required
            type="text"
            value={annTitleBn}
            onChange={(e) => setAnnTitleBn(e.target.value)}
            placeholder={lang === 'bn' ? 'ঘোষণার শিরোনাম লিখুন...' : 'Announcement title...'}
            className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent font-medium"
          />
          <textarea
            required
            rows={3}
            value={annBodyBn}
            onChange={(e) => setAnnBodyBn(e.target.value)}
            placeholder={
              lang === 'bn'
                ? 'অফিসিয়াল ঘোষণাটি লিখুন (শুধু টেক্সট, সর্বোচ্চ ২০০ শব্দ)...'
                : 'Write official announcement (text-only, max 200 words)...'
            }
            className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent resize-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-4">
              <span
                className={`font-mono font-bold ${
                  annWordCount > MAX_MESSENGER_WORDS ? 'text-rose-600' : 'text-slate-500'
                }`}
              >
                {annWordCount} / {MAX_MESSENGER_WORDS} {lang === 'bn' ? 'শব্দ' : 'Words'}
              </span>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={annPopup}
                  onChange={(e) => setAnnPopup(e.target.checked)}
                />
                <span>{lang === 'bn' ? 'পপআপ দেখান' : 'Show Popup'}</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={annPush}
                  onChange={(e) => setAnnPush(e.target.checked)}
                />
                <span>{lang === 'bn' ? 'পুশ নোটিফিকেশন' : 'Send Push'}</span>
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handlePreviewAnnouncement()}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {lang === 'bn' ? 'প্রাপক সংখ্যা দেখুন' : 'Preview Count'}
              </button>
              <button
                type="submit"
                disabled={sendingAnn || !annValidation.ok || !annTitleBn.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-900 hover:bg-emerald-800 text-white font-semibold disabled:opacity-40"
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {sendingAnn ? '...' : lang === 'bn' ? 'ঘোষণা পাঠান' : 'Publish Announcement'}
                </span>
              </button>
            </div>
          </div>
          {previewResult && (
            <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-[11px]">
              <strong>
                {lang === 'bn'
                  ? `মোট নির্বাচিত প্রাপক: ${previewResult.recipientCount} জন`
                  : `Total Matched Recipients: ${previewResult.recipientCount}`}
              </strong>
              {previewResult.sampleRecipients.length > 0 && (
                <div className="mt-1 text-slate-600 dark:text-slate-300">
                  {previewResult.sampleRecipients.map((r) => `${r.name} (${r.role})`).join(', ')}
                </div>
              )}
            </div>
          )}
        </div>
      </form>

      {/* 2. SCHOOL MESSAGING POLICIES & PER-TYPE TEMPLATES */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Shield className="w-5 h-5 text-emerald-800 dark:text-emerald-400" />
            <div>
              <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                {lang === 'bn'
                  ? 'কেন্দ্রীয় মেসেজ ও নোটিফিকেশন নীতিমালা এবং টেমপ্লেট (Admin Control)'
                  : 'Central Messaging Policy & Per-Type Delivery Control'}
              </h3>
              <p className="text-[11px] text-slate-500">
                {lang === 'bn'
                  ? 'প্রতিটি মেসেজ টাইপ Enable/Disable, প্রাপক রোল, পুশ, পপআপ এবং বাংলা/ইংরেজি টেমপ্লেট নিয়ন্ত্রণ করুন।'
                  : 'Control per-type activation, recipient roles, push/popup behavior, and bilingual templates.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={savingPolicy}
            onClick={() => void handleSaveAllPolicy()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-900 hover:bg-emerald-800 text-white font-semibold disabled:opacity-40"
          >
            <Save className="w-4 h-4" />
            <span>
              {savingPolicy
                ? '...'
                : lang === 'bn'
                  ? 'নীতিমালা সংরক্ষণ করুন'
                  : 'Save Policy & Templates'}
            </span>
          </button>
        </div>

        {/* Role & Messaging Rules */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
          {(
            [
              ['allowStudentToStudent', lang === 'bn' ? 'শিক্ষার্থী ↔ শিক্ষার্থী মেসেজ' : 'Student ↔ Student Chat'],
              ['allowStudentToTeacher', lang === 'bn' ? 'শিক্ষার্থী ↔ শিক্ষক মেসেজ' : 'Student ↔ Teacher Chat'],
              ['allowParentToTeacher', lang === 'bn' ? 'অভিভাবক ↔ শিক্ষক মেসেজ' : 'Parent ↔ Teacher Chat'],
              [
                'allowTeacherClassBroadcastParentCopy',
                lang === 'bn' ? 'ক্লাস ব্রডকাস্টে অভিভাবক কপি' : 'Parent Copy in Class Broadcast',
              ],
              ['allowStaffGroupChat', lang === 'bn' ? 'শিক্ষক ও স্টাফ গ্রুপ চ্যাট' : 'Teacher & Staff Group Chat'],
              ['gateNotifyAdmin', lang === 'bn' ? 'গেট ইন/আউট স্কুল অ্যাডমিন এলার্ট' : 'Notify Admin on Gate In/Out'],
            ] as const
          ).map(([field, label]) => (
            <label key={field} className="inline-flex items-center gap-2 cursor-pointer font-medium">
              <input
                type="checkbox"
                checked={Boolean(policy[field])}
                onChange={(e) => setPolicy((p) => ({ ...p, [field]: e.target.checked }))}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        {/* All 12 Message Types */}
        <div className="space-y-3">
          {CENTRAL_MESSAGE_TYPE_CATALOG.map((meta) => {
            const cfg =
              policy.messageTypes?.[meta.key] || resolveMessageTypeConfig(meta.key, settings);
            return (
              <div
                key={meta.key}
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-slate-900 dark:text-white">
                      {lang === 'bn' ? meta.labelBn : meta.labelEn}
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono">
                      Placeholders: {meta.placeholders.join(' ')}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-1 cursor-pointer font-semibold">
                      <input
                        type="checkbox"
                        checked={cfg.enabled}
                        onChange={(e) => updateMessageType(meta.key, { enabled: e.target.checked })}
                      />
                      <span>{lang === 'bn' ? 'সক্রিয়' : 'Enabled'}</span>
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cfg.pushEnabled}
                        onChange={(e) =>
                          updateMessageType(meta.key, { pushEnabled: e.target.checked })
                        }
                      />
                      <span>Push</span>
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(cfg.showPopup)}
                        onChange={(e) =>
                          updateMessageType(meta.key, { showPopup: e.target.checked })
                        }
                      />
                      <span>Popup</span>
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(cfg.notifyAdminOnTrigger)}
                        onChange={(e) =>
                          updateMessageType(meta.key, { notifyAdminOnTrigger: e.target.checked })
                        }
                      />
                      <span>{lang === 'bn' ? 'অ্যাডমিন কপি' : 'Notify Admin'}</span>
                    </label>
                  </div>
                </div>

                {/* Recipient Roles */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-medium text-slate-500">
                    {lang === 'bn' ? 'প্রাপক রোল:' : 'Recipient Roles:'}
                  </span>
                  {ROLE_CHOICES.map((r) => {
                    const checked = (cfg.recipientRoles || []).includes(r.id);
                    return (
                      <label
                        key={r.id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 cursor-pointer text-[11px]"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = new Set(cfg.recipientRoles || []);
                            if (e.target.checked) next.add(r.id);
                            else next.delete(r.id);
                            updateMessageType(meta.key, { recipientRoles: Array.from(next) });
                          }}
                        />
                        <span>{lang === 'bn' ? r.labelBn : r.labelEn}</span>
                      </label>
                    );
                  })}
                </div>

                {/* Bilingual Templates */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block mb-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      বাংলা টেমপ্লেট (Bangla)
                    </label>
                    <textarea
                      rows={2}
                      value={cfg.templateBn}
                      onChange={(e) => updateMessageType(meta.key, { templateBn: e.target.value })}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent text-xs resize-none"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      English Template
                    </label>
                    <textarea
                      rows={2}
                      value={cfg.templateEn}
                      onChange={(e) => updateMessageType(meta.key, { templateEn: e.target.value })}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent text-xs resize-none"
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2b. FIRESTORE DOCUMENT ARCHITECTURE & HISTORICAL BACKFILL */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="w-5 h-5 text-emerald-800 dark:text-emerald-400" />
            <div>
              <h3 className="text-sm font-bold text-slate-950 dark:text-white">
                {lang === 'bn'
                  ? 'Firestore Document-Based মেসেঞ্জার ও ঐতিহাসিক মাইগ্রেশন'
                  : 'Firestore Document Messaging & Historical Backfill'}
              </h3>
              <p className="text-[11px] text-slate-500">
                {lang === 'bn'
                  ? 'সক্রিয় মোড ও পুরোনো স্ন্যাপশট থেকে পৃথক Firestore কালেকশনে নিরাপদ ব্যাকফিল স্ট্যাটাস।'
                  : 'Live storage mode and idempotent snapshot-to-Firestore document parity status.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`px-2.5 py-1 rounded-lg font-semibold ${
                bootstrap?.storageMode === 'firestore_documents'
                  ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              {bootstrap?.storageMode === 'firestore_documents'
                ? 'Firestore Documents'
                : 'Snapshot Mode'}
            </span>
            <button
              type="button"
              disabled={loadingMigration}
              onClick={() => void fetchMigrationStatus()}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700"
              aria-label="Refresh Migration Status"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingMigration ? 'animate-spin' : ''}`} />
            </button>
            {canRunBackfill && (
              <button
                type="button"
                disabled={runningBackfill || !migrationStatus?.firestoreConfigured}
                onClick={() => void handleRunHistoricalBackfill()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-900 hover:bg-emerald-800 text-white font-semibold disabled:opacity-40"
              >
                <Database className="w-3.5 h-3.5" />
                <span>
                  {runningBackfill
                    ? '...'
                    : lang === 'bn'
                      ? 'ঐতিহাসিক ডেটা মাইগ্রেট করুন'
                      : 'Run Historical Backfill'}
                </span>
              </button>
            )}
          </div>
        </div>

        {migrationStatus && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
            {(
              [
                ['conversations', lang === 'bn' ? 'কথোপকথন' : 'Conversations'],
                ['messages', lang === 'bn' ? 'মেসেজ' : 'Messages'],
                ['userNotifications', lang === 'bn' ? 'নোটিফিকেশন' : 'Notifications'],
                ['classBroadcasts', lang === 'bn' ? 'ব্রডকাস্ট' : 'Broadcasts'],
                ['schoolAnnouncements', lang === 'bn' ? 'ঘোষণা' : 'Announcements'],
              ] as const
            ).map(([k, label]) => {
              const snapCnt = migrationStatus.scanned?.[k] ?? 0;
              const fsCnt = migrationStatus.firestoreCounts?.[k] ?? null;
              return (
                <div
                  key={k}
                  className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60"
                >
                  <div className="text-slate-500 font-medium">{label}</div>
                  <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                    {fsCnt !== null ? `${fsCnt} FS / ${snapCnt} Snap` : `${snapCnt} Snap`}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. DELIVERY HISTORY, STATUS & FAILED RETRY */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-950 dark:text-white">
              {lang === 'bn'
                ? `মেসেজ ডেলিভারি হিস্ট্রি ও ব্যর্থ রিট্রাই (${deliveryLogs.length})`
                : `Message Delivery History & Failed Retry (${deliveryLogs.length})`}
            </h3>
            <p className="text-[11px] text-slate-500">
              {lang === 'bn'
                ? 'প্রকৃত Event Time ও Server Sync Time সহ প্রতিটি মেসেজের ডেলিভারি অবস্থা।'
                : 'Tracks real eventTime vs serverSyncTime and lets you retry failed deliveries.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={logFilterStatus}
              onChange={(e) =>
                setLogFilterStatus(e.target.value as 'all' | 'Sent' | 'Failed' | 'Skipped')
              }
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent"
            >
              <option value="all">{lang === 'bn' ? 'সকল অবস্থা' : 'All Status'}</option>
              <option value="Sent">Sent</option>
              <option value="Failed">Failed</option>
              <option value="Skipped">Skipped</option>
            </select>
            <button
              type="button"
              onClick={() => void onRefreshBootstrap()}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <table className="w-full min-w-[720px] text-left">
          <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
            <tr>
              <th className="py-2.5 px-3 font-medium">Event / Sync Time</th>
              <th className="py-2.5 px-3 font-medium">Type / Category</th>
              <th className="py-2.5 px-3 font-medium">Recipient</th>
              <th className="py-2.5 px-3 font-medium">Preview</th>
              <th className="py-2.5 px-3 font-medium">Status</th>
              <th className="py-2.5 px-3 font-medium text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {deliveryLogs.slice(0, 60).map((log) => (
              <tr key={log.id}>
                <td className="py-2 px-3 whitespace-nowrap text-[11px] font-mono text-slate-500">
                  <div>{log.eventTime ? new Date(log.eventTime).toLocaleString() : '—'}</div>
                  {log.serverSyncTime && log.serverSyncTime !== log.eventTime && (
                    <div className="text-[10px] text-amber-600">
                      Sync: {new Date(log.serverSyncTime).toLocaleTimeString()}
                    </div>
                  )}
                </td>
                <td className="py-2 px-3">
                  <div className="font-semibold">{log.messageType || log.messageTypeKey}</div>
                  <div className="text-[10px] text-slate-400">{log.category}</div>
                </td>
                <td className="py-2 px-3">{log.recipientName || log.recipientUid}</td>
                <td className="py-2 px-3 max-w-[220px] truncate">{log.bodyPreview}</td>
                <td className="py-2 px-3">
                  <span
                    className={`px-2 py-0.5 rounded font-semibold ${
                      log.status === 'Sent'
                        ? 'bg-emerald-100 text-emerald-800'
                        : log.status === 'Failed'
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {log.status}
                  </span>
                  {(log.errorReason || log.errorMessage) && (
                    <div className="text-[10px] text-rose-600 mt-0.5">
                      {log.errorReason || log.errorMessage}
                    </div>
                  )}
                </td>
                <td className="py-2 px-3 text-right">
                  {log.status === 'Failed' && (
                    <button
                      type="button"
                      disabled={retryingLogId === log.id}
                      onClick={() => void handleRetryLog(log.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 text-white font-semibold hover:bg-amber-700 disabled:opacity-40"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{retryingLogId === log.id ? '...' : 'Retry'}</span>
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {deliveryLogs.length === 0 && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-500">
                  {lang === 'bn' ? 'কোনো ডেলিভারি লগ পাওয়া যায়নি।' : 'No delivery logs found.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
