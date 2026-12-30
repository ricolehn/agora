// Pictures, PDFs and stored conversations of the AI chat (DRAGON BONE CATACOMBS) in the browser, against a stand-in for
// an OpenAI-compatible service: files go along with a question (chosen, pasted, dropped), conversations go on after a
// reload and from their list, a question that failed comes back with its files, and what the model or an older server
// cannot do is not offered.
const { describe, test, before, after, afterEach, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { pngImage, skipReason, startApp, until } = require('./harness');
const { pdfFile } = require('../pictures');
const { standInProvider } = require('../standInAi');
const { inspectFile } = require('../../backend/aiFiles');

const PICTURE = { name: 'IMG_2031.png', mimeType: 'image/png', buffer: pngImage(3200, 1600) };
const SMALL = { name: 'small.png', mimeType: 'image/png', buffer: pngImage(40, 30) };
const PDF = { name: 'Roof offer 2027.pdf', mimeType: 'application/pdf', buffer: pdfFile() };

describe('AI chat: files and stored conversations (browser)', { skip: skipReason || false }, () => {
  let app;
  let ai;
  // What the stand-in does: an error for everything, or a model that reads no pictures
  let busy = false;
  let readsPictures = true;

  /** It answers what it was asked - and to a picture what a receipt says. */
  function answer({ messages }) {
    const parts = messages.flatMap(message => (Array.isArray(message.content) ? message.content : []));
    if (busy) return { status: 500, message: 'The model is busy' };
    if (!readsPictures && parts.some(part => part.type === 'image_url')) return { status: 400, message: 'This model does not support image input' };
    const asked = messages.findLast(message => message.role === 'user').content;
    if (Array.isArray(asked) && asked.some(part => part.type === 'image_url')) return [{ content: 'The receipt says **47.22 €**.' }];
    return [{ content: `Answer to: ${Array.isArray(asked) ? asked.at(-1).text : asked}` }];
  }
  const settings = () => ({ enabled: true, provider: 'custom', baseUrl: ai.baseUrl, apiKey: 'sk-stand-in', model: 'stand-in' });
  const saveSettings = () => app.http.ok(app.http.call('owner', 'PUT', '/api/admin/ai-config', settings()));
  const stored = async () => (await app.http.ok(app.http.call('owner', 'GET', '/api/ai/conversations'))).conversations;

  before(async () => {
    ai = await standInProvider(answer);
    app = await startApp();
  });
  after(async () => {
    await app?.close();
    ai?.close();
  });
  beforeEach(async () => {
    busy = false;
    readsPictures = true;
    await saveSettings();
    await app.http.ok(app.http.call('owner', 'DELETE', '/api/ai/conversations'));
  });
  afterEach(() => app.endTest());

  // The parts of the page
  const main = page => page.locator('main');
  const input = page => page.getByRole('textbox', { name: 'Enter a message for the AI' });
  const send = page => page.getByRole('button', { name: 'Send message' });
  const row = page => page.getByRole('list', { name: 'Attached files' });
  const attached = page => row(page).getByRole('listitem');
  const clock = page => page.getByRole('button', { name: 'Conversations', exact: true });
  const list = page => page.locator('#ai-conversations-modal');
  const newChat = page => page.getByRole('button', { name: 'New chat' });
  const picture = page => main(page).getByRole('button', { name: 'IMG_2031.jpg' });

  async function openChat(options) {
    const owner = await app.signIn('owner', options);
    await owner.go('/ai');
    await owner.page.getByText('How can I help?').waitFor();
    return owner;
  }
  /** Chooses [files] and waits until they are on the server. */
  async function attach(page, ...files) {
    const before = await attached(page).count();
    await page.locator('#ai-file-input').setInputFiles(files);
    await until(async () => (await attached(page).count()) === before + files.length, 'the files above the text');
    await until(async () => (await row(page).locator('[aria-busy="true"]').count()) === 0, 'the files on the server');
  }
  async function ask(page, question, reply = `Answer to: ${question}`) {
    await input(page).fill(question);
    await send(page).click();
    await main(page).getByText(reply).waitFor();
  }
  const lastQuestion = () => ai.requests.at(-1).messages.findLast(message => message.role === 'user').content;

  test('a picture and a PDF go along with the question: the picture as a JPEG of a size the service reads in full', async () => {
    const owner = await openChat();
    const { page } = owner;
    await attach(page, PICTURE, PDF);
    await ask(page, 'What do these say?', '47.22 €');
    const parts = lastQuestion();
    const sent = parts.find(part => part.type === 'image_url').image_url.url;
    assert.match(sent, /^data:image\/jpeg;base64,/);
    const { type, width, height } = inspectFile(Buffer.from(sent.split(',')[1], 'base64'));
    assert.deepEqual({ type, width, height }, { type: 'image/jpeg', width: 2576, height: 1288 });
    assert.equal(parts.find(part => part.type === 'file').file.filename, 'Roof offer 2027.pdf');
    assert.equal(parts.at(-1).text, 'What do these say?');

    // They are in the chat now, no longer above the text field; a tap opens the picture
    assert.equal(await row(page).count(), 0);
    await main(page).getByText('Roof offer 2027', { exact: true }).waitFor();
    await picture(page).click();
    await page.locator('#receipt-preview-modal').getByRole('img', { name: 'Picture' }).waitFor();
    await page.keyboard.press('Escape');

    // The next question goes on: the service gets the earlier files again
    await ask(page, 'And in total?');
    const earlier = ai.requests.at(-1).messages.find(message => message.role === 'user').content;
    assert.deepEqual(earlier.filter(part => part.type !== 'text').map(part => part.type), ['image_url', 'file']);
    assert.equal((await stored()).length, 1);
  });

  test('a picture alone is a question; its conversation goes on after a reload', async () => {
    const owner = await openChat();
    const { page } = owner;
    assert.equal(new URL(page.url()).pathname, '/ai');
    await attach(page, PICTURE);
    await send(page).click();
    await main(page).getByText('47.22 €').waitFor();
    const [conversation] = await until(async () => { const all = await stored(); return all.length && all; }, 'the stored conversation');
    await until(() => new URL(page.url()).pathname === `/ai/${conversation.id}`, 'the address of the conversation');

    await page.reload();
    await main(page).getByText('47.22 €').waitFor();
    // The picture comes from the server now
    await until(() => picture(page).locator('img').evaluate(img => img.complete && img.naturalWidth === 2576), 'the picture');
    await ask(page, 'Thank you');
    assert.equal(ai.requests.at(-1).messages.filter(message => message.role === 'user').length, 2);
    await clock(page).click();
    await list(page).getByRole('button', { name: /^Picture\s*Today, / }).waitFor();
  });

  test('the list: a conversation opens at its end, one is deleted, then all of them', async () => {
    const owner = await openChat({ viewport: { width: 390, height: 700 } });
    const { page } = owner;
    await clock(page).click();
    await list(page).getByText('No conversations yet').waitFor();
    await page.keyboard.press('Escape');

    await ask(page, 'First question');
    for (let n = 1; n <= 4; n += 1) await ask(page, `Again, number ${n}`);
    await newChat(page).click();
    await ask(page, 'Second question');
    await newChat(page).click();
    await page.getByText('How can I help?').waitFor();
    assert.equal(new URL(page.url()).pathname, '/ai');
    await ask(page, 'Third question');

    await clock(page).click();
    const entry = title => list(page).getByRole('button', { name: new RegExp(`^${title}\\s*Today, `) });
    await entry('Third question').waitFor();
    assert.deepEqual((await list(page).getByRole('listitem').allInnerTexts()).map(text => text.split('\n')[0]), ['Third question', 'Second question', 'First question']);
    assert.equal(await entry('Third question').getAttribute('aria-current'), 'true');

    await entry('First question').click();
    await list(page).waitFor({ state: 'hidden' });
    await main(page).getByText('Answer to: Again, number 4').waitFor();
    assert.equal(await main(page).getByText('Third question', { exact: true }).count(), 0);
    await until(() => main(page).getByText('Answer to: Again, number 4').evaluate(el => {
      const { top, bottom } = el.getBoundingClientRect();
      return top > 0 && bottom < window.innerHeight;
    }), 'the end of the conversation');

    // Deleting another one leaves the open one alone; deleting the open one starts a new chat
    await clock(page).click();
    const remove = title => list(page).getByRole('button', { name: `Delete “${title}”` });
    await remove('Second question').click();
    await owner.toast('Conversation deleted');
    await entry('Second question').waitFor({ state: 'detached' });
    assert.equal(await main(page).getByText('First question', { exact: true }).count(), 1);
    await remove('First question').click();
    await entry('First question').waitFor({ state: 'detached' });
    await until(async () => (await main(page).getByText('First question', { exact: true }).count()) === 0, 'the new chat');
    assert.deepEqual((await stored()).map(({ title }) => title), ['Third question']);

    await list(page).getByRole('button', { name: 'Delete all' }).click();
    await owner.toast('All conversations deleted');
    await list(page).getByText('No conversations yet').waitFor();
    assert.deepEqual(await stored(), []);
  });

  test('a long list comes page by page', async () => {
    const owner = await openChat();
    const { page } = owner;
    // The server gives the newest first and says whether there are older ones
    const all = Array.from({ length: 45 }, (_, n) => ({ id: `c${n}`, title: `Question ${n + 1}`, updatedAt: new Date(Date.now() - n * 60000).toISOString() }));
    await page.route('**/api/ai/conversations*', route => {
      const before = new URL(route.request().url()).searchParams.get('before');
      const rest = before ? all.filter(entry => entry.updatedAt < before) : all;
      return route.fulfill({ json: { conversations: rest.slice(0, 30), more: rest.length > 30 } });
    });
    await clock(page).click();
    const entries = list(page).getByRole('listitem');
    await until(async () => (await entries.count()) === 30, 'the first page');
    await list(page).getByRole('button', { name: 'Show more' }).click();
    await until(async () => (await entries.count()) === 45, 'the second page');
    assert.equal(await list(page).getByRole('button', { name: 'Show more' }).count(), 0);
  });

  test('a list that does not come can be tried again; a conversation that is gone leaves the chat as it is', async () => {
    const owner = await openChat();
    const { page } = owner;
    await ask(page, 'Stays here');
    let refuse = true;
    await page.route('**/api/ai/conversations', route => (refuse ? route.fulfill({ status: 400, json: { error: 'Not right now' } }) : route.fallback()));
    await clock(page).click();
    await list(page).getByText('Not right now').waitFor();
    refuse = false;
    await app.http.ok(app.http.call('owner', 'POST', '/api/ai/chat', { conversation: null, message: { content: 'From another device' } }));
    await list(page).getByRole('button', { name: 'Try again' }).click();
    const other = list(page).getByRole('button', { name: /^From another device/ });
    await other.waitFor();

    // Deleted on the other device in the meantime
    const { id } = (await stored()).find(({ title }) => title === 'From another device');
    await app.http.ok(app.http.call('owner', 'DELETE', `/api/ai/conversations/${id}`));
    await other.click();
    await owner.toast('This conversation does not exist any more.');
    await other.waitFor({ state: 'detached' });
    assert.equal(await main(page).getByText('Stays here', { exact: true }).count(), 1);

    // An address that leads to it: a new chat, and the reason
    await owner.go(`/ai/${id}`);
    await owner.toast('This conversation does not exist any more.');
    await page.getByText('How can I help?').waitFor();
  });

  test('a question that failed is back in the text field with its file and goes out again', async () => {
    const owner = await openChat();
    const { page } = owner;
    // The chat logs what went wrong
    owner.expectProblems(/^console error: AI chat error:/);
    await attach(page, PICTURE);
    busy = true;
    await input(page).fill('How much was it?');
    await send(page).click();
    await main(page).getByText(/^Error: .*The model is busy/).waitFor();
    await until(async () => (await input(page).inputValue()) === 'How much was it?', 'the question back in the text field');
    assert.equal(await attached(page).count(), 1);
    assert.deepEqual(await stored(), [], 'only complete exchanges are stored');
    busy = false;
    await send(page).click();
    await main(page).getByText('47.22 €').waitFor();
    assert.deepEqual((await stored()).map(({ title }) => title), ['How much was it?']);
  });

  test('a model that reads no pictures: the chat says so and goes on without them', async () => {
    const owner = await openChat();
    const { page } = owner;
    owner.expectProblems(/^console error: AI chat error:/);
    readsPictures = false;
    await attach(page, PICTURE);
    await input(page).fill('What is this?');
    await send(page).click();
    await main(page).getByText('Error: The AI model chosen in the settings cannot read pictures.').waitFor();
    // The picture leaves the question, and only PDFs are offered from now on
    await page.getByRole('button', { name: 'Attach a PDF', exact: true }).waitFor();
    await row(page).waitFor({ state: 'detached' });
    await page.locator('#ai-file-input').setInputFiles([SMALL]);
    await owner.toast('Only PDF files can be attached.');
    await send(page).click();
    await main(page).getByText('Answer to: What is this?').waitFor();
  });

  test('pasted and dropped pictures are attached, pasted words stay words; a file can be taken off again', async () => {
    const owner = await openChat();
    const { page } = owner;
    const give = (event, { text = '' } = {}) => input(page).evaluate((field, { event, text, base64 }) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], 'small.png', { type: 'image/png' }));
      if (text) data.setData('text/plain', text);
      const init = { bubbles: true, cancelable: true };
      const target = event === 'paste' ? field : document.body;
      return !target.dispatchEvent(event === 'paste' ? new ClipboardEvent(event, { ...init, clipboardData: data }) : new DragEvent(event, { ...init, dataTransfer: data }));
    }, { event, text, base64: SMALL.buffer.toString('base64') });

    assert.equal(await give('paste', { text: 'Words from a document' }), false, 'left to the browser');
    assert.equal(await attached(page).count(), 0);
    assert.equal(await give('paste'), true);
    await until(async () => (await attached(page).count()) === 1, 'the pasted picture');
    assert.equal(await give('dragover'), true);
    await page.getByText('Drop it here').waitFor();
    assert.equal(await give('drop'), true);
    await page.getByText('Drop it here').waitFor({ state: 'detached' });
    await until(async () => (await attached(page).count()) === 2, 'the dropped picture');
    await until(() => send(page).isEnabled(), 'the files on the server');

    // Taken off: the server forgets it as well
    const gone = page.waitForRequest(request => request.method() === 'DELETE' && /\/api\/ai\/files\/\w+$/.test(request.url()));
    await page.getByRole('button', { name: 'Remove small.png' }).first().click();
    await gone;
    assert.equal(await attached(page).count(), 1);

    // Not everything goes along, and not without end
    await page.locator('#ai-file-input').setInputFiles([{ name: 'table.xlsx', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from('table') }]);
    await owner.toast('Only pictures and PDF files can be attached.');
    await page.locator('#ai-file-input').setInputFiles(Array(5).fill(SMALL));
    await owner.toast('At most 5 files per question.');
    assert.equal(await attached(page).count(), 5);
    await page.locator('#ai-file-input').setInputFiles([{ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('no picture') }]);
    assert.equal(await attached(page).count(), 5);
  });

  test('a file that cannot be read or does not get to the server leaves the question again', async () => {
    const owner = await openChat();
    const { page } = owner;
    await page.locator('#ai-file-input').setInputFiles([{ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('no picture') }]);
    await owner.toast('The picture “broken.png” cannot be opened.');
    await row(page).waitFor({ state: 'detached' });

    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/api/ai/files', async route => {
      await held;
      return route.fulfill({ status: 400, json: { error: 'There is no room for this file.' } });
    });
    await page.locator('#ai-file-input').setInputFiles([SMALL]);
    await attached(page).waitFor();
    // While it is on its way the question waits
    assert.equal(await send(page).isDisabled(), true);
    await input(page).fill('What is this?');
    await input(page).press('Control+Enter');
    await owner.toast('the file is still on its way');
    assert.equal(await input(page).inputValue(), 'What is this?');
    release();
    await owner.toast('There is no room for this file.');
    await row(page).waitFor({ state: 'detached' });
    assert.equal(await input(page).inputValue(), 'What is this?');
    assert.equal(await send(page).isEnabled(), true);
  });

  test('a server of an earlier version: the chat it knows, without files and stored conversations', async () => {
    const owner = await app.signIn('owner');
    const { page } = owner;
    const asked = [];
    await page.route('**/api/admin/ai-status', route => route.fulfill({ json: { enabled: true } }));
    await page.route('**/api/ai/chat', route => {
      asked.push(route.request().postDataJSON());
      return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ content: `Old answer ${asked.length}` })}\n\ndata: [DONE]\n\n` });
    });
    await owner.go('/ai');
    await page.getByText('How can I help?').waitFor();
    await newChat(page).waitFor();
    assert.equal(await clock(page).count(), 0);
    assert.equal(await page.getByRole('button', { name: /^Attach/ }).count(), 0);
    await ask(page, 'One', 'Old answer 1');
    await ask(page, 'Two', 'Old answer 2');
    assert.deepEqual(asked[0], { messages: [{ role: 'user', content: 'One' }] });
    assert.deepEqual(asked[1].messages.map(({ content }) => content), ['One', 'Old answer 1', 'Two']);
    assert.equal(new URL(page.url()).pathname, '/ai');
    assert.deepEqual(await owner.toasts(), []);
  });
});
