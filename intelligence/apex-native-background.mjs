const pauseMs = 500;
const leaseMs = 30_000;

// Chat consumes the latest observation for a terminal. Alerts are leased from a
// durable queue and delivered at least once to an idempotent consumer.
export function createNativeBackground({
  store, observeChat, deliverAlert, logger = console,
  chatCapacity = 256, batchSize = 32
}) {
  const observations = new Map();
  let chatScheduled = false;
  let deliveryScheduled = false;
  let worker;

  function scheduleChat() {
    if (chatScheduled) return;
    chatScheduled = true;
    setImmediate(async () => {
      const batch = Array.from(observations.values()).slice(0, batchSize);
      for (const { key } of batch) observations.delete(key);
      let retry = false;
      await Promise.all(batch.map(async ({ key, snapshot, epoch, attempts }) => {
        try {
          await observeChat(key, snapshot, epoch);
        } catch {
          if (attempts < 2 && !observations.has(key)) {
            stageObservation({ key, snapshot, epoch, attempts: attempts + 1 });
            retry = true;
          } else if (attempts === 2) logger.warn?.('APEX_NATIVE_CHAT_OBSERVATION_FAILED');
        }
      }));
      const resume = () => {
        chatScheduled = false;
        if (observations.size) scheduleChat();
      };
      if (retry) setTimeout(resume, pauseMs).unref();
      else resume();
    });
  }

  function stageObservation({ key, snapshot, epoch, attempts }) {
    if ((observations.get(key)?.snapshot.observedAt ?? -Infinity) > snapshot.observedAt) return;
    observations.delete(key);
    observations.set(key, { key, snapshot, epoch, attempts });
    if (observations.size > chatCapacity) observations.delete(observations.keys().next().value);
  }

  function observe(key, snapshot, epoch) {
    stageObservation({ key, snapshot, epoch, attempts: 0 });
    scheduleChat();
  }

  async function drainAlerts() {
    const now = Date.now();
    if (!store.read(tx => tx.hasReadyNativeAlerts(now))) return false;
    const leased = store.write(tx => tx.leaseNativeAlerts(now, leaseMs, batchSize));
    if (!leased.length) return false;
    const outcomes = [];
    for (const { event, token, attempts } of leased) {
      try {
        await deliverAlert(event);
        outcomes.push({ eventId: event.eventId, token });
      } catch {
        const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempts || 0, 6));
        outcomes.push({ eventId: event.eventId, token, retryAt: Date.now() + delay });
        logger.warn?.('APEX_NATIVE_ALERT_RETRY');
      }
    }
    store.write(tx => {
      for (const { eventId, token, retryAt } of outcomes) {
        if (retryAt) tx.retryNativeAlert(eventId, token, retryAt);
        else tx.completeNativeAlert(eventId, token);
      }
    });
    return leased.length === batchSize;
  }

  function scheduleDelivery() {
    if (deliveryScheduled) return;
    deliveryScheduled = true;
    setImmediate(async () => {
      let more = false;
      try {
        more = await drainAlerts();
      } catch {
        // A dispatch lease can be reclaimed after the process or storage recovers.
        logger.warn?.('APEX_NATIVE_ALERT_STORAGE_RETRY');
      } finally {
        deliveryScheduled = false;
        if (more && worker) scheduleDelivery();
      }
    });
  }

  function start() {
    if (worker) return;
    worker = setInterval(scheduleDelivery, pauseMs);
    worker.unref();
    scheduleDelivery();
  }

  function stop() {
    clearInterval(worker);
    worker = null;
  }

  return { observe, start, stop };
}
