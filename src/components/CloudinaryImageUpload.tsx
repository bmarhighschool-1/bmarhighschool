import React, { useRef, useState } from 'react';
import { CheckCircle2, ImagePlus, Loader2, AlertCircle, Settings } from 'lucide-react';
import { uploadToCloudinary, type CloudinaryFolder } from '../lib/cloudinary';
import type { Language } from '../types/school';

interface CloudinaryImageUploadProps {
  lang: Language;
  folder: CloudinaryFolder;
  currentUrl?: string;
  cloudName?: string;
  uploadPreset?: string;
  label?: string;
  onUploaded: (result: { secureUrl: string; publicId: string }) => void;
  onOpenSettings?: () => void;
}

export const CloudinaryImageUpload: React.FC<CloudinaryImageUploadProps> = ({
  lang,
  folder,
  currentUrl,
  cloudName,
  uploadPreset,
  label,
  onUploaded,
  onOpenSettings,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [needsConfig, setNeedsConfig] = useState(false);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    setProgress(5);
    setErrorMsg(null);
    setStatusMsg(null);
    setNeedsConfig(false);

    try {
      const result = await uploadToCloudinary({
        file,
        folder,
        cloudName,
        uploadPreset,
        onProgress: (pct) => setProgress(pct),
      });
      const origKb = Math.max(1, Math.round(result.originalBytes / 1024));
      const compKbNum = result.bytes / 1024;
      const compKb = compKbNum < 100 ? compKbNum.toFixed(1) : String(Math.round(compKbNum));
      const dimLabel = result.width && result.height ? ` • ${result.width}×${result.height}` : '';
      setStatusMsg(
        lang === 'bn'
          ? `Cloudinary-তে সংরক্ষিত (${origKb} KB → ${compKb} KB${dimLabel})`
          : `Saved to Cloudinary (${origKb} KB → ${compKb} KB${dimLabel})`
      );
      onUploaded({ secureUrl: result.secureUrl, publicId: result.publicId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      if (msg === 'CLOUDINARY_NOT_CONFIGURED') {
        setNeedsConfig(true);
        setErrorMsg(
          lang === 'bn'
            ? 'Cloudinary Cloud Name ও Upload Preset সেট করা নেই। অনুগ্রহ করে সেটিংস থেকে সংযুক্ত করুন।'
            : 'Cloudinary Cloud Name & Upload Preset are not configured yet. Configure them in Settings.'
        );
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-2.5">
      {label && (
        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
          {label}
        </label>
      )}
      <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60">
        <div className="w-20 h-20 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 shrink-0 flex items-center justify-center">
          {currentUrl ? (
            <img
              src={currentUrl}
              alt="Preview"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          ) : (
            <ImagePlus className="w-6 h-6 text-slate-400" />
          )}
        </div>

        <div className="flex-1 min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={inputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              {uploading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ImagePlus className="w-3.5 h-3.5" />
              )}
              {uploading
                ? `${lang === 'bn' ? 'আপলোড হচ্ছে' : 'Uploading'} ${progress}%`
                : lang === 'bn'
                  ? 'Cloudinary-তে ছবি আপলোড'
                  : 'Upload to Cloudinary'}
            </button>
            {needsConfig && onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-xs font-medium hover:bg-amber-100 transition-colors whitespace-nowrap shrink-0"
              >
                <Settings className="w-3.5 h-3.5" />
                {lang === 'bn' ? 'Cloudinary সেটআপ' : 'Configure Cloudinary'}
              </button>
            )}
          </div>

          {uploading && (
            <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-emerald-700 transition-all duration-150"
                style={{ width: `${progress}%` }}
              />
            </div>
          )}

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {lang === 'bn'
              ? 'JPG, PNG বা WebP (সর্বোচ্চ ১০ MB) — আপলোডের আগে স্বয়ংক্রিয়ভাবে সর্বোচ্চ ৩০ KB-তে কমপ্রেস হয়।'
              : 'JPG, PNG, or WebP (max 10 MB) — automatically compressed to ≤ 30 KB before Cloudinary upload.'}
          </p>

          {statusMsg && (
            <p className="inline-flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{statusMsg}</span>
            </p>
          )}
          {errorMsg && (
            <p className="inline-flex items-center gap-1.5 text-xs text-rose-700 dark:text-rose-400">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
