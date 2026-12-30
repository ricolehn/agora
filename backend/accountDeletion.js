// Self-service account deletion (Google Play account deletion policy, GDPR art. 17).
// Deletes the login and everything personal linked to it; bookings stay in the finance ledger
// (removePeopleRecord keeps payments + name as the bookkeeping record, like an admin deletion).
const fs = require('fs');
const path = require('path');
const {
  pbFilterEquals,
  listPeopleRecords,
  removePeopleRecord,
  deleteUserRecord
} = require('./pocketbase');
const { loadSecret } = require('./instanceSecret');
const { isMine } = require('./prayers');
const { createItemStore } = require('./itemStore');

// Which person record belongs to the account (same matching as the admin deletion)
function linkedPeople(people, uid) {
  return (people || []).filter(p => p && (p.uid === uid || p.data?.uid === uid || p.personKey === uid));
}

// Duty slots of the user become open again; group assignments stay
function freedDutyUpdate(duty, uid) {
  const update = {};
  if (duty.assignedUser === uid) update.assignedUser = '';
  if (duty.requestedUser === uid) update.requestedUser = '';
  if (duty.requestedBy === uid) update.requestedBy = '';
  if (!Object.keys(update).length) return null;
  const stillTaken = duty.assignedGroup || (update.assignedUser === undefined && duty.assignedUser);
  if (!stillTaken && (update.assignedUser !== undefined || update.requestedUser !== undefined)) update.status = 'open';
  return update;
}

/** Deletes [records] one by one (a failure leaves the others); returns how many there were. */
async function removeAll(records, remove) {
  for (const record of records) await remove(record).catch(() => {});
  return records.length;
}

// Each sign-up goes in its event's write queue; a freed place moves the next one up and tells guests who moved up
async function deleteRegistrations(appConfig, uid) {
  const { withEventSeats, fillFreeSeats } = require('./eventSeats');
  const { getEventRecord } = require('./pocketbase');
  const { tellPromotedGuests } = require('./eventGuests');
  const { normalizePublicUrl } = require('./notify');
  const { stores, deleteEventRegistration } = require('./db/stores/events');
  const records = await stores.registrations.list(appConfig, pbFilterEquals('user', uid)).catch(() => []);
  for (const record of records) {
    try {
      const event = await getEventRecord(appConfig, record.event).catch(() => null);
      const promoted = await withEventSeats(record.event, async () => {
        await deleteEventRegistration(appConfig, record.id).catch(() => {});
        return event && record.status === 'registered' ? fillFreeSeats(appConfig, event) : [];
      });
      if (event) tellPromotedGuests(promoted, event, normalizePublicUrl(appConfig.publicUrl) || '');
    } catch (err) {
      console.warn('[Account] Freeing a place failed:', err.message);
    }
  }
  return records.length;
}

// Prayer requests of the account: named ones by their author, anonymous ones by their owner hash (needs the secret).
// They used to stay visible to everyone with name and text for up to three months after the account was deleted.
async function deleteOwnPrayers(appConfig, uid, dataDir) {
  let secret = null;
  try {
    if (dataDir) secret = loadSecret(dataDir, 'prayers-secret');
  } catch (err) {
    console.warn('[Account] Anonymous prayer requests cannot be matched:', err.message);
  }
  return createItemStore('prayers').removeWhere(appConfig, (prayer) => prayer.authorUid === uid || Boolean(secret && isMine(prayer, uid, secret)))
    .catch(() => 0);
}

/** Deletes the account of [uid] and its personal data. Returns a summary for logging. */
async function deleteAccountData(appConfig, uid, { profilesDir, dataDir } = {}) {
  const summary = {};

  // Mentoring: mentor profile, own chats and their messages (private conversations)
  const mentoring = require('./db/stores/mentoring');
  const profiles = await mentoring.mentors.list(appConfig, pbFilterEquals('user', uid)).catch(() => []);
  for (const profile of profiles) await mentoring.mentors.remove(appConfig, profile.id).catch(() => {});
  summary.mentorProfiles = profiles.length;
  let threads = 0;
  for (const field of ['mentor', 'mentee']) {
    const list = await mentoring.threads.list(appConfig, pbFilterEquals(field, uid)).catch(() => []);
    for (const t of list) {
      // Its messages go with it
      await mentoring.deleteThread(appConfig, t.id).catch(() => {});
      threads++;
    }
  }
  summary.mentoringThreads = threads;

  // Events: registrations go (a freed place goes to the waiting list, like a cancellation), duty slots are freed
  summary.registrations = await deleteRegistrations(appConfig, uid);
  let duties = 0;
  const dutyStore = require('./db/stores/events').stores.duties;
  for (const field of ['assignedUser', 'requestedUser', 'requestedBy']) {
    const list = await dutyStore.list(appConfig, pbFilterEquals(field, uid)).catch(() => []);
    for (const d of list) {
      const update = freedDutyUpdate(d, uid);
      if (update) {
        // Not via updateEventDuty: the duty's "updated" stays as it was
        await dutyStore.update(appConfig, d.id, update).catch(() => {});
        duties++;
      }
    }
  }
  summary.duties = duties;

  // Notifications and own finance requests
  const { listPushSubscriptionsOf, removePushSubscription, listFcmTokensOf, removeFcmToken } = require('./pocketbase');
  summary.pushSubscriptions = await removeAll(await listPushSubscriptionsOf(appConfig, uid).catch(() => []), (record) => removePushSubscription(appConfig, record.id));
  summary.fcmTokens = await removeAll(await listFcmTokensOf(appConfig, uid).catch(() => []), (record) => removeFcmToken(appConfig, record.id));
  summary.requests = await require('./pocketbase').financeStore.deleteRequestsOfUser(appConfig, uid);
  summary.prayers = await deleteOwnPrayers(appConfig, uid, dataDir);

  // Conversations with the AI assistant, with the pictures and PDFs attached to them. What a failure leaves goes with
  // the login (the database deletes along its links) and with the daily clean-up of the files
  summary.aiConversations = await require('./aiConversations').forgetPerson(appConfig, uid).catch((err) => {
    console.warn('[Account] Deleting the AI conversations failed:', err.message);
    return 0;
  });

  // Profile picture
  if (profilesDir && /^[a-zA-Z0-9_-]{1,64}$/.test(uid)) {
    await fs.promises.unlink(path.join(profilesDir, `${uid}.jpg`)).catch(() => {});
  }

  // Person record (keeps bookings, clears the rest) and finally the login itself
  const people = linkedPeople(await listPeopleRecords(appConfig).catch(() => []), uid);
  for (const p of people) await removePeopleRecord(appConfig, p.personKey).catch(() => {});
  summary.people = people.length;
  await deleteUserRecord(appConfig, uid).catch(err => {
    if (err?.status !== 404) throw err;
  });
  return summary;
}

module.exports = { deleteAccountData, linkedPeople, freedDutyUpdate };
