/// <reference lib="webworker" />

import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkOnly, StaleWhileRevalidate } from 'workbox-strategies';

declare const self: ServiceWorkerGlobalScope;

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST || []);

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

clientsClaim();

// Never cache authenticated or private API traffic
registerRoute(
  ({ url }) => url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/'),
  new NetworkOnly(),
);

// Cache local product/business imagery & fonts cleanly
registerRoute(
  ({ url, request }) =>
    request.destination === 'image' && url.origin === self.location.origin,
  new StaleWhileRevalidate({ cacheName: 'nitosi-local-images-v1' }),
);

registerRoute(
  ({ url }) =>
    url.origin === 'https://fonts.googleapis.com' ||
    url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({ cacheName: 'nitosi-fonts-v1' }),
);

// Web Push background notifications for authenticated business dashboards
self.addEventListener('push', (event) => {
  let payload: {
    title?: string;
    body?: string;
    url?: string;
    orderId?: string;
    orderNumber?: string;
    tag?: string;
  } = {};

  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const title = payload.title || 'New Order Alert - Nítòsí';
  const body = payload.body || 'Open your Nítòsí Business Portal to inspect and fulfil this order.';
  const targetUrl = payload.url || '/?view=merchant';

  const notificationOptions: NotificationOptions & { renotify?: boolean } = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: payload.tag || `nitosi-alert-${payload.orderId || 'general'}`,
    renotify: true,
    requireInteraction: true,
    data: {
      url: targetUrl,
      orderId: payload.orderId || null,
      orderNumber: payload.orderNumber || null,
    },
  };

  event.waitUntil(self.registration.showNotification(title, notificationOptions));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification.data || {}) as { url?: string; orderId?: string };
  const targetUrl = data.url || '/?view=merchant';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          await client.focus();
          client.postMessage({
            type: 'NITOSI_OPEN_MERCHANT_ORDER',
            orderId: data.orderId || null,
            url: targetUrl,
          });
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    }),
  );
});
