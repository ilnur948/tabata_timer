export function registerSW({ onUpdateAvailable } = {}) {
  if (!('serviceWorker' in navigator)) return Promise.resolve(null);

  return navigator.serviceWorker
    .register(new URL('sw.js', document.baseURI).href, {
      scope: new URL('./', document.baseURI).href,
    })
    .then((registration) => {
      registration.addEventListener('updatefound', () => {
        const nw = registration.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            onUpdateAvailable?.(registration);
          }
        });
      });

      // Никаких автоматических update()/таймеров — только вручную.
      return registration;
    })
    .catch((err) => {
      console.warn('SW registration failed:', err);
      return null;
    });
}

// Ручная проверка обновлений: возвращает
// { available: boolean, registration } или бросает ошибку сети.
export async function checkForUpdate(registration) {
  if (!registration) return { available: false, registration: null };
  if (!navigator.onLine) throw new Error('offline');
  await registration.update();
  const available = !!registration.waiting || !!registration.installing;
  return { available, registration };
}

export function applyUpdate(registration) {
  if (!registration || !registration.waiting) {
    window.location.reload();
    return;
  }
  registration.waiting.postMessage({ type: 'SKIP_WAITING' });
}
