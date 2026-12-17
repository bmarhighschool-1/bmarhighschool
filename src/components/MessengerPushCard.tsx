import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  MessageCircle,
  RefreshCw,
} from 'lucide-react';
import {
  buildMessengerConnectUrl,
  checkMessengerConnectionStatus,
  cleanMessengerPageUsername,
  registerPushForActiveUser,
} from '../lib/notifications';
import type { Language, SchoolSettings, UserAccount } from '../types/school';

interface MessengerPushCardProps {
  lang: Language;
  settings: SchoolSettings;
  user: UserAccount;
  portalToken?: string | null;
  serverVapidPublicKey?: string;
  studentId?: string;
  teacherId?: string;
  personCode: string;
  personName: string;
  initialConnected?: boolean;
  onRefresh?: () => void | Promise<void>;
  onOpenSettings?: () => void;
  variant?: 'card' | 'section';
}

export const MessengerPushCard: React.FC<MessengerPushCardProps> = ({
  lang,
  settings,
  user,
  portalToken,
  serverVapidPublicKey,
  studentId,
  teacherId,
  personCode,
  personName,
  initialConnected = false,
  onRefresh,
  onOpenSettings,
  variant = 'section',
}) => {
  const [liveConnected, setLiveConnected] = useState(initialConnected);
  const [livePageUsername, setLivePageUsername] = useState('');
  const [pushBusy, setPushBusy] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [missingPageWarn, setMissingPageWarn] = useState(false);
  const awaitingReturnRef = useRef(false);

  useEffect(() => {
    setLiveConnected(initialConnected);
  }, [initialConnected]);

  const effectivePageUsername = useMemo(
    () =>
      cleanMessengerPageUsername(settings.messengerPageUsername) ||
      cleanMessengerPageUsername(livePageUsername),
    [settings.messengerPageUsername, livePageUsername]
  );

  const prefillText = useMemo(() => {
    const code = (personCode || '').trim();
    const name = (personName || '').trim();
    return [code, name].filter(Boolean).join(' ') || 'ST-101 Rahim';
  }, [personCode, personName]);

  const connectUrl = useMemo(() => {
    if (!effectivePageUsername) return '';
    return buildMessengerConnectUrl(effectivePageUsername, personCode, personName);
  }, [effectivePageUsername, personCode, personName]);

  const verifyStatus = useCallback(
    async (silent = false) => {
      if (!silent) {
        setCheckingStatus(true);
        setStatusMsg(null);
      }
      try {
        const res = await checkMessengerConnectionStatus({
          portalToken,
          studentId,
          teacherId,
        });
        if (res) {
          if (res.pageUsername) setLivePageUsername(res.pageUsername);
          setLiveConnected(Boolean(res.connected || initialConnected));
          if (!silent) {
            setStatusMsg({
              ok: Boolean(res.connected),
              text: res.connected
                ? lang === 'bn'
                  ? 'Facebook Messenger সফলভাবে Connect অবস্থায় আছে!'
                  : 'Facebook Messenger is connected!'
                : lang === 'bn'
                  ? `এখনও Messenger Connect পাওয়া যায়নি। Messenger-এ "${prefillText}" লিখে Send করুন, তারপর আবার যাচাই করুন।`
                  : `Not connected yet. Send "${prefillText}" in Messenger, then check again.`,
            });
          }
          if (res.connected) {
            await onRefresh?.();
          }
        }
      } finally {
        if (!silent) setCheckingStatus(false);
      }
    },
    [portalToken, studentId, teacherId, initialConnected, lang, prefillText, onRefresh]
  );

  useEffect(() => {
    void verifyStatus(true);
  }, [verifyStatus]);

  useEffect(() => {
    const onFocus = () => {
      if (!awaitingReturnRef.current) return;
      awaitingReturnRef.current = false;
      void verifyStatus(false);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [verifyStatus]);

  const handleEnablePush = async () => {
    setPushBusy(true);
    setStatusMsg(null);
    try {
      const res = await registerPushForActiveUser({
        settings,
        user,
        portalToken,
        studentId,
        teacherId,
        serverVapidPublicKey,
      });
      if (res.ok) {
        setStatusMsg({
          ok: true,
          text:
            lang === 'bn'
              ? 'Push নোটিফিকেশন সফলভাবে চালু হয়েছে!'
              : 'Push notifications enabled!',
        });
        await onRefresh?.();
      } else {
        setStatusMsg({
          ok: false,
          text:
            res.error ||
            (lang === 'bn'
              ? 'Push নোটিফিকেশন চালু করা যায়নি।'
              : 'Could not enable push notifications.'),
        });
      }
    } finally {
      setPushBusy(false);
    }
  };

  const handleCopyPrefill = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(prefillText);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  const pushGranted =
    typeof Notification !== 'undefined' && Notification.permission === 'granted';

  const wrapperClass =
    variant === 'card'
      ? 'p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs'
      : 'pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5 text-xs';

  return (
    <div className={wrapperClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
          <Bell className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
          <span>{lang === 'bn' ? 'Messenger ও Push নোটিফিকেশন' : 'Messenger & Push Alerts'}</span>
        </span>
        <div className="flex items-center gap-2 text-[11px] font-medium">
          {liveConnected ? (
            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{lang === 'bn' ? 'Messenger যুক্ত' : 'Messenger Connected'}</span>
            </span>
          ) : (
            <span className="text-slate-500">
              {lang === 'bn' ? 'Messenger সংযুক্ত নয়' : 'Not Connected'}
            </span>
          )}
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <button
            type="button"
            disabled={checkingStatus}
            onClick={() => void verifyStatus(false)}
            className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400 hover:underline disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${checkingStatus ? 'animate-spin' : ''}`} />
            <span>{lang === 'bn' ? 'যাচাই করুন' : 'Verify'}</span>
          </button>
        </div>
      </div>

      <div className="space-y-2">
        {connectUrl ? (
          <a
            href={connectUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              awaitingReturnRef.current = true;
              setMissingPageWarn(false);
            }}
            className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-semibold transition-colors text-center"
          >
            <MessageCircle className="w-4 h-4 shrink-0" />
            <span>
              {lang === 'bn'
                ? 'Facebook Messenger এ মেসেজ পেতে Connect করুন'
                : 'Connect Facebook Messenger for Alerts'}
            </span>
            <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-85" />
          </a>
        ) : (
          <button
            type="button"
            onClick={() => setMissingPageWarn(true)}
            className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-semibold transition-colors text-center"
          >
            <MessageCircle className="w-4 h-4 shrink-0" />
            <span>
              {lang === 'bn'
                ? 'Facebook Messenger এ মেসেজ পেতে Connect করুন'
                : 'Connect Facebook Messenger for Alerts'}
            </span>
            <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-85" />
          </button>
        )}

        <button
          type="button"
          disabled={pushBusy}
          onClick={() => void handleEnablePush()}
          className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg border border-emerald-700 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-slate-800 font-semibold disabled:opacity-50 transition-colors"
        >
          <BellRing className="w-3.5 h-3.5 shrink-0" />
          <span>
            {pushBusy
              ? '...'
              : pushGranted
                ? lang === 'bn'
                  ? 'Push Notification রিফ্রেশ করুন (চালু)'
                  : 'Refresh Push Notification (Active)'
                : lang === 'bn'
                  ? 'Push Notification চালু করুন'
                  : 'Enable Push Notification'}
          </span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
        <span>
          {lang === 'bn'
            ? `Messenger-এ লেখা থাকবে: "${prefillText}" — শুধু Send করলেই Connect হবে`
            : `Pre-filled text: "${prefillText}" — press Send to connect`}
        </span>
        <button
          type="button"
          onClick={handleCopyPrefill}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono shrink-0"
        >
          {copiedCode ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
          <span>{copiedCode ? (lang === 'bn' ? 'কপি হয়েছে' : 'Copied') : (lang === 'bn' ? 'কপি' : 'Copy')}</span>
        </button>
      </div>

      {missingPageWarn && !connectUrl && (
        <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200 space-y-1.5">
          <p>
            {lang === 'bn'
              ? 'Facebook Page Username এখনও সেট করা হয়নি। স্কুল অ্যাডমিন Settings -> Notification Settings থেকে Facebook Page Username যোগ করলে এই বাটনে ক্লিক করেই সরাসরি Messenger খুলবে।'
              : 'Facebook Page Username is not configured yet. Ask an admin to set it in Settings -> Notification Settings.'}
          </p>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="font-semibold underline text-amber-950 dark:text-amber-100"
            >
              {lang === 'bn' ? 'Notification Settings-এ যান →' : 'Open Notification Settings →'}
            </button>
          )}
        </div>
      )}

      {statusMsg && (
        <p
          className={`text-[11px] leading-relaxed ${
            statusMsg.ok
              ? 'text-emerald-700 dark:text-emerald-300'
              : 'text-rose-600 dark:text-rose-400 font-medium'
          }`}
        >
          {statusMsg.text}
        </p>
      )}
    </div>
  );
};
