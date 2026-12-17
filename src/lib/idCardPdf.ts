import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import type { Language, SchoolSettings } from '../types/school';

// ISO/IEC 7810 ID-1 (CR80) International Standard ID Card dimensions in millimeters
export const CR80_WIDTH_MM = 85.6;
export const CR80_HEIGHT_MM = 53.98;

export type IdCardOrientation = 'portrait' | 'landscape';

export interface IdCardPersonData {
  category: 'student' | 'teacher' | 'staff';
  code: string;
  nameBn: string;
  nameEn: string;
  photoUrl?: string;
  subtitleBn: string;
  subtitleEn: string;
  detailLine?: string;
  bloodGroup?: string;
  dob?: string;
  joiningOrAdmissionDate?: string;
  phone?: string;
  guardianName?: string;
  guardianPhone?: string;
  address?: string;
  academicYear?: string;
  qrToken?: string;
}

const PX_PER_MM = 15; // ~381 DPI for razor-sharp print & PDF rendering

async function loadCorsSafeImage(url?: string): Promise<HTMLImageElement | null> {
  if (!url || typeof url !== 'string' || !url.trim()) return null;
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(url, { mode: 'cors', signal: controller.signal });
    window.clearTimeout(timer);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const objectUrl = URL.createObjectURL(blob);
    return await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(null);
      };
      img.src = objectUrl;
    });
  } catch {
    return null;
  }
}

async function loadDataUrlImage(dataUrl?: string): Promise<HTMLImageElement | null> {
  if (!dataUrl) return null;
  return await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
) {
  ctx.save();
  drawRoundedRectPath(ctx, x, y, w, h, radius);
  ctx.clip();
  const imgRatio = img.width / img.height;
  const boxRatio = w / h;
  let drawW = w;
  let drawH = h;
  let offsetX = x;
  let offsetY = y;
  if (imgRatio > boxRatio) {
    drawH = h;
    drawW = h * imgRatio;
    offsetX = x - (drawW - w) / 2;
  } else {
    drawW = w;
    drawH = w / imgRatio;
    offsetY = y - (drawH - h) / 2;
  }
  ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
  ctx.restore();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  const clean = (text || '').trim();
  if (!clean) return '';
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  let out = clean;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (lines.length < maxLines) {
    lines.push(fitText(ctx, current, maxWidth));
  }
  return lines;
}

function getRoleBadgeText(category: IdCardPersonData['category'], lang: Language): string {
  if (category === 'teacher') return lang === 'bn' ? 'শিক্ষক আইডি' : 'TEACHER ID';
  if (category === 'staff') return lang === 'bn' ? 'কর্মচারী আইডি' : 'STAFF ID';
  return lang === 'bn' ? 'শিক্ষার্থী আইডি' : 'STUDENT ID';
}

function getRoleAccentColor(category: IdCardPersonData['category']): string {
  if (category === 'teacher') return '#1D4ED8'; // Royal blue
  if (category === 'staff') return '#B45309'; // Amber
  return '#065F46'; // Emerald
}

async function renderCardFrontCanvas(
  person: IdCardPersonData,
  settings: SchoolSettings,
  lang: Language,
  orientation: IdCardOrientation,
  logoImg: HTMLImageElement | null,
  photoImg: HTMLImageElement | null,
  qrImg: HTMLImageElement | null
): Promise<HTMLCanvasElement> {
  const wMm = orientation === 'portrait' ? CR80_HEIGHT_MM : CR80_WIDTH_MM;
  const hMm = orientation === 'portrait' ? CR80_WIDTH_MM : CR80_HEIGHT_MM;
  const w = Math.round(wMm * PX_PER_MM);
  const h = Math.round(hMm * PX_PER_MM);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');

  // Crisp white card surface
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  const primaryColor = '#064E3B';
  const accentColor = getRoleAccentColor(person.category);

  if (orientation === 'portrait') {
    // 810 x 1284 px (53.98mm x 85.60mm)
    // Header band
    ctx.fillStyle = primaryColor;
    ctx.fillRect(0, 0, w, 232);
    ctx.fillStyle = '#10B981';
    ctx.fillRect(0, 232, w, 10);

    // Logo
    const logoSize = 104;
    const logoX = 36;
    const logoY = 38;
    ctx.fillStyle = '#FFFFFF';
    drawRoundedRectPath(ctx, logoX, logoY, logoSize, logoSize, 18);
    ctx.fill();
    if (logoImg) {
      drawCoverImage(ctx, logoImg, logoX + 6, logoY + 6, logoSize - 12, logoSize - 12, 12);
    } else {
      ctx.fillStyle = primaryColor;
      ctx.textAlign = 'center';
      ctx.font = '700 36px "Plus Jakarta Sans", sans-serif';
      ctx.fillText((settings.nameEn || 'PB').slice(0, 2).toUpperCase(), logoX + logoSize / 2, logoY + 66);
    }

    // School Name in header
    ctx.textAlign = 'left';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 31px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(fitText(ctx, settings.nameBn || 'প্রভাতী বিদ্যাপীঠ', w - 190), 160, 82);

    ctx.fillStyle = '#D1FAE5';
    ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(fitText(ctx, settings.nameEn || 'School Management System', w - 190), 160, 120);

    ctx.fillStyle = '#A7F3D0';
    ctx.font = '500 18px "Plus Jakarta Sans", "Noto Sans Bengali", sans-serif';
    const metaHeader = [settings.eiin ? `EIIN: ${settings.eiin}` : '', settings.phone || '']
      .filter(Boolean)
      .join(' · ');
    if (metaHeader) {
      ctx.fillText(fitText(ctx, metaHeader, w - 190), 160, 152);
    }

    // Role Ribbon inside header bottom
    ctx.fillStyle = accentColor;
    drawRoundedRectPath(ctx, w / 2 - 170, 174, 340, 44, 10);
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.font = '700 22px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(getRoleBadgeText(person.category, lang), w / 2, 204);

    // Photo Box centered
    const photoW = 248;
    const photoH = 290;
    const photoX = (w - photoW) / 2;
    const photoY = 272;
    ctx.fillStyle = '#F1F5F9';
    drawRoundedRectPath(ctx, photoX, photoY, photoW, photoH, 20);
    ctx.fill();
    if (photoImg) {
      drawCoverImage(ctx, photoImg, photoX, photoY, photoW, photoH, 20);
    } else {
      ctx.fillStyle = primaryColor;
      ctx.textAlign = 'center';
      ctx.font = '700 72px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(
        (person.nameEn || 'ID').slice(0, 2).toUpperCase(),
        w / 2,
        photoY + photoH / 2 + 24
      );
    }
    ctx.strokeStyle = '#059669';
    ctx.lineWidth = 4;
    drawRoundedRectPath(ctx, photoX, photoY, photoW, photoH, 20);
    ctx.stroke();

    // Person Name & Info
    ctx.textAlign = 'center';
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 35px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(fitText(ctx, person.nameBn || person.nameEn, w - 72), w / 2, 616);

    ctx.fillStyle = '#334155';
    ctx.font = '600 25px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(fitText(ctx, person.nameEn, w - 72), w / 2, 654);

    // Code pill
    ctx.fillStyle = '#ECFDF5';
    drawRoundedRectPath(ctx, w / 2 - 180, 674, 360, 44, 10);
    ctx.fill();
    ctx.strokeStyle = '#A7F3D0';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#065F46';
    ctx.font = '700 24px "JetBrains Mono", monospace';
    ctx.fillText(`ID: ${person.code}`, w / 2, 704);

    // Class/Designation + Detail
    ctx.fillStyle = '#0F172A';
    ctx.font = '600 25px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    const subText = lang === 'bn' ? person.subtitleBn || person.subtitleEn : person.subtitleEn || person.subtitleBn;
    ctx.fillText(fitText(ctx, subText, w - 72), w / 2, 756);

    if (person.detailLine) {
      ctx.fillStyle = '#475569';
      ctx.font = '500 22px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
      ctx.fillText(fitText(ctx, person.detailLine, w - 72), w / 2, 790);
    }

    // Meta row (Blood group & Academic year)
    const metaBits: string[] = [];
    if (person.bloodGroup) metaBits.push(`Blood: ${person.bloodGroup}`);
    if (person.academicYear) metaBits.push(`Session: ${person.academicYear}`);
    if (metaBits.length > 0) {
      ctx.fillStyle = person.bloodGroup ? '#B91C1C' : '#475569';
      ctx.font = '700 21px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(metaBits.join('  •  '), w / 2, 824);
    }

    // QR Code Block
    const qrBoxSize = 276;
    const qrX = (w - qrBoxSize) / 2;
    const qrY = 852;
    ctx.fillStyle = '#FFFFFF';
    drawRoundedRectPath(ctx, qrX, qrY, qrBoxSize, qrBoxSize, 16);
    ctx.fill();
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 3;
    ctx.stroke();

    if (qrImg) {
      ctx.drawImage(qrImg, qrX + 16, qrY + 16, qrBoxSize - 32, qrBoxSize - 32);
    } else {
      ctx.fillStyle = '#94A3B8';
      ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('QR PENDING', w / 2, qrY + qrBoxSize / 2 + 8);
    }

    ctx.fillStyle = '#64748B';
    ctx.font = '500 17px "JetBrains Mono", monospace';
    ctx.fillText(fitText(ctx, person.qrToken || 'NO-QR-TOKEN', w - 72), w / 2, 1160);

    // Bottom Footer Band
    ctx.fillStyle = primaryColor;
    ctx.fillRect(0, h - 86, w, 86);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '600 20px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(
      fitText(
        ctx,
        settings.website || settings.addressEn || settings.addressBn || 'Verified Institutional Identity Card',
        w - 60
      ),
      w / 2,
      h - 36
    );
  } else {
    // LANDSCAPE: 1284 x 810 px (85.60mm x 53.98mm)
    // Header band
    ctx.fillStyle = primaryColor;
    ctx.fillRect(0, 0, w, 174);
    ctx.fillStyle = '#10B981';
    ctx.fillRect(0, 174, w, 8);

    // Logo
    const logoSize = 112;
    const logoX = 36;
    const logoY = 30;
    ctx.fillStyle = '#FFFFFF';
    drawRoundedRectPath(ctx, logoX, logoY, logoSize, logoSize, 18);
    ctx.fill();
    if (logoImg) {
      drawCoverImage(ctx, logoImg, logoX + 6, logoY + 6, logoSize - 12, logoSize - 12, 12);
    } else {
      ctx.fillStyle = primaryColor;
      ctx.textAlign = 'center';
      ctx.font = '700 38px "Plus Jakarta Sans", sans-serif';
      ctx.fillText((settings.nameEn || 'PB').slice(0, 2).toUpperCase(), logoX + logoSize / 2, logoY + 70);
    }

    // School title
    ctx.textAlign = 'left';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 36px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(fitText(ctx, settings.nameBn || 'প্রভাতী বিদ্যাপীঠ', w - 450), 172, 74);

    ctx.fillStyle = '#D1FAE5';
    ctx.font = '600 24px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(fitText(ctx, settings.nameEn || 'School Management System', w - 450), 172, 112);

    ctx.fillStyle = '#A7F3D0';
    ctx.font = '500 19px "Plus Jakarta Sans", sans-serif';
    const hdrMeta = [
      settings.eiin ? `EIIN: ${settings.eiin}` : '',
      settings.phone ? `Tel: ${settings.phone}` : '',
    ]
      .filter(Boolean)
      .join('  •  ');
    if (hdrMeta) ctx.fillText(fitText(ctx, hdrMeta, w - 450), 172, 146);

    // Role Badge top right
    ctx.fillStyle = accentColor;
    drawRoundedRectPath(ctx, w - 270, 56, 234, 58, 12);
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.font = '700 23px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(getRoleBadgeText(person.category, lang), w - 153, 93);

    // Left: Portrait Photo
    const photoW = 264;
    const photoH = 324;
    const photoX = 42;
    const photoY = 224;
    ctx.fillStyle = '#F1F5F9';
    drawRoundedRectPath(ctx, photoX, photoY, photoW, photoH, 18);
    ctx.fill();
    if (photoImg) {
      drawCoverImage(ctx, photoImg, photoX, photoY, photoW, photoH, 18);
    } else {
      ctx.fillStyle = primaryColor;
      ctx.textAlign = 'center';
      ctx.font = '700 72px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(
        (person.nameEn || 'ID').slice(0, 2).toUpperCase(),
        photoX + photoW / 2,
        photoY + photoH / 2 + 24
      );
    }
    ctx.strokeStyle = '#059669';
    ctx.lineWidth = 4;
    drawRoundedRectPath(ctx, photoX, photoY, photoW, photoH, 18);
    ctx.stroke();

    if (person.bloodGroup) {
      ctx.fillStyle = '#FEF2F2';
      drawRoundedRectPath(ctx, photoX + 24, photoY + photoH + 18, photoW - 48, 42, 8);
      ctx.fill();
      ctx.strokeStyle = '#FECACA';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#B91C1C';
      ctx.textAlign = 'center';
      ctx.font = '700 21px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(`Blood: ${person.bloodGroup}`, photoX + photoW / 2, photoY + photoH + 46);
    }

    // Center: Person Details
    const infoX = 342;
    const infoMaxW = 550;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 38px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(fitText(ctx, person.nameBn || person.nameEn, infoMaxW), infoX, 272);

    ctx.fillStyle = '#334155';
    ctx.font = '600 26px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(fitText(ctx, person.nameEn, infoMaxW), infoX, 316);

    // ID pill
    ctx.fillStyle = '#ECFDF5';
    drawRoundedRectPath(ctx, infoX, 342, 330, 48, 10);
    ctx.fill();
    ctx.strokeStyle = '#A7F3D0';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#065F46';
    ctx.font = '700 25px "JetBrains Mono", monospace';
    ctx.fillText(`ID: ${person.code}`, infoX + 18, 375);

    ctx.fillStyle = '#0F172A';
    ctx.font = '600 26px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    const subText = lang === 'bn' ? person.subtitleBn || person.subtitleEn : person.subtitleEn || person.subtitleBn;
    ctx.fillText(fitText(ctx, subText, infoMaxW), infoX, 438);

    if (person.detailLine) {
      ctx.fillStyle = '#475569';
      ctx.font = '500 23px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
      ctx.fillText(fitText(ctx, person.detailLine, infoMaxW), infoX, 478);
    }

    if (person.academicYear) {
      ctx.fillStyle = '#475569';
      ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(`Session / Year: ${person.academicYear}`, infoX, 518);
    }

    if (person.phone) {
      ctx.fillStyle = '#0F172A';
      ctx.font = '600 22px "JetBrains Mono", "Noto Sans Bengali", sans-serif';
      ctx.fillText(`Tel: ${fitText(ctx, person.phone, infoMaxW - 60)}`, infoX, 558);
    }

    // Right: QR Code
    const qrSize = 310;
    const qrX = w - qrSize - 42;
    const qrY = 232;
    ctx.fillStyle = '#FFFFFF';
    drawRoundedRectPath(ctx, qrX, qrY, qrSize, qrSize, 16);
    ctx.fill();
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 3;
    ctx.stroke();

    if (qrImg) {
      ctx.drawImage(qrImg, qrX + 18, qrY + 18, qrSize - 36, qrSize - 36);
    } else {
      ctx.fillStyle = '#94A3B8';
      ctx.textAlign = 'center';
      ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('QR PENDING', qrX + qrSize / 2, qrY + qrSize / 2 + 8);
    }

    ctx.textAlign = 'center';
    ctx.fillStyle = '#64748B';
    ctx.font = '500 17px "JetBrains Mono", monospace';
    ctx.fillText(fitText(ctx, person.qrToken || 'NO-QR-TOKEN', qrSize + 20), qrX + qrSize / 2, qrY + qrSize + 28);

    // Bottom Footer Band
    ctx.fillStyle = primaryColor;
    ctx.fillRect(0, h - 82, w, 82);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '500 20px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(
      fitText(ctx, settings.addressEn || settings.addressBn || 'Verified Institutional ID Card', 740),
      42,
      h - 33
    );

    ctx.textAlign = 'right';
    ctx.fillStyle = '#D1FAE5';
    ctx.font = '600 20px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(
      lang === 'bn' ? 'প্রধান শিক্ষক স্বাক্ষরিত' : 'Authorized Campus ID',
      w - 42,
      h - 33
    );
  }

  return canvas;
}

async function renderCardBackCanvas(
  person: IdCardPersonData,
  settings: SchoolSettings,
  lang: Language,
  orientation: IdCardOrientation
): Promise<HTMLCanvasElement> {
  const wMm = orientation === 'portrait' ? CR80_HEIGHT_MM : CR80_WIDTH_MM;
  const hMm = orientation === 'portrait' ? CR80_WIDTH_MM : CR80_HEIGHT_MM;
  const w = Math.round(wMm * PX_PER_MM);
  const h = Math.round(hMm * PX_PER_MM);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  const primaryColor = '#064E3B';

  // Header strip
  ctx.fillStyle = primaryColor;
  ctx.fillRect(0, 0, w, orientation === 'portrait' ? 132 : 114);
  ctx.fillStyle = '#10B981';
  ctx.fillRect(0, orientation === 'portrait' ? 132 : 114, w, 8);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${orientation === 'portrait' ? 28 : 30}px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif`;
  ctx.fillText(
    lang === 'bn' ? 'জরুরি ও অফিসিয়াল তথ্য' : 'EMERGENCY & CARDHOLDER DETAILS',
    w / 2,
    orientation === 'portrait' ? 62 : 56
  );
  ctx.fillStyle = '#D1FAE5';
  ctx.font = '600 20px "Plus Jakarta Sans", "Noto Sans Bengali", sans-serif';
  ctx.fillText(
    fitText(ctx, lang === 'bn' ? settings.nameBn : settings.nameEn, w - 80),
    w / 2,
    orientation === 'portrait' ? 102 : 92
  );

  // Content rows
  const padX = 48;
  const boxW = w - padX * 2;
  let y = orientation === 'portrait' ? 176 : 148;
  const lineGap = orientation === 'portrait' ? 84 : 56;

  const infoRows: { label: string; value: string }[] =
    person.category === 'student'
      ? [
          {
            label: lang === 'bn' ? 'অভিভাবকের নাম' : 'Guardian Name',
            value: person.guardianName || '-',
          },
          {
            label: lang === 'bn' ? 'অভিভাবকের মোবাইল নম্বর' : 'Guardian Mobile',
            value: person.guardianPhone || person.phone || '-',
          },
          {
            label: lang === 'bn' ? 'ঠিকানা' : 'Address',
            value: person.address || '-',
          },
        ]
      : [
          {
            label: lang === 'bn' ? 'আইডি নম্বর' : 'Identity Code',
            value: person.code || '-',
          },
          {
            label: lang === 'bn' ? 'জরুরি ফোন' : 'Emergency Phone',
            value: person.phone || settings.phone || '-',
          },
          {
            label: lang === 'bn' ? 'ঠিকানা' : 'Address',
            value: person.address || '-',
          },
        ];

  ctx.textAlign = 'left';
  infoRows.forEach((row) => {
    ctx.fillStyle = '#F8FAFC';
    drawRoundedRectPath(ctx, padX, y, boxW, lineGap - 8, 10);
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.font = '600 18px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(row.label, padX + 18, y + 24);

    ctx.fillStyle = '#0F172A';
    ctx.font = '700 22px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
    ctx.fillText(fitText(ctx, row.value, boxW - 36), padX + 18, y + (lineGap - 8) - 12);

    y += lineGap + 8;
  });

  // Notice & Return instructions (School Name, Mobile, Address)
  const noticeY = y + 14;
  ctx.fillStyle = '#ECFDF5';
  const noticeH = orientation === 'portrait' ? 270 : 184;
  drawRoundedRectPath(ctx, padX, noticeY, boxW, noticeH, 14);
  ctx.fill();
  ctx.strokeStyle = '#A7F3D0';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = '#065F46';
  ctx.font = '700 21px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(
    lang === 'bn' ? 'কার্ড হারিয়ে গেলে জমা দিন:' : 'If found, please return to:',
    padX + 20,
    noticeY + 34
  );

  const schoolNameLine =
    (lang === 'bn' ? settings.nameBn : settings.nameEn) ||
    settings.nameBn ||
    settings.nameEn ||
    '-';
  const schoolPhoneLine = `${lang === 'bn' ? 'মোবাইল:' : 'Mobile:'} ${settings.phone || '-'}`;
  const schoolAddrRaw =
    (lang === 'bn' ? settings.addressBn || settings.addressEn : settings.addressEn || settings.addressBn) || '-';
  const schoolAddrLine = `${lang === 'bn' ? 'ঠিকানা:' : 'Address:'} ${schoolAddrRaw}`;

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 20px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(fitText(ctx, schoolNameLine, boxW - 40), padX + 20, noticeY + 70);

  ctx.fillStyle = '#1E293B';
  ctx.font = '600 19px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(fitText(ctx, schoolPhoneLine, boxW - 40), padX + 20, noticeY + 104);

  const addrLines = wrapLines(ctx, schoolAddrLine, boxW - 40, orientation === 'portrait' ? 3 : 2);
  addrLines.forEach((ln, idx) => {
    ctx.fillText(ln, padX + 20, noticeY + 136 + idx * 28);
  });

  // Authorized Signature Block
  const sigY = h - (orientation === 'portrait' ? 160 : 128);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(w - 360, sigY);
  ctx.lineTo(w - 60, sigY);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#334155';
  ctx.font = '600 20px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(
    lang === 'bn' ? 'প্রধান শিক্ষক / অধ্যক্ষের স্বাক্ষর' : 'Head Teacher / Principal Signature',
    w - 210,
    sigY + 30
  );

  // Footer strip
  ctx.fillStyle = primaryColor;
  ctx.fillRect(0, h - 60, w, 60);
  ctx.fillStyle = '#A7F3D0';
  ctx.font = '500 17px "Plus Jakarta Sans", monospace';
  ctx.fillText('ISO/IEC 7810 ID-1 (CR80: 85.60 × 53.98 mm)', w / 2, h - 22);

  return canvas;
}

async function buildCardPairImages(
  person: IdCardPersonData,
  settings: SchoolSettings,
  lang: Language,
  orientation: IdCardOrientation,
  logoImg: HTMLImageElement | null
): Promise<{ front: string; back: string }> {
  const [photoImg, qrDataUrl] = await Promise.all([
    loadCorsSafeImage(person.photoUrl),
    person.qrToken
      ? QRCode.toDataURL(person.qrToken, {
          width: 440,
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#000000', light: '#FFFFFF' },
        }).catch(() => '')
      : Promise.resolve(''),
  ]);

  const qrImg = await loadDataUrlImage(qrDataUrl);

  const frontCanvas = await renderCardFrontCanvas(
    person,
    settings,
    lang,
    orientation,
    logoImg,
    photoImg,
    qrImg
  );
  const backCanvas = await renderCardBackCanvas(person, settings, lang, orientation);

  return {
    front: frontCanvas.toDataURL('image/png'),
    back: backCanvas.toDataURL('image/png'),
  };
}

/**
 * Downloads a 2-page PDF (Front + Back) sized to EXACT International Standard ISO/IEC 7810 ID-1 (CR80):
 * 53.98mm x 85.60mm (Portrait) OR 85.60mm x 53.98mm (Landscape).
 */
export async function downloadStandardIdCardPdf(
  person: IdCardPersonData,
  settings: SchoolSettings,
  lang: Language,
  orientation: IdCardOrientation = 'portrait'
): Promise<void> {
  if (document.fonts?.ready) {
    await document.fonts.ready.catch(() => {});
  }

  const logoImg = await loadCorsSafeImage(settings.logoUrl);
  const { front, back } = await buildCardPairImages(person, settings, lang, orientation, logoImg);

  const wMm = orientation === 'portrait' ? CR80_HEIGHT_MM : CR80_WIDTH_MM;
  const hMm = orientation === 'portrait' ? CR80_WIDTH_MM : CR80_HEIGHT_MM;

  const pdf = new jsPDF({
    orientation,
    unit: 'mm',
    format: [wMm, hMm],
  });

  pdf.addImage(front, 'PNG', 0, 0, wMm, hMm);
  pdf.addPage([wMm, hMm], orientation);
  pdf.addImage(back, 'PNG', 0, 0, wMm, hMm);

  const safeCode = (person.code || 'ID').replace(/[^a-zA-Z0-9_-]/g, '_');
  pdf.save(`ID_Card_CR80_${safeCode}_${orientation}.pdf`);
}

function drawCropMarks(pdf: jsPDF, x: number, y: number, w: number, h: number) {
  const len = 3;
  const gap = 1;
  pdf.setDrawColor(148, 163, 184);
  pdf.setLineWidth(0.2);

  // Top-left
  pdf.line(x - gap - len, y, x - gap, y);
  pdf.line(x, y - gap - len, x, y - gap);
  // Top-right
  pdf.line(x + w + gap, y, x + w + gap + len, y);
  pdf.line(x + w, y - gap - len, x + w, y - gap);
  // Bottom-left
  pdf.line(x - gap - len, y + h, x - gap, y + h);
  pdf.line(x, y + h + gap, x, y + h + gap + len);
  // Bottom-right
  pdf.line(x + w + gap, y + h, x + w + gap + len, y + h);
  pdf.line(x + w, y + h + gap, x + w, y + h + gap + len);
}

/**
 * Downloads an A4 (210mm x 297mm) Print Sheet PDF with every ID Card placed at 100% physical CR80 scale
 * (53.98mm x 85.60mm or 85.60mm x 53.98mm) and precision corner crop marks.
 * - For a single person: puts Front + Back side-by-side (or stacked) on 1 A4 page.
 * - For multiple people: tiles 9 cards/page (portrait CR80) or 8 cards/page (landscape CR80).
 */
export async function downloadIdCardA4SheetPdf(
  people: IdCardPersonData[],
  settings: SchoolSettings,
  lang: Language,
  orientation: IdCardOrientation = 'portrait',
  filenamePrefix = 'ID_Cards_A4_CR80'
): Promise<void> {
  if (people.length === 0) return;
  if (document.fonts?.ready) {
    await document.fonts.ready.catch(() => {});
  }

  const logoImg = await loadCorsSafeImage(settings.logoUrl);

  const wMm = orientation === 'portrait' ? CR80_HEIGHT_MM : CR80_WIDTH_MM;
  const hMm = orientation === 'portrait' ? CR80_WIDTH_MM : CR80_HEIGHT_MM;

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const drawSheetHeader = (pageTitle: string) => {
    pdf.setFontSize(9);
    pdf.setTextColor(71, 85, 105);
    pdf.text(
      `${settings.nameEn || 'School'} — ${pageTitle} | Standard: ISO/IEC 7810 ID-1 (CR80: 85.60 × 53.98 mm, 100% Scale)`,
      105,
      10,
      { align: 'center' }
    );
  };

  if (people.length === 1) {
    const { front, back } = await buildCardPairImages(people[0], settings, lang, orientation, logoImg);
    drawSheetHeader(`${people[0].code} (Front & Back)`);

    if (orientation === 'portrait') {
      const gap = 16;
      const startX = (210 - (wMm * 2 + gap)) / 2;
      const startY = 24;
      pdf.setDrawColor(203, 213, 225);
      pdf.setLineWidth(0.25);
      pdf.addImage(front, 'PNG', startX, startY, wMm, hMm);
      pdf.rect(startX, startY, wMm, hMm);
      drawCropMarks(pdf, startX, startY, wMm, hMm);

      pdf.addImage(back, 'PNG', startX + wMm + gap, startY, wMm, hMm);
      pdf.rect(startX + wMm + gap, startY, wMm, hMm);
      drawCropMarks(pdf, startX + wMm + gap, startY, wMm, hMm);

      pdf.setFontSize(8);
      pdf.setTextColor(100, 116, 139);
      pdf.text('FRONT', startX + wMm / 2, startY + hMm + 7, { align: 'center' });
      pdf.text('BACK', startX + wMm + gap + wMm / 2, startY + hMm + 7, { align: 'center' });
    } else {
      const startX = (210 - wMm) / 2;
      const startY1 = 24;
      const gapY = 18;
      const startY2 = startY1 + hMm + gapY;

      pdf.setDrawColor(203, 213, 225);
      pdf.setLineWidth(0.25);
      pdf.addImage(front, 'PNG', startX, startY1, wMm, hMm);
      pdf.rect(startX, startY1, wMm, hMm);
      drawCropMarks(pdf, startX, startY1, wMm, hMm);

      pdf.addImage(back, 'PNG', startX, startY2, wMm, hMm);
      pdf.rect(startX, startY2, wMm, hMm);
      drawCropMarks(pdf, startX, startY2, wMm, hMm);

      pdf.setFontSize(8);
      pdf.setTextColor(100, 116, 139);
      pdf.text('FRONT', startX + wMm / 2, startY1 + hMm + 6, { align: 'center' });
      pdf.text('BACK', startX + wMm / 2, startY2 + hMm + 6, { align: 'center' });
    }

    const safeCode = (people[0].code || 'ID').replace(/[^a-zA-Z0-9_-]/g, '_');
    pdf.save(`${filenamePrefix}_${safeCode}_${orientation}.pdf`);
    return;
  }

  // Batch tiling (Front sides at 100% CR80 scale)
  const cols = orientation === 'portrait' ? 3 : 2;
  const rows = orientation === 'portrait' ? 3 : 4;
  const colGap = orientation === 'portrait' ? 9 : 12;
  const rowGap = orientation === 'portrait' ? 7 : 10;
  const perPage = cols * rows;

  const gridW = cols * wMm + (cols - 1) * colGap;
  const startX = (210 - gridW) / 2;
  const startY = 16;

  for (let i = 0; i < people.length; i++) {
    const slot = i % perPage;
    if (i > 0 && slot === 0) {
      pdf.addPage('a4', 'portrait');
    }
    if (slot === 0) {
      const pageNum = Math.floor(i / perPage) + 1;
      drawSheetHeader(`Batch Sheet ${pageNum}`);
    }

    const col = slot % cols;
    const row = Math.floor(slot / cols);
    const x = startX + col * (wMm + colGap);
    const y = startY + row * (hMm + rowGap);

    const { front } = await buildCardPairImages(people[i], settings, lang, orientation, logoImg);
    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.2);
    pdf.addImage(front, 'PNG', x, y, wMm, hMm);
    pdf.rect(x, y, wMm, hMm);
    drawCropMarks(pdf, x, y, wMm, hMm);
  }

  pdf.save(`${filenamePrefix}_${orientation}.pdf`);
}
