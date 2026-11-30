// =========================================================
// Tela Vendas: vendas do evento (Caixa: o em uso; Gestão: escolhido no topo, v0.38.0), feitas neste aparelho
// (e, no aparelho principal, também as importadas dos outros).
// Separadas por dia, com busca pelo número da venda.
// Sem totais aqui: os totais ficam no Painel de vendas, com PIN.
// =========================================================
import { db } from '../db.js';
import { eventoDoRelatorio, seletorEvento, ligarSeletor } from '../relatorio-evento.js';
import { esc, dinheiro, hojeISO, icones } from '../ui.js';
import { ehCaixa } from '../modo.js';

const ROTULO_TIPO = { troca: 'Troca', devolucao: 'Devolução' };

// Dia local (AAAA-MM-DD) de uma data/hora gravada em ISO
export function diaLocal(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function hora(iso) {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function rotuloDia(dia) {
  if (dia === hojeISO()) return 'Hoje';
  const [a, m, d] = dia.split('-').map(Number);
  return new Date(a, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }).replace('.', '');
}

// Guarda o dia escolhido enquanto o app está aberto (voltar do detalhe não perde o filtro)
let diaEscolhido = null;
// Filtro por forma de pagamento e ordem (v0.44.0: para cruzar com o relatório da maquininha)
let formaEscolhida = '';
let antigasPrimeiro = false;
const chaveForma = (p) => p.formaId || p.formaNome;
// Valor desse pagamento como aparece na maquininha (Pix/cartão passados a mais contam o valor passado)
const naMaquininha = (p) => (p.tipo !== 'dinheiro' && p.recebido ? p.recebido : p.valor || 0);

export async function render(el) {
  const rel = await eventoDoRelatorio();
  const { evento } = rel;
  if (!evento) {
    el.innerHTML = `<header class="cab"><h1>Histórico</h1></header>
      <div class="cartao vazio"><div class="simbolo" aria-hidden="true"><span class="logo-app"></span></div><h2>${ehCaixa() ? 'Escolha o evento' : 'Nenhum evento cadastrado'}</h2>
      <p>As vendas aparecem aqui separadas por evento.</p><a class="btn primario" href="#/eventos">Ir para Eventos</a></div>`;
    return;
  }

  const vendas = (await db.vendas.where('eventoId').equals(evento.id).toArray())
    .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
  const dias = [...new Set(vendas.map((v) => diaLocal(v.criadoEm)))];   // mais recente primeiro
  if (diaEscolhido !== 'todos' && !dias.includes(diaEscolhido)) diaEscolhido = dias[0] || hojeISO();
  // Formas que aparecem nas vendas deste evento (pelo nome atual de cada uma)
  const formas = new Map();
  for (const v of vendas) for (const p of v.pagamentos || []) if (!formas.has(chaveForma(p))) formas.set(chaveForma(p), p.formaNome);
  // Na ordem do cadastro de formas de pagamento
  const ordem = new Map((await db.formasPagamento.toArray()).map((f) => [f.id, f.ordem ?? 99]));
  const formasOrdem = [...formas].sort((a, b) => (ordem.get(a[0]) ?? 99) - (ordem.get(b[0]) ?? 99));
  if (formaEscolhida && !formas.has(formaEscolhida)) formaEscolhida = '';
  const gestao = !ehCaixa();
  let busca = '';

  el.innerHTML = `
    <header class="cab">
      <div><h1>Histórico</h1><p class="sub">Vendas, trocas, devoluções e cancelamentos de ${esc(evento.nome)}. ${ehCaixa() ? 'Toque numa venda para ver, trocar, devolver ou cancelar.' : 'Toque numa venda para ver os detalhes.'}</p></div>
    </header>
    ${seletorEvento(rel)}
    ${vendas.length ? `
      <div class="filtros">
        <label class="busca"><span class="oculto">Buscar pelo número da venda</span>${icones.busca}
          <input class="entrada" id="busca" type="search" inputmode="numeric" placeholder="Número da venda (ex.: 12)" autocomplete="off"></label>
        ${dias.length > 1 ? `<div class="chips" role="group" aria-label="Dia">${dias.map((d) => `<button type="button" class="chip" data-dia="${d}">${esc(rotuloDia(d))}</button>`).join('')}<button type="button" class="chip" data-dia="todos">Todos os dias</button></div>` : ''}
      </div>
      <div class="filtros filtros-forma">
        <label class="seletor-forma"><span>Forma de pagamento</span>
          <select class="entrada" id="forma"><option value="">Todas</option>${formasOrdem.map(([k, nome]) => `<option value="${esc(k)}" ${k === formaEscolhida ? 'selected' : ''}>${esc(nome)}</option>`).join('')}</select></label>
        <button type="button" class="btn texto" id="ordem" aria-pressed="${antigasPrimeiro}">${antigasPrimeiro ? 'Mais antigas primeiro' : 'Mais recentes primeiro'}</button>
      </div>
      <p class="sub contagem" id="contagem"></p>
      <ul class="lista" id="lista"></ul>`
    : `<div class="cartao vazio"><div class="simbolo" aria-hidden="true"><span class="logo-app"></span></div><h2>Nenhuma venda ainda</h2>
        ${ehCaixa() ? '<p>As vendas deste evento vão aparecer aqui, com a opção de cancelar.</p><a class="btn primario" href="#/vender">Ir para Vender</a>'
          : '<p>As vendas dos caixas aparecem aqui depois de buscá-las.</p><a class="btn primario" href="#/sincronizar">Buscar vendas dos caixas</a>'}</div>`}`;
  ligarSeletor(el, () => { diaEscolhido = null; render(el); });
  if (!vendas.length) return;

  const $ = (s) => el.querySelector(s);

  function linha(v) {
    const cancelada = v.status === 'cancelada';
    const tipo = v.tipo || 'venda';
    const lista = (arr) => arr.map((i) => `${i.quantidade > 1 ? `${i.quantidade}× ` : ''}${i.nome}${i.variacaoNome ? ` (${i.variacaoNome})` : ''}`).join(', ');
    const nomes = tipo === 'venda' ? lista(v.itens)
      : `${v.origemNumero}: volta ${lista(v.devolvidos || [])}${v.itens.length ? ` → leva ${lista(v.itens)}` : ''}`;
    const formas = [...new Set([
      ...v.pagamentos.map((p) => p.formaNome + (p.parcelas > 1 ? ` ${p.parcelas}x` : '')),
      ...(v.reembolsos || []).map((r) => `${r.nome} (devolvido)`)
    ])].join(' + ') || 'Sem diferença';
    let valor = tipo === 'devolucao' ? `− ${dinheiro(v.credito)}` : v.total < 0 ? `− ${dinheiro(-v.total)}` : dinheiro(v.total);
    // Filtrado por forma: o valor passado nessa forma (é o que aparece na maquininha)
    if (formaEscolhida) {
      const nessa = (v.pagamentos || []).filter((p) => chaveForma(p) === formaEscolhida).reduce((t, p) => t + naMaquininha(p), 0);
      if (nessa !== v.total) valor = `${dinheiro(nessa)} <span class="sub iv-de">de ${dinheiro(v.total)}</span>`;
    }
    return `<li><a class="item-venda${cancelada ? ' cancelada' : ''}" href="#/vendas/${encodeURIComponent(v.id)}">
      <div class="iv-topo"><strong class="num">${esc(v.numero)}</strong><span class="sub num">${hora(v.criadoEm)}</span>
        ${ROTULO_TIPO[tipo] ? `<span class="etiqueta marca">${ROTULO_TIPO[tipo]}</span>` : ''}
        ${v.posEvento ? '<span class="etiqueta">Pós-evento</span>' : ''}
        ${v.registradaDepois ? '<span class="etiqueta">Registrada depois</span>' : ''}
        ${cancelada ? `<span class="etiqueta erro">${tipo === 'venda' ? 'Cancelada' : 'Cancelado'}</span>` : ''}</div>
      <div class="iv-itens">${esc(nomes)}</div>
      <div class="iv-pag sub">${esc(formas)}</div>
      <strong class="iv-total num">${valor}</strong>
    </a></li>`;
  }

  function desenhar() {
    const termo = busca.replace(/\D/g, '');
    // Com busca, procura em todos os dias; sem busca, mostra o dia escolhido
    let lista = termo
      ? vendas.filter((v) => String(v.seq).endsWith(String(Number(termo))))
      : vendas.filter((v) => diaEscolhido === 'todos' || diaLocal(v.criadoEm) === diaEscolhido);
    if (formaEscolhida) lista = lista.filter((v) => (v.pagamentos || []).some((p) => chaveForma(p) === formaEscolhida));
    if (antigasPrimeiro) lista = [...lista].reverse();
    el.querySelectorAll('[data-dia]').forEach((b) => b.setAttribute('aria-pressed', String(!termo && b.dataset.dia === diaEscolhido)));
    const conta = (filtro, um, varios) => { const n = lista.filter(filtro).length; return n ? `${n} ${n === 1 ? um : varios}` : ''; };
    $('#contagem').textContent = [
      conta((v) => (v.tipo || 'venda') === 'venda', 'venda', 'vendas') || '0 vendas',
      conta((v) => v.tipo === 'troca', 'troca', 'trocas'),
      conta((v) => v.tipo === 'devolucao', 'devolução', 'devoluções'),
      conta((v) => v.status === 'cancelada', 'cancelada', 'canceladas')
    ].filter(Boolean).join(' · ');
    if (formaEscolhida) {
      // Pagamentos nessa forma (sem as canceladas); total só na Gestão (no Caixa, os totais ficam no Painel, com PIN)
      const pags = lista.filter((v) => v.status !== 'cancelada').flatMap((v) => (v.pagamentos || []).filter((p) => chaveForma(p) === formaEscolhida));
      const soma = pags.reduce((t, p) => t + naMaquininha(p), 0);
      $('#contagem').textContent = `${pags.length} ${pags.length === 1 ? 'pagamento' : 'pagamentos'} em ${formas.get(formaEscolhida)}${gestao ? ` · ${dinheiro(soma)}` : ''}${lista.some((v) => v.status === 'cancelada') ? ' (canceladas fora da conta)' : ''}`;
    }
    $('#lista').innerHTML = lista.length ? lista.map(linha).join('') : `<li class="lista-vazia sub">${termo ? 'Nenhuma venda com esse número.' : 'Nenhuma venda com esse filtro.'}</li>`;
    $('#lista').hidden = false;
  }

  $('#busca').addEventListener('input', (e) => { busca = e.target.value; desenhar(); });
  $('#forma').addEventListener('change', (e) => { formaEscolhida = e.target.value; desenhar(); });
  $('#ordem').addEventListener('click', (e) => {
    antigasPrimeiro = !antigasPrimeiro;
    e.currentTarget.setAttribute('aria-pressed', String(antigasPrimeiro));
    e.currentTarget.textContent = antigasPrimeiro ? 'Mais antigas primeiro' : 'Mais recentes primeiro';
    desenhar();
  });
  el.querySelectorAll('[data-dia]').forEach((b) => b.addEventListener('click', () => {
    diaEscolhido = b.dataset.dia; busca = ''; $('#busca').value = ''; desenhar();
  }));
  desenhar();
}
