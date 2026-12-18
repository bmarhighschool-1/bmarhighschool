import { auth } from './firebase';
import { enqueueOfflineUpload, type PendingUploadItem } from './offlineSync';

export type CloudinaryFolder =
  | 'school/banners'
  | 'school/students'
  | 'school/teachers'
  | 'school/notices'
  | 'school/branding'
  | 'school/library'
  | 'school/restored';

export interface CloudinaryUploadResult {
  secureUrl: string;
  publicId: string;
  bytes: number;
  originalBytes: number;
  width: number;
  height: number;
  isOfflineQueued?: boolean;
}

export const TARGET_MAX_IMAGE_BYTES = 30 * 1024; // 30 KB

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const ALLOWED_EXT_RE = /\.(jpe?g|png|webp)$/i;
const MAX_RAW_BYTES = 10 * 1024 * 1024; // 10 MB

function getBuildEnvCloudinary(): { cloudName?: string; uploadPreset?: string } | null {
  try {
    const g = globalThis as unknown as {
      __ENV_CLOUDINARY_PUBLIC__?: { cloudName?: string; uploadPreset?: string };
    };
    return g.__ENV_CLOUDINARY_PUBLIC__ ?? null;
  } catch {
    return null;
  }
}

export function validateImageFile(file: File): string | null {
  const mime = (file.type || '').toLowerCase();
  const hasAllowedType = ALLOWED_TYPES.has(mime) || (!mime && ALLOWED_EXT_RE.test(file.name));
  if (!hasAllowedType) {
    return 'Only JPG, PNG, and WebP image files are supported.';
  }
  if (file.size > MAX_RAW_BYTES) {
    return 'Image file size must be 10 MB or smaller.';
  }
  return null;
}

function buildCompressedFilename(originalName: string, mimeType: string): string {
  const ext =
    mimeType === 'image/webp' ? '.webp' : mimeType === 'image/png' ? '.png' : '.jpg';
  const base = (originalName || 'image').replace(/\.[^./\\]+$/, '') || 'image';
  return `${base}${ext}`;
}

async function decodeImageSource(
  file: Blob
): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        close: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to decode image file for compression.'));
      el.src = objectUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      close: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

async function renderScaledBlob(
  source: { draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void },
  width: number,
  height: number,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable for image compression.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (mimeType === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }

  source.draw(ctx, width, height);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) resolve(result);
        else reject(new Error('Image compression failed.'));
      },
      mimeType,
      quality
    );
  });

  // Some older engines silently fall back to PNG if WebP encoding isn't supported
  if (mimeType === 'image/webp' && blob.type !== 'image/webp') {
    return renderScaledBlob(source, width, height, 'image/jpeg', quality);
  }

  return blob;
}

export async function compressImage(
  file: File | Blob,
  maxDimension = 800,
  initialQuality = 0.88,
  targetMaxBytes = TARGET_MAX_IMAGE_BYTES
): Promise<{
  blob: Blob;
  width: number;
  height: number;
  mimeType: string;
  qualityUsed: number;
  targetReached: boolean;
}> {
  const source = await decodeImageSource(file);

  try {
    const origMaxDim = Math.max(source.width, source.height);
    const startDim = Math.max(1, Math.min(maxDimension, origMaxDim));

    // Preserve already-optimized images under 30 KB without extra re-encoding artifacts
    const srcMime = (file.type || '').toLowerCase();
    if (
      file.size > 0 &&
      file.size <= targetMaxBytes &&
      origMaxDim <= maxDimension &&
      ALLOWED_TYPES.has(srcMime)
    ) {
      return {
        blob: file,
        width: source.width,
        height: source.height,
        mimeType: srcMime,
        qualityUsed: 1,
        targetReached: true,
      };
    }

    const baseLadder = [startDim, 1100, 960, 800, 640, 512, 420, 340, 260, 200, 150, 112];
    const dimensionSteps = Array.from(
      new Set(baseLadder.filter((d) => d > 0 && d <= startDim))
    ).sort((a, b) => b - a);
    if (dimensionSteps.length === 0) dimensionSteps.push(startDim);

    const maxQ = Math.min(0.92, Math.max(0.5, initialQuality));
    const minComfortQ = 0.46;

    type CompressedCandidate = {
      blob: Blob;
      width: number;
      height: number;
      mimeType: string;
      qualityUsed: number;
    };

    const smallestHolder: { current: CompressedCandidate | null } = { current: null };

    const recordCandidate = (
      blob: Blob,
      width: number,
      height: number,
      qualityUsed: number
    ) => {
      if (!smallestHolder.current || blob.size < smallestHolder.current.blob.size) {
        smallestHolder.current = {
          blob,
          width,
          height,
          mimeType: blob.type || 'image/webp',
          qualityUsed,
        };
      }
    };

    const encodeAt = async (
      dim: number,
      quality: number,
      mime: 'image/webp' | 'image/jpeg' = 'image/webp'
    ) => {
      const scale = Math.min(1, dim / Math.max(source.width, source.height));
      const w = Math.max(1, Math.round(source.width * scale));
      const h = Math.max(1, Math.round(source.height * scale));
      const blob = await renderScaledBlob(source, w, h, mime, quality);
      recordCandidate(blob, w, h, quality);
      return { blob, width: w, height: h };
    };

    // Stage 1: Preserve highest resolution possible while binary-searching quality for <= targetMaxBytes
    for (const dim of dimensionSteps) {
      const highTry = await encodeAt(dim, maxQ);
      if (highTry.blob.size <= targetMaxBytes) {
        return {
          blob: highTry.blob,
          width: highTry.width,
          height: highTry.height,
          mimeType: highTry.blob.type || 'image/webp',
          qualityUsed: maxQ,
          targetReached: true,
        };
      }

      const lowTry = await encodeAt(dim, minComfortQ);
      if (lowTry.blob.size <= targetMaxBytes) {
        let low = minComfortQ;
        let high = maxQ;
        let best = { ...lowTry, qualityUsed: minComfortQ };

        for (let iter = 0; iter < 5; iter += 1) {
          const mid = Number(((low + high) / 2).toFixed(2));
          if (mid <= low || mid >= high) break;
          const midTry = await encodeAt(dim, mid);
          if (midTry.blob.size <= targetMaxBytes) {
            best = { ...midTry, qualityUsed: mid };
            low = mid;
          } else {
            high = mid;
          }
        }

        return {
          blob: best.blob,
          width: best.width,
          height: best.height,
          mimeType: best.blob.type || 'image/webp',
          qualityUsed: best.qualityUsed,
          targetReached: true,
        };
      }
    }

    // Stage 2: Safety fallback for very dense images — step down quality and small dimensions to hit <= 30 KB
    const fallbackDims = Array.from(
      new Set([150, 112, 84].filter((d) => d <= startDim))
    );
    const fallbackQualities = [0.38, 0.28, 0.2, 0.12];
    for (const dim of fallbackDims) {
      for (const q of fallbackQualities) {
        const res = await encodeAt(dim, q, 'image/webp');
        if (res.blob.size <= targetMaxBytes) {
          return {
            blob: res.blob,
            width: res.width,
            height: res.height,
            mimeType: res.blob.type || 'image/webp',
            qualityUsed: q,
            targetReached: true,
          };
        }
      }
    }

    if (smallestHolder.current) {
      return {
        ...smallestHolder.current,
        targetReached: smallestHolder.current.blob.size <= targetMaxBytes,
      };
    }

    throw new Error('Image compression failed.');
  } finally {
    source.close();
  }
}

export async function uploadToCloudinary(options: {
  file: File;
  folder: CloudinaryFolder;
  cloudName?: string;
  uploadPreset?: string;
  onProgress?: (percent: number) => void;
}): Promise<CloudinaryUploadResult> {
  const validationError = validateImageFile(options.file);
  if (validationError) {
    throw new Error(validationError);
  }

  const originalBytes = options.file.size;
  const initialMaxDim =
    options.folder === 'school/banners'
      ? 1100
      : options.folder === 'school/branding'
        ? 512
        : 800;

  options.onProgress?.(8);
  const compressed = await compressImage(
    options.file,
    initialMaxDim,
    0.88,
    TARGET_MAX_IMAGE_BYTES
  );
  const uploadFileName = buildCompressedFilename(options.file.name, compressed.mimeType);
  options.onProgress?.(18);

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const uploadId = `upl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const queueItem: Omit<PendingUploadItem, 'status' | 'createdAtIso'> = {
      uploadId,
      folder: options.folder,
      fileName: uploadFileName,
      mimeType: compressed.blob.type || compressed.mimeType || 'image/webp',
      resourceType: 'image',
      blob: compressed.blob,
    };
    await enqueueOfflineUpload(queueItem);
    const localPreviewUrl = URL.createObjectURL(compressed.blob);
    options.onProgress?.(100);
    return {
      secureUrl: localPreviewUrl,
      publicId: `offline-queued://${uploadId}`,
      bytes: compressed.blob.size,
      originalBytes,
      width: compressed.width,
      height: compressed.height,
      isOfflineQueued: true,
    };
  }

  // Check if server-side signed upload is configured
  let signedPayload: {
    signed: boolean;
    cloudName?: string;
    apiKey?: string;
    timestamp?: number;
    folder?: string;
    signature?: string;
  } = { signed: false };

  const idToken = await auth?.currentUser?.getIdToken().catch(() => null);
  if (idToken) {
    try {
      const signResp = await fetch('/api/cloudinary/sign', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ folder: options.folder }),
      });
      if (signResp.ok) {
        signedPayload = await signResp.json();
      }
    } catch {
      // Fallback to unsigned preset below
    }
  }

  let serverPublicCloudName = '';
  let serverPublicUploadPreset = '';
  try {
    const healthResp = await fetch('/api/health');
    if (healthResp.ok) {
      const healthData = (await healthResp.json()) as {
        publicCloudName?: string;
        publicUploadPreset?: string;
      };
      serverPublicCloudName = healthData.publicCloudName || '';
      serverPublicUploadPreset = healthData.publicUploadPreset || '';
    }
  } catch {
    // ignore
  }

  const buildEnvCloud = getBuildEnvCloudinary();

  const effectiveCloudName =
    (signedPayload.signed ? signedPayload.cloudName : undefined) ||
    options.cloudName?.trim() ||
    serverPublicCloudName ||
    import.meta.env.VITE_CLOUDINARY_CLOUD_NAME?.trim() ||
    buildEnvCloud?.cloudName?.trim();

  const effectivePreset =
    options.uploadPreset?.trim() ||
    serverPublicUploadPreset ||
    import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET?.trim() ||
    buildEnvCloud?.uploadPreset?.trim();

  if (!effectiveCloudName || (!signedPayload.signed && !effectivePreset)) {
    throw new Error('CLOUDINARY_NOT_CONFIGURED');
  }

  const formData = new FormData();
  formData.append('file', compressed.blob, uploadFileName);

  if (signedPayload.signed && signedPayload.signature && signedPayload.apiKey && signedPayload.timestamp) {
    formData.append('api_key', signedPayload.apiKey);
    formData.append('timestamp', String(signedPayload.timestamp));
    formData.append('folder', signedPayload.folder || options.folder);
    formData.append('signature', signedPayload.signature);
  } else if (effectivePreset) {
    formData.append('upload_preset', effectivePreset);
    formData.append('folder', options.folder);
  }

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(effectiveCloudName)}/image/upload`;

  const response = await new Promise<{ secure_url: string; public_id: string; bytes: number }>(
    (resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', endpoint);

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && options.onProgress) {
          options.onProgress(20 + Math.round((evt.loaded / evt.total) * 80));
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText));
          } catch {
            reject(new Error('Invalid JSON response from Cloudinary.'));
          }
        } else {
          let errMsg = `Cloudinary upload failed (${xhr.status})`;
          try {
            const parsed = JSON.parse(xhr.responseText) as { error?: { message?: string } };
            if (parsed.error?.message) errMsg = parsed.error.message;
          } catch {
            // ignore
          }
          reject(new Error(errMsg));
        }
      };

      xhr.onerror = () => reject(new Error('Network error while uploading to Cloudinary.'));
      xhr.send(formData);
    }
  );

  return {
    secureUrl: response.secure_url,
    publicId: response.public_id,
    bytes: response.bytes ?? compressed.blob.size,
    originalBytes,
    width: compressed.width,
    height: compressed.height,
  };
}

const MAX_PDF_BYTES = 20 * 1024 * 1024; // 20 MB

export async function uploadPdfToCloudinary(options: {
  file: File;
  folder?: CloudinaryFolder;
  cloudName?: string;
  uploadPreset?: string;
  onProgress?: (percent: number) => void;
}): Promise<{
  secureUrl: string;
  publicId: string;
  bytes: number;
  originalBytes: number;
  isOfflineQueued?: boolean;
}> {
  const { file, folder = 'school/library' } = options;
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    throw new Error('Only PDF files are supported.');
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new Error('PDF file size must be 20 MB or smaller.');
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const uploadId = `upl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const queueItem: Omit<PendingUploadItem, 'status' | 'createdAtIso'> = {
      uploadId,
      folder,
      fileName: file.name,
      mimeType: file.type || 'application/pdf',
      resourceType: 'raw',
      blob: file,
    };
    await enqueueOfflineUpload(queueItem);
    const localPreviewUrl = URL.createObjectURL(file);
    options.onProgress?.(100);
    return {
      secureUrl: localPreviewUrl,
      publicId: `offline-queued://${uploadId}`,
      bytes: file.size,
      originalBytes: file.size,
      isOfflineQueued: true,
    };
  }

  let signedPayload: {
    signed: boolean;
    cloudName?: string;
    apiKey?: string;
    timestamp?: number;
    folder?: string;
    signature?: string;
  } = { signed: false };

  const idToken = await auth?.currentUser?.getIdToken().catch(() => null);
  if (idToken) {
    try {
      const signResp = await fetch('/api/cloudinary/sign', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ folder }),
      });
      if (signResp.ok) {
        signedPayload = await signResp.json();
      }
    } catch {
      // ignore and try unsigned preset
    }
  }

  let serverPublicCloudName = '';
  let serverPublicUploadPreset = '';
  try {
    const healthResp = await fetch('/api/health');
    if (healthResp.ok) {
      const healthData = (await healthResp.json()) as {
        publicCloudName?: string;
        publicUploadPreset?: string;
      };
      serverPublicCloudName = healthData.publicCloudName || '';
      serverPublicUploadPreset = healthData.publicUploadPreset || '';
    }
  } catch {
    // ignore
  }

  const buildEnvCloud = getBuildEnvCloudinary();

  const effectiveCloudName =
    (signedPayload.signed ? signedPayload.cloudName : undefined) ||
    options.cloudName?.trim() ||
    serverPublicCloudName ||
    import.meta.env.VITE_CLOUDINARY_CLOUD_NAME?.trim() ||
    buildEnvCloud?.cloudName?.trim();

  const effectivePreset =
    options.uploadPreset?.trim() ||
    serverPublicUploadPreset ||
    import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET?.trim() ||
    buildEnvCloud?.uploadPreset?.trim();

  if (!effectiveCloudName || (!signedPayload.signed && !effectivePreset)) {
    throw new Error('CLOUDINARY_NOT_CONFIGURED');
  }

  const formData = new FormData();
  formData.append('file', file, file.name);

  if (signedPayload.signed && signedPayload.signature && signedPayload.apiKey && signedPayload.timestamp) {
    formData.append('api_key', signedPayload.apiKey);
    formData.append('timestamp', String(signedPayload.timestamp));
    formData.append('folder', signedPayload.folder || folder);
    formData.append('signature', signedPayload.signature);
  } else if (effectivePreset) {
    formData.append('upload_preset', effectivePreset);
    formData.append('folder', folder);
  }

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(effectiveCloudName)}/raw/upload`;

  const response = await new Promise<{ secure_url: string; public_id: string; bytes: number }>(
    (resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', endpoint);

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && options.onProgress) {
          options.onProgress(Math.round((evt.loaded / evt.total) * 100));
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText));
          } catch {
            reject(new Error('Invalid JSON response from Cloudinary.'));
          }
        } else {
          let errMsg = `Cloudinary PDF upload failed (${xhr.status})`;
          try {
            const parsed = JSON.parse(xhr.responseText) as { error?: { message?: string } };
            if (parsed.error?.message) errMsg = parsed.error.message;
          } catch {
            // ignore
          }
          reject(new Error(errMsg));
        }
      };

      xhr.onerror = () => reject(new Error('Network error while uploading PDF to Cloudinary.'));
      xhr.send(formData);
    }
  );

  return {
    secureUrl: response.secure_url,
    publicId: response.public_id,
    bytes: response.bytes ?? file.size,
    originalBytes: file.size,
  };
}
