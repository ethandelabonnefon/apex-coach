// Onde (ex-APEX) — Service Worker
// v7 : app recentrée sur le diabète (modules sport et nutrition retirés).
// La liste ci-dessous ne doit contenir QUE des pages qui existent :
// `cache.addAll` échoue en bloc si une seule adresse répond en erreur ou en
// redirection, et le service worker ne s'installe alors pas du tout.
// v8 : rappel de la lente (boutons Oui / Non sur la notification).
// v9 : nouveau nom et nouvelles icônes (Onde) ; purge l'ancien cache.
// Le préfixe `apex-coach-` est un nom technique, il ne change pas.
const CACHE_NAME = "apex-coach-v9";

const PRECACHE_URLS = [
  "/",
  "/diabete",
  "/diabete/historique",
  "/diabete/docteur",
  "/diabete/parametres",
  "/manifest.json",
];

// Install: precache shell
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  self.skipWaiting();
});

// Activate: clean old caches
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

// Fetch: network-first for pages/API, cache-first for static assets
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Skip non-GET requests
  if (event.request.method !== "GET") return;

  // Skip API routes — always network
  if (url.pathname.startsWith("/api/")) return;

  // Static assets (images, fonts, js, css): stale-while-revalidate
  if (
    url.pathname.match(/\.(?:js|css|woff2?|ttf|eot|ico|png|jpg|jpeg|gif|svg|webp)$/i) ||
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com"
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(event.request).then((cached) => {
          const fetched = fetch(event.request).then((response) => {
            if (response.ok) cache.put(event.request, response.clone());
            return response;
          });
          return cached || fetched;
        })
      )
    );
    return;
  }

  // Pages: network-first with cache fallback
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request).then((cached) => cached || caches.match("/")))
  );
});

// ─── Push notifications ──────────────────────────────────────────
// Reçoit les pushes envoyés par /api/cron/glucose-check (hypo/hyper alerts).
// Payload attendu : { type, title, body, value?, url? }

self.addEventListener("push", (event) => {
  if (!event.data) return;

  let payload;
  try {
    payload = event.data.json();
  } catch (_e) {
    payload = {
      title: "Onde",
      body: event.data.text(),
    };
  }

  const title = payload.title || "Onde";
  // Tag : si payload.tag fourni (ex: "split-<id>"), on l'utilise pour
  // permettre plusieurs notifs split simultanées. Sinon fallback au type.
  const notifTag = payload.tag || payload.type || "apex-alert";
  // Un rappel qui ordonne une injection doit rester à l'écran jusqu'à ce
  // qu'Ethan y touche — il est fait pour être reçu poche fermée.
  const isLente = payload.type === "lente";
  const isUrgent =
    payload.type === "hypo" ||
    payload.type === "hypo-soon" ||
    payload.type === "split" ||
    payload.type === "post-session" ||
    isLente;
  const options = {
    body: payload.body || "",
    icon: "/icons/onde-icon-192.png",
    badge: "/icons/onde-icon-192.png",
    tag: notifTag,
    // Les alertes hypo/hyper et les rappels de dose sont urgents → renotify
    renotify: isUrgent || payload.type === "hyper" || payload.type === "hyper-soon",
    requireInteraction: isUrgent,
    vibrate:
      payload.type === "hypo" || payload.type === "hypo-soon"
        ? [200, 100, 200, 100, 400]
        : [200, 100, 200],
    data: {
      url: payload.url || "/diabete",
      type: payload.type,
      value: payload.value,
      date: payload.date,
    },
  };
  // Rappel de la lente : boutons Oui / Non là où le système les affiche
  // (Android, ordinateur). iOS ne les montre pas : le tap ouvre alors la
  // carte de réponse dans l'app (url ?lente=<date>).
  if (isLente && payload.date) {
    options.actions = [
      { action: "lente-yes", title: "Oui" },
      { action: "lente-no", title: "Non" },
    ];
  }

  event.waitUntil(self.registration.showNotification(title, options));
});

// Au tap sur la notif : on focus (ou ouvre) la page indiquée.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};

  // Réponse directe depuis la notification (boutons Oui / Non).
  if (data.type === "lente" && data.date && (event.action === "lente-yes" || event.action === "lente-no")) {
    const answer = event.action === "lente-yes" ? "yes" : "no";
    event.waitUntil(
      fetch("/api/lente", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: data.date, answer, via: "notification" }),
      })
        .then((res) => {
          if (!res.ok) throw new Error("http " + res.status);
        })
        .catch(() =>
          // Réseau absent : on ouvre la carte pour répondre dans l'app.
          self.clients.openWindow ? self.clients.openWindow(data.url || "/diabete") : undefined,
        ),
    );
    return;
  }

  const targetUrl = data.url || "/diabete";

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientList) => {
        // Si une fenêtre Onde est déjà ouverte → la focus + navigue
        for (const client of clientList) {
          const url = new URL(client.url);
          const sameOrigin = url.origin === self.location.origin;
          if (sameOrigin && "focus" in client) {
            if ("navigate" in client && url.pathname !== targetUrl) {
              return client.navigate(targetUrl).then(() => client.focus());
            }
            return client.focus();
          }
        }
        // Sinon on ouvre un nouvel onglet / la PWA
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      }),
  );
});
