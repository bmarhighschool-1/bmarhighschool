import { auth } from './firebase';

export type CloudinaryFolder =
  | 'school/banners'
  | 'school/students'
  | 'school/teachers'
  | 'school/notices'
  | 'school/branding'
  | 'school/library';

export interface CloudinaryUploadResult {
  secureUrl: string;
  publicId: string;
  bytes: number;
  originalBytes: number;
  width: number;
  height: number;
}

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_RAW_BYTES = 10 * 1024 * 1024; // 10 MB

export function validateImageFile(file: File): string | null {
  if (!ALLOWED_TYPES.has(file.type)) {
    return 'Only JPG, PNG, and WebP image files are supported.';
  }
  if (file.size > MAX_RAW_BYTES) {
    return 'Image file size must be 10 MB or smaller.';
  }
  return null;
}

export async function compressImage(
  file: File,
  maxDimension = 1400,
  quality = 0.84
): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const targetWidth = Math.max(1, Math.round(bitmap.width * scale));
  const targetHeight = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Canvas 2D context unavailable for image compression.');
  }

  ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
  bitmap.close();

  const outputType = file.type === 'image/png' ? 'image/png' : 'image/webp';
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) resolve(result);
        else reject(new Error('Image compression failed.'));
      },
      outputType,
      quality
    );
  });

  return { blob, width: targetWidth, height: targetHeight };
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
  const compressed = await compressImage(
    options.file,
    options.folder === 'school/banners' ? 1600 : 1000
  );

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

  const buildEnvCloud =
    typeof __ENV_CLOUDINARY_PUBLIC__ !== 'undefined' ? __ENV_CLOUDINARY_PUBLIC__ : null;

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
  formData.append('file', compressed.blob, options.file.name);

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
}> {
  const { file, folder = 'school/library' } = options;
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    throw new Error('Only PDF files are supported.');
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new Error('PDF file size must be 20 MB or smaller.');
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

  const buildEnvCloud =
    typeof __ENV_CLOUDINARY_PUBLIC__ !== 'undefined' ? __ENV_CLOUDINARY_PUBLIC__ : null;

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
