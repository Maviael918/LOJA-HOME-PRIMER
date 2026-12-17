let produtos = [];
let carrinho = [];

const fmtBRL = (v) =>
  Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function trocarAba(tabName) {
  document.querySelectorAll(".menu-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === tabName)
  );
  document.querySelectorAll(".tab-panel").forEach((p) =>
    p.classList.toggle("active", p.id === `tab-${tabName}`)
  );

  const titulos = {
    pdv: "Frente de Caixa (PDV)",
    estoque: "Controle de Estoque",
    balanco: "Balanço da Semana",
  };
  document.getElementById("page-title").textContent = titulos[tabName];

  if (tabName === "balanco") {
    carregarBalanco();
  }
}

async function carregarProdutos() {
  const res = await fetch("/produtos");
  produtos = await res.json();
  renderCatalogo();
  renderEstoque();
}

function renderCatalogo() {
  const termo = document.getElementById("busca-produto").value.toLowerCase().trim();
  const container = document.getElementById("lista-produtos-pdv");
  const filtrados = produtos.filter(
    (p) =>
      p.nome.toLowerCase().includes(termo) ||
      p.sku.toLowerCase().includes(termo) ||
      p.categoria.toLowerCase().includes(termo)
  );

  container.innerHTML = filtrados
    .map(
      (p) =>
        `<div class="produto-card" onclick="adicionarAoCarrinho(${p.id})"><div><strong>${p.nome}</strong><div class="produto-estoque">${p.sku} • Estoque: ${p.estoque_atual}</div></div><div class="produto-preco">${fmtBRL(p.preco_venda)}</div></div>`
    )
    .join("");
}

function adicionarAoCarrinho(produtoId) {
  const prod = produtos.find((p) => p.id === produtoId);
  if (!prod || prod.estoque_atual <= 0) return;

  const existente = carrinho.find((item) => item.produto_id === produtoId);
  if (existente) {
    if (existente.quantidade < prod.estoque_atual) {
      existente.quantidade += 1;
    }
  } else {
    carrinho.push({
      produto_id: prod.id,
      nome: prod.nome,
      preco_venda: prod.preco_venda,
      quantidade: 1,
    });
  }
  renderCarrinho();
}

function alterarQtd(produtoId, delta) {
  const idx = carrinho.findIndex((i) => i.produto_id === produtoId);
  if (idx === -1) return;
  const prod = produtos.find((p) => p.id === produtoId);
  const novaQtd = carrinho[idx].quantidade + delta;
  if (novaQtd <= 0) {
    carrinho.splice(idx, 1);
  } else if (prod && novaQtd <= prod.estoque_atual) {
    carrinho[idx].quantidade = novaQtd;
  }
  renderCarrinho();
}

function renderCarrinho() {
  const container = document.getElementById("itens-carrinho");
  if (!carrinho.length) {
    container.innerHTML = `<p class="produto-estoque">Carrinho vazio. Clique em um produto.</p>`;
  } else {
    container.innerHTML = carrinho
      .map(
        (item) =>
          `<div class="item-cart"><div><strong>${item.nome}</strong><div class="produto-estoque">${fmtBRL(item.preco_venda)} un.</div></div><div class="qty-controls"><button class="qty-btn" onclick="alterarQtd(${item.produto_id}, -1)">-</button><span>${item.quantidade}</span><button class="qty-btn" onclick="alterarQtd(${item.produto_id}, 1)">+</button></div></div>`
      )
      .join("");
  }
  atualizarTotais();
}

function atualizarTotais() {
  const subtotal = carrinho.reduce((acc, i) => acc + i.preco_venda * i.quantidade, 0);
  const desconto = Math.max(0, Number(document.getElementById("desconto-input").value) || 0);
  const total = Math.max(0, subtotal - desconto);
  document.getElementById("subtotal-valor").textContent = fmtBRL(subtotal);
  document.getElementById("total-valor").textContent = fmtBRL(total);
}

async function finalizarVenda() {
  const msg = document.getElementById("mensagem-pdv");
  msg.classList.remove("erro");
  if (!carrinho.length) {
    msg.classList.add("erro");
    msg.textContent = "Adicione itens antes de finalizar.";
    return;
  }

  const payload = {
    forma_pagamento: document.getElementById("forma-pagamento").value,
    desconto: Math.max(0, Number(document.getElementById("desconto-input").value) || 0),
    itens: carrinho.map((i) => ({ produto_id: i.produto_id, quantidade: i.quantidade })),
  };

  const res = await fetch("/vendas", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();

  if (!res.ok) {
    msg.classList.add("erro");
    msg.textContent = data.detail || "Erro ao registrar venda.";
    return;
  }

  carrinho = [];
  document.getElementById("desconto-input").value = "0";
  renderCarrinho();
  await carregarProdutos();
  msg.textContent = `Venda #${data.id} concluída (${fmtBRL(data.total)}).`;
}

function renderEstoque() {
  const tbody = document.getElementById("tabela-estoque");
  tbody.innerHTML = produtos
    .map((p) => {
      const baixo = p.estoque_atual <= p.estoque_minimo;
      return `<tr><td>${p.sku}</td><td>${p.nome}</td><td>${p.categoria}</td><td>${fmtBRL(p.preco_venda)}</td><td class="${baixo ? "baixo-estoque" : ""}">${p.estoque_atual}</td><td><button class="btn-small" onclick="reporItem(${p.id})">+5 un</button></td></tr>`;
    })
    .join("");
}

async function reporItem(id) {
  await fetch(`/produtos/${id}/repor`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quantidade: 5 }),
  });
  await carregarProdutos();
}

async function cadastrarProduto(e) {
  e.preventDefault();
  const payload = {
    nome: document.getElementById("prod-nome").value.trim(),
    categoria: document.getElementById("prod-categoria").value.trim(),
    sku: document.getElementById("prod-sku").value.trim(),
    custo: Number(document.getElementById("prod-custo").value),
    preco_venda: Number(document.getElementById("prod-preco").value),
    estoque_atual: Number(document.getElementById("prod-estoque").value),
    estoque_minimo: 3,
  };

  const res = await fetch("/produtos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (res.ok) {
    e.target.reset();
    await carregarProdutos();
  }
}

async function carregarBalanco() {
  const [resBalanco, resVendas] = await Promise.all([
    fetch("/balanco/semanal"),
    fetch("/vendas"),
  ]);
  const balanco = await resBalanco.json();
  const vendas = await resVendas.json();

  document.getElementById("kpi-faturamento").textContent = fmtBRL(balanco.faturamento_total);
  document.getElementById("kpi-lucro").textContent = fmtBRL(balanco.lucro_estimado);
  document.getElementById("kpi-ticket").textContent = fmtBRL(balanco.ticket_medio);
  document.getElementById("kpi-contagem").textContent =
    `${balanco.total_vendas} / ${balanco.itens_vendidos}`;

  const dias = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
  const maxVal = Math.max(...balanco.por_dia, 1);
  document.getElementById("grafico-dias").innerHTML = dias
    .map((d, idx) => {
      const val = balanco.por_dia[idx] || 0;
      const pct = Math.max(4, Math.round((val / maxVal) * 100));
      return `<div class="barra-col" title="${d}: ${fmtBRL(val)}"><div class="barra-fill" style="height: ${pct}%"></div><span>${d}</span></div>`;
    })
    .join("");

  document.getElementById("lista-pagamentos").innerHTML = Object.entries(
    balanco.por_forma_pagamento || {}
  )
    .map(
      ([forma, valor]) =>
        `<div class="linha"><span>${forma}</span><strong>${fmtBRL(valor)}</strong></div>`
    )
    .join("");

  document.getElementById("tabela-vendas").innerHTML = vendas
    .map((v) => {
      const resumoItens = v.itens
        .map((i) => `${i.quantidade}x ${i.nome_produto}`)
        .join(", ");
      const dataFmt = new Date(v.data_hora).toLocaleString("pt-BR");
      return `<tr><td>#${v.id}</td><td>${dataFmt}</td><td>${v.forma_pagamento}</td><td>${resumoItens}</td><td>${fmtBRL(v.total)}</td></tr>`;
    })
    .join("");
}

document.querySelectorAll(".menu-btn").forEach((btn) => {
  btn.addEventListener("click", () => trocarAba(btn.dataset.tab));
});
document.getElementById("busca-produto").addEventListener("input", renderCatalogo);
document.getElementById("desconto-input").addEventListener("input", atualizarTotais);
document.getElementById("btn-finalizar-venda").addEventListener("click", finalizarVenda);
document.getElementById("form-produto").addEventListener("submit", cadastrarProduto);

carregarProdutos();
renderCarrinho();

// Interacao constante com o banco: a cada 15 segundos a tela busca
// os dados mais recentes (estoque, produtos e, se estiver aberta, o
// balanco), sem apagar o carrinho de quem esta vendendo. Assim, uma
// venda feita em outro aparelho aparece aqui sozinha.
setInterval(async () => {
  if (document.visibilityState !== "visible") return;
  try {
    await carregarProdutos();
    if (document.getElementById("tab-balanco").classList.contains("active")) {
      await carregarBalanco();
    }
  } catch (e) {
    // Sem conexao no momento: mantem os dados atuais e tenta no proximo ciclo.
  }
}, 15000);
