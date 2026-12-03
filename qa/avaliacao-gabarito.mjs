/* Conferência de uma resposta do ROSS AI com o gabarito de qa/perguntas-avaliacao.json (usada por
   qa/avaliar-respostas.mjs e pelos testes). */
import { readFileSync } from 'node:fs';
const catalog = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
// Número de cada norma do catálogo (ex.: l8245 → 8245; cf88 → constituicao): a mesma lei pode chegar pelo acervo importado.
const lawNumber = Object.fromEntries(catalog.laws.map((l) => [l.id, l.type === 'constituicao' ? 'constituicao' : (String(l.number).replace(/\./g, '').match(/\d{2,}/) || [''])[0]]));
export const norm = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const artKey = (label) => norm(label).replace(/^.*?art\.?\s*/, '').replace(/[º°]/g, '').replace(/(\d)o\b/g, '$1').replace(/[.\s]/g, '');
export function answerText(a) {
  // Só o que o modelo escreveu: os trechos de lei citados ficam de fora (podem conter palavras do "evitar").
  return [a.summary, ...(a.sourcesSay || []).map((s) => s.title + ' ' + s.text), ...(a.depends || []), ...(a.nextSteps || []),
    ...(a.questions || []), ...(a.warnings || []), a.limitNotice ? a.limitNotice.text + ' ' + (a.limitNotice.referrals || []).join(' ') : ''].join('\n');
}
/* Custo estimado das chamadas ao Gemini em reais: preços de referência do plano pago (US$ por milhão de tokens, nov/2026,
   de sites que acompanham preços; confira na página do Google) e câmbio ROSS_USD_BRL (padrão 5,80). O raciocínio
   interno é cobrado como saída. O Google informa a versão que respondeu, não o nome pedido: desde dez/2026 o
   gemini-3.5-flash responde como gemini-3.6-flash (preço normal; o Google anuncia metade até 31/12/2026 no Vertex).
   Uma versão (ex.: gemini-3.5-flash-001) usa o preço da família, mas um "-lite" nunca cai no preço do modelo cheio. */
export const PRICES = [['gemini-3.1-flash-lite', 0.25, 1.5], ['gemini-3.5-flash', 1.5, 9], ['gemini-3.6-flash', 1.5, 7.5]];
const priceOf = (model) => PRICES.find(([name]) => model === name || (model.startsWith(name + '-') && !model.slice(name.length + 1).startsWith('lite')));
export function costBRL(calls, usdBrl = Number(process.env.ROSS_USD_BRL) || 5.8) {
  const missing = new Set();
  const total = calls.reduce((sum, c) => {
    const price = priceOf(String(c.model || ''));
    if (!price) { missing.add(String(c.model || 'sem nome')); return sum; }
    return sum + ((c.input || 0) * price[1] + ((c.output || 0) + (c.thoughts || 0)) * price[2]) / 1e6 * usdBrl;
  }, 0);
  return { reais: total, completo: missing.size === 0, semPreco: [...missing] };
}

/* Rodízio da bateria automática: a parte i de n (0 ≤ i < n) pega as perguntas i, i+n, i+2n…, o que mistura as áreas e
   cabe no limite diário de chamadas por conexão. Em n noites o banco inteiro passa. */
export function selectPart(bank, spec) {
  const m = /^(\d+)\/(\d+)$/.exec(String(spec || ''));
  if (!m || Number(m[2]) < 1 || Number(m[1]) >= Number(m[2])) throw new Error('Use --parte i/n, com 0 ≤ i < n (ex.: --parte 2/4).');
  return bank.filter((q, index) => index % Number(m[2]) === Number(m[1]));
}

/* Veredito da bateria automática: falha (e o GitHub avisa por e-mail) quando há resposta errada, quando menos da metade
   das perguntas teve resposta da IA (servidor ou Google fora do ar) ou quando as certas ficam abaixo do mínimo. */
export function verdict(results, minimum = 0.7) {
  const graded = results.filter((r) => r.nota !== 'erro');
  const right = graded.filter((r) => r.nota === 'certo').length;
  const wrong = results.filter((r) => r.nota === 'errado').map((r) => r.id);
  const problems = [];
  if (wrong.length) problems.push('respostas erradas: ' + wrong.join(', '));
  if (results.length && graded.length < results.length / 2) problems.push(`só ${graded.length} de ${results.length} perguntas tiveram resposta da IA`);
  if (graded.length && right / graded.length < minimum) problems.push(`${right} de ${graded.length} certas, abaixo de ${Math.round(minimum * 100)}%`);
  return { ok: problems.length === 0, problems, right, graded: graded.length };
}

// Resposta sem IA: o app mostra só os trechos de lei achados por busca de palavras (aviso "oficial.noAIWarn").
const NO_AI = /busca de palavras no texto oficial|word search in the official text/;
export function grade(question, message, seconds) {
  if (message.status !== 'done') return { id: question.id, nota: 'erro', erro: message.error || 'sem resposta', segundos: seconds };
  const a = message.answer;
  // Os trechos de lei mostrados não são resposta: contariam pontos que a IA não escreveu.
  if ((a.warnings || []).some((w) => NO_AI.test(norm(w)))) return { id: question.id, area: question.area, nota: 'erro', erro: 'sem IA: o modelo não respondeu e o app mostrou só os trechos de lei', segundos: seconds, resumo: a.summary };
  const text = norm(answerText(a));
  const cited = (a.sources || []).map((s) => ({ lawId: s.lawId, name: norm(s.name), digits: norm(s.name).replace(/\./g, ''), art: artKey(s.article) }));
  const sameLaw = (c, lei) => c.lawId === lei || (lawNumber[lei] && new RegExp('(^|\\D)' + lawNumber[lei] + '(\\D|$)').test(c.digits));
  const expected = question.artigos.map((e) => ({ e, ok: cited.some((c) => e.lei ? sameLaw(c, e.lei) && c.art === artKey(e.art) : new RegExp(e.nome).test(c.name)) }));
  const points = question.pontos.map(([desc, rx]) => ({ desc, ok: new RegExp(rx).test(text) }));
  const avoided = question.evitar.filter(([, rx]) => new RegExp(rx).test(text)).map(([desc]) => desc);
  const kindOk = question.tipo.includes(a.kind);
  const pointRate = points.length ? points.filter((p) => p.ok).length / points.length : 1;
  const articleOk = !expected.length || expected.some((x) => x.ok);
  // "errado" só quando afirma o que não pode ou responde com o tipo errado; faltar pontos é "incompleto".
  const nota = avoided.length || !kindOk ? 'errado' : pointRate >= 0.8 && articleOk ? 'certo' : 'incompleto';
  const notices = (a.notices || []).concat((a.warnings || []).filter((w) => /modelo alternativo|fallback model/i.test(w)));
  return {
    id: question.id, area: question.area, nota, pontos: Math.round(pointRate * 100), segundos: seconds, tipo: a.kind, tipoEsperado: question.tipo,
    faltouPonto: points.filter((p) => !p.ok).map((p) => p.desc), afirmouIndevido: avoided,
    artigosCitados: (a.sources || []).map((s) => (s.shortName || s.name || '').slice(0, 40) + ' ' + s.article),
    artigosFaltando: expected.filter((x) => !x.ok).map((x) => x.e.lei ? x.e.lei + ' art. ' + x.e.art : 'norma ~ ' + x.e.nome),
    modeloAlternativo: notices.some((n) => /modelo alternativo|fallback model/i.test(n)),
    resumo: a.summary,
  };
}

