import React, { useMemo, useRef, useState } from 'react';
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
  const [localDismissedIds, setLocalDismissedIds] = useState<string[]>([]);
  const [dragOffsetX, setDragOffsetX] = useState<number>(0);
  const [dragging, setDragging] = useState<boolean>(false);
  const [exitingRight, setExitingRight] = useState<boolean>(false);
  const pointerStartXRef = useRef<number | null>(null);
  const pointerIdRef = useRef<number | null>(null);

  const dismissedSet = useMemo(() => new Set(localDismissedIds), [localDismissedIds]);

  const activePopup = useMemo(() => {
    const candidates = notifications
      .filter((n) => !n.read && !n.popupDismissed && n.showPopup && !dismissedSet.has(n.id))
      .sort((a, b) => {
        const ta = new Date(a.serverSyncTime || a.eventTime || 0).getTime();
        const tb = new Date(b.serverSyncTime || b.eventTime || 0).getTime();
        return tb - ta;
      });
    return candidates[0] || null;
  }, [notifications, dismissedSet]);

  if (!activePopup) return null;

  const commitDismiss = (notifId: string) => {
    setExitingRight(true);
    setDragging(false);
    setDragOffsetX(360);
    window.setTimeout(() => {
      setLocalDismissedIds((prev) => (prev.includes(notifId) ? prev : [...prev, notifId]));
      setDragOffsetX(0);
      setExitingRight(false);
      onDismissPopup(notifId);
    }, 160);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target && target.closest('button, a, input, select, textarea')) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    pointerStartXRef.current = e.clientX;
    pointerIdRef.current = e.pointerId;
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unsupported
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || pointerStartXRef.current === null || pointerIdRef.current !== e.pointerId) return;
    const dx = e.clientX - pointerStartXRef.current;
    // Right-swipe gesture only (clamp gentle resistance to the left)
    setDragOffsetX(dx > 0 ? Math.min(dx, 320) : Math.max(dx * 0.15, -18));
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || pointerIdRef.current !== e.pointerId) return;
    pointerStartXRef.current = null;
    pointerIdRef.current = null;
    setDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (dragOffsetX >= 68) {
      commitDismiss(activePopup.id);
    } else {
      setDragOffsetX(0);
    }
  };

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

  const opacity = exitingRight
    ? 0
    : dragOffsetX > 0
      ? Math.max(0.25, 1 - dragOffsetX / 220)
      : 1;

  return (
    <div
      role="dialog"
      aria-live="polite"
      aria-label={lang === 'bn' ? 'গুরুত্বপূর্ণ স্কুল বার্তা' : 'School Notification'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      style={{
        transform: `translate3d(${dragOffsetX}px, 0, 0)`,
        opacity,
        transition: dragging ? 'none' : 'transform 180ms ease-out, opacity 180ms ease-out',
      }}
      className="fixed top-4 right-4 left-4 sm:left-auto sm:w-[400px] z-[60] touch-pan-y select-none rounded-2xl border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden animate-in fade-in slide-in-from-top-3 duration-200 cursor-grab active:cursor-grabbing"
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
            onClick={() => commitDismiss(activePopup.id)}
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

        <div className="flex items-center justify-between text-[10px] text-slate-400">
          <span>
            {lang === 'bn' ? 'ডানে সোয়াইপ করে সরাতে পারবেন →' : 'Swipe right to dismiss →'}
          </span>
        </div>

        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => commitDismiss(activePopup.id)}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            {lang === 'bn' ? 'ইনবক্সে রাখুন' : 'Keep in Inbox'}
          </button>
          <button
            type="button"
            onClick={() => {
              setLocalDismissedIds((prev) =>
                prev.includes(activePopup.id) ? prev : [...prev, activePopup.id]
              );
              onOpenNotification(activePopup);
            }}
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

