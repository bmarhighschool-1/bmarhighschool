// Dedicated push notification service worker (registered on push scope so Workbox PWA SW owns '/')
self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      try {
        payload = { body: event.data.text() };
      } catch {
        payload = {};
      }
    }
  }

  const notif = payload.notification || {};
  const data = payload.data || {};
  const title = payload.title || notif.title || data.title || 'স্কুল নোটিফিকেশন';
  const body = payload.body || notif.body || data.body || 'নতুন বার্তা এসেছে।';
  const rawUrl = payload.url || data.url || '/';
  const category = payload.category || data.category || '';
  const conversationId = payload.conversationId || data.conversationId || '';
  const announcementId = payload.announcementId || data.announcementId || '';
  const notificationId = payload.notificationId || data.notificationId || '';
  const icon = payload.icon || notif.icon || '/pwa-192x192.png';

  const deepUrl =
    rawUrl && rawUrl !== '/'
      ? rawUrl
      : `/?openMessenger=1${conversationId ? `&conversationId=${encodeURIComponent(conversationId)}` : ''}${category ? `&category=${encodeURIComponent(category)}` : ''}${announcementId ? `&announcementId=${encodeURIComponent(announcementId)}` : ''}`;

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon,
      badge: icon,
      data: {
        url: deepUrl,
        category,
        conversationId,
        announcementId,
        notificationId,
      },
      tag: payload.tag || data.tag || (conversationId ? `conv_${conversationId}` : 'school-alert'),
      renotify: true,
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  const targetUrl = notifData.url || '/?openMessenger=1';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          try {
            client.postMessage({
              type: 'MESSENGER_DEEP_LINK',
              url: targetUrl,
              conversationId: notifData.conversationId || '',
              category: notifData.category || '',
              announcementId: notifData.announcementId || '',
              notificationId: notifData.notificationId || '',
            });
          } catch {
            // fallback below
          }
          if (targetUrl && targetUrl !== '/' && 'navigate' in client) {
            return client.navigate(targetUrl).catch(() => client);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});

