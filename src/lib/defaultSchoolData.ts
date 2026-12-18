import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { buildFirestoreSchoolSummaryPayload, computeSchoolSummary } from './schoolSummary';
import type {
  HomeBanner,
  Notice,
  SchoolSettings,
  StudentPublicProfile,
  TeacherPublicProfile,
} from '../types/school';

export const SCHOOL_IMAGES = {
  campusHero: '/src/assets/images/hero_school_campus_1796501622505.jpg',
  scienceFair: '/src/assets/images/banner_science_fair_1796501623432.jpg',
  annualSports: '/src/assets/images/banner_annual_sports_1796501623153.jpg',
  headTeacher: '/src/assets/images/avatar_head_teacher_1796501623365.jpg',
  crestEmblem: '/src/assets/images/school_crest_emblem_1796501622358.jpg',
};

export const DEFAULT_SCHOOL_SETTINGS: SchoolSettings = {
  nameBn: 'প্রভাতী বিদ্যাপীঠ উচ্চ বিদ্যালয়',
  nameEn: 'Provati Bidyapith High School',
  eiin: '108452',
  established: '1986',
  addressBn: '৪২ বিদ্যাঙ্গন রোড, ধানমন্ডি, ঢাকা-১২০৫',
  addressEn: '42 Bidyangon Road, Dhanmondi, Dhaka-1205',
  phone: '+880 1711-004520',
  email: 'info@provatibidyapith.edu.bd',
  website: 'https://provatibidyapith.edu.bd',
  logoUrl: SCHOOL_IMAGES.crestEmblem,
  headTeacherNameBn: 'ড. শামসুন নাহার বেগম',
  headTeacherNameEn: 'Dr. Shamsun Nahar Begum',
  headTeacherPhotoUrl: SCHOOL_IMAGES.headTeacher,
  missionBn:
    'শৃঙ্খলা, নৈতিকতা ও আধুনিক বিজ্ঞানভিত্তিক শিক্ষার সমন্বয়ে প্রতিটি শিক্ষার্থীকে দায়িত্বশীল ও সৃজনশীল নাগরিক হিসেবে গড়ে তোলাই আমাদের মূল লক্ষ্য।',
  missionEn:
    'Our mission is to nurture disciplined, ethical, and scientifically curious students through structured daily evaluation, transparent guardian communication, and modern learning.',
  aboutBn:
    'একক স্কুলের কেন্দ্রীয় ডিজিটাল ব্যবস্থাপনার আওতায় প্রতিটি শ্রেণিকক্ষে বিষয়ভিত্তিক দৈনিক মূল্যায়ন, QR আইডি কার্ডের মাধ্যমে গেটে উপস্থিতি যাচাই এবং অভিভাবকদের কাছে তাৎক্ষণিক তথ্য পৌঁছে দেওয়া হয়।',
  aboutEn:
    'Under our unified single-school management platform, teachers record daily subject evaluations, campus gates verify student entry and exit via QR tokens, and parents stay informed in real time.',
  academicYear: '2026',
  lateEntryTime: '08:15',
  earlyExitTime: '13:30',
  duplicateScanWindowSec: 120,
  weeklyHolidays: [5],
  holidayDates: [],
  cloudinaryCloudName: '',
  cloudinaryUploadPreset: '',
  whatsappEnabled: true,
  messengerEnabled: false,
  pushEnabled: false,
  messengerPageUsername: '',
  pushConfig: {
    apiKey: '',
    projectId: '',
    vapidKey: '',
    messagingSenderId: '',
    appId: '',
  },
  whatsappTemplates: {
    studentEntryBn:
      'প্রিয় অভিভাবক, আপনার সন্তান {name} আজ {date} {time}-এ {school}-এ প্রবেশ করেছে।',
    studentExitBn:
      'প্রিয় অভিভাবক, আপনার সন্তান {name} আজ {time}-এ স্কুল ত্যাগ করেছে।{evaluationSummary}',
    staffScanBn:
      'স্কুল এলার্ট: {name} ({designation}) আজ {date} {time}-এ {school}-এ {action} স্ক্যান করেছেন।',
    homeworkIncompleteBn:
      'আপনার সন্তান {name}, {date}-এ {subject} বিষয়ের বাড়ির কাজ সম্পন্ন করেনি। শিক্ষক: {teacher}। বিস্তারিত দেখতে অ্যাপ খুলুন।',
    classAbsentGuardianBn:
      'আপনার সন্তান {name} {date} {subject} ক্লাশে অনুপস্থিত।',
    classAbsentHeadBn:
      '{className} {section} {studentCode} {roll} {name} ক্লাশে অনুপস্থিত।',
    noticeAlertBn:
      'নতুন নোটিশ: {title}। প্রকাশের তারিখ: {date}।',
    directMessageBn:
      '[{subject}] {body} — {sender}',
  },
  whatsappTemplatesDisabled: {},
  classSubjects: {},
};

export const DEFAULT_DEMO_BANNERS: HomeBanner[] = [
  {
    id: 'demo_banner_1',
    titleBn: 'শিক্ষাবর্ষ ২০২৬-এ ডিজিটাল ক্যাম্পাস ও QR উপস্থিতি ব্যবস্থা',
    titleEn: 'Academic Year 2026 Digital Campus & QR Attendance',
    descriptionBn:
      'প্রতিটি শিক্ষার্থীর নিরাপদ প্রবেশ-প্রস্থান, দৈনিক বিষয়ভিত্তিক মূল্যায়ন ও অভিভাবক বার্তা এখন একক কেন্দ্রীয় সিস্টেমে।',
    descriptionEn:
      'Verified campus entry/exit tracking, daily subject evaluations, and instant guardian updates unified in one system.',
    imageUrl: SCHOOL_IMAGES.campusHero,
    order: 1,
    active: true,
  },
  {
    id: 'demo_banner_2',
    titleBn: 'বার্ষিক বিজ্ঞান ও রোবোটিক্স মেলা ২০২৬',
    titleEn: 'Annual Science & Robotics Exhibition 2026',
    descriptionBn:
      'নবম ও দশম শ্রেণির শিক্ষার্থীদের নবায়নযোগ্য জ্বালানি ও স্বয়ংক্রিয় কৃষি প্রকল্প প্রদর্শনী।',
    descriptionEn:
      'Grade 9 & 10 students showcasing solar energy and smart robotics prototypes in the main auditorium.',
    imageUrl: SCHOOL_IMAGES.scienceFair,
    order: 2,
    active: true,
  },
  {
    id: 'demo_banner_3',
    titleBn: 'বার্ষিক ক্রীড়া ও সাংস্কৃতিক প্রতিযোগিতা',
    titleEn: 'Annual Athletic & Cultural Meet',
    descriptionBn:
      'আগামী ১৮ ডিসেম্বর সকাল ৮:৩০ মিনিটে বিদ্যালয়ের কেন্দ্রীয় খেলার মাঠে উদ্বোধনী অনুষ্ঠান।',
    descriptionEn:
      'Opening ceremony on December 18 at 8:30 AM at the central athletic ground.',
    imageUrl: SCHOOL_IMAGES.annualSports,
    order: 3,
    active: true,
  },
];

export const DEFAULT_DEMO_NOTICES: Notice[] = [
  {
    id: 'demo_notice_1',
    titleBn: 'বার্ষিক পরীক্ষা ২০২৬-এর চূড়ান্ত সময়সূচি প্রকাশ',
    titleEn: 'Final Schedule for Annual Examination 2026',
    bodyBn:
      'সকল শ্রেণির বার্ষিক পরীক্ষা আগামী ১০ ডিসেম্বর থেকে শুরু হবে। শিক্ষার্থীদের সকাল ৮:০০ ঘটিকার পূর্বে QR আইডি কার্ডসহ উপস্থিত থাকতে হবে।',
    bodyEn:
      'Annual examinations for all classes begin on December 10. Students must arrive before 8:00 AM carrying their QR Student ID Card.',
    category: 'Important',
    audience: 'All',
    pinned: true,
    publishDate: '2026-12-01',
    status: 'Published',
  },
  {
    id: 'demo_notice_2',
    titleBn: 'শীতকালীন অবকাশ ও বিদ্যালয় ছুটি সংক্রান্ত বিজ্ঞপ্তি',
    titleEn: 'Winter Vacation & Campus Holiday Notice',
    bodyBn:
      'আগামী ২৫ ডিসেম্বর থেকে ৩১ ডিসেম্বর পর্যন্ত শীতকালীন অবকাশ উপলক্ষে বিদ্যালয়ের শ্রেণি কার্যক্রম বন্ধ থাকবে।',
    bodyEn:
      'Regular classes will remain closed from December 25 to December 31 for Winter Vacation.',
    category: 'General',
    audience: 'All',
    pinned: false,
    publishDate: '2026-12-03',
    status: 'Published',
  },
];

export const DEFAULT_DEMO_TEACHERS_PUBLIC: TeacherPublicProfile[] = [
  {
    id: 'demo_teacher_1',
    teacherCode: 'TCH-101',
    roleType: 'teacher',
    nameBn: 'ড. শামসুন নাহার বেগম',
    nameEn: 'Dr. Shamsun Nahar Begum',
    designationBn: 'প্রধান শিক্ষক',
    designationEn: 'Head Teacher',
    subject: 'বাংলা ও প্রশাসন',
    qualification: 'PhD in Education, Dhaka University',
    experience: '২২ বছর / 22 Years',
    joiningDate: '2004-02-01',
    photoUrl: SCHOOL_IMAGES.headTeacher,
    bioBn: '২২ বছরের শিক্ষকতা ও বিদ্যালয় প্রশাসনের অভিজ্ঞতা।',
    bioEn: '22 years of experience in secondary education and academic leadership.',
    assignedClasses: ['Class 10 - A', 'Class 9 - A'],
    status: 'Active',
  },
  {
    id: 'demo_teacher_2',
    teacherCode: 'TCH-102',
    roleType: 'teacher',
    nameBn: 'মোঃ তানভীর আহমেদ',
    nameEn: 'Md. Tanvir Ahmed',
    designationBn: 'সিনিয়র শিক্ষক',
    designationEn: 'Senior Teacher',
    subject: 'গণিত ও পদার্থবিজ্ঞান',
    qualification: 'M.Sc in Applied Mathematics',
    experience: '১২ বছর / 12 Years',
    joiningDate: '2014-03-10',
    bioBn: 'বিজ্ঞান ক্লাব ও গণিত অলিম্পিয়াড সমন্বয়ক।',
    bioEn: 'Coordinator of Science Club and Math Olympiad mentoring.',
    assignedClasses: ['Class 9 - A', 'Class 10 - A'],
    status: 'Active',
  },
  {
    id: 'demo_teacher_3',
    teacherCode: 'TCH-103',
    roleType: 'teacher',
    nameBn: 'ফারহানা ইয়াসমিন',
    nameEn: 'Farhana Yasmin',
    designationBn: 'সহকারী শিক্ষক',
    designationEn: 'Assistant Teacher',
    subject: 'ইংরেজি',
    qualification: 'M.A in English Literature',
    experience: '৭ বছর / 7 Years',
    joiningDate: '2019-01-15',
    bioBn: 'দৈনিক ক্লাসওয়ার্ক ও বিতর্ক ক্লাবের তত্ত্বাবধায়ক।',
    bioEn: 'Supervisor of daily language practice and debate society.',
    assignedClasses: ['Class 8 - A', 'Class 9 - A'],
    status: 'Active',
  },
];

export const DEFAULT_DEMO_STUDENTS_PUBLIC: StudentPublicProfile[] = [
  {
    id: 'demo_student_1',
    studentCode: 'STD-2026-001',
    nameBn: 'রাফসান করিম',
    nameEn: 'Rafsan Karim',
    className: 'Class 9',
    section: 'A',
    roll: '01',
    academicYear: '2026',
    bioBn: 'বিজ্ঞান ও রোবোটিক্স ক্লাব সদস্য',
    bioEn: 'Science & Robotics Club Member',
    status: 'Active',
  },
  {
    id: 'demo_student_2',
    studentCode: 'STD-2026-002',
    nameBn: 'তাসনিম তাবাসসুম',
    nameEn: 'Tasnim Tabassum',
    className: 'Class 9',
    section: 'A',
    roll: '02',
    academicYear: '2026',
    bioBn: 'বিতর্ক ও সাংস্কৃতিক দলনেতা',
    bioEn: 'Debate & Cultural Team Lead',
    status: 'Active',
  },
  {
    id: 'demo_student_3',
    studentCode: 'STD-2026-003',
    nameBn: 'নাফিস ইকবাল',
    nameEn: 'Nafis Iqbal',
    className: 'Class 10',
    section: 'A',
    roll: '04',
    academicYear: '2026',
    bioBn: 'বিদ্যালয় ক্রীড়া দল অধিনায়ক',
    bioEn: 'School Athletics Team Captain',
    status: 'Active',
  },
];

export async function seedSampleSchoolData(actorUid: string): Promise<void> {
  if (!db) {
    throw new Error('Firebase Firestore is not configured yet.');
  }
  try {
    const batch = writeBatch(db);
    const now = serverTimestamp();

    // 1. School settings
    batch.set(doc(db, 'school_settings', 'main'), {
      ...DEFAULT_SCHOOL_SETTINGS,
      updatedBy: actorUid,
      updatedAt: now,
    });

    // 2. Banners (3)
    for (const banner of DEFAULT_DEMO_BANNERS) {
      batch.set(doc(db, 'home_banners', banner.id), {
        titleBn: banner.titleBn,
        titleEn: banner.titleEn,
        descriptionBn: banner.descriptionBn || '',
        descriptionEn: banner.descriptionEn || '',
        imageUrl: banner.imageUrl,
        order: banner.order,
        active: banner.active,
        createdBy: actorUid,
        createdAt: now,
        updatedAt: now,
      });
    }

    // 3. Notices (2)
    for (const notice of DEFAULT_DEMO_NOTICES) {
      batch.set(doc(db, 'notices', notice.id), {
        titleBn: notice.titleBn,
        titleEn: notice.titleEn,
        bodyBn: notice.bodyBn,
        bodyEn: notice.bodyEn,
        category: notice.category,
        audience: notice.audience,
        pinned: notice.pinned,
        publishDate: notice.publishDate,
        status: notice.status,
        createdBy: actorUid,
        createdAt: now,
        updatedAt: now,
      });
    }

    // 4. Teachers Public + Private (3)
    const samplePhones = ['+8801711000101', '+8801711000102', '+8801711000103'];
    DEFAULT_DEMO_TEACHERS_PUBLIC.forEach((teacher, idx) => {
      batch.set(doc(db, 'teacher_public_profiles', teacher.id), {
        teacherCode: teacher.teacherCode,
        roleType: teacher.roleType || 'teacher',
        nameBn: teacher.nameBn,
        nameEn: teacher.nameEn,
        designationBn: teacher.designationBn,
        designationEn: teacher.designationEn,
        subject: teacher.subject,
        qualification: teacher.qualification || '',
        experience: teacher.experience || '',
        joiningDate: teacher.joiningDate || '2020-01-15',
        photoUrl: teacher.photoUrl || '',
        bioBn: teacher.bioBn || '',
        bioEn: teacher.bioEn || '',
        assignedClasses: teacher.assignedClasses || [],
        status: teacher.status,
        updatedBy: actorUid,
        updatedAt: now,
      });
      batch.set(doc(db, 'teachers', teacher.id), {
        teacherCode: teacher.teacherCode,
        roleType: 'teacher',
        nameBn: teacher.nameBn,
        nameEn: teacher.nameEn,
        designationBn: teacher.designationBn,
        designationEn: teacher.designationEn,
        subject: teacher.subject,
        qualification: teacher.qualification || '',
        experience: teacher.experience || '',
        joiningDate: teacher.joiningDate || '2020-01-15',
        bioBn: teacher.bioBn || '',
        bioEn: teacher.bioEn || '',
        phone: samplePhones[idx] || '+8801711000199',
        email: `${teacher.teacherCode.toLowerCase()}@provatibidyapith.edu.bd`,
        salaryAmount: idx === 0 ? 48000 : 34000,
        assignedClasses: teacher.assignedClasses || [],
        photoUrl: teacher.photoUrl || '',
        status: teacher.status,
        createdBy: actorUid,
        createdAt: now,
        updatedAt: now,
      });
      const tQr = `QR_${teacher.teacherCode.replace(/[^a-zA-Z0-9]/g, '_')}`;
      batch.set(doc(db, 'qr_tokens', tQr), {
        token: tQr,
        holderType: 'teacher',
        studentId: teacher.id,
        studentCode: teacher.teacherCode,
        nameBn: teacher.nameBn,
        nameEn: teacher.nameEn,
        className: 'Faculty',
        section: teacher.subject.slice(0, 35) || 'Staff',
        roll: teacher.teacherCode,
        designationBn: teacher.designationBn,
        designationEn: teacher.designationEn,
        subject: teacher.subject,
        photoUrl: teacher.photoUrl || '',
        active: true,
        createdBy: actorUid,
        createdAt: now,
        updatedAt: now,
      });
    });

    // 5. Students Public + Private + QR Tokens (3)
    const guardianPhones = ['+8801712345001', '+8801712345002', '+8801712345003'];
    const guardianNames = ['করিম উদ্দিন আহমেদ', 'সালমা আক্তার', 'ইকবাল হোসেন'];
    DEFAULT_DEMO_STUDENTS_PUBLIC.forEach((student, idx) => {
      batch.set(doc(db, 'student_public_profiles', student.id), {
        studentCode: student.studentCode,
        nameBn: student.nameBn,
        nameEn: student.nameEn,
        className: student.className,
        section: student.section,
        roll: student.roll,
        academicYear: student.academicYear,
        photoUrl: '',
        bioBn: student.bioBn || '',
        bioEn: student.bioEn || '',
        status: student.status,
        updatedBy: actorUid,
        updatedAt: now,
      });

      batch.set(doc(db, 'students', student.id), {
        studentCode: student.studentCode,
        admissionNo: `ADM-2026-0${idx + 1}`,
        nameBn: student.nameBn,
        nameEn: student.nameEn,
        photoUrl: '',
        dob: '2011-05-14',
        gender: idx === 1 ? 'Female' : 'Male',
        bloodGroup: idx === 0 ? 'O+' : idx === 1 ? 'A+' : 'B+',
        address: 'Dhanmondi, Dhaka-1205',
        className: student.className,
        section: student.section,
        roll: student.roll,
        academicYear: student.academicYear,
        admissionDate: '2026-01-10',
        guardianName: guardianNames[idx],
        guardianRelation: idx === 1 ? 'Mother' : 'Father',
        guardianPhone: guardianPhones[idx],
        guardianWhatsapp: guardianPhones[idx],
        guardianOptIn: true,
        status: student.status,
        createdBy: actorUid,
        createdAt: now,
        updatedAt: now,
      });

      const tokenStr = `QR_${student.studentCode.replace(/[^a-zA-Z0-9]/g, '_')}`;
      batch.set(doc(db, 'qr_tokens', tokenStr), {
        token: tokenStr,
        studentId: student.id,
        studentCode: student.studentCode,
        nameBn: student.nameBn,
        nameEn: student.nameEn,
        className: student.className,
        section: student.section,
        roll: student.roll,
        photoUrl: '',
        active: true,
        createdBy: actorUid,
        createdAt: now,
        updatedAt: now,
      });
    });

    // 6. Scanner Devices (2)
    batch.set(doc(db, 'scanner_devices', 'gate_entry_01'), {
      deviceCode: 'GATE-ENTRY-01',
      name: 'Main Gate Entry Scanner',
      location: 'Main Campus Gate A',
      mode: 'Entry',
      active: true,
      online: true,
      lastSeenAt: new Date().toISOString(),
      createdBy: actorUid,
      createdAt: now,
      updatedAt: now,
    });
    batch.set(doc(db, 'scanner_devices', 'gate_exit_01'), {
      deviceCode: 'GATE-EXIT-01',
      name: 'Main Gate Exit Scanner',
      location: 'Main Campus Gate B',
      mode: 'Exit',
      active: true,
      online: true,
      lastSeenAt: new Date().toISOString(),
      createdBy: actorUid,
      createdAt: now,
      updatedAt: now,
    });

    // 7. Sample Fee & Finance Ledger
    batch.set(doc(db, 'student_fees', 'demo_fee_1'), {
      studentId: 'demo_student_1',
      studentCode: 'STD-2026-001',
      studentNameBn: 'রাফসান করিম',
      studentNameEn: 'Rafsan Karim',
      className: 'Class 9',
      feeType: 'Monthly_Tuition',
      monthLabel: 'December 2026',
      amountDue: 1800,
      discount: 0,
      fine: 0,
      amountPaid: 1800,
      status: 'Paid',
      receiptNo: 'RCP-2026-1001',
      paymentMethod: 'Cash',
      paidDate: '2026-12-02',
      collectedBy: actorUid,
      createdAt: now,
      updatedAt: now,
    });

    batch.set(doc(db, 'finance_ledger', 'demo_ledger_1'), {
      type: 'Income',
      category: 'Tuition Fees',
      description: 'December tuition collection batch #1 (Demo)',
      amount: 1800,
      accountType: 'Cash',
      date: '2026-12-02',
      referenceNo: 'RCP-2026-1001',
      recordedBy: actorUid,
      createdAt: now,
    });

    const seededSummary = computeSchoolSummary({
      settings: DEFAULT_SCHOOL_SETTINGS,
      students: DEFAULT_DEMO_STUDENTS_PUBLIC,
      teachers: DEFAULT_DEMO_TEACHERS_PUBLIC,
      notices: DEFAULT_DEMO_NOTICES,
      banners: DEFAULT_DEMO_BANNERS,
    });
    batch.set(
      doc(db, 'school_summary', 'main'),
      buildFirestoreSchoolSummaryPayload(seededSummary, actorUid, now)
    );

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'demo_seed_batch');
  }
}
