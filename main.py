import base64
import os
import secrets
from datetime import datetime, timedelta
from pathlib import Path
from typing import List

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import Base, ItemVenda, Produto, SessionLocal, Venda, engine, get_db

BASE_DIR = Path(__file__).resolve().parent

Base.metadata.create_all(bind=engine)

app = FastAPI(title="HOMA Prime - Sistema de Caixa, Estoque e Balanço")

# Login simples para uso online: defina APP_PASSWORD no ambiente
# (e opcionalmente APP_USER). Sem APP_PASSWORD, nao pede login,
# o que facilita testar no computador.
APP_USER = os.getenv("APP_USER", "loja")
APP_PASSWORD = os.getenv("APP_PASSWORD", "")


@app.middleware("http")
async def exigir_login(request: Request, call_next):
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


@app.on_event("startup")
def on_startup():
    db = SessionLocal()
    try:
        seed_produtos_iniciais(db)
    finally:
        db.close()


@app.get("/")
def servir_interface():
    return FileResponse(BASE_DIR / "index.html")


@app.get("/style.css")
def servir_css():
    return FileResponse(BASE_DIR / "style.css")


@app.get("/app.js")
def servir_js():
    return FileResponse(BASE_DIR / "app.js")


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

    subtotal = 0.0
    itens_criados = []

    for item in dados.itens:
        if item.quantidade <= 0:
            raise HTTPException(status_code=400, detail="Quantidade inválida.")
        produto = db.query(Produto).filter(Produto.id == item.produto_id).first()
        if not produto:
            raise HTTPException(status_code=404, detail=f"Produto {item.produto_id} não encontrado.")
        if produto.estoque_atual < item.quantidade:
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
        itens=itens_criados,
    )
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
