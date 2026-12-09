import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { processNumber, ProcessError } from '../supabase/functions/ross-ai/process-provider.mjs';
import { libraryReferences } from '../supabase/functions/ross-ai/repository-library.mjs';

const source = readFileSync(new URL('../supabase/functions/ross-ai/index.ts', import.meta.url), 'utf8').replace(/^import .*;\s*$/gm, '');
class MockGeminiError extends Error { constructor(status) { super('google_upstream'); this.status = status; } }
// quotaError: true simula uma recusa da função de uso (erro 400, não é queda); um número simula o banco fora com esse status.
function server({ token = 'test-provider-value', quotaError = false, processSource = 'escavador', maxBody = '', models = null, writes = false, hedge = false, workerLimit = '', realTimers = false, silentFires = false, ipLimit = '', vaultKey = false } = {}) {
  let handler, lookups = 0, djenLookups = 0, modelCalls = 0, quotaCalls = 0, keyCalls = 0;
  const indexedClients = [];
  const modelsCalled = [], aborted = [], thinkingLevels = [], pauses = [];
  const schema = new Proxy(function () {}, { get: () => schema, apply: () => schema });
  // Relógio do servidor: quando o aviso de chamada calada dispara (silentFires), os 30 s passam de verdade para ele.
  let clockOffset = 0;
  class ClockDate extends Date { static now() { return Date.now() + clockOffset; } }
  const env = { SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'mock-service-role', ESCAVADOR_API_TOKEN: token, ROSS_PROCESS_SOURCE: processSource, ROSS_MAX_BODY_BYTES: maxBody, GEMINI_API_KEY: models && !vaultKey ? 'test-google-key' : '', ...(ipLimit ? { ROSS_IP_DAILY_LIMIT: ipLimit } : {}), ROSS_LIBRARY_WRITES_ENABLED: writes ? 'true' : '', ROSS_HEDGE: hedge ? '' : 'off', ROSS_WORKER_LIMIT_MS: workerLimit };
  const context = {
    Deno: { env: { get: key => env[key] }, serve: fn => { handler = fn; } }, z: schema, // Relógio de teste: pausas correm na hora; o aviso de chamada calada (30 s) só dispara com silentFires.
    setTimeout: realTimers ? setTimeout : (fn, ms) => { if (ms >= 25_000) return silentFires ? setTimeout(() => { clockOffset += ms; fn(); }, 0) : 0; pauses.push(ms); return setTimeout(fn, 0); }, clearTimeout, AbortController, Date: ClockDate,
    createClient: () => ({ rpc: async (name) => {
      if (name === 'ross_ai_google_key') { keyCalls++; return vaultKey ? { data: 'test-vault-key', status: 200 } : { error: { message: 'no key' }, status: 400 }; }
      quotaCalls++;
      return quotaError ? { error: { message: 'simulated quota error' }, status: quotaError === true ? 400 : quotaError } : { data: { allowed: true }, status: 200 };
    } }),
    generateGemini: async ({ model, timeoutMs, signal, onText, thinkingLevel }) => {
      modelCalls++;
      if (!models) throw new Error('process requests must not call the model');
      modelsCalled.push(model); thinkingLevels.push(thinkingLevel);
      assert.ok(timeoutMs > 0 && timeoutMs <= 90_000, 'per-call timeout must be bounded');
      // Uma lista dá o comportamento de cada chamada, na ordem: número (erro), { stream }, { delay } ou dados.
      const behaviour = Array.isArray(models[model]) ? models[model].shift() : models[model];
      // { stream: [...pieces], data | fail }: writes the pieces through onText, then answers or fails.
      if (behaviour && typeof behaviour === 'object' && !Array.isArray(behaviour) && 'stream' in behaviour) {
        for (const piece of behaviour.stream) { await new Promise(resolve => setTimeout(resolve, 0)); if (onText) onText(piece); }
        if (behaviour.fail) throw new MockGeminiError(behaviour.fail);
        return { data: behaviour.data, model };
      }
      // { delay, data }: answers after `delay` ms unless the call is cancelled first.
      if (behaviour && typeof behaviour === 'object' && !Array.isArray(behaviour) && 'delay' in behaviour) {
        return new Promise((resolve, reject) => {
          let settled = false;
          const timer = setTimeout(() => { settled = true; resolve({ data: behaviour.data, model }); }, behaviour.delay);
          signal && signal.addEventListener('abort', () => { if (settled) return; clearTimeout(timer); aborted.push(model); reject(new MockGeminiError(504)); }, { once: true });
        });
      }
      if (typeof behaviour === 'number') throw new MockGeminiError(behaviour);
      return { data: behaviour, model };
    },
    lookupProcess: async input => { lookups++; assert.equal(input.number, '00008323520184013202'); assert.equal(input.apiKey, token); return { process: { number: input.number }, movements: [] }; },
    lookupDjen: async input => { djenLookups++; assert.equal(input.number, '00008323520184013202'); return { coverage: 'publications', process: { number: input.number }, movements: [] }; },
    processNumber, ProcessError, GeminiError: MockGeminiError, libraryReferences, eligibleForAnswer() {}, repositoryExcerpts: (markdown, query) => query ? [{ article: 'Art. 1º', excerpt: 'Trecho sobre ' + query }] : [],
    readIndexedDocument: async (sb, { path, ref, hash }) => {
      indexedClients.push(sb);
      if (!/^federal\//.test(path) || ref !== 'c'.repeat(40)) throw new Error('invalid_locator');
      if (hash === 'bad') throw new Error('document_integrity');
      return { doc: { title: 'Lei de teste', repository_path: path, passages: [{ ordinal: 0 }] }, markdown: '## Art. 1º\nTexto.', localCopy: false };
    },
    crypto, TextEncoder, TextDecoder, Response, Request, URL, AbortSignal, ReadableStream, console: { error() {}, warn() {} },
  };
  vm.runInNewContext(stripTypeScriptTypes(source), context);
  return { rawRequest: request => handler(request), raw: body => handler(new Request('https://test.invalid', { method: 'POST', headers: { Origin: 'https://matheusbauto-blip.github.io', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })), request: number => handler(new Request('https://test.invalid', { method: 'POST', headers: { Origin: 'https://matheusbauto-blip.github.io', 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'process_lookup', number }) })), counts: () => ({ lookups, djenLookups, modelCalls, quotaCalls }), modelsCalled: () => modelsCalled, aborted: () => aborted, thinkingLevels: () => thinkingLevels, pauses: () => pauses, keyCalls: () => keyCalls, indexedClients: () => indexedClients, advance: ms => { clockOffset += ms; } };
}

test('the actual process route works independently of Google credentials and never calls the model', async () => {
  const s = server(); const response = await s.request('0000832-35.2018.4.01.3202');
  assert.equal(response.status, 200); assert.equal((await response.json()).process.number, '00008323520184013202');
  assert.deepEqual(s.counts(), { lookups: 1, djenLookups: 0, modelCalls: 0, quotaCalls: 1 });
});

test('missing process credentials return a specific recoverable error without spending quota', async () => {
  const s = server({ token: '' }); const response = await s.request('00008323520184013202');
  assert.equal(response.status, 503); assert.deepEqual(await response.json(), { error: 'process_not_configured' });
  assert.deepEqual(s.counts(), { lookups: 0, djenLookups: 0, modelCalls: 0, quotaCalls: 0 });
});
test('operator import rejects unauthenticated callers before any database or model call', async () => {
  const s = server();
  const r = await s.raw({ op: 'library_import', kind: 'texts', batch: [{}] });
  assert.equal(r.status, 401); assert.deepEqual(await r.json(), { error: 'operator_required' });
  assert.equal(s.counts().quotaCalls, 0); assert.equal(s.counts().modelCalls, 0);
});
test('operator ingress validates its batch and fails closed without an active grant', async () => {
  const s = server({ writes: true });
  const send = (server, body) => server.rawRequest(new Request('https://test.invalid', {method:'POST',headers:{Origin:'https://matheusbauto-blip.github.io','Content-Type':'application/json',Authorization:'Bearer '+'a'.repeat(43)},body:JSON.stringify(body)}));
  const invalid = await send(s, {op:'library_import',kind:'sql',batch:[{}]});
  assert.equal(invalid.status,400); assert.equal(s.counts().quotaCalls,0);
  const expired = await send(s, {op:'library_import',kind:'texts',batch:[{}]});
  assert.equal(expired.status,403); assert.deepEqual(await expired.json(),{error:'operator_grant_expired'});
  assert.equal(s.counts().modelCalls,0);
  // With corpus writes paused (the default), nothing is written even with a valid-looking grant.
  const paused = server();
  const refused = await send(paused, {op:'library_import',kind:'texts',batch:[{}]});
  assert.equal(refused.status,503); assert.deepEqual(await refused.json(),{error:'library_capacity'});
  assert.equal(paused.counts().quotaCalls,0);
});

test('a quota error that is not an outage blocks process provider calls and invalid numbers never spend quota', async () => {
  const s = server({ quotaError: true });
  const invalid = await s.request('00008323620184013202'); assert.equal(invalid.status, 400);
  assert.equal(s.counts().quotaCalls, 0);
  const unavailable = await s.request('00008323520184013202'); assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: 'process_unavailable' });
  assert.deepEqual(s.counts(), { lookups: 0, djenLookups: 0, modelCalls: 0, quotaCalls: 1 });
});

test('without a configured source, the route uses the public DJEN API and needs no provider token', async () => {
  const s = server({ token: '', processSource: '' }); const response = await s.request('00008323520184013202');
  assert.equal(response.status, 200); assert.equal((await response.json()).coverage, 'publications');
  assert.deepEqual(s.counts(), { lookups: 0, djenLookups: 1, modelCalls: 0, quotaCalls: 1 });
});

test('a quota error that is not an outage (a refused function) blocks paid model calls instead of letting them through', async () => {
  const s = server({ quotaError: true });
  for (const op of ['prepare', 'answer']) {
    const response = await s.raw({ op, question: 'teste', catalog: [], excerpts: [] });
    assert.equal(response.status, 503); assert.deepEqual(await response.json(), { error: 'quota_unavailable' });
  }
  assert.equal(s.counts().modelCalls, 0);
});

test('with the database down, paid calls go on under a provisional limit counted in memory, and the database is tried again only after a minute', async () => {
  // 09/12/2026: o disco do banco encheu, o Postgres reiniciava sem parar e toda pergunta era recusada por falta do controle de uso.
  const s = server({ quotaError: 503, ipLimit: '2', models: { 'gemini-3.1-flash-lite': { terms: ['a'], laws: [] } } });
  const prepare = () => s.raw({ op: 'prepare', question: 'pergunta', catalog: [] });
  assert.equal((await prepare()).status, 200);
  assert.equal((await prepare()).status, 200);
  const third = await prepare();
  assert.equal(third.status, 429, 'the per-connection limit still applies'); assert.deepEqual(await third.json(), { error: 'rate_limited' });
  assert.equal(s.counts().quotaCalls, 1, 'after the first failure the database is not asked again for a minute');
  s.advance(61_000);
  assert.equal((await prepare()).status, 429);
  assert.equal(s.counts().quotaCalls, 2, 'after a minute the database is tried again');
});

test('with the database down, the law collection answers at once that it is unavailable, without asking the database again', async () => {
  const s = server({ quotaError: 503 });
  for (let i = 0; i < 2; i++) {
    const response = await s.raw({ op: 'search', query: 'aluguel atrasado', forAnswer: true });
    assert.equal(response.status, 503); assert.deepEqual(await response.json(), { error: 'corpus_unavailable' });
  }
  for (const response of [await s.raw({ op: 'corpus_stats' }), await s.rawRequest(new Request('https://test.invalid?op=corpus_stats', { headers: { Origin: 'https://matheusbauto-blip.github.io' } }))]) {
    assert.equal(response.status, 503); assert.deepEqual(await response.json(), { error: 'corpus_unavailable' });
  }
  assert.equal(s.counts().quotaCalls, 1);
});

test('with the database down, a law from the site index is still read, straight from GitHub without the stored copy', async () => {
  const s = server({ quotaError: 503 });
  const response = await s.raw({ op: 'repository_read', path: 'federal/leis-ordinarias/1990/lei-8078-1990-09-11.md', ref: 'c'.repeat(40), hash: 'a'.repeat(16), query: 'defeito' });
  assert.equal(response.status, 200);
  assert.deepEqual(s.indexedClients(), [null], 'no database client is handed to the read while the database is down');
});

test('the Google key kept in the Vault is read once and reused, so a short database outage does not stop answers', async () => {
  const s = server({ vaultKey: true, models: { 'gemini-3.1-flash-lite': { terms: ['a'], laws: [] } } });
  for (let i = 0; i < 2; i++) assert.equal((await s.raw({ op: 'prepare', question: 'pergunta', catalog: [] })).status, 200);
  assert.equal(s.keyCalls(), 1);
});

test('an oversized body without Content-Length is refused by the bytes actually read, before parsing or quota', async () => {
  const s = server({ maxBody: '2048' });
  const stream = new ReadableStream({ start(controller) { for (let i = 0; i < 8; i++) controller.enqueue(new TextEncoder().encode('{"op":"answer","question":"' + 'x'.repeat(500) + '"')); controller.close(); } });
  const request = new Request('https://test.invalid', { method: 'POST', headers: { Origin: 'https://matheusbauto-blip.github.io', 'Content-Type': 'application/json' }, body: stream, duplex: 'half' });
  assert.equal(request.headers.get('content-length'), null, 'the test must exercise the path without Content-Length');
  const big = await s.rawRequest(request);
  assert.equal(big.status, 413); assert.deepEqual(await big.json(), { error: 'too_large' });
  assert.deepEqual(s.counts(), { lookups: 0, djenLookups: 0, modelCalls: 0, quotaCalls: 0 });
  const small = await s.raw({ op: 'process_lookup', number: '00008323520184013202' });
  assert.equal(small.status, 200, 'bodies within the limit still work');
});

test('a transient model failure starts the fallback at once, and its answer is flagged in the response', async () => {
  const s = server({ models: { 'gemini-3.1-flash-lite': 503, 'gemini-3.5-flash': { terms: ['vício'], laws: [] } } });
  const response = await s.raw({ op: 'prepare', question: 'celular com defeito', catalog: [] });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).fallback, true);
  assert.deepEqual(s.modelsCalled(), ['gemini-3.1-flash-lite', 'gemini-3.5-flash'], 'once the fallback answers, the light model is not tried again');
});

test('an overloaded light model is tried again after pauses of 1, 2 and 4 s and answers when Google recovers', async () => {
  const s = server({ models: { 'gemini-3.1-flash-lite': [503, 503, 503, { kind: 'answer' }], 'gemini-3.5-flash': 429 } });
  const response = await s.raw({ op: 'answer', question: 'pergunta', excerpts: [], history: [], attachments: [] });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).fallback, false, 'the answer came from the light model');
  // O reserva recusado (429) põe uma segunda chamada ao leve em paralelo; as duas insistem com as pausas da lista.
  assert.equal(s.modelsCalled().filter(m => m === 'gemini-3.1-flash-lite').length, 4);
  assert.equal(s.modelsCalled().filter(m => m === 'gemini-3.5-flash').length, 1);
  assert.ok(s.pauses().length && s.pauses().every(ms => [1_000, 2_000, 4_000, 8_000].includes(ms)));
});

test('a light model that stays silent is overtaken by a second call to it when the backup is refused for its limit', async () => {
  const s = server({ hedge: true, realTimers: true, models: { 'gemini-3.1-flash-lite': [{ delay: 20_000, data: { terms: ['travado'], laws: [] } }, { delay: 10, data: { terms: ['segunda'], laws: [] } }], 'gemini-3.5-flash': 429 } });
  const started = Date.now();
  const body = await (await s.raw({ op: 'prepare', question: 'pergunta', catalog: [] })).json();
  assert.equal(body.fallback, false, 'the second call is still the light model');
  // Folga para o relógio do Mac, que atrasa processos em segundo plano: abaixo de 19 s, não foi a chamada de 20 s.
  assert.ok(Date.now() - started < 19_000, 'the answer comes from the second call soon after the parallel start (5 s), not from the silent one at 20 s');
  assert.deepEqual(s.modelsCalled(), ['gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3.1-flash-lite']);
  assert.deepEqual(s.aborted(), ['gemini-3.1-flash-lite']);
});

test('a model that times out is not retried on the same model, and a non-transient error is not retried at all', async () => {
  const timedOut = server({ models: { 'gemini-3.1-flash-lite': 504, 'gemini-3.5-flash': { kind: 'answer' } } });
  const response = await timedOut.raw({ op: 'answer', question: 'pergunta', excerpts: [], history: [], attachments: [] });
  assert.equal(response.status, 200);
  assert.deepEqual(timedOut.modelsCalled(), ['gemini-3.1-flash-lite', 'gemini-3.5-flash']);
  const rejected = server({ models: { 'gemini-3.1-flash-lite': 400 } });
  const bad = await rejected.raw({ op: 'prepare', question: 'pergunta', catalog: [] });
  assert.equal(bad.status, 502);
  assert.deepEqual(rejected.modelsCalled(), ['gemini-3.1-flash-lite']);
  // A preparação só insiste por 6 s (o app espera 8 s por ela): pausas de 1, 2 e 4 s; a de 8 s já passaria do prazo.
  const down = server({ models: { 'gemini-3.1-flash-lite': 503, 'gemini-3.5-flash': 503 } });
  const unavailable = await down.raw({ op: 'prepare', question: 'pergunta', catalog: [] });
  assert.equal(unavailable.status, 502); assert.deepEqual(await unavailable.json(), { error: 'upstream', status: 503 });
  // No teste o relógio não anda: cada chamada usa todas as pausas que cabem em 6 s (1, 2 e 4 s). O leve tem duas
  // chamadas (a segunda entra quando o reserva desiste), cada uma com 4 tentativas.
  assert.equal(down.modelsCalled().filter(m => m === 'gemini-3.1-flash-lite').length, 8);
  assert.equal(down.modelsCalled().filter(m => m === 'gemini-3.5-flash').length, 4);
  assert.ok(down.pauses().every(ms => ms <= 4_000), 'no pause that would end after the preparation window');
});

test('a healthy primary model is used once and the response is not flagged as a fallback', async () => {
  const s = server({ models: { 'gemini-3.1-flash-lite': { terms: [], laws: [] } } });
  const response = await s.raw({ op: 'prepare', question: 'pergunta', catalog: [] });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).fallback, false);
  assert.deepEqual(s.modelsCalled(), ['gemini-3.1-flash-lite']);
});

test('reading an index entry by path returns the matching articles and never the passages blob; bad locators are 400/409', async () => {
  const s = server();
  const ok = await s.raw({ op: 'repository_read', path: 'federal/leis-ordinarias/1990/lei-8078-1990-09-11.md', ref: 'c'.repeat(40), hash: 'a'.repeat(16), query: 'consumidor' });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.document.title, 'Lei de teste'); assert.equal(body.document.passages, undefined);
  assert.deepEqual(body.passages, [{ article: 'Art. 1º', excerpt: 'Trecho sobre consumidor' }]); assert.equal(body.markdown, undefined);
  const full = await s.raw({ op: 'repository_read', path: 'federal/leis-ordinarias/1990/lei-8078-1990-09-11.md', ref: 'c'.repeat(40), hash: 'a'.repeat(16) });
  assert.equal((await full.json()).markdown, '## Art. 1º\nTexto.');
  const invalid = await s.raw({ op: 'repository_read', path: '../x.md', ref: 'c'.repeat(40), hash: 'a'.repeat(16) });
  assert.equal(invalid.status, 400); assert.deepEqual(await invalid.json(), { error: 'invalid_locator' });
  const tampered = await s.raw({ op: 'repository_read', path: 'federal/x.md', ref: 'c'.repeat(40), hash: 'bad' });
  assert.equal(tampered.status, 409); assert.deepEqual(await tampered.json(), { error: 'document_integrity' });
  assert.equal(s.counts().modelCalls, 0);
});

test('a slow primary model is overtaken by the fallback started in parallel, and the slow call is cancelled', async () => {
  const s = server({ hedge: true, realTimers: true, models: { 'gemini-3.1-flash-lite': { delay: 20_000, data: { terms: ['lento'], laws: [] } }, 'gemini-3.5-flash': { delay: 10, data: { terms: ['rápido'], laws: [] } } } });
  const started = Date.now();
  const response = await s.raw({ op: 'prepare', question: 'pergunta', catalog: [] });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.fallback, true, 'the answer came from the fallback model');
  assert.ok(Date.now() - started < 12_000, 'the answer arrives soon after the parallel start (8 s), not after the slow model');
  assert.deepEqual(s.modelsCalled(), ['gemini-3.1-flash-lite', 'gemini-3.5-flash']);
  assert.deepEqual(s.aborted(), ['gemini-3.1-flash-lite']);
});

test('a worker near the end of its life refuses model calls at once, without spending quota, so the app retries elsewhere', async () => {
  const s = server({ workerLimit: '1', models: { 'gemini-3.1-flash-lite': { terms: [], laws: [] } } });
  const response = await s.raw({ op: 'answer', question: 'pergunta', excerpts: [], history: [], attachments: [] });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, 'worker_recycling'); assert.ok(body.retryAfterMs >= 1_500);
  assert.deepEqual(s.counts(), { lookups: 0, djenLookups: 0, modelCalls: 0, quotaCalls: 0 });
});

const answerRequest = { op: 'answer', stream: true, question: 'pergunta', excerpts: [], history: [], attachments: [] };
async function streamLines(response) { return (await response.text()).trim().split('\n').map(line => JSON.parse(line)); }

test('an answer requested in parts arrives as it is written and ends with the validated result', async () => {
  const s = server({ models: { 'gemini-3.1-flash-lite': { stream: ['{"kind":"answer","summary":"Vo', 'cê pode desistir."}'], data: {} } } });
  const response = await s.raw(answerRequest);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/x-ndjson/);
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://matheusbauto-blip.github.io');
  const lines = await streamLines(response);
  assert.deepEqual(lines.filter(l => l.t === 'd').map(l => l.x), ['{"kind":"answer","summary":"Vo', 'cê pode desistir."}']);
  assert.equal(lines.at(-1).t, 'done'); assert.equal(lines.at(-1).model, 'gemini-3.1-flash-lite');
  assert.deepEqual(s.thinkingLevels(), ['low'], 'the answer asks for a short reasoning level');
});

test('a failure before any text keeps the normal HTTP error, and a failure after it ends the stream without a retry', async () => {
  const before = server({ models: { 'gemini-3.1-flash-lite': 400 } });
  const refused = await before.raw(answerRequest);
  assert.equal(refused.status, 502); assert.deepEqual(await refused.json(), { error: 'upstream', status: 400 });
  const after = server({ models: { 'gemini-3.1-flash-lite': { stream: ['{"summary":"Vo'], fail: 503 }, 'gemini-3.5-flash': { stream: ['{"x":1}'], data: {} } } });
  const lines = await streamLines(await after.raw(answerRequest));
  assert.deepEqual(lines.map(l => l.t), ['d', 'error']);
  assert.equal(lines[1].error, 'upstream');
  assert.deepEqual(after.modelsCalled(), ['gemini-3.1-flash-lite'], 'text already sent is never mixed with another model');
});

test('when the primary model fails before writing, the fallback streams the answer', async () => {
  const s = server({ models: { 'gemini-3.1-flash-lite': 503, 'gemini-3.5-flash': { stream: ['{"summary":"Ok"}'], data: {} } } });
  const lines = await streamLines(await s.raw(answerRequest));
  assert.deepEqual(lines.map(l => l.t), ['d', 'done']);
  assert.equal(lines[1].fallback, true);
});

test('a complaint letter is written only from the cited excerpts, counts against the quota and needs at least one excerpt', async () => {
  const s = server({ models: { 'gemini-3.1-flash-lite': { suitable: true } } });
  const response = await s.raw({ op: 'letter', question: 'O motor do carro quebrou um mês depois da compra.', summary: 'Você pode reclamar.', nextSteps: ['Notifique a loja por escrito.'], excerpts: [{ n: 1, name: 'CDC', article: 'Art. 18', excerpt: 'Os fornecedores respondem pelos vícios.' }] });
  assert.equal(response.status, 200);
  assert.deepEqual(s.modelsCalled(), ['gemini-3.1-flash-lite']);
  assert.deepEqual(s.thinkingLevels(), ['low']);
  assert.equal(s.counts().quotaCalls, 1);
  const empty = server({ models: { 'gemini-3.1-flash-lite': { suitable: true } } });
  const refused = await empty.raw({ op: 'letter', question: 'pergunta', excerpts: [{ n: 1, excerpt: '   ' }] });
  assert.deepEqual(await refused.json(), { error: 'no_sources' });
  assert.equal(empty.counts().modelCalls, 0, 'without legal grounds the model is not called');
});

test('a model refused by Google for its usage limit is not retried: the fallback answers at once and leads for a while', async () => {
  const s = server({ models: { 'gemini-3.1-flash-lite': [429], 'gemini-3.5-flash': [{ terms: ['a'], laws: [] }, { terms: ['b'], laws: [] }] } });
  const first = await (await s.raw({ op: 'prepare', question: 'pergunta', catalog: [] })).json();
  assert.equal(first.fallback, true);
  assert.deepEqual(s.modelsCalled(), ['gemini-3.1-flash-lite', 'gemini-3.5-flash'], 'no second attempt on the refused model');
  const second = await (await s.raw({ op: 'prepare', question: 'outra', catalog: [] })).json();
  assert.equal(second.fallback, true, 'still marked as the alternative model');
  assert.deepEqual(s.modelsCalled().slice(2), ['gemini-3.5-flash'], 'the refused model is skipped while its limit lasts');
});

test('when Google refuses every model for its usage limit, the app is told the model is busy, not that the person hit a limit', async () => {
  const s = server({ models: { 'gemini-3.5-flash': [429], 'gemini-3.1-flash-lite': [429] } });
  const response = await s.raw({ op: 'answer', question: 'pergunta', excerpts: [], history: [], attachments: [] });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'upstream_busy' });
});

test('answers and letters come from the light model, with the stronger one as the backup after 12 s, and the time to the first text is logged', async () => {
  // Bateria de 30/11/2026: o gemini-3.5-flash só devolveu 503 e 429; todas as respostas certas vieram do leve.
  assert.match(source, /answer: \{[^}]*hedgeAfterMs: 12_000/);
  assert.match(source, /console\.warn\("gemini", list\[index\], "escrevendo"/);
  const s = server({ models: { 'gemini-3.1-flash-lite': { kind: 'answer' } } });
  const response = await s.raw({ op: 'answer', question: 'pergunta', excerpts: [], history: [], attachments: [] });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).fallback, false, 'the light model is the main one, not a fallback');
  assert.deepEqual(s.modelsCalled(), ['gemini-3.1-flash-lite']);
});

test('the answer instructions ask for the full range a rule sets and to say when a rule does not require what the question assumes', () => {
  // Bateria de 30/11/2026: "pelo menos 1 hora" sem o máximo de 2 horas; união estável sem dizer que não há tempo mínimo.
  assert.match(source, /sets both a minimum and a maximum, give both/);
  assert.match(source, /assumes a requirement that the cited rule does not set/);
});

test('the search preparation reports its model and token use, for the cost estimate', async () => {
  const s = server({ models: { 'gemini-3.1-flash-lite': { terms: ['a'], laws: [] } } });
  const body = await (await s.raw({ op: 'prepare', question: 'pergunta', catalog: [] })).json();
  assert.equal(body.model, 'gemini-3.1-flash-lite');
  assert.match(source, /fallback: response\.fallback === true, model: response\.model, usage: response\.usage \};/, 'the usage reported by the model goes back with the terms');
});

test('the answer instructions require a citation, mention crimes and keep "can they do this?" questions out of the limit kind', () => {
  // Bateria de 30/11/2026: respostas certas sem trecho citado, a cobrança vexatória sem dizer que é crime e o carro
  // financiado respondido como "limite".
  assert.match(source, /cite at least one excerpt in \\"sources\\"/);
  assert.match(source, /makes the conduct a crime or sets a penalty/);
  assert.match(source, /use kind \\"limit\\" only when the person asks you to decide their own case/);
});

test('the answer instructions ask for each penalty range and for every option, way out and payment rule the excerpts give', () => {
  // Bateria completa de 30/11/2026 (tarde): furto x roubo sem as penas, furto sem o aumento à noite, despejo sem o
  // pagamento que evita a rescisão, caução sem a poupança, compra não entregue sem "aceitar outro equivalente",
  // internet sem "refazer o serviço", pensão atrasada sem o protesto e 13º sem a regra dos 15 dias.
  assert.match(source, /give the penalty range it sets for each crime the question is about/);
  assert.match(source, /every option the excerpt lists for them/);
  assert.match(source, /a way to avoid the consequence \(for example paying the debt to stop an eviction\)/);
  assert.match(source, /a fraction of 15 days counting as a full month/);
});

test('the answer instructions ask for the urgent order, the protections and both parts of a limit the excerpts give, even unasked', () => {
  // Bateria de 07/12/2026: despejo sem a liminar do art. 59, filho de 15 anos sem a proibição de trabalho noturno,
  // perigoso ou insalubre e, de novo, caução sem a poupança; os três pontos estavam nos trechos enviados.
  assert.match(source, /an urgent court order \(liminar\) the excerpt allows in the person's case, with its conditions/);
  assert.match(source, /the limits and protections the excerpt sets for someone in the person's situation/);
  assert.match(source, /when one sentence sets a limit and also how or where it must be done, both parts/);
});

test('the answer instructions ask to cover every excerpt line the app marked as decisive', () => {
  // Bateria de 08/12/2026: pensão sem o protesto e juizado sem o teto de 40 salários, com os dois no trecho enviado.
  assert.match(source, /a line that starts with ▶ was marked by the app as decisive for this question \(the mark is not part of the law text\): cover what each marked line says/);
});

test('an answer call that writes nothing for 30 s is cancelled and asked again at once, and the new call streams the answer', async () => {
  // Bateria de 30/11/2026: com o Google lento, as chamadas ficavam 90 s caladas até o tempo esgotar.
  const s = server({ silentFires: true, models: { 'gemini-3.1-flash-lite': [{ delay: 60_000, data: {} }, { stream: ['{"summary":"Ok"}'], data: {} }], 'gemini-3.5-flash': 429 } });
  const lines = await streamLines(await s.raw(answerRequest));
  assert.deepEqual(lines.map(l => l.t), ['d', 'done']);
  assert.equal(lines[1].fallback, false, 'the answer still comes from the light model');
  assert.deepEqual(s.modelsCalled(), ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);
  assert.deepEqual(s.aborted(), ['gemini-3.1-flash-lite'], 'the silent call was cancelled');
  assert.deepEqual(s.pauses(), [], 'no pause before asking again');
});

test('a redone silent call that meets an overloaded model gets its own retry window, as in the live test of 03/12', async () => {
  // Ao vivo: chamada calada refeita aos 30 s, 503 em 0,7 s, e o servidor desistia porque a janela de 30 s contava do início.
  // Ordem das chamadas ao leve: a calada, a refeita (503), a segunda chamada ao leve (503, já fora da sua janela) e a nova tentativa.
  const s = server({ silentFires: true, models: { 'gemini-3.1-flash-lite': [{ delay: 60_000, data: {} }, 503, 503, { stream: ['{"summary":"Ok"}'], data: {} }], 'gemini-3.5-flash': 429 } });
  const lines = await streamLines(await s.raw(answerRequest));
  assert.deepEqual(lines.map(l => l.t), ['d', 'done'], 'the person gets the answer, not the excerpts-only fallback');
  assert.equal(lines[1].fallback, false);
  assert.deepEqual(s.modelsCalled(), ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);
  assert.deepEqual(s.pauses(), [1_000], 'the redone call waits 1 s and tries again');
});
