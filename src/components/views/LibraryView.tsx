import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Plus,
  Search,
  Upload,
  FileText,
  Download,
  Eye,
  Trash2,
  Edit3,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Users,
} from 'lucide-react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../../lib/firebase';
import { enqueueOperation } from '../../lib/offlineSync';
import { useT } from '../../i18n/translations';
import { getSchoolClassOptions } from '../../lib/whatsappTemplates';
import { uploadPdfToCloudinary } from '../../lib/cloudinary';
import { CloudinaryImageUpload } from '../CloudinaryImageUpload';
import type {
  Language,
  LibraryBook,
  LibraryCategory,
  LibraryVisibility,
  SchoolSettings,
  StudentPrivateRecord,
  UserAccount,
} from '../../types/school';

interface LibraryViewProps {
  lang: Language;
  user: UserAccount;
  settings: SchoolSettings;
  books: LibraryBook[];
  myStudents: StudentPrivateRecord[];
  isOffline?: boolean;
  portalToken?: string | null;
  isCredentialSession?: boolean;
  onOpenSettings: () => void;
  onPendingChanged?: () => void | Promise<void>;
  onLocalBooksChange?: React.Dispatch<React.SetStateAction<LibraryBook[]>>;
}

const VISIBILITY_LABELS: Record<LibraryVisibility, { bn: string; en: string }> = {
  Public: { bn: 'Public (সাধারণ মানুষ, শিক্ষার্থী, শিক্ষক ও সকল)', en: 'Public (General Public & Everyone)' },
  All: { bn: 'সকল (শিক্ষার্থী, শিক্ষক ও কর্মচারী)', en: 'Everyone (Students, Teachers & Staff)' },
  Students: { bn: 'শুধুমাত্র শিক্ষার্থী', en: 'Students Only' },
  Teachers: { bn: 'শুধুমাত্র শিক্ষক ও কর্মচারী', en: 'Teachers & Staff Only' },
  Specific_Class: { bn: 'নির্দিষ্ট শ্রেণি (Class)', en: 'Specific Class Only' },
};

const CATEGORY_LABELS: Record<LibraryCategory, { bn: string; en: string }> = {
  Textbook: { bn: 'পাঠ্যবই (Textbook)', en: 'Textbook' },
  Reference: { bn: 'রেফারেন্স / সহায়িকা', en: 'Reference Book' },
  Literature: { bn: 'সাহিত্য ও গল্প', en: 'Literature & Story' },
  Science: { bn: 'বিজ্ঞান ও প্রযুক্তি', en: 'Science & Tech' },
  Exam_Guide: { bn: 'পরীক্ষা প্রস্তুতি গাইড', en: 'Exam Guide' },
  Other: { bn: 'অন্যান্য', en: 'Other' },
};

export const LibraryView: React.FC<LibraryViewProps> = ({
  lang,
  user,
  settings,
  books,
  myStudents,
  isOffline = false,
  portalToken,
  isCredentialSession = false,
  onOpenSettings,
  onPendingChanged,
  onLocalBooksChange,
}) => {
  const t = useT(lang);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const effectiveOffline = isOffline || (typeof navigator !== 'undefined' && !navigator.onLine);

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'All' | LibraryCategory>('All');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<LibraryBook | null>(null);
  const [saving, setSaving] = useState(false);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [pdfProgress, setPdfProgress] = useState(0);
  const [pdfStorageNote, setPdfStorageNote] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [previewBook, setPreviewBook] = useState<LibraryBook | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [loadingPdfId, setLoadingPdfId] = useState<string | null>(null);

  const [form, setForm] = useState({
    titleBn: '',
    titleEn: '',
    author: '',
    category: 'Textbook' as LibraryCategory,
    description: '',
    visibility: 'All' as LibraryVisibility,
    targetClass: 'Class 9',
    coverUrl: '',
    coverPublicId: '',
    pdfUrl: '',
    pdfFileName: '',
    pdfSizeBytes: 0,
    published: true,
  });

  const canManage =
    !isCredentialSession &&
    ['super_admin', 'school_admin', 'head_teacher', 'teacher'].includes(user.role);
  const isStaff = !['student', 'parent', 'scanner'].includes(user.role);
  const studentClassNames = new Set(myStudents.map((s) => s.className).filter(Boolean));

  const visibleBooks = books.filter((book) => {
    if (!canManage) {
      if (!book.published) return false;
      if (!isStaff) {
        if (book.visibility === 'Teachers') return false;
        if (book.visibility === 'Specific_Class') {
          if (book.targetClass && !studentClassNames.has(book.targetClass)) {
            return false;
          }
        }
      }
    }

    if (categoryFilter !== 'All' && book.category !== categoryFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      book.titleBn.toLowerCase().includes(q) ||
      book.titleEn.toLowerCase().includes(q) ||
      (book.author || '').toLowerCase().includes(q) ||
      (book.targetClass || '').toLowerCase().includes(q)
    );
  });

  useEffect(() => {
    return () => {
      if (previewBlobUrl) URL.revokeObjectURL(previewBlobUrl);
    };
  }, [previewBlobUrl]);

  const openCreate = () => {
    setEditing(null);
    setFormError(null);
    setPdfProgress(0);
    setPdfStorageNote(null);
    setForm({
      titleBn: '',
      titleEn: '',
      author: '',
      category: 'Textbook',
      description: '',
      visibility: 'Public',
      targetClass: 'Class 9',
      coverUrl: '',
      coverPublicId: '',
      pdfUrl: '',
      pdfFileName: '',
      pdfSizeBytes: 0,
      published: true,
    });
    setShowModal(true);
  };

  const openEdit = (book: LibraryBook) => {
    setEditing(book);
    setFormError(null);
    setPdfProgress(0);
    setPdfStorageNote(null);
    setForm({
      titleBn: book.titleBn,
      titleEn: book.titleEn,
      author: book.author || '',
      category: book.category,
      description: book.description || '',
      visibility: book.visibility,
      targetClass: book.targetClass || 'Class 9',
      coverUrl: book.coverUrl || '',
      coverPublicId: book.coverPublicId || '',
      pdfUrl: book.pdfUrl,
      pdfFileName: book.pdfFileName || '',
      pdfSizeBytes: book.pdfSizeBytes || 0,
      published: book.published,
    });
    setShowModal(true);
  };

  const handlePdfSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFormError(null);

    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setFormError(
        lang === 'bn'
          ? 'শুধুমাত্র PDF ফাইল আপলোড করা যাবে।'
          : 'Only PDF files are supported.'
      );
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setFormError(
        lang === 'bn'
          ? 'PDF ফাইলের সাইজ সর্বোচ্চ ২০ এমবি হতে পারবে।'
          : 'PDF file must be 20 MB or smaller.'
      );
      return;
    }

    setPdfUploading(true);
    setPdfProgress(5);
    setPdfStorageNote(null);
    try {
      try {
        const cldResult = await uploadPdfToCloudinary({
          file,
          folder: 'school/library',
          cloudName: settings.cloudinaryCloudName,
          uploadPreset: settings.cloudinaryUploadPreset,
          onProgress: (pct) => setPdfProgress(pct),
        });
        setForm((prev) => ({
          ...prev,
          pdfUrl: cldResult.secureUrl,
          pdfFileName: file.name,
          pdfSizeBytes: cldResult.bytes || file.size,
        }));
        setPdfStorageNote(
          lang === 'bn' ? 'PDF Cloudinary-তে সংরক্ষিত হয়েছে।' : 'PDF saved to Cloudinary.'
        );
        return;
      } catch (cldErr) {
        const msg = cldErr instanceof Error ? cldErr.message : '';
        if (msg !== 'CLOUDINARY_NOT_CONFIGURED') {
          throw cldErr;
        }
      }

      const idToken = await auth.currentUser?.getIdToken().catch(() => null);
      if (!idToken) {
        throw new Error(
          lang === 'bn'
            ? 'Cloudinary সেট করা নেই অথবা সক্রিয় লগইন সেশন পাওয়া যায়নি।'
            : 'Cloudinary is not configured or active sign-in is required.'
        );
      }

      const arrayBuf = await file.arrayBuffer();
      const uploaded = await new Promise<{
        pdfUrl: string;
        fileName: string;
        sizeBytes: number;
        storage?: 'cloudinary' | 'local';
      }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/library/upload-pdf');
        xhr.setRequestHeader('Content-Type', 'application/pdf');
        xhr.setRequestHeader('Authorization', `Bearer ${idToken}`);
        xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));

        xhr.upload.onprogress = (evt) => {
          if (evt.lengthComputable) {
            setPdfProgress(Math.round((evt.loaded / evt.total) * 100));
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              resolve(JSON.parse(xhr.responseText));
            } catch {
              reject(new Error('Invalid server response.'));
            }
          } else {
            let msg = `PDF upload failed (${xhr.status})`;
            try {
              const parsed = JSON.parse(xhr.responseText) as { error?: string };
              if (parsed.error) msg = parsed.error;
            } catch {
              // ignore
            }
            reject(new Error(msg));
          }
        };

        xhr.onerror = () => reject(new Error('Network error during PDF upload.'));
        xhr.send(arrayBuf);
      });

      setForm((prev) => ({
        ...prev,
        pdfUrl: uploaded.pdfUrl,
        pdfFileName: decodeURIComponent(uploaded.fileName || file.name),
        pdfSizeBytes: uploaded.sizeBytes || file.size,
      }));
      setPdfStorageNote(
        uploaded.storage === 'cloudinary'
          ? lang === 'bn'
            ? 'PDF Cloudinary-তে সংরক্ষিত হয়েছে।'
            : 'PDF saved to Cloudinary.'
          : lang === 'bn'
            ? 'Cloudinary কনফিগার না থাকায় সার্ভারে সংরক্ষিত হয়েছে (Cloudinary সেটআপে গেলে ক্লাউডে সেভ হবে)।'
            : 'Saved on local server (configure Cloudinary in Settings for cloud storage).'
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'PDF upload failed.');
    } finally {
      setPdfUploading(false);
    }
  };

  const handleSaveBook = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!form.pdfUrl.trim()) {
      setFormError(
        lang === 'bn'
          ? 'অনুগ্রহ করে একটি PDF ফাইল আপলোড করুন অথবা PDF লিংক দিন।'
          : 'Please upload a PDF file or provide a valid PDF URL.'
      );
      return;
    }

    const actorUid = auth.currentUser?.uid || user.uid || 'offline_user';
    const bookId = editing ? editing.id : `book_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const cleanTitleBn = (form.titleBn.trim() || form.titleEn.trim()).slice(0, 240);
    const cleanTitleEn = (form.titleEn.trim() || form.titleBn.trim()).slice(0, 240);
    const cleanTargetClass =
      form.visibility === 'Specific_Class' ? form.targetClass.trim().slice(0, 40) : '';

    const bookRecord: LibraryBook = {
      id: bookId,
      titleBn: cleanTitleBn,
      titleEn: cleanTitleEn,
      author: form.author.trim().slice(0, 160),
      category: form.category,
      description: form.description.trim().slice(0, 1000),
      visibility: form.visibility,
      targetClass: cleanTargetClass,
      coverUrl: form.coverUrl.trim().slice(0, 1000),
      coverPublicId: form.coverPublicId.trim().slice(0, 300),
      pdfUrl: form.pdfUrl.trim().slice(0, 1000),
      pdfFileName: (form.pdfFileName.trim() || 'book.pdf').slice(0, 240),
      pdfSizeBytes: Math.max(0, Number(form.pdfSizeBytes) || 0),
      published: form.published,
      createdBy: editing?.createdBy || actorUid,
      createdAt: editing?.createdAt,
    };

    if (effectiveOffline) {
      await enqueueOperation({
        type: 'library',
        action: editing ? 'update' : 'create',
        docId: bookId,
        payload: bookRecord as unknown as Record<string, unknown>,
      });
      onLocalBooksChange?.((prev) =>
        editing ? prev.map((b) => (b.id === bookId ? bookRecord : b)) : [bookRecord, ...prev]
      );
      await onPendingChanged?.();
      setShowModal(false);
      setFeedback({
        type: 'ok',
        text:
          lang === 'bn'
            ? `"${cleanTitleBn}" অফলাইনে সংরক্ষিত হয়েছে — অনলাইন হলে সিঙ্ক হবে।`
            : `"${cleanTitleEn}" saved offline — will sync when online.`,
      });
      return;
    }

    if (!auth.currentUser?.uid && !user.uid) return;

    setSaving(true);
    try {
      const now = serverTimestamp();
      const payload: Record<string, unknown> = {
        ...bookRecord,
        updatedAt: now,
      };

      if (editing) {
        payload.createdBy = editing.createdBy || actorUid;
        payload.createdAt = editing.createdAt || now;
      } else {
        payload.createdBy = actorUid;
        payload.createdAt = now;
      }

      const batch = writeBatch(db);
      batch.set(doc(db, 'library_books', bookId), payload);
      batch.set(doc(db, 'audit_logs', `log_${Date.now()}`), {
        action: editing ? 'UPDATE_LIBRARY_BOOK' : 'ADD_LIBRARY_BOOK',
        module: 'library_books',
        targetId: bookId,
        summary: `${editing ? 'Updated' : 'Added'} library book "${cleanTitleEn}" (${form.visibility})`.slice(
          0,
          500
        ),
        actorUid,
        actorEmail: (user.email || '').slice(0, 200),
        actorRole: user.role.slice(0, 60),
        createdAt: now,
      });

      await batch.commit();
      setShowModal(false);
      setFeedback({
        type: 'ok',
        text:
          lang === 'bn'
            ? `"${cleanTitleBn}" সফলভাবে লাইব্রেরীতে সংরক্ষিত হয়েছে।`
            : `"${cleanTitleEn}" saved to library.`,
      });
    } catch (err) {
      if (effectiveOffline) {
        await enqueueOperation({
          type: 'library',
          action: editing ? 'update' : 'create',
          docId: bookId,
          payload: bookRecord as unknown as Record<string, unknown>,
        });
        onLocalBooksChange?.((prev) =>
          editing ? prev.map((b) => (b.id === bookId ? bookRecord : b)) : [bookRecord, ...prev]
        );
        await onPendingChanged?.();
        setShowModal(false);
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? `"${cleanTitleBn}" অফলাইনে সংরক্ষিত হয়েছে — অনলাইন হলে সিঙ্ক হবে।`
              : `"${cleanTitleEn}" saved offline — will sync when online.`,
        });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      setFormError(msg);
      if (msg.toLowerCase().includes('permission')) {
        handleFirestoreError(err, OperationType.WRITE, 'library_books');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (book: LibraryBook) => {
    if (effectiveOffline) {
      await enqueueOperation({
        type: 'library',
        action: 'delete',
        docId: book.id,
        payload: { id: book.id },
      });
      onLocalBooksChange?.((prev) => prev.filter((b) => b.id !== book.id));
      await onPendingChanged?.();
      setFeedback({
        type: 'ok',
        text:
          lang === 'bn'
            ? 'বইটি অফলাইনে মুছে ফেলা হয়েছে — অনলাইন হলে সিঙ্ক হবে।'
            : 'Book queued for deletion offline.',
      });
      return;
    }

    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'library_books', book.id));
      await batch.commit();
      setFeedback({
        type: 'ok',
        text: lang === 'bn' ? 'বইটি লাইব্রেরী থেকে মুছে ফেলা হয়েছে।' : 'Book deleted from library.',
      });
    } catch (err) {
      if (effectiveOffline) {
        await enqueueOperation({
          type: 'library',
          action: 'delete',
          docId: book.id,
          payload: { id: book.id },
        });
        onLocalBooksChange?.((prev) => prev.filter((b) => b.id !== book.id));
        await onPendingChanged?.();
        setFeedback({
          type: 'ok',
          text:
            lang === 'bn'
              ? 'বইটি অফলাইনে মুছে ফেলা হয়েছে — অনলাইন হলে সিঙ্ক হবে।'
              : 'Book queued for deletion offline.',
        });
        return;
      }
      handleFirestoreError(err, OperationType.DELETE, `library_books/${book.id}`);
    }
  };

  const fetchAuthenticatedPdfBlobUrl = async (book: LibraryBook): Promise<string> => {
    if (book.pdfUrl.startsWith('http://') || book.pdfUrl.startsWith('https://')) {
      try {
        const resp = await fetch(book.pdfUrl);
        if (resp.ok) {
          const blob = await resp.blob();
          return URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
        }
      } catch {
        // Fallback to direct external URL if CORS prevents blob fetch
      }
      return book.pdfUrl;
    }

    const token = portalToken || (await auth.currentUser?.getIdToken().catch(() => null));
    if (!token) {
      throw new Error(
        lang === 'bn' ? 'PDF পড়ার জন্য লগইন টোকেন পাওয়া যায়নি।' : 'Authentication token required.'
      );
    }

    const resp = await fetch(book.pdfUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) {
      throw new Error(`Unable to load PDF (${resp.status})`);
    }
    const blob = await resp.blob();
    return URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
  };

  const handleReadPdf = async (book: LibraryBook) => {
    setLoadingPdfId(book.id);
    setFeedback(null);
    try {
      if (previewBlobUrl && previewBlobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewBlobUrl);
      }
      const url = await fetchAuthenticatedPdfBlobUrl(book);
      setPreviewBlobUrl(url);
      setPreviewBook(book);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to open PDF.',
      });
    } finally {
      setLoadingPdfId(null);
    }
  };

  const handleDownloadPdf = async (book: LibraryBook) => {
    setLoadingPdfId(book.id);
    setFeedback(null);
    try {
      const url = await fetchAuthenticatedPdfBlobUrl(book);
      const a = document.createElement('a');
      a.href = url;
      a.download = book.pdfFileName || `${book.titleEn.replace(/[^\w-]+/g, '_')}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (url.startsWith('blob:')) {
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'PDF download failed.',
      });
    } finally {
      setLoadingPdfId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
            {t('library')}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {lang === 'bn'
              ? 'পাঠ্যবই, সহায়িকা ও পিডিএফ বই — নির্ধারিত শিক্ষার্থী, শিক্ষক বা শ্রেণি অনুযায়ী প্রদর্শিত হয়'
              : 'Digital textbooks, guides, and PDF resources with role & class-based access control.'}
          </p>
        </div>

        {canManage && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {t('addBook')}
          </button>
        )}
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={lang === 'bn' ? 'বইয়ের নাম বা লেখক খুঁজুন...' : 'Search by book title or author...'}
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
          />
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as 'All' | LibraryCategory)}
          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
        >
          <option value="All">{lang === 'bn' ? 'সকল বিভাগ' : 'All Categories'}</option>
          {(Object.keys(CATEGORY_LABELS) as LibraryCategory[]).map((cat) => (
            <option key={cat} value={cat}>
              {CATEGORY_LABELS[cat][lang]}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
        {visibleBooks.map((book) => (
          <div
            key={book.id}
            className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col justify-between"
          >
            <div>
              <div className="h-44 bg-slate-100 dark:bg-slate-950 relative overflow-hidden flex items-center justify-center border-b border-slate-200 dark:border-slate-800">
                {book.coverUrl ? (
                  <img
                    src={book.coverUrl}
                    alt={book.titleEn}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center p-6 text-center space-y-2 text-emerald-900 dark:text-emerald-400">
                    <BookOpen className="w-10 h-10 opacity-80" />
                    <span className="text-xs font-semibold line-clamp-2 max-w-[200px]">
                      {lang === 'bn' ? book.titleBn : book.titleEn}
                    </span>
                  </div>
                )}
                <span className="absolute top-3 left-3 px-2.5 py-1 rounded-md bg-slate-950/75 text-white text-[11px] font-medium">
                  {CATEGORY_LABELS[book.category]?.[lang] || book.category}
                </span>
              </div>

              <div className="p-5 space-y-2.5">
                <div>
                  <h3 className="text-base font-bold text-slate-950 dark:text-white line-clamp-1">
                    {lang === 'bn' ? book.titleBn : book.titleEn}
                  </h3>
                  <p className="text-xs text-slate-500 line-clamp-1">
                    {lang === 'bn' ? book.titleEn : book.titleBn}
                    {book.author ? ` · ${book.author}` : ''}
                  </p>
                </div>

                {book.description && (
                  <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">
                    {book.description}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-medium">
                    <Users className="w-3 h-3" />
                    {book.visibility === 'Specific_Class'
                      ? `${lang === 'bn' ? 'শ্রেণি' : 'Class'}: ${book.targetClass || '-'}`
                      : VISIBILITY_LABELS[book.visibility]?.[lang]}
                  </span>
                  {book.pdfSizeBytes ? (
                    <span className="font-mono text-slate-500">
                      {(book.pdfSizeBytes / (1024 * 1024)).toFixed(2)} MB PDF
                    </span>
                  ) : (
                    <span className="font-mono text-slate-500">PDF</span>
                  )}
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950/40 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleReadPdf(book)}
                  disabled={loadingPdfId === book.id}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50"
                >
                  {loadingPdfId === book.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                  <span>{lang === 'bn' ? 'পড়ুন' : 'Read PDF'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadPdf(book)}
                  disabled={loadingPdfId === book.id}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{lang === 'bn' ? 'ডাউনলোড' : 'Download'}</span>
                </button>
              </div>

              {canManage && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openEdit(book)}
                    className="p-1.5 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    title={t('edit')}
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(book)}
                    className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600"
                    title={t('delete')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
        ))}

        {visibleBooks.length === 0 && (
          <div className="md:col-span-2 xl:col-span-3 p-12 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
            <BookOpen className="w-10 h-10 mx-auto text-slate-400" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              {lang === 'bn'
                ? 'এই মুহূর্তে প্রদর্শনের জন্য কোনো বই পাওয়া যায়নি।'
                : 'No library books match your access level or filter.'}
            </p>
          </div>
        )}
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveBook}
            className="max-w-2xl w-full max-h-[92vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5 text-xs"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-950 dark:text-white">
                {editing ? t('edit') : t('addBook')}
              </h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'বইয়ের নাম (বাংলা)' : 'Book Title (Bangla)'}
                </label>
                <input
                  required
                  value={form.titleBn}
                  onChange={(e) => setForm({ ...form, titleBn: e.target.value })}
                  placeholder="যেমন: মাধ্যমিক গণিত"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'বইয়ের নাম (ইংরেজি)' : 'Book Title (English)'}
                </label>
                <input
                  required
                  value={form.titleEn}
                  onChange={(e) => setForm({ ...form, titleEn: e.target.value })}
                  placeholder="e.g. Secondary Mathematics"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'লেখক / প্রকাশনী (ঐচ্ছিক)' : 'Author / Publisher (Optional)'}
                </label>
                <input
                  value={form.author}
                  onChange={(e) => setForm({ ...form, author: e.target.value })}
                  placeholder="NCTB / Author Name"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div>
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'বইয়ের বিভাগ' : 'Category'}
                </label>
                <select
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value as LibraryCategory })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {(Object.keys(CATEGORY_LABELS) as LibraryCategory[]).map((cat) => (
                    <option key={cat} value={cat}>
                      {CATEGORY_LABELS[cat][lang]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block mb-1 font-semibold text-emerald-900 dark:text-emerald-400">
                  {lang === 'bn' ? 'কে কে এই বই দেখতে পারবে? (ড্রপডাউন)' : 'Who Can View This Book?'}
                </label>
                <select
                  value={form.visibility}
                  onChange={(e) =>
                    setForm({ ...form, visibility: e.target.value as LibraryVisibility })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 font-medium"
                >
                  {(Object.keys(VISIBILITY_LABELS) as LibraryVisibility[]).map((vis) => (
                    <option key={vis} value={vis}>
                      {VISIBILITY_LABELS[vis][lang]}
                    </option>
                  ))}
                </select>
              </div>

              {form.visibility === 'Specific_Class' ? (
                <div>
                  <label className="block mb-1 font-medium">
                    {lang === 'bn' ? 'নির্দিষ্ট শ্রেণি নির্বাচন করুন' : 'Target Class'}
                  </label>
                  <select
                    value={form.targetClass}
                    onChange={(e) => setForm({ ...form, targetClass: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    {getSchoolClassOptions(settings, myStudents, [form.targetClass]).map((cls) => (
                      <option key={cls} value={cls}>
                        {cls}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="flex items-end">
                  <label className="flex items-center gap-2 py-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={form.published}
                      onChange={(e) => setForm({ ...form, published: e.target.checked })}
                    />
                    <span>{lang === 'bn' ? 'লাইব্রেরীতে প্রকাশিত রাখুন' : 'Published in Library'}</span>
                  </label>
                </div>
              )}

              <div className="sm:col-span-2">
                <label className="block mb-1 font-medium">
                  {lang === 'bn' ? 'সংক্ষিপ্ত বিবরণ (ঐচ্ছিক)' : 'Short Description (Optional)'}
                </label>
                <textarea
                  rows={2}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {lang === 'bn' ? 'বইয়ের প্রচ্ছদ ছবি (ঐচ্ছিক)' : 'Book Cover Image (Optional)'}
                </span>
                {form.coverUrl && (
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, coverUrl: '', coverPublicId: '' })}
                    className="text-rose-600 hover:underline"
                  >
                    {lang === 'bn' ? 'ছবি সরান' : 'Remove cover'}
                  </button>
                )}
              </div>
              <CloudinaryImageUpload
                lang={lang}
                folder="school/library"
                currentUrl={form.coverUrl}
                cloudName={settings.cloudinaryCloudName}
                uploadPreset={settings.cloudinaryUploadPreset}
                label={lang === 'bn' ? 'প্রচ্ছদ ছবি আপলোড (ঐচ্ছিক)' : 'Upload Cover Image (Optional)'}
                onUploaded={(res) =>
                  setForm((prev) => ({
                    ...prev,
                    coverUrl: res.secureUrl,
                    coverPublicId: res.publicId,
                  }))
                }
                onOpenSettings={() => {
                  setShowModal(false);
                  onOpenSettings();
                }}
              />
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3 bg-slate-50/70 dark:bg-slate-950/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">
                    {lang === 'bn' ? 'বইয়ের PDF ফাইল আপলোড (Cloudinary)' : 'Upload Book PDF (Cloudinary)'}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {lang === 'bn'
                      ? 'সর্বোচ্চ ২০ এমবি .pdf ফাইল সরাসরি Cloudinary-তে সংরক্ষিত হবে'
                      : 'Max 20 MB .pdf document saved directly to Cloudinary'}
                  </p>
                </div>
                <input
                  ref={pdfInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  onChange={handlePdfSelect}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => pdfInputRef.current?.click()}
                  disabled={pdfUploading}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-emerald-900 text-white font-medium hover:opacity-90 disabled:opacity-50"
                >
                  {pdfUploading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Upload className="w-4 h-4" />
                  )}
                  <span>
                    {pdfUploading
                      ? `${pdfProgress}%`
                      : lang === 'bn'
                        ? 'PDF ফাইল নির্বাচন করুন'
                        : 'Choose PDF File'}
                  </span>
                </button>
              </div>

              {form.pdfUrl && (
                <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 space-y-1 text-emerald-900 dark:text-emerald-200">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-4 h-4 shrink-0" />
                      <span className="truncate font-medium">{form.pdfFileName || form.pdfUrl}</span>
                    </div>
                    {form.pdfSizeBytes > 0 && (
                      <span className="font-mono shrink-0">
                        {(form.pdfSizeBytes / (1024 * 1024)).toFixed(2)} MB
                      </span>
                    )}
                  </div>
                  {(pdfStorageNote || form.pdfUrl.includes('res.cloudinary.com')) && (
                    <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                      {pdfStorageNote || (lang === 'bn' ? 'Cloudinary ক্লাউড লিংক সংযুক্ত' : 'Cloudinary cloud URL linked')}
                    </p>
                  )}
                </div>
              )}

              <div>
                <label className="block mb-1 text-[11px] text-slate-500">
                  {lang === 'bn'
                    ? 'অথবা সরাসরি PDF URL দিন (ঐচ্ছিক)'
                    : 'Or paste an external HTTPS PDF link (Optional)'}
                </label>
                <input
                  value={form.pdfUrl}
                  onChange={(e) => setForm({ ...form, pdfUrl: e.target.value })}
                  placeholder="/api/library/pdf/... or https://..."
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </div>
            </div>

            {formError && (
              <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
                {formError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 font-medium"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={saving || pdfUploading}
                className="px-4 py-2 rounded-lg bg-emerald-900 text-white font-medium hover:bg-emerald-800 disabled:opacity-50"
              >
                {saving ? '...' : t('save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {previewBook && previewBlobUrl && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-5xl w-full h-[90vh] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-950 dark:text-white truncate">
                  {lang === 'bn' ? previewBook.titleBn : previewBook.titleEn}
                </h3>
                <p className="text-xs text-slate-500 truncate">{previewBook.pdfFileName}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleDownloadPdf(previewBook)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{lang === 'bn' ? 'ডাউনলোড' : 'Download'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (previewBlobUrl.startsWith('blob:')) URL.revokeObjectURL(previewBlobUrl);
                    setPreviewBlobUrl(null);
                    setPreviewBook(null);
                  }}
                  className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <iframe
              src={previewBlobUrl}
              title={previewBook.titleEn}
              className="w-full flex-1 bg-slate-100 dark:bg-slate-950"
            />
          </div>
        </div>
      )}
    </div>
  );
};
