/**
 * Shared phone sanitization and Bangladesh mobile normalization helpers.
 * Prevents partial placeholders like "+8801" from being stored or sent to WhatsApp.
 */

export function extractPhoneDigits(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw.replace(/[^0-9]/g, '');
}

export function isValidPhoneNumber(raw?: string | null): boolean {
  const digits = extractPhoneDigits(raw);
  if (digits.length < 10 || digits.length > 15) return false;
  if (digits === '8801' || digits === '880') return false;
  return true;
}

/**
 * Normalizes Bangladeshi and international numbers for storage (e.g. "+8801712345678").
 * Falls back to `fallback` if `raw` is empty or an incomplete stub like "+8801".
 */
export function normalizePhoneForStorage(raw?: string | null, fallback?: string | null): string {
  const pickValid = (val?: string | null): string => {
    if (!val || typeof val !== 'string') return '';
    const trimmed = val.trim();
    const digits = extractPhoneDigits(trimmed);
    if (digits.length < 10) return '';
    if (digits.startsWith('01') && digits.length === 11) {
      return `+88${digits}`;
    }
    if (digits.startsWith('8801') && digits.length === 13) {
      return `+${digits}`;
    }
    return trimmed.startsWith('+') ? `+${digits}` : trimmed;
  };

  return pickValid(raw) || pickValid(fallback) || '';
}

/**
 * Returns clean E.164 digits (without leading "+") suitable for `wa.me/<digits>` or Meta Cloud API.
 */
export function toWhatsAppDigits(raw?: string | null, fallback?: string | null): string {
  const normalized = normalizePhoneForStorage(raw, fallback);
  const digits = extractPhoneDigits(normalized);
  if (digits.length < 10 || digits.length > 15) return '';
  if (digits.startsWith('01') && digits.length === 11) {
    return `88${digits}`;
  }
  return digits;
}

/**
 * Returns a clean `tel:` href value if the number is valid.
 */
export function toTelHref(raw?: string | null): string {
  const normalized = normalizePhoneForStorage(raw);
  if (!normalized) return '';
  const digits = extractPhoneDigits(normalized);
  return digits.length >= 7 ? `tel:+${digits}` : '';
}
