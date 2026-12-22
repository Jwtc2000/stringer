import webpush from 'web-push';

// Returns a send(sub, payload) function. It removes subscriptions the push
// service says are gone (404/410) and returns false for them.
export function makeSender({ store, vapid, webpushImpl = webpush, log = console, requestOptions = {} }) {
  webpushImpl.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  return async function send(record, payload) {
    try {
      await webpushImpl.sendNotification(record.subscription, JSON.stringify(payload), {
        TTL: 15 * 60,        // a stale alert is useless; drop it after 15 min
        urgency: 'high',
        ...requestOptions
      });
      return true;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        log.info?.('[push] subscription expired, removing');
        store.removeSubscription(record.subscription.endpoint);
        return false;
      }
      log.error?.('[push] send failed:', err.statusCode || '', err.body || err.message);
      return true; // transient; keep the subscription
    }
  };
}
