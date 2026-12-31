// SMS notification service via Twilio.
// Set these env vars: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER
// If env vars are missing, falls back to console logging (dev mode).

let twilioClient = null;

try {
  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
    const twilio = require('twilio');
    twilioClient = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
  }
} catch {}

const FROM_NUMBER = process.env.TWILIO_PHONE_NUMBER || '';

function formatPhone(digits) {
  if (!digits) return null;
  const clean = digits.replace(/\D/g, '');
  if (clean.length === 10) return `+1${clean}`;
  if (clean.length === 11 && clean.startsWith('1')) return `+${clean}`;
  if (clean.startsWith('+')) return clean;
  return `+${clean}`;
}

async function sendSMS(toDigits, message) {
  const to = formatPhone(toDigits);
  if (!to) return { sent: false, reason: 'invalid phone' };

  if (!twilioClient) {
    console.log(`[SMS-DEV] To: ${to} | ${message}`);
    return { sent: true, dev: true };
  }

  try {
    const result = await twilioClient.messages.create({
      body: message,
      from: FROM_NUMBER,
      to,
    });
    console.log(`[SMS] Sent to ${to}: ${result.sid}`);
    return { sent: true, sid: result.sid };
  } catch (err) {
    console.error(`[SMS] Failed to ${to}:`, err.message);
    return { sent: false, reason: err.message };
  }
}

async function notifyOrderPlaced(order) {
  if (!order.customer_phone) return;
  await sendSMS(
    order.customer_phone,
    order.cash
      ? `App-Thru: Hi ${order.customer_name || 'there'}! Your order at ${order.restaurant_name} is confirmed. Pickup code: ${order.pickup_code}. Please pay $${Number(order.total).toFixed(2)} in cash at pickup. We'll text you when it's ready!`
      : `App-Thru: Hi ${order.customer_name || 'there'}! Your order at ${order.restaurant_name} is confirmed. Pickup code: ${order.pickup_code}. We'll text you when it's ready!`
  );
}

async function notifyPhoneOrderPlaced(order) {
  if (!order.customer_phone) return;
  const base = (process.env.PUBLIC_URL || 'https://www.appthru.ca').replace(/\/$/, '');
  await sendSMS(
    order.customer_phone,
    order.payLink
      ? `${order.restaurant_name}: Hi ${order.customer_name || 'there'}, we got your phone order. Pickup code: ${order.pickup_code}. Pay $${Number(order.total).toFixed(2)} securely here: ${base}/pay/${order.id} (or tap your card when you pick up).`
      : `${order.restaurant_name}: Hi ${order.customer_name || 'there'}, we got your phone order. Pickup code: ${order.pickup_code}. Total $${Number(order.total).toFixed(2)} - pay by ${order.cash ? 'cash' : 'tap'} when you pick up. Track it: ${base}/order/${order.id}`
  );
}

function rewardsLine(rw) {
  if (!rw || !rw.points) return '';
  const what = String(rw.label || 'reward').toLowerCase();
  return rw.to_go > 0 ? ` You have ${rw.points} points, ${rw.to_go} more for a ${what}.` : ` You have ${rw.points} points: your ${what} is ready to claim on your next order.`;
}

async function notifyOrderReady(order) {
  if (!order.customer_phone) return;
  await sendSMS(
    order.customer_phone,
    `App-Thru: Your order is READY! Walk up to ${order.restaurant_name} and show code: ${order.pickup_code}. Enjoy your meal!${rewardsLine(order.rewards)}`
  );
}

async function sendReceipt(order) {
  if (!order.customer_phone) return;
  const items = (typeof order.items === 'string' ? JSON.parse(order.items) : order.items)
    .map(i => `${i.quantity}x ${i.name}`)
    .join(', ');
  await sendSMS(
    order.customer_phone,
    `App-Thru Receipt\n${order.restaurant_name}\n${order.order_type === 'dinein' ? 'Dine-in\n' : order.order_type === 'pickup' ? 'Takeout\n' : ''}${items}\nTotal: $${order.total.toFixed(2)}\nPickup code: ${order.pickup_code}\nThank you!`
  );
}

// Text the RESTAURANT when a new order comes in (set notification_phone in admin)
async function notifyRestaurantNewOrder(order, notificationPhone) {
  if (!notificationPhone) return;
  let items;
  try {
    items = (typeof order.items === 'string' ? JSON.parse(order.items) : order.items)
      .map(i => `${i.quantity}x ${i.name}`)
      .join(', ');
  } catch { items = String(order.items || ''); } // e.g. a plain "CANCELLED by customer" line
  const noteTxt = order.note ? ` — Note: "${order.note}"` : '';
  await sendSMS(
    notificationPhone,
    `${order.location_name ? order.location_name + ' — ' : ''}NEW ORDER ${order.pickup_code || ''}${order.order_type === 'dinein' ? ' — DINE-IN' : order.order_type === 'pickup' ? ' — TAKEOUT' : ''} — ${items} — $${Number(order.total).toFixed(2)} — ${order.customer_name || 'Guest'}${noteTxt}`
  );
}

module.exports = { sendSMS, notifyOrderPlaced, notifyPhoneOrderPlaced, notifyOrderReady, sendReceipt, notifyRestaurantNewOrder };
