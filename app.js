let produtos = [];
let carrinho = [];

// ---- Modo offline -------------------------------------------------------
// Produtos ficam guardados no aparelho e vendas sem internet entram numa
// fila local; quando a conexao volta, a fila e enviada sozinha (o backend
// usa client_id para nunca duplicar uma venda).
const CHAVE_PRODUTOS_CACHE = "homa-prime-produtos";
const CHAVE_FILA_VENDAS = "homa-prime-fila-vendas";
let sincronizando = false;

function filaVendas() {
  try {
    return JSON.parse(localStorage.getItem(CHAVE_FILA_VENDAS) || "[]");
  } catch (e) {
    return [];
  }
}

function salvarFilaVendas(fila) {
  localStorage.setItem(CHAVE_FILA_VENDAS, JSON.stringify(fila));
  atualizarStatusConexao();
}

function atualizarStatusConexao() {
  const el = document.getElementById("status-api");
  if (!el) return;
  const pendentes = filaVendas().length;
  if (!navigator.onLine) {
    el.textContent = pendentes
      ? `Offline • ${pendentes} venda(s) aguardando`
      : "Offline";
  } else if (pendentes) {
    el.textContent = `Sincronizando ${pendentes} venda(s)...`;
  } else {
    el.textContent = "Conectado";
  }
}

async function sincronizarVendasOffline() {
  if (sincronizando || !navigator.onLine) return;
  let fila = filaVendas();
  if (!fila.length) {
    atualizarStatusConexao();
    return;
  }
  sincronizando = true;
  atualizarStatusConexao();
  try {
    while (fila.length) {
      const res = await apiFetch("/vendas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fila[0]),
      });
      if (!res.ok) break; // tenta de novo no proximo ciclo
      fila = fila.slice(1);
      salvarFilaVendas(fila);
    }
    if (!fila.length) {
      await carregarProdutos();
      somSucesso();
    }
  } catch (e) {
    // Continua offline: a fila fica guardada para a proxima tentativa.
  } finally {
    sincronizando = false;
    atualizarStatusConexao();
  }
}

window.addEventListener("online", () => {
  atualizarStatusConexao();
  sincronizarVendasOffline();
});
window.addEventListener("offline", atualizarStatusConexao);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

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
  try {
    const res = await apiFetch("/produtos");
    if (!res.ok) return; // 401 ja volta para a tela de login no apiFetch
    produtos = await res.json();
    localStorage.setItem(CHAVE_PRODUTOS_CACHE, JSON.stringify(produtos));
  } catch (e) {
    // Sem internet: usa os produtos guardados no aparelho.
    try {
      produtos = JSON.parse(localStorage.getItem(CHAVE_PRODUTOS_CACHE) || "[]");
    } catch (erro) {
      produtos = [];
    }
  }
  renderCatalogo();
  renderEstoque();
  atualizarStatusConexao();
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

  const subtotal = carrinho.reduce((acc, i) => acc + i.preco_venda * i.quantidade, 0);
  const payload = {
    forma_pagamento: document.getElementById("forma-pagamento").value,
    desconto: descontoEmReais(subtotal),
    itens: carrinho.map((i) => ({ produto_id: i.produto_id, quantidade: i.quantidade })),
    client_id:
      (crypto.randomUUID && crypto.randomUUID()) ||
      `venda-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    data_hora: new Date().toISOString(),
  };
  const totalLocal = Math.max(0, subtotal - payload.desconto);

  let data = null;
  try {
    const res = await apiFetch("/vendas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    data = await res.json().catch(() => ({}));
    if (!res.ok) {
      somErro();
      msg.classList.add("erro");
      msg.textContent = data.detail || "Erro ao registrar venda.";
      return;
    }
  } catch (e) {
    // Sem internet: guarda a venda no aparelho e baixa o estoque local.
    const fila = filaVendas();
    fila.push(payload);
    salvarFilaVendas(fila);
    for (const item of payload.itens) {
      const prod = produtos.find((p) => p.id === item.produto_id);
      if (prod) prod.estoque_atual -= item.quantidade;
    }
    localStorage.setItem(CHAVE_PRODUTOS_CACHE, JSON.stringify(produtos));
    somVenda();
    carrinho = [];
    document.getElementById("desconto-input").value = "0";
    renderCarrinho();
    renderCatalogo();
    renderEstoque();
    msg.textContent = `Venda offline registrada (${fmtBRL(totalLocal)}). Será enviada quando a internet voltar.`;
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
      return `<tr><td>${p.sku}</td><td>${p.nome}</td><td>${p.categoria}</td><td>${fmtBRL(p.preco_venda)}</td><td class="${baixo ? "baixo-estoque" : ""}">${p.estoque_atual}</td><td><button class="btn-small" onclick="reporItem(${p.id})">+5 un</button> <button class="btn-small" onclick="editarProduto(${p.id})">Editar</button> <button class="btn-small btn-excluir" onclick="excluirProduto(${p.id})">Excluir</button></td></tr>`;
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

let produtoEditandoId = null;

function editarProduto(id) {
  const p = produtos.find((x) => x.id === id);
  if (!p) return;
  produtoEditandoId = id;
  document.getElementById("prod-nome").value = p.nome;
  document.getElementById("prod-categoria").value = p.categoria;
  document.getElementById("prod-sku").value = p.sku;
  document.getElementById("prod-custo").value = p.custo;
  document.getElementById("prod-preco").value = p.preco_venda;
  document.getElementById("prod-estoque").value = p.estoque_atual;
  document.getElementById("form-produto-titulo").textContent = `Editando: ${p.nome}`;
  document.getElementById("btn-salvar-produto").textContent = "Salvar alterações";
  document.getElementById("btn-cancelar-edicao").hidden = false;
  document.getElementById("form-produto").scrollIntoView({ behavior: "smooth" });
}

function cancelarEdicao() {
  produtoEditandoId = null;
  document.getElementById("form-produto").reset();
  document.getElementById("form-produto-titulo").textContent = "Cadastrar Novo Produto";
  document.getElementById("btn-salvar-produto").textContent = "Salvar Produto";
  document.getElementById("btn-cancelar-edicao").hidden = true;
}

async function apagarTodosProdutos() {
  if (!produtos.length) {
    alert("Não há produtos cadastrados.");
    return;
  }
  if (
    !confirm(
      `Apagar TODOS os ${produtos.length} produtos do sistema para começar do zero? Essa ação não tem volta.`
    )
  )
    return;
  if (!confirm("Tem certeza mesmo? Todos os produtos serão apagados.")) return;
  const res = await apiFetch("/produtos", { method: "DELETE" });
  if (!res.ok) {
    somErro();
    alert("Não foi possível apagar os produtos.");
    return;
  }
  somSucesso();
  carrinho = [];
  cancelarEdicao();
  renderCarrinho();
  await carregarProdutos();
  alert("Todos os produtos foram apagados. Agora é só cadastrar do zero.");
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

  const editando = produtoEditandoId !== null;
  const res = await apiFetch(editando ? `/produtos/${produtoEditandoId}` : "/produtos", {
    method: editando ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (res.ok) {
    somSucesso();
    cancelarEdicao();
    await carregarProdutos();
  } else {
    somErro();
    const erro = await res.json().catch(() => ({}));
    alert(erro.detail || "Não foi possível salvar o produto.");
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
document.getElementById("btn-cancelar-edicao").addEventListener("click", cancelarEdicao);
document.getElementById("btn-apagar-todos").addEventListener("click", apagarTodosProdutos);
document.getElementById("form-login").addEventListener("submit", fazerLogin);
document.getElementById("btn-sair").addEventListener("click", fazerLogout);
document.getElementById("btn-balanco-pdf").addEventListener("click", () => baixarBalancoDia("pdf"));
document.getElementById("btn-balanco-jpeg").addEventListener("click", () => baixarBalancoDia("jpeg"));

async function iniciar() {
  renderCarrinho();
  try {
    const res = await fetch("/auth/config");
    authConfig = await res.json();
    localStorage.setItem("homa-prime-auth-config", JSON.stringify(authConfig));
  } catch (e) {
    // Offline: usa a configuracao guardada da ultima vez.
    try {
      authConfig = JSON.parse(localStorage.getItem("homa-prime-auth-config") || "null");
    } catch (erro) {
      authConfig = null;
    }
  }
  atualizarTopbarLogin();
  atualizarStatusConexao();
  // Offline com sessao ja feita neste aparelho: entra direto no caixa.
  const offlineComSessao = !navigator.onLine && sessao && sessao.access_token;
  if (supabaseAtivo() && !offlineComSessao && !(await garantirSessao())) {
    mostrarLogin();
    return;
  }
  esconderLogin();
  await carregarProdutos();
  sincronizarVendasOffline();
}

// ---- Balanco do dia em PDF / JPEG (gerado no navegador) ----
async function baixarBalancoDia(formato) {
  const res = await apiFetch("/balanco/diario");
  if (!res.ok) {
    somErro();
    alert("Não foi possível gerar o balanço do dia.");
    return;
  }
  const b = await res.json();
  const canvas = desenharBalancoDia(b);
  const nome = `balanco-${b.data.replaceAll("/", "-")}`;
  if (formato === "jpeg") {
    canvas.toBlob((blob) => baixarArquivo(blob, `${nome}.jpg`), "image/jpeg", 0.92);
  } else {
    canvas.toBlob(
      async (blob) => {
        const jpeg = new Uint8Array(await blob.arrayBuffer());
        baixarArquivo(gerarPdfComJpeg(jpeg, canvas.width, canvas.height), `${nome}.pdf`);
      },
      "image/jpeg",
      0.92
    );
  }
  somSucesso();
}

function baixarArquivo(blob, nome) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function desenharBalancoDia(b) {
  const largura = 900;
  const linhasVendas = b.vendas.reduce((acc, v) => acc + 1 + v.itens.length, 0);
  const altura = 560 + Math.max(linhasVendas, 1) * 34 + 120;
  const canvas = document.createElement("canvas");
  canvas.width = largura;
  canvas.height = altura;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#121212";
  ctx.fillRect(0, 0, largura, altura);
  ctx.strokeStyle = "#d4af37";
  ctx.lineWidth = 4;
  ctx.strokeRect(14, 14, largura - 28, altura - 28);

  let y = 84;
  const texto = (t, x, fonte, cor, alinhamento = "left") => {
    ctx.font = fonte;
    ctx.fillStyle = cor;
    ctx.textAlign = alinhamento;
    ctx.fillText(t, x, y);
  };
  texto("HOMA Prime", largura / 2, "bold 52px Arial", "#f0d98c", "center");
  y += 46;
  texto(`Balanço do Dia — ${b.data}`, largura / 2, "bold 34px Arial", "#ffffff", "center");
  y += 64;

  const resumo = [
    ["Faturamento do dia", fmtBRL(b.faturamento_total)],
    ["Lucro estimado", fmtBRL(b.lucro_estimado)],
    ["Vendas / itens vendidos", `${b.total_vendas} / ${b.itens_vendidos}`],
    ["Ticket médio", fmtBRL(b.ticket_medio)],
    ["Descontos dados", fmtBRL(b.descontos_total)],
  ];
  for (const [rotulo, valor] of resumo) {
    texto(rotulo, 70, "28px Arial", "#cccccc");
    texto(valor, largura - 70, "bold 30px Arial", "#f0d98c", "right");
    y += 44;
  }
  y += 10;
  texto("Por forma de pagamento", 70, "bold 30px Arial", "#ffffff");
  y += 42;
  for (const [forma, valor] of Object.entries(b.por_forma_pagamento)) {
    texto(forma, 70, "26px Arial", "#cccccc");
    texto(fmtBRL(valor), largura - 70, "26px Arial", "#ffffff", "right");
    y += 38;
  }
  y += 16;
  texto("Vendas do dia", 70, "bold 30px Arial", "#ffffff");
  y += 42;
  if (!b.vendas.length) {
    texto("Nenhuma venda registrada hoje.", 70, "26px Arial", "#cccccc");
    y += 38;
  }
  for (const v of b.vendas) {
    texto(
      `#${v.id} às ${v.hora} — ${v.forma_pagamento}`,
      70,
      "bold 26px Arial",
      "#f0d98c"
    );
    texto(fmtBRL(v.total), largura - 70, "bold 26px Arial", "#ffffff", "right");
    y += 34;
    for (const i of v.itens) {
      texto(
        `   ${i.quantidade}x ${i.nome}`,
        70,
        "24px Arial",
        "#bbbbbb"
      );
      texto(fmtBRL(i.preco_unitario * i.quantidade), largura - 70, "24px Arial", "#bbbbbb", "right");
      y += 34;
    }
  }
  y += 26;
  texto(
    "Desenvolvido por MVLSYSTEM — Engenheiro de Software Maviael Ananias",
    largura / 2,
    "22px Arial",
    "#999999",
    "center"
  );
  return canvas;
}

// PDF simples de uma pagina com a imagem JPEG do balanco.
function gerarPdfComJpeg(jpeg, larguraPx, alturaPx) {
  const larguraPt = 595;
  const alturaPt = Math.round((alturaPx / larguraPx) * larguraPt);
  const partes = [];
  const offsets = [];
  let tamanho = 0;
  const add = (dados) => {
    const bytes = typeof dados === "string" ? new TextEncoder().encode(dados) : dados;
    partes.push(bytes);
    tamanho += bytes.length;
  };
  const objeto = (num, conteudo) => {
    offsets[num] = tamanho;
    add(`${num} 0 obj\n`);
    if (typeof conteudo === "function") conteudo();
    else add(conteudo);
    add("\nendobj\n");
  };
  add("%PDF-1.4\n");
  objeto(1, "<< /Type /Catalog /Pages 2 0 R >>");
  objeto(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  objeto(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${larguraPt} ${alturaPt}] /Resources << /XObject << /Img 4 0 R >> >> /Contents 5 0 R >>`
  );
  objeto(4, () => {
    add(
      `<< /Type /XObject /Subtype /Image /Width ${larguraPx} /Height ${alturaPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`
    );
    add(jpeg);
    add("\nendstream");
  });
  const conteudo = `q ${larguraPt} 0 0 ${alturaPt} 0 0 cm /Img Do Q`;
  objeto(5, `<< /Length ${conteudo.length} >>\nstream\n${conteudo}\nendstream`);
  const xref = tamanho;
  add(`xref\n0 6\n0000000000 65535 f \n`);
  for (let i = 1; i <= 5; i++) {
    add(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  add(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(partes, { type: "application/pdf" });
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
    await sincronizarVendasOffline();
    await carregarProdutos();
    if (document.getElementById("tab-balanco").classList.contains("active")) {
      await carregarBalanco();
    }
  } catch (e) {
    // Sem conexao no momento: mantem os dados atuais e tenta no proximo ciclo.
  }
}, 15000);
