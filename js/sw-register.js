// Регистрация Service Worker и логика уведомления об обновлении.

export function registerSW({ onUpdateAvailable } = {}) {
  if (!('serviceWorker' in navigator)) return;

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(new URL('../sw.js', import.meta.url), { scope: '../' })
      .then((registration) => {
        // Если уже есть ожидающий SW — сразу сообщаем.
        if (registration.waiting && navigator.serviceWorker.controller) {
          onUpdateAvailable?.(registration);
        }

        registration.addEventListener('updatefound', () => {
          const newWorker = registration.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              onUpdateAvailable?.(registration);
            }
          });
        });

        // Периодическая проверка обновлений (когда приложение открыто).
        setInterval(() => {
          registration.update().catch(() => {});
        }, 30 * 60 * 1000);

        // Проверка при возврате в сеть / на вкладку.
        window.addEventListener('online', () => {
          registration.update().catch(() => {});
        });
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            registration.update().catch(() => {});
          }
        });
      })
      .catch((err) => {
        console.warn('SW registration failed:', err);
      });
  });

  // Слушаем смену контроллера — перезагружаем страницу после активации нового SW.
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
}

export function applyUpdate(registration) {
  if (!registration || !registration.waiting) {
    window.location.reload();
    return;
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    window.location.reload();
  });
  registration.waiting.postMessage({ type: 'SKIP_WAITING' });
}
