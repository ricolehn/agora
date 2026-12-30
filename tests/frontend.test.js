// Static checks of the web app (web/, no browser): texts, the page shell, the service worker and referenced files;
// and the pure modules the app shares with these tests (web/src/lib: TypeScript that Node runs as it is - erasable
// syntax only, relative imports with their .ts ending, both checked by web/tsconfig.json). The app's TypeScript, its
// Solid rules and its build are checked by `npm run check`, `npm run lint` and `npm run build` in web/ (CI runs them).
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const { REPO_ROOT, tempDir } = require('./helpers');

const WEB = path.join(REPO_ROOT, 'web');
const read = (file) => fs.readFileSync(path.join(WEB, file), 'utf8');
const lib = (name) => import(pathToFileURL(path.join(WEB, 'src', 'lib', name)).href);

/** Every source file of the app (the TypeScript under web/src). */
function sourceFiles(dir = path.join(WEB, 'src')) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}
/** The app's stylesheets (Tailwind entry and the few feature stylesheets). */
function cssFiles(dir = path.join(WEB, 'src')) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? cssFiles(full) : entry.name.endsWith('.css') ? [full] : [];
  });
}
const sources = sourceFiles().map((file) => ({ file: path.relative(WEB, file), text: fs.readFileSync(file, 'utf8') }));
const html = read('index.html');

// en.json must be valid; translations are optional and only used to spot translated text in the code
const locales = { en: JSON.parse(read('src/locales/en.json')) };
for (const file of fs.readdirSync(path.join(WEB, 'src', 'locales')).filter((f) => f.endsWith('.json') && f !== 'en.json')) {
  try { locales[path.basename(file, '.json')] = JSON.parse(read(`src/locales/${file}`)); } catch { /* a broken translation is not the tests' business */ }
}

/** t('key', 'fallback') and tHtml('key', 'fallback') calls in the code: [key, fallback (or null), file]. */
function textCalls() {
  const calls = [];
  for (const { file, text } of sources) {
    for (const m of text.matchAll(/\bt(?:Html)?\(\s*(['"`])([\w.-]+)\1(?:\s*,\s*(['"])((?:(?!\3)[^\\]|\\.)*)\3)?/g)) {
      calls.push([m[2], m[4] === undefined ? null : m[4].replace(/\\(.)/g, '$1'), file]);
    }
  }
  return calls;
}

describe('web app', () => {
  test('the service worker template parses once the build filled it in', (t) => {
    const worker = read('sw.template.js').replace('__CACHE_VERSION__', 'test').replace('__PRECACHE_LIST__', JSON.stringify(['./', './index.html']));
    const copy = path.join(tempDir(t, 'agora-frontend-'), 'sw.js');
    fs.writeFileSync(copy, worker);
    const result = spawnSync(process.execPath, ['--check', copy], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(worker, /\/api\//, 'API answers are never cached');
  });

  // English (en.json) is the source of truth and has to be complete. Translations are not checked: like in most
  // open source projects they may be partial, untranslated texts are simply left empty and show in English.
  test('English, the source language, has a text for every key and no key twice', () => {
    assert.deepEqual(Object.entries(locales.en).filter(([, v]) => typeof v !== 'string' || !v.trim()).map(([k]) => k), [], 'empty texts in en.json');
    const counts = {};
    for (const m of read('src/locales/en.json').matchAll(/^\s*"((?:[^"\\]|\\.)+)"\s*:/gm)) counts[m[1]] = (counts[m[1]] || 0) + 1;
    assert.deepEqual(Object.keys(counts).filter((key) => counts[key] > 1), [], 'keys that appear twice in en.json (JSON.parse keeps only the last one)');
  });

  test('every translation key used in the code exists in English (the source language)', () => {
    const used = new Set(textCalls().map(([key]) => key));
    assert.ok(used.size > 100, 'found the keys');
    assert.deepEqual([...used].filter((k) => !(k in locales.en)).sort(), []);
  });

  test('the code is written in English: fallbacks are the English texts', () => {
    // t('key', 'fallback') is what readers of the code see (a fallback that lags behind an edited English text is
    // fine; one in another language is not)
    const translated = [];
    for (const [key, fallback, file] of textCalls()) {
      if (fallback === null) continue;
      for (const [lang, texts] of Object.entries(locales)) {
        if (lang !== 'en' && texts[key] === fallback && locales.en[key] !== fallback) translated.push(`${file}: ${key} (${lang}): ${fallback}`);
      }
    }
    assert.deepEqual(translated, [], 't() fallbacks must be the English text');
    assert.match(html, /<html[^>]*\slang="en"/);
  });

  test('the page: base address for deep paths, one title (link previews replace it), the theme before the first paint', () => {
    assert.ok(html.includes('<base href="/">'), 'pages have their own paths (/events/...): files are found from the root');
    assert.equal((html.match(/<title>[^<]*<\/title>/g) || []).length, 1, 'backend/server.js replaces the title of a shared event');
    const themeScript = html.indexOf("localStorage.getItem('agora-theme')");
    assert.ok(themeScript > 0 && themeScript < html.indexOf('</head>'), 'the dark theme is set before the body is painted');
    assert.ok(html.includes('/assets/config.js'), 'the instance configuration is loaded beside the app');
  });

  test('signing out leaves nothing of the session behind for the next person on the device', () => {
    const auth = read('src/app/auth.ts');
    const start = auth.indexOf('export async function logout()');
    const logout = auth.slice(start, auth.indexOf('\n}\n', start));
    assert.ok(start > 0, 'found logout()');
    // the AI chat, the last open conversation and the loaded lists used to stay in the page for the next account
    assert.match(logout, /location\.reload\(\)/);
    // pushes are sent per device: unsubscribed while the token still works, before signOut
    assert.ok(logout.indexOf('beforeSignOutHooks') > 0 && logout.indexOf('beforeSignOutHooks') < logout.indexOf('signOut('));
    assert.ok(sources.some(({ text }) => /onBeforeSignOut\(/.test(text) && /unsubscribe/i.test(text)), 'this device\'s push subscription is removed before signing out');
  });

  test('files referenced by the page and the manifest exist', () => {
    const exists = (file) => {
      const clean = file.replace(/^\.?\//, '');
      return [path.join(WEB, clean), path.join(WEB, 'public', clean)].some((candidate) => fs.existsSync(candidate));
    };
    // Only files (with an extension); /assets/config.js is written by the server for each instance
    const pageFiles = [...html.matchAll(/(?:src|href)="(?!https?:|data:|#|mailto:)([^"?#]+\.\w+)/g)].map((m) => m[1]).filter((file) => file !== '/assets/config.js');
    const manifestFiles = (JSON.parse(read('public/manifest.json')).icons || []).map((icon) => icon.src);
    const all = [...pageFiles, ...manifestFiles];
    assert.ok(all.length > 4, 'found the references');
    assert.deepEqual(all.filter((file) => !exists(file)), []);
  });
});

describe('songbook (web/src/lib/songbook.ts)', () => {
  const load = () => lib('songbook.ts');

  test('semitones between two keys, like the song page counts them', async () => {
    const { keySteps } = await load();
    assert.equal(keySteps('G', 'A'), 2);
    assert.equal(keySteps('G', 'F'), -2);
    assert.equal(keySteps('A', 'Ab'), -1);
    assert.equal(keySteps('C', 'F#'), -6);
    assert.equal(keySteps('Em', 'Gm'), 3);
    assert.equal(keySteps('G', 'G'), 0);
    assert.equal(keySteps('x', 'G'), null);
  });

  test('only real chords are chords: words in brackets stay text', async () => {
    const { parseChord } = await load();
    for (const chord of ['G', 'F#m7', 'D/F#', 'Gsus4', 'Cmaj7', 'Bbm', 'A7(b9)', 'Cm(maj7)', 'H7', 'Ddim', 'E5', 'Gadd9']) {
      assert.ok(parseChord(chord), chord);
    }
    for (const text of ['Bridge', 'Chorus', 'N.C.', 'End', 'x', '', 'A'.repeat(40)]) assert.equal(parseChord(text), null, text);
  });

  test('transposing spells the target key: flats for flat keys, sharps otherwise, bass notes too', async () => {
    const { transposeChord, spellingFor, transposedKey } = await load();
    const up = (chord, content, key, steps) => transposeChord(chord, steps, spellingFor(content, key, steps));
    assert.deepEqual(['D', 'G', 'A', 'Bm'].map((c) => up(c, '[D]a', 'D', 1)), ['Eb', 'Ab', 'Bb', 'Cm']);
    assert.deepEqual(['G', 'C', 'D'].map((c) => up(c, '[G]a', 'G', 2)), ['A', 'D', 'E']);
    assert.equal(up('D/F#', '[D]a', 'D', 2), 'E/G#');
    assert.equal(up('Em', '[Em]a', 'Em', 3), 'Gm');
    assert.equal(transposeChord('Bridge', 2, {}), 'Bridge');
    // The key label always matches the chords below it
    assert.equal(transposedKey('G', '[G]x', 1), 'Ab');
    assert.equal(transposedKey('', '[G]x', 1), '');
  });

  test('German notation: B is Bb, H is B, and stays German', async () => {
    const { transposeChord, spellingFor } = await load();
    const spelling = spellingFor('[F]a [B]b [H]c', 'F', 2);
    assert.deepEqual(['F', 'B', 'C', 'H'].map((c) => transposeChord(c, 2, spelling)), ['G', 'C', 'D', 'C#']);
    assert.equal(transposeChord('C', 11, spellingFor('[C]a [H]b', 'C', 11)), 'H');
  });

  test('lines: sections, ChordPro directives, notes, chord-only lines and words that keep their chord', async () => {
    const { parseSong } = await load();
    const song = '# Verse 1\n[G]Amazing [D]grace\n\n\n[Bridge]\n{capo: 2}\n{c: Chorus}\n{soc}\n> twice\n[G] [D]';
    assert.deepEqual(parseSong(song).map((l) => l.type), ['section', 'chords', 'gap', 'section', 'section', 'section', 'note', 'chords']);
    // Without chords a line of chords alone disappears; {capo} never becomes a heading
    assert.deepEqual(parseSong(song, { chords: false }).map((l) => l.type), ['section', 'text', 'gap', 'section', 'section', 'section', 'note']);
    assert.deepEqual(parseSong('Ama[G]zing [D]grace')[0].words, [[{ chord: null, text: 'Ama' }, { chord: 'G', text: 'zing ' }], [{ chord: 'D', text: 'grace' }]]);
  });

  test('rendering escapes everything and a crafted line cannot hang the page', async () => {
    const { renderSongHtml } = await load();
    const html = renderSongHtml('[G]<img src=x onerror=alert(1)> & [C]"x"\n# <b>\n{c: <i>}');
    assert.ok(!html.includes('<img') && !html.includes('<b>') && !html.includes('<i>'));
    const started = Date.now();
    renderSongHtml(`{c${' '.repeat(19990)}x\n[${'A'.repeat(19990)}]\n${' '.repeat(19990)}x`);
    assert.ok(Date.now() - started < 500, `took ${Date.now() - started} ms`);
  });

  test('search ignores chords, case and accents', async () => {
    const { searchText, normalizeSearch } = await load();
    const text = searchText({ title: 'Herr, ich komme zu Dir', artist: 'Zoë Müller', content: '[G]Amazing [D]grace', ccli: '22025' });
    for (const query of ['Amazing grace', 'ZOE MULLER', 'zoë', '22025', 'komme zu dir']) assert.ok(text.includes(normalizeSearch(query)), query);
    assert.ok(!text.includes('[g]'));
  });
});

describe('AI reply steps (web/src/lib/aiReply.ts)', () => {
  const load = () => lib('aiReply.ts');

  test('the live title: the newest heading of the thoughts, else the newest sentence, without filler words', async () => {
    const { liveTitle } = await load();
    assert.equal(liveTitle('**Checking the expenses**\n\nI look at December.\n\n**Calculating monthly expenses**\n\nThe totals per'), 'Calculating monthly expenses');
    assert.equal(liveTitle('## Finding Nick in the members\nHe joined'), 'Finding Nick in the members');
    assert.equal(liveTitle('Okay, the user asks about Christmas. Let me check the December expenses.'), 'Let me check the December expenses');
    assert.equal(liveTitle('Gut, jetzt rechne ich die Monatsausgaben zusammen.'), 'Jetzt rechne ich die Monatsausgaben zusammen');
    assert.equal(liveTitle('- Check the expenses of December\n- Check the totals of every year'), 'Check the totals of every year');
    assert.equal(liveTitle('   \n '), '');
    // A sentence that says nothing gives no title: the one before it stays
    assert.equal(liveTitle('I check the books first. Hmm. Yes.'), 'I check the books first');
    const long = liveTitle(`Now I compare ${'every single payment of every member '.repeat(4)}since 2019.`);
    assert.ok(long.length <= 72 && long.endsWith('…'), long);
    assert.ok(liveTitle('Now I compare every single payment of every member since 2019.', { max: 30 }).length <= 30);
  });

  test('while the thoughts come in, only what is finished gives a title - it never writes itself letter by letter', async () => {
    const { liveTitle } = await load();
    const live = (text) => liveTitle(text, { settled: false });
    // A heading counts when its line is over
    assert.equal(live('**Und'), '');
    assert.equal(live('**Understanding the question**'), '');
    assert.equal(live('**Understanding the question**\n'), 'Understanding the question');
    assert.equal(live('**Understanding the question**\n\nThe person wants to know what the services cost. I should'), 'Understanding the question');
    assert.equal(live('**Checking the expenses**\n\nI look at December.\n\n**Calculating monthly'), 'Checking the expenses');
    assert.equal(live('## Finding Nick in the mem'), '');
    // Bold words at the start of a line are no heading
    assert.equal(live('I look at the members first.\n**Important** is the'), 'I look at the members first');
    // A sentence counts when the next one has begun
    assert.equal(live('I need the yearly'), '');
    assert.equal(live('I need the yearly totals.'), '');
    assert.equal(live('I need the yearly totals. Then I'), 'I need the yearly totals');
    assert.equal(live('I need the yearly totals. Then I compare them with the budget'), 'I need the yearly totals');
    assert.equal(live('I need the yearly totals. Then I compare them with the budget. Af'), 'Then I compare them with the budget');
    assert.equal(live('I need the yearly totals.\n'), 'I need the yearly totals');
    // A full stop inside a number or an abbreviation ends nothing
    assert.equal(live('The candles cost 3.'), '');
    assert.equal(live('The candles cost 3.50 euros, e.g. the red ones. Next'), 'The candles cost 3.50 euros, e.g. the red ones');
    // The same text as it grows: the title only changes from one finished title to the next
    const thought = 'Okay, the user asks about Christmas. Let me check the December expenses. Then I add them up per year.';
    const titles = new Set();
    for (let length = 1; length <= thought.length; length += 1) titles.add(live(thought.slice(0, length)));
    assert.deepEqual([...titles], ['', 'The user asks about Christmas', 'Let me check the December expenses']);
    assert.equal(liveTitle(thought), 'Then I add them up per year', 'complete, the last sentence counts as well');
  });

  test('the steps: thoughts per round, text before a lookup becomes a note, lookups get what they found', async () => {
    const { createReplyWork, splitAiThinking } = await load();
    const work = createReplyWork();
    for (const part of [
      { reasoning: 'Die Zusammenfassung reicht nicht.' },
      { content: 'Ich schaue nach.' },
      { lookup: { id: 1, tool: 'expenses', step: 'Suche die Weihnachtskosten' } },
      { lookupDone: { id: 1, count: 3, unit: 'entries', eur: 57.85 } },
      { reasoning: '\n\n' }, { reasoning: 'Drei Einträge.' },
      { content: '\n\n' }, { content: 'Zusammen 57,85 €.' }
    ]) work.add(part);
    assert.deepEqual(work.steps, [
      { kind: 'thought', text: 'Die Zusammenfassung reicht nicht.' },
      { kind: 'note', text: 'Ich schaue nach.' },
      { kind: 'lookup', lookup: { id: 1, tool: 'expenses', step: 'Suche die Weihnachtskosten' }, done: { id: 1, count: 3, unit: 'entries', eur: 57.85 } },
      { kind: 'thought', text: '\n\nDrei Einträge.' }
    ]);
    assert.equal(splitAiThinking(work.content).answer, 'Zusammen 57,85 €.');
    assert.equal(work.lookups, 1);

    // <think> blocks in the text (models without a reasoning field) go into the steps as thoughts
    const inline = createReplyWork();
    for (const part of [{ content: '<think>Erst nachschlagen.</think>Moment.' }, { lookup: { id: 1, tool: 'members' } }]) inline.add(part);
    assert.deepEqual(inline.steps.map((step) => [step.kind, step.text]), [['thought', 'Erst nachschlagen.'], ['note', 'Moment.'], ['lookup', undefined]]);
  });

  test('a lookup is named in the model\'s words when it gave some, else by what it reads; what it found is counted', async () => {
    const { lookupTitle, lookupWhat, lookupFound, liveLabel, createReplyWork } = await load();
    const lookup = { id: 2, tool: 'expenses', from: '2019', to: '2024', about: 'Christmas' };
    assert.equal(lookupWhat(lookup), 'expenses 2019–2024 “Christmas”');
    assert.equal(lookupWhat({ tool: 'members', from: '2019' }), 'members since 2019');
    assert.equal(lookupWhat({ tool: 'something new' }), 'data');
    assert.equal(lookupTitle(lookup), 'expenses 2019–2024 “Christmas”');
    assert.equal(lookupTitle({ ...lookup, step: '  finding   Nick in the members ' }), 'Finding Nick in the members');
    assert.equal(lookupFound({ count: 3, unit: 'entries', eur: 57.85 }), '3 entries · 57.85 €');
    assert.equal(lookupFound({ count: 1, unit: 'events', cut: true }), '1 event · shortened');
    assert.equal(lookupWhat({ tool: 'receipts', about: 'Baumarkt' }), 'receipts “Baumarkt”');
    assert.equal(lookupFound({ count: 1, unit: 'receipts' }), '1 receipt');
    assert.equal(lookupFound({ count: 4, unit: 'receipts' }), '4 receipts');
    assert.equal(lookupFound({ error: 'forbidden' }), 'not allowed');
    assert.equal(lookupFound({ error: 'something' }), 'failed');
    assert.equal(lookupFound(null), '');

    // The live line: the lookup it is on (also while it reads the result), then the newest thought - once it has a
    // finished title (the thoughts that are still coming in may be in the middle of one)
    const work = createReplyWork();
    assert.equal(liveLabel(work), '');
    work.add({ reasoning: '**Reading the question**' });
    assert.equal(liveLabel(work), '', 'the heading may still grow');
    work.add({ reasoning: '\n\nThe person asks' });
    assert.equal(liveLabel(work), 'Reading the question');
    work.add({ lookup: { ...lookup, step: 'Suche die Weihnachtskosten' } });
    assert.equal(liveLabel(work), 'Suche die Weihnachtskosten');
    work.add({ lookupDone: { id: 2, count: 3, unit: 'entries' } });
    assert.equal(liveLabel(work), 'Suche die Weihnachtskosten');
    work.add({ reasoning: 'Jetzt rechne ich die Summe pro Jahr aus.' });
    assert.equal(liveLabel(work), 'Suche die Weihnachtskosten', 'the lookup stays until the new thought has a title');
    work.add({ reasoning: ' Dann vergleiche' });
    assert.equal(liveLabel(work), 'Jetzt rechne ich die Summe pro Jahr aus');
    assert.equal(liveLabel(work, 'Prüfe die Mitglieder. Dann'), 'Prüfe die Mitglieder');
    assert.equal(liveLabel(work, 'Prüfe die Mitgl'), 'Jetzt rechne ich die Summe pro Jahr aus', 'a <think> block without a finished sentence yet');

    // Thoughts that are over count in full: a lookup or the text of the round follows them
    const over = createReplyWork();
    over.add({ reasoning: '**Reading the question**' });
    over.add({ content: 'Moment.' });
    assert.equal(liveLabel(over), 'Reading the question');
    over.add({ lookup: { id: 1, tool: 'members' } });
    over.add({ reasoning: 'Nick ist seit 2019 dabei.' });
    over.add({ content: 'Nick' });
    assert.equal(liveLabel(over), 'Nick ist seit 2019 dabei');
  });

  test('the titles of the live line are paced: each stays long enough to be read, of those in between only the newest shows', async () => {
    const { createTitlePacer, readingTime } = await load();
    // A short title stays about a second and a half, a long sentence longer - but none for ever
    assert.equal(readingTime('Adding up each year'), 1400);
    assert.ok(readingTime('I will look up the expenses from 2021 to 2025 with those words') > 2000);
    assert.equal(readingTime('x'.repeat(500)), 2600);
    // A clock of its own: [advance] lets the time pass and runs what is due
    let time = 0;
    let timers = [];
    const advance = (ms) => {
      const until = time + ms;
      for (;;) {
        const due = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((timer) => timer !== due);
        time = due.at;
        due.run();
      }
      time = until;
    };
    const clock = { now: () => time, later: (run, ms) => { const timer = { at: time + ms, run }; timers.push(timer); return timer; }, cancel: (timer) => { timers = timers.filter((entry) => entry !== timer); } };
    const shown = [];
    const pacer = createTitlePacer((title, tag) => shown.push([time, title, tag]), { minShown: 1000, ...clock });

    assert.equal(pacer.title, null);
    pacer.want('Thinking', { tag: true });
    assert.deepEqual(shown, [[0, 'Thinking', true]], 'the first title shows at once');
    assert.equal(pacer.title, 'Thinking');
    assert.equal(pacer.tag, true);

    // Titles that come faster than they can be read: the first waits its turn, the ones in between are left out
    advance(300);
    pacer.want('Reading the question', { tag: true });
    advance(300);
    pacer.want('Checking the expenses', { tag: true });
    pacer.want('Checking the expenses', { tag: true });
    advance(300);
    pacer.want('Adding up each year', { tag: true });
    assert.equal(shown.length, 1);
    advance(100);
    assert.deepEqual(shown[1], [1000, 'Adding up each year', true]);
    assert.equal(timers.length, 0);

    // After its time a title is replaced at once; asking for the one that shows changes nothing
    advance(2500);
    pacer.want('Adding up each year', { tag: true });
    pacer.want('Writing the answer', { tag: true });
    assert.deepEqual(shown[2], [3500, 'Writing the answer', true]);
    assert.equal(shown.length, 3);

    // [hold]: how long the title before stays for this one
    advance(100);
    pacer.want('Finding Nick', { tag: true, hold: 400 });
    advance(299);
    assert.equal(shown.length, 3);
    advance(1);
    assert.deepEqual(shown[3], [3900, 'Finding Nick', true]);

    // [delay]: "Thought" has to be wanted for a while - text before a lookup is no answer, and then it never shows
    advance(2000);
    pacer.want('Thought', { tag: false, delay: 700 });
    advance(500);
    pacer.want('Thought', { tag: false, delay: 700 });
    pacer.want('Looking up the members', { tag: true });
    advance(1000);
    assert.deepEqual(shown[4], [6400, 'Looking up the members', true]);
    assert.equal(shown.length, 5);
    advance(1000);
    pacer.want('Thought', { tag: false, delay: 700 });
    advance(699);
    pacer.want('Thought', { tag: false, delay: 700 });
    assert.equal(shown.length, 5, 'asked again, the wait does not start anew');
    advance(1);
    assert.deepEqual(shown[5], [9100, 'Thought', false]);
    assert.equal(pacer.tag, false);

    // The same words with another tag are another title; without a hold it shows at once (the reply is complete)
    pacer.want('Thought', { tag: true, hold: 0 });
    assert.deepEqual(shown[6], [9100, 'Thought', true]);

    // A title that waits is forgotten when the one that shows is wanted again, or when the pacer stops
    pacer.want('Something else', { tag: true });
    pacer.want('Thought', { tag: true });
    advance(5000);
    pacer.want('Too late', { tag: true });
    assert.equal(shown.length, 8);
    pacer.want('Never', { tag: true });
    pacer.stop();
    advance(5000);
    assert.equal(shown.length, 8);
    assert.equal(timers.length, 0);
  });
});

// The points of an SVG path ("M x y C x y x y x y …"): every number pair in order
const pathPoints = (d) => [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0])).reduce((pairs, value, i, all) => (i % 2 ? pairs : [...pairs, [value, all[i + 1]]]), []);
/** Every url(#…) of an SVG's markup points to an id of the same markup. */
const ownReferences = (markup) => [...markup.matchAll(/url\(#([^)]+)\)/g)].every((m) => markup.includes(`id="${m[1]}"`));

describe('files and stored conversations of the AI chat (web/src/lib/aiFiles.ts)', () => {
  const load = () => lib('aiFiles.ts');
  const MB = 1024 * 1024;

  test('what the server says about its assistant; a server of an earlier version has the chat it had', async () => {
    const { aiStatusOf, NO_AI } = await load();
    const limits = { images: true, pdf: false, perQuestion: 3, imageBytes: 5 * MB, pdfBytes: 9 * MB, totalBytes: 10 * MB };
    assert.deepEqual(aiStatusOf({ enabled: true, conversations: true, files: limits }), { enabled: true, conversations: true, files: limits });
    // Before DRAGON BONE CATACOMBS
    assert.deepEqual(aiStatusOf({ enabled: true }), { enabled: true, conversations: false, files: null });
    for (const answer of [null, undefined, {}, { error: 'Unauthorized' }, { enabled: 'yes' }]) assert.deepEqual(aiStatusOf(answer), NO_AI);
    // A model that reads neither: there is nothing to attach
    assert.equal(aiStatusOf({ enabled: true, conversations: true, files: { ...limits, images: false } }).files, null);
    // Limits that are missing or make no sense
    assert.deepEqual(aiStatusOf({ enabled: true, files: { images: true, pdf: true, perQuestion: 0, imageBytes: '7' } }).files,
      { images: true, pdf: true, perQuestion: 5, imageBytes: 7 * MB, pdfBytes: 20 * MB, totalBytes: 20 * MB });
  });

  test('pictures and PDFs are taken, told by their type - by their name where the browser knows none', async () => {
    const { aiFileKind, acceptedFiles } = await load();
    const kinds = (files) => files.map(([name, type]) => aiFileKind({ name, type }));
    assert.deepEqual(kinds([['a.jpg', 'image/jpeg'], ['b', 'image/png'], ['IMG_1.HEIC', ''], ['c.heif', undefined], ['scan.jpeg', '']]), Array(5).fill('image'));
    assert.deepEqual(kinds([['offer.pdf', 'application/pdf'], ['Offer.PDF', ''], ['offer', 'Application/PDF']]), Array(3).fill('pdf'));
    // The type counts, not the name
    assert.deepEqual(kinds([['table.xlsx', 'application/vnd.ms-excel'], ['photo.jpg', 'text/html'], ['offer.pdf', 'application/zip'], ['notes', ''], [undefined, undefined]]), Array(5).fill(null));
    assert.equal(acceptedFiles({ images: true, pdf: true }), 'image/*,.heic,.heif,application/pdf,.pdf');
    assert.equal(acceptedFiles({ images: true, pdf: false }), 'image/*,.heic,.heif');
    assert.equal(acceptedFiles({ images: false, pdf: true }), 'application/pdf,.pdf');
    assert.equal(acceptedFiles({ images: false, pdf: false }), '');
  });

  test('a picture is made smaller to its longer side, never larger', async () => {
    const { fitInside } = await load();
    assert.deepEqual(fitInside(4032, 3024, 2576), { width: 2576, height: 1932 });
    assert.deepEqual(fitInside(3024, 4032, 2576), { width: 1932, height: 2576 });
    assert.deepEqual(fitInside(800, 600, 2576), { width: 800, height: 600 });
    assert.deepEqual(fitInside(1000, 700, Infinity), { width: 1000, height: 700 });
    // A strip stays a strip
    assert.deepEqual(fitInside(20000, 3, 2000), { width: 2000, height: 1 });
  });

  test('when a conversation went on last: by the days of the calendar, over the turn of the year too', async () => {
    const { daysAgo } = await load();
    const now = new Date(2027, 0, 1, 0, 30);
    assert.equal(daysAgo(new Date(2027, 0, 1, 0, 5), now), 'today');
    assert.equal(daysAgo(new Date(2026, 11, 31, 23, 59), now), 'yesterday');
    assert.equal(daysAgo(new Date(2026, 11, 30, 12, 0), now), 'earlier');
    assert.equal(daysAgo(new Date(2027, 2, 27, 23, 0), new Date(2027, 2, 29, 0, 10)), 'year');
    // The clocks change on 28 March 2027: that day has 23 hours
    assert.equal(daysAgo(new Date(2027, 2, 28, 0, 10), new Date(2027, 2, 29, 0, 10)), 'yesterday');
  });
});

describe('the assistant\'s sign (web/src/lib/aiSign.ts), as in the Android app', () => {
  const load = () => lib('aiSign.ts');

  test('a soft form at rest is a true circle; moving, its points keep their directions and only move in and out', async () => {
    const { softFormPath } = await load();
    // Seven curves; at rest every point - also halfway along each curve - lies on the circle
    const still = pathPoints(softFormPath(50, 50, 40, 3.2, 0, 1.3));
    assert.equal(still.length, 1 + 7 * 3);
    const bezier = (p0, c1, c2, p3, s) => [0, 1].map((k) => (1 - s) ** 3 * p0[k] + 3 * (1 - s) ** 2 * s * c1[k] + 3 * (1 - s) * s * s * c2[k] + s ** 3 * p3[k]);
    for (let i = 0; i < 7; i += 1) {
      const [p0, c1, c2, p3] = [still[i * 3], still[i * 3 + 1], still[i * 3 + 2], still[i * 3 + 3]];
      for (const point of [p3, bezier(p0, c1, c2, p3, 0.5)]) assert.ok(Math.abs(Math.hypot(point[0] - 50, point[1] - 50) - 40) < 0.15, `curve ${i}: ${point}`);
    }
    const ends = (t) => pathPoints(softFormPath(50, 50, 40, t, 0.12, 4.1)).filter((_, i) => i === 0 || i % 3 === 0).slice(0, 7);
    const [now, later] = [ends(2), ends(2.7)];
    for (let i = 0; i < 7; i += 1) {
      const angle = (p) => Math.atan2(p[1] - 50, p[0] - 50);
      assert.ok(Math.abs(angle(now[i]) - angle(later[i])) < 0.01, `point ${i} keeps its direction`);
      for (const p of [now[i], later[i]]) assert.ok(Math.abs(Math.hypot(p[0] - 50, p[1] - 50) - 40) <= 40 * 0.12 + 0.01, `point ${i} stays near its circle`);
    }
    assert.notDeepEqual(now, later, 'the outline changes');
  });

  test('sand behind up right, lagoon in front down left; the halo only for large signs and while it thinks', async () => {
    const { signFrame } = await load();
    const middle = (form) => [(form.x1 + form.x2) / 2, (form.y1 + form.y2) / 2];
    for (const t of [0, 7.5, 33]) {
      const frame = signFrame(t);
      const [back, front] = [middle(frame.back), middle(frame.front)];
      assert.ok(back[0] > 50 && back[1] < 50, `t ${t}: sand ${back}`);
      assert.ok(front[0] < 50 && front[1] > 50, `t ${t}: lagoon ${front}`);
      // The light falls from the upper left: each form's gradient starts up left of its middle
      for (const form of [frame.back, frame.front]) assert.ok(form.x1 < form.x2 && form.y1 < form.y2);
    }
    assert.equal(signFrame(4).halo.strength, 0);
    assert.equal(signFrame(4, 0, true).halo.strength, 0.25);
    assert.ok(Math.abs(signFrame(4, 1, true).halo.strength - 1.2) < 1e-9);
    for (const energy of [0, 0.5, 1]) {
      const { stops, r } = signFrame(2.1, energy, true).halo;
      assert.ok(r > 50 && stops[0] > 0 && stops[0] < stops[1] && stops[1] < 1, `${energy}: ${stops} ${r}`);
    }
  });

  test('its pace eases: calm it runs, thinking it runs 2.4 times as fast, resting it slows down and stops', async () => {
    const { createSignMotion, fastOutSlowIn } = await load();
    assert.equal(fastOutSlowIn(0), 0);
    assert.equal(fastOutSlowIn(1), 1);
    const curve = [0.1, 0.3, 0.5, 0.7, 0.9].map(fastOutSlowIn);
    assert.ok(curve.every((y, i) => i === 0 || y > curve[i - 1]) && curve[2] > 0.7, `${curve}`);
    const motion = createSignMotion(5);
    let now = 0;
    const run = (ms) => {
      let last;
      for (let step = 0; step < ms; step += 16) last = motion.advance((now += 16));
      return last;
    };
    run(16);
    const calm = run(1000);
    assert.ok(Math.abs(calm.time - 5 - 1) < 0.05 && calm.moving && calm.energy === 0, JSON.stringify(calm));
    motion.set('thinking', now);
    const easing = run(1400);
    assert.ok(easing.energy === 1, 'lively after 0.9 s');
    const fast = run(1000);
    assert.ok(Math.abs(fast.time - easing.time - 2.4) < 0.05, `${fast.time - easing.time}`);
    motion.set('resting', now);
    const slowing = run(700);
    assert.ok(slowing.moving && slowing.energy < 1);
    const rested = run(800);
    assert.equal(rested.moving, false);
    assert.equal(run(1000).time, rested.time, 'at rest it stays');
    // Out of sight for a while: no jump when it is seen again
    motion.set('calm', now);
    run(1500);
    const before = motion.time;
    motion.advance((now += 60000));
    assert.ok(motion.time - before <= 0.1);
  });

  test('every sign has gradients of its own; still signs and glow are marked for the page', async () => {
    const { aiSignMarkup } = await load();
    const [one, two] = [aiSignMarkup({ size: 28, seed: 7.3 }), aiSignMarkup({ size: 76 })];
    for (const markup of [one, two]) assert.ok(ownReferences(markup), markup);
    const ids = (markup) => [...markup.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(ids(one).filter((id) => ids(two).includes(id)).length, 0);
    assert.match(one, /--ai-sign-size: 28px/);
    assert.doesNotMatch(one, /data-glow/);
    assert.match(two, /data-glow/, 'large signs glow at rest');
    assert.match(aiSignMarkup({ size: 132, still: true, glow: false }), /data-still/);
    // The halo: plain numbers every browser draws - its stops at full strength (polish.css), the circle's opacity how
    // much of it shows (no calc() in stop-opacity, which not every browser takes there)
    const haloOpacity = (markup) => Number(/class="ai-sign-halo"[^>]* opacity="([\d.]+)"/.exec(markup)[1]);
    assert.equal(haloOpacity(one), 0, 'a small sign at rest has no halo');
    assert.equal(haloOpacity(two), 0.21, 'a large one a soft one (0.25 of 1.2)');
    const styled = sources.map(({ text }) => text).concat(cssFiles().map((file) => fs.readFileSync(file, 'utf8'))).filter((text) => text.includes('ai-sign-halo'));
    assert.ok(styled.length > 0, 'found the styles of the sign');
    for (const text of styled) assert.doesNotMatch(text, /stop-opacity:\s*calc/);
  });
});

describe('motifs and painted fields (web/src/lib/motifs.ts), as in the Android app', () => {
  const load = () => lib('motifs.ts');

  test('each motif draws with its own gradients only, however many are on the page', async () => {
    const { motifSvg, MOTIF_SEEDS } = await load();
    const all = Object.keys(MOTIF_SEEDS).map((motif) => motifSvg(motif));
    for (const markup of all) {
      assert.ok(ownReferences(markup), markup.slice(0, 200));
      assert.match(markup, /^<svg class="motif" viewBox="0 0 100 100"/);
    }
    const ids = all.flatMap((markup) => [...markup.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(motifSvg('unknown').includes('<path'), true, 'an unknown motif is a document');
  });

  test('a document takes the colour of its kind; colours mix like the app\'s (Oklab)', async () => {
    const { motifSvg, mixColor } = await load();
    assert.equal(mixColor('#000000', '#ffffff', 0.5), '#636363');
    assert.equal(mixColor('#4a7fd6', '#4a7fd6', 0.3), '#4a7fd6');
    assert.equal(mixColor('#4a7fd6', '#ffffff', 1), '#ffffff');
    const pdf = motifSvg('document', { accent: '#d6667c' });
    assert.ok(pdf.includes('fill="#d6667c"'), 'the title line');
    assert.ok(pdf.includes(`fill="${mixColor('#d6667c', '#ffffff', 0.62)}"`), 'the lines, lighter');
    assert.ok(pdf.includes(`stop-color="${mixColor('#d6667c', '#ffffff', 0.3)}"`), 'the folded corner');
  });

  test('rounded corners never take more than half an edge', async () => {
    const { roundedPolygon } = await load();
    // A tab's short slope (9 × 9.5) with corners of 7: each corner takes at most half of it
    const points = pathPoints(roundedPolygon([[38, 19], [47, 28.5], [93, 28.5], [93, 83], [7, 83], [7, 19]], 7));
    const edge = Math.hypot(9, 9.5);
    assert.ok(Math.hypot(points[2][0] - 38, points[2][1] - 19) <= edge / 2 + 0.01, `${points[2]}`);
    assert.match(roundedPolygon([[0, 0], [10, 0], [10, 10]], 2), /^M.*Q.*Z$/);
  });

  test('a painted field: its colours, its still forms placed by every name as in the app', async () => {
    const { paintedField, seedOf } = await load();
    // The app's (name.hashCode() and 0xFFFF) / 6553.5
    assert.equal(seedOf(''), 0);
    assert.ok(Math.abs(seedOf('Fotos') - 6.398870832379645) < 1e-12);
    assert.ok(Math.abs(seedOf('Sommerfest 2026') - 0.511635004196231) < 1e-12);
    assert.ok(Math.abs(seedOf('Bühne') - 1.9099717708094912) < 1e-12);
    assert.ok(Math.abs(seedOf('😀 Emoji') - 8.561074235141527) < 1e-12, 'UTF-16 like Java');
    const field = paintedField({ light: '#f6c7a4', deep: '#e0874f', hint: '#f9da9e' }, seedOf('Fotos'), '<i>x</i>', 'media-folder-field');
    assert.match(field, /^<span class="painted-field media-folder-field" style="--field-light: #f6c7a4; --field-deep: #e0874f; --field-hint: #f9da9e">/);
    assert.equal((field.match(/<path class="painted-field-(upper|lower)"/g) || []).length, 2);
    assert.ok(field.endsWith('<i>x</i></span>'));
    assert.notEqual(paintedField({ light: '#fff', deep: '#000' }, 1), paintedField({ light: '#fff', deep: '#000' }, 2), 'another seed, other forms');
    assert.match(paintedField({ light: '#aaaaaa', deep: '#000000' }, 1), /--field-hint: #aaaaaa/, 'without a hint the light tone');
  });
});

describe('donations and expenses (web/src/lib/collections.ts)', () => {
  // The web app's way of changing a list (mutateCollection) against a stand-in server: the current one, or the
  // previous version, which serves while the upgrade waits and takes transactions of people only
  async function againstServer({ previous, refused = previous }) {
    const { createMutateCollection, createIsPreviousServer } = await lib('collections.ts');
    const server = { list: [{ id: 1, amount: 10, name: 'Anna' }] };
    const parts = {
      db: {},
      ref: (database, name) => name,
      apiGet: async () => structuredClone(server.list),
      set: async (name, value) => { server.list = structuredClone(value); },
      runTransaction: async (name, update) => {
        if (refused) throw Object.assign(new Error('Refused (test).'), { status: 400 });
        const next = update(structuredClone(server.list));
        if (next !== undefined) server.list = next;
      },
      // The previous version's status names no API versions
      isPreviousServer: createIsPreviousServer({
        api: '/api',
        fetch: async () => ({ ok: true, json: async () => (previous ? { ready: true, upgrade: { state: 'waiting' } } : { ready: true, apiVersions: [1, 2] }) })
      })
    };
    return { server, mutateCollection: createMutateCollection(parts) };
  }

  test('while the upgrade waits, the previous version takes them too: added, changed and deleted', async () => {
    // It refused every change of the lists with 400 - nothing could be added, changed or deleted at all
    for (const previous of [false, true]) {
      const { server, mutateCollection } = await againstServer({ previous });
      await mutateCollection('donations', (list) => [...list, { id: 2, amount: 25, name: 'Ben' }]);
      await mutateCollection('donations', (list) => list.map((entry) => (entry.id === 2 ? { ...entry, amount: 30 } : entry)));
      await mutateCollection('donations', (list) => list.filter((entry) => entry.id !== 1));
      assert.deepEqual(server.list, [{ id: 2, amount: 30, name: 'Ben' }], previous ? 'on the previous version' : 'on the current server');
    }
  });

  test('a refusal of the current server stands: the list is never written past it', async () => {
    const { server, mutateCollection } = await againstServer({ previous: false, refused: true });
    await assert.rejects(mutateCollection('expenses', (list) => [...list, { id: 3, amount: 5 }]), { status: 400 });
    assert.deepEqual(server.list, [{ id: 1, amount: 10, name: 'Anna' }]);
  });

  test('the app saves its lists this way', () => {
    assert.match(read('src/app/data.ts'), /export const mutateCollection = createMutateCollection\(/);
  });
});

describe('the plan entry card (web/src/lib/plan.ts), as in the Android app', () => {
  const load = () => lib('plan.ts');
  const END = Number.MAX_SAFE_INTEGER;
  // An afternoon from 15:00: its roster and its order of service (the server sends every field of an item)
  const duty = (id, roleName, fields = {}) => ({ id, roleName, status: 'open', ...fields });
  const ADVENT = {
    id: 'advent',
    duties: [
      duty('d1', 'Setup', { assignedUser: 'u-jonas', assignedUserName: 'Jonas Weber', status: 'confirmed' }),
      duty('d2', 'Setup', { assignedUser: 'u-mia', assignedUserName: 'Mia Schneider', status: 'confirmed' }),
      duty('d3', 'Punch stand', { assignedUser: 'u-lena', assignedUserName: 'Lena Hoffmann', status: 'confirmed' }),
      duty('d4', 'Worship', { assignedGroup: 'g-band', assignedGroupName: 'Band', status: 'assigned' }),
      duty('d5', 'Cake buffet', { assignedGroup: 'g-women', assignedGroupName: 'Women\'s circle', status: 'assigned' }),
      duty('d6', 'Tech', { requestedUser: 'u-tim', requestedUserName: 'Tim Becker', status: 'requested' }),
      duty('d7', 'Teardown')
    ]
  };
  const BAND = {
    id: 'band',
    duties: [
      duty('b1', 'Sound & light', { requestedUser: 'u-max', requestedUserName: 'Max Member', status: 'requested' }),
      duty('b2', 'Key service', { assignedUser: 'u-jonas', assignedUserName: 'Jonas Weber', status: 'confirmed' })
    ]
  };
  const item = (id, title, minutes, who, songId = '') => ({ id, title, minutes, who, note: '', songId, songKey: '' });
  const items = [
    item('p1', 'Arrival & punch', 30, 'Punch stand'),
    item('p2', '', 5, 'Worship', 's1'),
    item('p3', '', 5, 'Worship', 's2'),
    item('p4', 'Nativity play of the children', 25, 'Children\'s church'),
    item('p5', 'Coffee & cookies', 45, 'Cake buffet'),
    item('p6', 'Devotion', 15, 'Daniel Krüger'),
    item('p7', 'Gospel choir concert', 30, '')
  ];
  const SONGS = { s1: 'O come, all ye faithful', s2: 'Joy to the world', s3: 'Silent night' };
  const title = (i) => i.title || SONGS[i.songId] || 'Song (no longer in the songbook)';
  const titles = items.map(title);
  const roles = [...new Set(ADVENT.duties.map((d) => d.roleName))];

  test('the slot counts from the start of the event', async () => {
    const { planSlot } = await load();
    // Arrival 30, two songs of 5, the play 25, coffee 45, devotion 15, concert 30 from 15:00
    const slot = planSlot(items, titles, -1, '15:00', 3, 10);
    assert.deepEqual([slot.place, slot.start, slot.end, slot.finish, slot.after, slot.last, slot.moves], [3, '15:40', '15:50', '17:45', 'Joy to the world', false, 10]);
    // A gap before every item and one after the last; the items after the entry move by its minutes
    assert.equal(slot.lines.length, 15);
    assert.deepEqual(slot.lines[0], { kind: 'gap', index: 0, selected: false, time: '15:00' });
    assert.deepEqual(slot.lines[5], { kind: 'item', title: 'Joy to the world', time: '15:35', place: 3, shift: 0 });
    assert.deepEqual(slot.lines[6], { kind: 'gap', index: 3, selected: true, time: '15:40' });
    assert.deepEqual(slot.lines[7], { kind: 'item', title: 'Nativity play of the children', time: '15:50', place: 5, shift: 10 });
    assert.deepEqual(slot.lines[13], { kind: 'item', title: 'Gospel choir concert', time: '17:15', place: 8, shift: 10 });
    assert.deepEqual(slot.lines[14], { kind: 'gap', index: 7, selected: false, time: '17:35' });
  });

  test('the slot without a start time or a duration', async () => {
    const { planSlot, planHasStart } = await load();
    const end = planSlot(items, titles, -1, '', END, 10);
    assert.deepEqual([end.place, end.last, end.start, end.finish, end.after], [7, true, null, null, 'Gospel choir concert']);
    assert.deepEqual(end.lines[1], { kind: 'item', title: 'Arrival & punch', time: null, place: 1, shift: 0 });
    // Without a duration nothing moves, the places after it count on
    const free = planSlot(items, titles, -1, '15:00', 0, 0);
    assert.equal(free.after, null);
    assert.deepEqual(free.lines[1], { kind: 'item', title: 'Arrival & punch', time: '15:00', place: 2, shift: 0 });
    // An item without minutes keeps its place number instead of a time
    const untimed = planSlot([item('x', 'Prayer', null, '')], ['Prayer'], -1, '15:00', 0, 5);
    assert.deepEqual(untimed.lines[1], { kind: 'item', title: 'Prayer', time: null, place: 2, shift: 0 });
    assert.ok(planHasStart('9:30'));
    assert.ok(!planHasStart('all day'));
  });

  test('an item that changes moves the others against now', async () => {
    const { planSlot } = await load();
    // The play (15:40, 25 minutes) shortened to 15: everything after it starts 10 minutes earlier
    const shorter = planSlot(items, titles, 3, '15:00', 3, 15);
    assert.deepEqual([shorter.start, shorter.end, shorter.finish, shorter.moves], ['15:40', '15:55', '17:25', -10]);
    assert.deepEqual(shorter.lines[7], { kind: 'item', title: 'Coffee & cookies', time: '15:55', place: 5, shift: -10 });
    // As it was: nothing moves
    const same = planSlot(items, titles, 3, '15:00', 3, 25);
    assert.equal(same.moves, 0);
    assert.ok(same.lines.every((line) => line.kind === 'gap' || line.shift === 0));
    // To the end: what it leaves moves up by its minutes, and nothing comes after it
    const last = planSlot(items, titles, 3, '15:00', END, 25);
    assert.deepEqual([last.last, last.moves, last.finish, last.after], [true, null, '17:35', 'Gospel choir concert']);
    assert.deepEqual(last.lines.filter((line) => line.kind === 'item').map((line) => line.shift), [0, 0, 0, -25, -25, -25]);
  });

  test('the suggestions leave out what the plan has', async () => {
    const { planSuggestions, planMatchingSuggestions } = await load();
    // The server's usual tasks first, then the tasks of all events; Setup is in this plan already
    assert.deepEqual(planSuggestions(['Welcome', 'setup'], [ADVENT, BAND], [...roles, ...titles]), ['Welcome', 'Sound & light', 'Key service']);
    // The most used first, each once whatever its spelling
    const event = (id, names) => ({ id, duties: names.map((name, i) => duty(`${id}${i}`, name)) });
    assert.deepEqual(planSuggestions([], [event('a', ['Decoration', 'Photos', 'photos']), event('b', ['PHOTOS'])], []), ['Photos', 'Decoration']);
    const pool = ['Welcome', 'Hosting', 'Offering'];
    assert.deepEqual(planMatchingSuggestions(pool, ' '), pool);
    assert.deepEqual(planMatchingSuggestions(pool, 'host'), ['Hosting']);
    assert.deepEqual(planMatchingSuggestions(pool, 'welcome'), pool);
  });

  test('people who help often come first', async () => {
    const { planRankPeople, planShortNames, planAndList, planWhoName, planFindPeople } = await load();
    const people = [
      { id: 'u-anna', name: 'Anna Bauer' }, { id: 'u-tim', name: 'Tim Becker' }, { id: 'u-jonas', name: 'Jonas Weber' },
      { id: 'u-mia', name: 'Mia Schneider' }, { id: 'u-zoe', name: '', email: 'zoe@example.org' }
    ];
    // Jonas helps at both, Mia and Tim once
    assert.deepEqual(planRankPeople(people, [ADVENT, BAND]).map((p) => p.id), ['u-jonas', 'u-mia', 'u-tim', 'u-anna', 'u-zoe']);
    assert.deepEqual(planFindPeople(people, 'ZOE').map((p) => p.id), ['u-zoe']);
    assert.deepEqual(planShortNames(['Jonas Weber', 'Mia Schneider', 'Jonas Kraft']), ['Jonas Weber', 'Mia', 'Jonas Kraft']);
    const and = (a, b) => `${a} and ${b}`;
    assert.equal(planAndList([], and), '');
    assert.equal(planAndList(['Mia'], and), 'Mia');
    assert.equal(planAndList(['Jonas', 'Mia', 'Band'], and), 'Jonas, Mia and Band');
    assert.equal(planWhoName(ADVENT.duties[3]), 'Band');
    assert.equal(planWhoName(ADVENT.duties[5]), 'Tim Becker');
  });

  // An item called like the task "Setup", which Tim does with the "Tech"
  const namesake = item('p8', 'Setup', 10, 'Tech');

  test('a name finds its task and where that is', async () => {
    const { planKnown } = await load();
    const find = (name, order = items) => {
      const { task, places } = planKnown(order, roles, title, name);
      return [task, places.map((i) => i.id)];
    };
    assert.deepEqual(find('setup'), ['Setup', []]);
    // The task of two songs, and one of them by its title: whoever joins is there for both
    assert.deepEqual(find('Worship'), ['Worship', ['p2', 'p3']]);
    assert.deepEqual(find('joy to the world'), ['Worship', ['p2', 'p3']]);
    // In the order without a task so far: an item, and what one has under "who" as text only
    assert.deepEqual(find('Gospel choir concert'), [null, ['p7']]);
    assert.deepEqual(find('Children\'s church'), [null, ['p4']]);
    // An item that only has the task's name is on another task, and stands for that one where there is no such task
    assert.deepEqual(find('Setup', [...items, namesake]), ['Setup', []]);
    assert.deepEqual(find('Microphones', [...items, item('p9', 'Microphones', 10, 'Tech')]), ['Tech', ['p9']]);
    assert.deepEqual(find('Cloakroom'), [null, []]);
    assert.deepEqual(find(' '), [null, []]);
  });

  test('a name the plan has says what adding it does', async () => {
    const { planClash, planKnown } = await load();
    const clash = (name, inProgram) => planClash(planKnown(items, roles, title, name), inProgram);
    assert.equal(clash('setup', false), 'joinsTask');
    assert.equal(clash('Setup', true), 'taskIntoOrder');
    for (const name of ['Devotion', 'Worship', 'Joy to the world', 'Children\'s church']) {
      assert.equal(clash(name, false), 'joinsTask', name);
      assert.equal(clash(name, true), 'onceMore', name);
    }
    assert.equal(clash('Cloakroom', true), 'none');
    assert.equal(clash('', false), 'none');
  });

  const commit = async (fields) => (await load()).planCommit({
    items, roles, title, item: null, role: null, editing: false, songId: '', position: END, minutes: 10, songKey: '', note: '', ...fields
  });
  const added = (fields) => ({ id: '', title: '', who: '', songId: '', minutes: 10, note: '', songKey: '', ...fields });

  test('saving a new entry', async () => {
    // During the event: a task of its own, empty until someone is asked
    const alone = await commit({ entry: 'Cloakroom', inProgram: false, asking: false });
    assert.deepEqual([alone.roleName, alone.emptyTask, alone.program], ['Cloakroom', true, null]);
    assert.equal((await commit({ entry: 'Cloakroom', inProgram: false, asking: true })).emptyTask, false);
    // In the order with people: the item points to its task
    const asked = await commit({ entry: 'Welcome', inProgram: true, asking: true, position: 3 });
    assert.equal(asked.emptyTask, false);
    assert.deepEqual(asked.program[3], added({ title: 'Welcome', who: 'Welcome' }));
    assert.equal(asked.program.length, 8);
    // In the order without anyone: an item only, no task
    assert.equal((await commit({ entry: 'Welcome', inProgram: true, asking: false })).program.at(-1).who, '');
    // A song: no title of its own, its key
    const song = await commit({ entry: 'Silent night', inProgram: true, asking: false, minutes: 5, songId: 's3', songKey: 'A' });
    assert.deepEqual(song.program.at(-1), added({ minutes: 5, songId: 's3', songKey: 'A' }));
    // A task during the event goes into the order with everyone on it
    const task = await commit({ entry: 'Setup', inProgram: true, asking: false, position: 0 });
    assert.deepEqual([task.hasTask, task.emptyTask], [true, false]);
    assert.deepEqual(task.program[0], added({ title: 'Setup', who: 'Setup' }));
  });

  test('a new entry leaves the order as it is', async () => {
    const { planItemTask, planKnown } = await load();
    /** Where the plan shows whoever is asked with the entry. */
    const shown = ({ program, roleName }) => (program || items).filter((i) => planItemTask(i, [...roles, roleName], title) === roleName);
    // Everything the plan has a name for: its titles, its tasks and what is under "who" as text only
    const names = new Set([...titles, ...roles, ...items.map((i) => i.who), 'Cloakroom'].filter(Boolean));
    for (const entry of names) {
      const { places } = planKnown(items, roles, title, entry);
      // Without a place nothing in the order changes, and whoever is asked is where the card says
      const joined = await commit({ entry, inProgram: false, asking: true });
      assert.equal(joined.program, null, entry);
      assert.deepEqual(shown(joined), places, entry);
      // With a place it comes in as one more, and is there for the same people
      const placed = await commit({ entry, inProgram: true, asking: true, position: 0 });
      assert.deepEqual(placed.program.slice(1), items, entry);
      assert.deepEqual(shown(placed), [placed.program[0], ...places], entry);
      // Nobody asked: an empty task only where the plan has nothing of the name
      const alone = await commit({ entry, inProgram: false, asking: false });
      assert.deepEqual([alone.program, alone.emptyTask], [null, entry === 'Cloakroom'], entry);
    }
  });

  test('a name in the order comes in once more', async () => {
    // One more item for the band: the task of the songs, which stay where they are
    const worship = (await commit({ entry: 'worship', inProgram: true, asking: false, position: 3 })).program;
    assert.deepEqual(worship[3], added({ title: 'worship', who: 'Worship' }));
    assert.deepEqual(worship.filter((_, i) => i !== 3), items);
    // The same song again, in another key and with the same people; the first one keeps its own
    const again = (await commit({ entry: 'Joy to the world', inProgram: true, asking: false, minutes: 5, songId: 's2', songKey: 'A', note: 'All verses' })).program;
    assert.deepEqual(again, [...items, added({ who: 'Worship', minutes: 5, songId: 's2', songKey: 'A', note: 'All verses' })]);
    // Another song of the same title is a song of its own
    assert.equal((await commit({ entry: 'Joy to the world', inProgram: true, asking: false, minutes: 5, songId: 's9' })).program.at(-1).songId, 's9');
    // Without a task so far there is nobody to bring along
    assert.deepEqual((await commit({ entry: 'Devotion', inProgram: true, asking: false })).program, [...items, added({ title: 'Devotion' })]);
  });

  const edit = (id, role, fields) => {
    const own = items.find((i) => i.id === id) || null;
    return commit({ item: own, role, editing: true, entry: role || own.title, asking: false, ...fields });
  };

  test('saving an existing entry', async () => {
    // A longer play: its who (only text) stays, no empty task takes its place in its row
    const longer = await edit('p4', null, { inProgram: true, position: 3, minutes: 15 });
    assert.equal(longer.emptyTask, false);
    assert.deepEqual(longer.program, items.map((i) => (i.id === 'p4' ? { ...i, minutes: 15 } : i)));
    // The same for the devotion with its preacher (the web gave it an empty task before)
    assert.equal((await edit('p6', null, { inProgram: true, position: 5, minutes: 20 })).emptyTask, false);
    // An item without anyone becomes a task of its own, as before
    assert.equal((await edit('p7', null, { inProgram: true, position: 6, minutes: 30 })).emptyTask, true);
    // Out of the order: the item goes, the task stays
    const out = await edit('p7', null, { inProgram: false, position: 6, minutes: 30 });
    assert.deepEqual([out.emptyTask, out.program], [true, items.slice(0, -1)]);
    // A task during the event moves into the order
    const into = await edit(null, 'Teardown', { inProgram: true, minutes: 10 });
    assert.equal(into.emptyTask, false);
    assert.deepEqual(into.program.at(-1), added({ title: 'Teardown', who: 'Teardown' }));
    // Another key for a song, a note
    const song = (await edit('p3', 'Worship', { inProgram: true, position: 2, minutes: 5, songKey: ' A ', note: ' Second verse solo ' })).program[2];
    assert.deepEqual(song, { ...items[2], songKey: 'A', note: 'Second verse solo' });
    // An item that only has the name of a task during the event is on another task: it stays where it is when that one moves into the order
    const own = await edit(null, 'Setup', { inProgram: true, position: 0, items: [...items, namesake] });
    assert.deepEqual(own.program, [added({ title: 'Setup', who: 'Setup' }), ...items, namesake]);
    // Nothing changed: the order stays as it is
    assert.equal((await edit('p1', 'Punch stand', { inProgram: true, position: 0, minutes: 30 })).program, null);
  });

  // What goes from the order to the whole event does not get lost, also where other items are on its task or have its name
  test('what leaves the order stays in the plan', async () => {
    const { planItemTask } = await load();
    const order = [
      ...items, item('x1', 'Worship', 10, ''), item('x2', '', 5, 'Worship', 's2'), item('x3', 'Devotion', 10, ''),
      { ...namesake, id: 'x4' }, item('x5', 'Microphones', 10, 'Tech')
    ];
    // The task of the whole event each one is afterwards, null where the order still has its name
    const during = {};
    for (const own of order) {
      const role = planItemTask(own, roles, title);
      const saved = await commit({ items: order, item: own, role, editing: true, entry: role || title(own), inProgram: false, asking: false });
      const rest = order.filter((i) => i !== own);
      assert.deepEqual(saved.program, rest, own.id);
      // The others are on the same tasks as before
      const tasks = saved.emptyTask ? [...roles, saved.roleName] : roles;
      const inOrder = rest.map((i) => planItemTask(i, tasks, title));
      assert.deepEqual(inOrder, rest.map((i) => planItemTask(i, roles, title)), own.id);
      during[own.id] = tasks.includes(saved.roleName) && !inOrder.includes(saved.roleName) ? saved.roleName : null;
    }
    assert.deepEqual(during, {
      // Alone on its task, or without one so far: that task, or one by its title
      p1: 'Punch stand', p5: 'Cake buffet', p4: 'Nativity play of the children', p7: 'Gospel choir concert',
      // The band stays for its other songs: a task of its own, also for a song that is sung twice
      p2: 'O come, all ye faithful', p3: 'Joy to the world', x2: 'Joy to the world', x5: 'Microphones',
      // There is a task of its title during the event already
      x4: 'Setup',
      // The same name twice, and an item called like the task of the songs: only its place goes
      p6: null, x3: null, x1: null
    });
  });

  test('an entry is the one that was clicked', async () => {
    const { planEntryItem } = await load();
    const entry = (id, role, order = items) => planEntryItem(order, roles, title, id, role)?.id;
    assert.equal(entry('p3', null), 'p3');
    // Gone meanwhile: the other song of its task is another entry
    assert.equal(entry('p2', 'Worship', items.filter((i) => i.id !== 'p2')), undefined);
    // A task during the event has no item until it moves into the order
    assert.equal(entry(undefined, 'Setup'), undefined);
    assert.equal(entry(undefined, 'Setup', [...items, namesake, item('p9', 'Setup', 10, 'Setup')]), 'p9');
    assert.equal(entry(undefined, 'Setup', [...items, namesake]), undefined);
    assert.equal(entry(undefined, null), undefined);
  });

  test('deleting an entry leaves the others their people', async () => {
    const { planDelete } = await load();
    const remove = (id, role, order = items) => {
      const { program, sharing } = planDelete(order, roles, title, order.find((i) => i.id === id) || null, role);
      return { program, sharing: sharing.map((i) => i.id) };
    };
    const without = (...ids) => items.filter((i) => !ids.includes(i.id));
    // One of two songs: the other one stays, and with it whoever is on their task
    assert.deepEqual(remove('p2', 'Worship'), { program: without('p2'), sharing: ['p3'] });
    // The last one takes the task along
    assert.deepEqual(remove('p3', 'Worship', without('p2')), { program: without('p2', 'p3'), sharing: [] });
    // The task's own item goes before the songs that point to it, too
    assert.deepEqual(remove('p0', 'Worship', [item('p0', 'Worship', 20, ''), ...items]).sharing, ['p2', 'p3']);
    // An item without a task, and a task without a place in the order
    assert.deepEqual(remove('p7', null), { program: without('p7'), sharing: [] });
    assert.deepEqual(remove(null, 'Setup'), { program: null, sharing: [] });
    // An item that only has the task's name does not go with it, and does not keep it either
    assert.deepEqual(remove(null, 'Setup', [...items, namesake]), { program: null, sharing: [] });
    assert.deepEqual(remove('p8', 'Tech', [...items, namesake]), { program: items, sharing: [] });
    // Nor do the songs keep a second task that is only written like theirs
    assert.deepEqual(planDelete(items, [...roles, 'worship'], title, null, 'worship').sharing, []);
  });
});
