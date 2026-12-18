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

## Login (Supabase Auth)

O login das pessoas e feito pelo **Supabase Authentication** (e-mail + senha),
para poder adicionar novos usuarios sem mexer no codigo:

1. No Supabase, va em **Authentication > Users > Add user** e crie cada
   usuario com e-mail e senha (marque para confirmar o e-mail automaticamente,
   se a opcao aparecer). Para ninguem se cadastrar sozinho, deixe o cadastro
   publico desativado em **Authentication > Sign In / Providers** (desative
   "Allow new users to sign up"), se estiver disponivel no seu plano.
2. No Supabase, em **Settings > API**, copie a **Project URL** e a chave
   **anon/publishable**.
3. Cadastre no ambiente (Vercel/Render ou `.env` local):
   - `SUPABASE_URL` = a Project URL (ex.: `https://SEU-PROJETO.supabase.co`)
   - `SUPABASE_ANON_KEY` = a chave anon/publishable (ela e publica; **nunca**
     use a `service_role` neste sistema)

Com as duas variaveis definidas, o sistema mostra a tela de login e a API so
responde para quem estiver logado (o backend valida o token no Supabase Auth).
O banco continua sendo acessado direto pelo backend via `DATABASE_URL`, e o
RLS das tabelas continua fechado, sem policies.

Sem `SUPABASE_URL`/`SUPABASE_ANON_KEY`, vale o login simples antigo
(`APP_USER`/`APP_PASSWORD`); sem `APP_PASSWORD`, nao pede login, o que serve
para testar no computador.

## Como rodar

```bash
pip install -r requirements.txt
uvicorn main:app --reload
```

Depois abra http://127.0.0.1:8000 no navegador.

## Colocar online

O projeto ja vem preparado para deploy:

- **Vercel**: importe o repositorio e cadastre as variaveis `DATABASE_URL`, `SUPABASE_URL` e `SUPABASE_ANON_KEY` no painel do projeto. A configuracao esta em `vercel.json` + `api/index.py`.
- **Render**: crie um Blueprint a partir do repositorio (`render.yaml`) e preencha `DATABASE_URL`, `SUPABASE_URL` e `SUPABASE_ANON_KEY` quando ele pedir.

Em producao, o login e obrigatorio: cadastre `SUPABASE_URL` e `SUPABASE_ANON_KEY` e crie os usuarios no Supabase (veja a secao Login acima). Sem login configurado, qualquer pessoa com o link acessa o caixa, o estoque e o balanco.

## Estrutura

- `main.py` — API e rotas do sistema
- `database.py` — conexão com o banco (Supabase ou SQLite local)
- `supabase/schema.sql` — SQL para criar as tabelas no Supabase
- `index.html` — interface
- `style.css` — estilos
- `app.js` — lógica da interface
- `requirements.txt` — dependências Python
