// Service worker do HOMA Prime: guarda a tela do sistema no aparelho
// para abrir mesmo sem internet. Dados (produtos/vendas) nao passam
// por aqui: ficam no localStorage, gerenciados pelo app.js.
const CACHE = "homa-prime-v1";
const ARQUIVOS = ["/", "/style.css", "/app.js", "/manifest.webmanifest"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARQUIVOS)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((chaves) =>
        Promise.all(chaves.filter((c) => c !== CACHE).map((c) => caches.delete(c)))
      )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // API e login: sempre rede (sem cache), para nao servir dado velho.
  if (
    e.request.method !== "GET" ||
    url.pathname.startsWith("/produtos") ||
    url.pathname.startsWith("/vendas") ||
    url.pathname.startsWith("/balanco") ||
    url.pathname.startsWith("/auth")
  ) {
    return;
  }
  // Tela do sistema: tenta rede (versao nova) e cai para o cache offline.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copia = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copia));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
