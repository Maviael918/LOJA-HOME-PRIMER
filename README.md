# Loja HOMA Prime

Sistema de caixa (PDV), estoque e balanço semanal da Loja HOMA Prime.

## Tecnologias

- Python + FastAPI
- SQLAlchemy + Supabase (Postgres)
- HTML, CSS e JavaScript

## Banco de dados (Supabase)

1. No Supabase, abra o **SQL Editor**, cole o conteúdo de `supabase/schema.sql` e clique em **Run**. Isso cria as tabelas `produtos`, `vendas` e `itens_venda` com os produtos iniciais.
2. No Supabase, clique em **Connect** (topo do projeto) e copie a **Connection string (URI)** na opção **Transaction pooler** (porta 6543).
3. Copie `.env.example` para `.env` e cole a connection string em `DATABASE_URL`, trocando a senha. O `.env` nunca vai para o GitHub.

Sem `DATABASE_URL`, o sistema usa SQLite local, o que serve para testar no computador.

## Como rodar

```bash
pip install -r requirements.txt
uvicorn main:app --reload
```

Depois abra http://127.0.0.1:8000 no navegador.

## Colocar online

O projeto ja vem preparado para deploy:

- **Vercel**: importe o repositorio e cadastre as variaveis `DATABASE_URL`, `APP_USER` e `APP_PASSWORD` no painel do projeto. A configuracao esta em `vercel.json` + `api/index.py`.
- **Render**: crie um Blueprint a partir do repositorio (`render.yaml`) e preencha `DATABASE_URL` e `APP_PASSWORD` quando ele pedir.

Em producao, `APP_PASSWORD` e obrigatoria: sem ela, qualquer pessoa com o link acessa o caixa, o estoque e o balanco. Com ela, o navegador pede usuario (`APP_USER`, padrao `loja`) e senha.

## Estrutura

- `main.py` — API e rotas do sistema
- `database.py` — conexão com o banco (Supabase ou SQLite local)
- `supabase/schema.sql` — SQL para criar as tabelas no Supabase
- `index.html` — interface
- `style.css` — estilos
- `app.js` — lógica da interface
- `requirements.txt` — dependências Python
