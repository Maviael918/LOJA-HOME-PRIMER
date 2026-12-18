let produtos = [];
let carrinho = [];

// ---- Login via Supabase Auth -------------------------------------------
// Se o backend tiver SUPABASE_URL/SUPABASE_ANON_KEY, /auth/config devolve
// os valores (publicos) e a tela de login aparece. Sem isso, o sistema
// funciona como antes, sem tela de login.
let authConfig = null;
const CHAVE_SESSAO = "homa-prime-sessao";
let sessao = null;
try {
  sessao = JSON.parse(localStorage.getItem(CHAVE_SESSAO) || "null");
} catch (e) {
  sessao = null;
}

const supabaseAtivo = () => Boolean(authConfig && authConfig.supabase_url);

function salvarSessao(dados) {
  sessao = {
    access_token: dados.access_token,
    refresh_token: dados.refresh_token,
    // expires_at em segundos (epoch); renova um pouco antes de vencer.
    expires_at: Math.floor(Date.now() / 1000) + (dados.expires_in || 3600),
    email: (dados.user && dados.user.email) || (sessao && sessao.email) || "",
  };
  localStorage.setItem(CHAVE_SESSAO, JSON.stringify(sessao));
  atualizarTopbarLogin();
}

function limparSessao() {
  sessao = null;
  localStorage.removeItem(CHAVE_SESSAO);
  atualizarTopbarLogin();
}

function sessaoValida() {
  return Boolean(
    sessao && sessao.access_token && sessao.expires_at > Date.now() / 1000 + 30
  );
}

function atualizarTopbarLogin() {
  const logado = supabaseAtivo() && sessao && sessao.access_token;
  document.getElementById("btn-sair").hidden = !logado;
  const elEmail = document.getElementById("usuario-logado");
  elEmail.hidden = !logado;
  elEmail.textContent = logado ? sessao.email || "" : "";
}

function mostrarLogin(mensagem) {
  document.getElementById("login-screen").hidden = false;
  if (mensagem) {
    document.getElementById("mensagem-login").textContent = mensagem;
  }
}

function esconderLogin() {
  document.getElementById("login-screen").hidden = true;
  document.getElementById("mensagem-login").textContent = "";
}

async function pedirToken(grantType, corpo) {
  const res = await fetch(
    `${authConfig.supabase_url}/auth/v1/token?grant_type=${grantType}`,
    {
      method: "POST",
      headers: {
        apikey: authConfig.supabase_anon_key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(corpo),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(
      data.error_description || data.msg || "E-mail ou senha inválidos."
    );
  }
  salvarSessao(data);
  return data;
}

async function renovarSessao() {
  if (!supabaseAtivo() || !sessao || !sessao.refresh_token) return false;
  try {
    await pedirToken("refresh_token", { refresh_token: sessao.refresh_token });
    return true;
  } catch (e) {
    limparSessao();
    return false;
  }
}

// Garante um access token valido, renovando se estiver perto de expirar.
async function garantirSessao() {
  if (!supabaseAtivo()) return true;
  if (sessaoValida()) return true;
  return renovarSessao();
}

// Fetch da API do sistema, ja com o Bearer token quando o login
// Supabase esta ativo. Se vier 401, tenta renovar a sessao uma vez
// e repete a chamada; se continuar 401, volta para a tela de login.
async function apiFetch(url, opcoes = {}, tentarRenovar = true) {
  const headers = { ...(opcoes.headers || {}) };
  if (supabaseAtivo()) {
    await garantirSessao();
    if (sessao && sessao.access_token) {
      headers["Authorization"] = `Bearer ${sessao.access_token}`;
    }
  }
  const res = await fetch(url, { ...opcoes, headers });
  if (res.status === 401 && supabaseAtivo()) {
    if (tentarRenovar && (await renovarSessao())) {
      return apiFetch(url, opcoes, false);
    }
    limparSessao();
    mostrarLogin("Sua sessão expirou. Entre novamente.");
  }
  return res;
}

async function fazerLogin(e) {
  e.preventDefault();
  const msg = document.getElementById("mensagem-login");
  const btn = document.getElementById("btn-login");
  msg.textContent = "";
  btn.disabled = true;
  try {
    await pedirToken("password", {
      email: document.getElementById("login-email").value.trim(),
      password: document.getElementById("login-senha").value,
    });
    document.getElementById("login-senha").value = "";
    esconderLogin();
    await carregarProdutos();
  } catch (erro) {
    msg.textContent = erro.message || "Não foi possível entrar.";
  } finally {
    btn.disabled = false;
  }
}

async function fazerLogout() {
  if (supabaseAtivo() && sessao && sessao.access_token) {
    try {
      await fetch(`${authConfig.supabase_url}/auth/v1/logout`, {
        method: "POST",
        headers: {
          apikey: authConfig.supabase_anon_key,
          Authorization: `Bearer ${sessao.access_token}`,
        },
      });
    } catch (e) {
      // Mesmo sem rede, limpa a sessao local.
    }
  }
  limparSessao();
  carrinho = [];
  produtos = [];
  renderCarrinho();
  renderCatalogo();
  renderEstoque();
  mostrarLogin();
}

const fmtBRL = (v) =>
  Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

// Sons de confirmacao gerados no proprio navegador (sem arquivo de audio).
let audioCtx = null;
function tocarNotas(notas) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const inicio = audioCtx.currentTime;
    notas.forEach(({ freq, tempo, duracao, tipo = "sine", volume = 0.18 }) => {
      const osc = audioCtx.createOscillator();
      const ganho = audioCtx.createGain();
      osc.type = tipo;
      osc.frequency.value = freq;
      ganho.gain.setValueAtTime(volume, inicio + tempo);
      ganho.gain.exponentialRampToValueAtTime(0.001, inicio + tempo + duracao);
      osc.connect(ganho).connect(audioCtx.destination);
      osc.start(inicio + tempo);
      osc.stop(inicio + tempo + duracao);
    });
  } catch (e) {
    // Sem audio disponivel: segue o fluxo normalmente.
  }
}

// Venda concluida: "cha-ching" de caixa registradora.
function somVenda() {
  tocarNotas([
    { freq: 1568, tempo: 0, duracao: 0.12, tipo: "square", volume: 0.08 },
    { freq: 2093, tempo: 0.09, duracao: 0.14, tipo: "square", volume: 0.08 },
    { freq: 2637, tempo: 0.18, duracao: 0.35, volume: 0.16 },
    { freq: 3136, tempo: 0.26, duracao: 0.45, volume: 0.12 },
  ]);
}

// Produto criado / acao concluida: ding de confirmacao.
function somSucesso() {
  tocarNotas([
    { freq: 1047, tempo: 0, duracao: 0.15 },
    { freq: 1568, tempo: 0.12, duracao: 0.3 },
  ]);
}

// Erro: bip grave de alerta.
function somErro() {
  tocarNotas([
    { freq: 220, tempo: 0, duracao: 0.18, tipo: "square", volume: 0.1 },
    { freq: 185, tempo: 0.16, duracao: 0.25, tipo: "square", volume: 0.1 },
  ]);
}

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
  const res = await apiFetch("/produtos");
  if (!res.ok) return; // 401 ja volta para a tela de login no apiFetch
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
  tocarNotas([{ freq: 1800, tempo: 0, duracao: 0.08, tipo: "square", volume: 0.06 }]);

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

function descontoEmReais(subtotal) {
  const valor = Math.max(0, Number(document.getElementById("desconto-input").value) || 0);
  const tipo = document.getElementById("desconto-tipo").value;
  const desconto = tipo === "porcentagem" ? (subtotal * Math.min(valor, 100)) / 100 : valor;
  return Math.min(desconto, subtotal);
}

function atualizarTotais() {
  const subtotal = carrinho.reduce((acc, i) => acc + i.preco_venda * i.quantidade, 0);
  const desconto = descontoEmReais(subtotal);
  const total = Math.max(0, subtotal - desconto);
  document.getElementById("subtotal-valor").textContent = fmtBRL(subtotal);
  document.getElementById("total-valor").textContent = fmtBRL(total);
  const linha = document.getElementById("desconto-aplicado-linha");
  linha.hidden = desconto <= 0;
  document.getElementById("desconto-aplicado-valor").textContent = `- ${fmtBRL(desconto)}`;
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
    desconto: descontoEmReais(
      carrinho.reduce((acc, i) => acc + i.preco_venda * i.quantidade, 0)
    ),
    itens: carrinho.map((i) => ({ produto_id: i.produto_id, quantidade: i.quantidade })),
  };

  const res = await apiFetch("/vendas", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();

  if (!res.ok) {
    somErro();
    msg.classList.add("erro");
    msg.textContent = data.detail || "Erro ao registrar venda.";
    return;
  }
  somVenda();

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
      return `<tr><td>${p.sku}</td><td>${p.nome}</td><td>${p.categoria}</td><td>${fmtBRL(p.preco_venda)}</td><td class="${baixo ? "baixo-estoque" : ""}">${p.estoque_atual}</td><td><button class="btn-small" onclick="reporItem(${p.id})">+5 un</button> <button class="btn-small btn-excluir" onclick="excluirProduto(${p.id})">Excluir</button></td></tr>`;
    })
    .join("");
}

async function reporItem(id) {
  await apiFetch(`/produtos/${id}/repor`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quantidade: 5 }),
  });
  await carregarProdutos();
}

async function excluirProduto(id) {
  const produto = produtos.find((p) => p.id === id);
  const nome = produto ? produto.nome : "este produto";
  if (!confirm(`Excluir "${nome}" do estoque? Essa ação não tem volta.`)) return;
  const res = await apiFetch(`/produtos/${id}`, { method: "DELETE" });
  if (!res.ok) {
    somErro();
    const erro = await res.json().catch(() => ({}));
    alert(erro.detail || "Não foi possível excluir o produto.");
    return;
  }
  somSucesso();
  carrinho = carrinho.filter((item) => item.produto_id !== id);
  renderCarrinho();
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

  const res = await apiFetch("/produtos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (res.ok) {
    somSucesso();
    e.target.reset();
    await carregarProdutos();
  } else {
    somErro();
    const erro = await res.json().catch(() => ({}));
    alert(erro.detail || "Não foi possível cadastrar o produto.");
  }
}

async function carregarBalanco() {
  const [resBalanco, resVendas] = await Promise.all([
    apiFetch("/balanco/semanal"),
    apiFetch("/vendas"),
  ]);
  if (!resBalanco.ok || !resVendas.ok) return;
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
document.getElementById("desconto-tipo").addEventListener("change", atualizarTotais);
document.getElementById("btn-finalizar-venda").addEventListener("click", finalizarVenda);
document.getElementById("form-produto").addEventListener("submit", cadastrarProduto);
document.getElementById("form-login").addEventListener("submit", fazerLogin);
document.getElementById("btn-sair").addEventListener("click", fazerLogout);

async function iniciar() {
  renderCarrinho();
  try {
    const res = await fetch("/auth/config");
    authConfig = await res.json();
  } catch (e) {
    authConfig = null;
  }
  atualizarTopbarLogin();
  if (supabaseAtivo() && !(await garantirSessao())) {
    mostrarLogin();
    return;
  }
  esconderLogin();
  await carregarProdutos();
}

iniciar();

// Interacao constante com o banco: a cada 15 segundos a tela busca
// os dados mais recentes (estoque, produtos e, se estiver aberta, o
// balanco), sem apagar o carrinho de quem esta vendendo. Assim, uma
// venda feita em outro aparelho aparece aqui sozinha.
setInterval(async () => {
  if (document.visibilityState !== "visible") return;
  if (!document.getElementById("login-screen").hidden) return;
  try {
    await carregarProdutos();
    if (document.getElementById("tab-balanco").classList.contains("active")) {
      await carregarBalanco();
    }
  } catch (e) {
    // Sem conexao no momento: mantem os dados atuais e tenta no proximo ciclo.
  }
}, 15000);
