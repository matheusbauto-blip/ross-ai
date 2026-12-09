import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const { parseHTML } = await import(pathToFileURL(process.env.ROSS_DOM_MODULE || resolve(tmpdir(), 'ross-qa-dom/linkedom-worker.mjs')));
const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const catalog = JSON.parse(read('data/catalog.json'));
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup(t, fetcher = async () => Response.json({ documents: 235, results: [] })) {
  const { window, document } = parseHTML(read('index.html'));
  // Prazos encurtados por um teste não podem vazar para os seguintes.
  delete window.__clientTimeout; delete window.__indexTimeout;
  const storage = new Map();
  const clipboard = [];
  const timers = new Set();
  window.scrollTo = () => {};
  window.innerHeight = 800;
  window.HTMLElement.prototype.focus = function () {};
  window.HTMLElement.prototype.scrollIntoView = function () {};
  const context = vm.createContext({
    window, document, navigator: { language: 'pt-BR', clipboard: { writeText: async text => { clipboard.push(text); } } },
    location: { hash: '' }, history: { replaceState() {} },
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => { if (storage.fail) throw storage.fail; storage.set(key, value); } },
    console, setTimeout: (fn, delay) => { const timer = setTimeout(fn, delay); timers.add(timer); return timer; }, clearTimeout,
    AbortController, URL, TextDecoder, requestAnimationFrame: fn => fn(), fetch: fetcher,
  });
  for (const file of ['config.js', 'i18n.js', 'demo-data.js', 'process-tracker.js']) vm.runInContext(read(file), context);
  const script = read('app.js').replace("if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();",
    'window.__test = {state, providers, render, go, load, onFilesChosen, newConversation, submitMessage, retryMessage, openConversation, deleteConversation, answerToText, isRephraseRequest, conversationContext, historyForModel, normalizeOfficial, activeProvider, turnText, stopAnswer, exportHistory, MODEL_WAIT_MS, t};')
    .replace('}, CLIENT_TIMEOUT_MS);', '}, window.__clientTimeout || CLIENT_TIMEOUT_MS);')
    .replace('resolve(null), INDEX_ANSWER_TIMEOUT_MS)', 'resolve(null), window.__indexTimeout || INDEX_ANSWER_TIMEOUT_MS)');
  vm.runInContext(script, context);
  const api = window.__test;
  api.state.catalog = structuredClone(catalog);
  api.state.aiAvailable = true;
  api.go('home');
  t.after(() => { for (const timer of timers) clearTimeout(timer); });
  const change = (selector, value) => {
    const node = document.querySelector(selector);
    if (node.localName === 'select') { for (const option of node.querySelectorAll('option')) option.selected = false; const selected = Array.from(node.querySelectorAll('option')).find(option => option.value === value); if (selected) selected.selected = true; }
    else node.value = value;
    node.dispatchEvent(new window.Event(node.localName === 'select' ? 'change' : 'input', { bubbles: true }));
  };
  return { api, document, window, storage, change, clipboard };
}

test('every main view renders in both languages', async t => {
  const { api, document } = setup(t);
  for (const language of ['pt-BR', 'en']) {
    api.state.lang = language;
    for (const view of ['home', 'search', 'processes', 'settings', 'sources', 'privacy', 'terms', 'help']) {
      api.go(view);
      assert.ok(document.querySelector('#main').textContent.trim().length > 100, language + ':' + view);
      assert.doesNotMatch(document.querySelector('#main').textContent, /\bundefined\b/);
    }
  }
  await tick();
});

const processNumber = '00008323520184013202';
function processResponse(number = processNumber) {
  return { process: { number, tribunal: 'TRF1', activeParty: '<img src=x onerror=alert(1)>', passiveParty: 'Parte de teste', className: 'Classe de teste', provider: 'Escavador', verifiedAt: '2026-11-13', lastMovementAt: '2026-11-12' }, fetchedAt: '2026-11-15T10:00:00Z', movements: [{ id: '1', date: '2026-11-12', text: '<script>conteúdo do evento</script>', source: 'TRF1', url: 'javascript:alert(1)' }], nextPage: null, movementsUnavailable: false };
}

test('the drawer opens proceeding tracking and invalid numbers do not make requests', async t => {
  const calls = [];
  const { document, window, change } = setup(t, async (...args) => { calls.push(args); return Response.json({}); });
  document.querySelector('#btn-menu').click();
  document.querySelector('[data-go="processes"]').click();
  assert.equal(document.querySelector('#main h1').textContent, 'Acompanhar processo');
  assert.equal(document.querySelector('#drawer').getAttribute('aria-hidden'), 'true');
  change('#process-number', '0000832-36.2018.4.01.3202');
  document.querySelector('#process-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await tick();
  assert.match(document.querySelector('#process-error').textContent, /Confira o número/);
  assert.equal(calls.length, 0);
});

test('CPF discovery opens the official portal without collecting credentials and returns to the number field', t => {
  const { api, document, window, change } = setup(t);
  for (const language of ['pt-BR', 'en']) {
    api.state.lang = language; api.go('processes');
    const guide = document.querySelector('#process-cpf');
    assert.equal(guide.hasAttribute('open'), false);
    guide.open = true; guide.dispatchEvent(new window.Event('toggle'));
    const link = document.querySelector('#process-cpf-link');
    assert.equal(link.getAttribute('href'), 'https://www.jus.br/');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.match(link.getAttribute('rel'), /noopener/); assert.match(link.getAttribute('rel'), /noreferrer/);
    assert.match(guide.textContent, /CPF da Parte/);
    assert.match(guide.textContent, /ouro|gold-level/);
    assert.equal(guide.querySelector('input, iframe'), null);
    change('#process-number', processNumber);
    let focused = false;
    window.HTMLElement.prototype.focus = function () { focused = this.id === 'process-number'; };
    document.querySelector('#process-cpf-return').click();
    assert.equal(document.querySelector('#process-cpf').hasAttribute('open'), false);
    assert.equal(document.querySelector('#process-number').value, processNumber);
    assert.equal(focused, true);
  }
});

test('a CPF entered as a proceeding number stays off the API and opens the official search guide', async t => {
  const calls = [];
  const { api, document, window, storage, change } = setup(t, async (...args) => { calls.push(args); return Response.json(processResponse()); });
  api.go('processes');
  // Deliberately fictitious input: discovery does not require validating a CPF.
  for (const input of ['000.000.000-00', '00000000000']) {
    change('#process-number', input);
    document.querySelector('#process-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    assert.equal(document.querySelector('#process-cpf').hasAttribute('open'), true);
    assert.equal(document.querySelector('#process-number').value, '');
    assert.match(document.querySelector('#process-error').textContent, /CPF/);
    assert.equal(document.querySelector('.process-card'), null);
    assert.equal(calls.length, 0); assert.equal(storage.size, 0);
    document.querySelector('#process-cpf-return').click();
  }
  change('#process-number', processNumber);
  document.querySelector('#process-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await tick(); await tick();
  assert.equal(calls.length, 1); assert.ok(document.querySelector('.process-card'));
});

test('opening CPF discovery during an outstanding lookup ignores that lookup response', async t => {
  let resolveRequest;
  const { api, document, window, change } = setup(t, async () => new Promise(resolve => { resolveRequest = resolve; }));
  api.go('processes'); change('#process-number', processNumber);
  const submit = () => document.querySelector('#process-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  submit(); change('#process-number', '000.000.000-00'); submit();
  resolveRequest(Response.json(processResponse())); await tick(); await tick();
  assert.equal(document.querySelector('.process-card'), null);
  assert.equal(document.querySelector('#process-number').value, '');
  assert.match(document.querySelector('#process-error').textContent, /CPF/);
});

test('an unconfigured process service displays an honest error without a fabricated process card', async t => {
  const { api, document, window, change } = setup(t, async () => Response.json({ error: 'process_not_configured' }, { status: 503 }));
  api.go('processes'); change('#process-number', processNumber);
  document.querySelector('#process-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await tick(); await tick();
  assert.match(document.querySelector('#process-error').textContent, /ainda não foi ativada/);
  assert.equal(document.querySelector('.process-card'), null);
});

test('process data is escaped and local tracking stores no parties or event contents', async t => {
  const { api, document, window, storage, change } = setup(t, async () => Response.json(processResponse()));
  api.go('processes'); change('#process-number', processNumber);
  document.querySelector('#process-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await tick(); await tick();
  assert.ok(document.querySelector('.process-card'));
  assert.equal(document.querySelector('.process-card img,.process-card script,.process-card a[href^="javascript:"]'), null);
  assert.match(document.querySelector('.process-history').textContent, /<script>/);
  document.querySelector('#process-follow').click();
  const stored = storage.get('rossai.processes.v1');
  assert.equal(JSON.parse(stored).length, 1);
  assert.ok(stored.includes(processNumber)); assert.equal(stored.includes('Parte de teste'), false); assert.equal(stored.includes('conteúdo do evento'), false);
  assert.match(document.querySelector('.process-saved').textContent, /0000832-35/);
  document.querySelector('#process-follow').click();
  assert.deepEqual(JSON.parse(storage.get('rossai.processes.v1')), []);
});

test('process pagination merges duplicates and a new lookup does not show a previous proceeding on failure', async t => {
  let count = 0;
  const { api, document, window, change } = setup(t, async () => {
    count++;
    if (count === 3) return Response.json({ error: 'process_not_found' }, { status: 404 });
    return Response.json({ ...processResponse(), nextPage: count === 1 ? { cursor: 'next' } : null });
  });
  api.go('processes'); change('#process-number', processNumber);
  const submit = () => document.querySelector('#process-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  submit(); await tick(); await tick();
  document.querySelector('#process-more').click(); await tick(); await tick();
  assert.equal(document.querySelectorAll('.process-history li').length, 1);
  change('#process-number', '0018063-19.2013.8.26.0002'); submit(); await tick(); await tick();
  assert.equal(document.querySelector('.process-card'), null);
  assert.match(document.querySelector('#process-error').textContent, /não significa/);
});

test('leaving process tracking ignores late responses and does not overwrite the chat draft', async t => {
  let resolveRequest;
  const { api, document, window, change } = setup(t, async () => new Promise(resolve => { resolveRequest = resolve; }));
  change('#composer-input', 'Rascunho da conversa');
  api.go('processes'); change('#process-number', processNumber);
  document.querySelector('#process-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  api.go('home'); resolveRequest(Response.json(processResponse())); await tick(); await tick();
  assert.equal(document.querySelector('#process-result'), null);
  assert.equal(document.querySelector('#composer-input').value, 'Rascunho da conversa');
});

test('free DJEN lookup labels its limited coverage and displays cancellation updates without duplicating publications', async t => {
  let cancelled = false;
  const { api, document, window, change } = setup(t, async () => Response.json({ ...processResponse(), coverage: 'publications', process: { number: processNumber, tribunal: 'TRF1', provider: 'CNJ · DJEN', verifiedAt: '', lastMovementAt: '2026-11-13' }, movements: [{ id: 'djen-1', version: cancelled ? 'cancelled' : 'active', cancelled, date: '2026-11-13', text: 'Publicação de teste', source: 'DJEN', url: 'https://comunica.pje.jus.br/' }] }));
  api.go('processes'); change('#process-number', processNumber);
  document.querySelector('#process-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await tick(); await tick();
  assert.match(document.querySelector('#process-result').textContent, /Consulta gratuita/);
  assert.match(document.querySelector('#process-result').textContent, /não representa todo o histórico/);
  assert.equal(document.querySelector('.process-history h3').textContent, 'Publicações do DJEN');
  document.querySelector('#process-follow').click(); cancelled = true;
  document.querySelector('#process-refresh').click(); await tick(); await tick();
  assert.match(document.querySelector('#process-result').textContent, /novas ou alteradas/);
  assert.match(document.querySelector('.process-history').textContent, /cancelada/);
  assert.equal(document.querySelectorAll('.process-history li').length, 1);
});

test('an empty DJEN response remains trackable and does not claim that the proceeding was not found', async t => {
  const { api, document, window, change } = setup(t, async () => Response.json({ coverage: 'publications', found: false, process: { number: processNumber, provider: 'CNJ · DJEN' }, movements: [], nextPage: null }));
  api.go('processes'); change('#process-number', processNumber);
  document.querySelector('#process-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await tick(); await tick();
  assert.match(document.querySelector('.process-history').textContent, /não significa que o processo não exista/);
  assert.ok(document.querySelector('#process-follow'));
  assert.equal(document.querySelector('#process-error').textContent, '');
});

test('changing jurisdiction repeatedly does not multiply Enter submission handlers', t => {
  const { document, window, change } = setup(t);
  change('#home-region', 'MG'); change('#home-region', 'SP'); change('#home-region', 'GO');
  let submitted = 0;
  document.querySelector('#composer').requestSubmit = () => { submitted++; };
  change('#composer-input', 'Uma pergunta');
  const event = new window.Event('keydown', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'key', { value: 'Enter' });
  document.querySelector('#composer-input').dispatchEvent(event);
  assert.equal(submitted, 1);
});

test('new conversations and country controls are limited to Brazil while all states remain available', t => {
  const { api, document } = setup(t);
  for (const view of ['home', 'settings']) {
    api.go(view);
    const country = document.querySelector('select[data-role="country"]');
    assert.equal(country.disabled, true);
    assert.deepEqual(Array.from(country.options, option => option.value), ['BR']);
    assert.equal(document.querySelector('select[data-role="region"]').options.length, 28);
  }
  const conv = api.newConversation({ country: 'US', region: 'CA' });
  assert.equal(conv.country, 'BR'); assert.equal(conv.region, '');
  api.openConversation(conv.id);
  document.querySelector('#btn-jur').click();
  assert.deepEqual(Array.from(document.querySelector('#chat-country').options, option => option.value), ['BR']);
});

test('Brazil defaults replace unsupported stored preferences without relabelling legacy conversations', t => {
  const { api, storage } = setup(t);
  storage.set('rossai.state.v1', JSON.stringify({ country: 'US', region: 'MA', conversations: [{ id: 'legacy', country: 'US', region: 'MA', messages: [] }] }));
  api.load();
  assert.equal(api.state.country, 'BR'); assert.equal(api.state.region, '');
  assert.equal(api.state.conversations[0].country, 'US');
  assert.equal(api.state.conversations[0].region, 'MA');
});

test('unsent drafts stay with their conversation and the home draft stays separate', t => {
  const { api, document, change } = setup(t);
  change('#composer-input', 'Rascunho da tela inicial');
  const first = api.newConversation(); api.openConversation(first.id);
  change('#composer-input', 'Detalhes privados sobre a compra');
  const second = api.newConversation(); api.openConversation(second.id);
  assert.equal(document.querySelector('#composer-input').value, '');
  change('#composer-input', 'Dúvida sobre aluguel');
  api.openConversation(first.id);
  assert.equal(document.querySelector('#composer-input').value, 'Detalhes privados sobre a compra');
  api.openConversation(second.id);
  assert.equal(document.querySelector('#composer-input').value, 'Dúvida sobre aluguel');
  api.go('home');
  assert.equal(document.querySelector('#composer-input').value, 'Rascunho da tela inicial');
});

test('sending a home draft consumes it instead of restoring it as a later unsent question', async t => {
  const { api, document, change } = setup(t);
  api.providers.oficial.respond = async () => ({ mode: 'oficial', kind: 'answer', summary: 'Resposta', sources: [] });
  change('#composer-input', 'Minha pergunta enviada');
  await api.submitMessage('Minha pergunta enviada');
  api.go('home');
  assert.equal(document.querySelector('#composer-input').value, '');
});

test('retrying an earlier failure excludes messages that came after that question', async t => {
  const { api } = setup(t);
  const conv = api.newConversation();
  const failed = { id: 'earlier', role: 'assistant', provider: 'oficial', status: 'error', createdAt: Date.now(), lastInput: { text: 'Dúvida sobre uma compra', attachments: [] } };
  conv.messages = [
    { role: 'user', text: 'Dúvida sobre uma compra' }, failed,
    { role: 'user', text: 'Agora quero saber sobre aluguel' },
    { role: 'assistant', status: 'done', provider: 'oficial', createdAt: Date.now(), answer: { mode: 'oficial', kind: 'answer', summary: 'Resposta sobre aluguel', sources: [] } },
  ];
  api.openConversation(conv.id);
  let received;
  api.providers.oficial.respond = async input => {
    received = input.conv.messages;
    return { mode: 'oficial', kind: 'answer', summary: 'Resposta sobre a compra', sources: [] };
  };
  await api.retryMessage(failed, conv);
  assert.equal(received.length, 1);
  assert.equal(received[0].text, 'Dúvida sobre uma compra');
  assert.equal(conv.messages.length, 4);
});

test('in-flight responses and their retries keep the original state and history', async t => {
  const { api } = setup(t);
  api.state.region = 'MG';
  let begin, release, captured;
  const started = new Promise(resolve => { begin = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  api.providers.oficial.respond = async input => {
    begin(); await gate;
    captured = { country: input.conv.country, region: input.conv.region, history: Array.from(input.conv.messages, message => message.text) };
    throw { code: 'api_error' };
  };
  const pending = api.submitMessage('Minha dúvida inicial'); await started;
  const conv = api.state.conversations[0];
  conv.region = 'SP'; conv.messages.push({ role: 'system', text: 'Jurisdição alterada para São Paulo' });
  release(); await pending;
  assert.deepEqual(captured, { country: 'BR', region: 'MG', history: ['Minha dúvida inicial'] });
  const failed = conv.messages.find(message => message.role === 'assistant');
  api.providers.oficial.respond = async input => {
    assert.equal(input.conv.region, 'MG');
    assert.equal(input.conv.messages.length, 1);
    return { mode: 'oficial', kind: 'answer', summary: 'Resposta', sources: [] };
  };
  await api.retryMessage(failed, conv);
  assert.equal(failed.status, 'done'); assert.equal(conv.region, 'SP');
});

test('attachment-only messages can be sent after confirming the file', t => {
  const { api, document } = setup(t);
  assert.equal(document.querySelector('#btn-send').disabled, true);
  api.onFilesChosen([{ name: 'contrato.pdf', type: 'application/pdf', size: 100 }]);
  document.querySelector('#modal-ok').click();
  assert.equal(api.state.pending.length, 1);
  assert.equal(document.querySelector('#btn-send').disabled, false);
});

test('attachment selection enforces the server file count', t => {
  const { api, document } = setup(t);
  api.onFilesChosen(Array.from({ length: 5 }, (_, index) => ({ name: index + '.pdf', type: 'application/pdf', size: 100 })));
  document.querySelector('#modal-ok').click();
  assert.equal(api.state.pending.length, 4);
});

test('combined attachments fit within the API request budget', t => {
  const { api, document } = setup(t);
  api.onFilesChosen([0, 1].map(index => ({ name: index + '.pdf', type: 'application/pdf', size: 12 * 1024 * 1024 })));
  document.querySelector('#modal-ok').click();
  assert.equal(api.state.pending.length, 1);
});

test('retry retains original file contents in memory after a provider error', async t => {
  const { api } = setup(t);
  const file = { marker: 'original PDF contents' };
  let attempts = 0;
  api.providers.oficial.respond = async input => {
    if (++attempts === 1) throw { code: 'api_error' };
    assert.equal(input.attachments[0].file, file);
    return { mode: 'oficial', kind: 'answer', summary: 'Resposta de teste', sources: [] };
  };
  await api.submitMessage('Explique o documento', [{ name: 'contrato.pdf', type: 'application/pdf', size: 10, file }]);
  const conversation = api.state.conversations[0];
  const message = conversation.messages[1];
  assert.equal(message.status, 'error');
  await api.retryMessage(message, conversation);
  assert.equal(message.status, 'done');
  assert.equal(attempts, 2);
});

test('restoring history converts interrupted responses into a retryable error', t => {
  const { api, storage } = setup(t);
  storage.set('rossai.state.v1', JSON.stringify({ conversations: [{ id: 'old', messages: [{ role: 'assistant', status: 'loading' }] }] }));
  api.load();
  assert.equal(api.state.conversations[0]?.messages[0]?.status, 'error');
});

test('user questions are rendered as text rather than executable markup', async t => {
  const { api, document } = setup(t);
  api.providers.oficial.respond = async () => ({ mode: 'oficial', kind: 'answer', summary: 'Resposta', sources: [] });
  await api.submitMessage('<img src=x onerror=alert(1)>');
  assert.equal(document.querySelector('.bubble img'), null);
  assert.match(document.querySelector('.bubble').textContent, /<img/);
});

test('repository search and reading preserve text and escape returned markup', async t => {
  const result = { id: 'a'.repeat(64), title: 'Lei de teste', scope: 'federal', summary: '<img src=x>', excerpt: 'Identificação', text_version: 'original', repository_ref: 'b'.repeat(40), repository_path: 'federal/lei.md', source_url: 'https://example.gov.br/lei' };
  const calls = [];
  const { api, document, window, change } = setup(t, async (url, options) => {
    const body = JSON.parse(options.body); calls.push(body.op);
    return Response.json(body.op === 'search' ? { results: [result], hasMore: false } : body.op === 'repository_read' ? { markdown: '<script>alert(1)</script>\nArt. 1º Texto.' } : { documents: 235 });
  });
  api.go('search'); await tick();
  change('#corpus-query', 'seguro rural');
  document.querySelector('#corpus-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await tick(); await tick();
  assert.ok(document.querySelector('[data-read-corpus]'));
  assert.equal(document.querySelector('.corpus-result img'), null);
  document.querySelector('[data-read-corpus]').click(); await tick(); await tick();
  assert.equal(document.querySelector('.corpus-fulltext script'), null);
  assert.match(document.querySelector('.corpus-fulltext').textContent, /Art\. 1º/);
  assert.ok(calls.includes('repository_read'));
});

test('news and precedents use their own search operation and keep law filters out of the way', async t => {
  const calls=[];
  const {api,document,window,change}=setup(t,async (_url,options)=>{
    const body=JSON.parse(options.body);calls.push(body);
    return Response.json(body.op==='knowledge_search'?{results:[{id:'stj-1',contentType:'precedent',title:'STJ · Tema 1',summary:'<script>unsafe</script>',source_url:'javascript:alert(1)'}],hasMore:false,fetchedAt:'2026-11-16T12:00:00Z'}:{documents:15252,fullTexts:15252,catalogDocuments:1218984});
  });
  api.go('search');await tick();change('#corpus-kind','precedents');
  assert.equal(document.querySelector('#corpus-law-filters').hidden,true);
  change('#corpus-query','consumidor');document.querySelector('#corpus-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
  await tick();await tick();
  assert.equal(calls.find(c=>c.op==='knowledge_search').kind,'precedents');
  assert.equal(document.querySelector('.corpus-result script'),null);assert.equal(document.querySelector('.corpus-result a'),null);
  assert.equal(document.querySelector('[data-read-corpus]'),null);
  change('#corpus-kind','news');assert.equal(document.querySelectorAll('.corpus-result').length,0);
  change('#corpus-kind','laws');assert.equal(document.querySelector('#corpus-law-filters').hidden,false);
});

test('source status distinguishes catalog files from stored texts without exposing administration', async t=>{
  const {api,document}=setup(t,async()=>Response.json({documents:30,fullTexts:20,catalogDocuments:1000}));
  api.go('sources');document.querySelector('#refresh-corpus-status').click();await tick();await tick();
  assert.match(document.querySelector('.corpus-coverage').textContent,/20 textos importados/);
  assert.match(document.querySelector('.corpus-coverage').textContent,/1\.000 arquivos/);
  assert.equal(document.querySelector('input[type=password]'),null);
});

test('a law outside the bundled catalog reaches the answer as actual excerpts after search preparation', async t=>{
  const calls=[];
  const {api}=setup(t,async(_url,options)=>{
    const body=JSON.parse(options.body);calls.push(body);
    if(body.op==='prepare')return Response.json({terms:['aposentadoria deficiência'],laws:body.catalog.some(l=>l.id==='passage-1')?['passage-1']:[],references:[{family:'leis-complementares',number:'142',year:2013}]});
    if(body.op==='search')return Response.json({results:[{id:'a'.repeat(64),title:'Lei Complementar 142/2013',article:'Art. 1º',excerpt:'Aposentadoria da pessoa com deficiência.',content_mode:'full',repository_ref:'b'.repeat(40),repository_path:'federal/leis-complementares/2013/lcp-142-2013-05-08.md',source_url:'https://www.planalto.gov.br/lei',text_version:'Edição original'}]});
    return Response.json({answer:{kind:'answer',summary:'A lei trata da aposentadoria da pessoa com deficiência.',sourcesSay:[{title:'LCP 142',text:'Explicação do trecho consultado.',ref:1}],sources:[{ref:1,why:'Base consultada'}]}});
  });
  api.state.catalog.laws=[];api.state.mode='oficial';
  await api.submitMessage('O que a Lei Complementar 142/2013 diz sobre aposentadoria?');
  const search=calls.find(c=>c.op==='search');assert.equal(search.references[0].number,'142');
  assert.equal(calls[0].op,'prepare');
  const answer=calls.find(c=>c.op==='answer');assert.ok(answer.excerpts.some(e=>e.article==='Art. 1º'&&/deficiência/.test(e.excerpt)));
  assert.equal(api.state.conversations[0].messages.at(-1).answer.sources[0].imported,true);
});

function tvConversation(api) {
  const law = JSON.parse(read('data/laws/l8078.json'));
  const article = law.articles.find(item => item.id === '18');
  const conv = api.newConversation();
  conv.messages.push({ role: 'user', text: 'Comprei uma TV e ela veio com defeito. Como funciona o conserto?' });
  conv.messages.push({ id: 'previous', role: 'assistant', status: 'done', provider: 'oficial', createdAt: Date.now(), answer: {
    mode: 'oficial', kind: 'answer', summary: 'O fornecedor deve responder pelo vício do produto, observadas as regras do CDC.',
    sources: [{ lawId: law.id, name: law.name, shortName: law.shortName, article: article.label, heading: article.heading,
      excerpt: article.text, status: 'vigente', url: law.url + '#art18', retrievedAt: law.retrievedAt, version: 'v1', n: 1 }],
    warnings: ['A explicação está limitada aos trechos selecionados.'],
  } });
  api.openConversation(conv.id);
  return conv;
}

test('asking for a simpler explanation reuses the TV topic and its verified excerpts', async t => {
  const calls = [];
  const { api } = setup(t, async (url, options) => {
    const body = JSON.parse(options.body); calls.push(body);
    assert.equal(body.op, 'answer', 'rephrasing must not launch an unrelated legal search');
    assert.match(body.question, /TV/);
    assert.match(body.question, /REFORMULAÇÃO/);
    assert.match(body.question, /ESTILO PARA PÚBLICO GERAL/);
    assert.match(body.question, /Não acrescente prazos, direitos ou conclusões/);
    assert.ok(body.history.some(turn => turn.role === 'user' && /TV/.test(turn.text)));
    assert.equal(body.excerpts[0].article, 'Art. 18');
    return Response.json({ answer: { kind: 'answer', summary: 'Em palavras simples: a loja e o fabricante respondem pelo defeito da TV.',
      sources: [{ ref: 1, why: 'Vício do produto' }], sourcesSay: [], warnings: [] } });
  });
  const conv = tvConversation(api);
  await api.submitMessage('explique de maneira mais facil');
  const answer = conv.messages.at(-1).answer;
  assert.equal(calls.length, 1);
  assert.equal(answer.kind, 'answer');
  assert.match(answer.summary, /TV/);
  assert.equal(answer.sources[0].lawId, 'l8078');
  assert.ok(answer.warnings.includes('A explicação está limitada aos trechos selecionados.'));
});

test('rephrase recognition accepts ordinary wording without swallowing a new topic', t => {
  const { api } = setup(t);
  for (const question of ['explique de maneira mais facil', 'não entendi', 'pode explicar melhor com um exemplo?', 'resuma em poucas palavras', 'explique sem juridiquês', 'could you explain that more simply?']) {
    assert.equal(api.isRephraseRequest(question), true, question);
  }
  for (const question of ['explique o aviso prévio', 'quero saber sobre férias', 'explique de forma simples a LGPD']) {
    assert.equal(api.isRephraseRequest(question), false, question);
  }
});

test('new subjects do not inherit the previous answer sources', t => {
  const { api } = setup(t);
  const conv = tvConversation(api);
  const context = api.conversationContext(conv, 'Agora quero saber sobre férias no trabalho');
  assert.equal(context.rephrase, false);
  assert.equal(context.query, 'Agora quero saber sobre férias no trabalho');
  assert.equal(context.sources.length, 0);
});

test('substantive follow-ups supply both user turns and the previous topic to search', t => {
  const { api } = setup(t);
  const conv = tvConversation(api);
  conv.messages.push({ role: 'user', text: 'e se a loja não resolver?' }, { role: 'assistant', status: 'loading' });
  const context = api.conversationContext(conv, 'e se a loja não resolver?');
  assert.match(context.searchQuestion, /e se a loja não resolver/);
  assert.match(context.searchQuestion, /TV/);
  const history = api.historyForModel(conv, 'e se a loja não resolver?');
  assert.equal(history.length, 2);
  assert.equal(history[0].role, 'user');
  assert.equal(history[1].role, 'assistant');
});

test('a rephrase with no prior conversation asks which answer to explain', async t => {
  let called = false;
  const { api } = setup(t, async () => { called = true; return Response.json({}); });
  await api.submitMessage('explique de outra maneira');
  const answer = api.state.conversations[0].messages.at(-1).answer;
  assert.equal(answer.kind, 'clarify');
  assert.match(answer.summary, /qual é a sua dúvida/);
  assert.equal(called, false);
});

test('a jurisdiction change disables reuse of earlier source snapshots', t => {
  const { api } = setup(t);
  const conv = tvConversation(api);
  conv.messages.push({ role: 'system', text: 'Jurisdição alterada' });
  assert.equal(api.conversationContext(conv, 'explique de maneira mais fácil').sources.length, 0);
});

test('rephrasing a previous source-search failure searches the original TV issue again', t => {
  const { api } = setup(t);
  const conv = tvConversation(api);
  conv.messages[1].answer.kind = 'nosources';
  conv.messages[1].answer.sources = [];
  const context = api.conversationContext(conv, 'explique de maneira mais fácil');
  assert.match(context.query, /TV/);
  assert.match(context.answerQuestion, /Dúvida original/);
  assert.equal(context.sources.length, 0);
});

const officialSources = [{ n: 1, lawId: 'l8078', name: 'Lei nº 8.078/1990', shortName: 'CDC', article: 'Art. 49', heading: '', status: 'vigente', url: 'https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm#art49', retrievedAt: '2026-11-13', version: 'v1', excerpt: 'Art. 49. O consumidor pode desistir do contrato...' }];

test('claims citing excerpts that were never consulted are dropped and no source is added to dress them up', t => {
  const { api } = setup(t);
  const answer = api.normalizeOfficial({ kind: 'answer', summary: 'Resumo.', sourcesSay: [{ title: 'Afirmação', text: 'Diz algo', ref: 999999 }, { title: 'Sem referência', text: 'Outra coisa', ref: null }], sources: [{ ref: 999999, why: 'x' }], depends: [], nextSteps: [], questions: [], mentions: [], document: null, limitNotice: null, warnings: [] }, officialSources, []);
  assert.equal(answer.sourcesSay.length, 0);
  assert.equal(answer.sources.length, 0);
  assert.ok(answer.notices.some(w => /2 afirmaç/.test(w)), 'removed claims are a technical note');
  assert.ok(answer.warnings.some(w => /não indicou em quais trechos/.test(w)));
  const valid = api.normalizeOfficial({ kind: 'answer', summary: 'Resumo.', sourcesSay: [{ title: 'Afirmação', text: 'Diz algo', ref: 1 }], sources: [{ ref: 1, why: 'x' }], warnings: [] }, officialSources, []);
  assert.equal(valid.sources.length, 1); assert.equal(valid.sourcesSay[0].ref, 1); assert.equal(valid.warnings.length, 0);
});

test('a nosources answer keeps the specific explanation and questions the model returned', t => {
  const { api } = setup(t);
  const answer = api.normalizeOfficial({ kind: 'nosources', summary: 'Os trechos tratam de compras, não de aluguel.', questions: ['O contrato é residencial ou comercial?'], sourcesSay: [], sources: [], warnings: [] }, officialSources, []);
  assert.equal(answer.kind, 'nosources');
  assert.equal(answer.summary, 'Os trechos tratam de compras, não de aluguel.');
  assert.deepEqual(answer.questions, ['O contrato é residencial ou comercial?']);
  assert.equal(answer.sources.length, 0);
});

test('official mode never falls back to the demonstration when the law base is unavailable', async t => {
  const { api, document } = setup(t, async url => String(url).includes('catalog.json') ? new Response('', { status: 404 }) : Response.json({ results: [] }));
  api.state.catalog = null; api.state.mode = 'oficial';
  assert.equal(api.activeProvider().id, 'oficial');
  api.submitMessage('Posso cancelar uma compra pela internet?');
  for (let i = 0; i < 40 && !document.querySelector('.error-card'); i++) await tick();
  const error = document.querySelector('.error-card');
  assert.ok(error, 'error card expected');
  assert.match(error.textContent, /base de leis/);
  assert.ok(error.querySelector('[data-retry]'));
  assert.ok(!document.querySelector('.badge-demo'));
});

test('document excerpts from a previous answer travel with the history sent to the model', t => {
  const { api } = setup(t);
  const conv = { messages: [
    { role: 'user', text: 'O que diz este contrato?', attachments: [{ name: 'contrato.pdf' }], status: 'done' },
    { role: 'assistant', status: 'done', answer: { summary: 'A cláusula 9 fixa multa.', document: { name: 'contrato.pdf', notes: ['Contrato de 6 páginas.'], excerpts: [{ ref: 'Cláusula 9ª', quote: 'multa de três mensalidades', inDocument: 'multa fixa', inLaw: '' }], warnings: [] } } },
  ] };
  const history = api.historyForModel(conv, 'E a renovação automática?');
  assert.match(history[0].text, /contrato\.pdf/);
  assert.match(history[1].text, /Cláusula 9ª: "multa de três mensalidades"/);
  assert.match(history[1].text, /Documento analisado/);
  assert.match(history[1].text, /anexe o arquivo novamente/);
});

test('one law that fails to load does not sink the retrieval; the answer flags the partial coverage', async t => {
  const ops = []; const files = [];
  const { api } = setup(t, async (url, options) => {
    const address = String(url);
    if (address.includes('data/laws/')) {
      files.push(address);
      if (files.length > 1) return new Response('', { status: 502 });
      return Response.json({ id: 'l8078', name: 'Lei nº 8.078, de 11 de setembro de 1990 (Código de Defesa do Consumidor)', shortName: 'Código de Defesa do Consumidor', number: 'Lei nº 8.078/1990', type: 'lei', jurisdiction: 'Brasil · Federal', url: 'https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm', retrievedAt: '2026-11-13T00:00:00.000Z', version: 'v1', source: 'Planalto — Portal da Legislação', articles: [{ id: '49', label: 'Art. 49', heading: 'CAPÍTULO VI · Da Proteção Contratual', status: 'vigente', hasHistory: false, text: 'Art. 49. O consumidor pode desistir do contrato, no prazo de 7 dias a contar de sua assinatura ou do ato de recebimento do produto, sempre que a contratação ocorrer fora do estabelecimento comercial, especialmente por telefone ou a domicílio.' }] });
    }
    const body = JSON.parse(options.body); ops.push(body.op);
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') return Response.json(body.catalog.some(law => /^passage-/.test(law.id)) ? { terms: [], laws: ['passage-1'] } : { terms: ['desistir', 'arrependimento'], laws: ['l8078', 'l10406', 'cf88'] });
    return Response.json({ answer: { kind: 'answer', summary: 'Você pode desistir em 7 dias.', sourcesSay: [{ title: 'CDC', text: 'Prazo de 7 dias.', ref: 1 }], sources: [{ ref: 1, why: 'Direito de arrependimento' }], warnings: [] } });
  });
  api.state.mode = 'oficial';
  await api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'done', message.error);
  assert.ok(files.length >= 2, 'more than one law should have been requested');
  assert.ok(ops.includes('answer'), 'the answer step must still run with the laws that loaded');
  assert.equal(message.answer.sources[0].lawId, 'l8078');
  assert.ok(message.answer.notices.some(w => /Não consegui carregar o texto de: /.test(w) && /Código Civil|Constituição/.test(w)), JSON.stringify(message.answer.notices));
});

test('when every selected law fails to load the answer is a recoverable error, not a silent empty result', async t => {
  const { api, document } = setup(t, async (url, options) => {
    if (String(url).includes('data/laws/')) return new Response('', { status: 502 });
    const body = JSON.parse(options.body);
    if (body.op === 'search') return Response.json({ results: [] });
    return Response.json({ terms: ['desistir'], laws: ['l8078'] });
  });
  api.state.mode = 'oficial';
  await api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'error');
  assert.match(message.error, /texto da norma/);
  assert.ok(document.querySelector('.error-card [data-retry]'));
});

test('the copied text carries the imported-corpus provenance shown on screen', t => {
  const { api } = setup(t);
  const imported = { n: 1, lawId: 'corpus-abc', imported: true, name: 'Lei Estadual nº 1/2020', shortName: 'Lei 1/2020', article: 'Art. 3º', status: 'nao_confirmada', url: 'https://www.al.sp.gov.br/norma/1', retrievedAt: '2026-11-01', version: 'abcdef123456', corpusVersion: 'edição 2024-05-01', repositoryPath: 'estadual/SP/lei-1-2020.md', repositoryRef: 'a'.repeat(40), excerpt: 'Art. 3º Texto.' };
  const answer = { mode: 'oficial', kind: 'answer', corpus: true, summary: 'Resumo.', sourcesSay: [{ title: 'Lei 1/2020 · Art. 3º', text: 'Diz algo', ref: 1 }], sources: [imported], warnings: [], capturedAt: '2026-11-13' };
  const text = api.answerToText(answer, { id: 'm1' });
  assert.match(text, /trechos importados do ctresb\/leis/);
  assert.doesNotMatch(text, /Planalto ou Câmara/);
  assert.match(text, /Acervo importado · ctresb\/leis/);
  assert.match(text, /edição 2024-05-01/);
  assert.match(text, /Vigência não verificada/);
  assert.match(text, /https:\/\/github\.com\/ctresb\/leis\/blob\/a{40}\/estadual\/SP\/lei-1-2020\.md/);
  assert.doesNotMatch(text, /undefined/);
});

test('a storage failure is reported, keeps the conversation on screen and offers an export', async t => {
  const { api, document, storage } = setup(t);
  api.state.conversations.length = 0;
  storage.fail = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
  api.providers.oficial.respond = async () => ({ mode: 'oficial', kind: 'answer', summary: 'Resposta guardada só em memória.', sources: [] });
  await api.submitMessage('Minha pergunta');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.ok(api.state.storageError && api.state.storageError.quota, 'quota failure expected to be recorded');
  assert.equal(api.state.conversations.length, 1, 'the conversation stays in memory');
  assert.match(document.querySelector('#messages').textContent, /Resposta guardada só em memória/);
  const notice = document.querySelector('#storage-notice');
  assert.ok(notice, 'storage notice expected');
  assert.match(notice.textContent, /armazenamento local deste navegador está cheio/);
  assert.ok(notice.querySelector('[data-export-history]'));
  assert.ok(document.querySelector('#toast-root').textContent.includes('Armazenamento cheio'));
  storage.fail = null;
  document.querySelector('[data-retry-save]').click();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(api.state.storageError, null);
  assert.ok(!document.querySelector('#storage-notice'), 'notice disappears once saving works again');
  assert.ok(storage.get('rossai.state.v1'), 'state persisted after retry');
});

test('exporting the history produces a readable text of every conversation', async t => {
  const { api, document, clipboard } = setup(t);
  api.state.conversations.length = 0;
  api.providers.oficial.respond = async () => ({ mode: 'oficial', kind: 'answer', summary: 'Resposta exportável.', sources: [] });
  await api.submitMessage('Pergunta para exportar');
  api.exportHistory();
  await tick();
  assert.equal(clipboard.length, 1, 'without file downloads the export falls back to the clipboard');
  assert.match(clipboard[0], /Histórico de conversas/);
  assert.match(clipboard[0], /Você: Pergunta para exportar/);
  assert.match(clipboard[0], /Resposta exportável/);
  assert.doesNotMatch(clipboard[0], /undefined/);
  assert.match(document.querySelector('#toast-root').textContent, /copiado/);
});

test('a running answer can be stopped from the interface and the stop is explained honestly', async t => {
  const { api, document } = setup(t);
  api.state.mode = 'demo';
  const pending = api.submitMessage('Posso cancelar uma compra pela internet?');
  await tick();
  assert.ok(api.state.busy, 'answer should be in flight');
  const stop = document.querySelector('#btn-stop'); const send = document.querySelector('#btn-send');
  assert.ok(stop && !stop.hasAttribute('hidden'), 'Stop button visible while busy');
  assert.ok(send.hasAttribute('hidden'), 'Send button hidden while busy');
  assert.ok(document.querySelector('.msg [data-stop]'), 'the loading card offers Stop too');
  stop.click();
  await pending;
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'error');
  assert.match(message.error, /interrompida a seu pedido/);
  assert.match(message.error, /pode ter sido processado/);
  assert.ok(document.querySelector('.error-card [data-retry]'));
  assert.ok(document.querySelector('#btn-stop').hasAttribute('hidden'));
  assert.ok(!document.querySelector('#btn-send').hasAttribute('hidden'));
  assert.equal(api.state.busy, null);
});

test('a client-side deadline ends an endless wait with a distinct, retryable message', async t => {
  const { api, document, window } = setup(t, (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  }));
  window.__clientTimeout = 60;
  api.state.mode = 'oficial';
  await api.submitMessage('Posso cancelar uma compra pela internet?');
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'error');
  assert.match(message.error, /demorou mais do que o esperado/);
  assert.ok(document.querySelector('.error-card [data-retry]'));
  assert.equal(api.state.busy, null);
});

test('generic clarification questions appear only when the model gave no explanation of its own', t => {
  const { api } = setup(t);
  const specific = api.normalizeOfficial({ kind: 'nosources', summary: 'Os trechos tratam de responsabilidade por danos, não dos prazos para reclamar de um defeito.', questions: [], sourcesSay: [], sources: [], warnings: [] }, officialSources, []);
  assert.deepEqual(specific.questions, []);
  assert.equal(specific.nextSteps.length, 1);
  const empty = api.normalizeOfficial({ kind: 'nosources', summary: '', questions: [], sourcesSay: [], sources: [], warnings: [] }, officialSources, []);
  assert.match(empty.summary, /Não consegui confirmar trechos suficientes/);
  assert.equal(empty.questions.length, 2);
});

function lawServingFetcher(onOp) {
  return async (url, options) => {
    const address = String(url);
    const match = address.match(/data\/(laws\/[a-z0-9_-]+\.json)/i);
    if (match) return Response.json(JSON.parse(read('data/' + match[1])));
    return onOp(JSON.parse(options.body));
  };
}

test('when the relevance check fails the answer still uses the governing excerpts and says how they were chosen', async t => {
  const ops = []; let answerExcerpts = [];
  const { api } = setup(t, lawServingFetcher(body => {
    ops.push(body.op);
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') {
      if (body.catalog.some(law => /^passage-/.test(law.id))) return Response.json({ error: 'upstream', status: 503 }, { status: 502 });
      return Response.json({ terms: ['vício do produto', 'garantia legal'], laws: ['l8078'] });
    }
    answerExcerpts = body.excerpts.map(excerpt => excerpt.article);
    return Response.json({ answer: { kind: 'answer', summary: 'Você tem 30 dias para o conserto.', sourcesSay: [{ title: 'CDC', text: 'Prazo de 30 dias.', ref: 1 }], sources: [{ ref: 1, why: 'vício' }], warnings: [] } });
  }));
  api.state.mode = 'oficial';
  await api.submitMessage('comprei um celular faz 2 semanas e ele deu problema na bateria');
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'done', message.error);
  assert.equal(message.answer.kind, 'answer');
  assert.ok(ops.includes('answer'), 'the answer step must still run');
  assert.ok(answerExcerpts.includes('Art. 18') && answerExcerpts.includes('Art. 26'), answerExcerpts.join(', '));
  assert.ok(answerExcerpts.length <= 5);
  assert.ok(message.answer.notices.some(w => /verificação automática de relevância não estava disponível/.test(w)));
});

test('when the model is down the excerpts are still shown with an honest notice instead of only an error', async t => {
  const { api, document } = setup(t, lawServingFetcher(body => {
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare' && !body.catalog.some(law => /^passage-/.test(law.id))) return Response.json({ terms: ['vício do produto'], laws: ['l8078'] });
    return Response.json({ error: 'upstream_timeout' }, { status: 504 });
  }));
  api.state.mode = 'oficial';
  await api.submitMessage('comprei um celular faz 2 semanas e ele deu problema na bateria');
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'done', message.error);
  assert.match(message.answer.summary, /não está disponível neste momento/);
  assert.ok(message.answer.sources.some(source => source.article === 'Art. 18'));
  assert.match(document.querySelector('#messages').textContent, /Art\. 18/);
});

test('an answer produced by the fallback model carries a visible warning', t => {
  const { api } = setup(t);
  const answer = api.normalizeOfficial({ kind: 'answer', summary: 'Resumo.', sourcesSay: [{ title: 'Afirmação', text: 'Diz algo', ref: 1 }], sources: [{ ref: 1, why: 'x' }], warnings: [], fallbackModel: true }, officialSources, []);
  assert.ok(answer.notices.some(w => /modelo alternativo/.test(w)));
});

test('the settings screen shows the version so an update can be confirmed', t => {
  const { api, document } = setup(t);
  api.go('settings');
  assert.match(document.querySelector('#about-version').textContent, /Versão de desenvolvimento/);
  api.state.lang = 'en'; api.go('settings');
  assert.match(document.querySelector('#about-version').textContent, /Development version/);
});

const INDEX_REF = 'c9f21b4ab11aa0d7ca6fe861d75028e94219c2d6';
const indexRequests = [];
const indexManifest = { repository: 'ctresb/leis', ref: INDEX_REF, generatedAt: '2026-11-25T12:28:48.000Z', total: 1218984, units: {
  'raiz': { scope: 'federal', family: 'constituicao', count: 1, parts: ['raiz.1.json'] },
  'federal/leis-ordinarias': { scope: 'federal', family: 'leis-ordinarias', count: 2, parts: ['federal__leis-ordinarias.1.json'] },
  'estaduais/SP': { scope: 'estadual', uf: 'SP', count: 1, parts: ['estaduais__SP.1.json'] },
  'reguladores/anvisa': { scope: 'regulador', family: 'anvisa', count: 1, parts: ['reguladores__anvisa.1.json'] },
} };
const indexShards = {
  'raiz.1.json': { entries: [{ p: 'constituicao.md', h: 'f'.repeat(16), t: 'Constituição Federal de 1988' }] },
  'federal__leis-ordinarias.1.json': { entries: [
    { p: '2020/lei-99999-2020-02-02.md', h: 'a'.repeat(16), t: 'Lei nº 99.999 de 02/02/2020', e: 'Dispõe sobre a garantia de baterias de celulares e dá outras providências.', k: 'Lei Ordinária', n: '99999', d: '2020-02-02' },
    { p: '1990/lei-8078-1990-09-11.md', h: 'b'.repeat(16), t: 'Lei nº 8.078 de 11/09/1990', e: 'Dispõe sobre a proteção do consumidor e dá outras providências.', k: 'Lei Ordinária', n: '8078', d: '1990-09-11' },
  ] },
  'estaduais__SP.1.json': { entries: [{ p: 'leis-ordinarias/2015/lei-5-2015-01-01.md', h: 'c'.repeat(16), t: 'Lei nº 5 de 01/01/2015', e: 'Dispõe sobre a troca de baterias de celulares no Estado de São Paulo.', k: 'Lei Ordinária', n: '5', d: '2015-01-01' }] },
  'reguladores__anvisa.1.json': { entries: [{ p: 'resolucoes/2020/rdc-1-2020.md', h: 'd'.repeat(16), t: 'RDC nº 1 de 2020', e: 'Dispõe sobre baterias em equipamentos médicos.', k: 'Resolução', n: '1', d: '2020-01-01' }] },
};
function indexFetcher(onApi) {
  return async (url, options) => {
    const address = String(url);
    if (address.startsWith('https://matheusbauto-blip.github.io/ross-ai/index/')) {
      const file = address.slice('https://matheusbauto-blip.github.io/ross-ai/index/'.length).replace(/\?v=.*$/, '');
      indexRequests.push({ address, cache: options && options.cache });
      if (file === 'manifest.json') return Response.json(indexManifest);
      return indexShards[file] ? Response.json(indexShards[file]) : new Response('', { status: 404 });
    }
    const match = address.match(/data\/(laws\/[a-z0-9_-]+\.json)/i);
    if (match) return Response.json(JSON.parse(read('data/' + match[1])));
    return onApi(JSON.parse(options.body));
  };
}

test('the search page combines the imported corpus with the full repository index and reads an entry by path and hash', async t => {
  const reads = [];
  const { api, document, window, change } = setup(t, indexFetcher(body => {
    if (body.op === 'corpus_stats') return Response.json({ documents: 15487, fullTexts: 15252, catalogDocuments: 1218984 });
    if (body.op === 'search') return Response.json({ results: [], hasMore: false });
    if (body.op === 'repository_read') { reads.push(body); return Response.json({ document: { title: 'Lei nº 99.999 de 02/02/2020', source_url: 'https://www.planalto.gov.br/teste' }, markdown: '# Lei\n\n**Art. 1º** As baterias de celulares têm garantia mínima de um ano.', localCopy: false }); }
    return Response.json({});
  }));
  api.go('search');
  for (let i = 0; i < 20 && !/Índice completo/.test(document.querySelector('#index-status').textContent); i++) await tick();
  assert.match(document.querySelector('#index-status').textContent, /1\.218\.984 textos/);
  change('#corpus-query', 'garantia bateria celular');
  document.querySelector('#corpus-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  for (let i = 0; i < 40 && !document.querySelector('.badge-index'); i++) await tick();
  const results = Array.from(document.querySelectorAll('.corpus-result'));
  assert.ok(results.length >= 1, 'index results expected');
  assert.match(results[0].textContent, /Lei nº 99\.999/);
  assert.match(results[0].textContent, /Índice do repositório/);
  assert.ok(!results.some(r => /São Paulo/.test(r.textContent)), 'state shards are not loaded without a state');
  assert.match(results[0].querySelector('a[href*="github.com/ctresb/leis/blob/"]').getAttribute('href'), new RegExp(INDEX_REF + '/federal/leis-ordinarias/2020/lei-99999-2020-02-02\\.md$'));
  results[0].querySelector('[data-read-corpus]').click();
  for (let i = 0; i < 40 && !reads.length; i++) await tick();
  await tick();
  assert.deepEqual(reads[0], { op: 'repository_read', path: 'federal/leis-ordinarias/2020/lei-99999-2020-02-02.md', ref: INDEX_REF, hash: 'a'.repeat(16) });
  const manifestRequest = indexRequests.find(r => /manifest\.json$/.test(r.address));
  assert.equal(manifestRequest.cache, 'no-cache', 'the manifest is always revalidated');
  const shardRequest = indexRequests.find(r => /federal__leis-ordinarias\.1\.json/.test(r.address));
  assert.match(shardRequest.address, /\?v=2026-11-25T12%3A28%3A48\.000Z$/, 'shards carry the index version');
  assert.equal(shardRequest.cache, 'force-cache');
  assert.match(results[0].querySelector('.corpus-fulltext').textContent, /garantia mínima de um ano/);
  // Choosing a state adds its shard; the regulatory scope needs an agency.
  change('#corpus-uf', 'SP');
  document.querySelector('#corpus-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  for (let i = 0; i < 40 && !/São Paulo/.test(document.querySelector('#corpus-results').textContent); i++) await tick();
  assert.match(document.querySelector('#corpus-results').textContent, /Estado de São Paulo/);
  change('#corpus-scope', 'regulador');
  for (let i = 0; i < 10 && !document.querySelector('#corpus-organ option[value="anvisa"]'); i++) await tick();
  assert.ok(document.querySelector('#corpus-organ option[value="anvisa"]'), 'agency list comes from the manifest');
  document.querySelector('#corpus-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  for (let i = 0; i < 40 && !/escolha o órgão/.test(document.querySelector('#corpus-results').textContent); i++) await tick();
  assert.match(document.querySelector('#corpus-results').textContent, /escolha o órgão/);
});

test('an answer can cite a law found only in the repository index, read on demand with its hash', async t => {
  const reads = []; let answerExcerpts = [];
  const { api } = setup(t, indexFetcher(body => {
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') {
      const indexed = body.catalog.find(law => /^passage-/.test(law.id) && /99\.999/.test(law.name));
      return Response.json(body.catalog.some(law => /^passage-/.test(law.id)) ? { terms: [], laws: indexed ? [indexed.id] : [] } : { terms: ['garantia', 'bateria'], laws: [] });
    }
    if (body.op === 'repository_read') { reads.push(body); return Response.json({ document: { title: 'Lei nº 99.999 de 02/02/2020', source_url: 'https://www.planalto.gov.br/teste', text_version: 'compilada (texto vigente)', captured_at: '2026-10-13' }, passages: [{ article: 'Art. 1º', excerpt: 'Art. 1º As baterias de celulares têm garantia mínima de um ano, contada da entrega do aparelho.' }], localCopy: false }); }
    answerExcerpts = body.excerpts.map(excerpt => excerpt.name + ' · ' + excerpt.article);
    return Response.json({ answer: { kind: 'answer', summary: 'A garantia mínima é de um ano.', sourcesSay: [{ title: 'Lei 99.999', text: 'Garantia de um ano.', ref: body.excerpts.findIndex(excerpt => /99\.999/.test(excerpt.name)) + 1 }], sources: [{ ref: body.excerpts.findIndex(excerpt => /99\.999/.test(excerpt.name)) + 1, why: 'garantia' }], warnings: [] } });
  }));
  api.state.mode = 'oficial';
  await api.submitMessage('qual a garantia mínima da bateria de um celular novo?');
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'done', message.error);
  assert.equal(reads.length, 1, 'only the strongly matching index entry is read');
  assert.equal(reads[0].path, 'federal/leis-ordinarias/2020/lei-99999-2020-02-02.md'); assert.equal(reads[0].hash, 'a'.repeat(16)); assert.match(reads[0].query, /bateria/);
  assert.ok(answerExcerpts.some(name => /99\.999 .* Art\. 1º/.test(name)), answerExcerpts.join(' | '));
  const source = message.answer.sources.find(s => s.fromIndex);
  assert.ok(source, 'the index source is cited'); assert.equal(source.repositoryPath, 'federal/leis-ordinarias/2020/lei-99999-2020-02-02.md');
  assert.equal(source.url, 'https://www.planalto.gov.br/teste');
  assert.ok(message.answer.corpus, 'imported provenance is shown');
});

test('a slow repository index does not hold the answer back', async t => {
  let answered = false;
  const { api, window } = setup(t, async (url, options) => {
    const address = String(url);
    if (address.startsWith('https://matheusbauto-blip.github.io/ross-ai/index/')) return new Promise(() => {});
    const match = address.match(/data\/(laws\/[a-z0-9_-]+\.json)/i);
    if (match) return Response.json(JSON.parse(read('data/' + match[1])));
    const body = JSON.parse(options.body);
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') return Response.json(body.catalog.some(law => /^passage-/.test(law.id)) ? { terms: [], laws: ['passage-1'] } : { terms: ['desistir'], laws: ['l8078'] });
    answered = true;
    return Response.json({ answer: { kind: 'answer', summary: 'Você pode desistir em 7 dias.', sourcesSay: [{ title: 'CDC', text: 'Prazo de 7 dias.', ref: 1 }], sources: [{ ref: 1, why: 'arrependimento' }], warnings: [] } });
  });
  window.__indexTimeout = 50;
  api.state.mode = 'oficial';
  await api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'done', message.error);
  assert.ok(answered, 'the answer step ran without the index');
});

test('a recycled server (or a connection dropped by it) is retried once on a fresh server', async t => {
  const calls = [];
  const { api, window } = setup(t, async (url, options) => {
    const address = String(url);
    const match = address.match(/data\/(laws\/[a-z0-9_-]+\.json)/i);
    if (match) return Response.json(JSON.parse(read('data/' + match[1])));
    if (address.startsWith('https://matheusbauto-blip.github.io/ross-ai/index/')) return new Response('', { status: 404 });
    const body = JSON.parse(options.body); calls.push(body.op);
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') {
      if (calls.filter(op => op === 'prepare').length === 1) return Response.json({ error: 'worker_recycling', retryAfterMs: 10 }, { status: 503 });
      return Response.json(body.catalog.some(law => /^passage-/.test(law.id)) ? { terms: [], laws: ['passage-1'] } : { terms: ['desistir'], laws: ['l8078'] });
    }
    if (calls.filter(op => op === 'answer').length === 1) throw new TypeError('Failed to fetch');
    return Response.json({ answer: { kind: 'answer', summary: 'Você pode desistir em 7 dias.', sourcesSay: [{ title: 'CDC', text: 'Prazo de 7 dias.', ref: 1 }], sources: [{ ref: 1, why: 'arrependimento' }], warnings: [] } });
  });
  api.state.mode = 'oficial';
  await api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'done', message.error);
  assert.match(message.answer.summary, /7 dias/);
  assert.equal(calls.filter(op => op === 'answer').length, 2, 'the dropped answer was retried once');
  assert.ok(calls.filter(op => op === 'prepare').length >= 2, 'the recycled prepare was retried');
  void window;
});

const ndjson = stream => new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
const line = event => new TextEncoder().encode(JSON.stringify(event) + '\n');
const doneAnswer = { t: 'done', answer: { kind: 'answer', summary: 'Você pode desistir em 7 dias.', sourcesSay: [{ title: 'CDC', text: 'Prazo de 7 dias.', ref: 1 }], sources: [{ ref: 1, why: 'arrependimento' }], warnings: [] } };
function lawFetch(address) {
  const match = address.match(/data\/(laws\/[a-z0-9_-]+\.json)/i);
  if (match) return Response.json(JSON.parse(read('data/' + match[1])));
  if (address.startsWith('https://matheusbauto-blip.github.io/ross-ai/index/')) return new Response('', { status: 404 });
  return null;
}

test('the summary appears while the answer is being written and is replaced by the complete answer', async t => {
  let writer, answerRequested;
  const answerReady = new Promise(resolve => { answerRequested = resolve; });
  const { api, document } = setup(t, async (url, options) => {
    const local = lawFetch(String(url)); if (local) return local;
    const body = JSON.parse(options.body);
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') return Response.json(body.catalog.some(law => /^passage-/.test(law.id)) ? { terms: [], laws: ['passage-1'] } : { terms: ['desistir'], laws: ['l8078'] });
    assert.equal(body.stream, true, 'the app asks for the answer in parts');
    answerRequested();
    return ndjson(new ReadableStream({ start(c) { writer = c; } }));
  });
  api.state.mode = 'oficial';
  const pending = api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  await answerReady;
  writer.enqueue(line({ t: 'd', x: '{"kind":"answer","summary":"Você pode des' }));
  for (let i = 0; i < 20 && !document.querySelector('[data-partial]'); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(document.querySelector('[data-partial]').textContent, 'Você pode des');
  writer.enqueue(line({ t: 'd', x: 'istir em 7 dias.\\u00e' }));
  for (let i = 0; i < 20 && document.querySelector('[data-partial]').textContent === 'Você pode des'; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(document.querySelector('[data-partial]').textContent, 'Você pode desistir em 7 dias.', 'an escape cut in half is not shown');
  writer.enqueue(line(doneAnswer)); writer.close();
  await pending;
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'done', message.error);
  assert.equal(message.answer.summary, 'Você pode desistir em 7 dias.');
  assert.equal('partial' in message, false, 'the partial text is not saved with the conversation');
  assert.equal(document.querySelector('[data-partial]'), null);
});

test('a stream that breaks before the end is discarded and the answer is requested once more', async t => {
  let answers = 0;
  const { api } = setup(t, async (url, options) => {
    const local = lawFetch(String(url)); if (local) return local;
    const body = JSON.parse(options.body);
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') return Response.json(body.catalog.some(law => /^passage-/.test(law.id)) ? { terms: [], laws: ['passage-1'] } : { terms: ['desistir'], laws: ['l8078'] });
    answers++;
    if (answers === 1) return ndjson(new ReadableStream({ start(c) { c.enqueue(line({ t: 'd', x: '{"summary":"Texto que ' })); c.close(); } }));
    return ndjson(new ReadableStream({ start(c) { c.enqueue(line(doneAnswer)); c.close(); } }));
  });
  api.state.mode = 'oficial';
  await api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'done', message.error);
  assert.equal(answers, 2);
  assert.match(message.answer.summary, /7 dias/);
});

test('a slow search preparation is abandoned after its own deadline, and a recognised subject skips it', async t => {
  const prepares = [];
  const { api } = setup(t, async (url, options) => {
    const local = lawFetch(String(url)); if (local) return local;
    const body = JSON.parse(options.body);
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') {
      const relevance = body.catalog.some(law => /^passage-/.test(law.id));
      prepares.push(relevance ? 'relevance' : 'terms');
      if (relevance) return Response.json({ terms: [], laws: ['passage-1'] });
      return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
    }
    return Response.json(doneAnswer);
  });
  api.state.mode = 'oficial';
  api.MODEL_WAIT_MS.prepare = 30;
  await api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  let message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'done', message.error);
  assert.deepEqual(prepares, ['terms', 'relevance'], 'the answer went on without the slow preparation');
  prepares.length = 0;
  await api.submitMessage('Comprei um celular e ele deu problema na tela. O que faço?');
  message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.status, 'done', message.error);
  assert.deepEqual(prepares, ['relevance'], 'a recognised subject (defective product) does not wait for the preparation');
});

function letterApp(t, { answer, letter }) {
  const requests = [];
  const env = setup(t, async (url, options) => {
    const local = lawFetch(String(url)); if (local) return local;
    const body = JSON.parse(options.body);
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') return Response.json(body.catalog.some(law => /^passage-/.test(law.id)) ? { terms: [], laws: ['passage-1'] } : { terms: ['desistir'], laws: ['l8078'] });
    if (body.op === 'letter') { requests.push(body); return typeof letter === 'function' ? letter(body) : Response.json({ letter }); }
    return Response.json({ answer });
  });
  env.api.state.mode = 'oficial';
  return Object.assign(env, { requests });
}
const complaintAnswer = { kind: 'answer', summary: 'Você pode desistir em 7 dias.', sourcesSay: [{ title: 'CDC', text: 'Prazo de 7 dias.', ref: 1 }], sources: [{ ref: 1, why: 'arrependimento' }], nextSteps: ['Avise a loja por escrito, por e-mail.'], warnings: [] };
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };

test('a complaint letter is drafted from the cited articles, with placeholders the person fills in here', async t => {
  const { api, document, clipboard, requests, storage } = letterApp(t, { answer: complaintAnswer, letter: {
    suitable: true, reason: '', recipient: 'Loja [NOME DA LOJA]', subject: 'Desistência da compra', body: '[CIDADE], [DATA]\n\nEu, [SEU NOME COMPLETO], desisto da compra.',
    shortText: 'Desisto da compra feita em [DATA DA COMPRA].', citations: [{ ref: 1, article: 'art. 49 do CDC' }, { ref: 9, article: 'artigo inventado' }], notes: ['Envie por e-mail com confirmação de leitura.'],
  } });
  await api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  const button = document.querySelector('[data-letter]');
  assert.ok(button, 'the answer offers the letter');
  button.click(); await settle();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].excerpts.length, 1, 'only the articles cited in the answer are sent');
  assert.match(requests[0].question, /desistir/);
  assert.equal('attachments' in requests[0], false);
  const text = document.querySelector('[data-letter-body]');
  assert.match(text.value, /\[SEU NOME COMPLETO\]/);
  assert.deepEqual(Array.from(document.querySelectorAll('.letter-chips li'), li => li.textContent), ['[CIDADE]', '[DATA]', '[SEU NOME COMPLETO]']);
  assert.doesNotMatch(document.querySelector('.letter-basis').textContent, /inventado/, 'a citation outside the answer is dropped');
  text.value = 'Recife, 26/11/2026\n\nEu, Maria Silva, desisto da compra.';
  text.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
  assert.equal(document.querySelector('.letter-chips'), null, 'filled placeholders leave the list');
  document.querySelector('[data-letter-copy]').click(); await settle();
  assert.match(clipboard.at(-1), /^Para: Loja \[NOME DA LOJA\]\nAssunto: Desistência da compra\n\nRecife/);
  const message = api.state.conversations[0].messages.at(-1);
  assert.equal(message.letter.body, text.value, 'the edited letter is kept with the conversation');
  document.querySelector('[data-letter-download]').click(); await settle();
  assert.match(clipboard.at(-1), /Maria Silva/, 'without file downloads the letter is copied instead');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.match(storage.get([...storage.keys()].find(key => /ross/i.test(key))) || '', /Maria Silva/);
});

test('the letter is offered only when the next step is a written complaint, and explains when it does not fit or fails', async t => {
  const plain = letterApp(t, { answer: Object.assign({}, complaintAnswer, { summary: 'O artigo define o prazo.', nextSteps: ['Leia o artigo completo.'] }), letter: {} });
  await plain.api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  assert.equal(plain.document.querySelector('[data-letter]'), null);

  const unsuitable = letterApp(t, { answer: complaintAnswer, letter: { suitable: false, reason: 'A situação pede ajuda imediata.' } });
  await unsuitable.api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  unsuitable.document.querySelector('[data-letter]').click(); await settle();
  assert.match(unsuitable.document.querySelector('[data-letter-panel]').textContent, /ajuda imediata/);
  assert.equal(unsuitable.document.querySelector('[data-letter-body]'), null);

  let calls = 0;
  const failing = letterApp(t, { answer: complaintAnswer, letter: () => { calls++; return calls === 1 ? Response.json({ error: 'upstream' }, { status: 502 }) : Response.json({ letter: { suitable: true, body: 'Texto [SEU NOME].', citations: [], notes: [] } }); } });
  await failing.api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  failing.document.querySelector('[data-letter]').click(); await settle();
  assert.match(failing.document.querySelector('[data-letter-panel] .error-card').textContent, /Não foi possível escrever a carta/);
  failing.document.querySelector('[data-letter-panel] [data-letter]').click(); await settle();
  assert.match(failing.document.querySelector('[data-letter-body]').value, /SEU NOME/);
});

test('a letter returned as one block of text gets its own lines for subject, greeting and closing', async t => {
  const { api, document } = letterApp(t, { answer: complaintAnswer, letter: { suitable: true, body: 'Recife, [DATA]. Assunto: Desistência. Prezados senhores, desisto da compra. Atenciosamente, [SEU NOME]', citations: [], notes: [] } });
  await api.submitMessage('Comprei pela internet e quero desistir. Posso?');
  document.querySelector('[data-letter]').click(); await settle();
  assert.equal(document.querySelector('[data-letter-body]').value, 'Recife, [DATA].\n\nAssunto: Desistência.\n\nPrezados senhores,\n\ndesisto da compra.\n\nAtenciosamente,\n\n[SEU NOME]');
});

test('technical notes are grouped under "About this answer" and only case warnings stay highlighted, also for saved answers', async t => {
  const { api, document } = setup(t);
  const conv = api.newConversation();
  conv.messages.push({ id: 'u1', role: 'user', text: 'Pergunta', createdAt: Date.now() });
  conv.messages.push({ id: 'a1', role: 'assistant', status: 'done', provider: 'oficial', createdAt: Date.now(), answer: {
    mode: 'oficial', kind: 'answer', summary: 'Resumo.', capturedAt: '2026-11-13', sourcesSay: [], sources: [],
    warnings: ['O prazo de 90 dias pode estar acabando.', api.t('oficial.fallbackModel')], notices: [api.t('oficial.relevanceFallback')],
  } });
  api.openConversation(conv.id);
  const warns = Array.from(document.querySelectorAll('.callout-warn'), node => node.textContent);
  assert.deepEqual(warns, ['O prazo de 90 dias pode estar acabando.']);
  const about = document.querySelector('.about-answer');
  assert.match(about.querySelector('summary').textContent, /Sobre esta resposta · 2 observações/);
  assert.equal(about.querySelectorAll('li').length, 3, 'capture date and the two technical notes');
  assert.match(document.querySelector('.mode-banner').textContent, /textos oficiais de lei/);
  const copy = api.answerToText(conv.messages[1].answer, conv.messages[1]);
  assert.match(copy, /SOBRE ESTA RESPOSTA/); assert.match(copy, /modelo alternativo/);
});

test('the home page offers concrete examples and mentions the full index', async t => {
  const { api, document } = setup(t);
  api.go('home');
  const examples = Array.from(document.querySelectorAll('[data-example]'), node => node.textContent);
  assert.ok(examples.some(text => /geladeira/.test(text)) && examples.some(text => /aluguel/.test(text)), examples.join(' | '));
  assert.match(document.querySelector('#main').textContent, /1,2 milhão de normas/);
});

test('a dismissal question always brings the severance rules spread over four laws', async t => {
  const answers = [], prepares = [];
  const { api } = setup(t, async (url, options) => {
    const local = lawFetch(String(url)); if (local) return local;
    const body = JSON.parse(options.body);
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') { prepares.push(body.catalog.some(law => /^passage-/.test(law.id)) ? 'relevance' : 'terms'); return Response.json({ terms: [], laws: ['passage-1'] }); }
    answers.push(body);
    return Response.json({ answer: { kind: 'answer', summary: 'Verbas.', sourcesSay: [{ title: 'CLT', text: 'Aviso.', ref: 1 }], sources: [{ ref: 1, why: 'x' }], warnings: [] } });
  });
  api.state.mode = 'oficial';
  await api.submitMessage('Fui demitido sem justa causa. Quais verbas eu tenho direito de receber?');
  assert.equal(api.state.conversations[0].messages.at(-1).status, 'done');
  assert.deepEqual(prepares, ['relevance'], 'a recognised subject skips the search preparation');
  const sent = answers[0].excerpts.map(e => e.name + ' ' + e.article + ' ' + e.excerpt);
  for (const expected of [/8\.036[\s\S]*quarenta por cento/, /7\.998[\s\S]*seguro-desemprego/, /4\.090[\s\S]*Ocorrendo rescisão, sem justa causa/, /5\.452[\s\S]*aviso/i])
    assert.ok(sent.some(text => expected.test(text)), 'missing ' + expected + ' in ' + answers[0].excerpts.map(e => e.name.slice(0, 20) + ' ' + e.article).join(', '));
});

test('a traffic offence brings the articles with the value of the fine and the points', async t => {
  const answers = [];
  const { api } = setup(t, async (url, options) => {
    const local = lawFetch(String(url)); if (local) return local;
    const body = JSON.parse(options.body);
    if (body.op === 'search') return Response.json({ results: [] });
    if (body.op === 'prepare') {
      if (!body.catalog.some(law => /^passage-/.test(law.id))) return Response.json({ terms: ['celular', 'dirigir'], laws: ['l9503'] });
      const pick = body.catalog.find(law => /Art\. 252\b/.test(law.name));
      return Response.json({ terms: [], laws: pick ? [pick.id] : [] });
    }
    answers.push(body);
    return Response.json({ answer: { kind: 'answer', summary: 'Gravíssima.', sourcesSay: [{ title: 'CTB', text: 'Gravíssima.', ref: 1 }], sources: [{ ref: 1, why: 'x' }], warnings: [] } });
  });
  api.state.mode = 'oficial';
  await api.submitMessage('Qual é a multa por dirigir mexendo no celular?');
  const excerpts = answers[0].excerpts;
  assert.ok(excerpts.some(e => e.article === 'Art. 252'), excerpts.map(e => e.article).join(', '));
  assert.ok(excerpts.some(e => e.article === 'Art. 258' && /293,47/.test(e.excerpt)), 'value of the fine');
  assert.ok(excerpts.some(e => e.article === 'Art. 259' && /gravíssima - sete pontos/.test(e.excerpt)), 'points');
});

function routeApp(t, searchResults = []) {
  const searches = [], answers = [];
  const env = setup(t, async (url, options) => {
    const local = lawFetch(String(url)); if (local) return local;
    const body = JSON.parse(options.body);
    if (body.op === 'search') { searches.push(body); return Response.json({ results: searchResults }); }
    if (body.op === 'prepare') return Response.json({ terms: [], laws: body.catalog.some(law => /^passage-/.test(law.id)) ? ['passage-1'] : [] });
    answers.push(body);
    return Response.json({ answer: { kind: 'answer', summary: 'Resposta.', sourcesSay: [{ title: 'Lei', text: 'Texto.', ref: 1 }], sources: [{ ref: 1, why: 'x' }], warnings: [] } });
  });
  env.api.state.mode = 'oficial';
  return Object.assign(env, { searches, answers });
}
const sent = body => body.excerpts.map(e => e.name + ' | ' + e.article + ' | ' + e.excerpt);

test('subject routes bring the deciding articles: pregnant employee, arrest in the act and late child support', async t => {
  const { api, answers } = routeApp(t);
  await api.submitMessage('Estou grávida e fui demitida. A empresa pode fazer isso?');
  let texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 391-A/.test(x)), texts.map(x => x.slice(0, 50)).join(' / '));
  assert.ok(texts.some(x => /gestante, desde a confirmação da gravidez até cinco meses após o parto/.test(x)));
  await api.submitMessage('Fui preso em flagrante. Quais são os meus direitos?');
  texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Constituição[\s\S]*permanecer calado/.test(x)), 'the long art. 5 excerpt keeps the right line');
  assert.ok(texts.some(x => /24 \(vinte e quatro\) horas/.test(x)));
  await api.submitMessage('Meu ex não paga a pensão do nosso filho há 3 meses. O que posso fazer?');
  texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 528 \|[\s\S]*3 \(três\) dias/.test(x)));
  assert.ok(!texts.some(x => /Lei de Alimentos \| Art\. 19 \|/.test(x) || /5\.478[^|]*\| Art\. 19 \|/.test(x)), 'the superseded 60-day rule is not sent');
});

test('long articles are trimmed to the deciding lines, with their paragraph and the items they announce', async t => {
  const { api, answers } = routeApp(t);
  await api.submitMessage('O inquilino atrasou o aluguel. Quando posso pedir o despejo?');
  const texts = sent(answers.at(-1));
  const art59 = texts.find(x => /Art\. 59 \|/.test(x)) || '';
  assert.match(art59, /§ 1º Conceder - se - á liminar para desocupação em quinze dias/, 'the paragraph that gives the injunction comes with its item');
  assert.match(art59, /IX – a falta de pagamento de aluguel/);
  assert.match(art59, /§ 3 o No caso do inciso IX/, 'how the tenant avoids the injunction');
  assert.doesNotMatch(art59, /locação para temporada|morte do locatário/, 'the other grounds for an injunction are left out');
  const art62 = texts.find(x => /Art\. 62 \|/.test(x)) || '';
  assert.match(art62, /a\) os aluguéis[\s\S]*b\) as multas[\s\S]*c\) os juros de mora[\s\S]*d\) as custas/, 'a line ending in "incluídos:" keeps its items');
  await api.submitMessage('Fui preso em flagrante. Quais são os meus direitos?');
  const art5 = sent(answers.at(-1)).find(x => /Constituição[^|]*\| Art\. 5/.test(x)) || '';
  assert.match(art5, /LXI - ninguém será preso[\s\S]*LXIII - o preso será informado/);
  assert.doesNotMatch(art5, /pequena propriedade rural|asilo inviolável/, 'single-word matches far from the subject stay out');
});

test('new subject routes: the specific subject wins over dismissal, and superseded rules stay out', async t => {
  const { api, answers } = routeApp(t);
  const ask = async (question) => { await api.submitMessage(question); return sent(answers.at(-1)); };
  let texts = await ask('Sofri um acidente de trabalho e fiquei afastado pelo INSS. Posso ser demitido quando voltar?');
  assert.ok(texts.some(x => /Art\. 118 \|[\s\S]*doze meses/.test(x)), 'work accident: 12-month job guarantee, not the dismissal pay articles');
  texts = await ask('Fui xingado com uma ofensa racista no trabalho. Isso é crime? Qual a pena?');
  assert.ok(texts.some(x => /Art\. 2-A \|[\s\S]*2 \(dois\) a 5 \(cinco\) anos/.test(x)), 'racial insult (Lei 7.716) even when it happened at work');
  assert.ok(!texts.some(x => /Código Penal[^|]*\| Art\. 140 \|/.test(x)), 'the general insult article is left out');
  texts = await ask('Meu filho tem 15 anos. Ele já pode trabalhar?');
  const art7 = texts.find(x => /Constituição[^|]*\| Art\. 7/.test(x)) || '';
  assert.match(art7, /XXXIII - proibição de trabalho noturno, perigoso ou insalubre a menores de dezoito/);
  assert.doesNotMatch(art7, /creches|prazo prescricional/, 'unrelated items of art. 7 are trimmed');
  assert.ok(!texts.some(x => /Estatuto da Criança[^|]*\| Art\. 60 \|/.test(x)), 'ECA art. 60 (14 years) predates the constitutional rule');
  texts = await ask('Tenho uma dívida de cartão de crédito de 8 anos atrás. Ainda podem me cobrar e deixar meu nome sujo?');
  assert.ok(texts.some(x => /Art\. 206 \|[\s\S]*dívidas líquidas/.test(x)), 'Civil Code art. 206 (limitation) is in force and sent');
  assert.ok(texts.some(x => /Art\. 43 \|[\s\S]*cinco anos/.test(x)));
});

test('routes for internship, family home, maternity pay, daycare, voting, public information, animal cruelty and threats', async t => {
  const { api, answers } = routeApp(t);
  const ask = async (question) => { await api.submitMessage(question); return sent(answers.at(-1)); };
  let texts = await ask('Sou estagiário e faço faculdade. Quantas horas por dia posso estagiar? Tenho direito a férias?');
  assert.ok(texts.some(x => /Art\. 10 \|[\s\S]*6 \(seis\) horas diárias e 30 \(trinta\) horas semanais/.test(x)), 'internship hours (Lei 11.788)');
  assert.ok(texts.some(x => /Art\. 13 \|[\s\S]*recesso de 30 \(trinta\) dias/.test(x)));
  texts = await ask('Tenho muitas dívidas no banco. Podem tomar a única casa onde moro com minha família?');
  assert.ok(texts.some(x => /Art\. 1 \|[\s\S]*impenhorável/.test(x)), 'family home before over-indebtedness: ' + texts.map(x => x.slice(0, 40)).join(' / '));
  assert.ok(texts.some(x => /Art\. 3 \|[\s\S]*pensão alimentícia/.test(x)), 'with its exceptions');
  texts = await ask('Vou ter um bebê. Por quanto tempo recebo o salário-maternidade do INSS?');
  assert.ok(texts.some(x => /Art\. 71 \|[\s\S]*120 \(cento e vinte\) dias[\s\S]*28 \(vinte e oito\) dias antes do parto/.test(x)));
  texts = await ask('A prefeitura diz que não tem vaga na creche para minha filha de 2 anos. Ela tem direito à vaga?');
  assert.ok(texts.some(x => /Constituição[^|]*\| Art\. 208 \|[\s\S]*creche e pré-escola, às crianças até 5/.test(x)));
  texts = await ask('Tenho 17 anos. Sou obrigado a votar?');
  const art14 = texts.find(x => /Constituição[^|]*\| Art\. 14 \|/.test(x)) || '';
  assert.match(art14, /obrigatórios para os maiores de dezoito anos[\s\S]*maiores de dezesseis e menores de dezoito anos/, 'the paragraph keeps its items');
  assert.doesNotMatch(art14, /Roraima/, 'not the transitional article with the same number');
  texts = await ask('Pedi uma informação à prefeitura pela Lei de Acesso à Informação. Em quanto tempo eles têm que responder?');
  assert.ok(texts.some(x => /Art\. 11 \|[\s\S]*20 \(vinte\) dias[\s\S]*10 \(dez\) dias/.test(x)));
  texts = await ask('Meu vizinho maltrata o cachorro dele. Isso é crime?');
  assert.ok(texts.some(x => /Art\. 32 \|[\s\S]*cão ou gato[\s\S]*2 \(dois\) a 5 \(cinco\) anos/.test(x)));
  texts = await ask('Uma pessoa me ameaçou de morte por mensagem. Isso é crime?');
  assert.ok(texts.some(x => /Art\. 147 \|[\s\S]*um a seis meses/.test(x)));
  assert.ok(!texts.some(x => /Art\. 147-C \|/.test(x)), 'the organised-crime threat is left out');
});

test('a small-claims question sends both the 20-minimum-wage rule for going without a lawyer and the 40-minimum-wage ceiling', async t => {
  // Bateria de 30/11/2026: sem o art. 3º, a resposta não trazia o teto de 40 salários mínimos.
  const { api, answers } = routeApp(t);
  await api.submitMessage('Posso entrar com um processo no Juizado Especial sem advogado?');
  const texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 9 \|[\s\S]*vinte salários mínimos/.test(x)));
  assert.ok(texts.some(x => /Art\. 3 \|[\s\S]*quarenta vezes o salário mínimo/.test(x)));
});

test('the lines a subject route points to go to the model marked with ▶, while the sources shown keep the official text', async t => {
  // Bateria de 08/12/2026: com o trecho certo enviado, o modelo deixou de fora o protesto da pensão e o teto de 40
  // salários do juizado. A marca diz ao modelo quais linhas decidem a pergunta.
  const { api, answers } = routeApp(t);
  await api.submitMessage('Meu ex não paga a pensão do nosso filho há 3 meses. O que posso fazer?');
  const cpc = sent(answers.at(-1)).find(x => /Art\. 528 \|/.test(x)) || '';
  assert.match(cpc, /\| ▶ Art\. 528\. No cumprimento de sentença/);
  assert.match(cpc, /\n▶ § 1º Caso o executado[^\n]*o juiz mandará protestar o pronunciamento judicial/);
  assert.match(cpc, /\n▶ § 3º Se o executado não pagar[^\n]*prisão pelo prazo de 1 \(um\) a 3 \(três\) meses/);
  assert.match(cpc, /\n§ 2º Somente a comprovação/, 'a line the route does not point to stays unmarked');
  const shown = api.state.conversations[0].messages.at(-1).answer.sources;
  assert.ok(shown.length && shown.every(s => !s.excerpt.includes('▶')), 'the excerpts shown to the person carry no mark');
  await api.submitMessage('Posso entrar com um processo no Juizado Especial sem advogado?');
  const texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 9 \| ▶ Art\. 9º Nas causas de valor até vinte salários mínimos/.test(x)), texts.map(x => x.slice(0, 120)).join(' / '));
  assert.ok(texts.some(x => /\n▶ I - as causas cujo valor não exceda a quarenta vezes o salário mínimo/.test(x)));
});

test('a survivor-pension question sends the 90-day rule and the dependants; a medicine question sends the SUS pharmaceutical care rules', async t => {
  // Bateria de 30/11/2026: sem as rotas, a resposta omitia o prazo de 90 dias e a "assistência farmacêutica integral".
  const { api, answers } = routeApp(t);
  await api.submitMessage('Meu marido morreu. Tenho direito à pensão por morte do INSS? Tem prazo para pedir?');
  let texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 74 \|[\s\S]*90 \(noventa\) dias após o óbito/.test(x)));
  assert.ok(texts.some(x => /Art\. 16 \|[\s\S]*o cônjuge, a companheira, o companheiro/.test(x)));
  await api.submitMessage('O SUS é obrigado a me dar de graça o remédio que o médico receitou?');
  texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 6 \|[\s\S]*assistência terapêutica integral, inclusive farmacêutica/.test(x)));
  assert.ok(texts.some(x => /Art\. 19-M \|[\s\S]*protocolo clínico/.test(x)));
});

test('police at home, an order never delivered and an internet service that stopped each get the article with the person\'s options', async t => {
  // Bateria completa de 30/11/2026: "casa" levava à Lei do Inquilinato (resposta sem fonte), e os arts. 35 e 20 do CDC
  // não chegavam ao modelo.
  const { api, answers } = routeApp(t);
  await api.submitMessage('A polícia pode entrar na minha casa sem mandado?');
  let texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 5 \|[\s\S]*a casa é asilo inviolável[\s\S]*flagrante delito ou desastre/.test(x)));
  assert.ok(!texts.some(x => /8\.245/.test(x)), 'not the tenancy law');
  await api.submitMessage('Comprei um produto pela internet e ele nunca foi entregue. Quais são os meus direitos?');
  texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 35 \|[\s\S]*aceitar outro produto ou prestação de serviço equivalente/.test(x)));
  await api.submitMessage('A internet que eu contratei está sem funcionar há uma semana. O que posso exigir da operadora?');
  texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 20 \|[\s\S]*a reexecução dos serviços[\s\S]*abatimento proporcional do preço/.test(x)));
});

test('the penalty line right under a crime description always goes with it, so theft and robbery carry their basic penalties', async t => {
  // Bateria de 30/11/2026: os trechos de furto x roubo cortavam a linha "Pena - reclusão…" logo depois do caput.
  const { api, answers } = routeApp(t);
  await api.submitMessage('Qual é a diferença entre furto e roubo?');
  const texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 155 \|[\s\S]*coisa alheia móvel:\nPena - reclusão, de 1 \(um\) a 6 \(seis\) anos/.test(x)), texts.map(x => x.slice(0, 160)).join(' / '));
  assert.ok(texts.some(x => /Art\. 157 \|[\s\S]*impossibilidade de resistência:\nPena - reclusão, de 6 \(seis\) a 10 \(dez\) anos/.test(x)));
});

test('sick leave sends the INSS rules: the company pays the first 15 days, then the benefit, with its waiting period', async t => {
  // Bateria de 06/12/2026: a busca trouxe só a CLT e o app respondeu que não achou trechos (tipo nosources).
  const { api, answers } = routeApp(t);
  await api.submitMessage('Estou afastado por doença há mais de 15 dias. Quem paga o meu salário?');
  const texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 60 \|[\s\S]*primeiros quinze dias consecutivos ao do afastamento da atividade por motivo de doença, incumbirá à empresa pagar/.test(x)), texts.map(x => x.slice(0, 160)).join(' / '));
  assert.ok(texts.some(x => /Art\. 59 \|[\s\S]*incapacitado para o seu trabalho[\s\S]*por mais de 15 \(quinze\) dias consecutivos/.test(x)));
  assert.ok(texts.some(x => /Art\. 25 \|[\s\S]*auxílio-doença e aposentadoria por invalidez: 12 \(doze\) contribuições mensais/.test(x)));
});

test('a financed car with late payments sends the 5 days to pay the whole debt and get it back, and how the delay is proven', async t => {
  // Bateria de 07/12/2026: sem rota, o art. 3º do Decreto-Lei 911 ia só com o caput e os §§ 6º e 11.
  const { api, answers } = routeApp(t);
  await api.submitMessage('Atrasei as parcelas do meu carro financiado. O banco pode tomar o carro?');
  const texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 3 \|[\s\S]*Cinco dias após executada a liminar[\s\S]*poderá pagar a integralidade da dívida pendente/.test(x)), texts.map(x => x.slice(0, 160)).join(' / '));
  assert.ok(texts.some(x => /Art\. 2 \|[\s\S]*comprovada por carta registrada com aviso de recebimento/.test(x)));
});

test('a retirement question looks up the 2019 reform and never sends the superseded retirement rules', async t => {
  const { api, searches, answers } = routeApp(t);
  await api.submitMessage('Quanto tempo de contribuição preciso para me aposentar pelo INSS?');
  assert.ok(searches.at(-1).references.some(r => r.number === '103' && /emenda/.test(r.type)), 'EC 103/2019 is requested from the full collection');
  const texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Art\. 201 \|[\s\S]*62 \(sessenta e dois\) anos de idade, se mulher/.test(x)), texts.map(x => x.slice(0, 60)).join(' / '));
  assert.ok(!texts.some(x => /8\.213[^|]*\| Art\. (?:29-C|48|52|53|54|55|56) \|/.test(x)), 'pre-reform retirement articles are excluded');
});

test('a retirement answer always carries EC 103 art. 19 from the collection, not the civil-servant articles', async t => {
  const ec = (article, excerpt) => ({ id: 'ec103-' + article, title: 'Emenda Constitucional nº 103 de 12/11/2019', article, excerpt, content_mode: 'full',
    source_url: 'https://www.planalto.gov.br/ccivil_03/constituicao/emendas/emc/emc103.htm', captured_at: '2026-11-16', repository_ref: 'c9f21b4ab11aa0d7ca6fe861d75028e94219c2d6',
    repository_path: 'federal/emendas-constitucionais/2019/emc-103.md', text_version: 'Texto do acervo' });
  const { api, searches, answers } = routeApp(t, [
    ec('Art. 10', '**Art. 10.** Até que entre em vigor lei federal que discipline os benefícios do regime próprio de previdência social dos servidores da União, aplica-se o disposto neste artigo.'),
    ec('Art. 21', '**Art. 21.** O segurado ou o servidor público federal que se tenha filiado ao Regime Geral de Previdência Social até a data de entrada em vigor desta Emenda Constitucional cujas atividades tenham sido exercidas com efetiva exposição a agentes químicos...'),
    ec('Art. 19', '**Art. 19.** Até que lei disponha sobre o tempo de contribuição a que se refere o inciso I do § 7º do art. 201 da Constituição Federal, o segurado filiado ao Regime Geral de Previdência Social após a data de entrada em vigor desta Emenda Constitucional será aposentado aos 62 (sessenta e dois) anos de idade, se mulher, 65 (sessenta e cinco) anos de idade, se homem, com 15 (quinze) anos de tempo de contribuição, se mulher, e 20 (vinte) anos de tempo de contribuição, se homem.'),
  ]);
  await api.submitMessage('Quanto tempo de contribuição preciso para me aposentar pelo INSS?');
  assert.match(searches.at(-1).query, /15 quinze anos 20 vinte anos de tempo de contribuição/, 'the collection search asks for the current-rule article');
  const texts = sent(answers.at(-1));
  assert.ok(texts.some(x => /Emenda Constitucional nº 103[^|]*\| Art\. 19 \|[\s\S]*15 \(quinze\) anos de tempo de contribuição, se mulher/.test(x)), texts.map(x => x.slice(0, 60)).join(' / '));
  assert.ok(texts.some(x => /Art\. 201 \|/.test(x)), 'the constitutional age rule stays');
});
