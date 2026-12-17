import React, { useState } from 'react';
import { Download, FileSpreadsheet, Printer, RefreshCw, RotateCw } from 'lucide-react';
import {
  CR80_HEIGHT_MM,
  CR80_WIDTH_MM,
  downloadIdCardA4SheetPdf,
  downloadStandardIdCardPdf,
  type IdCardOrientation,
  type IdCardPersonData,
} from '../lib/idCardPdf';
import type { Language, SchoolSettings } from '../types/school';

interface StandardIdCardProps {
  lang: Language;
  settings: SchoolSettings;
  person: IdCardPersonData;
  qrDataUrl?: string;
  onRegenerateQr?: () => void;
  qrActionLabel?: string;
  compact?: boolean;
}

export const StandardIdCard: React.FC<StandardIdCardProps> = ({
  lang,
  settings,
  person,
  qrDataUrl,
  onRegenerateQr,
  qrActionLabel,
  compact = false,
}) => {
  const [orientation, setOrientation] = useState<IdCardOrientation>('portrait');
  const [downloadingCr80, setDownloadingCr80] = useState(false);
  const [downloadingA4, setDownloadingA4] = useState(false);

  const roleBadge =
    person.category === 'teacher'
      ? lang === 'bn'
        ? 'শিক্ষক আইডি'
        : 'TEACHER ID'
      : person.category === 'staff'
        ? lang === 'bn'
          ? 'কর্মচারী আইডি'
          : 'STAFF ID'
        : lang === 'bn'
          ? 'শিক্ষার্থী আইডি'
          : 'STUDENT ID';

  const roleBgClass =
    person.category === 'teacher'
      ? 'bg-blue-700'
      : person.category === 'staff'
        ? 'bg-amber-700'
        : 'bg-emerald-800';

  const handleDownloadCr80 = async () => {
    setDownloadingCr80(true);
    try {
      await downloadStandardIdCardPdf(person, settings, lang, orientation);
    } finally {
      setDownloadingCr80(false);
    }
  };

  const handleDownloadA4 = async () => {
    setDownloadingA4(true);
    try {
      await downloadIdCardA4SheetPdf([person], settings, lang, orientation, 'ID_Card_A4_CR80');
    } finally {
      setDownloadingA4(false);
    }
  };

  const handlePrintCr80 = () => {
    document.body.classList.add('printing-cr80-only');
    const cleanup = () => {
      document.body.classList.remove('printing-cr80-only');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    window.setTimeout(cleanup, 1500);
  };

  const cardSizeStyle =
    orientation === 'portrait'
      ? {
          width: compact ? '230px' : '264px',
          aspectRatio: `${CR80_HEIGHT_MM} / ${CR80_WIDTH_MM}`,
        }
      : {
          width: compact ? '316px' : '372px',
          aspectRatio: `${CR80_WIDTH_MM} / ${CR80_HEIGHT_MM}`,
        };

  const printClass =
    orientation === 'portrait' ? 'cr80-print-card-portrait' : 'cr80-print-card-landscape';

  return (
    <div className="space-y-4">
      {/* Top Controls (Screen Only) */}
      <div className="flex flex-wrap items-center justify-between gap-2 no-print">
        <span className="text-[11px] font-mono px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
          ISO/IEC 7810 ID-1 (CR80):{' '}
          {orientation === 'portrait'
            ? `${CR80_HEIGHT_MM} × ${CR80_WIDTH_MM} mm`
            : `${CR80_WIDTH_MM} × ${CR80_HEIGHT_MM} mm`}
        </span>

        <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px]">
          <button
            type="button"
            onClick={() => setOrientation('portrait')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
              orientation === 'portrait'
                ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <RotateCw className="w-3 h-3" />
            {lang === 'bn' ? 'লম্বালম্বি (54×86mm)' : 'Portrait (54×86mm)'}
          </button>
          <button
            type="button"
            onClick={() => setOrientation('landscape')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
              orientation === 'landscape'
                ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <RotateCw className="w-3 h-3 rotate-90" />
            {lang === 'bn' ? 'আড়াআড়ি (86×54mm)' : 'Landscape (86×54mm)'}
          </button>
        </div>
      </div>

      {/* Standard CR80 Preview & Print Sheet (Front + Back) */}
      <div className="flex flex-wrap items-start justify-center gap-5 cr80-print-sheet">
        {/* FRONT CARD */}
        <div
          style={cardSizeStyle}
          className={`${printClass} rounded-xl border border-slate-300 bg-white text-slate-900 shadow-sm overflow-hidden flex flex-col justify-between shrink-0 print-card`}
        >
          {/* Header */}
          <div className="bg-emerald-950 text-white px-3 py-2 border-b-2 border-emerald-500">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {settings.logoUrl ? (
                  <img
                    src={settings.logoUrl}
                    alt={settings.nameEn}
                    referrerPolicy="no-referrer"
                    className="w-7 h-7 rounded-md bg-white p-0.5 object-cover shrink-0"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-md bg-white text-emerald-950 font-bold text-[11px] flex items-center justify-center shrink-0">
                    {(settings.nameEn || 'PB').slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-[10px] font-bold leading-tight truncate">{settings.nameBn}</p>
                  <p className="text-[8.5px] text-emerald-200 leading-tight truncate">
                    {settings.nameEn}
                  </p>
                </div>
              </div>
              {orientation === 'landscape' && (
                <span
                  className={`${roleBgClass} text-white text-[8.5px] font-bold px-2 py-0.5 rounded border border-white/60 shrink-0`}
                >
                  {roleBadge}
                </span>
              )}
            </div>
            {orientation === 'portrait' && (
              <div className="mt-1.5 flex justify-center">
                <span
                  className={`${roleBgClass} text-white text-[9px] font-bold px-2.5 py-0.5 rounded border border-white/60`}
                >
                  {roleBadge}
                </span>
              </div>
            )}
          </div>

          {/* Body */}
          {orientation === 'portrait' ? (
            <div className="flex-1 px-3 py-2.5 flex flex-col items-center justify-between text-center gap-1.5">
              <div className="w-[68px] h-[80px] rounded-lg overflow-hidden bg-slate-100 border-2 border-emerald-700 flex items-center justify-center font-bold text-emerald-900 shrink-0">
                {person.photoUrl ? (
                  <img
                    src={person.photoUrl}
                    alt={person.nameEn}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-base">{(person.nameEn || 'ID').slice(0, 2).toUpperCase()}</span>
                )}
              </div>

              <div className="space-y-0.5 w-full">
                <p className="text-[12px] font-bold text-slate-950 leading-tight truncate">
                  {person.nameBn || person.nameEn}
                </p>
                <p className="text-[9.5px] font-semibold text-slate-700 leading-tight truncate">
                  {person.nameEn}
                </p>
                <p className="inline-block font-mono text-[9.5px] font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-900 border border-emerald-200 mt-0.5">
                  ID: {person.code}
                </p>
                <p className="text-[9.5px] font-semibold text-slate-800 truncate pt-0.5">
                  {lang === 'bn' ? person.subtitleBn || person.subtitleEn : person.subtitleEn || person.subtitleBn}
                </p>
                {person.detailLine && (
                  <p className="text-[8.5px] text-slate-600 truncate">{person.detailLine}</p>
                )}
                {(person.bloodGroup || person.academicYear) && (
                  <p className="text-[8.5px] font-semibold text-rose-700 truncate">
                    {[
                      person.bloodGroup ? `Blood: ${person.bloodGroup}` : '',
                      person.academicYear ? `Session: ${person.academicYear}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
              </div>

              <div className="flex flex-col items-center gap-0.5">
                {qrDataUrl ? (
                  <div className="p-1 rounded-lg border border-slate-300 bg-white">
                    <img src={qrDataUrl} alt="QR ID" className="w-[74px] h-[74px]" />
                  </div>
                ) : (
                  <div className="w-[74px] h-[74px] rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-[8px] text-slate-400">
                    QR Pending
                  </div>
                )}
                <p className="font-mono text-[7.5px] text-slate-500 truncate max-w-[180px]">
                  {person.qrToken || 'NO-QR-TOKEN'}
                </p>
              </div>
            </div>
          ) : (
            <div className="flex-1 px-3 py-2 flex items-center gap-2.5">
              {/* Left Photo */}
              <div className="flex flex-col items-center gap-1 shrink-0">
                <div className="w-[68px] h-[84px] rounded-lg overflow-hidden bg-slate-100 border-2 border-emerald-700 flex items-center justify-center font-bold text-emerald-900">
                  {person.photoUrl ? (
                    <img
                      src={person.photoUrl}
                      alt={person.nameEn}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="text-sm">{(person.nameEn || 'ID').slice(0, 2).toUpperCase()}</span>
                  )}
                </div>
                {person.bloodGroup && (
                  <span className="text-[8px] font-bold px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                    Blood: {person.bloodGroup}
                  </span>
                )}
              </div>

              {/* Center Info */}
              <div className="flex-1 min-w-0 space-y-0.5 text-left">
                <p className="text-[12px] font-bold text-slate-950 leading-tight truncate">
                  {person.nameBn || person.nameEn}
                </p>
                <p className="text-[9.5px] font-semibold text-slate-700 leading-tight truncate">
                  {person.nameEn}
                </p>
                <p className="inline-block font-mono text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-900 border border-emerald-200">
                  ID: {person.code}
                </p>
                <p className="text-[9.5px] font-semibold text-slate-800 truncate pt-0.5">
                  {lang === 'bn' ? person.subtitleBn || person.subtitleEn : person.subtitleEn || person.subtitleBn}
                </p>
                {person.detailLine && (
                  <p className="text-[8.5px] text-slate-600 truncate">{person.detailLine}</p>
                )}
                {person.academicYear && (
                  <p className="text-[8.5px] text-slate-500 truncate">Session: {person.academicYear}</p>
                )}
                {person.phone && (
                  <p className="text-[8.5px] font-mono text-slate-700 truncate">Tel: {person.phone}</p>
                )}
              </div>

              {/* Right QR */}
              <div className="flex flex-col items-center gap-0.5 shrink-0">
                {qrDataUrl ? (
                  <div className="p-1 rounded-lg border border-slate-300 bg-white">
                    <img src={qrDataUrl} alt="QR ID" className="w-[74px] h-[74px]" />
                  </div>
                ) : (
                  <div className="w-[74px] h-[74px] rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-[8px] text-slate-400">
                    QR Pending
                  </div>
                )}
                <p className="font-mono text-[7px] text-slate-500 max-w-[82px] truncate">
                  {person.qrToken || 'Pending'}
                </p>
              </div>
            </div>
          )}

          {/* Footer */}
          <div className="bg-emerald-950 text-white px-3 py-1.5 text-center text-[8px] truncate">
            {settings.website || settings.addressEn || settings.addressBn || 'Verified Institutional ID'}
          </div>
        </div>

        {/* BACK CARD */}
        <div
          style={cardSizeStyle}
          className={`${printClass} rounded-xl border border-slate-300 bg-white text-slate-900 shadow-sm overflow-hidden flex flex-col justify-between shrink-0 print-card`}
        >
          <div className="bg-emerald-950 text-white px-3 py-2 border-b-2 border-emerald-500 text-center">
            <p className="text-[9.5px] font-bold tracking-wide">
              {lang === 'bn' ? 'জরুরি ও অফিসিয়াল তথ্য' : 'EMERGENCY & CARDHOLDER DETAILS'}
            </p>
            <p className="text-[8px] text-emerald-200 truncate">
              {lang === 'bn' ? settings.nameBn : settings.nameEn}
            </p>
          </div>

          <div className="flex-1 px-2.5 py-1.5 flex flex-col justify-between gap-1 text-[8.5px]">
            {person.category === 'student' ? (
              <div className="space-y-1">
                <div className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 flex justify-between gap-2">
                  <span className="text-slate-500 shrink-0">
                    {lang === 'bn' ? 'অভিভাবকের নাম:' : 'Guardian:'}
                  </span>
                  <span className="font-bold text-slate-900 truncate">
                    {person.guardianName || '-'}
                  </span>
                </div>
                <div className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 flex justify-between gap-2">
                  <span className="text-slate-500 shrink-0">
                    {lang === 'bn' ? 'অভিভাবকের মোবাইল:' : 'Mobile:'}
                  </span>
                  <span className="font-mono font-bold text-slate-900 truncate">
                    {person.guardianPhone || person.phone || '-'}
                  </span>
                </div>
                <div className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 flex justify-between gap-2">
                  <span className="text-slate-500 shrink-0">
                    {lang === 'bn' ? 'ঠিকানা:' : 'Address:'}
                  </span>
                  <span className="font-medium text-slate-800 truncate">
                    {person.address || '-'}
                  </span>
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 flex justify-between gap-2">
                  <span className="text-slate-500 shrink-0">{lang === 'bn' ? 'আইডি:' : 'ID:'}</span>
                  <span className="font-mono font-bold text-slate-900 truncate">{person.code}</span>
                </div>
                <div className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 flex justify-between gap-2">
                  <span className="text-slate-500 shrink-0">
                    {lang === 'bn' ? 'জরুরি ফোন:' : 'Phone:'}
                  </span>
                  <span className="font-mono font-bold text-slate-900 truncate">
                    {person.phone || settings.phone || '-'}
                  </span>
                </div>
                <div className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 flex justify-between gap-2">
                  <span className="text-slate-500 shrink-0">
                    {lang === 'bn' ? 'ঠিকানা:' : 'Address:'}
                  </span>
                  <span className="font-medium text-slate-800 truncate">
                    {person.address || '-'}
                  </span>
                </div>
              </div>
            )}

            <div className="px-2 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[8px] leading-tight text-slate-700 space-y-0.5">
              <p className="font-bold text-emerald-900">
                {lang === 'bn' ? 'কার্ড হারিয়ে গেলে জমা দিন:' : 'If found, please return to:'}
              </p>
              <p className="font-semibold text-slate-900 truncate">
                {lang === 'bn'
                  ? settings.nameBn || settings.nameEn
                  : settings.nameEn || settings.nameBn}
              </p>
              <p className="font-mono text-slate-700 truncate">
                {lang === 'bn' ? 'মোবাইল:' : 'Mobile:'} {settings.phone || '-'}
              </p>
              <p className="text-slate-700 line-clamp-2">
                {lang === 'bn' ? 'ঠিকানা:' : 'Address:'}{' '}
                {lang === 'bn'
                  ? settings.addressBn || settings.addressEn || '-'
                  : settings.addressEn || settings.addressBn || '-'}
              </p>
            </div>

            <div className="flex justify-end pt-1">
              <div className="text-center">
                <div className="w-28 border-t border-slate-500 pt-0.5 text-[7.5px] font-semibold text-slate-700">
                  {lang === 'bn' ? 'প্রধান শিক্ষকের স্বাক্ষর' : 'Head Teacher Signature'}
                </div>
              </div>
            </div>
          </div>

          <div className="bg-emerald-950 text-emerald-200 px-3 py-1 text-center font-mono text-[7.5px]">
            ISO/IEC 7810 ID-1 (CR80: 85.60 × 53.98 mm)
          </div>
        </div>
      </div>

      {/* Action Buttons (Screen Only) */}
      <div className="flex flex-wrap justify-center gap-2.5 no-print">
        <button
          type="button"
          onClick={handleDownloadCr80}
          disabled={downloadingCr80}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50"
        >
          <Download className="w-3.5 h-3.5" />
          {downloadingCr80
            ? '...'
            : lang === 'bn'
              ? 'PDF ডাউনলোড (CR80 স্ট্যান্ডার্ড)'
              : 'Download PDF (CR80 Standard)'}
        </button>

        <button
          type="button"
          onClick={handleDownloadA4}
          disabled={downloadingA4}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 text-xs font-medium hover:bg-emerald-100 dark:hover:bg-emerald-900/50 disabled:opacity-50"
        >
          <FileSpreadsheet className="w-3.5 h-3.5" />
          {downloadingA4
            ? '...'
            : lang === 'bn'
              ? 'A4 প্রিন্ট শিট PDF (১০০% স্কেল)'
              : 'A4 Print Sheet PDF (100% Scale)'}
        </button>

        <button
          type="button"
          onClick={handlePrintCr80}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
        >
          <Printer className="w-3.5 h-3.5" />
          {lang === 'bn' ? 'প্রিন্ট (CR80)' : 'Print (CR80)'}
        </button>

        {onRegenerateQr && (
          <button
            type="button"
            onClick={onRegenerateQr}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {qrActionLabel || (lang === 'bn' ? 'QR পরিবর্তন' : 'Regenerate QR')}
          </button>
        )}
      </div>
    </div>
  );
};
