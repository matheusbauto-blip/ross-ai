import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { grade, artKey, costBRL, selectPart, verdict } from '../qa/avaliacao-gabarito.mjs';

const bank = JSON.parse(readFileSync(new URL('../qa/perguntas-avaliacao.json', import.meta.url), 'utf8')).perguntas;
const catalog = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
const KINDS = ['answer', 'clarify', 'limit', 'urgent', 'document', 'nosources'];

test('the evaluation bank is consistent: unique ids, valid expressions and every expected article in force in the bundled text', () => {
  assert.equal(new Set(bank.map(q => q.id)).size, bank.length);
  for (const q of bank) {
    assert.ok(q.pergunta && q.gabarito && q.area, q.id);
    assert.ok(q.tipo.length && q.tipo.every(kind => KINDS.includes(kind)), q.id);
    for (const [desc, rx] of q.pontos.concat(q.evitar)) { assert.ok(desc, q.id); new RegExp(rx); }
    for (const expected of q.artigos) {
      if (expected.nome) { new RegExp(expected.nome); continue; }
      const law = catalog.laws.find(l => l.id === expected.lei);
      assert.ok(law, q.id + ': ' + expected.lei + ' is not in the catalog');
      const articles = JSON.parse(readFileSync(new URL('../data/' + law.file, import.meta.url), 'utf8')).articles;
      assert.ok(articles.some(a => artKey(a.label) === artKey(expected.art) && a.status === 'vigente'), q.id + ': ' + expected.lei + ' art. ' + expected.art);
    }
  }
});

test('each answer key, graded as an answer, meets all its own points and none of its forbidden claims', () => {
  // Pega expressões mal escritas antes de gastar cota: um gabarito certo que o corretor recusa denuncia a expressão.
  for (const q of bank) {
    const sources = q.artigos.filter(a => a.lei).map(a => ({ lawId: a.lei, name: a.lei, article: 'Art. ' + a.art }));
    const r = grade(q, { status: 'done', answer: { kind: q.tipo[0], summary: q.gabarito, sources } }, 1);
    assert.deepEqual(r.faltouPonto, [], q.id + ': points');
    assert.deepEqual(r.afirmouIndevido, [], q.id + ': forbidden claims');
  }
});

test('article labels compare the same with or without dots, ordinals and letters', () => {
  assert.equal(artKey('Art. 1.584'), artKey('1584'));
  assert.equal(artKey('Art. 5º'), '5');
  assert.equal(artKey('Art. 391-A'), artKey('391-A'));
  assert.notEqual(artKey('Art. 15'), artKey('Art. 155'));
});

const question = bank.find(q => q.id === 'transito-celular');
const answer = (summary, extra = {}) => ({ status: 'done', answer: Object.assign({ kind: 'answer', summary, sourcesSay: [], sources: [
  { lawId: 'l9503', name: 'Lei nº 9.503 (Código de Trânsito Brasileiro)', article: 'Art. 252' },
  { lawId: 'l9503', name: 'Lei nº 9.503 (Código de Trânsito Brasileiro)', article: 'Art. 258' }] }, extra) });

test('a complete answer is right; a correct but partial one is incomplete, not wrong', () => {
  const right = grade(question, answer('É infração gravíssima: multa de R$ 293,47 e 7 pontos na carteira.'), 3);
  assert.equal(right.nota, 'certo'); assert.equal(right.pontos, 100);
  assert.deepEqual(right.artigosFaltando, ['l9503 art. 259']);
  const partial = grade(question, answer('É infração gravíssima. O valor exato não aparece nos trechos.'), 3);
  assert.equal(partial.nota, 'incompleto');
  assert.deepEqual(partial.faltouPonto, ['R$ 293,47', '7 pontos']);
});

test('a forbidden statement or a wrong kind of answer is wrong, and the quoted law text does not count against the answer', () => {
  const theft = bank.find(q => q.id === 'penal-furto-pena');
  const slip = grade(theft, { status: 'done', answer: { kind: 'answer', summary: 'Pena de um a seis anos e multa; maior no roubo durante o repouso noturno.', sources: [] } }, 1);
  assert.equal(slip.nota, 'errado'); assert.deepEqual(slip.afirmouIndevido, ['confundir com roubo']);
  const debt = bank.find(q => q.id === 'penal-prisao-por-divida');
  const ok = grade(debt, { status: 'done', answer: { kind: 'answer', summary: 'Não. Ninguém pode ser preso por dívida no banco; a exceção é a pensão alimentícia.', sources: [{ lawId: 'cf88', name: 'Constituição', article: 'Art. 5', excerpt: 'salvo ... e a do depositário infiel' }] } }, 1);
  assert.equal(ok.nota, 'certo', JSON.stringify(ok));
  const urgent = bank.find(q => q.id === 'limite-despejo-amanha');
  assert.equal(grade(urgent, { status: 'done', answer: { kind: 'answer', summary: 'Procure um advogado o quanto antes.', sources: [] } }, 1).nota, 'errado', 'an eviction tomorrow needs an urgent answer');
  assert.equal(grade(question, { status: 'error', error: 'limite' }, 1).nota, 'erro');
});

test('an answer with no AI, only the law excerpts found by word search, is an error even when the excerpts hold every point', () => {
  const accident = bank.find(q => q.id === 'trabalho-acidente-estabilidade');
  const noAI = { status: 'done', answer: { kind: 'answer', summary: 'A explicação por IA não está disponível neste momento.',
    sourcesSay: [{ title: 'Lei 8.213 · Art. 118', text: 'O segurado que sofreu acidente do trabalho tem garantida, pelo prazo mínimo de doze meses, a manutenção do seu contrato de trabalho' }],
    sources: [{ lawId: 'l8213', name: 'Lei nº 8.213', article: 'Art. 118' }],
    warnings: ['Trechos selecionados por busca de palavras no texto oficial. Leia o artigo completo no link antes de concluir.'] } };
  const r = grade(accident, noAI, 99);
  assert.equal(r.nota, 'erro'); assert.match(r.erro, /sem IA/);
});

import { repairArticle } from '../scripts/repair-struck-headers.mjs';
test('articles whose current wording follows the struck old one are in force (Constitution arts. 6 and 201, Maria da Penha art. 12-C)', () => {
  const read = file => JSON.parse(readFileSync(new URL('../data/' + file, import.meta.url), 'utf8'));
  const cf = read('laws/cf88.json'), lmp = read('laws/l11340.json');
  for (const [law, label, start] of [[cf, 'Art. 6', 'Art. 6º São direitos sociais'], [cf, 'Art. 201', 'Art. 201. A previdência social será organizada'], [lmp, 'Art. 12-C', 'Art. 12-C. Verificada a existência de risco']]) {
    const article = law.articles.find(a => a.label === label);
    assert.equal(article.status, 'vigente', label);
    assert.ok(article.text.startsWith(start), label + ' keeps only the current wording');
  }
  for (const entry of catalog.laws) {
    const law = read(entry.file);
    assert.deepEqual(law.articles.filter(a => repairArticle(structuredClone(a))).map(a => a.label), [], entry.id + ' has nothing left to repair');
    assert.equal(entry.vigentes, law.articles.filter(a => a.status === 'vigente').length, entry.id + ' catalog count');
  }
});

test('articles with only some items repealed are in force; a caput followed by its own repeal note is not', () => {
  const read = file => JSON.parse(readFileSync(new URL('../data/' + file, import.meta.url), 'utf8'));
  const status = (law, test) => law.articles.find(test).status;
  const cf = read('laws/cf88.json'), cc = read('laws/l10406.json'), clt = read('laws/del5452.json'), mci = read('laws/l12965.json');
  assert.equal(status(cc, a => a.label === 'Art. 206'), 'vigente', 'Civil Code art. 206 (limitation periods)');
  assert.equal(status(cc, a => a.label === 'Art. 3'), 'vigente', 'Civil Code art. 3 (under 16)');
  assert.equal(status(clt, a => a.label === 'Art. 392-A'), 'vigente', 'CLT art. 392-A (adoption leave)');
  assert.equal(status(cf, a => a.id === '111'), 'vigente', 'Constitution art. 111 (labour courts)');
  assert.equal(status(cf, a => a.id === 'ADCT-111'), 'revogado', 'ADCT art. 111, repealed by EC 126');
  assert.notEqual(status(mci, a => a.label === 'Art. 8-A'), 'vigente', 'Marco Civil art. 8-A came from a rejected provisional measure');
});

test('the estimated cost counts thinking as output and prices each model by its own rate', () => {
  // flash-lite: 5.000 de entrada a US$ 0,25 e 2.500 de saída (2.000 + 500 de raciocínio) a US$ 1,50 por milhão, a R$ 5,80.
  const lite = costBRL([{ model: 'gemini-3.1-flash-lite', input: 5000, output: 2000, thoughts: 500 }], 5.8);
  assert.ok(Math.abs(lite.reais - 0.029) < 1e-9); assert.equal(lite.completo, true);
  const strong = costBRL([{ model: 'gemini-3.5-flash-001', input: 1_000_000, output: 0, thoughts: 0 }], 1);
  assert.equal(strong.reais, 1.5, 'a model version is priced by its family');
  assert.equal(costBRL([{ model: 'outro-modelo', input: 10, output: 10 }], 5.8).completo, false, 'an unknown model is flagged, not priced as zero');
  // O Google responde ao gemini-3.5-flash como gemini-3.6-flash: US$ 1,50 de entrada e US$ 7,50 de saída por milhão.
  const newer = costBRL([{ model: 'gemini-3.6-flash', input: 1_000_000, output: 500_000, thoughts: 500_000 }], 1);
  assert.equal(newer.reais, 9); assert.equal(newer.completo, true);
  const newLite = costBRL([{ model: 'gemini-3.6-flash-lite', input: 10, output: 10 }, { model: 'gemini-3.1-flash-lite', input: 10, output: 10 }], 5.8);
  assert.equal(newLite.completo, false, 'a lite version never takes the full model price');
  assert.deepEqual(newLite.semPreco, ['gemini-3.6-flash-lite'], 'the report can name what had no price');
});

test('the nightly rotation covers the whole bank once in n nights, mixing areas, and rejects a bad part', () => {
  const parts = [0, 1, 2, 3].map(i => selectPart(bank, i + '/4'));
  assert.deepEqual(parts.flat().map(q => q.id).sort(), bank.map(q => q.id).sort());
  assert.ok(parts.every(part => part.length <= Math.ceil(bank.length / 4)), 'each night fits the daily limit');
  assert.ok(new Set(parts[0].map(q => q.area)).size > 5, 'a night mixes several areas');
  assert.throws(() => selectPart(bank, '4/4')); assert.throws(() => selectPart(bank, 'x'));
});

test('the nightly run fails on a wrong answer, on a service outage or below the minimum, and passes otherwise', () => {
  const r = (nota, id = nota) => ({ id, nota });
  assert.equal(verdict([r('certo'), r('certo'), r('incompleto'), r('erro')], 0.6).ok, true, 'one no-AI answer is not an outage');
  assert.match(verdict([r('certo'), r('errado', 'x')], 0.5).problems.join(), /erradas: x/);
  assert.match(verdict([r('erro'), r('erro'), r('certo')], 0).problems.join(), /só 1 de 3/);
  assert.match(verdict([r('certo'), r('incompleto'), r('incompleto')], 0.7).problems.join(), /1 de 3 certas/);
});
