import React, { useMemo } from 'react';
import { BellRing, Building2, ExternalLink, X } from 'lucide-react';
import { MESSENGER_CATEGORY_LIST } from '../lib/messagePolicy';
import type { Language, UserNotificationItem } from '../types/school';

interface OfficialAnnouncementPopupProps {
  lang: Language;
  schoolNameBn: string;
  schoolNameEn: string;
  notifications: UserNotificationItem[];
  onDismissPopup: (notifId: string) => void;
  onOpenNotification: (notif: UserNotificationItem) => void;
}

export const OfficialAnnouncementPopup: React.FC<OfficialAnnouncementPopupProps> = ({
  lang,
  schoolNameBn,
  schoolNameEn,
  notifications,
  onDismissPopup,
  onOpenNotification,
}) => {
  const activePopup = useMemo(() => {
    const candidates = notifications
      .filter((n) => !n.read && !n.popupDismissed && n.showPopup)
      .sort((a, b) => {
        const ta = new Date(a.serverSyncTime || a.eventTime || 0).getTime();
        const tb = new Date(b.serverSyncTime || b.eventTime || 0).getTime();
        return tb - ta;
      });
    return candidates[0] || null;
  }, [notifications]);

  if (!activePopup) return null;

  const categoryMeta = MESSENGER_CATEGORY_LIST.find((c) => c.key === activePopup.category);
  const categoryLabel = categoryMeta
    ? lang === 'bn'
      ? categoryMeta.labelBn
      : categoryMeta.labelEn
    : activePopup.category;

  const isOfficial = activePopup.category === 'official_announcement';
  const senderDisplay = isOfficial
    ? lang === 'bn'
      ? activePopup.senderName || schoolNameBn
      : activePopup.senderName || schoolNameEn
    : activePopup.senderName || (lang === 'bn' ? schoolNameBn : schoolNameEn);

  const timeStr = activePopup.eventTime
    ? new Date(activePopup.eventTime).toLocaleString(lang === 'bn' ? 'bn-BD' : 'en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

  return (
    <div
      role="dialog"
      aria-live="polite"
      aria-label={lang === 'bn' ? 'গুরুত্বপূর্ণ স্কুল বার্তা' : 'School Notification'}
      className="fixed top-4 right-4 left-4 sm:left-auto sm:w-[400px] z-[60] rounded-2xl border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden animate-in fade-in slide-in-from-top-3 duration-200"
    >
      <div className="bg-emerald-900 text-white px-4 py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isOfficial ? (
            <Building2 className="w-4 h-4 text-emerald-200 shrink-0" />
          ) : (
            <BellRing className="w-4 h-4 text-amber-300 shrink-0" />
          )}
          <span className="text-xs font-bold truncate">{senderDisplay}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-800 text-emerald-100 font-medium">
            {categoryLabel}
          </span>
          <button
            type="button"
            onClick={() => onDismissPopup(activePopup.id)}
            aria-label={lang === 'bn' ? 'পপআপ বন্ধ করুন' : 'Dismiss popup'}
            className="p-1 rounded-md hover:bg-emerald-800/80 text-emerald-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="p-4 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <h4 className="text-sm font-bold text-slate-950 dark:text-white leading-snug">
            {lang === 'bn'
              ? activePopup.titleBn || activePopup.titleEn
              : activePopup.titleEn || activePopup.titleBn}
          </h4>
          {timeStr && (
            <span className="text-[10px] text-slate-500 whitespace-nowrap shrink-0 mt-0.5">
              {timeStr}
            </span>
          )}
        </div>

        <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line break-words max-h-36 overflow-y-auto">
          {lang === 'bn'
            ? activePopup.bodyBn || activePopup.bodyEn
            : activePopup.bodyEn || activePopup.bodyBn}
        </p>

        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onDismissPopup(activePopup.id)}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            {lang === 'bn' ? 'ইনবক্সে রাখুন' : 'Keep in Inbox'}
          </button>
          <button
            type="button"
            onClick={() => onOpenNotification(activePopup)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-900 hover:bg-emerald-800 text-white text-xs font-semibold"
          >
            <span>{lang === 'bn' ? 'মেসেঞ্জারে খুলুন' : 'Open in Messenger'}</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
