import os
from datetime import datetime
from urllib.parse import urlparse, urlunparse

from dotenv import load_dotenv
from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, String, create_engine
from sqlalchemy.orm import declarative_base, relationship, sessionmaker

load_dotenv()

# Sem DATABASE_URL, usa SQLite local (bom para testar no computador).
# Com DATABASE_URL apontando para o Supabase, usa o Postgres de la.
DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./homa_prime.db")

if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql+psycopg://", 1)
elif DATABASE_URL.startswith("postgresql://"):
    DATABASE_URL = DATABASE_URL.replace("postgresql://", "postgresql+psycopg://", 1)

# O pooler do Supabase exige o usuario no formato postgres.<ref-do-projeto>.
# Se a DATABASE_URL veio so com "postgres", completamos com o ref tirado
# da SUPABASE_URL (https://<ref>.supabase.co).
if "pooler.supabase.com" in DATABASE_URL:
    _partes = urlparse(DATABASE_URL)
    _supabase_url = os.getenv("SUPABASE_URL", "")
    _ref = urlparse(_supabase_url).hostname.split(".")[0] if _supabase_url else ""
    if _partes.username == "postgres" and _ref:
        _netloc = _partes.netloc.replace("postgres:", f"postgres.{_ref}:", 1)
        DATABASE_URL = urlunparse(_partes._replace(netloc=_netloc))

if DATABASE_URL.startswith("sqlite"):
    engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
else:
    # prepare_threshold=None: necessario para o pooler do Supabase (porta 6543)
    engine = create_engine(
        DATABASE_URL,
        connect_args={"prepare_threshold": None},
        pool_pre_ping=True,
    )

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


class Produto(Base):
    __tablename__ = "produtos"

    id = Column(Integer, primary_key=True, index=True)
    nome = Column(String, nullable=False)
    categoria = Column(String, nullable=False)
    sku = Column(String, unique=True, index=True, nullable=False)
    custo = Column(Float, nullable=False)
    preco_venda = Column(Float, nullable=False)
    estoque_atual = Column(Integer, default=0, nullable=False)
    estoque_minimo = Column(Integer, default=3, nullable=False)


class Venda(Base):
    __tablename__ = "vendas"

    id = Column(Integer, primary_key=True, index=True)
    data_hora = Column(DateTime, default=datetime.now, nullable=False)
    forma_pagamento = Column(String, nullable=False)
    subtotal = Column(Float, nullable=False)
    desconto = Column(Float, default=0.0, nullable=False)
    total = Column(Float, nullable=False)
    # Identificador gerado no aparelho para vendas offline: evita duplicar
    # a venda se a sincronizacao tentar enviar de novo.
    client_id = Column(String, unique=True, index=True, nullable=True)
    itens = relationship("ItemVenda", back_populates="venda", cascade="all, delete-orphan")


class ItemVenda(Base):
    __tablename__ = "itens_venda"

    id = Column(Integer, primary_key=True, index=True)
    venda_id = Column(Integer, ForeignKey("vendas.id"), nullable=False)
    produto_id = Column(Integer, ForeignKey("produtos.id"), nullable=False)
    quantidade = Column(Integer, nullable=False)
    preco_unitario = Column(Float, nullable=False)
    venda = relationship("Venda", back_populates="itens")
