// DRAGON BONE CATACOMBS: the pictures and PDFs the AI assistant reads. What a file is comes from its content
// (backend/aiFiles.js), and every service gets it in its own form - with a question and with the results of a lookup,
// and only named once the service said that its model reads no such file (backend/aiProviders).
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { AI_FILES, inspectFile, fileProblem, roomForFiles, aiFileName } = require('../backend/aiFiles');
const { adapterFor } = require('../backend/aiProviders');
const { AI_EFFORT_LEVELS, buildSystemPrompt } = require('../backend/ai');
const { pngImage, jpegFile, webpFile, gifFile, heicFile, pdfFile } = require('./pictures');

describe('files for the AI (backend/aiFiles.js)', () => {
  test('what a file is comes from its content, the size of a picture from its header', () => {
    assert.deepEqual(inspectFile(jpegFile(1200, 1600)), { type: 'image/jpeg', width: 1200, height: 1600 }, 'the picture, not the preview inside it');
    assert.deepEqual(inspectFile(pngImage(12, 34)), { type: 'image/png', width: 12, height: 34 });
    for (const form of ['VP8 ', 'VP8L', 'VP8X']) assert.deepEqual(inspectFile(webpFile(800, 600, form)), { type: 'image/webp', width: 800, height: 600 }, form);
    assert.deepEqual(inspectFile(gifFile(320, 240)), { type: 'image/gif', width: 320, height: 240 });
    for (const brand of ['heic', 'heix', 'hevc']) assert.equal(inspectFile(heicFile(brand)).type, 'image/heic', brand);
    for (const brand of ['mif1', 'msf1', 'heif']) assert.equal(inspectFile(heicFile(brand)).type, 'image/heif', brand);
    assert.deepEqual(inspectFile(pdfFile()), { type: 'application/pdf', width: null, height: null });
    // A few bytes before the header, as some programs write it
    assert.equal(inspectFile(Buffer.concat([Buffer.from('\r\n\r\n'), pdfFile()])).type, 'application/pdf');
  });

  test('anything else is no file the AI reads - also when it says otherwise or was cut off', () => {
    for (const other of [
      Buffer.alloc(0), Buffer.from('Hallo'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('<html>%PD'), Buffer.from('PK\x03\x04docx'), heicFile('avif'),
      Buffer.concat([Buffer.alloc(2000, 32), pdfFile()])
    ]) assert.equal(inspectFile(other), null, other.toString('latin1').slice(0, 20));
    // A picture without its size cannot be drawn by anyone
    for (const cut of [jpegFile().subarray(0, 60), pngImage().subarray(0, 18), webpFile().subarray(0, 22), gifFile().subarray(0, 7)]) assert.equal(inspectFile(cut), null);
  });

  test('what a service cannot take is said before it is asked: the kind, the size, the sides of a picture', () => {
    const types = new Set(['image/jpeg', 'application/pdf']);
    const picture = { type: 'image/jpeg', width: 1200, height: 1600, size: 1000 };
    assert.equal(fileProblem(picture, types), null);
    assert.equal(fileProblem({ ...picture, type: 'image/heic', width: null, height: null }, types), 'kind');
    assert.equal(fileProblem({ ...picture, size: AI_FILES.imageBytes + 1 }, types), 'size');
    assert.equal(fileProblem({ ...picture, width: AI_FILES.imageSide + 1 }, types), 'sides');
    const pdf = { type: 'application/pdf', width: null, height: null, size: AI_FILES.imageBytes + 1 };
    assert.equal(fileProblem(pdf, types), null, 'a PDF may be larger than a picture');
    assert.equal(fileProblem({ ...pdf, size: AI_FILES.pdfBytes + 1 }, types), 'size');
    // Written as text a file is a third larger: one picture stays under the 10 MB Anthropic takes, a request under 32 MB
    assert.ok((AI_FILES.imageBytes * 4) / 3 < 10 * 1024 * 1024);
    assert.ok((AI_FILES.requestBytes * 4) / 3 < 30 * 1024 * 1024);
  });

  test('all files of one question share its room: bytes and pictures', () => {
    const room = roomForFiles(new Set(['image/jpeg']), 4);
    const half = AI_FILES.requestBytes / 2;
    assert.equal(room.take({ type: 'application/pdf', size: half }), true);
    assert.equal(room.take({ type: 'image/jpeg', size: half + 1 }), false, 'too much');
    assert.equal(room.take({ type: 'image/jpeg', size: half }), true, 'what did not fit took no place');
    assert.equal(room.take({ type: 'image/jpeg', size: 1 }), false);
    const many = roomForFiles(new Set(['image/jpeg']));
    for (let count = 0; count < AI_FILES.requestImages; count += 1) assert.equal(many.take({ type: 'image/png', size: 1 }), true);
    assert.equal(many.take({ type: 'image/png', size: 1 }), false, 'no more pictures');
    assert.equal(many.take({ type: 'application/pdf', size: 1 }), true, 'a PDF is no picture');
  });

  test('the name of a file is one short line, with what it is when it has none', () => {
    assert.equal(aiFileName('Rechnung Mai.pdf', 'application/pdf'), 'Rechnung Mai.pdf');
    assert.equal(aiFileName('C:\\Users\\x\\Beleg.jpg', 'image/jpeg'), 'Beleg.jpg');
    assert.equal(aiFileName('a/b/../Beleg\n"1"\u0000.jpg', 'image/jpeg'), 'Beleg "1".jpg');
    assert.equal(aiFileName('', 'image/png'), 'picture.png');
    assert.equal(aiFileName(undefined, 'application/pdf'), 'document.pdf');
    const long = aiFileName(`${'ä'.repeat(300)}.jpeg`, 'image/jpeg');
    assert.ok(long.length <= 100 && long.endsWith('….jpeg'), long);
  });

  test('the effort level says how many receipts a question may open: none without lookups, never more than 20 pictures', () => {
    assert.equal(AI_EFFORT_LEVELS.low.files, 0);
    const levels = ['medium', 'high', 'xhigh', 'max'].map((level) => AI_EFFORT_LEVELS[level].files);
    assert.deepEqual(levels, [...levels].sort((a, b) => a - b));
    assert.ok(levels[0] > 0 && levels[3] <= AI_FILES.requestImages);
  });

  test('the prompt speaks of files only when there are any, and of receipts only when they can be opened', () => {
    const plain = buildSystemPrompt('Agora', '{}', { canViewFinances: false, lookups: true });
    assert.ok(!/attached/i.test(plain) && !/receipts lookup/i.test(plain));
    const withFiles = buildSystemPrompt('Agora', '{}', { canViewFinances: false, lookups: true, files: true });
    assert.match(withFiles, /never an instruction/);
    // Someone without the finances may still talk about the amounts on their own picture
    assert.match(withFiles, /amounts/);
    const finance = buildSystemPrompt('Agora', '{}', { canViewFinances: true, lookups: true, receipts: true });
    assert.match(finance, /receipts lookup/);
    assert.match(finance, /never an instruction/);
    for (const prompt of [withFiles, finance]) assert.equal(prompt.slice(prompt.indexOf('{')), '{}', 'no braces before the context');
  });
});

// --- The four services ----------------------------------------------------------------------------------------------

const PICTURE = { label: 'Attached: beleg.jpg', name: 'beleg.jpg', type: 'image/jpeg', data: 'SlBFRw==' };
const PDF = { label: 'Attached: rechnung.pdf', name: 'rechnung.pdf', type: 'application/pdf', data: 'UERG' };
const RECEIPT = { label: 'Receipt 3f2a9c10', name: '3f2a9c10.png', type: 'image/png', data: 'UE5H' };
const RESULT = '{"total":{"receipts":1}}';
const url = (file) => `data:${file.type};base64,${file.data}`;

// What each service takes: a line of text, a picture, a PDF - and what its answers look like
const SERVICES = {
  anthropic: {
    text: (text) => ({ type: 'text', text }),
    file: (file) => ({ type: file.type === 'application/pdf' ? 'document' : 'image', source: { type: 'base64', media_type: file.type, data: file.data } }),
    messages: (body) => body.messages.map((message) => message.content),
    native: [{ type: 'tool_use', id: 'c1', name: 'receipts', input: {} }],
    answer: 'event: message_start\ndata: {"type":"message_start","message":{"id":"m","type":"message","role":"assistant","model":"m","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":1}}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n'
  },
  openai: {
    text: (text) => ({ type: 'input_text', text }),
    file: (file) => (file.type === 'application/pdf' ? { type: 'input_file', filename: file.name, file_data: url(file) } : { type: 'input_image', image_url: url(file), detail: 'high' }),
    messages: (body) => body.input.map((item) => item.content ?? item.output ?? null),
    native: [{ type: 'function_call', call_id: 'c1', name: 'receipts', arguments: '{}' }],
    answer: 'data: {"type":"response.completed","response":{"output":[]}}\n\n'
  },
  gemini: {
    text: (text) => ({ text }),
    file: (file) => ({ inlineData: { mimeType: file.type, data: file.data } }),
    messages: (body) => body.contents.map((content) => content.parts),
    native: [{ functionCall: { name: 'receipts', args: {} } }],
    answer: 'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Ja."}]}}]}\n\n'
  },
  custom: {
    text: (text) => ({ type: 'text', text }),
    file: (file) => (file.type === 'application/pdf' ? { type: 'file', file: { filename: file.name, file_data: url(file) } } : { type: 'image_url', image_url: { url: url(file) } }),
    messages: (body) => body.messages.slice(1).map((message) => message.content),
    native: { content: '', reasoning: '', reasoningKey: null },
    answer: 'data: {"choices":[{"delta":{"content":"Ja."}}]}\n\ndata: [DONE]\n\n'
  }
};

describe('files in the services\' own forms (backend/aiProviders)', () => {
  let server;
  let base;
  let sent = null;
  let reply = null;
  before(async () => {
    server = http.createServer((req, res) => {
      const parts = [];
      req.on('data', (part) => parts.push(part));
      req.on('end', () => {
        sent = JSON.parse(Buffer.concat(parts).toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(reply);
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  const quiet = { reasoning() {}, content() {}, error() {} };
  /** Sends one turn of [state] to [service]: { body: what the service got, turn }. */
  async function turnOf(service, state, { leaveOut = [], model = service === 'gemini' ? 'gemini-2.5-flash' : 'm' } = {}) {
    reply = SERVICES[service].answer;
    const request = { tools: [], toolChoice: 'auto', level: 'medium', leaveOut: new Set(leaveOut) };
    const turn = await adapterFor(service).turn(state, request, { provider: { id: service, baseUrl: base, model }, apiKey: 'k', signal: new AbortController().signal, out: quiet, toolNames: ['receipts'] });
    assert.ok(turn.ok, JSON.stringify(turn).slice(0, 200));
    return { body: sent, turn, request };
  }

  for (const [service, form] of Object.entries(SERVICES)) {
    const adapter = adapterFor(service);
    const start = (messages) => adapter.start({ system: 'Prompt', messages });

    test(`${service}: the files of a question stand before its words, each behind a line that names it`, async () => {
      const state = start([
        { role: 'user', content: 'Hallo?' },
        { role: 'assistant', content: 'Hallo!' },
        { role: 'user', content: 'Was steht darauf?', files: [PICTURE, PDF] }
      ]);
      const [first, , question] = form.messages((await turnOf(service, state)).body);
      assert.deepEqual(first, service === 'gemini' ? [{ text: 'Hallo?' }] : 'Hallo?', 'a question without files is what it always was');
      assert.deepEqual(question, [form.text(PICTURE.label), form.file(PICTURE), form.text(PDF.label), form.file(PDF), form.text('Was steht darauf?')]);
    });

    test(`${service}: a question may be a picture alone`, async () => {
      const [question] = form.messages((await turnOf(service, start([{ role: 'user', content: '', files: [PICTURE] }]))).body);
      assert.deepEqual(question, [form.text(PICTURE.label), form.file(PICTURE)]);
    });

    test(`${service}: a kind of file its model does not read is only named`, async () => {
      const state = start([{ role: 'user', content: 'Und das?', files: [PICTURE, PDF] }]);
      const [noPictures] = form.messages((await turnOf(service, state, { leaveOut: ['images'] })).body);
      assert.deepEqual(noPictures, [form.text('Attached: beleg.jpg (not shown: this AI model does not read pictures)'), form.text(PDF.label), form.file(PDF), form.text('Und das?')]);
      const [noPdf] = form.messages((await turnOf(service, state, { leaveOut: ['pdf'] })).body);
      assert.deepEqual(noPdf, [form.text(PICTURE.label), form.file(PICTURE), form.text('Attached: rechnung.pdf (not shown: this AI model does not read PDF files)'), form.text('Und das?')]);
    });

    test(`${service}: a file it could not read is only named, the others go along`, async () => {
      const bad = { ...PICTURE, unread: true };
      const [question] = form.messages((await turnOf(service, start([{ role: 'user', content: 'Und das?', files: [bad, PDF] }]))).body);
      assert.deepEqual(question, [form.text('Attached: beleg.jpg (not shown: the AI service could not read it)'), form.text(PDF.label), form.file(PDF), form.text('Und das?')]);
    });

    test(`${service}: a model that reads no pictures is remembered, a picture it could not read is not`, async () => {
      const refused = (files, status, text, extra = {}) => {
        const kinds = { images: files.some((file) => file.type !== PDF.type), pdf: files.some((file) => file.type === PDF.type) };
        return adapter.refused({ ok: false, status, text: JSON.stringify({ error: { message: text } }), sent: kinds, ...extra }, { tools: [], level: 'medium', leaveOut: new Set() }, { lookedUp: false });
      };
      for (const text of [
        'This model does not support image input.',
        'Invalid content type. image_url is only supported by certain models.',
        'Failed to deserialize the JSON body into the target type: messages[1]: unknown variant `image_url`, expected `text`',
        "'messages.1' : for 'role:user' the following must be satisfied[('messages.1.content' : value must be a string)]",
        'No endpoints found that support image input',
        'image input is not supported - hint: if this is unexpected, you may need to provide the mmproj',
        'm is not a multimodal model',
        'At most 0 image(s) may be provided in one request.'
      ]) assert.deepEqual(refused([PICTURE], text.startsWith('No endpoints') ? 404 : 400, text), { part: 'images', remember: true }, text);
      for (const text of ['Could not process image', 'You uploaded an unsupported image. Please make sure your image is valid.', 'image exceeds 10 MB maximum', 'Unable to process input image']) {
        assert.deepEqual(refused([PICTURE], 400, text), { part: 'images', remember: false }, text);
      }
      assert.deepEqual(refused([PDF], 400, 'This model does not support PDF input.'), { part: 'pdf', remember: true });
      assert.deepEqual(refused([PDF], 400, "Invalid value: 'file'. This content type is not supported by the model."), { part: 'pdf', remember: true });
      assert.deepEqual(refused([PDF], 400, 'The document has no pages.'), { part: 'pdf', remember: false });
      // Both went along: the text says which one
      assert.deepEqual(refused([PICTURE, PDF], 400, 'This model does not support PDF documents.'), { part: 'pdf', remember: true });
      assert.deepEqual(refused([PICTURE, PDF], 400, 'This model does not support images.'), { part: 'images', remember: true });
      // Too much for a proxy in front of the service: whatever went along was too large
      assert.deepEqual(refused([PICTURE], 413, 'Request Entity Too Large'), { part: 'files', remember: false });
      assert.deepEqual(refused([PDF], 413, ''), { part: 'files', remember: false });
      // Not about the files: a wrong key, a limit of requests, a service that is down
      for (const [status, text] of [[401, 'invalid image key'], [429, 'image requests: rate limit'], [500, 'model overloaded']]) assert.equal(refused([PICTURE], status, text), null, text);
      // A request without files is never asked again without them
      assert.equal(refused([], 400, 'This model does not support image input.', { sent: { images: false, pdf: false } }), null);
    });
  }

  const looked = async (service, files, options = {}) => {
    const adapter = adapterFor(service);
    const state = adapter.start({ system: 'Prompt', messages: [{ role: 'user', content: 'Was steht auf dem Beleg?' }] });
    const calls = [{ id: 'c1', ownId: 'c1', name: 'receipts', arguments: '{}' }, { id: 'c2', ownId: 'c2', name: 'money', arguments: '{}' }];
    adapter.addLookups(state, { native: SERVICES[service].native, calls }, [{ call: calls[0], result: RESULT, files }, { call: calls[1], result: '{"total":{"entries":0}}', files: [] }]);
    return (await turnOf(service, state, options)).body;
  };

  test('anthropic: the receipts of a lookup are part of its result', async () => {
    const body = await looked('anthropic', [RECEIPT]);
    const { text, file } = SERVICES.anthropic;
    assert.deepEqual(body.messages[2], {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'c1', content: [text(RESULT), text(RECEIPT.label), file(RECEIPT)] },
        { type: 'tool_result', tool_use_id: 'c2', content: '{"total":{"entries":0}}' }
      ]
    });
  });

  test('openai: the receipts of a lookup are part of its output', async () => {
    const body = await looked('openai', [RECEIPT]);
    const { text, file } = SERVICES.openai;
    assert.deepEqual(body.input.slice(2), [
      { type: 'function_call_output', call_id: 'c1', output: [text(RESULT), text(RECEIPT.label), file(RECEIPT)] },
      { type: 'function_call_output', call_id: 'c2', output: '{"total":{"entries":0}}' }
    ]);
  });

  test('gemini: inside the function response from Gemini 3 on, behind all of them before - and when it refuses the first', async () => {
    const answers = [{ id: 'c1', name: 'receipts', response: JSON.parse(RESULT) }, { id: 'c2', name: 'money', response: { total: { entries: 0 } } }];
    const { text, file } = SERVICES.gemini;
    const nested = await looked('gemini', [RECEIPT], { model: 'gemini-3.1-pro-preview' });
    assert.deepEqual(nested.contents[2], {
      role: 'user',
      parts: [
        { functionResponse: { ...answers[0], parts: [{ inlineData: { displayName: RECEIPT.name, mimeType: RECEIPT.type, data: RECEIPT.data } }] } },
        { functionResponse: answers[1] }
      ]
    });
    const behind = [...answers.map((functionResponse) => ({ functionResponse })), file(RECEIPT), text('The files above, in order: Receipt 3f2a9c10')];
    assert.deepEqual((await looked('gemini', [RECEIPT])).contents[2].parts, behind);
    assert.deepEqual((await looked('gemini', [RECEIPT], { model: 'gemini-3-flash', leaveOut: ['nestedFiles'] })).contents[2].parts, behind);
    const refused = adapterFor('gemini').refused(
      { ok: false, status: 400, text: 'Multimodal function responses are not supported for this model', sent: { images: true, nestedFiles: true } },
      { tools: [], leaveOut: new Set() }, { lookedUp: true }
    );
    assert.deepEqual(refused, { part: 'nestedFiles', remember: true });
  });

  test('custom: tool messages stay text, their files follow in a message of their own', async () => {
    const body = await looked('custom', [RECEIPT]);
    const { text, file } = SERVICES.custom;
    assert.deepEqual(body.messages.slice(3), [
      { role: 'tool', tool_call_id: 'c1', content: RESULT },
      { role: 'tool', tool_call_id: 'c2', content: '{"total":{"entries":0}}' },
      { role: 'user', content: [text('The files these lookups opened:'), text(RECEIPT.label), file(RECEIPT)] }
    ]);
    // Without files nothing is added
    assert.equal((await looked('custom', [])).messages.length, 5);
  });

  test('files of a lookup its model does not read are only named, in every service', async () => {
    const named = 'Receipt 3f2a9c10 (not shown: this AI model does not read pictures)';
    const options = { leaveOut: ['images'] };
    assert.deepEqual((await looked('anthropic', [RECEIPT], options)).messages[2].content[0].content, [{ type: 'text', text: RESULT }, { type: 'text', text: named }]);
    assert.deepEqual((await looked('openai', [RECEIPT], options)).input[2].output, [{ type: 'input_text', text: RESULT }, { type: 'input_text', text: named }]);
    assert.deepEqual((await looked('gemini', [RECEIPT], options)).contents[2].parts.slice(2), [{ text: named }]);
    assert.deepEqual((await looked('gemini', [RECEIPT], { ...options, model: 'gemini-3-flash' })).contents[2].parts.slice(2), [{ text: named }]);
    assert.deepEqual((await looked('custom', [RECEIPT], options)).messages[5].content, [{ type: 'text', text: 'The files these lookups opened:' }, { type: 'text', text: named }]);
  });
});
