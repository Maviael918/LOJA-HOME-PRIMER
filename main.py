import asyncio
import base64
import hashlib
import os
import secrets
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import List, Optional

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import Base, ItemVenda, Produto, SessionLocal, Venda, engine, get_db

BASE_DIR = Path(__file__).resolve().parent

try:
    Base.metadata.create_all(bind=engine)
    # Migracao leve: coluna client_id (vendas offline) em bancos antigos.
    from sqlalchemy import inspect, text

    _colunas = {c["name"] for c in inspect(engine).get_columns("vendas")}
    if "client_id" not in _colunas:
        with engine.begin() as _conn:
            _conn.execute(text("ALTER TABLE vendas ADD COLUMN client_id VARCHAR"))
            _conn.execute(
                text("CREATE UNIQUE INDEX IF NOT EXISTS ix_vendas_client_id ON vendas (client_id)")
            )
except Exception as exc:  # banco inacessivel nao deve derrubar a funcao inteira
    print(f"AVISO: falha ao conectar no banco na inicializacao: {type(exc).__name__}: {exc}")

app = FastAPI(title="HOMA Prime - Sistema de Caixa, Estoque e Balanço")

# Login das pessoas:
# 1) Supabase Auth (recomendado): defina SUPABASE_URL e SUPABASE_ANON_KEY.
#    Os usuarios sao criados no painel do Supabase, em
#    Authentication > Users (e-mail + senha). A anon key e publica;
#    NUNCA use a service_role aqui.
# 2) Sem SUPABASE_*, cai para o login simples antigo: APP_PASSWORD
#    (e opcionalmente APP_USER). Sem APP_PASSWORD, nao pede login,
#    o que facilita testar no computador.
APP_USER = os.getenv("APP_USER", "loja")
APP_PASSWORD = os.getenv("APP_PASSWORD", "")
SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_ANON_KEY = os.getenv("SUPABASE_ANON_KEY", "")
SUPABASE_AUTH_ATIVO = bool(SUPABASE_URL and SUPABASE_ANON_KEY)

# Rotas que nao exigem token quando o Supabase Auth esta ativo:
# a interface e os arquivos dela precisam carregar para a tela de
# login aparecer. Todo o resto (API) exige Bearer token valido.
ROTAS_PUBLICAS = {
    "/",
    "/style.css",
    "/app.js",
    "/sw.js",
    "/manifest.webmanifest",
    "/auth/config",
    "/favicon.ico",
}

# Cache simples de tokens ja validados (hash do token -> instante em
# que a validacao expira), para nao chamar o Supabase a cada request
# do polling de 15 segundos da tela.
_cache_tokens: dict = {}
_CACHE_TOKEN_SEGUNDOS = 60


def _validar_token_supabase(token: str) -> bool:
    """Confere o access token no Supabase Auth (GET /auth/v1/user)."""
    if not token:
        return False
    chave = hashlib.sha256(token.encode()).hexdigest()
    agora = time.time()
    if _cache_tokens.get(chave, 0) > agora:
        return True
    requisicao = urllib.request.Request(
        f"{SUPABASE_URL}/auth/v1/user",
        headers={
            "apikey": SUPABASE_ANON_KEY,
            "Authorization": f"Bearer {token}",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(requisicao, timeout=5) as resposta:
            if resposta.status != 200:
                return False
    except Exception:
        # Token invalido/expirado (HTTPError) ou Supabase inacessivel:
        # nos dois casos, nao autoriza.
        return False
    # Limpeza oportunista para o cache nao crescer sem limite.
    for k in [k for k, expira in _cache_tokens.items() if expira <= agora]:
        del _cache_tokens[k]
    _cache_tokens[chave] = agora + _CACHE_TOKEN_SEGUNDOS
    return True


@app.middleware("http")
async def exigir_login(request: Request, call_next):
    caminho = request.url.path

    # A configuracao publica do login e sempre acessivel.
    if caminho == "/auth/config":
        return await call_next(request)

    if SUPABASE_AUTH_ATIVO:
        if caminho in ROTAS_PUBLICAS:
            return await call_next(request)
        cabecalho = request.headers.get("authorization", "")
        token = cabecalho[7:].strip() if cabecalho.startswith("Bearer ") else ""
        # urllib e bloqueante: valida fora do event loop.
        if token and await asyncio.to_thread(_validar_token_supabase, token):
            return await call_next(request)
        return JSONResponse(
            status_code=401,
            content={"detail": "Login necessário."},
        )

    if not APP_PASSWORD:
        return await call_next(request)
    cabecalho = request.headers.get("authorization", "")
    autorizado = False
    if cabecalho.startswith("Basic "):
        try:
            usuario, _, senha = base64.b64decode(cabecalho[6:]).decode().partition(":")
            autorizado = secrets.compare_digest(usuario, APP_USER) and secrets.compare_digest(
                senha, APP_PASSWORD
            )
        except Exception:
            autorizado = False
    if not autorizado:
        return JSONResponse(
            status_code=401,
            content={"detail": "Login necessário."},
            headers={"WWW-Authenticate": 'Basic realm="Loja HOMA Prime"'},
        )
    return await call_next(request)


class RestaurarCaminhoOriginal:
    """A Vercel reescreve /produtos para /api/index.py/produtos.

    Este middleware (o mais externo) remove o prefixo antes do
    roteamento, para as rotas casarem com os caminhos originais.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        prefixo = "/api/index.py"
        if scope.get("type") == "http" and scope.get("path", "").startswith(prefixo):
            scope = dict(scope)
            caminho = scope["path"][len(prefixo):] or "/"
            scope["path"] = caminho
            scope["raw_path"] = caminho.encode()
        await self.app(scope, receive, send)


app.add_middleware(RestaurarCaminhoOriginal)


class ProdutoCreate(BaseModel):
    nome: str
    categoria: str
    sku: str
    custo: float
    preco_venda: float
    estoque_atual: int = 0
    estoque_minimo: int = 3


class ReposicaoInput(BaseModel):
    quantidade: int


class ItemVendaInput(BaseModel):
    produto_id: int
    quantidade: int


class VendaCreate(BaseModel):
    forma_pagamento: str
    desconto: float = 0.0
    itens: List[ItemVendaInput]
    # Preenchidos quando a venda foi feita offline e sincronizada depois.
    client_id: Optional[str] = None
    data_hora: Optional[datetime] = None


def seed_produtos_iniciais(db: Session):
    if db.query(Produto).count() > 0:
        return
    iniciais = [
        Produto(nome="Vestido Gold (P)", categoria="Vestidos", sku="HP-001", custo=140.0, preco_venda=250.0, estoque_atual=8, estoque_minimo=3),
        Produto(nome="Sapato Social (41)", categoria="Calçados", sku="HP-002", custo=260.0, preco_venda=450.0, estoque_atual=2, estoque_minimo=3),
        Produto(nome="Lenço Seda Luxo", categoria="Acessórios", sku="HP-003", custo=38.0, preco_venda=80.0, estoque_atual=12, estoque_minimo=4),
        Produto(nome="Blazer Prime Slim", categoria="Alfaiataria", sku="HP-004", custo=390.0, preco_venda=680.0, estoque_atual=5, estoque_minimo=2),
        Produto(nome="Camisa Social Premium", categoria="Camisas", sku="HP-005", custo=115.0, preco_venda=220.0, estoque_atual=10, estoque_minimo=3),
        Produto(nome="Cinto de Couro", categoria="Acessórios", sku="HP-006", custo=75.0, preco_venda=150.0, estoque_atual=1, estoque_minimo=3),
    ]
    db.add_all(iniciais)
    db.commit()


# Sem seed automatico: se o dono apagar todos os produtos para comecar
# do zero, o sistema nao recria os produtos de exemplo.


@app.get("/")
def servir_interface():
    return FileResponse(BASE_DIR / "index.html")


@app.get("/style.css")
def servir_css():
    return FileResponse(BASE_DIR / "style.css")


@app.get("/app.js")
def servir_js():
    return FileResponse(BASE_DIR / "app.js")


@app.get("/sw.js")
def servir_sw():
    return FileResponse(BASE_DIR / "sw.js", media_type="application/javascript")


@app.get("/manifest.webmanifest")
def servir_manifest():
    return FileResponse(
        BASE_DIR / "manifest.webmanifest", media_type="application/manifest+json"
    )


@app.get("/auth/config")
def auth_config():
    """Configuracao publica do login para o front-end.

    A URL do projeto e a anon key sao publicas (a seguranca vem do
    login no Supabase Auth e do RLS fechado). Sem SUPABASE_* no
    ambiente, retorna nulls e o front nao mostra tela de login.
    """
    if not SUPABASE_AUTH_ATIVO:
        return {"supabase_url": None, "supabase_anon_key": None}
    return {"supabase_url": SUPABASE_URL, "supabase_anon_key": SUPABASE_ANON_KEY}


@app.get("/produtos")
def listar_produtos(db: Session = Depends(get_db)):
    return db.query(Produto).order_by(Produto.id.asc()).all()


@app.post("/produtos")
def criar_produto(dados: ProdutoCreate, db: Session = Depends(get_db)):
    if db.query(Produto).filter(Produto.sku == dados.sku).first():
        raise HTTPException(status_code=400, detail="SKU já cadastrado.")
    novo = Produto(**dados.model_dump())
    db.add(novo)
    db.commit()
    db.refresh(novo)
    return novo


@app.post("/produtos/{produto_id}/repor")
def repor_estoque(produto_id: int, entrada: ReposicaoInput, db: Session = Depends(get_db)):
    produto = db.query(Produto).filter(Produto.id == produto_id).first()
    if not produto:
        raise HTTPException(status_code=404, detail="Produto não encontrado.")
    if entrada.quantidade <= 0:
        raise HTTPException(status_code=400, detail="Quantidade deve ser maior que zero.")
    produto.estoque_atual += entrada.quantidade
    db.commit()
    db.refresh(produto)
    return produto


@app.put("/produtos/{produto_id}")
def editar_produto(produto_id: int, dados: ProdutoCreate, db: Session = Depends(get_db)):
    produto = db.query(Produto).filter(Produto.id == produto_id).first()
    if not produto:
        raise HTTPException(status_code=404, detail="Produto não encontrado.")
    outro = (
        db.query(Produto)
        .filter(Produto.sku == dados.sku, Produto.id != produto_id)
        .first()
    )
    if outro:
        raise HTTPException(status_code=400, detail="SKU já cadastrado em outro produto.")
    for campo, valor in dados.model_dump().items():
        setattr(produto, campo, valor)
    db.commit()
    db.refresh(produto)
    return produto


@app.delete("/produtos")
def excluir_todos_produtos(db: Session = Depends(get_db)):
    # Comecar do zero: apaga todos os produtos (e os itens de venda ligados
    # a eles). As vendas em si, com seus totais, continuam no balanco.
    db.query(ItemVenda).delete(synchronize_session=False)
    total = db.query(Produto).delete(synchronize_session=False)
    db.commit()
    return {"ok": True, "apagados": total}


@app.delete("/produtos/{produto_id}")
def excluir_produto(produto_id: int, db: Session = Depends(get_db)):
    produto = db.query(Produto).filter(Produto.id == produto_id).first()
    if not produto:
        raise HTTPException(status_code=404, detail="Produto não encontrado.")
    # O dono pode apagar qualquer produto, mesmo com vendas: os itens
    # ligados saem junto, mas a venda e seu total ficam no historico.
    db.query(ItemVenda).filter(ItemVenda.produto_id == produto_id).delete(
        synchronize_session=False
    )
    db.delete(produto)
    db.commit()
    return {"ok": True}


@app.get("/vendas")
def listar_vendas(db: Session = Depends(get_db)):
    vendas = db.query(Venda).order_by(Venda.id.desc()).all()
    produtos_map = {p.id: p.nome for p in db.query(Produto).all()}
    resultado = []
    for v in vendas:
        resultado.append({
            "id": v.id,
            "data_hora": v.data_hora.isoformat(),
            "forma_pagamento": v.forma_pagamento,
            "subtotal": round(v.subtotal, 2),
            "desconto": round(v.desconto, 2),
            "total": round(v.total, 2),
            "itens": [
                {
                    "produto_id": i.produto_id,
                    "nome_produto": produtos_map.get(i.produto_id, f"Item #{i.produto_id}"),
                    "quantidade": i.quantidade,
                    "preco_unitario": round(i.preco_unitario, 2),
                }
                for i in v.itens
            ],
        })
    return resultado


@app.post("/vendas")
def registrar_venda(dados: VendaCreate, db: Session = Depends(get_db)):
    if not dados.itens:
        raise HTTPException(status_code=400, detail="Adicione ao menos um item ao carrinho.")

    # Venda offline ja sincronizada antes: devolve a existente, sem duplicar.
    if dados.client_id:
        existente = db.query(Venda).filter(Venda.client_id == dados.client_id).first()
        if existente:
            return {
                "id": existente.id,
                "total": round(existente.total, 2),
                "forma_pagamento": existente.forma_pagamento,
                "duplicada": True,
            }

    subtotal = 0.0
    itens_criados = []

    for item in dados.itens:
        if item.quantidade <= 0:
            raise HTTPException(status_code=400, detail="Quantidade inválida.")
        produto = db.query(Produto).filter(Produto.id == item.produto_id).first()
        if not produto:
            raise HTTPException(status_code=404, detail=f"Produto {item.produto_id} não encontrado.")
        # Venda offline ja aconteceu na loja: registra mesmo se o estoque
        # online nao alcancar (pode ficar negativo, sinal de repor).
        if not dados.client_id and produto.estoque_atual < item.quantidade:
            raise HTTPException(
                status_code=400,
                detail=f"Estoque insuficiente para {produto.nome} (disponível: {produto.estoque_atual}).",
            )
        produto.estoque_atual -= item.quantidade
        subtotal += produto.preco_venda * item.quantidade
        itens_criados.append(
            ItemVenda(
                produto_id=produto.id,
                quantidade=item.quantidade,
                preco_unitario=produto.preco_venda,
            )
        )

    total = max(0.0, subtotal - max(0.0, dados.desconto))
    venda = Venda(
        forma_pagamento=dados.forma_pagamento,
        subtotal=subtotal,
        desconto=max(0.0, dados.desconto),
        total=total,
        client_id=dados.client_id,
        itens=itens_criados,
    )
    if dados.data_hora:
        # Guarda em UTC (padrao do servidor), mesmo vindo do aparelho.
        dh = dados.data_hora
        if dh.tzinfo is not None:
            dh = dh.astimezone(timezone.utc).replace(tzinfo=None)
        venda.data_hora = dh
    db.add(venda)
    db.commit()
    db.refresh(venda)
    return {"id": venda.id, "total": round(venda.total, 2), "forma_pagamento": venda.forma_pagamento}


@app.get("/balanco/semanal")
def balanco_semanal(db: Session = Depends(get_db)):
    agora = datetime.now()
    inicio_semana = (agora - timedelta(days=agora.weekday())).replace(
        hour=0, minute=0, second=0, microsecond=0
    )

    vendas = db.query(Venda).filter(Venda.data_hora >= inicio_semana).all()
    produtos_custo = {p.id: p.custo for p in db.query(Produto).all()}

    faturamento_total = sum(v.total for v in vendas)
    total_vendas = len(vendas)
    itens_vendidos = sum(i.quantidade for v in vendas for i in v.itens)
    ticket_medio = (faturamento_total / total_vendas) if total_vendas > 0 else 0.0

    lucro_bruto_itens = 0.0
    por_pagamento = {"PIX": 0.0, "Crédito": 0.0, "Débito": 0.0, "Dinheiro": 0.0}
    por_dia = [0.0] * 7

    for v in vendas:
        por_pagamento[v.forma_pagamento] = round(por_pagamento.get(v.forma_pagamento, 0.0) + v.total, 2)
        dia_idx = v.data_hora.weekday()
        por_dia[dia_idx] = round(por_dia[dia_idx] + v.total, 2)
        for i in v.itens:
            custo_unit = produtos_custo.get(i.produto_id, 0.0)
            lucro_bruto_itens += (i.preco_unitario - custo_unit) * i.quantidade

    descontos_total = sum(v.desconto for v in vendas)
    lucro_estimado = lucro_bruto_itens - descontos_total

    return {
        "inicio_semana": inicio_semana.strftime("%d/%m/%Y"),
        "total_vendas": total_vendas,
        "itens_vendidos": itens_vendidos,
        "faturamento_total": round(faturamento_total, 2),
        "ticket_medio": round(ticket_medio, 2),
        "lucro_estimado": round(lucro_estimado, 2),
        "por_forma_pagamento": por_pagamento,
        "por_dia": por_dia,
    }


@app.get("/balanco/diario")
def balanco_diario(db: Session = Depends(get_db)):
    # Dia no fuso da loja (America/Recife, UTC-3). O servidor roda em UTC
    # e data_hora e gravado em UTC, entao convertemos os limites do dia.
    agora_recife = datetime.utcnow() - timedelta(hours=3)
    inicio_recife = agora_recife.replace(hour=0, minute=0, second=0, microsecond=0)
    inicio_utc = inicio_recife + timedelta(hours=3)
    fim_utc = inicio_utc + timedelta(days=1)

    vendas = (
        db.query(Venda)
        .filter(Venda.data_hora >= inicio_utc, Venda.data_hora < fim_utc)
        .order_by(Venda.data_hora)
        .all()
    )
    produtos = {p.id: p for p in db.query(Produto).all()}

    faturamento = sum(v.total for v in vendas)
    descontos = sum(v.desconto for v in vendas)
    itens_vendidos = sum(i.quantidade for v in vendas for i in v.itens)
    por_pagamento = {"PIX": 0.0, "Crédito": 0.0, "Débito": 0.0, "Dinheiro": 0.0}
    lucro_bruto = 0.0
    lista = []
    for v in vendas:
        por_pagamento[v.forma_pagamento] = round(
            por_pagamento.get(v.forma_pagamento, 0.0) + v.total, 2
        )
        itens = []
        for i in v.itens:
            prod = produtos.get(i.produto_id)
            custo = prod.custo if prod else 0.0
            lucro_bruto += (i.preco_unitario - custo) * i.quantidade
            itens.append(
                {
                    "nome": prod.nome if prod else f"Produto {i.produto_id}",
                    "quantidade": i.quantidade,
                    "preco_unitario": round(i.preco_unitario, 2),
                }
            )
        lista.append(
            {
                "id": v.id,
                "hora": (v.data_hora - timedelta(hours=3)).strftime("%H:%M"),
                "forma_pagamento": v.forma_pagamento,
                "desconto": round(v.desconto, 2),
                "total": round(v.total, 2),
                "itens": itens,
            }
        )

    return {
        "data": inicio_recife.strftime("%d/%m/%Y"),
        "total_vendas": len(vendas),
        "itens_vendidos": itens_vendidos,
        "faturamento_total": round(faturamento, 2),
        "descontos_total": round(descontos, 2),
        "ticket_medio": round(faturamento / len(vendas), 2) if vendas else 0.0,
        "lucro_estimado": round(lucro_bruto - descontos, 2),
        "por_forma_pagamento": por_pagamento,
        "vendas": lista,
    }
