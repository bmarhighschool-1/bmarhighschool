import { jsPDF } from 'jspdf';
import type { Language, SchoolSettings, StudentFee } from '../types/school';

function getFeeTypeLabel(feeType: StudentFee['feeType'], lang: Language): string {
  const map: Record<StudentFee['feeType'], { bn: string; en: string }> = {
    Admission: { bn: 'ভর্তি ফি', en: 'Admission Fee' },
    Monthly_Tuition: { bn: 'মাসিক বেতন', en: 'Monthly Tuition' },
    Exam: { bn: 'পরীক্ষা ফি', en: 'Exam Fee' },
    Session: { bn: 'সেশন ফি', en: 'Session Fee' },
    Transport: { bn: 'পরিবহন ফি', en: 'Transport Fee' },
    Other: { bn: 'অন্যান্য ফি', en: 'Other Fee' },
  };
  return map[feeType]?.[lang] || feeType;
}

export async function downloadFeeReceiptPdf(
  fee: StudentFee,
  settings: SchoolSettings,
  lang: Language
): Promise<void> {
  if (document.fonts?.ready) {
    await document.fonts.ready.catch(() => {});
  }

  // Render crisp A5-proportioned receipt (1240 x 1754 at 2x DPI -> 148mm x 210mm A5 PDF)
  const width = 1240;
  const height = 1754;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to initialize canvas for PDF receipt.');
  }

  // White background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  // Outer institutional border
  ctx.strokeStyle = '#065F46';
  ctx.lineWidth = 6;
  ctx.strokeRect(48, 48, width - 96, height - 96);

  ctx.strokeStyle = '#D1FAE5';
  ctx.lineWidth = 2;
  ctx.strokeRect(64, 64, width - 128, height - 128);

  // Header band
  ctx.fillStyle = '#064E3B';
  ctx.fillRect(64, 64, width - 128, 220);

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.font = '700 44px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(settings.nameBn || 'প্রভাতী বিদ্যাপীঠ উচ্চ বিদ্যালয়', width / 2, 138);

  ctx.font = '600 28px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = '#D1FAE5';
  ctx.fillText(settings.nameEn || 'Provati Bidyapith High School', width / 2, 186);

  ctx.font = '500 22px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = '#A7F3D0';
  const subLine = [
    settings.addressEn || settings.addressBn || '',
    settings.eiin ? `EIIN: ${settings.eiin}` : '',
    settings.phone ? `Tel: ${settings.phone}` : '',
  ]
    .filter(Boolean)
    .join('  •  ');
  ctx.fillText(subLine, width / 2, 236);

  // Receipt Title Pill
  ctx.fillStyle = '#ECFDF5';
  ctx.fillRect(360, 320, width - 720, 68);
  ctx.strokeStyle = '#059669';
  ctx.lineWidth = 2;
  ctx.strokeRect(360, 320, width - 720, 68);

  ctx.fillStyle = '#064E3B';
  ctx.font = '700 30px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(
    lang === 'bn' ? 'বেতন ও ফি প্রদানের রসিদ' : 'OFFICIAL FEE RECEIPT',
    width / 2,
    366
  );

  // Receipt Meta Row
  ctx.textAlign = 'left';
  ctx.fillStyle = '#475569';
  ctx.font = '600 24px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(`${lang === 'bn' ? 'রসিদ নং' : 'Receipt No'}: ${fee.receiptNo || fee.id}`, 100, 448);

  ctx.textAlign = 'right';
  ctx.fillText(
    `${lang === 'bn' ? 'তারিখ' : 'Date'}: ${fee.paidDate || new Date().toISOString().slice(0, 10)}`,
    width - 100,
    448
  );

  // Divider
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(100, 474);
  ctx.lineTo(width - 100, 474);
  ctx.stroke();

  // Student Info Box
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(100, 504, width - 200, 220);
  ctx.strokeStyle = '#E2E8F0';
  ctx.strokeRect(100, 504, width - 200, 220);

  ctx.textAlign = 'left';
  const infoX1 = 132;
  const infoX2 = 660;
  ctx.fillStyle = '#64748B';
  ctx.font = '500 22px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(lang === 'bn' ? 'শিক্ষার্থীর নাম' : 'Student Name', infoX1, 550);
  ctx.fillText(lang === 'bn' ? 'শিক্ষার্থী আইডি' : 'Student ID', infoX2, 550);

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 28px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(`${fee.studentNameBn} (${fee.studentNameEn})`.slice(0, 36), infoX1, 590);
  ctx.fillText(fee.studentCode, infoX2, 590);

  ctx.fillStyle = '#64748B';
  ctx.font = '500 22px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(lang === 'bn' ? 'শ্রেণি' : 'Class', infoX1, 650);
  ctx.fillText(lang === 'bn' ? 'পেমেন্ট মাধ্যম' : 'Payment Method', infoX2, 650);

  ctx.fillStyle = '#0F172A';
  ctx.font = '600 26px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(fee.className, infoX1, 690);
  ctx.fillText(fee.paymentMethod || 'Cash', infoX2, 690);

  // Breakdown Table Header
  let y = 784;
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(100, y, width - 200, 64);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 24px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(lang === 'bn' ? 'বিবরণ' : 'Fee Description', 132, y + 40);
  ctx.textAlign = 'right';
  ctx.fillText(lang === 'bn' ? 'পরিমাণ (টাকা)' : 'Amount (BDT)', width - 132, y + 40);

  const netPayable = Math.max(0, fee.amountDue - fee.discount + (fee.fine || 0));
  const balanceDue = Math.max(0, netPayable - fee.amountPaid);

  const rows: { label: string; value: string; bold?: boolean; accent?: string }[] = [
    {
      label: `${getFeeTypeLabel(fee.feeType, lang)} — ${fee.monthLabel}${fee.subject ? ` (${fee.subject})` : ''}`,
      value: `৳ ${fee.amountDue.toLocaleString()}`,
    },
    {
      label: lang === 'bn' ? 'ছাড় / ডিসকাউন্ট' : 'Discount / Waiver',
      value: `- ৳ ${(fee.discount || 0).toLocaleString()}`,
    },
    {
      label: lang === 'bn' ? 'জরিমানা (যদি থাকে)' : 'Late Fine',
      value: `+ ৳ ${(fee.fine || 0).toLocaleString()}`,
    },
    {
      label: lang === 'bn' ? 'সর্বমোট প্রদেয়' : 'Net Payable Amount',
      value: `৳ ${netPayable.toLocaleString()}`,
      bold: true,
    },
    {
      label: lang === 'bn' ? 'পরিশোধিত পরিমাণ' : 'Total Paid',
      value: `৳ ${fee.amountPaid.toLocaleString()}`,
      bold: true,
      accent: '#065F46',
    },
    {
      label: lang === 'bn' ? 'বকেয়া পরিমাণ' : 'Remaining Balance',
      value: `৳ ${balanceDue.toLocaleString()}`,
      bold: true,
      accent: balanceDue > 0 ? '#B91C1C' : '#0F172A',
    },
  ];

  y += 64;
  rows.forEach((row, idx) => {
    ctx.fillStyle = idx % 2 === 0 ? '#FFFFFF' : '#F8FAFC';
    ctx.fillRect(100, y, width - 200, 74);
    ctx.strokeStyle = '#E2E8F0';
    ctx.strokeRect(100, y, width - 200, 74);

    ctx.textAlign = 'left';
    ctx.fillStyle = row.accent || '#0F172A';
    ctx.font = `${row.bold ? '700' : '500'} 24px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif`;
    ctx.fillText(row.label.slice(0, 56), 132, y + 46);

    ctx.textAlign = 'right';
    ctx.font = `${row.bold ? '700' : '600'} 26px "JetBrains Mono", "Noto Sans Bengali", sans-serif`;
    ctx.fillText(row.value, width - 132, y + 46);
    y += 74;
  });

  // Status Stamp
  y += 70;
  const isPaid = fee.status === 'Paid';
  ctx.save();
  ctx.strokeStyle = isPaid ? '#059669' : '#D97706';
  ctx.fillStyle = isPaid ? '#ECFDF5' : '#FFFBEB';
  ctx.lineWidth = 4;
  ctx.fillRect(100, y, 280, 76);
  ctx.strokeRect(100, y, 280, 76);
  ctx.textAlign = 'center';
  ctx.fillStyle = isPaid ? '#065F46' : '#B45309';
  ctx.font = '700 30px "Plus Jakarta Sans", "Noto Sans Bengali", sans-serif';
  ctx.fillText(
    fee.status === 'Paid'
      ? lang === 'bn'
        ? 'পরিশোধিত (PAID)'
        : 'PAID'
      : fee.status === 'Partial'
        ? lang === 'bn'
          ? 'আংশিক (PARTIAL)'
          : 'PARTIAL'
        : lang === 'bn'
          ? 'বকেয়া (UNPAID)'
          : 'UNPAID',
    240,
    y + 49
  );
  ctx.restore();

  // Signature block
  ctx.textAlign = 'center';
  ctx.strokeStyle = '#64748B';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(width - 420, y + 58);
  ctx.lineTo(width - 120, y + 58);
  ctx.stroke();

  ctx.fillStyle = '#475569';
  ctx.font = '600 22px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(
    lang === 'bn' ? 'হিসাবরক্ষক / আদায়কারীর স্বাক্ষর' : 'Authorized Collector Signature',
    width - 270,
    y + 94
  );

  // Footer note
  ctx.textAlign = 'center';
  ctx.fillStyle = '#64748B';
  ctx.font = '400 20px "Noto Sans Bengali", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(
    lang === 'bn'
      ? 'এটি একটি ডিজিটাল জেনারেটেড রসিদ — প্রভাতী বিদ্যাপীঠ স্কুল ম্যানেজমেন্ট সিস্টেম'
      : 'Computer-generated official fee receipt — Provati Bidyapith School Management System',
    width / 2,
    height - 110
  );

  const imgData = canvas.toDataURL('image/png');
  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a5',
  });
  pdf.addImage(imgData, 'PNG', 0, 0, 148, 210);
  const safeName = (fee.receiptNo || fee.id).replace(/[^a-zA-Z0-9_-]/g, '_');
  pdf.save(`Fee_Receipt_${safeName}.pdf`);
}
