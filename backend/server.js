const express = require('express');
const cors = require('cors');
const path = require('path');
const db = require('./database');
const { v4: uuidv4 } = require('uuid');
const agent = require('./agent');
const sms = require('./sms');
const rewards = require('./rewards');
const mods = require('./mods');
const schedule = require('./schedule');
const agentApi = require('./agentApi');
const email = require('./email');
const clover = require('./clover');
const payments = require('./payments');
const statement = require('./statement');
const sayit = require('./sayit');
const auth = require('./auth');
const rateLimit = require('express-rate-limit');
const menuImport = require('./menu-import');
const voice = require('./voice');
const llmAgent = require('./llm-agent');

const app = express();
const PORT = process.env.PORT || 3001;
// Flat App-Thru platform fee added to every order (dollars)
const APPTHRU_FEE = Math.max(0, parseFloat(process.env.APPTHRU_FEE ?? '0.99') || 0);
// Sales tax rate (BC food = 5% GST). Override with TAX_RATE env.
const TAX_RATE = Math.max(0, parseFloat(process.env.TAX_RATE ?? '0.05') || 0);
// App-Thru fee on staff-entered call-in orders (both tap-at-pickup and pay link)
const PHONE_ORDER_FEE = Math.max(0, parseFloat(process.env.PHONE_ORDER_FEE ?? '0') || 0); // no fee on call-in orders

// Sanitize size/portion options: [{name, price}] (max 8), or null
function cleanOptions(raw) {
  if (!Array.isArray(raw)) return null;
  const opts = raw
    .filter(o => o && o.name && Number.isFinite(parseFloat(o.price)))
    .slice(0, 8)
    .map(o => ({ name: String(o.name).trim().slice(0, 30), price: Math.round(parseFloat(o.price) * 100) / 100 }));
  return opts.length >= 2 ? JSON.stringify(opts) : null;
}

app.use(cors());
app.use(express.json());

// Behind a reverse proxy (Docker/hosted), trust the first hop for client IPs
app.set('trust proxy', 1);

// --- Rate limiting ----------------------------------------------------------
// Signed-in restaurant screens (kitchen tablet, dashboard) poll every few
// seconds — several on one store Wi-Fi easily pass any per-IP cap, which used
// to block them ("Too many requests" -> "Restaurant not found"). Skip them.
function isMerchantRequest(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return false;
  const d = auth.verifyToken ? auth.verifyToken(h.slice(7)) : null;
  return Boolean(d && d.typ !== 'customer');
}
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5000, // per IP, writes only; customers at one store share the Wi-Fi IP
  // Reads (menus, restaurant list, order status) are never limited: a busy
  // store has dozens of phones on one Wi-Fi all browsing at once.
  skip: (req) => req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || isMerchantRequest(req),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts, please try again later' },
});
const orderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120, // shared store Wi-Fi: many customers, one IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many orders from this device, please try again later' },
});
const importLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many import attempts, please try again later' },
});
app.use('/api/', apiLimiter);

// Ensure the authenticated merchant owns the restaurant in :id
// Same owner, another location: allowed only for phone orders and reading the menu
function sameBrand(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const ra = db.prepare('SELECT brand_key FROM restaurants WHERE id = ?').get(a);
  const rb = db.prepare('SELECT brand_key FROM restaurants WHERE id = ?').get(b);
  return Boolean(ra && rb && ra.brand_key && ra.brand_key === rb.brand_key);
}
function requireBrandAccess(req, res, next) {
  if (!req.merchant || !sameBrand(req.merchant.restaurantId, req.params.id)) {
    return res.status(403).json({ error: 'You do not have access to this restaurant' });
  }
  next();
}

function requireRestaurantOwnership(req, res, next) {
  if (!req.merchant || req.merchant.restaurantId !== req.params.id) {
    return res.status(403).json({ error: 'You do not have access to this restaurant' });
  }
  next();
}

// Serve static frontend in production
app.use(express.static(path.join(__dirname, '../frontend/build')));

// --- Auth routes -----------------------------------------------------------

app.post('/api/auth/register', authLimiter, (req, res) => {
  const { email, password, restaurantId } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });

  // SECURITY: adding a login to an EXISTING restaurant is only allowed for
  // someone already signed in as that restaurant (invite model). Without
  // this, anyone could bind an account to any restaurant id and take it over.
  if (restaurantId) {
    const header = req.headers.authorization || '';
    const decoded = header.startsWith('Bearer ') ? auth.verifyToken(header.slice(7)) : null;
    if (!decoded || decoded.restaurantId !== restaurantId) {
      return res.status(403).json({ error: 'Sign in as this restaurant to add another login' });
    }
  }

  const result = auth.registerMerchant(email, password, restaurantId || null);
  if (result.error) return res.status(409).json({ error: result.error });
  res.status(201).json(result);
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  const result = auth.loginMerchant(email, password);
  if (result.error) return res.status(401).json({ error: result.error });
  res.json(result);
});

app.get('/api/auth/me', auth.authMiddleware, (req, res) => {
  const merchant = db.prepare('SELECT id, email, restaurant_id FROM merchants WHERE id = ?').get(req.merchant.id);
  if (!merchant) return res.status(404).json({ error: 'Merchant not found' });
  res.json(merchant);
});

// --- Payment routes --------------------------------------------------------

// Tells the frontend whether real card payment is available (and the public key)
app.get('/api/payments/config', (req, res) => {
  res.json({
    enabled: payments.isConfigured() && Boolean(payments.publishableKey()),
    publishableKey: payments.publishableKey(),
    currency: payments.CURRENCY,
  });
});

// Apple Pay domain verification: Stripe checks this exact path when you add
// the domain under Settings -> Payment method domains. We serve Stripe's
// canonical association file (cached in memory).
let applePayFile = null;
app.get('/.well-known/apple-developer-merchantid-domain-association', async (req, res) => {
  try {
    if (!applePayFile) {
      const r = await fetch('https://stripe.com/files/apple-pay/apple-developer-merchantid-domain-association');
      if (!r.ok) throw new Error('fetch failed');
      applePayFile = Buffer.from(await r.arrayBuffer());
    }
    res.type('application/octet-stream').send(applePayFile);
  } catch {
    res.status(502).send('unavailable');
  }
});

app.post('/api/payments/create', async (req, res) => {
  const { orderId } = req.body;
  if (!orderId) return res.status(400).json({ error: 'orderId required' });

  // SECURITY: the charge amount is read from the order itself — a client
  // could otherwise create an intent for less than the order total.
  const ord = db.prepare(`
    SELECT o.pickup_code, o.total, o.payment_status, r.id as restaurant_id, r.name as restaurant_name
    FROM orders o JOIN restaurants r ON o.restaurant_id = r.id WHERE o.id = ?
  `).get(orderId);
  if (!ord) return res.status(404).json({ error: 'Order not found' });
  if (ord.payment_status === 'paid' || ord.payment_status === 'paid_in_store') return res.status(409).json({ error: 'Order is already paid' });
  const amount = ord.total;

  const meta = {
    orderId,
    restaurant_id: ord?.restaurant_id || '',
    location: ord?.restaurant_name || '',
    pickup_code: ord?.pickup_code || '',
  };
  const description = ord ? `${ord.restaurant_name} · order ${ord.pickup_code}` : `App-Thru order ${orderId}`;

  // Signed-in customer? Attach their Stripe customer so cards can be saved/reused.
  let piOpts = {};
  if (payments.savedCardsEnabled()) {
    try {
      const row = db.prepare('SELECT c.* FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ?').get(orderId);
      if (row) {
        const scid = await payments.ensureStripeCustomer(row);
        if (scid && scid !== row.stripe_customer_id) db.prepare('UPDATE customers SET stripe_customer_id = ? WHERE id = ?').run(scid, row.id);
        if (scid) piOpts.customer = scid;
      }
    } catch (e) { console.warn('[saved-cards] skipped on intent:', e.message); }
  }
  const result = await payments.createPaymentIntent(amount, meta, 'card', description, piOpts);
  if (!result.success) return res.status(500).json({ error: result.error });

  const paymentId = uuidv4();
  db.prepare('INSERT INTO payments (id, order_id, stripe_payment_intent, amount_cents, status) VALUES (?, ?, ?, ?, ?)').run(
    paymentId, orderId, result.paymentIntentId, result.amount, 'pending',
  );

  res.json({ paymentId, ...result });
});


// Move a paid order from awaiting_payment into the kitchen queue exactly once
// (atomic: concurrent callers can't double-notify), then text the customer,
// alert the restaurant, and push it to Clover.
function releasePaidOrder(orderId, paymentId, why) {
  const changed = db.prepare(
    "UPDATE orders SET status = 'preparing', payment_status = 'paid', payment_id = COALESCE(?, payment_id) WHERE id = ? AND status = 'awaiting_payment'"
  ).run(paymentId || null, orderId).changes;
  if (!changed) return false;
  const ord = db.prepare(`
    SELECT o.*, r.name as restaurant_name, r.notification_phone, r.notification_email
    FROM orders o JOIN restaurants r ON o.restaurant_id = r.id WHERE o.id = ?
  `).get(orderId);
  if (!ord) return false;
  rewards.award(orderId);
  if (why !== 'confirm') console.log(`[reconcile] released paid order ${ord.pickup_code} (${orderId})`);
  if (ord.customer_phone) {
    sms.notifyOrderPlaced({
      customer_name: ord.customer_name || 'there', customer_phone: ord.customer_phone,
      restaurant_name: ord.restaurant_name, pickup_code: ord.pickup_code,
    }).catch(() => {});
  }
  sms.notifyRestaurantNewOrder(
    { pickup_code: ord.pickup_code, items: ord.items, total: ord.total, customer_name: ord.customer_name, note: ord.note, location_name: ord.restaurant_name, order_type: ord.order_type },
    ord.notification_phone,
  ).catch(() => {});
  email.notifyRestaurantNewOrder(
    { pickup_code: ord.pickup_code, items: ord.items, total: ord.total, customer_name: ord.customer_name, customer_phone: ord.customer_phone, note: ord.note, order_type: ord.order_type },
    ord.notification_email, ord.restaurant_name,
  ).catch(() => {});
  clover.pushOrder({
    pickup_code: ord.pickup_code, items: JSON.parse(ord.items || '[]'),
    subtotal: ord.subtotal, tax: ord.tax, service_fee: ord.service_fee, total: ord.total,
    customer_name: ord.customer_name, note: ord.note, restaurant_name: ord.restaurant_name, restaurant_id: ord.restaurant_id, order_type: ord.order_type,
  }).catch(() => {});
  return true;
}
// Don't ask Stripe about the same abandoned checkout more than once a minute
const reconcileCheckedAt = new Map();

app.post('/api/payments/confirm', async (req, res) => {
  const { paymentId, paymentIntentId } = req.body;

  const result = await payments.confirmPayment(paymentIntentId);
  if (result.success && (result.dev || result.status === 'succeeded')) {
    db.prepare('UPDATE payments SET status = ? WHERE id = ?').run('succeeded', paymentId);
    // Accounting: record the actual Stripe fee for this payment (best effort)
    payments.fetchPaymentFees(paymentIntentId).then(f => {
      if (f) db.prepare("UPDATE payments SET stripe_fee_cents = ?, stripe_net_cents = ?, refunded_cents = ?, fee_checked_at = datetime('now') WHERE id = ?").run(f.fee, f.net, f.refunded, paymentId);
    }).catch(() => {});
    const payment = db.prepare('SELECT order_id FROM payments WHERE id = ?').get(paymentId);
    if (payment) {
      const before = db.prepare('SELECT * FROM orders WHERE id = ?').get(payment.order_id);
      const wasPaid = before && (before.payment_status === 'paid' || before.payment_status === 'paid_in_store');
      db.prepare("UPDATE orders SET payment_status = 'paid', payment_id = ? WHERE id = ?").run(paymentId, payment.order_id);

      // Phone order paid by text link: settle the open Clover ticket (once)
      const ordP = before;
      if (ordP && !wasPaid && ordP.source === 'phone' && ordP.clover_order_id) {
        const rest = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(ordP.restaurant_id);
        clover.markOrderPaid(rest, ordP.clover_order_id, ordP.total, ordP.pickup_code).catch(() => {});
      }
      // If this order was held for payment, release it to the kitchen now
      releasePaidOrder(payment.order_id, paymentId, 'confirm');
      rewards.award(payment.order_id);
    }
  }

  res.json(result);
});

// --- API Routes ---

// Get all categories
app.get('/api/categories', (req, res) => {
  const categories = db.prepare(`
    SELECT c.* FROM categories c
    WHERE c.name IN (SELECT DISTINCT r.cuisine FROM restaurants r WHERE r.id IN (SELECT restaurant_id FROM merchants WHERE restaurant_id IS NOT NULL) AND r.approved != 0)
  `).all();
  res.json(categories);
});

// Get all restaurants (with optional filters)
// Never expose private restaurant settings on public endpoints
const PRIVATE_RESTAURANT_FIELDS = ['clover_mid', 'clover_token', 'notification_phone', 'notification_email', 'agent_key_hash'];
function publicRestaurant(r) {
  if (!r) return r;
  const out = { ...r };
  PRIVATE_RESTAURANT_FIELDS.forEach(k => { delete out[k]; });
  out.rewards = rewards.config(r);
  // What the customer is charged on top of food + tax when paying online
  out.customer_fee = r.appthru_fee_payer === 'customer' ? APPTHRU_FEE : 0;
  return out;
}

function ownsRestaurant(req, restaurantId) {
  const h = req.headers.authorization || '';
  const d = h.startsWith('Bearer ') ? auth.verifyToken(h.slice(7)) : null;
  return Boolean(d && d.typ !== 'customer' && d.restaurantId === restaurantId);
}

// ---- Approving new restaurants ----
// Set ADMIN_EMAIL (and RESEND_API_KEY) in Railway: each sign-up is then held
// until the link in the email is opened. Without it, sign-ups go live at once.
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || '').trim();
const PUBLIC_URL = String(process.env.PUBLIC_URL || 'https://www.appthru.ca').replace(/\/$/, '');
const approvalOn = () => Boolean(ADMIN_EMAIL && email.available());
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
app.get('/api/admin/approve', (req, res) => {
  const d = auth.verifyToken(String(req.query.token || ''));
  const r = d && d.approve ? db.prepare('SELECT * FROM restaurants WHERE id = ?').get(d.approve) : null;
  const page = (title, body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><body style="font-family:system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px;color:#141414"><h1 style="font-size:1.6rem">${esc(title)}</h1><p style="color:#555;line-height:1.5">${body}</p></body>`;
  if (!r) return res.status(400).send(page('This link is not valid', 'It may have expired. Ask the restaurant to sign up again, or contact support.'));
  db.prepare('UPDATE restaurants SET approved = 1 WHERE id = ?').run(r.id);
  console.log(`[approve] ${r.name} (${r.id}) approved`);
  const m = db.prepare('SELECT email FROM merchants WHERE restaurant_id = ?').get(r.id);
  if (m && m.email) {
    email.sendEmail(m.email, `${r.name} is live on App-Thru`, `<p>Good news: <strong>${esc(r.name)}</strong> has been approved and customers can now order from you.</p><p>Your ordering page: <a href="${PUBLIC_URL}/restaurant/${r.id}">${PUBLIC_URL}/restaurant/${r.id}</a></p><p>Sign in to see orders: <a href="${PUBLIC_URL}/login">${PUBLIC_URL}/login</a></p>`).catch(() => {});
  }
  res.send(page(`${r.name} is approved`, `Customers can now see and order from this restaurant. <a href="${PUBLIC_URL}/restaurant/${r.id}">Open its page</a>.`));
});

function optionalCustomer(req) {
  const cid = auth.optionalCustomerId(req);
  return cid ? db.prepare('SELECT * FROM customers WHERE id = ?').get(cid) : null;
}

app.get('/api/restaurants', (req, res) => {
  const { cuisine, search, featured } = req.query;
  // Only real, onboarded restaurants (ones with a merchant account) are listed
  let query = 'SELECT r.* FROM restaurants r WHERE r.id IN (SELECT restaurant_id FROM merchants WHERE restaurant_id IS NOT NULL) AND r.approved != 0';
  const params = [];

  if (cuisine) {
    query += ' AND r.cuisine = ?';
    params.push(cuisine);
  }
  if (search) {
    query += ' AND (r.name LIKE ? OR r.cuisine LIKE ? OR r.description LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term, term);
  }
  if (featured === 'true') {
    query += ' AND r.featured = 1';
  }

  query += ' ORDER BY r.name ASC';
  const restaurants = db.prepare(query).all(...params);
  // Signed-in customers see their own points on each restaurant
  const phone = rewards.customerPhone(optionalCustomer(req));
  res.json(restaurants.map(r => ({ ...publicRestaurant(r), my_rewards: phone ? rewards.mine(r, phone) : null })));
});

// Get single restaurant with menu
// Pickup times a customer can schedule an order for (rest of today and tomorrow)
app.get('/api/restaurants/:id/slots', (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ? AND approved != 0').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  res.json(schedule.offer(r));
});

app.get('/api/restaurants/:id', (req, res) => {
  const restaurant = db.prepare('SELECT r.* FROM restaurants r WHERE r.id = ? AND r.id IN (SELECT restaurant_id FROM merchants WHERE restaurant_id IS NOT NULL)').get(req.params.id);
  // Waiting for approval: only the restaurant itself can open its page
  if (!restaurant || (restaurant.approved === 0 && !ownsRestaurant(req, restaurant.id))) {
    return res.status(404).json({ error: 'Restaurant not found' });
  }

  const menuItems = db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? AND available != 0 ORDER BY popular DESC, name ASC').all(req.params.id);

  // Group menu items by category
  const menuByCategory = {};
  for (const item of menuItems) {
    const cat = item.category || 'Other';
    if (!menuByCategory[cat]) menuByCategory[cat] = [];
    menuByCategory[cat].push(item);
  }

  // Other locations of the same brand ("The Chai Bar — King George" / "— Scott Road"), for the location picker
  const brandOf = (n) => String(n || '').split(/\s+[—–-]\s+/)[0].trim().toLowerCase();
  const locations = db.prepare('SELECT r.id, r.name, r.address, r.delivery_time FROM restaurants r WHERE r.id IN (SELECT restaurant_id FROM merchants WHERE restaurant_id IS NOT NULL) AND r.approved != 0 ORDER BY r.name ASC').all()
    .filter(r => brandOf(r.name) === brandOf(restaurant.name))
    .map(r => ({ id: r.id, name: r.name, label: String(r.name).split(/\s+[—–-]\s+/)[1] || r.address || r.name, address: r.address || '', delivery_time: r.delivery_time || '' }));
  const myPhone = rewards.customerPhone(optionalCustomer(req));
  res.json({ ...publicRestaurant(restaurant), my_rewards: myPhone ? rewards.mine(restaurant, myPhone) : null, locations, menu: menuByCategory, menuItems });
});

// Search menu items across all restaurants
app.get('/api/search', (req, res) => {
  const { q } = req.query;
  if (!q) return res.json([]);

  const term = `%${q}%`;
  const items = db.prepare(`
    SELECT mi.*, r.name as restaurant_name, r.delivery_time, r.delivery_fee
    FROM menu_items mi
    JOIN restaurants r ON mi.restaurant_id = r.id
    WHERE (mi.name LIKE ? OR mi.description LIKE ? OR mi.category LIKE ?)
      AND r.id IN (SELECT restaurant_id FROM merchants WHERE restaurant_id IS NOT NULL) AND r.approved != 0 AND mi.available != 0
    LIMIT 20
  `).all(term, term, term);

  res.json(items);
});

// Tag-style pickup code: first letter of the customer's name + 2 digits (e.g. L-42).
// Never one that this restaurant already has on an open order or used in the last two days,
// so two customers at the counter cannot be holding the same code.
function generatePickupCode(customerName, restaurantId) {
  const m = String(customerName || '').trim().match(/[A-Za-z]/);
  const initial = m ? m[0].toUpperCase() : 'A';
  let taken = new Set();
  if (restaurantId) {
    try {
      taken = new Set(db.prepare(`
        SELECT pickup_code FROM orders WHERE restaurant_id = ? AND pickup_code LIKE ?
          AND (created_at >= datetime('now', '-2 days') OR status IN ('preparing', 'ready', 'awaiting_payment'))
      `).all(restaurantId, `${initial}-%`).map(r => r.pickup_code));
    } catch {}
  }
  const free = [];
  for (let n = 10; n <= 99; n++) if (!taken.has(`${initial}-${n}`)) free.push(n);
  if (free.length) return `${initial}-${free[Math.floor(Math.random() * free.length)]}`;
  for (let i = 0; i < 500; i++) { // all 90 two-digit codes in use: go to three digits
    const code = `${initial}-${Math.floor(Math.random() * 900) + 100}`;
    if (!taken.has(code)) return code;
  }
  return `${initial}-${Date.now() % 100000}`;
}

// Dish-aware prep estimate: drinks are fast, food takes longer
const PREP_BY_CATEGORY = {
  'chai': 8, 'coffee': 8, 'cold coffee': 8, 'cold drinks': 6, 'shakes': 8,
  'ice cream': 5, 'bagels': 10, 'sweets': 8, 'sides': 10,
  'pakora': 15, 'finger food': 15,
  'burgers': 18, 'sandwiches': 15, 'wraps': 15, "parantha's": 15, 'meals': 18,
};
function estimatePrepMinutes(items) {
  let maxPrep = 0;
  for (const it of (items || [])) {
    const cat = String(it.category || '').toLowerCase().trim();
    maxPrep = Math.max(maxPrep, PREP_BY_CATEGORY[cat] ?? 12);
  }
  return Math.max(5, maxPrep || 12);
}

// "Just say it": one typed/spoken line -> draft cart (no conversation)
const sayItLimiter = rateLimit({ windowMs: 60 * 1000, max: 40, standardHeaders: true, legacyHeaders: false, message: { error: 'Slow down a little' } });
app.post('/api/sayit', sayItLimiter, async (req, res) => {
  const { restaurant_id, text, cart } = req.body || {};
  const r = db.prepare('SELECT id, name FROM restaurants WHERE id = ? AND id IN (SELECT restaurant_id FROM merchants WHERE restaurant_id IS NOT NULL)').get(restaurant_id);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  try {
    const out = await sayit.parseOrder({
      restaurantId: r.id, restaurantName: r.name, text: String(text || '').slice(0, 500),
      cart: Array.isArray(cart) ? cart.slice(0, 30).map(c => ({ name: String(c.name || '').slice(0, 80), quantity: parseInt(c.quantity, 10) || 1 })) : [],
      customerId: auth.optionalCustomerId(req),
      alts: Array.isArray(req.body.alts) ? req.body.alts.slice(0, 4).map(a => String(a).slice(0, 300)) : [],
    });
    res.json(out);
  } catch (e) {
    console.error('[sayit]', e.message);
    res.status(500).json({ error: 'Could not read that' });
  }
});

// Create an order (delivery OR walk-up pickup)
app.post('/api/orders', orderLimiter, (req, res) => {
  const {
    restaurant_id,
    items,
    delivery_address,
    order_type,
    customer_name,
    customer_phone,
  } = req.body;
  let note = String(req.body.note || '').trim().slice(0, 300);

  // A reward can be claimed on its own, so an order may have no paid items
  const claimOnly = Boolean(req.body.reward_item_id) && Array.isArray(items) && items.length === 0;
  if (!restaurant_id || !Array.isArray(items) || (!items.length && !claimOnly)) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const type = order_type === 'dinein' ? 'dinein' : (order_type === 'pickup' ? 'pickup' : 'delivery');

  if ((type === 'pickup' || type === 'dinein') && !customer_phone) {
    return res.status(400).json({ error: 'Phone number is required for walk-up pickup' });
  }

  const restaurant = db.prepare('SELECT r.* FROM restaurants r WHERE r.id = ? AND r.id IN (SELECT restaurant_id FROM merchants WHERE restaurant_id IS NOT NULL) AND r.approved != 0').get(restaurant_id);
  if (!restaurant) {
    return res.status(404).json({ error: 'This restaurant is not taking orders' });
  }

  // Pickup later: the time must be one the restaurant is offering right now. It leads the
  // note so it shows on every ticket and screen the order reaches.
  let scheduled = null;
  if (req.body.scheduled_for) {
    scheduled = schedule.check(restaurant, req.body.scheduled_for);
    if (!scheduled) return res.status(409).json({ error: 'That pickup time is no longer available. Pick another time.' });
    note = `SCHEDULED for ${scheduled.short}${note ? `. ${note}` : ''}`.slice(0, 300);
  }

  // Prices and names always come from the menu, never from the request: a
  // changed price, a sold-out item or a tampered amount is caught here.
  {
    const clean = [];
    for (const it of items) {
      if (!it || it.reward) continue; // a free reward line is only ever added by the server (below)
      const rawId = mods.baseId(it.id);
      const sep = rawId.indexOf('::');
      const miId = sep >= 0 ? rawId.slice(0, sep) : rawId;
      const optName = sep >= 0 ? rawId.slice(sep + 2) : null;
      const label = String(it.name || 'An item').slice(0, 80);
      const mi = db.prepare('SELECT * FROM menu_items WHERE id = ? AND restaurant_id = ?').get(miId, restaurant.id);
      if (!mi) return res.status(409).json({ error: `${label} is no longer on the menu. Remove it from your order and try again.` });
      if (mi.available === 0) return res.status(409).json({ error: `${mi.name} is sold out right now. Remove it from your order to continue.` });
      let price = Number(mi.price), name = mi.name;
      if (optName) {
        let opts = [];
        try { opts = JSON.parse(mi.options || '[]'); } catch {}
        const opt = Array.isArray(opts) ? opts.find(o => o && o.name === optName) : null;
        if (!opt) return res.status(409).json({ error: `${label} is no longer offered in that size. Remove it and add it again.` });
        price = Number(opt.price); name = `${mi.name} (${opt.name})`;
      }
      // Sugar, strength, paid extras: checked and priced from the menu like everything else
      const chosen = mods.apply(mi, it.mods);
      if (chosen.error) return res.status(409).json({ error: `${chosen.error} Remove it and add it again.` });
      price = Math.round((price + chosen.extra) * 100) / 100;
      name = mods.lineName(name, chosen.names);
      const itemNote = mods.cleanNote(it.note); // for the team, shown on the ticket with the item
      name = mods.noteName(name, itemNote);
      if (!(price >= 0)) return res.status(409).json({ error: `${label} cannot be ordered right now.` });
      if (Math.abs(price - Number(it.price)) > 0.005) {
        return res.status(409).json({ error: `The price of ${name} has changed to $${price.toFixed(2)}. Remove it from your order and add it again to continue.` });
      }
      const quantity = Math.min(50, Math.max(1, parseInt(it.quantity, 10) || 1));
      clean.push({ id: mods.noteId(mods.lineId(rawId, chosen.names), itemNote), name, price, quantity, ...(chosen.names.length ? { mods: chosen.names } : {}), ...(itemNote ? { note: itemNote } : {}) });
    }
    if (!clean.length && !req.body.reward_item_id) return res.status(400).json({ error: 'Your order is empty' });
    items.length = 0;
    items.push(...clean);
  }

  // Reward claim: the free item is added here as a $0 line, so the amount the
  // customer pays is exactly their cart (payment flow is untouched)
  let claim = null;
  if (req.body.reward_item_id) {
    claim = rewards.claimLine(restaurant, customer_phone, String(req.body.reward_item_id));
    if (claim.error) return res.status(400).json({ error: claim.error });
    for (let k = items.length - 1; k >= 0; k--) if (items[k] && items[k].reward) items.splice(k, 1);
  }
  const subtotal = items.reduce((sum, item) => sum + (item.price * item.quantity), 0);
  if (claim) items.push(claim.line);
  // Walk-up pickup = no delivery fee (that's the whole point!)
  const delivery_fee = type !== 'delivery' ? 0 : restaurant.delivery_fee;
  const tax = Math.round(subtotal * TAX_RATE * 100) / 100;
  // App-Thru fee only when the customer pays online; nothing on cash-at-pickup
  // (so the restaurant never holds App-Thru's money)
  const payCash = req.body.pay_method === 'cash';
  // By default the restaurant pays the App-Thru fee (deducted from its payout)
  // and the customer pays food + tax only. Pages loaded before this change
  // still show the customer fee, so they are charged the way they display.
  const restaurantPaysFee = Number(req.body.fee_v) >= 2 && restaurant.appthru_fee_payer !== 'customer';
  const freeOrder = subtotal === 0; // only a free reward item: nothing to pay, no fees
  const service_fee = payCash || restaurantPaysFee || freeOrder ? 0 : APPTHRU_FEE;
  // Charged to the restaurant on every app order it gets paid for, card or cash
  const platform_fee = restaurantPaysFee && !freeOrder ? APPTHRU_FEE : 0;
  const total = Math.round((subtotal + delivery_fee + tax + service_fee) * 100) / 100;

  const orderId = uuidv4();
  const pickupCode = type !== 'delivery' ? generatePickupCode(customer_name, restaurant.id) : null;
  // Cash at pickup: goes straight to the kitchen, marked unpaid until staff collect
  if (payCash && restaurant.accept_cash === 0) {
    return res.status(400).json({ error: 'This restaurant does not take cash orders online' });
  }
  // Card-paid orders stay hidden from the kitchen until payment succeeds
  const payFirst = !payCash && !freeOrder && Boolean(req.body.pay_first);
  const initialStatus = payFirst ? 'awaiting_payment' : (type !== 'delivery' ? 'preparing' : 'confirmed');

  db.prepare(`
    INSERT INTO orders (
      id, restaurant_id, items, subtotal, delivery_fee, tax, service_fee, total,
      delivery_address, order_type, pickup_code, customer_name, customer_phone, status, note, customer_id,
      payment_status, pay_method
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    orderId, restaurant_id, JSON.stringify(items), subtotal, delivery_fee, tax, service_fee, total,
    delivery_address || '', type, pickupCode, customer_name || '', customer_phone || '',
    initialStatus, note, auth.optionalCustomerId(req),
    freeOrder ? 'paid' : (payCash ? 'unpaid' : 'pending'), freeOrder ? 'reward' : (payCash ? 'cash' : (payFirst ? 'card' : null)),
  );
  if (platform_fee > 0) db.prepare('UPDATE orders SET platform_fee = ? WHERE id = ?').run(platform_fee, orderId);
  if (scheduled) db.prepare('UPDATE orders SET scheduled_for = ? WHERE id = ?').run(scheduled.at, orderId);
  if (claim) {
    db.prepare('UPDATE orders SET reward_value = ? WHERE id = ?').run(claim.value, orderId);
    rewards.recordRedeem(restaurant, customer_phone, orderId, claim.points);
  }

  // Notifications go out now for pay-at-pickup orders; card orders notify
  // only after the payment succeeds (see /api/payments/confirm)
  if (!payFirst) {
    if (type !== 'delivery' && customer_phone) {
      sms.notifyOrderPlaced({
        customer_name: customer_name || 'there',
        customer_phone,
        restaurant_name: restaurant.name,
        pickup_code: pickupCode,
        cash: payCash && !freeOrder, total,
      }).catch(() => {});
    }
    sms.notifyRestaurantNewOrder(
      { pickup_code: pickupCode, items, total, customer_name, note, location_name: restaurant.name, order_type: type },
      restaurant.notification_phone,
    ).catch(() => {});
    email.notifyRestaurantNewOrder(
      { pickup_code: pickupCode, items, total, customer_name, customer_phone, note, order_type: type },
      restaurant.notification_email,
      restaurant.name,
    ).catch(() => {});
    clover.pushOrder({
      pickup_code: pickupCode, items, subtotal, tax, service_fee, total,
      customer_name, note, restaurant_name: restaurant.name, restaurant_id: restaurant.id, order_type: type,
      unpaid: payCash && !freeOrder, pay_method: payCash && !freeOrder ? 'cash' : null,
    }).then(cid => {
      if (typeof cid === 'string') db.prepare('UPDATE orders SET clover_order_id = ? WHERE id = ?').run(cid, orderId);
    }).catch(() => {});
  }

  res.status(201).json({
    id: orderId,
    restaurant_id,
    restaurant_name: restaurant.name,
    items,
    subtotal,
    delivery_fee,
    tax,
    total,
    status: initialStatus,
    order_type: type,
    pickup_code: pickupCode,
    customer_name: customer_name || '',
    customer_phone: customer_phone || '',
    estimated_delivery: restaurant.delivery_time,
  });
});

// ---- Phone (call-in) orders: staff enter the order, customer pays by tap at pickup ----
// A call-in order: entered by staff on the Orders screen, or by the phone assistant
function createPhoneOrder(restaurant, body) {

  const customer_name = String(body.customer_name || '').trim().slice(0, 60);
  const phoneDigits = String(body.customer_phone || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const note = String(body.note || '').trim().slice(0, 300);
  const type = body.order_type === 'dinein' ? 'dinein' : 'pickup';
  // The phone assistant may not be able to see the caller's number. The order still goes in:
  // no texts, and they pay at the counter with the pickup code they were told on the call.
  const noPhone = Boolean(body.allow_no_phone) && phoneDigits.length !== 10;
  const payMethod = noPhone ? (body.pay_method === 'cash' ? 'cash' : 'pickup') : ['link', 'cash'].includes(body.pay_method) ? body.pay_method : 'pickup';
  if (!customer_name) return { status: 400, json: { error: "Enter the customer's name" } };
  if (phoneDigits.length !== 10 && !noPhone) return { status: 400, json: { error: 'Enter a 10-digit phone number' } };

  const reqItems = Array.isArray(body.items) ? body.items.slice(0, 60) : [];
  const wantsReward = Boolean(body.reward_item_id);
  if (!reqItems.length && !wantsReward) return { status: 400, json: { error: 'Add at least one item' } };

  // Prices always come from the menu, never from the request
  const items = [];
  for (const ri of reqItems) {
    const mi = db.prepare('SELECT * FROM menu_items WHERE id = ? AND restaurant_id = ?').get(ri.menu_item_id, restaurant.id);
    if (!mi) return { status: 400, json: { error: 'An item is no longer on the menu' } };
    let price = Number(mi.price), name = mi.name;
    if (ri.option) {
      let opts = [];
      try { opts = JSON.parse(mi.options || '[]'); } catch {}
      const opt = Array.isArray(opts) ? opts.find(o => o && o.name === ri.option) : null;
      if (!opt) return { status: 400, json: { error: `Pick a size for ${mi.name}` } };
      price = Number(opt.price); name = `${mi.name} (${opt.name})`;
    }
    const chosen = mods.apply(mi, ri.mods);
    if (chosen.error) return { status: 400, json: { error: chosen.error } };
    price = Math.round((price + chosen.extra) * 100) / 100;
    name = mods.lineName(name, chosen.names);
    const itemNote = mods.cleanNote(ri.note);
    name = mods.noteName(name, itemNote);
    const quantity = Math.min(50, Math.max(1, parseInt(ri.quantity, 10) || 1));
    items.push({ id: mods.noteId(mods.lineId(ri.option ? `${mi.id}::${ri.option}` : mi.id, chosen.names), itemNote), name, price, quantity, category: mi.category || '', ...(chosen.names.length ? { mods: chosen.names } : {}), ...(itemNote ? { note: itemNote } : {}) });
  }

  // Staff can add the caller's free reward item (their points are checked here)
  let claim = null;
  if (wantsReward) {
    claim = rewards.claimLine(restaurant, phoneDigits, String(body.reward_item_id));
    if (claim.error) return { status: 400, json: { error: claim.error } };
  }
  const subtotal = Math.round(items.reduce((s2, it) => s2 + it.price * it.quantity, 0) * 100) / 100;
  if (claim) items.push(claim.line);
  const tax = Math.round(subtotal * TAX_RATE * 100) / 100;
  const freeOrder = subtotal === 0;
  const service_fee = freeOrder ? 0 : PHONE_ORDER_FEE;
  const total = Math.round((subtotal + tax + service_fee) * 100) / 100;
  const orderId = uuidv4();
  const pickupCode = generatePickupCode(customer_name, restaurant.id);

  db.prepare(`
    INSERT INTO orders (
      id, restaurant_id, items, subtotal, delivery_fee, tax, service_fee, total,
      delivery_address, order_type, pickup_code, customer_name, customer_phone, status, note,
      payment_status, source
    ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, '', ?, ?, ?, ?, 'preparing', ?, 'unpaid', 'phone')
  `).run(orderId, restaurant.id, JSON.stringify(items), subtotal, tax, service_fee, total,
    type, pickupCode, customer_name, noPhone ? '' : phoneDigits, note);
  db.prepare('UPDATE orders SET pay_method = ? WHERE id = ?').run(payMethod === 'pickup' ? 'tap' : payMethod, orderId);
  if (claim) {
    db.prepare('UPDATE orders SET reward_value = ? WHERE id = ?').run(claim.value, orderId);
    rewards.recordRedeem(restaurant, phoneDigits, orderId, claim.points);
  }
  if (freeOrder) db.prepare("UPDATE orders SET payment_status = 'paid', pay_method = 'reward' WHERE id = ?").run(orderId);

  sms.notifyPhoneOrderPlaced({
    id: orderId, customer_name, customer_phone: noPhone ? '' : phoneDigits,
    restaurant_name: restaurant.name, pickup_code: pickupCode, total, payLink: payMethod === 'link' && !freeOrder, cash: payMethod === 'cash' && !freeOrder,
  }).catch(() => {});
  // Orders taken by the phone assistant arrive with nobody at the screen, so the restaurant
  // gets the same new-order text and email as for an app order. Staff-entered ones do not.
  if (body.notify_restaurant) {
    sms.notifyRestaurantNewOrder(
      { pickup_code: pickupCode, items, total, customer_name, note, location_name: restaurant.name, order_type: type },
      restaurant.notification_phone,
    ).catch(() => {});
    email.notifyRestaurantNewOrder(
      { pickup_code: pickupCode, items, total, customer_name, customer_phone: noPhone ? '' : phoneDigits, note, order_type: type },
      restaurant.notification_email,
      restaurant.name,
    ).catch(() => {});
  }
  clover.pushOrder({
    pickup_code: pickupCode, items, subtotal, tax, service_fee, total,
    customer_name, note, restaurant_name: restaurant.name, restaurant_id: restaurant.id, order_type: type, unpaid: !freeOrder, pay_method: payMethod,
  }).then(cid => {
    if (typeof cid === 'string') db.prepare('UPDATE orders SET clover_order_id = ? WHERE id = ?').run(cid, orderId);
  }).catch(() => {});

  return { status: 201, json: { id: orderId, pickup_code: pickupCode, subtotal, tax, service_fee, total, items, status: 'preparing', payment_status: freeOrder ? 'paid' : 'unpaid', source: 'phone', pay_method: freeOrder ? 'reward' : payMethod,
    restaurant_id: restaurant.id, restaurant_name: restaurant.name, wait: restaurant.delivery_time || '' } };
}

app.post('/api/merchants/:id/phone-orders', auth.authMiddleware, requireBrandAccess, (req, res) => {
  const restaurant = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  if (!restaurant) return res.status(404).json({ error: 'Restaurant not found' });
  const out = createPhoneOrder(restaurant, req.body || {});
  res.status(out.status).json(out.json);
});

// ---- Phone assistant API: a voice agent sends the order in plain words ----
// The restaurant creates a key in Settings. The agent sends it as
// "Authorization: Bearer <key>" (or the X-Agent-Key header).
app.post('/api/merchants/:id/agent-key', auth.authMiddleware, requireRestaurantOwnership, (req, res) => {
  res.json({ key: agentApi.createKey(req.params.id) });
});
app.delete('/api/merchants/:id/agent-key', auth.authMiddleware, requireRestaurantOwnership, (req, res) => {
  agentApi.removeKey(req.params.id);
  res.json({ ok: true });
});
// GET with ?location=&caller_phone= or POST with the same two fields in the body.
// With the caller's number, the reply also says who they are and what they ordered last time.
const agentMenu = (req, res) => {
  const restaurant = agentApi.restaurantForKey(req);
  if (!restaurant) return res.status(401).json({ error: 'Missing or wrong assistant key' });
  const q = { ...(req.query || {}), ...(req.body || {}) };
  res.json(agentApi.menuFor(restaurant, q.location, q.caller_phone || q.phone));
};
app.get('/api/agent/menu', agentMenu);
app.post('/api/agent/menu', agentMenu);
app.post('/api/agent/orders', (req, res) => {
  const restaurant = agentApi.restaurantForKey(req);
  if (!restaurant) return res.status(401).json({ error: 'Missing or wrong assistant key' });
  const out = agentApi.placeOrder(restaurant, req.body || {}, createPhoneOrder);
  res.status(out.error ? 400 : 201).json(out);
});

// Staff confirm a phone order was paid (card tapped on the terminal)
app.post('/api/orders/:id/mark-paid', auth.authMiddleware, (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.restaurant_id !== req.merchant.restaurantId) {
    return res.status(403).json({ error: 'You do not have access to this order' });
  }
  const how = ['cash', 'tap'].includes(req.body && req.body.method) ? req.body.method : null;
  db.prepare("UPDATE orders SET payment_status = 'paid_in_store', pay_method = COALESCE(?, pay_method) WHERE id = ?").run(how, order.id);
  rewards.award(order.id);
  res.json({ id: order.id, payment_status: 'paid_in_store', pay_method: how || order.pay_method });
});

// Staff tell the customer how long this order will take
app.patch('/api/orders/:id/eta', auth.authMiddleware, (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.restaurant_id !== req.merchant.restaurantId) return res.status(403).json({ error: 'You do not have access to this order' });
  const minutes = Math.max(1, Math.min(180, parseInt(req.body && req.body.minutes, 10) || 0));
  if (!minutes) return res.status(400).json({ error: 'Choose a time' });
  db.prepare("UPDATE orders SET eta_minutes = ?, eta_set_at = datetime('now') WHERE id = ?").run(minutes, order.id);
  res.json({ id: order.id, eta_minutes: minutes });
});

// Update order status (e.g. staff marking as ready / picked up)
app.patch('/api/orders/:id/status', auth.authMiddleware, (req, res) => {
  const { status } = req.body;
  const allowed = ['preparing', 'ready', 'picked_up', 'confirmed', 'out_for_delivery', 'delivered', 'cancelled'];
  if (!allowed.includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.restaurant_id !== req.merchant.restaurantId) {
    return res.status(403).json({ error: 'You do not have access to this order' });
  }

  const now = new Date().toISOString();
  const readyAt = status === 'ready' ? now : order.ready_at;
  const pickedUpAt = status === 'picked_up' ? now : order.picked_up_at;

  db.prepare(`
    UPDATE orders SET status = ?, ready_at = ?, picked_up_at = ? WHERE id = ?
  `).run(status, readyAt, pickedUpAt, req.params.id);

  const updated = db.prepare(`
    SELECT o.*, r.name as restaurant_name FROM orders o
    JOIN restaurants r ON o.restaurant_id = r.id WHERE o.id = ?
  `).get(req.params.id);
  updated.items = JSON.parse(updated.items);

  if (status === 'cancelled') rewards.reverse(req.params.id);
  // Send SMS when order is ready
  if (status === 'ready' && updated.customer_phone) {
    const rw = rewards.forOrder(updated);
    sms.notifyOrderReady({ ...updated, rewards: rw }).catch(() => {});
  }

  res.json(updated);
});

// Get all walk-up orders for staff / kitchen view (pickup AND dine-in)
app.get('/api/pickup-orders', auth.authMiddleware, async (req, res) => {
  // Safety net: if a customer paid but closed the page before the final
  // confirm call, the order can be stuck in awaiting_payment. Reconcile the
  // few most recent ones against Stripe and release any that actually paid.
  try {
    const stuck = db.prepare(`
      SELECT o.id as order_id, p.id as payment_id, p.stripe_payment_intent as provider_payment_id
      FROM orders o JOIN payments p ON p.order_id = o.id
      WHERE o.restaurant_id = ? AND o.status = 'awaiting_payment'
        AND o.created_at >= datetime('now', '-12 hours')
      LIMIT 5
    `).all(req.merchant.restaurantId);
    for (const row of stuck) {
      if (!row.provider_payment_id || String(row.provider_payment_id).startsWith('dev_')) continue;
      const last = reconcileCheckedAt.get(row.payment_id) || 0;
      if (Date.now() - last < 60 * 1000) continue;
      reconcileCheckedAt.set(row.payment_id, Date.now());
      if (reconcileCheckedAt.size > 5000) reconcileCheckedAt.clear();
      const check = await payments.confirmPayment(row.provider_payment_id).catch(() => null);
      if (check && check.success && check.status === 'succeeded') {
        db.prepare("UPDATE payments SET status = 'succeeded' WHERE id = ?").run(row.payment_id);
        releasePaidOrder(row.order_id, row.payment_id, 'reconcile');
      }
    }
  } catch (e) { console.warn('[reconcile] skipped:', e.message); }

  const orders = db.prepare(`
    SELECT o.*, r.name as restaurant_name
    FROM orders o
    JOIN restaurants r ON o.restaurant_id = r.id
    WHERE o.order_type IN ('pickup', 'dinein')
      AND o.status NOT IN ('picked_up', 'cancelled', 'awaiting_payment')
      AND o.created_at >= datetime('now', '-12 hours')
      AND o.restaurant_id = ?
    ORDER BY o.created_at DESC  -- newest orders first on the live queue
  `).all(req.merchant.restaurantId);
  orders.forEach(o => { o.items = JSON.parse(o.items); });
  res.json(orders);
});

// Get order by ID (includes queue position + ETA for pickup orders)
app.get('/api/orders/:id', (req, res) => {
  const order = db.prepare(`
    SELECT o.*, r.name as restaurant_name, r.image as restaurant_image, r.prep_minutes as restaurant_prep_minutes, r.delivery_time as restaurant_wait, COALESCE(NULLIF(r.contact_phone, ''), r.notification_phone) as restaurant_phone
    FROM orders o
    JOIN restaurants r ON o.restaurant_id = r.id
    WHERE o.id = ?
  `).get(req.params.id);

  if (!order) {
    return res.status(404).json({ error: 'Order not found' });
  }

  order.items = JSON.parse(order.items);

  if ((order.order_type === 'pickup' || order.order_type === 'dinein') && order.status === 'preparing') {
    const ahead = db.prepare(`
      SELECT COUNT(*) as cnt FROM orders
      WHERE order_type IN ('pickup', 'dinein')
        AND status = 'preparing'
        AND restaurant_id = ?
        AND created_at < ?
        AND created_at >= datetime(?, '-90 minutes')
    `).get(order.restaurant_id, order.created_at, order.created_at);
    // Only orders from the last 90 minutes count as "ahead": old orders that were
    // never marked ready used to pile up here and pin every estimate at 45 minutes
    order.queue_position = (ahead?.cnt || 0) + 1;
    const aheadCount = order.queue_position - 1;
    const sinceMin = (iso) => Math.max(0, (Date.now() - new Date(String(iso).replace(' ', 'T') + (String(iso).endsWith('Z') ? '' : 'Z')).getTime()) / 60000);
    const wait = String(order.restaurant_wait || '').match(/(\d+)\D+(\d+)|(\d+)/);
    if (order.eta_minutes > 0 && order.eta_set_at) {
      // The restaurant set a time for this order: count down from it
      order.estimated_minutes = Math.max(1, Math.round(order.eta_minutes - sinceMin(order.eta_set_at)));
      order.eta_by_restaurant = true;
    } else if (wait) {
      // The restaurant's own wait time (Settings / Orders screen), counting down, a little longer when busy
      const lo = parseInt(wait[1] || wait[3], 10), hi = parseInt(wait[2] || wait[3], 10);
      const target = Math.min(hi + 10, Math.round((lo + hi) / 2) + aheadCount * 2);
      order.estimated_minutes = Math.max(2, Math.round(target - sinceMin(order.created_at)));
    } else {
      // No wait time set: dish-aware guess (drinks fast, food longer) + 3 min per order ahead
      order.estimated_minutes = Math.min(45, estimatePrepMinutes(order.items) + aheadCount * 3);
    }
  } else if (order.order_type === 'pickup' && order.status === 'ready') {
    order.queue_position = 0;
    order.estimated_minutes = 0;
  }

  order.rewards = rewards.forOrder(order);
  // Minimize exposed PII on this public-by-link endpoint
  if (order.customer_phone) {
    order.customer_phone = '•••••' + String(order.customer_phone).slice(-4);
  }

  res.json(order);
});

// Rewards balance for a phone number at a restaurant (POST so it is rate limited)
const rewardsLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 40, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests, try again shortly' } });
app.post('/api/rewards/balance', rewardsLimiter, (req, res) => {
  const restaurant = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(String(req.body.restaurant_id || ''));
  const sum = restaurant ? rewards.summary(restaurant, req.body.phone) : null;
  if (!sum) return res.json({ enabled: false });
  res.json({ ...sum, items: sum.can_claim ? rewards.eligibleItems(restaurant) : [] });
});

// Customer-initiated cancel: within 5 minutes, while still preparing.
// Auto-refunds the Stripe payment in full. (Order id is an unguessable UUID,
// so only the device that placed the order can reach it.)
app.post('/api/orders/:id/cancel', orderLimiter, async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (!['preparing', 'awaiting_payment'].includes(order.status)) {
    return res.status(409).json({ error: 'This order is already being completed and can no longer be cancelled. Please contact the restaurant.' });
  }
  const ageMin = (Date.now() - new Date(order.created_at.replace(' ', 'T') + 'Z').getTime()) / 60000;
  if (ageMin > 5) {
    return res.status(409).json({ error: 'The 5-minute cancel window has passed. Please contact the restaurant.' });
  }

  let refunded = false;
  if (order.payment_status === 'paid' && order.payment_id) {
    const pay = db.prepare('SELECT * FROM payments WHERE id = ?').get(order.payment_id);
    if (pay && pay.stripe_payment_intent) {
      const result = await payments.refundPayment(pay.stripe_payment_intent);
      if (!result.success) {
        return res.status(502).json({ error: 'Refund failed — please contact the restaurant to cancel.' });
      }
      refunded = true;
      db.prepare("UPDATE payments SET status = 'refunded', refunded_cents = ? WHERE id = ?").run(result.amount || Math.round(order.total * 100), order.payment_id);
    }
  }
  db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(order.id);
  rewards.reverse(order.id);

  // Let the restaurant know so the kitchen stops making it
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(order.restaurant_id);
  if (r) {
    sms.notifyRestaurantNewOrder(
      { pickup_code: order.pickup_code, items: `CANCELLED by customer${refunded ? ' (refunded)' : ''}`, total: order.total, customer_name: order.customer_name, note: 'ORDER CANCELLED — do not prepare', location_name: r.name },
      r.notification_phone,
    ).catch(() => {});
  }

  res.json({ ok: true, refunded });
});

// Clover connection test (merchant-only)
app.get('/api/clover/test', auth.authMiddleware, async (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.merchant.restaurantId);
  res.json(await clover.testConnection(r));
});

// ---- Customer accounts (mobile app) -------------------------------------
app.post('/api/customers/register', authLimiter, (req, res) => {
  const r = auth.registerCustomer(req.body || {});
  if (r.error) return res.status(400).json({ error: r.error });
  res.status(201).json(r);
});

app.post('/api/customers/login', authLimiter, (req, res) => {
  const { email, password } = req.body || {};
  const r = auth.loginCustomer(email, password);
  if (r.error) return res.status(401).json({ error: r.error });
  res.json(r);
});

const oauth = require('./oauth');
app.get('/api/auth/social-config', (req, res) => res.json(oauth.publicConfig()));

app.post('/api/customers/social', authLimiter, async (req, res) => {
  const { provider, idToken, name } = req.body || {};
  try {
    const ident = await oauth.verifyIdToken(provider, idToken);
    res.json(auth.socialCustomer(provider, ident, { name }));
  } catch (e) {
    console.warn('[social-login]', provider, e.message);
    res.status(401).json({ error: 'Sign-in failed — please try again' });
  }
});

// Saved cards: a short-lived session that lets checkout show this customer's cards
app.post('/api/payments/customer-session', auth.customerAuth, async (req, res) => {
  if (!payments.savedCardsEnabled()) return res.json({ enabled: false });
  try {
    const scid = await payments.ensureStripeCustomer(req.customer);
    if (scid !== req.customer.stripe_customer_id) db.prepare('UPDATE customers SET stripe_customer_id = ? WHERE id = ?').run(scid, req.customer.id);
    res.json({ enabled: true, customerSessionClientSecret: await payments.createCustomerSession(scid) });
  } catch (e) {
    console.warn('[saved-cards] session failed:', e.message);
    res.json({ enabled: false });
  }
});

app.get('/api/customers/me', auth.customerAuth, (req, res) => {
  res.json({ customer: auth.customerPublic(req.customer) });
});

// Rewards tab: where this customer has points
app.get('/api/customers/me/rewards', auth.customerAuth, (req, res) => {
  res.json(rewards.wallet(req.customer));
});

app.patch('/api/customers/me', auth.customerAuth, (req, res) => {
  const name = req.body.name !== undefined ? String(req.body.name).trim().slice(0, 60) : req.customer.name;
  const phone = req.body.phone !== undefined ? String(req.body.phone).replace(/\D/g, '').slice(-10) : req.customer.phone;
  if (!name) return res.status(400).json({ error: 'Name is required' });
  if (phone && phone.length !== 10) return res.status(400).json({ error: 'Phone number must be 10 digits' });
  db.prepare('UPDATE customers SET name = ?, phone = ? WHERE id = ?').run(name, phone, req.customer.id);
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.customer.id);
  res.json({ customer: auth.customerPublic(c) });
});

// Account deletion (App Store guideline 5.1.1(v)). Order records stay for
// tax/accounting but are detached from the account.
app.delete('/api/customers/me', auth.customerAuth, (req, res) => {
  const row = db.prepare('SELECT stripe_customer_id FROM customers WHERE id = ?').get(req.customer.id);
  if (row && row.stripe_customer_id) payments.deleteStripeCustomer(row.stripe_customer_id);
  db.prepare('UPDATE orders SET customer_id = NULL WHERE customer_id = ?').run(req.customer.id);
  db.prepare('DELETE FROM customers WHERE id = ?').run(req.customer.id);
  res.json({ ok: true });
});

app.get('/api/customers/me/orders', auth.customerAuth, (req, res) => {
  const orders = db.prepare(`
    SELECT o.id, o.pickup_code, o.status, o.total, o.items, o.created_at, o.order_type,
           r.name as restaurant_name, r.image as restaurant_image
    FROM orders o JOIN restaurants r ON o.restaurant_id = r.id
    WHERE o.customer_id = ? AND o.status != 'awaiting_payment'
    ORDER BY o.created_at DESC LIMIT 50
  `).all(req.customer.id);
  orders.forEach(o => { try { o.items = JSON.parse(o.items); } catch { o.items = []; } });
  res.json(orders);
});

// Order history for ONE device: returns only the explicitly requested ids
// (UUIDs are unguessable, so a device can only ever fetch its own orders)
app.get('/api/orders', (req, res) => {
  const ids = String(req.query.ids || '')
    .split(',')
    .map(x => x.trim())
    .filter(x => /^[0-9a-f-]{36}$/i.test(x))
    .slice(0, 20);
  if (!ids.length) return res.json([]);
  const placeholders = ids.map(() => '?').join(',');
  const orders = db.prepare(`
    SELECT o.*, r.name as restaurant_name, r.image as restaurant_image
    FROM orders o
    JOIN restaurants r ON o.restaurant_id = r.id
    WHERE o.id IN (${placeholders})
    ORDER BY o.created_at DESC
  `).all(...ids);
  orders.forEach(o => { o.items = JSON.parse(o.items); });
  res.json(orders);
});

// Public order-status board for an in-store screen: codes + first names only
app.get('/api/restaurants/:id/board', (req, res) => {
  const rows = db.prepare(`
    SELECT pickup_code, customer_name, status FROM orders
    WHERE restaurant_id = ? AND order_type IN ('pickup', 'dinein')
      AND status IN ('preparing', 'ready')
      AND created_at >= datetime('now', '-12 hours')
    ORDER BY created_at ASC
  `).all(req.params.id);
  res.json(rows.map(r => ({
    code: r.pickup_code,
    name: (r.customer_name || '').trim().split(/\s+/)[0] || '',
    status: r.status,
  })));
});

// --- AI Drive-through voice agent ----------------------------------------

// Start a new voice ordering session (optionally scoped to a restaurant for kiosk mode)
app.post('/api/agent/session', (req, res) => {
  const { restaurantId } = req.body || {};
  const sessionId = uuidv4();
  const opts = restaurantId ? { restaurantId } : {};
  const session = agent.getSession(sessionId, opts);
  session.orderType = req.body && req.body.orderType === 'dinein' ? 'dinein' : 'pickup'; // chosen on the kiosk
  const { reply } = agent.handleTurn(session, '');
  if (llmAgent.available()) {
    // Give the LLM the greeting so the conversation has a consistent start
    session.llmHistory = [
      { role: 'user', content: '(customer walked up)' },
      { role: 'assistant', content: JSON.stringify({ say: reply, restaurant_id: session.restaurant?.id || null, items: [], customer_name: null, phone: null, confirmed: false }) },
    ];
  }
  res.json({ sessionId, reply, state: publicState(session), kioskMode: session.kioskMode });
});

// Send a user utterance; get the agent's reply back
app.post('/api/agent/message', async (req, res) => {
  const { sessionId, message } = req.body;
  if (!sessionId || !agent.sessions.has(sessionId)) {
    return res.status(404).json({ error: 'Unknown session. Start a new one.' });
  }
  const session = agent.getSession(sessionId);
  let result;
  if (llmAgent.available()) {
    try {
      result = await llmAgent.turn(session, message || '');
    } catch (e) {
      console.error('LLM agent failed, using rule-based fallback:', e.message);
      result = agent.handleTurn(session, message || '');
    }
  } else {
    result = agent.handleTurn(session, message || '');
  }

  // Special sentinel: agent wants to actually place the order now.
  if (result.reply === '__PLACE_ORDER__') {
    const { subtotal, tax, serviceFee, total, platformFee } = agent.summarize(session);
    const orderId = uuidv4();
    const pickupCode = generatePickupCode(session.name, session.restaurant.id);
    db.prepare(`
      INSERT INTO orders (
        id, restaurant_id, items, subtotal, delivery_fee, tax, service_fee, total,
        delivery_address, order_type, pickup_code, customer_name, customer_phone, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'preparing')
    `).run(
      orderId, session.restaurant.id, JSON.stringify(session.items),
      subtotal, 0, tax, serviceFee, total, '', session.orderType === 'dinein' ? 'dinein' : 'pickup', pickupCode,
      session.name, session.phone,
    );
    if (platformFee > 0) db.prepare('UPDATE orders SET platform_fee = ? WHERE id = ?').run(platformFee, orderId);
    session.stage = 'placed';
    session.orderId = orderId;
    session.pickupCode = pickupCode;

    // Send SMS confirmation
    sms.notifyOrderPlaced({
      customer_name: session.name,
      customer_phone: session.phone,
      restaurant_name: session.restaurant.name,
      pickup_code: pickupCode,
    }).catch(() => {});

    // Text the restaurant too
    const freshRestaurant = db.prepare('SELECT name, notification_phone, notification_email FROM restaurants WHERE id = ?').get(session.restaurant.id);
    sms.notifyRestaurantNewOrder(
      { pickup_code: pickupCode, items: session.items, total, customer_name: session.name, location_name: freshRestaurant?.name },
      freshRestaurant?.notification_phone,
    ).catch(() => {});
    email.notifyRestaurantNewOrder(
      { pickup_code: pickupCode, items: session.items, total, customer_name: session.name, customer_phone: session.phone },
      freshRestaurant?.notification_email,
      freshRestaurant?.name,
    ).catch(() => {});

    const confirmationReply = result.spokenConfirmation
      ? `${result.spokenConfirmation} Your pickup code is ${pickupCode.split('').join(' ')}.`
      : `Awesome, you're all set ${session.name}! Your pickup code is ${pickupCode.split('').join(' ')}. ` +
        `We'll send a text to your phone when your food is ready. ` +
        `Just walk up and show your code. Enjoy!`;
    return res.json({
      reply: confirmationReply,
      state: publicState(session),
      orderId,
      pickupCode,
    });
  }

  res.json({ reply: result.reply, state: publicState(session), upsell: result.upsell || null });
});

function publicState(s) {
  return {
    stage: s.stage,
    restaurant: s.restaurant ? { id: s.restaurant.id, name: s.restaurant.name, image: s.restaurant.image } : null,
    items: s.items,
    name: s.name,
    phone: s.phone,
    orderId: s.orderId,
    pickupCode: s.pickupCode,
    kioskMode: s.kioskMode,
  };
}

// Get restaurant info for kiosk display
app.get('/api/restaurants/:id/kiosk', (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  const menuItems = db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? AND available != 0 ORDER BY popular DESC, name ASC').all(req.params.id);
  const popular = menuItems.filter(m => m.popular);
  res.json({ restaurant: r, menuItems, popular });
});

// Update restaurant drive-thru config (admin onboarding)
app.patch('/api/restaurants/:id/config', auth.authMiddleware, requireRestaurantOwnership, (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });

  const { greeting, supported_languages, default_language, agent_voice, pickup_instructions, drive_thru_enabled, prep_minutes, delivery_time, notification_phone } = req.body;
  const fields = [];
  const values = [];

  if (greeting !== undefined) { fields.push('greeting = ?'); values.push(greeting); }
  if (supported_languages !== undefined) { fields.push('supported_languages = ?'); values.push(supported_languages); }
  if (default_language !== undefined) { fields.push('default_language = ?'); values.push(default_language); }
  if (agent_voice !== undefined) { fields.push('agent_voice = ?'); values.push(agent_voice); }
  if (pickup_instructions !== undefined) { fields.push('pickup_instructions = ?'); values.push(pickup_instructions); }
  if (drive_thru_enabled !== undefined) { fields.push('drive_thru_enabled = ?'); values.push(drive_thru_enabled ? 1 : 0); }
  if (prep_minutes !== undefined) { fields.push('prep_minutes = ?'); values.push(Math.max(1, Math.min(180, parseInt(prep_minutes, 10) || 15))); }
  if (delivery_time !== undefined) { fields.push('delivery_time = ?'); values.push(String(delivery_time).slice(0, 30)); }
  if (req.body.open_time !== undefined) { fields.push('open_time = ?'); values.push(schedule.cleanTime(req.body.open_time)); }
  if (req.body.close_time !== undefined) { fields.push('close_time = ?'); values.push(schedule.cleanTime(req.body.close_time)); }
  if (notification_phone !== undefined) { fields.push('notification_phone = ?'); values.push(String(notification_phone).replace(/[^\d+]/g, '').slice(0, 20)); }
  if (req.body.image !== undefined) { fields.push('image = ?'); values.push(String(req.body.image).slice(0, 500)); }
  if (req.body.notification_email !== undefined) { fields.push('notification_email = ?'); values.push(String(req.body.notification_email).trim().slice(0, 120)); }
  if (req.body.clover_mid !== undefined) { fields.push('clover_mid = ?'); values.push(String(req.body.clover_mid).trim().replace(/[^A-Za-z0-9]/g, '').slice(0, 20)); }
  if (req.body.clover_token !== undefined && String(req.body.clover_token).trim() !== '••••••') { fields.push('clover_token = ?'); values.push(String(req.body.clover_token).trim().slice(0, 200)); }
  if (req.body.name !== undefined && String(req.body.name).trim()) { fields.push('name = ?'); values.push(String(req.body.name).trim().slice(0, 80)); }
  if (req.body.address !== undefined) { fields.push('address = ?'); values.push(String(req.body.address).slice(0, 160)); }
  if (req.body.accept_cash !== undefined) { fields.push('accept_cash = ?'); values.push(req.body.accept_cash ? 1 : 0); }
  if (req.body.rewards_enabled !== undefined) { fields.push('rewards_enabled = ?'); values.push(req.body.rewards_enabled ? 1 : 0); }
  if (req.body.rewards_points !== undefined) { fields.push('rewards_points = ?'); values.push(Math.max(1, Math.min(10000, parseInt(req.body.rewards_points, 10) || 30))); }
  if (req.body.rewards_label !== undefined) { fields.push('rewards_label = ?'); values.push(String(req.body.rewards_label).trim().slice(0, 40) || 'Free item'); }
  if (req.body.rewards_category !== undefined) { fields.push('rewards_category = ?'); values.push(String(req.body.rewards_category).trim().slice(0, 60)); }
  if (req.body.rewards_max_value !== undefined) { fields.push('rewards_max_value = ?'); values.push(Math.max(1, Math.min(100, parseFloat(req.body.rewards_max_value) || 4.5))); }
  if (req.body.contact_phone !== undefined) { fields.push('contact_phone = ?'); values.push(String(req.body.contact_phone).replace(/[^\d+]/g, '').slice(0, 20)); }
  if (req.body.appthru_fee_payer !== undefined) { fields.push('appthru_fee_payer = ?'); values.push(req.body.appthru_fee_payer === 'customer' ? 'customer' : 'restaurant'); }
  if (req.body.processing_fee_payer !== undefined) { fields.push('processing_fee_payer = ?'); values.push(req.body.processing_fee_payer === 'restaurant' ? 'restaurant' : 'appthru'); }

  if (!fields.length) return res.status(400).json({ error: 'No fields to update' });

  values.push(req.params.id);
  db.prepare(`UPDATE restaurants SET ${fields.join(', ')} WHERE id = ?`).run(...values);

  const updated = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  res.json(merchantRestaurant(updated));
});

// Private settings for the restaurant's own dashboard (token never returned)
function merchantRestaurant(r) {
  const out = { ...r };
  out.clover_connected = Boolean(r.clover_mid && r.clover_token);
  out.clover_token = r.clover_token ? '••••••' : '';
  out.agent_key_set = Boolean(r.agent_key_hash);
  delete out.agent_key_hash;
  return out;
}

app.get('/api/merchants/:id/settings', auth.authMiddleware, requireRestaurantOwnership, (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  res.json(merchantRestaurant(r));
});

app.get('/api/merchants/:id/clover/test', auth.authMiddleware, requireRestaurantOwnership, async (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  res.json(await clover.testConnection(r));
});

// --- Natural voice (ElevenLabs) --------------------------------------------

const voiceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300, // a kiosk conversation makes many short calls
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Voice service is busy, please try again shortly' },
});

// Lets the kiosk know whether to use natural voice or the browser fallback
app.get('/api/voice/status', (req, res) => {
  res.json({ tts: voice.available(), stt: voice.available() });
});

app.post('/api/voice/tts', voiceLimiter, async (req, res) => {
  if (!voice.available()) return res.status(503).json({ error: 'Natural voice not configured' });
  const { text } = req.body || {};
  if (!text || typeof text !== 'string' || text.length > 600) {
    return res.status(400).json({ error: 'text (max 600 chars) is required' });
  }
  try {
    const audio = await voice.tts(text);
    res.set('Content-Type', 'audio/mpeg');
    res.set('Cache-Control', 'no-store');
    res.send(audio);
  } catch (e) {
    console.error(e.message);
    res.status(502).json({ error: 'Voice generation failed' });
  }
});

app.post('/api/voice/stt', voiceLimiter, express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '10mb' }), async (req, res) => {
  if (!voice.available()) return res.status(503).json({ error: 'Speech recognition not configured' });
  if (!req.body || !req.body.length) return res.status(400).json({ error: 'Audio body required' });
  try {
    const result = await voice.stt(req.body, req.headers['content-type'] || 'audio/webm');
    res.json(result);
  } catch (e) {
    console.error(e.message);
    res.status(502).json({ error: 'Speech recognition failed' });
  }
});

// --- Menu import (pre-fills the menu editor during registration) ----------

// Import from a public menu web page (or a direct PDF link)
app.post('/api/menu-import/url', importLimiter, async (req, res) => {
  const { url } = req.body || {};
  if (!url) return res.status(400).json({ error: 'url is required' });
  try {
    const result = await menuImport.importFromUrl(url);
    if (!result.items.length) {
      return res.status(422).json({ error: 'No menu items with prices found on that page. Try a page that lists dishes with prices, or upload a PDF.' });
    }
    res.json(result);
  } catch (e) {
    res.status(422).json({ error: e.name === 'AbortError' ? 'That page took too long to load' : e.message });
  }
});

// Import from an uploaded PDF (raw application/pdf body, max 15 MB)
app.post('/api/menu-import/pdf', importLimiter, express.raw({ type: 'application/pdf', limit: '15mb' }), async (req, res) => {
  if (!req.body || !req.body.length) return res.status(400).json({ error: 'Send the PDF file as the request body with Content-Type: application/pdf' });
  try {
    const result = await menuImport.importFromPdf(req.body);
    if (!result.items.length) {
      return res.status(422).json({ error: 'No menu items with prices found in that PDF. If it\'s a scanned image, type the menu in manually for now.' });
    }
    res.json(result);
  } catch (e) {
    res.status(422).json({ error: 'Could not read that PDF: ' + e.message });
  }
});

// --- Merchant registration (like Uber Eats / DoorDash merchant signup) ----

// Register a new restaurant + menu
app.post('/api/merchants/register', authLimiter, (req, res) => {
  const {
    name, cuisine, description, address, image,
    delivery_time, delivery_fee, min_order,
    greeting, pickup_instructions, menuItems,
    email: email_, password,
  } = req.body;

  if (!name || !cuisine) {
    return res.status(400).json({ error: 'Restaurant name and cuisine are required' });
  }

  const restaurantId = uuidv4();
  db.prepare(`
    INSERT INTO restaurants (
      id, name, image, cuisine, rating, delivery_time, delivery_fee,
      min_order, address, description, featured, greeting, pickup_instructions,
      drive_thru_enabled
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1)
  `).run(
    restaurantId,
    name,
    image || 'https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=800',
    cuisine,
    4.5,
    delivery_time || '15-25 min',
    delivery_fee ?? 2.99,
    min_order ?? 10,
    address || '',
    description || '',
    greeting || '',
    pickup_instructions || '',
  );
  // New restaurants pay their own card processing fees (same as on their terminal)
  db.prepare("UPDATE restaurants SET processing_fee_payer = 'restaurant' WHERE id = ?").run(restaurantId);
  // Held for approval when an approver is set up; otherwise live at once (as before)
  const pending = approvalOn();
  db.prepare('UPDATE restaurants SET approved = ? WHERE id = ?').run(pending ? 0 : 1, restaurantId);

  // Add menu items (skip items with no name or invalid price)
  if (menuItems && menuItems.length) {
    const stmt = db.prepare(`
      INSERT INTO menu_items (id, restaurant_id, name, description, price, image, category, popular, options)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const item of menuItems) {
      const price = parseFloat(item.price);
      if (!item.name || !item.name.trim() || !price || price <= 0) continue;
      stmt.run(
        uuidv4(),
        restaurantId,
        item.name.trim(),
        item.description || '',
        price,
        item.image || '',
        item.category || 'Main',
        item.popular ? 1 : 0,
        cleanOptions(item.options),
      );
    }
  }

  const restaurant = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restaurantId);
  const items = db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ?').all(restaurantId);

  // Create merchant account if email + password provided
  let authResult = null;
  if (email_ && password) {
    authResult = auth.registerMerchant(email_, password, restaurantId);
    if (authResult.error) {
      return res.status(409).json({ error: authResult.error });
    }
  }

  if (pending) {
    const token = require('jsonwebtoken').sign({ approve: restaurantId }, process.env.JWT_SECRET || 'app-thru-dev-secret-change-in-production', { expiresIn: '60d' });
    const link = `${PUBLIC_URL}/api/admin/approve?token=${token}`;
    console.log(`[approve] new sign-up waiting: ${name} (${restaurantId}) - approve link: ${link}`);
    email.sendEmail(ADMIN_EMAIL, `New restaurant waiting for approval: ${name}`,
      `<h2 style="margin:0 0 8px">${esc(name)}</h2><p>${esc(cuisine)}${address ? ' · ' + esc(address) : ''}</p><p>Signed up by: ${esc(email_ || 'no email given')}</p><p>Menu items: ${items.length}</p><p><a href="${link}" style="display:inline-block;background:#141414;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:700">Approve this restaurant</a></p><p style="color:#777;font-size:13px">Until you approve it, customers cannot see it. To decline, do nothing.</p>`).catch(() => {});
  }

  res.status(201).json({
    pending,
    restaurant: db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restaurantId),
    menuItems: items,
    merchant: authResult?.merchant || null,
    token: authResult?.token || null,
    links: {
      kiosk: `/kiosk/${restaurantId}`,
      admin: `/admin/${restaurantId}`,
      kitchen: '/kitchen',
    },
  });
});

// Update menu items for a restaurant
app.put('/api/restaurants/:id/menu', auth.authMiddleware, requireRestaurantOwnership, (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });

  const { menuItems } = req.body;
  if (!menuItems) return res.status(400).json({ error: 'menuItems required' });

  // Remove old items and replace. Sugar/extras choices are kept for items that keep their name.
  const keptMods = new Map(db.prepare("SELECT lower(name) AS n, modifiers FROM menu_items WHERE restaurant_id = ? AND modifiers IS NOT NULL AND modifiers != ''").all(req.params.id).map(x => [x.n, x.modifiers]));
  db.prepare('DELETE FROM menu_items WHERE restaurant_id = ?').run(req.params.id);
  const stmt = db.prepare(`
    INSERT INTO menu_items (id, restaurant_id, name, description, price, image, category, popular, options)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const item of menuItems) {
    stmt.run(
      item.id || uuidv4(),
      req.params.id,
      item.name,
      item.description || '',
      item.price || 0,
      item.image || '',
      item.category || 'Main',
      item.popular ? 1 : 0,
      cleanOptions(item.options),
    );
  }
  for (const [n, m] of keptMods) db.prepare('UPDATE menu_items SET modifiers = ? WHERE restaurant_id = ? AND lower(name) = ?').run(m, req.params.id, n);

  const items = db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ?').all(req.params.id);
  res.json(items);
});

// Full menu for the merchant portal (includes sold-out items)
// The signed-in restaurant plus its other locations (for the phone-order store picker)
app.get('/api/merchants/:id/locations', auth.authMiddleware, requireRestaurantOwnership, (req, res) => {
  const me = db.prepare('SELECT id, name, address, delivery_time, brand_key FROM restaurants WHERE id = ?').get(req.params.id);
  if (!me) return res.status(404).json({ error: 'Restaurant not found' });
  const rows = me.brand_key
    ? db.prepare('SELECT id, name, address, delivery_time FROM restaurants WHERE brand_key = ? ORDER BY name ASC').all(me.brand_key)
    : [me];
  res.json(rows.map(r => ({ id: r.id, name: r.name, label: String(r.name).split(/\s+[—–-]\s+/)[1] || r.name, address: r.address || '', wait: r.delivery_time || '', mine: r.id === me.id })));
});

app.get('/api/merchants/:id/menu', auth.authMiddleware, requireBrandAccess, (req, res) => {
  const items = db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? ORDER BY category, name').all(req.params.id);
  res.json(items);
});

// Mark an item sold out / available (86 it)
app.patch('/api/menu-items/:itemId/availability', auth.authMiddleware, (req, res) => {
  const item = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(req.params.itemId);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (item.restaurant_id !== req.merchant.restaurantId) {
    return res.status(403).json({ error: 'You do not have access to this item' });
  }
  const available = req.body.available ? 1 : 0;
  db.prepare('UPDATE menu_items SET available = ? WHERE id = ?').run(available, req.params.itemId);
  res.json({ id: item.id, available });
});

// Accounting export: this location's orders as CSV (open in Excel)
// Full order history (JSON) for the merchant portal
app.get('/api/merchants/:id/orders', auth.authMiddleware, requireRestaurantOwnership, (req, res) => {
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 200));
  const orders = db.prepare(`
    SELECT id, pickup_code, customer_name, items, subtotal, tax, service_fee, total,
           status, payment_status, order_type, note, source, pay_method, created_at, ready_at, picked_up_at
    FROM orders
    WHERE restaurant_id = ? AND status != 'awaiting_payment'
    ORDER BY created_at DESC
    LIMIT ?
  `).all(req.params.id, limit);
  orders.forEach(o => { try { o.items = JSON.parse(o.items); } catch { o.items = []; } });
  res.json(orders);
});

// ---- Monthly settlement statement (App-Thru <-> restaurant) ----
app.get('/api/merchants/:id/statement', auth.authMiddleware, requireRestaurantOwnership, async (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  try {
    const st = await statement.buildStatement(r, req.query.month);
    res.json(st);
  } catch (e) {
    console.error('[statement]', e.message);
    res.status(500).json({ error: 'Could not build statement' });
  }
});
app.get('/api/merchants/:id/statement.csv', auth.authMiddleware, requireRestaurantOwnership, async (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });
  try {
    const st = await statement.buildStatement(r, req.query.month);
    const safe = r.name.replace(/[^A-Za-z0-9]+/g, '-');
    res.type('text/csv').set('Content-Disposition', `attachment; filename="appthru-statement-${safe}-${st.month}.csv"`).send(statement.statementCsv(st));
  } catch (e) {
    res.status(500).json({ error: 'Could not build statement' });
  }
});

app.get('/api/merchants/:id/orders.csv', auth.authMiddleware, requireRestaurantOwnership, (req, res) => {
  const rows = db.prepare(`
    SELECT created_at, pickup_code, customer_name, status, payment_status,
           subtotal, tax, service_fee, total, items
    FROM orders
    WHERE restaurant_id = ? AND status NOT IN ('awaiting_payment')
    ORDER BY created_at DESC
    LIMIT 5000
  `).all(req.params.id);
  const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const lines = ['date_utc,pickup_code,customer,status,payment_status,subtotal,tax,appthru_fee,total,items'];
  for (const r of rows) {
    let items = '';
    try { items = JSON.parse(r.items).map(i => `${i.quantity}x ${i.name}`).join('; '); } catch {}
    lines.push([r.created_at, r.pickup_code, r.customer_name, r.status, r.payment_status,
      r.subtotal, r.tax, r.service_fee, r.total, items].map(esc).join(','));
  }
  res.type('text/csv').set('Content-Disposition', 'attachment; filename="orders.csv"').send(lines.join('\n'));
});

// Get merchant dashboard stats
// Orders the phone assistant (the AI that answers the restaurant's line) has taken.
// The owner can look at this store, another of their locations, or all of them.
const pacificMidnightUtc = (day) => {
  for (const off of ['-08:00', '-07:00']) {
    const d = new Date(`${day}T00:00:00${off}`);
    if (isNaN(d)) return null;
    const h = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', hour: '2-digit', hour12: false }).format(d);
    if (h === '00' || h === '24') return d;
  }
  return new Date(`${day}T00:00:00-08:00`);
};
const sqlTime = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
app.get('/api/merchants/:id/phone-ai', auth.authMiddleware, requireRestaurantOwnership, (req, res) => {
  const me = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  if (!me) return res.status(404).json({ error: 'Restaurant not found' });
  const locs = me.brand_key ? db.prepare('SELECT id, name FROM restaurants WHERE brand_key = ? AND approved != 0 ORDER BY name ASC').all(me.brand_key) : [{ id: me.id, name: me.name }];
  const want = String(req.query.location || me.id);
  const ids = want === 'all' ? locs.map(l => l.id) : (locs.some(l => l.id === want) ? [want] : [me.id]);

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver' }).format(new Date()); // YYYY-MM-DD
  const isDay = (t) => /^\d{4}-\d{2}-\d{2}$/.test(String(t || ''));
  const to = isDay(req.query.to) ? req.query.to : today;
  let from = isDay(req.query.from) ? req.query.from : null;
  if (!from) { const d = new Date(`${to}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 29); from = d.toISOString().slice(0, 10); }
  if (from > to) from = to;
  const start = pacificMidnightUtc(from);
  const endDay = new Date(`${to}T12:00:00Z`); endDay.setUTCDate(endDay.getUTCDate() + 1);
  const end = pacificMidnightUtc(endDay.toISOString().slice(0, 10));
  if (!start || !end) return res.status(400).json({ error: 'Pick valid dates' });

  const rows = db.prepare(`
    SELECT o.id, o.restaurant_id, o.pickup_code, o.items, o.total, o.status, o.payment_status, o.pay_method, o.order_type, o.created_at, o.note
    FROM orders o
    WHERE o.restaurant_id IN (${ids.map(() => '?').join(',')}) AND o.source = 'phone' AND o.note LIKE 'Phone assistant%'
      AND o.created_at >= ? AND o.created_at < ?
    ORDER BY o.created_at DESC
  `).all(...ids, sqlTime(start), sqlTime(end));

  const paid = (o) => ['paid', 'paid_in_store'].includes(o.payment_status);
  const cancelled = rows.filter(o => o.status === 'cancelled');
  const live = rows.filter(o => o.status !== 'cancelled');
  const completed = live.filter(o => paid(o) && ['ready', 'picked_up', 'completed', 'delivered'].includes(o.status));
  const unpaid = live.filter(o => !paid(o));
  const sum = (list) => Math.round(list.reduce((t, o) => t + Number(o.total || 0), 0) * 100) / 100;
  const revenue = sum(completed);
  const label = (id) => { const l = locs.find(x => x.id === id); return l ? (String(l.name).split(/\s+[—–-]\s+/)[1] || l.name) : ''; };

  res.json({
    from, to,
    location: want === 'all' ? 'all' : ids[0],
    locations: locs.map(l => ({ id: l.id, label: label(l.id) })),
    received: rows.length,
    completed: completed.length,
    revenue,
    average: completed.length ? Math.round((revenue / completed.length) * 100) / 100 : 0,
    cancelled: cancelled.length,
    unpaid: unpaid.length,
    unpaid_value: sum(unpaid),
    in_progress: live.filter(o => paid(o) && !completed.includes(o)).length,
    recent: rows.slice(0, 25).map(o => {
      let items = [];
      try { items = JSON.parse(o.items || '[]'); } catch {}
      return {
        id: o.id, code: o.pickup_code, at: o.created_at, where: label(o.restaurant_id), type: o.order_type === 'dinein' ? 'Dine-in' : 'Takeout',
        total: Number(o.total || 0), status: o.status, paid: paid(o), pay_method: o.pay_method,
        items: items.map(i => `${i.quantity || 1} × ${i.name}`),
        note: String(o.note || '').replace(/^Phone assistant:?\s*/, ''),
      };
    }),
  });
});

app.get('/api/merchants/:id/stats', auth.authMiddleware, requireRestaurantOwnership, (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Restaurant not found' });

  const totalOrders = db.prepare("SELECT COUNT(*) as cnt FROM orders WHERE restaurant_id = ? AND status NOT IN ('awaiting_payment','cancelled')").get(req.params.id).cnt;
  const pickupOrders = db.prepare("SELECT COUNT(*) as cnt FROM orders WHERE restaurant_id = ? AND order_type IN ('pickup','dinein')").get(req.params.id).cnt;
  const revenue = db.prepare("SELECT COALESCE(SUM(total), 0) as rev FROM orders WHERE restaurant_id = ? AND status NOT IN ('awaiting_payment','cancelled')").get(req.params.id).rev;
  const activeOrders = db.prepare("SELECT COUNT(*) as cnt FROM orders WHERE restaurant_id = ? AND status IN ('preparing', 'ready', 'confirmed')").get(req.params.id).cnt;
  const menuCount = db.prepare('SELECT COUNT(*) as cnt FROM menu_items WHERE restaurant_id = ?').get(req.params.id).cnt;

  const day = db.prepare("SELECT COUNT(*) as cnt, COALESCE(SUM(total),0) as rev FROM orders WHERE restaurant_id = ? AND status NOT IN ('awaiting_payment','cancelled') AND created_at >= datetime('now','-1 day')").get(req.params.id);
  const week = db.prepare("SELECT COUNT(*) as cnt, COALESCE(SUM(total),0) as rev FROM orders WHERE restaurant_id = ? AND status NOT IN ('awaiting_payment','cancelled') AND created_at >= datetime('now','-7 day')").get(req.params.id);

  // Top sellers from the last 200 orders
  const recent = db.prepare("SELECT items FROM orders WHERE restaurant_id = ? AND status NOT IN ('awaiting_payment','cancelled') ORDER BY created_at DESC LIMIT 200").all(req.params.id);
  const counts = {};
  for (const row of recent) {
    try {
      for (const it of JSON.parse(row.items)) {
        counts[it.name] = (counts[it.name] || 0) + (it.quantity || 1);
      }
    } catch {}
  }
  const topItems = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([name, qty]) => ({ name, qty }));

  res.json({
    restaurant: r,
    stats: {
      totalOrders, pickupOrders, revenue: Math.round(revenue * 100) / 100, activeOrders, menuCount,
      todayOrders: day.cnt, todayRevenue: Math.round(day.rev * 100) / 100,
      weekOrders: week.cnt, weekRevenue: Math.round(week.rev * 100) / 100,
      avgOrder: totalOrders ? Math.round((revenue / totalOrders) * 100) / 100 : 0,
      topItems,
    },
  });
});

// Catch-all: serve React app
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/build/index.html'));
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
