// Interpres Custom(개조판)에서 v1.7.0 원본 위에 덧붙인 기능과 고친 문제를 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runtime, fakeTranslator } from './runtime.mjs';
import { splitChunks } from '../codeblocks.mjs';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../templates/settings.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

/* ---------- 원본과 함께 설치해도 충돌하지 않는다 ---------- */

test('standalone namespace: own settings key, DOM names, message stamps and slash commands', async () => {
    assert.match(source, /const MODULE_NAME = 'interpres_codeblocks';/);
    assert.ok(html.includes('id="icb_settings"'));
    for (const command of ['icb', 'icb-msg', 'icb-chat', 'icb-book']) assert.ok(source.includes(`name: '${command}'`), command);
    assert.ok(!/extra\.interpres_(?:original|src|code|media|keep|tone)\b/.test(source), 'no stamps shared with the original');
    for (const text of [source, html, css]) assert.ok(!/\binterp(?=[_-]|\b)/.test(text), 'no interp_/interp- names left');
    assert.match(manifest.display_name, /^Interpres Custom/);

    const app = await runtime();
    app.context.extension_settings.interpres = { enabled: false, viewLang: 'ja' };
    const mine = app.getSettings();
    assert.equal(app.context.extension_settings.interpres.viewLang, 'ja', 'original Interpres settings untouched');
    assert.equal(app.context.extension_settings.interpres_codeblocks, mine);
});

test('settings saved by the old Custom v1.1.x carry over under their new names', async () => {
    const app = await runtime();
    app.context.extension_settings.interpres_codeblocks = {
        translationConcurrency: 1, showInputTranslationButton: false, showCodeBlockToggles: false,
        chunkChars: 8000, chunkParagraphs: 30, customApi: {}, reverseProxy: {},
    };
    const s = app.getSettings();
    assert.equal(s.concurrency, 1);
    assert.equal(s.inputButton, false);
    assert.equal(s.codeToggles, false);
    assert.equal(s.chunkChars, 8000);
    assert.equal(s.chunkParagraphs, 30);
    assert.equal(s.autoRenderRecovery, true);
    for (const old of ['translationConcurrency', 'showInputTranslationButton', 'showCodeBlockToggles']) assert.ok(!(old in s));
});

/* ---------- 조각당 최대 문단 ---------- */

test('chunks are also limited by paragraph count', () => {
    const text = Array.from({ length: 10 }, (_, i) => `P${i}`).join('\n\n');
    assert.deepEqual(splitChunks(text, 6000), [text], 'no paragraph limit → one piece');
    const parts = splitChunks(text, 6000, 4);
    assert.equal(parts.length, 3);
    assert.equal(parts.join(''), text, 'nothing lost or reordered');
    assert.ok(parts.every(p => p.split(/\n[ \t]*\n/).filter(Boolean).length <= 4));
});

test('the paragraph limit from settings reaches the translator', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.getSettings().chunkParagraphs = 4;
    const src = Array.from({ length: 12 }, (_, i) => `Line ${i} here.`).join('\n\n');
    const out = await app.translateText(src, 'en', 'ko');
    assert.equal(app.calls.length, 3);
    assert.equal(out.split('\n\n').length, 12);
});

/* ---------- 화면에 없는 메시지 ---------- */

test('translating a message that is not on screen succeeds and is saved without redrawing it', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.context.document = { querySelector: () => null };   // 긴 챗: 이 메시지는 화면에 그려져 있지 않다
    app.getSettings().translateReasoning = true;
    app.chat.push({ is_user: false, mes: 'Hello there.', extra: { reasoning: 'Thinking hard.' } });
    assert.equal(await app.translateIncoming(0, { force: true }), true);
    assert.match(app.chat[0].extra.display_text, /^한5 한5\.$/);
    assert.ok(app.chat[0].extra.reasoning_display_text);
    assert.deepEqual(app.redrawn, [], 'SillyTavern renderer not called for an off-screen message');
    assert.deepEqual(app.reasoningDrawn, []);
});

test('messages on screen are still redrawn', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.context.document = { querySelector: (sel) => (sel.includes('mesid="0"') ? {} : null) };
    app.chat.push({ is_user: false, mes: 'Hello there.', extra: {} });
    assert.equal(await app.translateIncoming(0, { force: true }), true);
    assert.deepEqual(app.redrawn, [0]);
});

/* ---------- 전체 번역에 내 메시지 포함 ---------- */

test('whole-chat translation includes my messages, skipping ones already in the viewing language', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.chat.push(
        { is_user: false, mes: 'Hello there.', extra: {} },
        { is_user: true, mes: 'I walk in.', extra: {} },
        { is_user: true, mes: '안녕하세요 반가워요', extra: {} },
        { is_user: true, mes: 'I said hi.', extra: { display_text: '인사했다' } },     // 입력 번역으로 이미 처리됨
        { is_system: true, mes: 'note', extra: {} },
        { is_user: false, mes: 'Keep this.', extra: { interpres_codeblocks_original: true } },
    );
    app.getSettings().skipIfNative = false;
    await app.run('translateWholeChat()');
    assert.ok(app.chat[0].extra.display_text);
    assert.ok(app.chat[1].extra.display_text, 'my English message is translated');
    assert.equal(app.chat[2].extra.display_text, undefined, 'my Korean message is left alone');
    assert.equal(app.chat[3].extra.display_text, '인사했다');
    assert.equal(app.chat[5].extra.display_text, undefined, 'original view choice respected');
});

test('editing my translated message drops the stale translation', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.run('bindEvents()');
    app.chat.push({ is_user: true, mes: 'I walk in.', extra: {} });
    await app.translateIncoming(0, { force: true });
    assert.ok(app.chat[0].extra.display_text);
    app.chat[0].mes = 'I run in.';
    await app.context.eventSource.emit('MESSAGE_UPDATED', 0);
    assert.equal(app.chat[0].extra.display_text, undefined);
    assert.equal(app.chat[0].extra.interpres_codeblocks_src, undefined);
});

/* ---------- 원문 보기 즉시 전환 ---------- */

test('the globe button flips to the original and back to the same translation with no new request', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.getSettings().translateReasoning = true;
    app.chat.push({ is_user: false, mes: 'Hello there.', extra: { reasoning: 'Hmm.' } });
    await app.translateIncoming(0, { force: true });
    const translated = app.chat[0].extra.display_text;
    const calls = app.calls.length;

    await app.run('toggleOrTranslate(0)');
    assert.equal(app.chat[0].extra.display_text, undefined);
    assert.equal(app.chat[0].extra.interpres_codeblocks_original, true);

    // 원문을 보는 동안 리렌더가 와도 자동 번역이 되살리지 않는다
    await app.translateIncoming(0);
    assert.equal(app.chat[0].extra.display_text, undefined);

    await app.run('toggleOrTranslate(0)');
    assert.equal(app.chat[0].extra.display_text, translated);
    assert.ok(app.chat[0].extra.reasoning_display_text);
    assert.equal(app.chat[0].extra.interpres_codeblocks_original, undefined);
    assert.equal(app.chat[0].extra.interpres_codeblocks_hidden, undefined);
    assert.equal(app.calls.length, calls, 'no API call to come back');
});

test('a kept translation of an older original is not restored — it translates the new text', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.chat.push({ is_user: false, mes: 'Hello there.', extra: {} });
    await app.translateIncoming(0, { force: true });
    await app.run('toggleOrTranslate(0)');
    app.chat[0].mes = 'Goodbye friend.';
    await app.run('toggleOrTranslate(0)');
    assert.match(app.chat[0].extra.display_text, /^한7 한6\.$/);
});

test('every reset of the original-view choice also drops the kept translation', () => {
    const count = (rx) => (source.match(rx) || []).length;
    const resets = count(/delete (?:m|message)\.extra\.interpres_codeblocks_original;/g);
    const drops = count(/delete (?:m|message)\.extra\.interpres_codeblocks_hidden;/g);
    assert.ok(resets > 0 && drops >= resets, `${drops} drops for ${resets} resets`);
});

/* ---------- 영국식 영어 ---------- */

test('British English: selectable, named, with spelling notes; American→British is not skipped', async () => {
    assert.equal((html.match(/<option value="en-GB">English \(UK\)<\/option>/g) || []).length, 2);
    const app = await runtime({ translate: fakeTranslator });
    assert.equal(app.run("langName('en-GB')"), 'British English');
    const fromKo = app.run("pairNotes('ko', 'en-GB')").join('\n');
    assert.match(fromKo, /Korean formality/);
    assert.match(fromKo, /British spelling/);
    assert.match(app.run("pairNotes('en', 'en-GB')").join('\n'), /American spelling, vocabulary, and idiom count as untranslated/);
    assert.equal(app.run("canSkipNative('en-GB', 'en')"), false);
    assert.equal(app.run("canSkipNative('ko', 'en-GB')"), true);

    Object.assign(app.getSettings(), { viewLang: 'en-GB', storyLang: 'en', skipIfNative: true });
    app.chat.push({ is_user: false, mes: 'The color of the elevator.', extra: {} });
    assert.equal(await app.translateIncoming(0), true, 'English text still converted to British English');
});

/* ---------- 옛 개조판에서 번역한 메시지 ---------- */

test('messages translated by the old Custom keep working: code-block state and anchors are converted', async () => {
    const app = await runtime();
    const hash = (str) => app.run(`getStringHash(${JSON.stringify(str)})`);
    const mes = 'Hi.\n\n```\nStatus: ok\n```';
    const translated = '안녕.\n\n```\n상태: 좋음\n```';
    const oldAnchor = '\n\n<div class="icb_code_start icb_code_block_0" data-icb-block="0"></div>\n\n';
    app.chat.push(
        { is_user: false, mes, extra: { display_text: 'old', interpres_codeblocks_code: { sourceHash: hash(mes), translated, originals: [0] } } },
        { is_user: false, mes: 'Changed since.', extra: { interpres_codeblocks_code: { sourceHash: 123, translated: 'x', originals: [] } } },
        { is_user: false, mes: 'Shown original.', extra: { interpres_codeblocks_hidden: { display_text: `A${oldAnchor}B` } } },
    );
    assert.equal(app.run('migrateLegacyMessages()'), 3);
    const code = app.chat[0].extra.interpres_codeblocks_code;
    assert.deepEqual(JSON.parse(JSON.stringify(code)), { h: hash(mes), t: translated, o: [0] });
    assert.match(app.chat[0].extra.display_text, /Status: ok/, 'block picked as original stays original');
    assert.ok(!app.chat[0].extra.display_text.includes('icb_code_start'));
    assert.equal(app.chat[1].extra.interpres_codeblocks_code, undefined);
    assert.equal(app.chat[2].extra.interpres_codeblocks_hidden.display_text, 'A\n\nB');
    assert.equal(app.run('migrateLegacyMessages()'), 0, 'running again changes nothing');
});

/* ---------- 설정 화면 ---------- */

test('settings panel has the Custom controls and the Graphite input icon', () => {
    for (const id of ['icb_chunk_paragraphs', 'icb_auto_render_recovery']) assert.ok(html.includes(`id="${id}"`), id);
    assert.match(source, /const COMPOSER_ICON = 'fa-graphite fa-thin fa-language';/);
});

/* ---------- (1.2.1) 캐릭터·챗 지시문 ---------- */

const seraphina = { avatar: 'Seraphina.png', name: 'Seraphina' };
const lucien = { avatar: 'Lucien.png', name: 'Lucien' };
const promptOf = (app) => app.calls.at(-1);

test('only the shared directive set: the prompt is the same as before (no new blocks)', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.context.getContext = () => ({ chatId: 'chat-1', saveChat: async () => {}, characters: [seraphina], characterId: 0 });
    app.getSettings().readerNote = 'Dialogue in banmal.';
    await app.translateText('Hello there.', 'en', 'ko');
    assert.match(promptOf(app), /\[READER'S DIRECTIVE[^\]]*\]\nDialogue in banmal\./);
    assert.doesNotMatch(promptOf(app), /CHARACTER DIRECTIVE|CHAT DIRECTIVE|DIRECTIVE PRIORITY/);
});

test('character and chat directives reach the prompt, with chat > character > shared priority', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.context.getContext = () => ({ chatId: 'chat-1', saveChat: async () => {}, characters: [lucien, seraphina], characterId: 1 });
    const s = app.getSettings();
    s.readerNote = 'Shared rule.';
    s.characterNotes = { 'Seraphina.png': 'She speaks politely.', 'Lucien.png': 'Not in this chat.' };
    app.getStore().chatNote = 'Narration in past tense.';
    await app.translateText('Hello there.', 'en', 'ko');
    const p = promptOf(app);
    assert.match(p, /\[CHARACTER DIRECTIVE[^\]]*\]\nSeraphina: She speaks politely\./);
    assert.doesNotMatch(p, /Not in this chat/, 'a character outside this chat is not used');
    assert.match(p, /\[CHAT DIRECTIVE[^\]]*\]\nNarration in past tense\./);
    assert.match(p, /\[DIRECTIVE PRIORITY\]\n.*chat directive wins over the character directive.*character directive wins over the reader's directive/);
    assert.ok(p.indexOf('CHAT DIRECTIVE') < p.indexOf('=== PASSAGE START ==='));
});

test('a group chat includes every member character directive', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.context.getContext = () => ({
        chatId: 'group-chat', saveChat: async () => {}, characters: [seraphina, lucien], characterId: undefined,
        groupId: 'g1', groups: [{ id: 'g1', members: ['Seraphina.png', 'Lucien.png'] }],
    });
    app.getSettings().characterNotes = { 'Seraphina.png': 'Polite.', 'Lucien.png': 'Blunt.' };
    await app.translateText('Hello there.', 'en', 'ko');
    assert.match(promptOf(app), /\nSeraphina: Polite\.\nLucien: Blunt\./);
    assert.doesNotMatch(promptOf(app), /DIRECTIVE PRIORITY/, 'one kind of directive needs no priority line');
});

test('a chat directive carried into another chat (new chat or branch) is not used there', async () => {
    const app = await runtime({ translate: fakeTranslator });
    let chatId = 'chat-A';
    app.context.getContext = () => ({ chatId, saveChat: async () => {}, characters: [seraphina], characterId: 0 });
    app.getStore().chatNote = 'Only for chat A.';
    chatId = 'chat-B';                                   // 같은 chat_metadata가 딸려온 다른 챗
    await app.translateText('Hello there.', 'en', 'ko');
    assert.doesNotMatch(promptOf(app), /Only for chat A/);
    assert.equal(app.getStore().chatNote, undefined, 'the carried chat directive is dropped');
});

test('changing a directive does not change the translation memory key (old translations stay)', () => {
    const src = source.match(/function settingsFingerprint\(\) \{[\s\S]*?\n\}/)[0];
    assert.doesNotMatch(src, /readerNote|characterNotes|chatNote/);
});

test('settings panel has the character and chat directive fields under the shared directive', () => {
    const at = (id) => html.indexOf(`id="${id}"`);
    for (const id of ['icb_char_note', 'icb_char_note_pick', 'icb_chat_note']) assert.ok(at(id) > at('icb_reader_note'), id);
    assert.ok(at('icb_chat_note') < html.indexOf('data-panel="style"'), 'still on the basic tab');
});

/* ---------- (1.2.1) 현재 연결·커넥션 프로필 대기 시간 제한 ---------- */

test('"current connection" mode gives up after 300 seconds and reports a failure, not a cancel', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const app = await runtime();
    app.context.generateRaw = () => new Promise(() => {});   // 응답이 오지 않는다
    app.getSettings().apiMode = 'current';
    const call = app.run('callTranslator("sys", "user", {})');
    let settled = false;
    call.catch(() => {}).finally(() => { settled = true; });
    await new Promise(r => setImmediate(r));
    t.mock.timers.tick(299 * 1000);
    await new Promise(r => setImmediate(r));
    assert.equal(settled, false, 'still waiting before 300 s');
    t.mock.timers.tick(1000);
    await assert.rejects(call, (e) => e.name !== 'AbortError' && /300초/.test(e.message));
});

test('cancelling a "current connection" request is still a cancel', async () => {
    const app = await runtime();
    app.context.generateRaw = () => new Promise(() => {});
    const ctl = new AbortController();
    app.context.ctl = ctl;
    const call = app.run('callTranslator("sys", "user", { signal: ctl.signal })');
    ctl.abort();
    await assert.rejects(call, (e) => e.name === 'AbortError');
});

/* ---------- (1.2.1) 옛 v1.1.x 파일 정리 ---------- */

test('no leftover v1.1.x files at the root', () => {
    for (const old of ['settings.html', 'code-block-toggle.mjs', 'translation-job.mjs', 'batch-translation.test.mjs', 'standalone.test.mjs']) {
        assert.throws(() => readFileSync(new URL(`../${old}`, import.meta.url)), old);
    }
});

/* ---------- (1.2.2) 공통·캐릭터·챗 금지어 ---------- */

const bannedBlock = (p) => (p.match(/\[BANNED WORDS[^\]]*\]\n([\s\S]*?)(?:\n\n|$)/) || [])[1];

test('no banned words set: no banned block and a single call', async () => {
    const app = await runtime({ translate: fakeTranslator });
    await app.translateText('Hello there.', 'en', 'ko');
    assert.equal(app.calls.length, 1);
    assert.doesNotMatch(promptOf(app), /BANNED WORDS/);
});

test('common, character (this chat only) and chat banned words are merged, trimmed and de-duplicated', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.context.getContext = () => ({ chatId: 'chat-1', saveChat: async () => {}, characters: [lucien, seraphina], characterId: 1 });
    const s = app.getSettings();
    s.bannedWords = '  갑자기 \n\n그녀\n';
    s.characterBannedWords = { 'Seraphina.png': '살짝\n갑자기', 'Lucien.png': '남의것' };
    app.getStore().chatBannedWords = '\n문득\n';
    await app.translateText('Hello there.', 'en', 'ko');
    const p = promptOf(app);
    assert.equal(bannedBlock(p), '갑자기\n그녀\n살짝\n문득');
    assert.ok(p.indexOf('BANNED WORDS') < p.indexOf('=== PASSAGE START ==='));
});

test('a group chat uses every member character banned words', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.context.getContext = () => ({
        chatId: 'group-chat', saveChat: async () => {}, characters: [seraphina, lucien], characterId: undefined,
        groupId: 'g1', groups: [{ id: 'g1', members: ['Seraphina.png', 'Lucien.png'] }],
    });
    app.getSettings().characterBannedWords = { 'Seraphina.png': '살짝', 'Lucien.png': '젠장' };
    await app.translateText('Hello there.', 'en', 'ko');
    assert.equal(bannedBlock(promptOf(app)), '살짝\n젠장');
});

test('a banned word left in the rendering triggers exactly one retranslation, and its result is used', async () => {
    const app = await runtime({ translate: (user) => (user.includes('[WORD CHECK]') ? '안녕, 거기.' : '갑자기 안녕, 거기.') });
    app.getSettings().bannedWords = '갑자기';
    const out = await app.translateText('Hello there.', 'en', 'ko');
    assert.equal(app.calls.length, 2);
    assert.match(app.calls[1], /\[WORD CHECK\][^\n]*갑자기/);
    assert.equal(out, '안녕, 거기.');
});

test('a banned word still left after the retry is kept as is (no loop)', async () => {
    const app = await runtime({ translate: (user) => (user.includes('[WORD CHECK]') ? '그래도 갑자기 안녕.' : '갑자기 안녕.') });
    app.getSettings().bannedWords = '갑자기';
    const out = await app.translateText('Hello there.', 'en', 'ko');
    assert.equal(app.calls.length, 2);
    assert.equal(out, '그래도 갑자기 안녕.');
});

test('banned word matching ignores case, finds the word inside a longer word, and ignores seal tags', async () => {
    const app = await runtime();
    app.getSettings().bannedWords = 'Seal\n사랑\nSUDDENLY';
    assert.deepEqual([...app.run('bannedWordsIn("He suddenly smiled <seal-0/> 사랑스러운", bannedWordsFor(null))')], ['사랑', 'SUDDENLY']);
});

test('if the retry breaks the output or fails, the first rendering is kept', async () => {
    const empty = await runtime({ translate: (user) => (user.includes('[WORD CHECK]') ? '' : '갑자기 안녕.') });
    empty.getSettings().bannedWords = '갑자기';
    assert.equal(await empty.translateText('Hello there.', 'en', 'ko'), '갑자기 안녕.');

    const failing = await runtime({ translate: (user) => { if (user.includes('[WORD CHECK]')) throw new Error('network'); return '갑자기 안녕.'; } });
    failing.getSettings().bannedWords = '갑자기';
    assert.equal(await failing.translateText('Hello there.', 'en', 'ko'), '갑자기 안녕.');
});

test('already translated text is not retranslated when a banned word is added later', async () => {
    const app = await runtime({ translate: () => '갑자기 안녕.' });
    await app.translateText('Hello there.', 'en', 'ko');
    app.getSettings().bannedWords = '갑자기';
    assert.equal(await app.translateText('Hello there.', 'en', 'ko'), '갑자기 안녕.');
    assert.equal(app.calls.length, 1, 'the translation memory is used, no new call');
});

test('chat banned words carried into another chat (new chat or branch) are dropped', async () => {
    const app = await runtime({ translate: fakeTranslator });
    let chatId = 'chat-A';
    app.context.getContext = () => ({ chatId, saveChat: async () => {}, characters: [seraphina], characterId: 0 });
    app.getStore().chatBannedWords = '문득';
    chatId = 'chat-B';
    await app.translateText('Hello there.', 'en', 'ko');
    assert.doesNotMatch(promptOf(app), /BANNED WORDS/);
    assert.equal(app.getStore().chatBannedWords, undefined);
});

test('banned words do not change the translation memory key', () => {
    const src = source.match(/function settingsFingerprint\(\) \{[\s\S]*?\n\}/)[0];
    assert.doesNotMatch(src, /banned/i);
});

test('settings panel has the three banned word fields on the basic tab, after the directives', () => {
    const at = (id) => html.indexOf(`id="${id}"`);
    for (const id of ['icb_banned_words', 'icb_char_banned', 'icb_chat_banned']) {
        assert.ok(at(id) > at('icb_chat_note'), id);
        assert.ok(at(id) < html.indexOf('data-panel="style"'), id);
    }
    assert.equal(manifest.version, '1.2.4');
});

/* ---------- (1.2.3) 중계 커넥션 프로필: 시간 초과·빈 응답·실패 까닭 ---------- */

function profileApp(app, sendRequest) {
    const seen = [];
    app.context.__send = async (...args) => { seen.push(args); return sendRequest(...args); };
    app.run('_sharedModule = { ConnectionManagerRequestService: { sendRequest: (...a) => __send(...a) } }');
    Object.assign(app.getSettings(), { apiMode: 'profile', profileId: 'relay' });
    return seen;
}

test('profile mode waits past 120 s for a slow relay and uses its reply', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const app = await runtime();
    profileApp(app, () => new Promise(r => setTimeout(() => r({ content: '번역문', reasoning: '' }), 200 * 1000)));
    const call = app.run('callTranslator("sys", "user", {})');
    await new Promise(r => setImmediate(r));
    t.mock.timers.tick(200 * 1000);
    assert.equal(await call, '번역문');
});

test('profile mode gives up after 300 seconds with a timeout message', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const app = await runtime();
    profileApp(app, () => new Promise(() => {}));
    const call = app.run('callTranslator("sys", "user", {})');
    let settled = false;
    call.catch(() => {}).finally(() => { settled = true; });
    await new Promise(r => setImmediate(r));
    t.mock.timers.tick(299 * 1000);
    await new Promise(r => setImmediate(r));
    assert.equal(settled, false);
    t.mock.timers.tick(1000);
    await assert.rejects(call, /300초/);
});

test('profile mode shows the real reason instead of only "API request failed"', async () => {
    const app = await runtime();
    profileApp(app, async () => { throw new Error('API request failed', { cause: new Error('unauthorized') }); });
    await assert.rejects(app.run('callTranslator("sys", "user", {})'), (e) => /API request failed: unauthorized/.test(e.message));
});

test('profile mode: thinking-only empty reply is reported once with the token limit, not retried', async () => {
    const app = await runtime();
    const seen = profileApp(app, async () => ({ content: '', reasoning: 'long thoughts' }));
    app.getSettings().responseTokens = 8192;
    await assert.rejects(app.run('callTranslator("sys", "user", {})'), (e) => /추론만/.test(e.message) && /8192/.test(e.message));
    assert.equal(seen.length, 1);
    assert.equal(seen[0][2], 8192, 'max tokens sent as set');
});

test('profile mode: an empty reply without thoughts still goes through the usual check', async () => {
    const app = await runtime();
    profileApp(app, async () => ({ content: '', reasoning: '' }));
    assert.equal(await app.run('callTranslator("sys", "user", {})'), '');
});

test('profile mode: request shape to the connection manager is unchanged', async () => {
    const app = await runtime();
    const seen = profileApp(app, async () => ({ content: 'ok' }));
    assert.equal(await app.run('callTranslator("sys", "user", {})'), 'ok');
    const [id, messages, , opts] = seen[0];
    assert.equal(id, 'relay');
    assert.equal(messages.map(m => m.role).join(','), 'system,user');
    assert.deepEqual({ ...opts }, { stream: false, extractData: true, includePreset: false, includeInstruct: false });
});
