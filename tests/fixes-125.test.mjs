// 1.2.5에서 고친 버그들
import test from 'node:test';
import assert from 'node:assert/strict';
import { runtime, fakeTranslator } from './runtime.mjs';

const TERMS = [{ src: 'Moonlit Bakery', dst: '달빛 빵집' }, { src: 'Oakhollow', dst: '오크할로우' }];
const terms = (book) => book.glossary.map(g => `${g.src}=${g.dst}`).join(',');
const ALL = 'Moonlit Bakery=달빛 빵집,Oakhollow=오크할로우';

async function scanApp(reply) {
    const app = await runtime({});
    const requests = [];
    const toasts = [];
    app.context.generateRaw = async (o) => { requests.push(o); return typeof reply === 'function' ? reply(o) : reply; };
    app.context.toastr = Object.fromEntries(['success', 'info', 'warning', 'error'].map(k => [k, (m) => { toasts.push(`${k}: ${m}`); }]));
    app.chat.push({ is_user: false, name: 'Baker', mes: 'Welcome to the Moonlit Bakery.', extra: {} });
    return { app, requests, toasts, scan: () => app.run('scanGlossary()') };
}

test('the scan gets the whole response token limit, so thinking models have room to answer', async () => {
    const { app, requests, scan } = await scanApp(JSON.stringify({ terms: TERMS }));
    app.getSettings().responseTokens = 16384;
    await scan();
    await app.run('scanVoiceCards()');
    assert.deepEqual(requests.map(r => r.responseLength), [16384, 16384]);
    assert.equal(terms(app.getBook()), ALL);
});

for (const [name, reply] of Object.entries({
    'words around the JSON': `Sure {as asked}:\n\`\`\`json\n${JSON.stringify({ terms: TERMS })}\n\`\`\`\nEnjoy {smile}.`,
    'a bare list': JSON.stringify(TERMS),
    'a leaked thinking block': `<think>maybe {"terms":[{"src":"Wrong","dst":"틀림"}]}</think>${JSON.stringify({ terms: TERMS })}`,
    'a reply cut off at the token limit': `${JSON.stringify({ terms: TERMS }).slice(0, -2)},{"src":"Half`,
    'broken entries': JSON.stringify({ terms: [null, 'x', { src: 1 }, ...TERMS] }),
})) {
    test(`the glossary scan reads ${name}`, async () => {
        const { app, scan, toasts } = await scanApp(reply);
        await scan();
        assert.equal(terms(app.getBook()), ALL, toasts.join());
    });
}

test('an empty scan reply says why, and an empty list is not an error', async () => {
    const empty = await scanApp(() => { throw new Error('No message generated'); });
    await empty.scan();
    assert.match(empty.toasts.at(-1), /^error: .*빈 응답.*토큰 한도/);
    const none = await scanApp('{"terms":[]}');
    await none.scan();
    assert.match(none.toasts.at(-1), /^success: 용어 0개/);
    const chat = await scanApp('I would rather tell a story.');
    await chat.scan();
    assert.match(chat.toasts.at(-1), /^warning/);
});

test('a long card does not push the recent chat out of the scan, and group members are all read', async () => {
    const { app, requests, scan } = await scanApp('{"terms":[]}');
    app.context.getContext = () => ({ chatId: 'chat-1', saveChat: async () => {}, groupId: 'g', groups: [{ id: 'g', members: ['a.png', 'b.png'] }],
        characters: [{ avatar: 'a.png', name: 'A', description: 'Card of A.' }, { avatar: 'b.png', name: 'B', description: 'Card of B. '.repeat(3000) }] });
    await scan();
    const sent = requests[0].prompt[0].content;
    assert.match(sent, /Card of A\./);
    assert.match(sent, /Card of B\./);
    assert.match(sent, /Welcome to the Moonlit Bakery/);
    assert.ok(sent.length < 12500);
});

test('parallel requests on the current connection leave the response length setting alone', async () => {
    const app = await runtime({});
    const oai = app.context.oai_settings;
    oai.openai_max_tokens = 600;
    // 실리태번 1.19.1의 TempResponseLength와 같은 순서: 덮어쓰기 → (기다림) → 되돌리기 → 응답 대기
    let saved = -1; let active = 0; let peak = 0;
    app.context.generateRaw = async ({ responseLength }) => {
        saved = oai.openai_max_tokens; oai.openai_max_tokens = responseLength;
        await new Promise(r => setTimeout(r, 5));
        if (saved !== -1) { oai.openai_max_tokens = saved; saved = -1; }
        peak = Math.max(peak, ++active);
        await new Promise(r => setTimeout(r, 80));
        active--;
        return 'ok';
    };
    await Promise.all([1, 2, 3].map(() => app.run(`callTranslator('s', 'u')`)));
    assert.equal(oai.openai_max_tokens, 600);
    assert.ok(peak > 1, 'requests still overlap while waiting for the reply');
});

test('a failed request does not block the next one on the current connection', async () => {
    const app = await runtime({});
    let n = 0;
    app.context.generateRaw = async () => { if (!n++) throw new Error('down'); return 'ok'; };
    await assert.rejects(app.run(`callTranslator('s', 'u')`), /down/);
    assert.equal(await app.run(`callTranslator('s', 'u')`), 'ok');
});

// 실리태번 기본 번역 확장처럼 편집이 끝나면 display_text를 지우는 처리기
const eraser = (app) => app.context.eventSource.on('MESSAGE_UPDATED', (id) => { delete app.chat[id].extra.display_text; delete app.chat[id].extra.reasoning_display_text; });

test('closing the editor without a change keeps the translation, with no new request', async () => {
    const app = await runtime({ translate: fakeTranslator });
    eraser(app);
    app.run('bindEvents()');
    app.chat.push({ is_user: false, mes: 'Hello there.', extra: {} });
    await app.translateIncoming(0, { force: true });
    app.chat[0].extra.display_text = '손본 번역';
    const calls = app.calls.length;
    app.redrawn.length = 0;
    await app.context.eventSource.emit('MESSAGE_UPDATED', 0);
    assert.equal(app.chat[0].extra.display_text, '손본 번역');
    assert.deepEqual(app.redrawn, [0]);
    assert.equal(app.calls.length, calls);
});

test('a real edit is translated again even when automatic translation is off', async () => {
    const app = await runtime({ translate: fakeTranslator });
    eraser(app);
    app.run('bindEvents()');
    app.getSettings().autoIn = false;
    app.chat.push({ is_user: false, mes: 'Hello there.', extra: {} });
    await app.translateIncoming(0, { force: true });
    app.chat[0].mes = 'Goodbye.';
    await app.context.eventSource.emit('MESSAGE_UPDATED', 0);
    assert.equal(app.chat[0].extra.display_text, '한7.');
});

test('my translated input survives a cancelled edit and is never translated twice', async () => {
    const app = await runtime({ translate: () => 'Good morning.' });
    eraser(app);
    app.run('bindEvents()');
    app.getSettings().autoOut = true;
    app.getSettings().skipIfNative = false;
    app.chat.push({ is_user: true, mes: '좋은 아침', extra: {} });
    await app.context.eventSource.emit('USER_MESSAGE_RENDERED', 0);
    await app.context.eventSource.emit('USER_MESSAGE_RENDERED', 0);
    assert.equal(app.calls.length, 1);
    await app.context.eventSource.emit('MESSAGE_UPDATED', 0);
    assert.equal(app.chat[0].extra.display_text, '좋은 아침');
    app.chat[0].mes = 'Good evening.';
    await app.context.eventSource.emit('MESSAGE_UPDATED', 0);
    assert.equal(app.chat[0].extra.display_text, undefined);
});

test('swiping back to an answer keeps the translation that came back with it', async () => {
    const app = await runtime({ translate: fakeTranslator });
    app.run('bindEvents()');
    app.chat.push({ is_user: false, mes: 'Hello there.', extra: {} });
    await app.translateIncoming(0, { force: true });
    app.chat[0].extra.display_text = '손본 번역';
    await app.context.eventSource.emit('MESSAGE_SWIPED', 0);
    assert.equal(app.chat[0].extra.display_text, '손본 번역');
    app.chat[0].mes = 'Another answer.';
    await app.context.eventSource.emit('MESSAGE_SWIPED', 0);
    assert.equal(app.chat[0].extra.display_text, '한7 한6.');
});

test('screens full of tags and seals are not rejected as untranslated', async () => {
    const app = await runtime({ translate: fakeTranslator });
    const src = Array.from({ length: 12 }, (_, i) => `<span style="color:#aabbcc;font-weight:bold" class="menu-item">Bread ${i}</span>`).join('\n');
    assert.match(await app.translateText(src, 'en', 'ko'), /한5 0<\/span>|한\d/);
    const html = '```html\n' + Array.from({ length: 20 }, (_, i) => `<b>Rye ${i}</b>`).join('\n') + '\n```';
    assert.match(await app.translateText(html, 'en', 'ko'), /<b>한3 0<\/b>/);
});

test('Japanese and Chinese are told apart', async () => {
    const app = await runtime({ translate: () => '面包店早上六点开门，店主先把烤箱预热，然后把前一天晚上准备好的面团放进去。客人们喜欢刚出炉的面包，所以门口总是排着长长的队。下雨天也一样，大家撑着伞慢慢等。' });
    const ja = 'パン屋は朝六時に開きます。店主はまずオーブンを温め、それから前の晩に用意した生地を入れます。お客さんは焼きたてのパンが好きなので、入口にはいつも長い列ができます。雨の日も同じです。';
    assert.match(await app.translateText(ja, 'ja', 'zh'), /^面包店/);
    assert.equal(app.run(`looksLikeLang('面包店早上六点开门', 'ja')`), false);
    assert.equal(app.run(`looksLikeLang('パン屋は朝に開きます', 'ja')`), true);
    assert.match(app.run(`validateRendering(${JSON.stringify(ja)}, ${JSON.stringify(ja)}, 'ja', 'zh')`), /source language/);
});

test('a reply cut off while still thinking is not saved as a translation', async () => {
    const app = await runtime({ translate: () => '<think>Let me consider the tone' });
    await assert.rejects(app.translateText('Hello there.', 'en', 'ko'), /empty reply/);
});

test('the message translation is saved even if translating the reasoning fails', async () => {
    const app = await runtime({ translate: (u) => { if (u.includes('Hmm')) throw new Error('down'); return '안녕'; } });
    let saves = 0;
    app.context.getContext = () => ({ chatId: 'chat-1', saveChat: async () => { saves++; }, characters: [], characterId: 0 });
    app.getSettings().translateReasoning = true;
    app.chat.push({ is_user: false, mes: 'Hello.', extra: { reasoning: 'Hmm.' } });
    await app.translateIncoming(0, { force: true });
    assert.equal(app.chat[0].extra.display_text, '안녕');
    assert.equal(saves, 1);
});

test('deleting a message during whole-chat translation does not shift it onto other messages', async () => {
    const app = await runtime({ translate: async (u) => { await new Promise(r => setTimeout(r, 5)); return fakeTranslator(u); } });
    for (let i = 0; i < 6; i++) app.chat.push({ is_user: false, mes: `Loaf number ${i}.`, extra: {} });
    app.chat.push({ is_user: true, mes: '이미 한국어로 쓴 글', extra: {} });
    const run = app.run('translateWholeChat()');
    await new Promise(r => setTimeout(r, 8));
    app.chat.splice(0, 1);
    await run;
    assert.equal(app.chat.at(-1).extra.display_text, undefined);
    // 지우는 순간 돌던 것만 멈추고, 나머지는 모두 제 번역을 가진다
    assert.ok(app.chat.slice(3, 5).every(m => m.extra.display_text));
});

test('API addresses that end in a version are completed correctly', async () => {
    const app = await runtime({});
    const url = (u) => app.run(`normalizeApiUrl(${JSON.stringify(u)})`);
    assert.equal(url('https://a.example/v1beta/openai/'), 'https://a.example/v1beta/openai/chat/completions');
    assert.equal(url('https://a.example/api/paas/v4'), 'https://a.example/api/paas/v4/chat/completions');
    assert.equal(url('https://a.example/v1'), 'https://a.example/v1/chat/completions');
    assert.equal(url('https://a.example'), 'https://a.example/v1/chat/completions');
});
