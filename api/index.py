import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from main import app as _app  # noqa: E402

_PREFIXO = "/api/index.py"


async def app(scope, receive, send):
    # A Vercel reescreve /produtos para /api/index.py/produtos;
    # restauramos o caminho original para as rotas do FastAPI.
    if scope.get("type") == "http" and scope.get("path", "").startswith(_PREFIXO):
        scope = dict(scope)
        caminho = scope["path"][len(_PREFIXO):] or "/"
        scope["path"] = caminho
        scope["raw_path"] = caminho.encode()
    await _app(scope, receive, send)
