import assert from 'node:assert/strict';
import {
  canActorAccessConversation,
  canActorAccessNotification,
  canTeacherDirectMessageTarget,
  hasDuplicateNotification,
  isAutomaticInboxCategory,
  markConversationMessagesSeen,
  queryActorNotificationsPaginated,
  queryConversationMessagesPaginated,
  queryMessengerDeltaSync,
  resolveAuthoritativeTeacherClasses,
  resolveVerifiedParentsMap,
  resolveVerifiedRecipientsForStudents,
  runHistoricalBackfill,
  stampDeliveredReceipts,
  toBlockedUserDoc,
  toClassBroadcastDoc,
  toConversationDoc,
  toDeliveryLogDoc,
  toDeviceTokenDoc,
  toGroupMemberDoc,
  toMessageDoc,
  toMuteSettingDoc,
  toPreferenceDoc,
  toSchoolAnnouncementDoc,
  toUserNotificationDoc,
} from '../functions/_lib/messengerDocStore.js';
import {
  canCreateGroupChat,
  isAutomaticInboxCategory as isAutomaticInboxCategoryClient,
} from '../src/lib/messagePolicy.js';
import { normalizeVolumePercent } from '../src/lib/messengerSound.js';

async function main() {
  console.log('1. Testing schema sanitizers & volume normalization...');
  assert.equal(normalizeVolumePercent(0.75), 75);
  assert.equal(normalizeVolumePercent(75), 75);
  assert.equal(normalizeVolumePercent(140), 100);

  const pref = toPreferenceDoc({ volume: 0.8, soundEnabled: true, themeColor: 'blue' }, 'u_1');
  assert.equal(pref.volume, 80);
  assert.equal(pref.uid, 'u_1');
  assert.equal(pref.themeColor, 'blue');

  const convDoc = toConversationDoc({
    id: 'dm_u1__u2',
    type: 'direct',
    title: 'Direct Chat',
    participantUids: ['u1', 'u2'],
    lastMessageText: 'Hello!',
    createdBy: 'u1',
  });
  assert.equal(convDoc.version, 1);
  assert.ok(convDoc.serverSyncTime);
  assert.deepEqual(convDoc.participantUids, ['u1', 'u2']);

  const msgDoc = toMessageDoc({
    id: 'msg_1',
    clientMessageId: 'cmsg_1',
    conversationId: 'dm_u1__u2',
    conversationType: 'direct',
    senderUid: 'u1',
    senderName: 'Student One',
    senderRole: 'student',
    text: 'Assalamu Alaikum Sir',
    wordCount: 3,
  });
  assert.equal(msgDoc.clientMessageId, 'cmsg_1');
  assert.equal(msgDoc.wordCount, 3);
  assert.ok(msgDoc.eventTime && msgDoc.serverSyncTime);

  assert.equal(
    toDeliveryLogDoc({ category: 'gate_in', status: 'Skipped', recipientName: 'R' }).status,
    'Skipped'
  );
  assert.equal(toBlockedUserDoc({ blockerUid: 'u1', blockedUid: 'u2', blockedName: 'U2' }).blockedUid, 'u2');
  assert.equal(toBlockedUserDoc({ blockerUid: 'u1', blockedUid: 'u2', blockedName: 'U2' }).blockerUid, 'u1');
  assert.ok(toMuteSettingDoc({ ownerUid: 'u1', targetType: 'conversation', targetId: 'c1' }).ownerUid);
  assert.ok(toDeviceTokenDoc({ uid: 'u1', role: 'parent', token: 'abcdefghij123456', platform: 'web' }).active);
  assert.ok(toClassBroadcastDoc({ id: 'cb1', conversationId: 'c1', className: '6', senderUid: 't1', senderName: 'T', senderRole: 'teacher', text: 'Hi', recipientCount: 2 }).createdAt);
  assert.ok(toSchoolAnnouncementDoc({ id: 'sa1', title: 'Notice', body: 'School closed', audienceType: 'all_students', recipientCount: 10, createdByUid: 'a1', createdByRole: 'school_admin' }).createdAt);

  console.log('2. Testing Teacher assignedClasses enforcement...');
  const sampleSnap = {
    students: [
      { id: 'stu1', ownerUid: 'u_stu1', className: 'Class 6', section: 'A', status: 'Active', parentUid: 'u_p1' },
      { id: 'stu2', ownerUid: 'u_stu2', className: 'Class 6', section: 'A', status: 'Active', parentUid: 'u_p1' }, // Sibling sharing same verified parent!
      { id: 'stu3', ownerUid: 'u_stu3', className: 'Class 8', section: 'A', status: 'Active', parentUid: 'u_p3' },
      { id: 'stu4', ownerUid: 'u_stu4', className: 'Class 6', section: 'B', status: 'Active', parentUid: '' }, // Unlinked parent
    ],
    teachers: [
      { id: 't1', ownerUid: 'u_t1', assignedClasses: ['6'] },
      { id: 't_empty', ownerUid: 'u_t_empty', assignedClasses: [] },
    ],
    users: [
      { uid: 'u_p1', role: 'parent', nameEn: 'Guardian One', linkedStudentId: 'stu1', linkedStudentIds: ['stu1', 'stu2'] },
      { uid: 'u_p3', role: 'parent', nameEn: 'Guardian Three', linkedStudentId: 'stu3' },
      { uid: 'u_ghost', role: 'parent', nameEn: 'Ghost', linkedStudentId: '' },
    ],
  };

  const t1Classes = resolveAuthoritativeTeacherClasses(
    { uid: 'u_t1', role: 'teacher', recordId: 't1' },
    sampleSnap
  );
  assert.deepEqual(t1Classes, ['6']);

  const tEmptyClasses = resolveAuthoritativeTeacherClasses(
    { uid: 'u_t_empty', role: 'teacher', recordId: 't_empty' },
    sampleSnap
  );
  assert.deepEqual(tEmptyClasses, []);

  // Teacher with empty assignedClasses denied student/parent, allowed staff
  assert.equal(
    canTeacherDirectMessageTarget({ uid: 'u_t_empty', role: 'teacher', recordId: 't_empty' }, 'u_stu1', 'student', sampleSnap).allowed,
    false
  );
  assert.equal(
    canTeacherDirectMessageTarget({ uid: 'u_t_empty', role: 'teacher', recordId: 't_empty' }, 'head_teacher_desk', 'head_teacher', sampleSnap).allowed,
    true
  );

  // Teacher assigned to '6' allowed for 'Class 6' student & parent, denied for 'Class 8'
  assert.equal(
    canTeacherDirectMessageTarget({ uid: 'u_t1', role: 'teacher', recordId: 't1' }, 'u_stu1', 'student', sampleSnap, sampleSnap.users).allowed,
    true
  );
  assert.equal(
    canTeacherDirectMessageTarget({ uid: 'u_t1', role: 'teacher', recordId: 't1' }, 'u_p1', 'parent', sampleSnap, sampleSnap.users).allowed,
    true
  );
  assert.equal(
    canTeacherDirectMessageTarget({ uid: 'u_t1', role: 'teacher', recordId: 't1' }, 'u_stu3', 'student', sampleSnap, sampleSnap.users).allowed,
    false
  );
  assert.equal(
    canTeacherDirectMessageTarget({ uid: 'u_t1', role: 'teacher', recordId: 't1' }, 'u_p3', 'parent', sampleSnap, sampleSnap.users).allowed,
    false
  );

  console.log('3. Testing Parent UID verification & Recipient count exactness...');
  const { byStudent, byParentUid } = resolveVerifiedParentsMap(sampleSnap, sampleSnap.users);
  assert.equal(byParentUid.has('u_ghost'), false, 'Unlinked parent should not map');
  assert.equal(byStudent.get('stu2')?.[0]?.uid, 'u_p1', 'Sibling maps to verified parent');

  const class6Students = sampleSnap.students.filter((s) => s.className === 'Class 6');
  const broadcastTargets = resolveVerifiedRecipientsForStudents(class6Students, sampleSnap, sampleSnap.users, true);
  // 3 students (u_stu1, u_stu2, u_stu4) + 1 unique parent (u_p1 shared by stu1 & stu2; stu4 unlinked skipped) = 4
  assert.equal(broadcastTargets.recipientUids.length, broadcastTargets.recipientCount);
  assert.equal(broadcastTargets.recipientCount, 4);
  assert.equal(broadcastTargets.skippedUnlinkedStudents, 1);

  console.log('4. Testing Head Teacher vs School Admin Desk isolation...');
  const adminActor = { uid: 'u_admin', role: 'school_admin' };
  const headActor = { uid: 'u_head', role: 'head_teacher' };
  const superActor = { uid: 'u_super', role: 'super_admin' };

  const adminDeskConv = { id: 'dm_u_p1__school_admin_desk', type: 'direct', participantUids: ['u_p1', 'school_admin_desk'] };
  const headDeskConv = { id: 'dm_head_teacher_desk__u_p1', type: 'direct', participantUids: ['u_p1', 'head_teacher_desk'] };
  const thirdPartyDm = { id: 'dm_u_stu1__u_t1', type: 'direct', participantUids: ['u_stu1', 'u_t1'] };

  assert.equal(canActorAccessConversation(adminDeskConv, adminActor), true);
  assert.equal(canActorAccessConversation(headDeskConv, adminActor), false);
  assert.equal(canActorAccessConversation(thirdPartyDm, adminActor), false);

  assert.equal(canActorAccessConversation(headDeskConv, headActor), true);
  assert.equal(canActorAccessConversation(adminDeskConv, headActor), false);
  assert.equal(canActorAccessConversation(thirdPartyDm, headActor), false);

  assert.equal(canActorAccessConversation(adminDeskConv, superActor), true);
  assert.equal(canActorAccessConversation(headDeskConv, superActor), false);

  const adminNotif = toUserNotificationDoc({ recipientUid: 'school_admin_desk', category: 'personal', titleBn: 'A', bodyBn: 'A' });
  const headNotif = toUserNotificationDoc({ recipientUid: 'head_teacher_desk', category: 'personal', titleBn: 'H', bodyBn: 'H' });
  assert.equal(canActorAccessNotification(adminNotif, adminActor), true);
  assert.equal(canActorAccessNotification(headNotif, adminActor), false);
  assert.equal(canActorAccessNotification(headNotif, headActor), true);
  assert.equal(canActorAccessNotification(adminNotif, headActor), false);
  assert.equal(canActorAccessNotification(adminNotif, superActor), true);
  assert.equal(canActorAccessNotification(headNotif, superActor), false);

  console.log('5. Testing Deduplication, Active Group Chat Policy & Inbox Automatic Purity...');
  const existingNotifs = [
    { id: 'n1', recipientUid: 'u_p1', dedupeKey: 'gate_in_stu1_2026-12-16_u_p1' },
  ];
  assert.equal(hasDuplicateNotification(existingNotifs, 'gate_in_stu1_2026-12-16', 'u_p1'), true);
  assert.equal(hasDuplicateNotification(existingNotifs, 'gate_in_stu1_2026-12-16', 'u_p3'), false);

  assert.equal(canCreateGroupChat('super_admin'), true);
  assert.equal(canCreateGroupChat('teacher'), true);
  assert.equal(canCreateGroupChat('parent'), false);
  assert.equal(canCreateGroupChat('scanner'), false);

  const memberDoc = toGroupMemberDoc({
    conversationId: 'grp_class6',
    uid: 'u_stu1',
    name: 'Student One',
    role: 'student',
    groupRole: 'member',
    addedBy: 'u_t1',
  });
  assert.equal(memberDoc.conversationId, 'grp_class6');
  assert.equal(memberDoc.uid, 'u_stu1');
  assert.equal(memberDoc.name, 'Student One');
  assert.equal(memberDoc.addedBy, 'u_t1');

  // Inbox purity: personal & group must be excluded; automatic alerts & class broadcasts allowed
  assert.equal(isAutomaticInboxCategory('gate_in'), true);
  assert.equal(isAutomaticInboxCategory('class_broadcast'), true);
  assert.equal(isAutomaticInboxCategory('official_announcement'), true);
  assert.equal(isAutomaticInboxCategory('personal'), false);
  assert.equal(isAutomaticInboxCategory('group'), false);
  assert.equal(isAutomaticInboxCategoryClient('gate_in'), true);
  assert.equal(isAutomaticInboxCategoryClient('personal'), false);
  assert.equal(isAutomaticInboxCategoryClient('group'), false);

  const activeGroup = { id: 'grp_old_1', type: 'group', participantUids: ['u_t1', 'u_stu1'] };
  assert.equal(canActorAccessConversation(activeGroup, { uid: 'u_t1', role: 'teacher' }), true);
  assert.equal(canActorAccessConversation(activeGroup, { uid: 'u_other', role: 'teacher' }), false);

  console.log('6. Testing Cursor Pagination (>1,500 messages & >800 notifications) & Delta Sync...');
  const largeMsgs = Array.from({ length: 1650 }, (_, i) => {
    const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
    return {
      id: `m_${i}`,
      ...toMessageDoc({
        conversationId: adminDeskConv.id,
        conversationType: 'direct',
        senderUid: 'u_p1',
        senderName: 'Parent',
        senderRole: 'parent',
        text: `Message #${i}`,
        wordCount: 2,
        createdAt: ts,
        eventTime: ts,
        serverSyncTime: ts,
      }),
    };
  });

  const largeNotifs = Array.from({ length: 950 }, (_, i) => {
    const ts = new Date(Date.UTC(2026, 1, 1, 0, 0, i)).toISOString();
    return {
      id: `n_${i}`,
      ...toUserNotificationDoc({
        recipientUid: 'school_admin_desk',
        category: 'gate_in',
        titleBn: `Alert ${i}`,
        bodyBn: `Body ${i}`,
        createdAt: ts,
        eventTime: ts,
        serverSyncTime: ts,
      }),
    };
  });

  const bigSnap = {
    messengerConversations: [adminDeskConv],
    messengerMessages: largeMsgs,
    userNotifications: [
      ...largeNotifs,
      adminNotif, // personal category should be excluded from Inbox pagination!
    ],
    messages: [{ id: 'leg_1', senderUid: 'u_t1', recipientUid: 'u_stu1', body: 'Old portal message' }],
  };

  // Paginate all 1650 messages
  const collectedMsgIds = new Set<string>();
  let msgCursor = '';
  let pages = 0;
  do {
    const page = await queryConversationMessagesPaginated({
      fsAuth: null,
      snap: bigSnap,
      actor: adminActor,
      conversationId: adminDeskConv.id,
      cursor: msgCursor,
      limit: 40,
    });
    for (const m of page.messages) collectedMsgIds.add(m.id);
    msgCursor = page.hasMore && page.nextCursor ? page.nextCursor : '';
    pages += 1;
    assert.ok(pages < 60, 'Pagination loop guard');
  } while (msgCursor);
  assert.equal(collectedMsgIds.size, 1650, 'All 1,650 messages must be recoverable without 1,500 cap');

  // Paginate all 950 automatic notifications (personal adminNotif filtered out)
  const collectedNotifIds = new Set<string>();
  let notifCursor = '';
  let nPages = 0;
  do {
    const page = await queryActorNotificationsPaginated({
      fsAuth: null,
      snap: bigSnap,
      actor: adminActor,
      cursor: notifCursor,
      limit: 40,
    });
    for (const n of page.notifications) {
      assert.notEqual(n.category, 'personal');
      assert.notEqual(n.category, 'group');
      collectedNotifIds.add(n.id);
    }
    notifCursor = page.hasMore && page.nextCursor ? page.nextCursor : '';
    nPages += 1;
    assert.ok(nPages < 40, 'Notif pagination loop guard');
  } while (notifCursor);
  assert.equal(collectedNotifIds.size, 950, 'All 950 automatic notifications recovered without personal/group leakage');

  // Delta sync only after cursor
  const sinceCut = new Date(Date.UTC(2026, 0, 1, 0, 0, 1640)).toISOString();
  const delta = await queryMessengerDeltaSync({
    fsAuth: null,
    snap: bigSnap,
    actor: adminActor,
    since: sinceCut,
  });
  assert.equal(delta.messages.length, 9, 'Delta sync returns only messages newer than since cursor');

  console.log('7. Testing Live Message Receipts (Sent -> Delivered -> Seen)...');
  const receiptConv: Record<string, any> = {
    id: 'dm_u_p1__u_t1',
    ...toConversationDoc({
      id: 'dm_u_p1__u_t1',
      type: 'direct',
      title: 'Parent Teacher Chat',
      participantUids: ['u_p1', 'u_t1'],
      createdBy: 'u_p1',
    }),
  };
  const freshMsg: Record<string, any> = {
    id: 'm_receipt_1',
    ...toMessageDoc({
      id: 'm_receipt_1',
      conversationId: receiptConv.id,
      conversationType: 'direct',
      senderUid: 'u_p1',
      senderName: 'Parent',
      senderRole: 'parent',
      text: 'Please check homework',
      wordCount: 3,
    }),
  };
  assert.equal(freshMsg.deliveryStatus, 'sent');
  assert.deepEqual(freshMsg.deliveredToUids, ['u_p1']);
  assert.deepEqual(freshMsg.readByUids, ['u_p1']);

  const receiptSnap: Record<string, any> = {
    messengerConversations: [receiptConv],
    messengerMessages: [freshMsg],
  };

  // Recipient sync/fetch stamps Delivered
  const deliveredRes = await stampDeliveredReceipts({
    fsAuth: null,
    snap: receiptSnap,
    actor: { uid: 'u_t1', role: 'teacher' },
    messages: receiptSnap.messengerMessages,
  });
  assert.equal(deliveredRes.stampedIds.length, 1);
  assert.equal(deliveredRes.messages[0].deliveryStatus, 'delivered');
  assert.ok(deliveredRes.messages[0].deliveredToUids.includes('u_t1'));
  assert.ok(deliveredRes.messages[0].deliveredAt);

  // Opening conversation stamps Seen
  const seenRes = await markConversationMessagesSeen({
    fsAuth: null,
    snap: deliveredRes.nextSnap || receiptSnap,
    actor: { uid: 'u_t1', role: 'teacher' },
    conversationId: receiptConv.id,
  });
  const seenPatch = seenRes.seenPatches.get('m_receipt_1');
  assert.ok(seenPatch, 'Seen patch must exist for unopened incoming message');
  assert.equal(seenPatch?.deliveryStatus, 'seen');
  assert.ok((seenPatch?.readByUids as string[]).includes('u_t1'));
  assert.ok(seenPatch?.readAtByUid?.u_t1);

  // Historical backfill dryRun scan
  const backfillDry = await runHistoricalBackfill({ fsAuth: null, snap: bigSnap, dryRun: true });
  assert.equal(backfillDry.scanned.messages, 1650);
  assert.equal(backfillDry.scanned.legacyPortalMessages, 1);

  console.log('✅ All Central Messenger Document Migration verification checks passed!');
}

main().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
