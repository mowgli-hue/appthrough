// Phone assistant API. A voice agent (for example Grok answering the
// restaurant's phone) takes the order on the call, then sends it here in plain
// words: item names, sizes, the location's name. App-Thru matches it to the
// menu, prices it, and creates a normal phone order on the Orders screen.
const crypto = require('crypto');
const db = require('./database');
const mods = require('./mods');

const digits = (p) => String(p || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
const labelOf = (name) => String(name || '').split(/\s+[—–-]\s+/)[1] || name;
const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
// Menus spell the same dish several ways ("Prantha", "Parantha", "Paratha"); callers and voice
// agents use yet another. Compare on one spelling so a real item is never "not on the menu".
const SPELL = [[/\bpa?ra[n]?th?a(s)?\b/g, 'paratha'], [/\bpakod[ae]s?\b/g, 'pakora'], [/\bpakoras\b/g, 'pakora'], [/\bstuffed\b/g, 'stuff'],
  [/\bpapdi\b/g, 'papri'], [/\btawa\b/g, 'tava'], [/\b(e|i)l+a?ichi\b/g, 'elaichi'], [/\bad(h)?rak\b/g, 'adrak'], [/\bginger\b/g, 'adrak'],
  [/\bajwai?ni\b/g, 'ajwani'], [/\bsamosas\b/g, 'samosa'], [/\bburgers\b/g, 'burger'], [/\b2 ?(pc|pcs|pieces?)\b/g, '2pcs'], [/\bcappucc?ino\b/g, 'cappuccino']];
const loose = (t) => SPELL.reduce((x, [re, to]) => x.replace(re, to), norm(t)).replace(/\s+/g, ' ').trim();
const hash = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');

function createKey(restaurantId) {
  const key = 'atk_' + crypto.randomBytes(24).toString('hex');
  db.prepare('UPDATE restaurants SET agent_key_hash = ? WHERE id = ?').run(hash(key), restaurantId);
  return key; // shown once; only the hash is kept
}
function removeKey(restaurantId) {
  db.prepare('UPDATE restaurants SET agent_key_hash = NULL WHERE id = ?').run(restaurantId);
}
function restaurantForKey(req) {
  const h = req.headers.authorization || '';
  const key = (h.startsWith('Bearer ') ? h.slice(7) : '') || req.headers['x-agent-key'] || '';
  if (!String(key).startsWith('atk_')) return null;
  return db.prepare('SELECT * FROM restaurants WHERE agent_key_hash = ? AND approved != 0').get(hash(key)) || null;
}

// The key's restaurant plus its other locations (same owner)
function locationsOf(restaurant) {
  if (!restaurant.brand_key) return [restaurant];
  return db.prepare('SELECT * FROM restaurants WHERE brand_key = ? AND approved != 0 ORDER BY name ASC').all(restaurant.brand_key);
}
function pickLocation(restaurant, wanted) {
  const locs = locationsOf(restaurant);
  if (locs.length === 1) return { target: locs[0], locs };
  const w = norm(wanted);
  const target = w ? (locs.find(l => norm(labelOf(l.name)) === w) || locs.find(l => norm(l.name).includes(w) || norm(l.address).includes(w))) : null;
  return { target, locs };
}

function menuOf(restaurantId) {
  return db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? AND available != 0 ORDER BY category, name').all(restaurantId)
    .map(mi => {
      let opts = [];
      try { opts = JSON.parse(mi.options || '[]'); } catch {}
      opts = Array.isArray(opts) && opts.length >= 2 ? opts.filter(o => o && o.name).map(o => ({ name: String(o.name), price: Number(o.price) })) : [];
      const about = String(mi.description || '').replace(/\s+/g, ' ').trim();
      return { id: mi.id, name: mi.name, category: mi.category || 'Other', price: Number(mi.price), sizes: opts, about: about.length > 3 ? about.slice(0, 200) : '', choices: mods.describe(mi), raw: mi };
    });
}

// A returning caller: their name, what they ordered last time, and their reward points.
// Looked up by phone number across this owner's locations.
function callerFor(restaurant, locs, phone) {
  const d = digits(phone);
  if (d.length !== 10) return null;
  const ids = locs.map(l => l.id);
  const last = db.prepare(`
    SELECT * FROM orders
    WHERE restaurant_id IN (${ids.map(() => '?').join(',')})
      AND status NOT IN ('cancelled', 'awaiting_payment')
      AND replace(replace(replace(replace(replace(customer_phone, '-', ''), ' ', ''), '(', ''), ')', ''), '+', '') LIKE ?
    ORDER BY created_at DESC LIMIT 1
  `).get(...ids, '%' + d);
  if (!last) return { known: false };
  const at = locs.find(l => l.id === last.restaurant_id) || restaurant;
  const menu = menuOf(at.id);
  let lines = [];
  try { lines = JSON.parse(last.items || '[]'); } catch {}
  const items = lines.filter(l => l && !l.reward).map(l => {
    const [menuId, size] = mods.baseId(l.id).split('::');
    const mi = menu.find(m => m.id === menuId);
    return {
      name: mi ? mi.name : String(l.name || '').replace(/\s*\([^)]*\)\s*$/, ''),
      ...(size ? { size } : {}),
      quantity: l.quantity || 1,
      still_on_menu: Boolean(mi && (!size || mi.sizes.some(s => s.name === size))),
    };
  });
  const out = {
    known: true,
    name: String(last.customer_name || '').trim(),
    last_order: { location: labelOf(at.name), date: String(last.created_at).slice(0, 10), order_type: last.order_type === 'dinein' ? 'dinein' : 'takeout', items },
  };
  try {
    const mine = require('./rewards').mine(at, d);
    if (mine) out.rewards = { points: mine.points, points_needed: mine.points_needed, reward: mine.label, ready_to_claim: mine.can_claim, note: 'Rewards are claimed in the App-Thru app, not on a call.' };
  } catch {}
  return out;
}

// What the assistant reads before a call: locations, wait times, and the live menu
function menuFor(restaurant, wanted, callerPhone) {
  const { target, locs } = pickLocation(restaurant, wanted);
  const shown = target || restaurant;
  const items = menuOf(shown.id);
  const byCat = {};
  for (const it of items) (byCat[it.category] = byCat[it.category] || []).push(it);
  return {
    restaurant: String(restaurant.name).split(/\s+[—–-]\s+/)[0],
    ...(callerPhone ? { caller: callerFor(restaurant, locs, callerPhone) || { known: false } } : {}),
    locations: locs.map(l => ({ name: labelOf(l.name), address: l.address || '' })),
    wait_times: 'Do not quote a wait time. Say that App-Thru texts the customer and they can track the order from that text.',
    menu_for: labelOf(shown.name),
    tax: 'GST 5% is added to these prices',
    items: items.map(it => ({ name: it.name, category: it.category, price: it.price, sizes: it.sizes, ...(it.about ? { about: it.about } : {}), ...(it.choices ? { choices: it.choices } : {}) })),
    how_to_send_choices: 'Add the caller\'s choices after a slash: "1 x Special Kadak Chai (Regular) / less sugar, extra ginger". Different choices are different lines. Leave it out when they want it the usual way.',
    text: Object.entries(byCat).map(([cat, list]) => `${cat}\n` + list.map(it => it.sizes.length
      ? `- ${it.name}: ${it.sizes.map(s => `${s.name} $${s.price.toFixed(2)}`).join(', ')}${it.about ? ` (${it.about})` : ''}${it.choices ? ` [choices: ${it.choices}]` : ''}`
      : `- ${it.name}: $${it.price.toFixed(2)}${it.about ? ` (${it.about})` : ''}${it.choices ? ` [choices: ${it.choices}]` : ''}`).join('\n')).join('\n\n'),
  };
}

// Items arrive either as a list ([{ name, size, quantity }]) or, from voice
// tools that can only send text, as one line such as
//   "2 x Special Kadak Chai (Large); 1 x Veg Samosa"
function readItems(items) {
  if (Array.isArray(items)) return items.slice(0, 60);
  let text = String(items || '').trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    try { const j = JSON.parse(text); if (Array.isArray(j)) return j.slice(0, 60); } catch {}
  }
  const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  return text.split(/\s*(?:;|\n|\|)\s*/).filter(Boolean).slice(0, 60).map(part => {
    let quantity = 1, rest = part.trim(), wants = '';
    const cut = rest.match(/^(.*?)\s+(?:\/|\bwith\b|w\/)\s+(.+)$/i); // "... / less sugar, extra ginger"
    if (cut) { rest = cut[1].trim(); wants = cut[2].trim(); }
    let m = rest.match(/^(\d{1,2})\s*(?:x|×|\*)?\s+(.+)$/i) || rest.match(/^(\d{1,2})\s*(?:x|×|\*)\s*(.+)$/i);
    if (m) { quantity = parseInt(m[1], 10); rest = m[2]; }
    else if ((m = rest.match(/^(a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(.+)$/i))) { quantity = WORDS[m[1].toLowerCase()]; rest = m[2]; }
    else if ((m = rest.match(/^(.+?)\s*(?:x|×)\s*(\d{1,2})$/i))) { rest = m[1]; quantity = parseInt(m[2], 10); }
    const full = rest.trim();
    let size;
    if ((m = rest.match(/^(.*?)\s*[(\[]\s*([^)\]]+?)\s*[)\]]\s*$/))) { rest = m[1]; size = m[2]; }
    else if ((m = rest.match(/^(.*?)\s*(?:,|-|:)\s*([A-Za-z ]{2,12})$/))) { rest = m[1]; size = m[2]; }
    return { name: rest.trim(), size, quantity, full, mods: wants };
  });
}

// "Large Special Kadak Chai" or "Special Kadak Chai large": pull a size word out of the name
// when it is one of the sizes this menu actually uses.
function splitSize(it, menu) {
  if (!it || it.size || !it.name) return it;
  const sizeNames = [...new Set(menu.flatMap(m => m.sizes.map(s => norm(s.name))))].filter(Boolean);
  const words = norm(it.name).split(' ');
  for (const sz of sizeNames) {
    if (words[0] === sz && words.length > 1) return { ...it, name: words.slice(1).join(' '), size: sz };
    if (words[words.length - 1] === sz && words.length > 1) return { ...it, name: words.slice(0, -1).join(' '), size: sz };
  }
  return it;
}

// The order in plain words -> a phone order. Every error says what to fix.
function placeOrder(restaurant, body, createPhoneOrder) {
  const { target, locs } = pickLocation(restaurant, body.location);
  if (!target) return { error: `Say which location the order is for: ${locs.map(l => labelOf(l.name)).join(', ')}.` };
  const menu = menuOf(target.id);
  const lines = [];
  for (const raw of readItems(body.items)) {
    const it = splitSize(raw, menu);
    const want = norm(it && it.name);
    // Exact name first. Otherwise a shorter way of saying one item ("kadak chai"), but never a guess between several.
    const look = (w) => {
      const exact = menu.find(m => norm(m.name) === w);
      if (exact || !w) return { mi: exact };
      const lw = loose(w); // same dish, different spelling
      const same = menu.filter(m => loose(m.name) === lw);
      if (same.length === 1) return { mi: same[0] };
      const close = menu.filter(m => (' ' + loose(m.name) + ' ').includes(' ' + lw + ' '));
      return close.length > 1 ? { many: close } : { mi: close[0] };
    };
    let found = look(want);
    if (!found.mi && !found.many && it.full && norm(it.full) !== want) found = look(norm(it.full)); // the "size" we split off was part of the name
    if (found.many) return { error: `"${it.name}" could be ${found.many.slice(0, 5).map(m => m.name).join(', ')}. Ask the caller which one, then send the exact name.` };
    const mi = found.mi;
    if (!mi) return { error: `"${(it && it.name) || ''}" is not on the menu at ${labelOf(target.name)}, or is sold out. Offer the closest item that is.` };
    let option;
    if (mi.sizes.length) {
      const s = mi.sizes.find(o => norm(o.name) === norm(it.size));
      if (!s) return { error: `Ask which size of ${mi.name}: ${mi.sizes.map(o => o.name).join(' or ')}.` };
      option = s.name;
    }
    const chosen = mods.apply(mi.raw, it.mods);
    if (chosen.error) return { error: `${chosen.error} Ask the caller, or put it in the note.` };
    lines.push({ menu_item_id: mi.id, option, quantity: Math.max(1, Math.min(50, parseInt(it.quantity, 10) || 1)), mods: chosen.names });
  }
  if (!lines.length) return { error: 'There are no items in the order.' };
  // No number (hidden caller ID, or the agent could not see it): place it anyway, without texts
  const hasPhone = digits(body.customer_phone).length === 10;
  const pay = norm(body.pay_method);
  const out = createPhoneOrder(target, {
    customer_name: String(body.customer_name || '').trim() || 'Guest',
    customer_phone: hasPhone ? digits(body.customer_phone) : '',
    allow_no_phone: true,
    notify_restaurant: true,
    order_type: /dine/.test(norm(body.order_type)) ? 'dinein' : 'pickup',
    pay_method: /link|text|online/.test(pay) ? 'link' : /cash/.test(pay) ? 'cash' : 'pickup',
    note: ['Phone assistant', hasPhone ? '' : 'NO TEXT - caller has the code', String(body.note || '').trim()].filter(Boolean).join(': ').slice(0, 300),
    items: lines,
  });
  if (out.status !== 201) return { error: out.json.error || 'The order could not be placed.' };
  const o = out.json;
  return {
    placed: true,
    pickup_code: o.pickup_code,
    location: labelOf(target.name),
    items: o.items.map(i => ({ name: i.name, quantity: i.quantity, price: i.price })),
    subtotal: o.subtotal, tax: o.tax, total: o.total,
    payment: o.pay_method === 'link' ? 'A payment link was texted to the customer.' : o.pay_method === 'cash' ? 'Customer pays cash at the counter.' : 'Customer pays by card at the counter.',
    say_to_customer: hasPhone
      ? `Your pickup code is ${o.pickup_code}. App-Thru is texting you the code now, and again when it is ready. You can track the order from that text.`
      : `Your pickup code is ${o.pickup_code}. Say that code at the counter and pay there. No text will be sent, so ask them to remember the code.`,
    text_sent: hasPhone,
  };
}

module.exports = { createKey, removeKey, restaurantForKey, menuFor, placeOrder };
