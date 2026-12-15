import { buildDeliveryDeps } from "./deps";
import { retryDelivery } from "./engine";
import { opportunisticRetryPass } from "./sweep";

// The one-line hook the existing music order routes call when they see an order that is already paid. It gives a
// delivery that has not completed (a failed or interrupted send, or a payment confirmation that crashed before
// activating it) another chance on every poll the fan's own browser already makes — no new polling, no new
// schedule. The claim inside the engine makes concurrent callers safe, and next_attempt_at makes it back off, so
// a poll every few seconds does not become a send every few seconds. Never throws.
export async function retryMusicDeliveryIfDue(orderId: string): Promise<void> {
  try {
    await retryDelivery(buildDeliveryDeps(), orderId);
    // Also give other deliveries that are due a chance (a few at most, once a minute per server instance): the daily cron
    // alone would leave a failed delivery waiting up to a day, and a fan's poll is the only frequent traffic there is.
    await opportunisticRetryPass();
  } catch (err) {
    console.error(`music delivery retry threw for order ${orderId}:`, err);
  }
}
