import React, { useMemo, useState } from 'react';
import { Award, CheckCircle2, Printer, XCircle } from 'lucide-react';
import type {
  ExamMark,
  Language,
  SchoolSettings,
  StudentPrivateRecord,
} from '../types/school';

interface ExamMarksheetSectionProps {
  lang: Language;
  settings: SchoolSettings;
  student: StudentPrivateRecord;
  examMarks: ExamMark[];
}

function gpaToLetterGrade(gpa: number): string {
  if (gpa >= 5.0) return 'A+';
  if (gpa >= 4.0) return 'A';
  if (gpa >= 3.5) return 'A-';
  if (gpa >= 3.0) return 'B';
  if (gpa >= 2.0) return 'C';
  if (gpa >= 1.0) return 'D';
  return 'F';
}

interface ExamGroup {
  key: string;
  examNameBn: string;
  examNameEn: string;
  academicYear: string;
  rows: ExamMark[];
}

export const ExamMarksheetSection: React.FC<ExamMarksheetSectionProps> = ({
  lang,
  settings,
  student,
  examMarks,
}) => {
  const [selectedExamKey, setSelectedExamKey] = useState<string>('');

  const examGroups = useMemo<ExamGroup[]>(() => {
    const mine = examMarks.filter((m) => m.studentId === student.id);
    const map = new Map<string, ExamGroup>();
    for (const mark of mine) {
      const key = mark.examId || mark.examNameEn || mark.examNameBn;
      const existing = map.get(key);
      if (existing) {
        existing.rows.push(mark);
      } else {
        map.set(key, {
          key,
          examNameBn: mark.examNameBn,
          examNameEn: mark.examNameEn,
          academicYear: mark.academicYear || settings.academicYear,
          rows: [mark],
        });
      }
    }
    return Array.from(map.values());
  }, [examMarks, student.id, settings.academicYear]);

  const activeKey =
    selectedExamKey === 'all' || examGroups.some((g) => g.key === selectedExamKey)
      ? selectedExamKey
      : examGroups[0]?.key || '';

  const visibleGroups =
    activeKey === 'all' ? examGroups : examGroups.filter((g) => g.key === activeKey);

  if (examGroups.length === 0) {
    return (
      <div className="p-8 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500 space-y-1">
        <Award className="w-7 h-7 mx-auto text-slate-400" />
        <p className="font-medium text-slate-700 dark:text-slate-300">
          {lang === 'bn'
            ? 'এই শিক্ষার্থীর কোনো পরীক্ষার ফলাফল এখনও যুক্ত হয়নি।'
            : 'No examination results recorded for this student yet.'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Exam Switcher + Print */}
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div className="flex flex-wrap gap-1.5">
          {examGroups.map((grp) => (
            <button
              key={grp.key}
              type="button"
              onClick={() => setSelectedExamKey(grp.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                activeKey === grp.key
                  ? 'bg-emerald-900 text-white border-emerald-900'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {lang === 'bn' ? grp.examNameBn : grp.examNameEn}
            </button>
          ))}
          {examGroups.length > 1 && (
            <button
              type="button"
              onClick={() => setSelectedExamKey('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                activeKey === 'all'
                  ? 'bg-emerald-900 text-white border-emerald-900'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {lang === 'bn' ? 'সকল পরীক্ষা' : 'All Exams'}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-emerald-800 text-white text-xs font-medium hover:opacity-90"
        >
          <Printer className="w-3.5 h-3.5" />
          {lang === 'bn' ? 'মার্কশিট প্রিন্ট / PDF' : 'Print Marksheet'}
        </button>
      </div>

      {/* Exam-wise Official Marksheets */}
      <div className="space-y-6">
        {visibleGroups.map((grp) => {
          const totalObtained = grp.rows.reduce((sum, r) => sum + Number(r.marksObtained || 0), 0);
          const totalFull = grp.rows.reduce((sum, r) => sum + Number(r.fullMarks || 0), 0);
          const pct = totalFull > 0 ? (totalObtained / totalFull) * 100 : 0;
          const hasFail = grp.rows.some(
            (r) => Number(r.marksObtained) < Number(r.passMarks) || r.grade === 'F'
          );
          const overallGpa = hasFail
            ? 0
            : grp.rows.reduce((sum, r) => sum + Number(r.gpa || 0), 0) /
              Math.max(1, grp.rows.length);
          const overallGrade = hasFail ? 'F' : gpaToLetterGrade(overallGpa);

          return (
            <div
              key={grp.key}
              className="rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 p-5 sm:p-6 space-y-5 print-card"
            >
              {/* Marksheet School & Exam Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
                <div className="flex items-center gap-3.5">
                  {settings.logoUrl && (
                    <img
                      src={settings.logoUrl}
                      alt={settings.nameEn}
                      referrerPolicy="no-referrer"
                      className="w-12 h-12 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                    />
                  )}
                  <div>
                    <h3 className="text-base font-bold text-emerald-950 dark:text-emerald-300">
                      {lang === 'bn' ? settings.nameBn : settings.nameEn}
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      {lang === 'bn' ? settings.addressBn || settings.addressEn : settings.addressEn || settings.addressBn}{' '}
                      · EIIN: <span className="font-mono">{settings.eiin}</span>
                    </p>
                  </div>
                </div>
                <div className="sm:text-right">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-400">
                    {lang === 'bn' ? 'একাডেমিক ট্রান্সক্রিপ্ট / নম্বরপত্র' : 'Academic Marksheet'}
                  </p>
                  <p className="text-sm font-bold text-slate-950 dark:text-white">
                    {lang === 'bn' ? grp.examNameBn : grp.examNameEn}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500">
                    {lang === 'bn' ? 'শিক্ষাবর্ষ' : 'Academic Year'}: {grp.academicYear}
                  </p>
                </div>
              </div>

              {/* Student Details Bar */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs">
                <div>
                  <p className="text-[11px] text-slate-500">
                    {lang === 'bn' ? 'শিক্ষার্থীর নাম' : 'Student Name'}
                  </p>
                  <p className="font-bold text-slate-950 dark:text-white">
                    {lang === 'bn' ? student.nameBn : student.nameEn}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">
                    {lang === 'bn' ? 'শিক্ষার্থী আইডি' : 'Student ID'}
                  </p>
                  <p className="font-mono font-semibold">{student.studentCode}</p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">
                    {lang === 'bn' ? 'শ্রেণি ও শাখা' : 'Class & Section'}
                  </p>
                  <p className="font-semibold">
                    {student.className} - {student.section}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">
                    {lang === 'bn' ? 'রোল নম্বর' : 'Roll No'}
                  </p>
                  <p className="font-mono font-semibold">{student.roll}</p>
                </div>
              </div>

              {/* Subject-wise Marks Table */}
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100/80 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                    <tr>
                      <th className="py-2.5 px-3 font-medium w-10">#</th>
                      <th className="py-2.5 px-3 font-medium">
                        {lang === 'bn' ? 'বিষয় (Subject)' : 'Subject'}
                      </th>
                      <th className="py-2.5 px-3 font-medium text-right">
                        {lang === 'bn' ? 'পূর্ণমান' : 'Full Marks'}
                      </th>
                      <th className="py-2.5 px-3 font-medium text-right">
                        {lang === 'bn' ? 'পাশ নম্বর' : 'Pass Marks'}
                      </th>
                      <th className="py-2.5 px-3 font-medium text-right">
                        {lang === 'bn' ? 'প্রাপ্ত নম্বর' : 'Obtained'}
                      </th>
                      <th className="py-2.5 px-3 font-medium text-center">
                        {lang === 'bn' ? 'গ্রেড' : 'Grade'}
                      </th>
                      <th className="py-2.5 px-3 font-medium text-right">GPA</th>
                      <th className="py-2.5 px-3 font-medium text-right">
                        {lang === 'bn' ? 'অবস্থা' : 'Result'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {grp.rows.map((row, idx) => {
                      const passed =
                        Number(row.marksObtained) >= Number(row.passMarks) && row.grade !== 'F';
                      return (
                        <tr key={row.id}>
                          <td className="py-2.5 px-3 font-mono text-slate-500">{idx + 1}</td>
                          <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-white">
                            {row.subject}
                            {!row.published && (
                              <span className="ml-2 text-[10px] text-amber-600 font-normal">
                                (Draft)
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            {row.fullMarks}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500">
                            {row.passMarks}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold">
                            {row.marksObtained}
                          </td>
                          <td className="py-2.5 px-3 text-center font-mono font-semibold">
                            {row.grade}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            {Number(row.gpa).toFixed(2)}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {passed ? (
                              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                {lang === 'bn' ? 'পাস' : 'Pass'}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-medium">
                                <XCircle className="w-3.5 h-3.5" />
                                {lang === 'bn' ? 'ফেল' : 'Fail'}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Marksheet Totals & Final GPA Bar */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs">
                <div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'bn' ? 'মোট প্রাপ্ত নম্বর' : 'Total Marks'}
                  </p>
                  <p className="text-sm font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                    {totalObtained} / {totalFull}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'bn' ? 'শতকরা হার' : 'Percentage'}
                  </p>
                  <p className="text-sm font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                    {pct.toFixed(1)}%
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'bn' ? 'সামগ্রিক গ্রেড ও GPA' : 'Final Grade & GPA'}
                  </p>
                  <p className="text-sm font-bold font-mono tabular-nums text-emerald-900 dark:text-emerald-300">
                    {overallGrade} (GPA {overallGpa.toFixed(2)})
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'bn' ? 'চূড়ান্ত ফলাফল' : 'Final Status'}
                  </p>
                  <p
                    className={`text-sm font-bold ${
                      hasFail
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {hasFail
                      ? lang === 'bn'
                        ? 'অকৃতকার্য (Fail)'
                        : 'Failed'
                      : lang === 'bn'
                        ? 'উত্তীর্ণ (Passed)'
                        : 'Passed'}
                  </p>
                </div>
              </div>

              {/* Signatures Strip */}
              <div className="pt-4 grid grid-cols-2 gap-8 text-[11px] text-slate-500">
                <div className="pt-4 border-t border-dashed border-slate-300 dark:border-slate-700 text-center">
                  {lang === 'bn' ? 'শ্রেণি শিক্ষকের স্বাক্ষর' : 'Class Teacher Signature'}
                </div>
                <div className="pt-4 border-t border-dashed border-slate-300 dark:border-slate-700 text-center">
                  {lang === 'bn'
                    ? `প্রধান শিক্ষক (${settings.headTeacherNameBn || ''})`
                    : `Head Teacher (${settings.headTeacherNameEn || ''})`}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
