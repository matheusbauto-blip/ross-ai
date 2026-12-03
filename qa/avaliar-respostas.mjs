#!/usr/bin/env node
/* ROSS AI — avaliação das respostas reais com a bateria qa/perguntas-avaliacao.json.

   Roda o app.js de verdade (busca, índice, escolha de trechos e servidor com o Gemini) e confere cada resposta com o
   gabarito: artigos citados, pontos que a resposta precisa trazer, afirmações que não pode fazer e o tipo de resposta.
   O modelo não aprende com estas perguntas: o que melhora o app são as correções feitas a partir das falhas (regras de
   busca, acervo, instruções), e cada falha corrigida vira um teste automático.

   Cada pergunta gasta 1 ou 2 das chamadas diárias de IA por conexão (1 quando cai numa rota por assunto) (ROSS_IP_DAILY_LIMIT, padrão 40). Ao atingir o
   limite, a avaliação para e diz onde retomar.

   Uso:
     node qa/prepare-dom.mjs                         (uma vez: prepara o DOM usado nos testes)
     node qa/avaliar-respostas.mjs                   as 12 primeiras perguntas
     node qa/avaliar-respostas.mjs --de 13 --limite 12
     node qa/avaliar-respostas.mjs --ids transito-celular,penal-prisao-por-divida
     node qa/avaliar-respostas.mjs --area Trabalho
     node qa/avaliar-respostas.mjs --parte 2/4 --minimo 70   (rodízio: perguntas 2, 6, 10…; sai com erro se piorar)
   Resultado: tabela no terminal e arquivo em qa/resultados/avaliacao-AAAA-MM-DD-HHMM.json (respostas completas, tokens e
   custo estimado). A bateria automática (.github/workflows/avaliacao.yml) roda uma parte por noite no GitHub. */
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { grade, costBRL, selectPart, verdict } from './avaliacao-gabarito.mjs';

const root = new URL('../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const domModule = process.env.ROSS_DOM_MODULE || resolve(tmpdir(), 'ross-qa-dom/linkedom-worker.mjs');
if (!existsSync(domModule)) { console.error('Rode antes: node qa/prepare-dom.mjs'); process.exit(1); }
const { parseHTML } = await import(pathToFileURL(domModule));

const bank = JSON.parse(read('qa/perguntas-avaliacao.json')).perguntas;
let selected = bank;
if (opt('--ids')) { const ids = opt('--ids').split(',').map((id) => id.trim()); selected = bank.filter((q) => ids.includes(q.id)); }
else if (opt('--parte')) { try { selected = selectPart(bank, opt('--parte')); } catch (e) { console.error(e.message); process.exit(1); } }
else if (opt('--area')) selected = bank.filter((q) => q.area.toLowerCase() === opt('--area').toLowerCase());
else { const from = Math.max(1, Number(opt('--de')) || 1); selected = bank.slice(from - 1, from - 1 + (Number(opt('--limite')) || 12)); }
if (!selected.length) { console.error('Nenhuma pergunta selecionada.'); process.exit(1); }

/* ---------- uso de tokens: lido de uma cópia das respostas do servidor (preparo e resposta), sem mudar o app ---------- */
let usageLog = [], usageReads = [];
async function recordUsage(op, response) {
  try {
    const text = await response.text();
    const lines = /ndjson/.test(response.headers.get('content-type') || '') ? text.trim().split('\n') : [text];
    for (const line of lines) {
      let body; try { body = JSON.parse(line); } catch { continue; }
      if (body && body.usage) usageLog.push({ op, model: body.model || '', ...body.usage });
    }
  } catch { /* uso não informado */ }
}

/* ---------- app real em um DOM simulado; leis locais, servidor e índice reais ---------- */
function loadApp() {
  const { window, document } = parseHTML(read('index.html'));
  const storage = new Map();
  window.scrollTo = () => {}; window.innerHeight = 800;
  window.HTMLElement.prototype.focus = function () {}; window.HTMLElement.prototype.scrollIntoView = function () {};
  const fetcher = async (url, options) => {
    const local = String(url).match(/(?:^|\/)(data\/(?:laws\/[a-z0-9_-]+|catalog)\.json)/i);
    if (local) return new Response(read(local[1]), { headers: { 'Content-Type': 'application/json' } });
    const response = await fetch(url, options);
    const op = options && typeof options.body === 'string' && (options.body.match(/"op":"(prepare|answer)"/) || [])[1];
    if (op && response.ok) usageReads.push(recordUsage(op, response.clone()));
    return response;
  };
  const context = vm.createContext({
    window, document, navigator: { language: 'pt-BR', clipboard: { writeText: async () => {} } },
    location: { hash: '' }, history: { replaceState() {} },
    localStorage: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    console, setTimeout, clearTimeout, AbortController, URL, TextDecoder, TextEncoder, Response,
    requestAnimationFrame: (fn) => fn(), fetch: fetcher,
  });
  for (const file of ['config.js', 'i18n.js', 'demo-data.js', 'process-tracker.js']) vm.runInContext(read(file), context);
  const script = read('app.js').replace("if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();",
    'window.__eval = {state, go, submitMessage, t};');
  vm.runInContext(script, context);
  const api = window.__eval;
  api.state.catalog = JSON.parse(read('data/catalog.json'));
  api.state.aiAvailable = true;
  api.state.mode = 'oficial';
  api.go('home');
  return api;
}

/* ---------- execução ---------- */
const api = loadApp();
const rateLimited = api.t('errors.rate_limited');
const results = [];
console.log(`Avaliando ${selected.length} pergunta(s). Cada uma gasta 1 ou 2 chamadas diárias de IA.\n`);
for (const question of selected) {
  api.go('home');
  usageLog = []; usageReads = [];
  const started = Date.now();
  await api.submitMessage(question.pergunta);
  await Promise.allSettled(usageReads);
  const conv = api.state.conversations.find((c) => c.id === api.state.currentId);
  const message = conv.messages[conv.messages.length - 1];
  const result = grade(question, message, Math.round((Date.now() - started) / 1000));
  const cost = costBRL(usageLog);
  results.push({ ...result, chamadas: usageLog, custoReais: usageLog.length ? cost.reais : null, semPreco: cost.semPreco, pergunta: question.pergunta, gabarito: question.gabarito, resposta: message.answer || null });
  const mark = { certo: '✅', incompleto: '⚠️ ', errado: '❌', erro: '⛔' }[result.nota];
  const money = usageLog.length ? ', R$ ' + cost.reais.toFixed(3).replace('.', ',') + (cost.completo ? '' : '+') : '';
  console.log(`${mark} ${question.id} (${result.segundos}s${result.pontos !== undefined ? ', ' + result.pontos + '% dos pontos' : ''}${money})${result.modeloAlternativo ? ' [modelo alternativo]' : ''}`);
  if (result.faltouPonto && result.faltouPonto.length) console.log('    faltou: ' + result.faltouPonto.join('; '));
  if (result.afirmouIndevido && result.afirmouIndevido.length) console.log('    afirmou indevidamente: ' + result.afirmouIndevido.join('; '));
  if (result.artigosFaltando && result.artigosFaltando.length) console.log('    artigos não citados: ' + result.artigosFaltando.join(', '));
  if (result.tipo && !question.tipo.includes(result.tipo)) console.log(`    tipo de resposta: ${result.tipo} (esperado: ${question.tipo.join(' ou ')})`);
  if (result.nota === 'erro') {
    console.log('    ' + result.erro);
    if (result.erro === rateLimited) { console.log(`\nLimite diário de IA atingido. Retome com: --ids ${selected.slice(selected.indexOf(question)).map((q) => q.id).join(',')}`); break; }
  }
}

const count = (nota) => results.filter((r) => r.nota === nota).length;
console.log(`\nResultado: ${count('certo')} certas, ${count('incompleto')} incompletas, ${count('errado')} erradas, ${count('erro')} sem resposta (de ${results.length}).`);
const priced = results.filter((r) => r.custoReais !== null && r.custoReais !== undefined);
// Modelo sem preço de referência: o total sai menor que o real, e o relatório diz qual faltou em vez de mostrar só o número.
const unpriced = [...new Set(results.flatMap((r) => r.semPreco || []))];
const unpricedNote = unpriced.length ? ` Sem preço de referência para ${unpriced.join(', ')}: o custo real é maior (atualize PRICES em qa/avaliacao-gabarito.mjs).` : '';
if (priced.length) {
  const calls = priced.flatMap((r) => r.chamadas);
  const sum = (key) => calls.reduce((n, c) => n + (c[key] || 0), 0);
  const total = priced.reduce((n, r) => n + r.custoReais, 0);
  console.log(`Tokens por pergunta (média de ${priced.length}): entrada ${Math.round(sum('input') / priced.length)}, saída ${Math.round(sum('output') / priced.length)}, raciocínio ${Math.round(sum('thoughts') / priced.length)}.`);
  console.log(`Custo estimado no plano pago: R$ ${(total / priced.length).toFixed(3).replace('.', ',')} por pergunta (R$ ${total.toFixed(2).replace('.', ',')} no total). Preços de referência; não inclui chamadas canceladas pelo modelo de reserva.${unpricedNote}`);
}
const dir = fileURLToPath(new URL('qa/resultados/', root));
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, (c) => (c === 'T' ? '-' : c === ':' ? '' : '-'));
const file = resolve(dir, 'avaliacao-' + stamp + '.json');
writeFileSync(file, JSON.stringify({ quando: new Date().toISOString(), resultados: results }, null, 1) + '\n');
console.log('Detalhes: ' + file);

/* Bateria automática (--minimo): resumo na página da execução do GitHub e código de saída 1 quando algo piorou. */
const minimum = opt('--minimo') ? Number(opt('--minimo')) / 100 : null;
const check = verdict(results, minimum ?? 0);
if (process.env.GITHUB_STEP_SUMMARY) {
  const cell = (text) => String(text || '').replace(/\|/g, '/').replace(/\n/g, ' ');
  const rows = results.filter((r) => r.nota !== 'certo').map((r) => `| ${r.id} | ${r.nota} | ${cell(r.erro || (r.faltouPonto || []).concat((r.afirmouIndevido || []).map((x) => 'afirmou: ' + x)).join('; ') || (r.tipo ? 'tipo ' + r.tipo : ''))} |`);
  const money = priced.length ? `\n\nCusto estimado no plano pago: R$ ${(priced.reduce((n, r) => n + r.custoReais, 0) / priced.length).toFixed(3).replace('.', ',')} por pergunta.${unpricedNote}` : '';
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    `## Avaliação das respostas: ${count('certo')} certas de ${results.length}`,
    `${count('incompleto')} incompletas, ${count('errado')} erradas, ${count('erro')} sem resposta.${money}`,
    check.ok ? '' : '\n**Atenção:** ' + check.problems.join('; ') + '.',
    rows.length ? '\n| Pergunta | Nota | O que faltou |\n|---|---|---|\n' + rows.join('\n') : '',
  ].join('\n') + '\n');
}
if (minimum !== null && !check.ok) { console.log('\nAtenção: ' + check.problems.join('; ') + '.'); process.exit(1); }
