// App da Raquel: sempre busca a versão nova na internet; sem internet, abre a última versão guardada.
const C = 'raquel-app-v64';
const SHELL = ['./', './index.html', './logo-rr.png', './logo-full.webp', './hero-nails.jpg?v=2', './instanails.png', './icon-192.png', './favicon.png', './badge-96.png', './supabase-2.120.0.js', './voz/novo.mp3', './voz/cancel.mp3', './voz/aviso.mp3', './voz/lembrete.mp3', './voz/rem5.mp3', './voz/rem10.mp3', './voz/rem15.mp3', './voz/rem60.mp3'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(C).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C && !k.startsWith('raquel-vosk')).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== location.origin) return; // Supabase, Apple, Mercado Pago: direto, sem guardar
  if (u.pathname.includes('/vosk/')) return; // reconhecedor de voz do iPad: a página guarda à parte (arquivo grande)
  e.respondWith(
    // A página principal vem sempre fresca da internet (nada de versão velha guardada pelo navegador)
    fetch(r.mode === 'navigate' ? new Request(r.url, { cache: 'no-store', credentials: 'same-origin' }) : r).then(res => {
      if (res.ok && res.type === 'basic') { const cp = res.clone(); caches.open(C).then(c => c.put(r, cp)); }
      return res;
    }).catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || (r.mode === 'navigate' ? caches.match('./index.html') : undefined)).then(m => m || Response.error()))
  );
});

// Lembrete do horário: mostra a notificação que chega do servidor
// Se o app estiver aberto na tela, ele também fala a mensagem em voz alta.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data && e.data.text() }; }
  const title = d.title || 'Lembrete do seu horário', body = d.body || 'Seu horário no estúdio está chegando.';
  const say = d.say || body;
  e.waitUntil(Promise.all([
    self.registration.showNotification(title, {
      body, icon: './icon-192.png', badge: './badge-96.png',
      tag: d.tag || 'lembrete', renotify: true,
      data: { url: d.url || './#agendamentos', say, voz: d.voice || '' }
    }),
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
      for (const w of ws) if (w.visibilityState === 'visible') w.postMessage({ type: 'say', text: body, title, voz: d.voice || '', say: d.say || '' });
    })
  ]));
});
// Tocar na notificação abre o app em "Meus agendamentos"
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const d = e.notification.data || {};
  const u = new URL(d.url || './#agendamentos', self.registration.scope);
  if (d.say) u.searchParams.set('ouvir', (e.notification.body || d.say).slice(0, 300));
  if (d.voz) u.searchParams.set('voz', d.voz);
  const url = u.href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) if (w.url.startsWith(self.registration.scope)) { w.navigate(url).catch(() => {}); return w.focus(); }
    return self.clients.openWindow(url);
  }));
});
