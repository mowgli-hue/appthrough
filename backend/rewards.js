// Rewards: customers earn points per dollar spent and claim a free item.
// Points belong to a phone number within a rewards group (a brand: all
// locations of the same restaurant share one balance). Every change is a row
// in rewards_ledger, so the balance is always the sum of its history.
const { v4: uuidv4 } = require('uuid');
const db = require('./database');

const WELCOME_BONUS = Math.max(0, parseInt(process.env.REWARDS_WELCOME_BONUS ?? '10', 10) || 0);
const EXPIRE_DAYS = Math.max(30, parseInt(process.env.REWARDS_EXPIRE_DAYS ?? '183', 10) || 183);
const HOLD_MINUTES = 30; // an unpaid online checkout holds its points this long

function phoneKey(p) {
  const d = String(p || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? d : '';
}

// "The Chai Bar — King George" and "The Chai Bar - Scott Road" share points
function groupKey(restaurant) {
  const custom = String(restaurant.rewards_group || '').trim().toLowerCase();
  if (custom) return 'g:' + custom;
  const base = String(restaurant.name || '').split(/\s+[—–-]\s+|\s*\(/)[0].trim().toLowerCase();
  return base ? 'n:' + base : 'r:' + restaurant.id;
}

function config(restaurant) {
  if (!restaurant || !restaurant.rewards_enabled) return null;
  return {
    enabled: true,
    points_needed: Math.max(1, parseInt(restaurant.rewards_points, 10) || 30),
    label: restaurant.rewards_label || 'Free item',
    category: restaurant.rewards_category || '',
    max_value: Number(restaurant.rewards_max_value) > 0 ? Number(restaurant.rewards_max_value) : 4.5,
    welcome_bonus: WELCOME_BONUS,
  };
}

// The free version of a menu item: its smallest size / base price
function freeVersion(mi) {
  let opts = [];
  try { opts = JSON.parse(mi.options || '[]'); } catch {}
  opts = Array.isArray(opts) ? opts.filter(o => o && o.name && Number(o.price) > 0) : [];
  if (opts.length) {
    const o = opts.reduce((a, b) => (Number(b.price) < Number(a.price) ? b : a));
    return { name: `${mi.name} (${o.name})`, value: Number(o.price), option: o.name };
  }
  return { name: mi.name, value: Number(mi.price), option: null };
}

// Menu items a customer can claim (add-ons under $1 and pricey items are left out)
function eligibleItems(restaurant) {
  const cfg = config(restaurant);
  if (!cfg) return [];
  const rows = db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? AND available != 0 ORDER BY name ASC').all(restaurant.id);
  const cat = cfg.category.trim().toLowerCase();
  return rows
    .filter(mi => !cat || String(mi.category || '').trim().toLowerCase() === cat)
    .map(mi => ({ mi, fv: freeVersion(mi) }))
    .filter(x => x.fv.value >= 1 && x.fv.value <= cfg.max_value)
    .map(x => ({ id: x.mi.id, name: x.fv.name, value: x.fv.value }));
}

function balance(group, phone) {
  const ph = phoneKey(phone);
  if (!ph) return 0;
  const rows = db.prepare(`
    SELECT l.points, l.kind, l.created_at, o.status AS ostatus, o.created_at AS ocreated
    FROM rewards_ledger l LEFT JOIN orders o ON o.id = l.order_id
    WHERE l.group_key = ? AND l.phone = ?
  `).all(group, ph);
  if (!rows.length) return 0;
  const ms = s => new Date(String(s).replace(' ', 'T') + 'Z').getTime();
  const last = Math.max(...rows.map(r => ms(r.created_at)));
  if (Date.now() - last > EXPIRE_DAYS * 86400000) return 0;
  let sum = 0;
  for (const r of rows) {
    if (r.kind === 'redeem') {
      // Give the points back if that order was cancelled or its checkout was abandoned
      if (r.ostatus === 'cancelled') continue;
      if (r.ostatus === 'awaiting_payment' && Date.now() - ms(r.ocreated) > HOLD_MINUTES * 60000) continue;
    }
    sum += r.points;
  }
  return Math.max(0, sum);
}

function summary(restaurant, phone) {
  const cfg = config(restaurant);
  if (!cfg) return null;
  const points = balance(groupKey(restaurant), phone);
  return { ...cfg, points, can_claim: points >= cfg.points_needed, to_go: Math.max(0, cfg.points_needed - points) };
}

// Validate a claim and return the $0 line to add to the order (or an error)
function claimLine(restaurant, phone, menuItemId) {
  const cfg = config(restaurant);
  if (!cfg) return { error: 'Rewards are not available at this restaurant' };
  if (!phoneKey(phone)) return { error: 'Enter your mobile number to use your reward' };
  if (balance(groupKey(restaurant), phone) < cfg.points_needed) return { error: `You need ${cfg.points_needed} points to claim this reward` };
  const pick = eligibleItems(restaurant).find(e => e.id === menuItemId);
  if (!pick) return { error: 'That item cannot be claimed as a reward' };
  return {
    line: { id: `${pick.id}::reward`, name: `${pick.name} · FREE reward`, price: 0, quantity: 1, reward: true },
    value: pick.value, points: cfg.points_needed,
  };
}

function recordRedeem(restaurant, phone, orderId, points) {
  db.prepare("INSERT OR IGNORE INTO rewards_ledger (id, group_key, phone, restaurant_id, order_id, kind, points) VALUES (?, ?, ?, ?, ?, 'redeem', ?)")
    .run(uuidv4(), groupKey(restaurant), phoneKey(phone), restaurant.id, orderId, -Math.abs(points));
}

// Called whenever an order becomes paid. Safe to call more than once.
function award(orderId) {
  try {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!o || o.status === 'cancelled') return 0;
    if (!['paid', 'paid_in_store'].includes(o.payment_status)) return 0;
    const restaurant = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(o.restaurant_id);
    const ph = phoneKey(o.customer_phone);
    if (!config(restaurant) || !ph) return 0;
    const pts = Math.floor(Number(o.subtotal) || 0); // 1 point per $1 of food and drink, before tax and fees
    if (pts <= 0) return 0;
    const g = groupKey(restaurant);
    const first = !db.prepare("SELECT 1 FROM rewards_ledger WHERE group_key = ? AND phone = ? AND kind = 'earn'").get(g, ph);
    const ins = db.prepare("INSERT OR IGNORE INTO rewards_ledger (id, group_key, phone, restaurant_id, order_id, kind, points) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const done = ins.run(uuidv4(), g, ph, restaurant.id, orderId, 'earn', pts).changes;
    if (!done) return 0;
    if (first && WELCOME_BONUS > 0) ins.run(uuidv4(), g, ph, restaurant.id, orderId, 'bonus', WELCOME_BONUS);
    return pts + (first ? WELCOME_BONUS : 0);
  } catch (e) { console.warn('[rewards] award failed:', e.message); return 0; }
}

// Order cancelled: take back what it earned (a redeemed reward is returned by balance())
function reverse(orderId) {
  try { db.prepare("DELETE FROM rewards_ledger WHERE order_id = ? AND kind IN ('earn', 'bonus')").run(orderId); } catch {}
}

// For the order page: what this order earned / used, and the balance now
function forOrder(order) {
  const restaurant = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(order.restaurant_id);
  const cfg = config(restaurant);
  if (!cfg || !phoneKey(order.customer_phone)) return null;
  const rows = db.prepare('SELECT kind, points FROM rewards_ledger WHERE order_id = ?').all(order.id);
  const earned = rows.filter(r => r.kind !== 'redeem').reduce((s, r) => s + r.points, 0);
  const used = -rows.filter(r => r.kind === 'redeem').reduce((s, r) => s + r.points, 0);
  const points = balance(groupKey(restaurant), order.customer_phone);
  return { label: cfg.label, points_needed: cfg.points_needed, earned, used, points, to_go: Math.max(0, cfg.points_needed - points),
    will_earn: earned ? 0 : Math.floor(Number(order.subtotal) || 0) };
}

// The phone number a signed-in customer's points are stored under:
// their profile number, or the one they used on their latest order
function customerPhone(customer) {
  if (!customer) return '';
  const own = phoneKey(customer.phone);
  if (own) return own;
  const last = db.prepare("SELECT customer_phone FROM orders WHERE customer_id = ? AND customer_phone != '' ORDER BY created_at DESC LIMIT 1").get(customer.id);
  return last ? phoneKey(last.customer_phone) : '';
}

// One restaurant's reward progress for a phone number (for restaurant cards and the menu page)
function mine(restaurant, phone) {
  const cfg = config(restaurant);
  if (!cfg || !phoneKey(phone)) return null;
  const points = balance(groupKey(restaurant), phone);
  return { points, points_needed: cfg.points_needed, label: cfg.label, to_go: Math.max(0, cfg.points_needed - points), can_claim: points >= cfg.points_needed };
}

// Rewards tab: every brand where this customer has points, with recent history
function wallet(customer) {
  const phone = customerPhone(customer);
  if (!phone) return { phone_known: false, places: [] };
  const all = db.prepare('SELECT r.* FROM restaurants r WHERE r.rewards_enabled = 1 AND r.id IN (SELECT restaurant_id FROM merchants WHERE restaurant_id IS NOT NULL) AND r.approved != 0 ORDER BY r.name ASC').all();
  const groups = new Map();
  for (const r of all) {
    const g = groupKey(r);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  const places = [];
  for (const [g, rs] of groups) {
    const rows = db.prepare(`
      SELECT l.kind, l.points, l.created_at, l.restaurant_id, r.name AS restaurant_name, o.status AS ostatus
      FROM rewards_ledger l LEFT JOIN restaurants r ON r.id = l.restaurant_id LEFT JOIN orders o ON o.id = l.order_id
      WHERE l.group_key = ? AND l.phone = ? ORDER BY l.created_at DESC, l.kind ASC LIMIT 40
    `).all(g, phone);
    if (!rows.length) continue;
    const m = mine(rs[0], phone);
    const lastAt = rows.find(x => x.restaurant_id && rs.some(r => r.id === x.restaurant_id));
    const go = (lastAt && rs.find(r => r.id === lastAt.restaurant_id)) || rs[0];
    places.push({
      name: String(rs[0].name).split(/\s+[—–-]\s+|\s*\(/)[0].trim(),
      restaurant_id: go.id, image: go.image, locations: rs.length,
      ...m,
      history: rows.filter(x => !(x.kind === 'redeem' && (x.ostatus === 'cancelled' || x.ostatus === 'awaiting_payment'))).slice(0, 12).map(x => ({
        at: x.created_at, points: x.points, kind: x.kind,
        where: String(x.restaurant_name || '').split(/\s+[—–-]\s+/)[1] || x.restaurant_name || '',
      })),
    });
  }
  places.sort((a, b) => (b.can_claim - a.can_claim) || (a.to_go - b.to_go));
  return { phone_known: true, places };
}

module.exports = { customerPhone, mine, wallet, config, summary, eligibleItems, claimLine, recordRedeem, award, reverse, forOrder, groupKey, phoneKey };
