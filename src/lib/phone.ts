export function normalizeWhatsappDigits(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  let digits = raw.replace(/[^0-9]/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('01')) {
    digits = `880${digits.slice(1)}`;
  } else if (digits.length === 10 && digits.startsWith('1')) {
    digits = `880${digits}`;
  }
  if (digits.length < 8 || digits.length > 15) {
    return '';
  }
  return digits;
}

export function isValidWhatsappPhone(raw?: string | null): boolean {
  return normalizeWhatsappDigits(raw).length >= 8;
}

export function formatWhatsappNumber(raw?: string | null): string {
  const digits = normalizeWhatsappDigits(raw);
  return digits ? `+${digits}` : '';
}

export function pickValidPhone(...candidates: (string | undefined | null)[]): string {
  for (const cand of candidates) {
    const formatted = formatWhatsappNumber(cand);
    if (formatted) return formatted;
  }
  return '';
}

export function parsePhoneList(raw?: string | null): string[] {
  if (!raw) return [];
  const parts = raw.split(/[,;\n]+/);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of parts) {
    const digits = normalizeWhatsappDigits(part);
    if (digits && !seen.has(digits)) {
      seen.add(digits);
      result.push(`+${digits}`);
    }
  }
  return result;
}
