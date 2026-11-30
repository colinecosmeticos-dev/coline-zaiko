// =========================================================
// Corrigir a forma de pagamento de uma venda (v0.43.0)
// Ex.: passou no crédito e foi registrado como débito (visto no relatório da
// maquininha). Só entre formas que não são dinheiro, para não mexer no
// dinheiro esperado da gaveta. O valor não muda; a taxa passa a ser a da
// forma nova (taxa atual do cadastro). Pede o PIN. Fica registrado na venda
// (venda.correcoes) e vale também para vendas de outros aparelhos na Gestão:
// ao juntar, a versão com a correção mais recente vence a original.
// =========================================================
import { db, lerAparelho, listarFormasPagamento } from '../db.js';
import { esc, dinheiro, abrirJanela } from '../ui.js';
import { pedirPin } from '../pin.js';

// Pagamentos que podem ser corrigidos (não dinheiro, sem troco em dinheiro)
export const corrigiveis = (venda) => (venda.pagamentos || [])
  .map((p, indice) => ({ p, indice }))
  .filter(({ p }) => p.tipo !== 'dinheiro' && !p.trocoEmDinheiro);

const taxaDe = (forma, parcelas, jurosPor) => forma.tipo === 'credito'
  ? ((forma.taxasCredito || {})[jurosPor === 'cliente' ? 1 : parcelas] ?? null)   // juros do cliente: taxa à vista
  : (forma.taxa ?? null);
const nomeCurto = (p) => `${p.formaNome}${p.parcelas > 1 ? ` ${p.parcelas}x` : ''}`;

// Abre a janela; devolve true quando salvou
export async function corrigirForma(venda) {
  const itens = corrigiveis(venda);
  if (!itens.length) return false;
  if (!(await pedirPin({ titulo: 'Corrigir forma de pagamento', texto: 'Digite o PIN.' }))) return false;
  const formas = (await listarFormasPagamento()).filter((f) => (f.ativo !== false || venda.pagamentos.some((p) => p.formaId === f.id)) && f.tipo !== 'dinheiro');

  return new Promise((resolver) => {
    let salvou = false;
    const d = abrirJanela(`
      <h2>Corrigir forma de pagamento</h2>
      <p class="sub">Para quando a forma foi registrada errada (ex.: débito no lugar de crédito). O valor não muda; a taxa passa a ser a da forma escolhida.</p>
      <div class="cf-lista">${itens.map(({ p, indice }) => `
        <fieldset class="cf-item" data-indice="${indice}">
          <legend>${esc(nomeCurto(p))} · <span class="num">${dinheiro(p.valor)}</span></legend>
          <div class="campo"><label for="cf-forma-${indice}">Forma certa</label>
            <select class="entrada" id="cf-forma-${indice}" data-campo="forma">${formas.map((f) => `<option value="${esc(f.id)}" ${f.id === p.formaId ? 'selected' : ''}>${esc(f.nome)}</option>`).join('')}</select></div>
          <div class="cf-credito grade-campos duas">
            <div class="campo"><label for="cf-parc-${indice}">Parcelas</label>
              <select class="entrada" id="cf-parc-${indice}" data-campo="parcelas">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${n === (p.parcelas || 1) ? 'selected' : ''}>${n}x</option>`).join('')}</select></div>
            <div class="campo"><label for="cf-juros-${indice}">Juros pagos por</label>
              <select class="entrada" id="cf-juros-${indice}" data-campo="juros"><option value="vendedor" ${p.jurosPor !== 'cliente' ? 'selected' : ''}>Vendedor</option><option value="cliente" ${p.jurosPor === 'cliente' ? 'selected' : ''}>Cliente</option></select></div>
          </div>
        </fieldset>`).join('')}</div>
      <p class="sub" id="cf-resumo"></p>
      <div class="acoes"><button type="button" class="btn" value="nao" id="cf-cancelar">Cancelar</button><button type="button" class="btn primario" id="cf-salvar" disabled>Salvar correção</button></div>`,
    { classe: 'janela-estreita', aoFechar: () => resolver(salvou) });

    const ler = () => itens.map(({ p, indice }) => {
      const fs = d.querySelector(`.cf-item[data-indice="${indice}"]`);
      const forma = formas.find((f) => f.id === fs.querySelector('[data-campo="forma"]').value);
      const credito = forma && forma.tipo === 'credito';
      fs.querySelector('.cf-credito').hidden = !credito;
      const parcelas = credito ? Number(fs.querySelector('[data-campo="parcelas"]').value) : 1;
      const jurosPor = credito && parcelas > 1 ? fs.querySelector('[data-campo="juros"]').value : null;
      const mudou = forma && (forma.id !== p.formaId || parcelas !== (p.parcelas || 1) || (jurosPor || null) !== (p.jurosPor || null));
      return { p, indice, forma, parcelas, jurosPor, mudou };
    });
    const atualizar = () => {
      const escolhas = ler();
      const mudam = escolhas.filter((x) => x.mudou);
      d.querySelector('#cf-salvar').disabled = !mudam.length;
      d.querySelector('#cf-resumo').textContent = mudam.length
        ? mudam.map((x) => `${nomeCurto(x.p)} → ${x.forma.nome}${x.parcelas > 1 ? ` ${x.parcelas}x` : ''}`).join(' · ')
        : 'Escolha a forma certa.';
    };
    d.addEventListener('change', atualizar);
    atualizar();
    d.querySelector('#cf-cancelar').addEventListener('click', () => d.close());
    d.querySelector('#cf-salvar').addEventListener('click', async () => {
      const mudam = ler().filter((x) => x.mudou);
      if (!mudam.length) return;
      d.querySelector('#cf-salvar').disabled = true;
      const aparelho = await lerAparelho();
      const atual = await db.vendas.get(venda.id);
      const pagamentos = atual.pagamentos.map((p) => ({ ...p }));
      const de = [], para = [];
      for (const x of mudam) {
        const p = pagamentos[x.indice];
        de.push({ indice: x.indice, formaNome: p.formaNome, tipo: p.tipo, parcelas: p.parcelas || 1, jurosPor: p.jurosPor || null, taxa: p.taxa ?? null });
        Object.assign(p, { formaId: x.forma.id, formaNome: x.forma.nome, tipo: x.forma.tipo, parcelas: x.parcelas, jurosPor: x.jurosPor, taxa: taxaDe(x.forma, x.parcelas, x.jurosPor) });
        para.push({ indice: x.indice, formaNome: p.formaNome, tipo: p.tipo, parcelas: p.parcelas, jurosPor: p.jurosPor, taxa: p.taxa });
      }
      const correcao = { em: new Date().toISOString(), aparelho: aparelho ? { id: aparelho.id, sigla: aparelho.sigla, nome: aparelho.nome } : null, de, para };
      await db.vendas.update(venda.id, { pagamentos, correcoes: [...(atual.correcoes || []), correcao] });
      salvou = true;
      d.close();
    });
  });
}

// Texto da última correção, para o detalhe da venda
export function textoCorrecoes(venda) {
  const cs = venda.correcoes || [];
  if (!cs.length) return '';
  const ultima = cs[cs.length - 1];
  const quando = new Date(ultima.em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const mudancas = ultima.de.map((x, i) => `${nomeCurto(x)} → ${nomeCurto(ultima.para[i])}`).join(', ');
  return `Forma corrigida em ${quando}${ultima.aparelho ? ` (${ultima.aparelho.nome})` : ''}: ${mudancas}.${cs.length > 1 ? ` ${cs.length} correções.` : ''}`;
}
