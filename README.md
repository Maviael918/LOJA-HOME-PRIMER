# Loja HOMA Prime

Sistema de caixa (PDV), estoque e balanço semanal da Loja HOMA Prime.

## Tecnologias

- Python + FastAPI
- SQLAlchemy + SQLite
- HTML, CSS e JavaScript

## Como rodar

```bash
pip install -r requirements.txt
uvicorn main:app --reload
```

Depois abra http://127.0.0.1:8000 no navegador.

## Estrutura

- `main.py` — API e rotas do sistema
- `database.py` — banco de dados (produtos, vendas e itens de venda)
- `index.html` — interface
- `style.css` — estilos
- `app.js` — lógica da interface
- `requirements.txt` — dependências Python
