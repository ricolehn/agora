// Appointments and events in the browser: creating both kinds, the search, registering up to the capacity and the
// waiting list, the participants, editing, the duty plan (a request and its answer; the entry's card with a place in
// the order, a song in another key, a note, taking someone off and deleting), the public link with a guest's
// registration, deleting, a save the server refuses, and events that failed to load.
const { describe, test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { skipReason, startApp, until } = require('./harness');

/** A day [days] from today as YYYY-MM-DD (the events stay upcoming whenever the tests run). */
const inDays = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

/** Opens the editor through the add button: managers pick [kind] from its menu, everyone else gets an event. */
async function newEvent(session, kind) {
  await session.go('/events');
  await session.page.locator('#desktop-fab').click();
  if (kind) await session.page.locator('#fabMenu').getByRole('button', { name: new RegExp(kind) }).click();
  await session.page.locator('#detail-edit-title').waitFor();
}
async function publish(session, { title, date, time = '18:00', registration, places }) {
  const { page } = session;
  await page.locator('#detail-edit-title').fill(title);
  await page.locator('#detail-edit-date').fill(date);
  await page.locator('#detail-edit-start-time').fill(time);
  if (registration) await page.locator('label[for="detail-edit-requires-reg"]').click();
  if (places) await page.locator('#detail-edit-max-participants').fill(String(places));
  await page.getByRole('button', { name: 'Publish' }).last().click();
  await session.toast('Published successfully!');
  // The new event opens
  await page.locator('#detail-modal-title').getByText(title).waitFor();
}
/** Opens [title] from the list of [tab] ('Appointments' or 'Events'). */
async function openEvent(session, title, tab = 'Events') {
  await session.go('/events');
  await session.page.getByRole('tab', { name: tab }).click();
  await session.page.locator('main').getByText(title, { exact: true }).filter({ visible: true }).first().click();
  await session.page.locator('#detail-modal-title').getByText(title).waitFor();
}
const page$ = session => session.page.locator('#event-detail-modal');

describe('events (browser)', { skip: skipReason || false }, () => {
  let app;
  before(async () => {
    app = await startApp();
  });
  after(() => app?.close());
  afterEach(() => app.endTest());

  test('a manager publishes an appointment and an event with registration; members find them, the search too', async () => {
    const owner = await app.signIn('owner');
    await newEvent(owner, 'New Appointment');
    await publish(owner, { title: 'Elders meeting', date: inDays(10) });
    await newEvent(owner, 'New Event');
    await publish(owner, { title: 'Summer party', date: inDays(20), registration: true, places: 2 });

    const max = await app.signIn('max');
    await max.go('/events');
    await max.page.getByRole('tab', { name: 'Appointments' }).click();
    await max.page.locator('main').getByText('Elders meeting').filter({ visible: true }).first().waitFor();
    await max.page.getByRole('tab', { name: 'Events' }).click();
    await max.page.locator('main').getByText('Summer party').filter({ visible: true }).first().waitFor();
    await max.page.locator('#events-search-input').fill('nothing like this');
    await until(async () => (await max.page.locator('main').getByText('Summer party').filter({ visible: true }).count()) === 0, 'the search to hide the event');
    await max.page.getByRole('button', { name: 'Clear search' }).click();
    await max.page.locator('main').getByText('Summer party').filter({ visible: true }).first().waitFor();
  });

  test('registering up to the capacity, then the waiting list; a free place moves the next one up', async () => {
    const max = await app.signIn('max');
    await openEvent(max, 'Summer party');
    await page$(max).getByRole('button', { name: 'Register' }).click();
    await max.toast('Registered successfully!');
    // The bar at the foot says so
    await page$(max).getByText("You're in").waitFor();

    const mia = await app.signIn('mia');
    await openEvent(mia, 'Summer party');
    await page$(mia).getByRole('button', { name: 'Register' }).click();
    await mia.toast('Registered successfully!');

    const theo = await app.signIn('treasurer');
    await openEvent(theo, 'Summer party');
    await page$(theo).getByRole('button', { name: 'Waiting list' }).click();
    await theo.toast('Added to the waiting list');
    await page$(theo).getByRole('button', { name: 'Leave' }).waitFor();

    await page$(max).getByRole('button', { name: 'Unregister' }).click();
    await max.toast('Unregistered');
    await openEvent(theo, 'Summer party');
    await page$(theo).getByText("You're in").waitFor();
  });

  test('the manager sees the participants and removes one', async () => {
    const owner = await app.signIn('owner');
    await openEvent(owner, 'Summer party');
    // The participants are folded away under their summary
    await page$(owner).locator('summary', { hasText: 'Participants' }).click();
    await page$(owner).getByText('Mia Test').filter({ visible: true }).first().waitFor();
    await page$(owner).locator('button[aria-label="Remove"]').first().click();
    await owner.toast('Participant removed');
  });

  test('an edit shows for everyone', async () => {
    const owner = await app.signIn('owner');
    await openEvent(owner, 'Summer party');
    await page$(owner).getByRole('button', { name: 'Edit' }).click();
    await owner.page.locator('#detail-edit-title').fill('Summer party in the garden');
    await owner.page.getByRole('button', { name: 'Save' }).last().click();
    await owner.toast('Updated successfully!');
    const max = await app.signIn('max');
    await openEvent(max, 'Summer party in the garden');
  });

  test('the duty plan: the manager asks a member, who accepts on the start page', async () => {
    const owner = await app.signIn('owner');
    await openEvent(owner, 'Summer party in the garden');
    await page$(owner).getByRole('tab', { name: 'Plan' }).click();
    await owner.page.locator('#detail-btn-add-duty').click();
    const card = owner.page.locator('#plan-entry-modal');
    await card.locator('#plan-entry-name').fill('Coffee');
    // Who unfolds in the card: a member picked there is asked once the entry is added
    await card.locator('#plan-row-who-toggle').click();
    await card.locator('#plan-who-search').fill('Mia');
    await card.getByRole('checkbox', { name: 'Mia Test' }).click();
    await card.locator('#plan-row-who').getByText('When added: one request').waitFor();
    await card.getByRole('button', { name: 'Add & ask', exact: true }).click();
    await owner.toast('“Coffee” is under “During the event” · Request sent');

    const mia = await app.signIn('mia');
    await mia.go('/');
    const request = mia.page.getByText('Open duty requests for you (1)');
    await request.waitFor({ timeout: 15000 });
    await mia.page.getByRole('button', { name: /Accept/ }).first().click();
    await mia.toast('Duty accepted! You are now assigned to this event.');
  });

  test('the plan card: an item goes into a gap of the order; a note on a "who" given as text adds no task', async () => {
    const { http } = app;
    const created = await http.ok(http.call('owner', 'POST', '/api/events', { title: 'Advent evening', date: inDays(12), startTime: '18:00' }));
    const eventId = created.event?.id || created.id;
    await http.ok(http.call('owner', 'PUT', `/api/events/${eventId}/program`, {
      items: [{ title: 'Arrival & punch', minutes: 30 }, { title: 'Devotion', minutes: 15, who: 'Daniel Krüger' }]
    }));
    const owner = await app.signIn('owner');
    await openEvent(owner, 'Advent evening');
    await page$(owner).getByRole('tab', { name: 'Plan' }).click();
    await owner.page.locator('#detail-btn-add-duty').click();
    const card = owner.page.locator('#plan-entry-modal');
    await card.locator('#plan-entry-name').fill('Welcome');
    await card.locator('#plan-row-when-toggle').click();
    await card.getByRole('radio', { name: 'In the order' }).click();
    // Between the two items, for 15 minutes: the card says what that does to the rest
    await card.getByRole('button', { name: 'Put it here, 18:30' }).click();
    await card.locator('#plan-entry-minutes').getByRole('button', { name: '15 min' }).click();
    await card.locator('#plan-entry-slot-info').getByText('18:30 – 18:45 · everything after moves back 15 min, ends at 19:00').waitFor();
    await card.locator('#plan-row-when').getByText('after “Arrival & punch” · 15 min').waitFor();
    await card.getByRole('button', { name: 'Add', exact: true }).click();
    await owner.toast('“Welcome” is in the order of service');
    const program = async () => (await http.ok(http.call('owner', 'GET', `/api/events/${eventId}/program`))).items;
    assert.deepEqual((await program()).map(item => [item.title, item.minutes]), [['Arrival & punch', 30], ['Welcome', 15], ['Devotion', 15]]);

    // The devotion names its speaker as text only: a note saved for it leaves it so, without an open task
    await page$(owner).getByRole('button', { name: /Devotion/ }).click();
    await card.locator('#plan-row-who').getByText('Text only in the order – no request').waitFor();
    await card.locator('#plan-row-note-toggle').click();
    await card.locator('#plan-entry-note').fill('Microphone 2');
    await card.locator('#plan-entry-footer').getByRole('button', { name: 'Save' }).click();
    await owner.toast('Saved');
    const devotion = (await program()).find(item => item.title === 'Devotion');
    assert.deepEqual([devotion.who, devotion.note], ['Daniel Krüger', 'Microphone 2']);
    const event = (await http.ok(http.call('owner', 'GET', '/api/events'))).find(e => e.id === eventId);
    assert.deepEqual(event.duties || [], []);
  });

  test('the plan card: a song of the songbook goes at the end of the order, in the key the band plays', async () => {
    const { http } = app;
    const song = await http.ok(http.call('owner', 'POST', '/api/songs', { title: 'Joy to the world', artist: 'Isaac Watts', key: 'D', content: 'Joy to the world, the Lord is come' }));
    const owner = await app.signIn('owner');
    await openEvent(owner, 'Advent evening');
    await page$(owner).getByRole('tab', { name: 'Plan' }).click();
    await owner.page.locator('#detail-btn-add-duty').click();
    const card = owner.page.locator('#plan-entry-modal');
    await card.getByRole('tab', { name: 'Song' }).click();
    await card.locator('#plan-song-search').fill('joy');
    await card.locator('#plan-song-list').getByRole('button', { name: /Joy to the world/ }).click();
    await card.getByText('Isaac Watts · from the songbook').waitFor();
    await card.locator('#plan-row-when').getByText('19:00 – 19:05').waitFor();
    await card.locator('#plan-row-key-toggle').click();
    await card.getByRole('button', { name: 'Key G' }).click();
    await card.locator('#plan-row-key').getByText('Original: D').waitFor();
    await card.getByRole('button', { name: 'Add', exact: true }).click();
    await owner.toast('“Joy to the world” is in the order of service');
    const eventId = (await http.ok(http.call('owner', 'GET', '/api/events'))).find(e => e.title === 'Advent evening').id;
    const last = (await http.ok(http.call('owner', 'GET', `/api/events/${eventId}/program`))).items.at(-1);
    assert.deepEqual([last.songId, last.songKey, last.minutes], [song.id, 'G', 5]);
  });

  test('the plan card: taking someone off and deleting the entry ask in its footer', async () => {
    const owner = await app.signIn('owner');
    await openEvent(owner, 'Summer party in the garden');
    await page$(owner).getByRole('tab', { name: 'Plan' }).click();
    await page$(owner).getByRole('button', { name: /Coffee/ }).click();
    const card = owner.page.locator('#plan-entry-modal');
    const footer = card.locator('#plan-entry-footer');
    await card.locator('#plan-row-who-toggle').click();
    await card.locator('.plan-person', { hasText: 'Mia Test' }).getByText('confirmed').waitFor();
    await card.getByRole('button', { name: 'Remove Mia Test' }).click();
    await footer.getByText('Remove Mia Test from “Coffee”?').waitFor();
    await footer.getByRole('button', { name: 'Remove', exact: true }).click();
    await owner.toast('Mia Test removed');
    // The task stays, open again
    await card.locator('#plan-row-who').getByText('Still open').waitFor();
    await card.getByRole('button', { name: 'Delete entry' }).click();
    // Nobody is on it any more
    await footer.getByText('Delete “Coffee”?', { exact: true }).waitFor();
    await footer.getByRole('button', { name: 'Delete', exact: true }).click();
    await owner.toast('Entry deleted');
    await card.waitFor({ state: 'hidden' });
    await until(async () => (await page$(owner).getByRole('button', { name: /Coffee/ }).count()) === 0, 'the entry gone from the plan');
  });

  test('the plan card: deleting takes only the entry that was clicked; its people stay as long as another one needs them', async () => {
    const { http } = app;
    const song = async title => (await http.ok(http.call('owner', 'POST', '/api/songs', { title, content: title }))).id;
    const songs = [await song('Lift up your heads'), await song('Daughter of Zion')];
    const created = await http.ok(http.call('owner', 'POST', '/api/events', { title: 'Carol service', date: inDays(14), startTime: '15:00' }));
    const eventId = created.event?.id || created.id;
    // Mia plays both songs and is asked for the welcome at the door - the order has an item of that name, which Max does
    for (const [roleName, who] of [['Worship', 'mia'], ['Welcome', 'mia'], ['Host', 'max']]) {
      await http.ok(http.call('owner', 'POST', `/api/events/${eventId}/duties`, { roleName, targetUserId: http.uids[who] }));
    }
    await http.ok(http.call('owner', 'PUT', `/api/events/${eventId}/program`, {
      items: [{ title: 'Welcome', minutes: 5, who: 'Host' }, { songId: songs[0], minutes: 5, who: 'Worship' }, { songId: songs[1], minutes: 5, who: 'Worship' }]
    }));
    const order = async () => (await http.ok(http.call('owner', 'GET', `/api/events/${eventId}/program`))).items.map(item => item.title || item.songId);
    const tasks = async () => (await http.ok(http.call('owner', 'GET', '/api/events'))).find(e => e.id === eventId).duties.map(duty => duty.roleName).sort();

    const owner = await app.signIn('owner');
    await openEvent(owner, 'Carol service');
    await page$(owner).getByRole('tab', { name: 'Plan' }).click();
    const card = owner.page.locator('#plan-entry-modal');
    const footer = card.locator('#plan-entry-footer');
    const remove = async (row, question, stays) => {
      // Beside the song's own link, which opens the songbook
      await row.click({ position: { x: 10, y: 10 } });
      await card.getByRole('button', { name: 'Delete entry' }).click();
      await footer.getByText(question, { exact: true }).waitFor();
      assert.deepEqual(await footer.locator('p').allTextContents(), [question, stays].filter(Boolean));
      await footer.getByRole('button', { name: 'Delete', exact: true }).click();
      await card.waitFor({ state: 'hidden' });
    };
    const row = name => page$(owner).getByRole('button', { name }).and(page$(owner).locator('div'));
    // One of two songs: the other one and Mia stay
    await remove(row(/Lift up your heads/), 'Delete “Lift up your heads”?', 'Everyone on it stays for “Daughter of Zion”.');
    assert.deepEqual([await order(), await tasks()], [['Welcome', songs[1]], ['Host', 'Welcome', 'Worship']]);
    // The task during the event goes without the item that only has its name
    await remove(row(/Welcome/).last(), 'Delete “Welcome” with everyone asked for it?');
    assert.deepEqual([await order(), await tasks()], [['Welcome', songs[1]], ['Host', 'Worship']]);
    // With the last song Mia goes too
    await remove(row(/Daughter of Zion/), 'Delete “Daughter of Zion” with everyone asked for it?');
    assert.deepEqual([await order(), await tasks()], [['Welcome'], ['Host']]);
  });

  test('the plan card: a name the plan has is joined where it is; with a place it comes in once more, and nothing moves', async () => {
    const { http } = app;
    const song = async title => (await http.ok(http.call('owner', 'POST', '/api/songs', { title, key: 'D', content: title }))).id;
    const songs = [await song('Silent night'), await song('Angels we have heard on high')];
    const created = await http.ok(http.call('owner', 'POST', '/api/events', { title: 'Christmas Eve', date: inDays(16), startTime: '17:00' }));
    const eventId = created.event?.id || created.id;
    // Mia plays both songs
    await http.ok(http.call('owner', 'POST', `/api/events/${eventId}/duties`, { roleName: 'Band', targetUserId: http.uids.mia }));
    await http.ok(http.call('owner', 'PUT', `/api/events/${eventId}/program`, {
      items: [{ songId: songs[0], minutes: 5, who: 'Band' }, { title: 'Sermon', minutes: 20 }, { songId: songs[1], minutes: 5, who: 'Band' }]
    }));
    const order = async () => (await http.ok(http.call('owner', 'GET', `/api/events/${eventId}/program`))).items.map(item => [item.title || item.songId, item.who || '', item.minutes]);
    const tasks = async () => (await http.ok(http.call('owner', 'GET', '/api/events'))).find(e => e.id === eventId).duties.map(duty => [duty.roleName, duty.requestedUserName]);
    const before = [[songs[0], 'Band', 5], ['Sermon', '', 20], [songs[1], 'Band', 5]];
    assert.deepEqual(await order(), before);

    const owner = await app.signIn('owner');
    await openEvent(owner, 'Christmas Eve');
    await page$(owner).getByRole('tab', { name: 'Plan' }).click();
    const card = owner.page.locator('#plan-entry-modal');
    const add = async name => {
      await owner.page.locator('#detail-btn-add-duty').click();
      if (name) await card.locator('#plan-entry-name').fill(name);
    };
    const line = () => card.locator('#plan-entry-clash').textContent();

    // One more for the band: Max joins both songs, which stay where they are
    await add('band');
    assert.equal(await line(), '“band” already exists – whoever you add here joins it there.');
    await card.locator('#plan-row-when').getByText('As it is in the order').waitFor();
    await card.locator('#plan-row-when').getByText('with “Silent night” and “Angels we have heard on high”').waitFor();
    await card.locator('#plan-row-who-toggle').click();
    await card.getByRole('checkbox', { name: 'Max Test' }).waitFor();
    // Mia is on it already
    assert.equal(await card.getByRole('checkbox', { name: 'Mia Test' }).count(), 0);
    await card.getByRole('checkbox', { name: 'Max Test' }).click();
    await card.getByRole('button', { name: 'Add & ask', exact: true }).click();
    await owner.toast('Added to “Band” · Request sent');
    assert.deepEqual([await order(), await tasks()], [before, [['Band', 'Mia Test'], ['Band', 'Max Test']]]);

    // With a place in the order it is one more item for the same people
    await add('Band');
    await card.locator('#plan-row-when-toggle').click();
    await card.getByRole('radio', { name: 'As it is' }).and(card.locator('[aria-checked="true"]')).waitFor();
    await card.locator('#plan-row-when').getByText('Whoever you add here helps where it already is in the order of service.').waitFor();
    await card.getByRole('radio', { name: 'In the order' }).click();
    await card.getByRole('button', { name: 'Put it here, 17:00' }).click();
    assert.equal(await line(), '“Band” is already in the order of service – adding it puts it there once more, with everyone on it.');
    await card.getByRole('button', { name: 'Add', exact: true }).click();
    await owner.toast('“Band” is in the order of service');
    assert.deepEqual([await order(), (await tasks()).length], [[['Band', 'Band', 10], ...before], 2]);

    // A song can be sung again: the name typed for a task before says nothing about it
    await add('Band');
    await card.locator('#plan-row-when').getByText('with 3 entries').waitFor();
    await card.getByRole('tab', { name: 'Song' }).click();
    await card.locator('#plan-song-list').getByRole('button', { name: /Silent night/ }).waitFor();
    assert.equal(await card.locator('#plan-entry-clash').count(), 0);
    await card.locator('#plan-song-list').getByRole('button', { name: /Silent night/ }).click();
    assert.equal(await line(), '“Silent night” is already in the order of service – adding it puts it there once more, with everyone on it.');
    await card.getByRole('button', { name: 'Add', exact: true }).click();
    await owner.toast('“Silent night” is in the order of service');
    assert.deepEqual([await order(), (await tasks()).length], [[['Band', 'Band', 10], ...before, [songs[0], 'Band', 5]], 2]);

    // Nobody added to what is there: nothing to save
    await add('Sermon');
    assert.equal(await line(), '“Sermon” already exists – whoever you add here joins it there.');
    await card.locator('#plan-row-when').getByText('As it is in the order').waitFor();
    await card.getByRole('button', { name: 'Add', exact: true }).click();
    await owner.toast('“Sermon” is in the order of service');
    assert.deepEqual([(await order()).length, (await tasks()).length], [5, 2]);
  });

  test('the plan card: what shares its task becomes one of its own for the whole event; what the order has twice only loses its place', async () => {
    const { http } = app;
    const song = async title => (await http.ok(http.call('owner', 'POST', '/api/songs', { title, key: 'D', content: title }))).id;
    const songs = [await song('O holy night'), await song('The first Noel')];
    const created = await http.ok(http.call('owner', 'POST', '/api/events', { title: 'Candlelight service', date: inDays(17), startTime: '18:00' }));
    const eventId = created.event?.id || created.id;
    // Mia plays both songs, Max speaks at the start and at the end and has the announcements
    for (const [roleName, who] of [['Worship', 'mia'], ['Host', 'max']]) {
      await http.ok(http.call('owner', 'POST', `/api/events/${eventId}/duties`, { roleName, targetUserId: http.uids[who] }));
    }
    await http.ok(http.call('owner', 'PUT', `/api/events/${eventId}/program`, {
      items: [
        { title: 'Host', minutes: 5 }, { songId: songs[0], minutes: 5, who: 'Worship' }, { songId: songs[1], minutes: 5, who: 'Worship' },
        { title: 'Announcements', minutes: 5, who: 'Host' }, { title: 'Host', minutes: 10 }
      ]
    }));
    const order = async () => (await http.ok(http.call('owner', 'GET', `/api/events/${eventId}/program`))).items.map(item => item.title || item.songId);
    const tasks = async () => (await http.ok(http.call('owner', 'GET', '/api/events'))).find(e => e.id === eventId).duties.map(duty => [duty.roleName, duty.requestedUserName || '']).sort();

    const owner = await app.signIn('owner');
    await openEvent(owner, 'Candlelight service');
    await page$(owner).getByRole('tab', { name: 'Plan' }).click();
    const card = owner.page.locator('#plan-entry-modal');
    const when = card.locator('#plan-row-when');
    /** Opens an entry and takes its place in the order: the other choice, the answer with the line under it, and what the row says. */
    const leave = async (name, choice, answer, says) => {
      // Beside the song's own link, which opens the songbook
      await page$(owner).getByRole('button', { name }).and(page$(owner).locator('div')).first().click({ position: { x: 10, y: 10 } });
      await when.locator('#plan-row-when-toggle').click();
      assert.deepEqual(await when.getByRole('radio').allTextContents(), ['In the order', choice]);
      await when.getByRole('radio', { name: choice }).click();
      assert.deepEqual((await when.locator('#plan-row-when-toggle').innerText()).split('\n').slice(1), answer);
      await when.getByText(says, { exact: true }).waitFor();
      await card.getByRole('button', { name: 'Save', exact: true }).click();
      await card.waitFor({ state: 'hidden' });
    };
    // One of two songs: it is there for the whole event by its own name, Mia stays for the other one
    await leave(/O holy night/, 'During the event', ['During the whole event', 'Everyone on it stays for “The first Noel”.'],
      'Without a place in the order, “O holy night” becomes a task for the whole event – without a time or key.');
    const roster = [['Host', 'Max Test'], ['O holy night', ''], ['Worship', 'Mia Test']];
    assert.deepEqual([await order(), await tasks()], [['Host', songs[1], 'Announcements', 'Host'], roster]);
    await page$(owner).getByText('O holy night', { exact: true }).waitFor();
    // The same for an item that is no song
    await leave(/Announcements/, 'During the event', ['During the whole event', 'Everyone on it stays for 2 other entries.'],
      'Without a place in the order, “Announcements” becomes a task for the whole event – without a set time.');
    roster.unshift(['Announcements', '']);
    assert.deepEqual([await order(), await tasks()], [['Host', songs[1], 'Host'], roster]);
    // The last song is what the band does for the whole event
    await leave(/The first Noel/, 'During the event', ['During the whole event', 'no set time'],
      'Without a place in the order, “Worship” becomes a task for the whole event – without a time or key.');
    assert.deepEqual([await order(), await tasks()], [['Host', 'Host'], roster]);
    // The same item twice: as long as the other one is in the order Max is there, and only this place goes
    await leave(/Host/, 'Without a place', ['Only elsewhere in the order', 'Everyone on it stays for “Host”.'], '“Host” stays elsewhere in the order – only this place goes.');
    assert.deepEqual([await order(), await tasks()], [['Host'], roster]);
    await leave(/Host/, 'During the event', ['During the whole event', 'no set time'], 'Shows in the duty roster under “During the event” – without a set time.');
    assert.deepEqual([await order(), await tasks()], [[], roster]);
  });

  test('the plan card: it goes as it was sent, though the plan has the change before the card is gone', async () => {
    const { http } = app;
    const created = await http.ok(http.call('owner', 'POST', '/api/events', { title: 'Evening prayer', date: inDays(18), startTime: '19:00' }));
    const eventId = created.event?.id || created.id;
    await http.ok(http.call('owner', 'PUT', `/api/events/${eventId}/program`, { items: [{ title: 'Arrival', minutes: 10 }, { title: 'Prayer', minutes: 20 }] }));
    const owner = await app.signIn('owner');
    await openEvent(owner, 'Evening prayer');
    await page$(owner).getByRole('tab', { name: 'Plan' }).click();
    const card = owner.page.locator('#plan-entry-modal');
    const closes = async button => {
      const sent = await card.evaluate(modal => {
        window.__said = [];
        new MutationObserver(() => modal.isConnected && window.__said.push(modal.innerText)).observe(document.body, { subtree: true, childList: true, characterData: true });
        return modal.innerText;
      });
      await card.getByRole('button', { name: button, exact: true }).click();
      await card.waitFor({ state: 'detached' });
      assert.deepEqual(await owner.page.evaluate(text => [...new Set(window.__said)].filter(said => said !== text), sent), [], button);
    };
    // A new item and a new task: their names are in the plan by then
    await owner.page.locator('#detail-btn-add-duty').click();
    await card.locator('#plan-entry-name').fill('Blessing');
    await card.locator('#plan-row-when-toggle').click();
    await card.getByRole('radio', { name: 'In the order' }).click();
    // Refused, the card stays and can be sent again
    owner.expectProblems(/^500 PUT \/api\/events\/[^/]+\/program$/);
    await owner.page.route('**/program', route =>
      route.request().method() === 'PUT' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Not right now' }) }) : route.fallback()
    );
    await card.getByRole('button', { name: 'Add', exact: true }).click();
    await owner.toast('Not right now');
    await owner.page.unroute('**/program');
    await closes('Add');
    await owner.page.locator('#detail-btn-add-duty').click();
    await card.locator('#plan-entry-name').fill('Candles');
    await closes('Add');
    // An item that leaves the order, and one that is deleted
    await page$(owner).getByRole('button', { name: /Prayer/ }).click();
    await card.locator('#plan-row-when-toggle').click();
    await card.getByRole('radio', { name: 'During the event' }).click();
    await closes('Save');
    await page$(owner).getByRole('button', { name: /Arrival/ }).click();
    await card.getByRole('button', { name: 'Delete entry' }).click();
    await closes('Delete');
    assert.deepEqual((await http.ok(http.call('owner', 'GET', `/api/events/${eventId}/program`))).items.map(item => item.title), ['Blessing']);
  });

  test('a public link: a visitor sees the event without an account and registers as a guest', async () => {
    const owner = await app.signIn('owner');
    await newEvent(owner, 'New Event');
    await publish(owner, { title: 'Open evening', date: inDays(25), registration: true });
    await page$(owner).getByRole('button', { name: 'Share' }).click();
    await owner.page.locator('label[for="event-share-public"]').click();
    const link = owner.page.locator('#event-share-link');
    await until(async () => (await link.inputValue()).includes('?share='), 'the public link');
    const url = new URL(await link.inputValue());

    const visitor = await app.visit();
    await visitor.go(url.pathname + url.search);
    await visitor.page.locator('#guest-event-title').getByText('Open evening').waitFor();
    await visitor.page.locator('#guest-reg-name').fill('Gina Guest');
    await visitor.page.getByLabel('E-mail address').fill('gina@example.org');
    await visitor.page.getByLabel('Age').fill('34');
    await visitor.page.getByRole('button', { name: 'Register' }).click();
    await visitor.toast('You are registered.');
    await visitor.page.getByText('Gina Guest is registered').waitFor();
  });

  test('deleting an event takes it away for everyone', async () => {
    const owner = await app.signIn('owner');
    await openEvent(owner, 'Open evening');
    await page$(owner).getByRole('button', { name: 'Delete' }).click();
    await owner.toast('Event deleted');
    const max = await app.signIn('max');
    await max.go('/events');
    await max.page.getByRole('tab', { name: 'Events' }).click();
    await max.page.locator('main').getByText('Summer party in the garden').filter({ visible: true }).first().waitFor();
    assert.equal(await max.page.locator('main').getByText('Open evening').filter({ visible: true }).count(), 0);
  });

  test('a save the server refuses shows its reason, and the editor stays open', async () => {
    const max = await app.signIn('max');
    await newEvent(max);
    max.expectProblems(/^500 POST \/api\/events$/);
    // The editor logs what went wrong
    max.expectProblems(/^console error: saveDetailEditMode error: Error: Not right now/);
    await max.page.route('**/api/events', route =>
      route.request().method() === 'POST' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Not right now' }) }) : route.fallback()
    );
    await max.page.locator('#detail-edit-title').fill('Refused');
    await max.page.locator('#detail-edit-date').fill(inDays(30));
    await max.page.getByRole('button', { name: 'Publish' }).last().click();
    await max.toast('Not right now');
    assert.equal(await max.page.locator('#detail-edit-title').inputValue(), 'Refused');
  });

  test('events that failed to load say so on the start page and the events tab; "Try again" brings them', async () => {
    const max = await app.signIn('max');
    max.expectProblems(/^500 GET \/api\/events$/);
    let refuse = true;
    await max.page.route('**/api/events', route =>
      refuse && route.request().method() === 'GET'
        ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The calendar is resting' }) })
        : route.fallback()
    );
    await max.go('/');
    const home = max.page.locator('#home-upcoming');
    await home.getByText('The calendar is resting').waitFor();
    await max.page.locator('#desktop-nav').getByRole('button', { name: 'Events' }).click();
    await max.page.locator('#events').getByText('The calendar is resting').waitFor();
    refuse = false;
    await max.page.locator('#events').getByRole('button', { name: 'Try again' }).click();
    await max.page.getByRole('tab', { name: 'Events' }).click();
    await max.page.locator('main').getByText('Summer party in the garden').filter({ visible: true }).first().waitFor();
  });
});
