// DRAGON BONE CATACOMBS over HTTP: the AI assistant's stored conversations, the pictures and PDFs attached to a question
// and the receipts it opens - the real backend with a real PocketBase and a stand-in for the AI service.
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { hasPocketBase, httpClient, setUpCommunity, startInstance, superuser } = require('./instance');
const { standInProvider, eventsOf, toolCall, toolResults } = require('./standInAi');
const { pngImage, jpegFile, gifFile, heicFile, pdfFile } = require('./pictures');

describe('AI conversations, files and receipts (HTTP)', { skip: !hasPocketBase && 'POCKETBASE_BIN not set' }, () => {
  let instance;
  let http;
  let call;
  let ok;
  let su;
  let service;
  // What the stand-in answers: set by each test
  let answer = () => [{ content: 'Ja.' }];

  before(async () => {
    instance = await startInstance('agora-ai-');
    http = httpClient(instance.base);
    ({ call, ok } = http);
    await setUpCommunity(http);
    su = await superuser(instance.root, new URL(instance.pocketbaseUrl).port);
    const group = async (name, permissions) => {
      const made = await ok(call('owner', 'POST', '/api/admin/groups', { name, permissions }));
      return made.id || made.group?.id;
    };
    const groups = { plain: await group('KI', ['access_ai']), finance: await group('KI mit Kasse', ['access_ai', 'view_finances']) };
    // kira sees the finances, karl and nele do not; mia may not use the assistant
    for (const [who, firstName, kind] of [['kira', 'Kira', 'finance'], ['karl', 'Karl', 'plain'], ['nele', 'Nele', 'plain']]) {
      const uid = await http.account(who, firstName);
      await ok(call('owner', 'PUT', `/api/admin/users/${uid}/groups`, { groups: [groups[kind]] }));
    }
    service = await standInProvider((body, index) => answer(body, index));
  });
  // Every test starts with the same service, whatever the one before it found out about it
  beforeEach(() => useService());
  after(async () => {
    service?.close();
    await instance?.close();
  });

  const useService = (settings = {}) => ok(call('owner', 'PUT', '/api/admin/ai-config', { enabled: true, provider: 'custom', baseUrl: service.baseUrl, apiKey: 'k', model: 'stand-in', effort: 'medium', ...settings }));
  const attach = (who, content, name, options = {}) => {
    const form = new FormData();
    form.append('file', new Blob([content]), name);
    return call(who, 'POST', '/api/ai/files', form, { form: true, ...options });
  };
  const send = (who, message, conversation = null, options = {}) => call(who, 'POST', '/api/ai/chat', { conversation, message }, options);
  /** Asks as [who]: { events, conversation (what the server says it stored), request (what the service got last) }. */
  async function ask(who, message, conversation = null, options = {}) {
    service.requests.length = 0;
    const res = await send(who, typeof message === 'string' ? { content: message } : message, conversation, options);
    assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 300));
    const events = eventsOf(res.body);
    return { events, conversation: events.find((event) => event.conversation)?.conversation, request: service.requests.at(-1) };
  }
  const listOf = async (who, query = '') => (await ok(call(who, 'GET', `/api/ai/conversations${query}`))).conversations;
  const folder = () => fs.readdirSync(path.join(instance.root, 'data', 'ai-files')).sort();
  const said = (request) => request.messages.slice(1).map((message) => [message.role, message.content]);
  const picture = (file, type = 'image/jpeg') => ({ type: 'image_url', image_url: { url: `data:${type};base64,${file.toString('base64')}` } });
  const words = (text) => ({ type: 'text', text });

  // --- Conversations --------------------------------------------------------------------------------------------------

  test('the status says what the chat can do; without the right to use the assistant nothing opens', async () => {
    assert.deepEqual(await ok(call('karl', 'GET', '/api/admin/ai-status')), {
      enabled: true,
      conversations: true,
      files: { images: true, pdf: true, perQuestion: 5, imageBytes: 7 * 1024 * 1024, pdfBytes: 20 * 1024 * 1024, totalBytes: 20 * 1024 * 1024 }
    });
    for (const [method, url] of [['GET', '/api/admin/ai-status'], ['GET', '/api/ai/conversations'], ['DELETE', '/api/ai/conversations'], ['GET', '/api/ai/conversations/abc'], ['DELETE', '/api/ai/conversations/abc'],
      ['GET', '/api/ai/files/abc'], ['DELETE', '/api/ai/files/abc']]) {
      assert.equal((await call('mia', method, url)).status, 403, `${method} ${url}`);
      assert.equal((await call(null, method, url)).status, 401, `${method} ${url} signed out`);
    }
    assert.equal((await attach('mia', pngImage(), 'a.png')).status, 403);
    assert.equal((await send('mia', { content: 'Hallo?' })).status, 403);
  });

  test('a question and its answer are stored together; the conversation goes on from there', async () => {
    answer = (body) => [{ reasoning: 'Kurz nachdenken.' }, { content: `Antwort ${body.messages.filter((message) => message.role === 'user').length}` }];
    const first = await ask('karl', 'Wann ist der nächste Gottesdienst?\nBitte mit Uhrzeit.');
    const { id, title, updatedAt } = first.conversation;
    assert.match(id, /^[a-z0-9]{15}$/);
    assert.equal(title, 'Wann ist der nächste Gottesdienst?');
    assert.ok(Math.abs(Date.now() - Date.parse(updatedAt)) < 60000);
    assert.deepEqual(first.events, [{ reasoning: 'Kurz nachdenken.' }, { content: 'Antwort 1' }, { conversation: { id, title, updatedAt } }, '[DONE]']);
    assert.deepEqual(said(first.request), [['user', 'Wann ist der nächste Gottesdienst?\nBitte mit Uhrzeit.']]);

    // The app only sends the new message: the server knows what was said before
    const second = await ask('karl', 'Und wo?', id);
    assert.equal(second.conversation.id, id);
    assert.equal(second.conversation.title, title);
    assert.deepEqual(said(second.request), [['user', 'Wann ist der nächste Gottesdienst?\nBitte mit Uhrzeit.'], ['assistant', 'Antwort 1'], ['user', 'Und wo?']]);

    assert.deepEqual((await listOf('karl')).map((conversation) => [conversation.id, conversation.title]), [[id, title]]);
    const stored = await ok(call('karl', 'GET', `/api/ai/conversations/${id}`));
    assert.equal(stored.title, title);
    assert.equal(stored.updatedAt, second.conversation.updatedAt);
    assert.deepEqual(stored.messages.map(({ role, content, files }) => ({ role, content, files })), [
      { role: 'user', content: 'Wann ist der nächste Gottesdienst?\nBitte mit Uhrzeit.', files: [] },
      { role: 'assistant', content: 'Antwort 1', files: [] },
      { role: 'user', content: 'Und wo?', files: [] },
      { role: 'assistant', content: 'Antwort 2', files: [] }
    ]);
    assert.ok(stored.messages.every((message) => message.id && !Number.isNaN(Date.parse(message.at))));
  });

  test('apps from before still send the whole conversation: answered as always, and nothing of it is stored', async () => {
    answer = () => [{ content: 'Hallo!' }];
    const before = await listOf('karl');
    service.requests.length = 0;
    const res = await call('karl', 'POST', '/api/ai/chat', { messages: [{ role: 'user', content: 'Hallo?' }, { role: 'assistant', content: 'Ja?' }, { role: 'user', content: 'Test' }] });
    assert.deepEqual(eventsOf(res.body), [{ content: 'Hallo!' }, '[DONE]']);
    assert.deepEqual(said(service.requests[0]), [['user', 'Hallo?'], ['assistant', 'Ja?'], ['user', 'Test']]);
    assert.deepEqual(await listOf('karl'), before);
    assert.equal((await call('karl', 'POST', '/api/ai/chat', { messages: [] })).status, 400);
  });

  test('only complete answers are stored: not an error, not an empty one, not what the model thought in its text', async () => {
    const before = await listOf('nele');
    answer = () => ({ status: 401, message: 'wrong key' });
    assert.deepEqual((await ask('nele', 'Hallo?')).events, [{ error: 'wrong key' }]);
    answer = () => [{ reasoning: 'Hm.' }];
    assert.deepEqual((await ask('nele', 'Hallo?')).events, [{ reasoning: 'Hm.' }, '[DONE]']);
    answer = () => [{ content: '<think>Was meint er' }];
    assert.equal((await ask('nele', 'Hallo?')).conversation, undefined, 'nothing but a thought');
    assert.deepEqual(await listOf('nele'), before);
    answer = () => [{ content: '<think>Kurz überlegen.</think>\n\nHallo!' }];
    const { conversation } = await ask('nele', 'Hallo?');
    assert.equal((await ok(call('nele', 'GET', `/api/ai/conversations/${conversation.id}`))).messages[1].content, 'Hallo!');
    await ok(call('nele', 'DELETE', `/api/ai/conversations/${conversation.id}`));
  });

  test('whoever leaves before the answer is complete stores nothing; the service is no longer asked', async () => {
    let release;
    answer = () => new Promise((resolve) => { release = () => resolve([{ content: 'Zu spät.' }]); });
    service.requests.length = 0;
    const controller = new AbortController();
    const asking = fetch(`${instance.base}/api/ai/chat`, {
      method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${http.tokens.nele}` }, body: JSON.stringify({ message: { content: 'Bist du da?' } })
    }).then((res) => res.text()).catch(() => 'left');
    while (!service.requests.length) await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    assert.equal(await asking, 'left');
    release();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(await listOf('nele'), []);
  });

  test('what cannot be asked is said at once, in the language of the app', async () => {
    const problem = async (message, conversation = null, lang = 'en') => {
      const res = await send('karl', message, conversation, { lang });
      return [res.status, res.body.error];
    };
    assert.deepEqual(await problem({ content: '  \n ' }), [400, 'Please write a message or attach a file.']);
    assert.deepEqual(await problem('Hallo?'), [400, 'Please write a message or attach a file.']);
    assert.deepEqual(await problem({ content: 'x'.repeat(12001) }), [400, 'The message is too long (at most 12,000 characters).']);
    assert.deepEqual(await problem({ content: 'Hallo?' }, 'abcdefghijklmno'), [404, 'This conversation does not exist any more.']);
    assert.deepEqual(await problem({ content: 'Hallo?' }, 'abcdefghijklmno', 'de'), [404, 'Diese Unterhaltung gibt es nicht mehr.']);
    assert.deepEqual(await problem({ content: 'Hallo?', files: ['abcdefghijklmno'] }), [400, 'An attached file is no longer there. Please attach it again.']);
    assert.deepEqual(await problem({ content: 'Hallo?', files: ['a', 'b', 'c', 'd', 'e', 'f'] }), [400, 'At most 5 files can be attached to one message.']);
    assert.equal((await call('karl', 'GET', '/api/ai/conversations?before=yesterday')).status, 400);
  });

  test('a conversation is only ever its person\'s: nobody else opens, continues or deletes it, not even the owner', async () => {
    answer = () => [{ content: 'Ja.' }];
    const { conversation } = await ask('karl', 'Ganz privat');
    const uid = http.uids.owner;
    const groups = (await ok(call('owner', 'GET', '/api/admin/groups')));
    const plain = (Array.isArray(groups) ? groups : groups.groups).find((group) => group.name === 'KI');
    const own = (await ok(call('owner', 'GET', '/api/auth/me'))).user.groups.map((group) => group.id || group);
    await ok(call('owner', 'PUT', `/api/admin/users/${uid}/groups`, { groups: [...own, plain.id] }));
    for (const who of ['nele', 'kira', 'owner']) {
      assert.equal((await call(who, 'GET', `/api/ai/conversations/${conversation.id}`)).status, 404, who);
      assert.equal((await send(who, { content: 'Und?' }, conversation.id)).status, 404, who);
      assert.equal((await call(who, 'DELETE', `/api/ai/conversations/${conversation.id}`)).status, 404, who);
      assert.ok(!(await listOf(who)).some((other) => other.id === conversation.id), who);
      assert.equal((await ok(call(who, 'DELETE', '/api/ai/conversations'))).deleted, 0, who);
    }
    assert.equal((await ok(call('karl', 'GET', `/api/ai/conversations/${conversation.id}`))).messages.length, 2);
  });

  test('two questions at once in one conversation both find their place', async () => {
    answer = (body) => [{ content: `Antwort auf ${body.messages.at(-1).content}` }];
    const { conversation } = await ask('karl', 'Anfang');
    await Promise.all(['A', 'B', 'C'].map((text) => send('karl', { content: text }, conversation.id)));
    const { messages } = await ok(call('karl', 'GET', `/api/ai/conversations/${conversation.id}`));
    assert.equal(messages.length, 8);
    for (let index = 0; index < 8; index += 2) assert.equal(messages[index + 1].content, `Antwort auf ${messages[index].content}`);
    const positions = (await su.list('ai_messages', `conversation = "${conversation.id}"`)).map((row) => row.position).sort();
    assert.deepEqual(positions, [1, 2, 3, 4, 5, 6, 7, 8]);
  });

  test('a conversation that is deleted while the AI answers stays deleted', async () => {
    answer = () => [{ content: 'Ja.' }];
    const { conversation } = await ask('karl', 'Gleich weg');
    let release;
    answer = () => new Promise((resolve) => { release = () => resolve([{ content: 'Noch eine Antwort.' }]); });
    service.requests.length = 0;
    const asking = send('karl', { content: 'Noch da?' }, conversation.id);
    while (!service.requests.length) await new Promise((resolve) => setTimeout(resolve, 20));
    await ok(call('karl', 'DELETE', `/api/ai/conversations/${conversation.id}`));
    release();
    assert.deepEqual(eventsOf((await asking).body), [{ content: 'Noch eine Antwort.' }, '[DONE]']);
    assert.ok(!(await listOf('karl')).some((other) => other.id === conversation.id));
    assert.equal((await su.list('ai_messages', `conversation = "${conversation.id}"`)).length, 0);
  });

  test('the list: newest first, page by page; one or all can be deleted', async () => {
    answer = () => [{ content: 'Ja.' }];
    await ok(call('karl', 'DELETE', '/api/ai/conversations'));
    const made = [];
    for (const text of ['Eins', 'Zwei', 'Drei', 'Vier']) made.push((await ask('karl', text)).conversation);
    // An answer brings a conversation to the top
    await ask('karl', 'Weiter', made[1].id);
    assert.deepEqual((await listOf('karl')).map((conversation) => conversation.title), ['Zwei', 'Vier', 'Drei', 'Eins']);
    const page = await ok(call('karl', 'GET', '/api/ai/conversations?limit=3'));
    assert.equal(page.more, true);
    assert.deepEqual(page.conversations.map((conversation) => conversation.title), ['Zwei', 'Vier', 'Drei']);
    const rest = await ok(call('karl', 'GET', `/api/ai/conversations?limit=3&before=${encodeURIComponent(page.conversations[2].updatedAt)}`));
    assert.deepEqual([rest.more, rest.conversations.map((conversation) => conversation.title)], [false, ['Eins']]);
    await ok(call('karl', 'DELETE', `/api/ai/conversations/${made[0].id}`));
    assert.equal((await call('karl', 'DELETE', `/api/ai/conversations/${made[0].id}`)).status, 404);
    assert.deepEqual(await ok(call('karl', 'DELETE', '/api/ai/conversations')), { success: true, deleted: 3 });
    assert.deepEqual(await listOf('karl'), []);
  });

  test('a title is one short line, cut at a word', async () => {
    answer = () => [{ content: 'Ja.' }];
    const { conversation } = await ask('karl', '\n\n  Wie viele Menschen haben sich in den letzten drei Jahren zu unserem Sommerfest angemeldet?');
    assert.equal(conversation.title, 'Wie viele Menschen haben sich in den letzten drei Jahren zu…');
    const { conversation: glued } = await ask('karl', `https://example.org/${'x'.repeat(100)}`);
    assert.ok(glued.title.length <= 60 && glued.title.endsWith('…'), glued.title);
  });

  // --- Files --------------------------------------------------------------------------------------------------------------

  test('attached files: pictures and PDFs by their content, kept for the one who attached them', async () => {
    const before = folder();
    const jpeg = jpegFile(1200, 1600, 5000);
    const file = await ok(attach('karl', jpeg, 'Beleg für Blumen (März).JPG'));
    assert.deepEqual({ ...file, id: '' }, { id: '', name: 'Beleg für Blumen (März).JPG', type: 'image/jpeg', size: jpeg.length });
    const opened = await call('karl', 'GET', `/api/ai/files/${file.id}`);
    assert.ok(opened.buffer.equals(jpeg));
    assert.equal(opened.headers.get('content-type'), 'image/jpeg');
    assert.match(opened.headers.get('content-security-policy'), /default-src 'none'; sandbox/);
    assert.match(opened.headers.get('content-disposition'), /^inline; filename\*=UTF-8''Beleg%20f%C3%BCr%20Blumen%20%28M%C3%A4rz%29\.JPG$/);
    assert.match(opened.headers.get('cache-control'), /private/);
    for (const who of ['nele', 'kira']) {
      assert.equal((await call(who, 'GET', `/api/ai/files/${file.id}`)).status, 404, who);
      assert.equal((await call(who, 'DELETE', `/api/ai/files/${file.id}`)).status, 404, who);
      assert.equal((await send(who, { content: 'Was ist das?', files: [file.id] })).status, 400, who);
    }
    // What it is comes from its content, not from its name
    const pdf = await ok(attach('karl', pdfFile(), 'rechnung.jpg'));
    assert.equal(pdf.type, 'application/pdf');
    assert.equal(folder().length, before.length + 2);
    // Taken back before it was sent
    for (const { id } of [file, pdf]) assert.deepEqual(await ok(call('karl', 'DELETE', `/api/ai/files/${id}`)), { success: true });
    assert.equal((await call('karl', 'GET', `/api/ai/files/${file.id}`)).status, 404);
    assert.deepEqual(folder(), before);
  });

  test('what the assistant cannot read is refused when it is attached, and nothing stays behind', async () => {
    const before = folder();
    const refused = async (content, name, options) => {
      const res = await attach('karl', content, name, options);
      return [res.status, res.body.error];
    };
    const kinds = 'Only pictures (JPG, PNG, WebP) and PDF files can be attached.';
    assert.deepEqual(await refused(Buffer.from('Hallo'), 'beleg.jpg'), [400, kinds]);
    assert.deepEqual(await refused(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'), 'bild.png'), [400, kinds]);
    assert.deepEqual(await refused(heicFile(), 'IMG_1.heic'), [400, kinds]);
    assert.deepEqual(await refused(gifFile(), 'bild.gif', { lang: 'de' }), [400, 'Es können nur Bilder (JPG, PNG, WebP) und PDF-Dateien angehängt werden.']);
    assert.deepEqual(await refused(jpegFile(1200, 1600, 7 * 1024 * 1024 + 1), 'gross.jpg'), [400, 'The picture is too large (at most 7 MB).']);
    assert.deepEqual(await refused(jpegFile(9000, 100), 'breit.jpg'), [400, 'The picture is too large (at most 8000 pixels per side).']);
    assert.deepEqual(await refused(pdfFile('x', 20 * 1024 * 1024 + 1000), 'gross.pdf'), [400, 'The file is too large (at most 20 MB).']);
    assert.deepEqual(folder(), before);
    await useService({ enabled: false });
    assert.equal((await attach('karl', pngImage(), 'a.png')).status, 403);
  });

  test('a question with a picture: the service sees it, the next question brings it along, the conversation keeps it', async () => {
    answer = () => [{ content: 'Blumen für 45,50 €.' }];
    const jpeg = jpegFile(800, 600, 3000);
    const file = await ok(attach('karl', jpeg, 'beleg.jpg'));
    const first = await ask('karl', { content: 'Was steht darauf?', files: [file.id] });
    assert.deepEqual(said(first.request), [['user', [words('Attached: beleg.jpg'), picture(jpeg), words('Was steht darauf?')]]]);
    // Someone without the finances may still talk about the amount on their own picture
    assert.match(first.request.messages[0].content, /What the person attached is their own/);
    const second = await ask('karl', 'Und wann war das?', first.conversation.id);
    assert.deepEqual(said(second.request)[0], ['user', [words('Attached: beleg.jpg'), picture(jpeg), words('Was steht darauf?')]]);
    const stored = await ok(call('karl', 'GET', `/api/ai/conversations/${first.conversation.id}`));
    assert.deepEqual(stored.messages[0].files, [file]);
    assert.ok((await call('karl', 'GET', `/api/ai/files/${file.id}`)).buffer.equals(jpeg));
    // Sent is sent: it stays with its question and goes with the conversation
    assert.equal((await call('karl', 'DELETE', `/api/ai/files/${file.id}`)).status, 409);
    assert.equal((await send('karl', { content: 'Noch einmal', files: [file.id] })).status, 400);
    const before = folder();
    await ok(call('karl', 'DELETE', `/api/ai/conversations/${first.conversation.id}`));
    assert.equal(folder().length, before.length - 1);
    assert.equal((await call('karl', 'GET', `/api/ai/files/${file.id}`)).status, 404);
    assert.equal((await su.list('ai_files', `id = "${file.id}"`)).length, 0);
  });

  test('a picture alone is a question too; a conversation that begins with a PDF is called like it', async () => {
    answer = () => [{ content: 'Ein Bild.' }];
    const image = await ok(attach('karl', pngImage(), 'foto.png'));
    const alone = await ask('karl', { content: '', files: [image.id] });
    assert.deepEqual(said(alone.request), [['user', [words('Attached: foto.png'), picture(pngImage(), 'image/png')]]]);
    assert.equal(alone.conversation.title, '');
    const pdf = await ok(attach('karl', pdfFile(), 'Rechnung Mai.pdf'));
    const other = await ok(attach('karl', pngImage(), 'foto.png'));
    const several = await ask('karl', { content: '', files: [other.id, pdf.id] });
    assert.equal(several.conversation.title, 'Rechnung Mai.pdf');
    // Several files are numbered: phones call every photo the same
    assert.deepEqual(said(several.request)[0][1].filter((block) => block.type === 'text'), [words('Attached file 1 of 2: foto.png'), words('Attached file 2 of 2: Rechnung Mai.pdf')]);
    assert.equal(said(several.request)[0][1][3].file.filename, 'Rechnung Mai.pdf');
    // They keep the order of the question, whichever was on the server first: "the first picture" stays the first one
    const stored = await ok(call('karl', 'GET', `/api/ai/conversations/${several.conversation.id}`));
    assert.deepEqual(stored.messages[0].files.map(({ id }) => id), [other.id, pdf.id]);
    const next = await ask('karl', 'Und der erste?', several.conversation.id);
    assert.deepEqual(said(next.request)[0], said(several.request)[0]);
  });

  test('of many earlier files the newest ten go along again, the others are named', async () => {
    answer = () => [{ content: 'Ja.' }];
    let conversation = null;
    for (const round of [1, 2, 3]) {
      const files = [];
      for (let index = 1; index <= (round === 3 ? 3 : 5); index += 1) files.push((await ok(attach('karl', jpegFile(100 * round, 10 * index), `r${round}-${index}.jpg`))).id);
      conversation = (await ask('karl', { content: `Runde ${round}`, files }, conversation)).conversation.id;
    }
    const { request } = await ask('karl', 'Und jetzt?', conversation);
    const [first, , second, , third, , last] = said(request).map(([, content]) => content);
    const shown = (content) => content.filter((block) => block.type === 'image_url').length;
    assert.deepEqual([shown(first), shown(second), shown(third), last], [2, 5, 3, 'Und jetzt?']);
    assert.match(first.at(-1).text, /^\[Attached earlier, not shown again: r1-3\.jpg, r1-4\.jpg, r1-5\.jpg\]\nRunde 1$/);
    await ok(call('karl', 'DELETE', `/api/ai/conversations/${conversation}`));
  });

  test('a service whose model reads no pictures: said once by the service, from then on before anything is sent', async () => {
    const image = async () => (await ok(attach('karl', pngImage(), 'foto.png'))).id;
    answer = () => [{ content: 'Ja.' }];
    const { conversation } = await ask('karl', { content: 'Was ist das?', files: [await image()] });
    const hasPicture = (body) => JSON.stringify(body.messages).includes('image_url');
    answer = (body) => (hasPicture(body) ? { status: 400, message: 'This model does not support image input.' } : [{ content: 'Nur Text.' }]);
    // A picture of an earlier question is only named then, and the question gets its answer
    const text = await ask('karl', 'Und jetzt ohne Bild?', conversation.id);
    assert.equal(service.requests.length, 2);
    assert.deepEqual(text.events.filter((event) => event.content), [{ content: 'Nur Text.' }]);
    assert.match(JSON.stringify(said(text.request)[0]), /not shown: this AI model does not read pictures/);
    assert.deepEqual((await ok(call('karl', 'GET', '/api/admin/ai-status'))).files.images, false);
    const known = await send('karl', { content: 'Und das?', files: [await image()] }, null, { lang: 'de' });
    assert.deepEqual([known.status, known.body.error], [400, 'Das in den Einstellungen gewählte KI-Modell kann keine Bilder lesen.']);
    // Saving the settings asks the service again: now it is the question's own picture
    await useService();
    assert.equal((await ok(call('karl', 'GET', '/api/admin/ai-status'))).files.images, true);
    const refused = await ask('karl', { content: 'Und das?', files: [await image()] }, null, { lang: 'de' });
    assert.deepEqual(refused.events, [{ error: 'Das in den Einstellungen gewählte KI-Modell kann keine Bilder lesen.' }]);
    assert.equal((await ok(call('karl', 'GET', '/api/admin/ai-status'))).files.images, false);
    // PDFs are another matter
    assert.equal((await ok(call('karl', 'GET', '/api/admin/ai-status'))).files.pdf, true);
  });

  test('a picture the service could not read: nothing is remembered, an earlier one never blocks a question', async () => {
    answer = () => [{ content: 'Ja.' }];
    const old = (await ok(attach('karl', jpegFile(10, 10), 'alt.jpg'))).id;
    const { conversation } = await ask('karl', { content: 'Was ist das?', files: [old] });
    const neu = pngImage(20, 20);
    answer = (body) => (JSON.stringify(body.messages).includes(jpegFile(10, 10).toString('base64')) ? { status: 400, message: 'Could not process image' } : [{ content: 'Das neue Bild.' }]);
    const file = (await ok(attach('karl', neu, 'neu.png'))).id;
    const { events, request } = await ask('karl', { content: 'Und das?', files: [file] }, conversation.id);
    assert.deepEqual(events.filter((event) => event.content), [{ content: 'Das neue Bild.' }]);
    assert.match(JSON.stringify(said(request)[0]), /alt\.jpg \(not shown: the AI service could not read it\)/);
    answer = () => ({ status: 400, message: 'Could not process image' });
    const bad = (await ok(attach('karl', neu, 'neu.png'))).id;
    assert.deepEqual((await ask('karl', { content: 'Und das?', files: [bad] })).events, [{ error: 'The AI service could not read the picture. Please try another one.' }]);
    assert.equal((await ok(call('karl', 'GET', '/api/admin/ai-status'))).files.images, true);
    // It was not answered: the picture can still be sent again, or taken back
    assert.equal((await call('karl', 'DELETE', `/api/ai/files/${bad}`)).status, 200);
  });

  // --- Receipts -------------------------------------------------------------------------------------------------------------

  const receipts = {};
  const uploadReceipt = async (content, name, type) => {
    const form = new FormData();
    form.append('receipt', new Blob([content], { type }), name);
    return (await ok(call('treasurer', 'POST', '/api/upload', form, { form: true }))).filename;
  };
  async function bookReceipts() {
    receipts.flowers = await uploadReceipt(jpegFile(900, 1600, 4000), 'blumen.jpg', 'image/jpeg');
    receipts.invoice = await uploadReceipt(pdfFile('Miete'), 'miete.pdf', 'application/pdf');
    receipts.heic = await uploadReceipt(heicFile(), 'foto.heic', 'image/heic');
    receipts.asked = await uploadReceipt(pngImage(30, 30), 'kerzen.png', 'image/png');
    await ok(call('treasurer', 'PUT', '/api/db', {
      path: 'expenses',
      value: [
        { id: 1796000000001, amount: 45.5, description: 'Blumen Ostern', issuer: 'Theo', date: '2026-04-04', receipt: receipts.flowers },
        { id: 1796000000002, amount: 300, description: 'Saalmiete', issuer: 'Theo', date: '2026-03-01', receipt: JSON.stringify([receipts.invoice, receipts.heic]) },
        { id: 1796000000003, amount: 7.2, description: 'Porto', issuer: 'Theo', date: '2026-05-01' },
        { id: 1796000000004, amount: 12, description: 'Verloren', issuer: 'Theo', date: '2025-01-01', receipt: 'nicht-mehr-da.jpg' }
      ]
    }));
    await ok(call('max', 'PUT', '/api/db', {
      path: 'requests/1796000000009',
      value: { id: '1796000000009', type: 'expense', userId: http.uids.max, personId: http.uids.max, personName: 'Max Test', status: 'pending', timestamp: Date.parse('2026-05-02T10:00:00Z'), data: { amount: 19.99, date: '2026-05-02', description: 'Kerzen', receipt: receipts.asked } }
    }));
  }
  /** The stand-in looks up [args] with [name] once and then answers; returns the result it got and the files with it. */
  async function lookUp(who, name, args) {
    answer = (body) => (body.messages.some((message) => message.role === 'tool') ? [{ content: 'Fertig.' }] : toolCall(0, name, { step: 'Ich sehe nach', ...args }));
    const { events, request } = await ask(who, 'Sieh nach');
    const files = request.messages.findLast((message) => message.role === 'user').content;
    return { events, result: toolResults(request)[0], files: Array.isArray(files) ? files : [] };
  }
  const short = (name) => name.slice(0, 8);

  test('receipts: the assistant opens those of the books, for whoever sees the finances', async () => {
    await bookReceipts();
    const { events, result, files } = await lookUp('kira', 'receipts', { kind: 'expenses', search: ['Blumen'] });
    assert.deepEqual(result, {
      total: { receipts: 1, attached: 1 },
      columns: ['receipt', 'kind', 'date', 'eur', 'who', 'description', 'file'],
      order: 'newest first',
      rows: [[short(receipts.flowers), 'expense', '2026-04-04', 45.5, 'Theo', 'Blumen Ostern', 'attached']]
    });
    assert.deepEqual(files, [words('The files these lookups opened:'), words(`Receipt ${short(receipts.flowers)}`), picture(jpegFile(900, 1600, 4000))]);
    assert.deepEqual(events.filter((event) => event.lookup || event.lookupDone), [
      { lookup: { id: 1, tool: 'receipts', step: 'Ich sehe nach', about: 'Blumen' } },
      { lookupDone: { id: 1, count: 1, unit: 'receipts' } }
    ]);
  });

  test('receipts: all of them newest first, also those of requests - what cannot be read says why', async () => {
    const { result, files, events } = await lookUp('kira', 'receipts', {});
    assert.deepEqual(result.total, { receipts: 5, attached: 3 });
    assert.deepEqual(result.rows.map((row) => [row[0], row[1], row[6]]), [
      [short(receipts.asked), 'expense request (pending)', 'attached'],
      [short(receipts.flowers), 'expense', 'attached'],
      [short(receipts.invoice), 'expense', 'attached'],
      [short(receipts.heic), 'expense', 'not attached: this AI service cannot read this kind of file'],
      ['nicht-mehr-da.jpg', 'expense', 'not attached: the file is no longer there']
    ]);
    assert.deepEqual(files.filter((block) => block.type !== 'text').map((block) => block.type), ['image_url', 'image_url', 'file']);
    assert.deepEqual(events.find((event) => event.lookupDone).lookupDone, { id: 1, count: 3, unit: 'receipts', cut: true });
  });

  test('receipts: by name, as the money lookup names them; an unknown name is said', async () => {
    const money = await lookUp('kira', 'money', { kind: 'expenses' });
    assert.deepEqual(money.result.columns, ['date', 'eur', 'issuer', 'description', 'receipts']);
    assert.deepEqual(money.result.rows.map((row) => row[4]), ['', short(receipts.flowers), `${short(receipts.invoice)}, ${short(receipts.heic)}`, 'nicht-mehr-da.jpg']);
    assert.deepEqual((await lookUp('kira', 'money', { kind: 'expenses', receipt: 'without' })).result, {
      kind: 'expenses', total: { entries: 1, eur: 7.2 }, columns: ['date', 'eur', 'issuer', 'description'], order: 'newest first', rows: [['2026-05-01', 7.2, 'Theo', 'Porto']]
    });
    const named = await lookUp('kira', 'receipts', { files: [`Receipt ${short(receipts.invoice)}`, 'ffffffff'], kind: 'payments', from: '2030' });
    assert.deepEqual(named.result.rows.map((row) => row[0]), [short(receipts.invoice)]);
    assert.deepEqual(named.result.notFound, ['ffffffff']);
    assert.equal(named.files.at(-1).file.filename, receipts.invoice);
  });

  test('receipts: a question opens only as many as its effort level allows, and none twice', async () => {
    // Four on medium: two lookups of the same receipts, then more than fit
    const names = [];
    for (let index = 0; index < 5; index += 1) names.push(await uploadReceipt(jpegFile(50, 50 + index), `b${index}.jpg`, 'image/jpeg'));
    const expenses = Object.values(await ok(call('treasurer', 'GET', '/api/db?path=expenses')));
    await ok(call('treasurer', 'PUT', '/api/db', { path: 'expenses', value: [...expenses, ...names.map((receipt, index) => ({ id: 1796000001000 + index, amount: 1 + index, description: `Kaffee ${index}`, issuer: 'Theo', date: `2024-02-0${index + 1}`, receipt }))] }));
    answer = (body) => {
      const done = toolResults(body).length;
      if (done === 0) return toolCall(0, 'receipts', { step: 'a', search: ['Kaffee 4', 'Kaffee 3'] });
      if (done === 1) return toolCall(0, 'receipts', { step: 'b', search: ['Kaffee'] });
      return [{ content: 'Fertig.' }];
    };
    const { request, events } = await ask('kira', 'Was kostet der Kaffee?');
    const [first, second] = toolResults(request);
    assert.deepEqual(first.rows.map((row) => row[6]), ['attached', 'attached']);
    assert.deepEqual(second.rows.map((row) => row[6]), ['attached to an earlier lookup', 'attached to an earlier lookup', 'attached', 'attached', 'not attached: no more files fit into this question']);
    assert.equal(JSON.stringify(request.messages).split('image_url":{').length - 1, 4);
    assert.deepEqual(events.filter((event) => event.lookupDone).map((event) => event.lookupDone.count), [2, 4]);
    // Low: no lookups at all, as before
    await useService({ effort: 'low' });
    answer = () => [{ content: 'Ja.' }];
    assert.ok(!('tools' in (await ask('kira', 'Hallo?')).request));
  });

  test('receipts: never without the right to see the finances, and not offered when the service reads no files', async () => {
    const { request } = await ask('karl', 'Hallo?').catch(() => ({ request: service.requests.at(-1) }));
    assert.deepEqual(request.tools.map((tool) => tool.function.name), ['events']);
    // Asked for all the same
    const { result, files, events } = await lookUp('karl', 'receipts', {});
    assert.match(result.error, /may not see this/);
    assert.deepEqual(files, []);
    assert.deepEqual(events.find((event) => event.lookupDone).lookupDone, { id: 1, error: 'forbidden' });

    answer = (body) => (/image_url|"type":"file"/.test(JSON.stringify(body.messages)) ? { status: 400, message: `This model does not support ${JSON.stringify(body.messages).includes('image_url') ? 'images' : 'PDF files'}.` }
      : body.messages.some((message) => message.role === 'tool') ? [{ content: 'Fertig.' }] : body.tools.some((tool) => tool.function.name === 'receipts') ? toolCall(0, 'receipts', { step: 'x' }) : [{ content: 'Ohne Belege.' }]);
    const first = await ask('kira', 'Was steht auf den Belegen?');
    assert.deepEqual(first.events.filter((event) => event.content), [{ content: 'Fertig.' }], 'the answer comes without the pictures');
    assert.match(JSON.stringify(first.request.messages), /not shown: this AI model does not read pictures/);
    assert.deepEqual((await ok(call('kira', 'GET', '/api/admin/ai-status'))).files, { images: false, pdf: false, perQuestion: 5, imageBytes: 7 * 1024 * 1024, pdfBytes: 20 * 1024 * 1024, totalBytes: 20 * 1024 * 1024 });
    const second = await ask('kira', 'Und jetzt?');
    assert.deepEqual(second.events.filter((event) => event.content), [{ content: 'Ohne Belege.' }]);
    assert.doesNotMatch(second.request.messages[0].content, /receipts lookup/);
  });

  // --- What stays, and what goes -----------------------------------------------------------------------------------------

  test('texts, titles and file names are encrypted in the database; one that cannot be read says so and is not sent on', async () => {
    answer = () => [{ content: 'Geheime Antwort' }];
    const file = await ok(attach('nele', pngImage(), 'Geheimes Bild.png'));
    const { conversation } = await ask('nele', { content: 'Geheime Frage', files: [file.id] });
    const rows = [...await su.list('ai_conversations', `id = "${conversation.id}"`), ...await su.list('ai_messages', `conversation = "${conversation.id}"`), ...await su.list('ai_files', `id = "${file.id}"`)];
    assert.equal(rows.length, 4);
    assert.doesNotMatch(JSON.stringify(rows), /geheim/i);
    // A message copied from elsewhere, or damaged
    const damaged = rows.find((row) => row.role === 'user');
    await su.update('ai_messages', damaged.id, { text: rows.find((row) => row.role === 'assistant').text.replace(/.{4}$/, 'AAAA') });
    // Written past the server: it reads the table again after its next write
    await ask('nele', 'Etwas anderes');
    const stored = await ok(call('nele', 'GET', `/api/ai/conversations/${conversation.id}`, undefined, { lang: 'de' }));
    assert.deepEqual(stored.messages.map((message) => message.content), ['[Verschlüsselte Nachricht - Entschlüsselung fehlgeschlagen]', 'Geheime Antwort']);
    const { request } = await ask('nele', 'Und nun?', conversation.id);
    assert.doesNotMatch(JSON.stringify(said(request)), /decryption|Entschlüsselung/);
  });

  test('an account that is deleted takes its conversations and files along', async () => {
    answer = () => [{ content: 'Ja.' }];
    const before = folder();
    const others = (await su.list('ai_messages')).length;
    const uid = await http.account('paul', 'Paul');
    const plain = (await su.list('user_groups', 'name = "KI"'))[0].id;
    await ok(call('owner', 'PUT', `/api/admin/users/${uid}/groups`, { groups: [plain] }));
    const sent = await ok(attach('paul', pngImage(), 'a.png'));
    await ask('paul', { content: 'Hallo?', files: [sent.id] });
    await ok(attach('paul', pngImage(), 'nie-gesendet.png'));
    assert.equal(folder().length, before.length + 2);
    await ok(call('owner', 'DELETE', `/api/admin/users/${uid}`));
    assert.deepEqual(folder(), before);
    assert.equal((await su.list('ai_conversations', `user = "${uid}"`)).length, 0);
    assert.equal((await su.list('ai_files', `user = "${uid}"`)).length, 0);
    assert.equal((await su.list('ai_messages')).length, others);
  });

  test('the daily clean-up removes files that were never sent and files nobody knows, nothing else', async () => {
    answer = () => [{ content: 'Ja.' }];
    const kept = await ok(attach('nele', pngImage(), 'gesendet.png'));
    await ask('nele', { content: 'Hallo?', files: [kept.id] });
    const waiting = await ok(attach('nele', pngImage(), 'noch-nicht.png'));
    fs.writeFileSync(path.join(instance.root, 'data', 'ai-files', 'fremd.png'), pngImage());
    process.env.DATA_DIR = path.join(instance.root, 'data');
    process.env.POCKETBASE_PORT = new URL(instance.pocketbaseUrl).port;
    const { purgeAiFiles } = require('../backend/aiConversations');
    const known = async () => (await su.list('ai_files')).map((row) => row.id);
    assert.equal(await purgeAiFiles(su.config), 0, 'a day has not passed');
    assert.ok((await known()).includes(waiting.id));
    const count = await purgeAiFiles(su.config, Date.now() + 25 * 60 * 60 * 1000);
    assert.ok(count >= 2, String(count));
    const left = await known();
    assert.ok(left.includes(kept.id) && !left.includes(waiting.id));
    assert.equal(folder().length, left.length);
    assert.ok(!folder().includes('fremd.png'));
  });
});
