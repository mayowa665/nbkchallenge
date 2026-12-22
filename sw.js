// Retire the existing notification worker when installed devices next update it.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    try {
      const subscription = await self.registration.pushManager?.getSubscription();
      if (subscription && !await subscription.unsubscribe()) console.warn("The old NBK push subscription could not be removed.");
    } finally {
      await self.registration.unregister();
    }
  })());
});
