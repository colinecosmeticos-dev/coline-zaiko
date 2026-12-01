// =========================================================
// Passar a Gestão para outro aparelho (v0.45.0)
// Ex.: começou o fechamento no tablet (modo Gestão) e vai continuar no
// notebook. O aparelho que estava na Gestão ENVIA tudo o que só a Gestão
// tem; o outro RECEBE e continua de onde parou:
//   - a base (catálogo, preços, formas de pagamento, PIN, empresa, eventos);
//   - os eventos completos, com custos e as escolhas do fechamento (perdas);
//   - estoque levado e contagem final;
//   - vendas, trocas, devoluções, caixas, reforços, retiradas, brindes e
//     avarias de todos os aparelhos (com as correções de forma de pagamento);
//   - o evento em uso, a última busca de vendas e a situação da base.
// Ao receber: catálogo, eventos, estoque levado e contagem passam a ser os
// do arquivo (quem enviou é quem trabalhou por último); vendas e caixas se
// SOMAM às daqui, sem duplicar (a versão mais "avançada" de cada uma vence).
// Nome, sigla e modo deste aparelho não mudam.
// =========================================================
import { db, lerAparelho, lerConfig, gravarConfig, definirEventoAtivo } from './db.js';
import { gerarPacote, importarPacote } from './pacote.js';
import { juntar, pesoVenda, pesoCaixa, pesoMov } from './vendas-arquivo.js';

const TIPO = 'zaiko-gestao';
const VERSAO = 1;

export async function gerarArquivoGestao() {
  const { arquivo: pacoteArq } = await gerarPacote();
  const pacote = JSON.parse(await pacoteArq.text());
  const [eventos, estoqueLevado, estoqueContado, vendas, caixas, movimentos, saidas, aparelho] = await Promise.all([
    db.eventos.toArray(), db.estoqueLevado.toArray(), db.estoqueContado.toArray(),
    db.vendas.toArray(), db.caixas.toArray(), db.movimentos.toArray(), db.saidas.toArray(), lerAparelho()
  ]);
  const dados = {
    tipo: TIPO, versao: VERSAO, geradoEm: new Date().toISOString(),
    aparelho: aparelho ? { id: aparelho.id, sigla: aparelho.sigla, nome: aparelho.nome } : null,
    pacote, eventos, estoqueLevado, estoqueContado, vendas, caixas, movimentos, saidas,
    config: {
      eventoAtivoId: await lerConfig('eventoAtivoId', null),
      ultimaBuscaVendas: await lerConfig('ultimaBuscaVendas', null),
      vendasImportadas: await lerConfig('vendasImportadas', null),
      basePublicada: await lerConfig('basePublicada', null)
    }
  };
  const nome = `gestao-zaiko-${dados.geradoEm.slice(0, 10)}.txt`;
  return { arquivo: new File([JSON.stringify(dados)], nome, { type: 'text/plain' }), resumo: resumir(dados) };
}

export async function lerArquivoGestao(arquivo) {
  let dados;
  try { dados = JSON.parse(await arquivo.text()); } catch { throw new Error('Este arquivo não é da Gestão do Zaiko.'); }
  if (!dados || dados.tipo !== TIPO) throw new Error('Este arquivo não é da Gestão do Zaiko.');
  if (dados.versao > VERSAO) throw new Error('Arquivo gerado por uma versão mais nova do app. Atualize este aparelho primeiro.');
  return { dados, resumo: resumir(dados) };
}

function resumir(d) {
  const vendas = d.vendas.filter((v) => (v.tipo || 'venda') === 'venda' && v.status !== 'cancelada').length;
  return { aparelho: d.aparelho, geradoEm: d.geradoEm, eventos: d.eventos.length, vendas, produtos: d.pacote.catalogo.produtos.length };
}

export async function importarArquivoGestao(dados) {
  // 1. Base (catálogo, formas, PIN, empresa, eventos sem custos)
  await importarPacote(dados.pacote);
  const r = { vendas: { novos: 0, atualizados: 0 }, eventos: dados.eventos.length };
  const ids = new Set(dados.eventos.map((e) => e.id));
  await db.transaction('rw', [db.eventos, db.estoqueLevado, db.estoqueContado, db.vendas, db.caixas, db.movimentos, db.saidas, db.config], async () => {
    // 2. Eventos completos (custos, perdas, encerramento): os do arquivo
    await db.eventos.bulkPut(dados.eventos);
    // 3. Estoque levado e contagem: os do arquivo, evento por evento
    for (const t of ['estoqueLevado', 'estoqueContado']) {
      const daqui = (await db.table(t).toArray()).filter((x) => ids.has(x.eventoId)).map((x) => x.id);
      await db.table(t).bulkDelete(daqui);
      await db.table(t).bulkPut(dados[t]);
    }
    // 4. Vendas e caixas: somam, sem duplicar
    r.vendas = await juntar(db.vendas, dados.vendas, pesoVenda);
    await juntar(db.caixas, dados.caixas, pesoCaixa);
    await juntar(db.movimentos, dados.movimentos, pesoMov);
    await juntar(db.saidas, dados.saidas || [], pesoMov);
    // 5. Situação: última busca de vendas (a mais recente) e arquivos de vendas recebidos
    const c = dados.config || {};
    const busca = await lerConfig('ultimaBuscaVendas', null);
    if (c.ultimaBuscaVendas && (!busca || c.ultimaBuscaVendas.em > busca.em)) await gravarConfig('ultimaBuscaVendas', c.ultimaBuscaVendas);
    if (c.vendasImportadas) {
      const aqui = (await lerConfig('vendasImportadas', null)) || {};
      for (const [ev, porSigla] of Object.entries(c.vendasImportadas)) {
        aqui[ev] = { ...(aqui[ev] || {}) };
        for (const [sigla, info] of Object.entries(porSigla)) if (!aqui[ev][sigla] || (info.importadoEm || '') > (aqui[ev][sigla].importadoEm || '')) aqui[ev][sigla] = info;
      }
      await gravarConfig('vendasImportadas', aqui);
    }
    if (c.basePublicada) await gravarConfig('basePublicada', c.basePublicada);
  });
  // 6. Evento em uso: o de quem enviou
  await definirEventoAtivo((dados.config || {}).eventoAtivoId || null);
  return r;
}
