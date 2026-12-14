import test from 'node:test';
import assert from 'node:assert/strict';
import { runtime, fakeTranslator } from './runtime.mjs';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** 화면 호출을 적어 두는 가짜 $ — 메시지 본문(.mes_text)만 화면에 있다고 친다 */
function recordDom(app) {
    const log = [];
    const make = (sel) => {
        const self = new Proxy({ length: typeof sel === 'string' && !sel.startsWith('<') && !/\.mes_text$/.test(sel) ? 0 : 1 }, {
            get: (t, k) => (k in t ? t[k] : (...args) => { log.push({ sel, m: k, args }); return self; }),
        });
        return self;
    };
    app.context.$ = (sel) => make(sel);
    return {
        rowShown: () => log.some(e => e.m === 'before' && /mesid="0"\] \.mes_text/.test(e.sel)),
        redoSpin: () => log.filter(e => e.m === 'toggleClass' && /icb_redo_btn/.test(e.sel) && e.args[0] === 'fa-spinner fa-spin').map(e => e.args[1]),
        clear: () => { log.length = 0; },
    };
}

test('재번역은 조각이 하나뿐이어도 진행 줄을 띄우고, 도는 동안만 재번역 단추가 돈다', async () => {
    const app = await runtime({ translate: async (u) => { await sleep(30); return fakeTranslator(u); } });
    app.chat.push({ is_user: false, mes: 'Hello there.', extra: { display_text: '옛 번역' } });
    const dom = recordDom(app);
    const pending = app.translateIncoming(0, { force: true, fresh: true, showProgress: true });
    await sleep(5);
    assert.equal(app.jobs.get('in:0').total, 1, '짧은 메시지 — 조각 하나');
    assert.ok(dom.rowShown(), '돌고 있는 동안 메시지 위에 진행 줄이 뜬다');
    assert.equal(app.jobs.get('in:0').label, '재번역');
    assert.equal(dom.redoSpin().at(-1), true, '재번역 단추가 돈다');
    assert.equal(await pending, true);
    assert.equal(dom.redoSpin().at(-1), false, '끝나면 원래 아이콘');
});

test('재번역을 취소하거나 실패해도 재번역 단추는 원래대로 돌아온다', async () => {
    const app = await runtime({ translate: async (u) => { await sleep(30); return fakeTranslator(u); } });
    app.chat.push({ is_user: false, mes: 'Hello there.', extra: { display_text: '옛 번역' } });
    const dom = recordDom(app);
    const pending = app.translateIncoming(0, { force: true, fresh: true, showProgress: true });
    await sleep(5);
    app.jobs.get('in:0').cancel();
    assert.equal(await pending, false);
    assert.equal(dom.redoSpin().at(-1), false, '취소 후 원래 아이콘');

    const bad = await runtime({ translate: async () => { throw new Error('boom'); } });
    bad.chat.push({ is_user: false, mes: 'Hello there.', extra: { display_text: '옛 번역' } });
    const dom2 = recordDom(bad);
    assert.equal(await bad.translateIncoming(0, { force: true, fresh: true, showProgress: true }), false);
    assert.equal(bad.jobs.get('in:0').status, 'failed');
    assert.equal(dom2.redoSpin().at(-1), false, '실패 후 원래 아이콘');
    assert.ok(dom2.rowShown(), '실패한 재번역은 [다시]를 누를 수 있게 줄이 남는다');
});

test('처음 번역은 그대로 — 조각 하나짜리는 진행 줄을 띄우지 않고 재번역 단추도 건드리지 않는다', async () => {
    const app = await runtime({ translate: async (u) => { await sleep(30); return fakeTranslator(u); } });
    app.chat.push({ is_user: false, mes: 'Hello there.', extra: {} });
    const dom = recordDom(app);
    const pending = app.translateIncoming(0, { force: true });
    await sleep(5);
    assert.equal(dom.rowShown(), false);
    assert.equal(await pending, true);
    assert.deepEqual(dom.redoSpin(), []);
    assert.equal(app.jobs.get('in:0').label, '번역');
});
