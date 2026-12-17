import type {
  AttendanceEvent,
  DailyEvaluation,
  HomeBanner,
  Notice,
  SchoolSettings,
  SchoolSummary,
  StudentPrivateRecord,
  StudentPublicProfile,
  TeacherPrivateRecord,
  TeacherPublicProfile,
} from '../types/school';
import { getSchoolClassOptions } from './whatsappTemplates';

const EXCLUDED_FACULTY_ROLES = new Set(['parent', 'scanner']);

export function isRealFacultyOrStaff(
  record?: { roleType?: string | null } | null
): boolean {
  if (!record) return false;
  const roleType = String(record.roleType || 'teacher').trim().toLowerCase();
  return !EXCLUDED_FACULTY_ROLES.has(roleType);
}

export function getTodayDateStr(): string {
  return new Date().toISOString().slice(0, 10);
}

export function computeSchoolSummary(params: {
  settings?: SchoolSettings;
  students?: Array<{ className?: string; status?: string }>;
  teachers?: Array<{ roleType?: string | null; status?: string }>;
  notices?: Array<{ status?: string }>;
  banners?: Array<{ active?: boolean }>;
  attendance?: Array<{ date?: string; eventType?: string; personType?: string }>;
  evaluations?: Array<{ date?: string }>;
  todayDate?: string;
}): SchoolSummary {
  const todayDate = params.todayDate || getTodayDateStr();
  const students = Array.isArray(params.students) ? params.students : [];
  const teachers = (Array.isArray(params.teachers) ? params.teachers : []).filter(isRealFacultyOrStaff);
  const notices = Array.isArray(params.notices) ? params.notices : [];
  const banners = Array.isArray(params.banners) ? params.banners : [];
  const attendance = Array.isArray(params.attendance) ? params.attendance : [];
  const evaluations = Array.isArray(params.evaluations) ? params.evaluations : [];

  const classList = getSchoolClassOptions(params.settings, students).slice(0, 40);
  const activeStudents = students.filter((s) => (s.status || 'Active') === 'Active').length;
  const activeTeachers = teachers.filter((t) => (t.status || 'Active') === 'Active').length;
  const publishedNoticesCount = notices.filter((n) => (n.status || 'Published') === 'Published').length;
  const activeBannersCount = banners.filter((b) => b.active !== false).length;
  const todayAttendanceCount = attendance.filter(
    (a) =>
      a.date === todayDate &&
      (a.eventType === 'Entry' || a.eventType === 'Manual_Present' || a.eventType === 'Manual_Late')
  ).length;
  const todayEvaluationsCount = evaluations.filter((e) => e.date === todayDate).length;

  return {
    totalStudents: students.length,
    activeStudents,
    totalTeachers: teachers.length,
    activeTeachers,
    totalClasses: classList.length,
    classList,
    publishedNoticesCount,
    activeBannersCount,
    todayDate,
    todayAttendanceCount,
    todayEvaluationsCount,
    syncedAt: new Date().toISOString(),
  };
}

export function resolveUnifiedSchoolSummary(params: {
  centralDoc?: SchoolSummary | null;
  settings?: SchoolSettings;
  hasFullStudents?: boolean;
  students?: Array<Pick<StudentPrivateRecord, 'className' | 'status'>>;
  studentsPublic?: Array<Pick<StudentPublicProfile, 'className' | 'status'>>;
  hasFullTeachers?: boolean;
  teachers?: Array<Pick<TeacherPrivateRecord, 'roleType' | 'status'>>;
  teachersPublic?: Array<Pick<TeacherPublicProfile, 'roleType' | 'status'>>;
  notices?: Array<Pick<Notice, 'status'>>;
  banners?: Array<Pick<HomeBanner, 'active'>>;
  hasFullAttendance?: boolean;
  attendance?: Array<Pick<AttendanceEvent, 'date' | 'eventType' | 'personType'>>;
  hasFullEvaluations?: boolean;
  evaluations?: Array<Pick<DailyEvaluation, 'date'>>;
}): SchoolSummary {
  const todayDate = getTodayDateStr();
  const central = params.centralDoc || null;

  const studentSource = params.hasFullStudents
    ? params.students || []
    : params.studentsPublic || [];
  const teacherSource = params.hasFullTeachers
    ? params.teachers || []
    : params.teachersPublic || [];

  const localComputed = computeSchoolSummary({
    settings: params.settings,
    students: studentSource,
    teachers: teacherSource,
    notices: params.notices,
    banners: params.banners,
    attendance: params.attendance,
    evaluations: params.evaluations,
    todayDate,
  });

  // If the current viewer doesn't have full school-wide lists (e.g. Student, Parent,
  // Scanner, or non-Head Teacher viewing teachers/attendance), prefer the central
  // school_summary/main record or public directory counts — whichever is authoritative.
  const useCentralStudents = Boolean(!params.hasFullStudents && central && typeof central.totalStudents === 'number');
  const useCentralTeachers = Boolean(!params.hasFullTeachers && central && typeof central.totalTeachers === 'number');

  const mergedStudentsCount = params.hasFullStudents
    ? localComputed.totalStudents
    : useCentralStudents
      ? Math.max(central!.totalStudents, localComputed.totalStudents)
      : localComputed.totalStudents;

  const mergedActiveStudents = params.hasFullStudents
    ? localComputed.activeStudents
    : useCentralStudents
      ? Math.max(central!.activeStudents ?? central!.totalStudents, localComputed.activeStudents)
      : localComputed.activeStudents;

  const mergedTeachersCount = params.hasFullTeachers
    ? localComputed.totalTeachers
    : useCentralTeachers
      ? Math.max(central!.totalTeachers, localComputed.totalTeachers)
      : localComputed.totalTeachers;

  const mergedActiveTeachers = params.hasFullTeachers
    ? localComputed.activeTeachers
    : useCentralTeachers
      ? Math.max(central!.activeTeachers ?? central!.totalTeachers, localComputed.activeTeachers)
      : localComputed.activeTeachers;

  const classSet = new Set<string>([
    ...localComputed.classList,
    ...(Array.isArray(central?.classList) ? central.classList : []),
  ]);
  const classList = Array.from(classSet).slice(0, 40);

  const sameCentralDay = central?.todayDate === todayDate;

  return {
    totalStudents: mergedStudentsCount,
    activeStudents: mergedActiveStudents,
    totalTeachers: mergedTeachersCount,
    activeTeachers: mergedActiveTeachers,
    totalClasses: Math.max(classList.length, central?.totalClasses ?? 0),
    classList,
    publishedNoticesCount: Math.max(
      localComputed.publishedNoticesCount,
      central?.publishedNoticesCount ?? 0
    ),
    activeBannersCount: Math.max(
      localComputed.activeBannersCount,
      central?.activeBannersCount ?? 0
    ),
    todayDate,
    todayAttendanceCount: params.hasFullAttendance
      ? localComputed.todayAttendanceCount
      : sameCentralDay
        ? Math.max(localComputed.todayAttendanceCount, central?.todayAttendanceCount ?? 0)
        : localComputed.todayAttendanceCount,
    todayEvaluationsCount: params.hasFullEvaluations
      ? localComputed.todayEvaluationsCount
      : sameCentralDay
        ? Math.max(localComputed.todayEvaluationsCount, central?.todayEvaluationsCount ?? 0)
        : localComputed.todayEvaluationsCount,
    syncedAt: central?.syncedAt || localComputed.syncedAt,
  };
}

export function summaryCountsSignature(summary?: SchoolSummary | null): string {
  if (!summary) return 'null';
  return JSON.stringify({
    totalStudents: summary.totalStudents,
    activeStudents: summary.activeStudents,
    totalTeachers: summary.totalTeachers,
    activeTeachers: summary.activeTeachers,
    totalClasses: summary.totalClasses,
    classList: summary.classList,
    publishedNoticesCount: summary.publishedNoticesCount,
    activeBannersCount: summary.activeBannersCount,
    todayDate: summary.todayDate,
    todayAttendanceCount: summary.todayAttendanceCount,
    todayEvaluationsCount: summary.todayEvaluationsCount,
  });
}

export function buildFirestoreSchoolSummaryPayload(
  summary: SchoolSummary,
  updatedByUid: string,
  updatedAtValue: unknown
): Record<string, unknown> {
  return {
    totalStudents: Math.max(0, Math.round(summary.totalStudents || 0)),
    activeStudents: Math.max(0, Math.round(summary.activeStudents || 0)),
    totalTeachers: Math.max(0, Math.round(summary.totalTeachers || 0)),
    activeTeachers: Math.max(0, Math.round(summary.activeTeachers || 0)),
    totalClasses: Math.max(0, Math.round(summary.totalClasses || 0)),
    classList: (summary.classList || []).map((c) => String(c || '').slice(0, 40)).filter(Boolean).slice(0, 40),
    publishedNoticesCount: Math.max(0, Math.round(summary.publishedNoticesCount || 0)),
    activeBannersCount: Math.max(0, Math.round(summary.activeBannersCount || 0)),
    todayDate: String(summary.todayDate || getTodayDateStr()).slice(0, 20),
    todayAttendanceCount: Math.max(0, Math.round(summary.todayAttendanceCount || 0)),
    todayEvaluationsCount: Math.max(0, Math.round(summary.todayEvaluationsCount || 0)),
    syncedAt: String(summary.syncedAt || new Date().toISOString()).slice(0, 40),
    updatedBy: String(updatedByUid || '').slice(0, 128),
    updatedAt: updatedAtValue,
  };
}
