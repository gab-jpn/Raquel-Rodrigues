// App da Raquel: sempre busca a versão nova na internet; sem internet, abre a última versão guardada.
const C = 'raquel-app-v52';
const SHELL = ['./', './index.html', './logo-rr.png', './logo-full.webp', './hero-nails.jpg?v=2', './instanails.png', './icon-192.png', './favicon.png', './badge-96.png', './supabase-2.120.0.js'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(C).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== location.origin) return; // Supabase, Apple, Mercado Pago: direto, sem guardar
  e.respondWith(
    fetch(r).then(res => {
      if (res.ok && res.type === 'basic') { const cp = res.clone(); caches.open(C).then(c => c.put(r, cp)); }
      return res;
    }).catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || (r.mode === 'navigate' ? caches.match('./index.html') : undefined)).then(m => m || Response.error()))
  );
});

// Lembrete do horário: mostra a notificação que chega do servidor
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Lembrete do seu horário', {
    body: d.body || 'Seu horário no estúdio está chegando.',
    icon: './icon-192.png', badge: './badge-96.png',
    tag: d.tag || 'lembrete', renotify: true,
    data: { url: d.url || './#agendamentos' }
  }));
});
// Tocar na notificação abre o app em "Meus agendamentos"
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './#agendamentos', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) if (w.url.startsWith(self.registration.scope)) { w.navigate(url).catch(() => {}); return w.focus(); }
    return self.clients.openWindow(url);
  }));
});
