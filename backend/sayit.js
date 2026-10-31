// "Just say it" ordering: one utterance (typed or spoken) -> a draft cart.
// No conversation, no chit-chat: the customer sees a card and taps "Add".
//
//   parseOrder({ restaurantId, text, cart, customerId })
//   -> { items:[{id,name,price,quantity}], note, choices:[{text,options:[...]}],
//        unmatched:[{text,suggestions:[...]}], usual:boolean, source:'llm'|'rules' }
//
// Prices and ids always come from OUR menu, never from the model.
const db = require('./database');

const KEY = process.env.ANTHROPIC_API_KEY || '';
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-4-5';
const API = 'https://api.anthropic.com/v1/messages';

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

const NUM = { a: 1, an: 1, one: 1, ek: 1, ik: 1, two: 2, do: 2, couple: 2, three: 3, teen: 3, tin: 3, four: 4, char: 4, chaar: 4, five: 5, panj: 5, paanch: 5, six: 6, che: 6, seven: 7, saat: 7, eight: 8, aath: 8, nine: 9, nau: 9, ten: 10, das: 10, dozen: 12 };

function menuRows(restaurantId) {
  return db.prepare('SELECT id, name, price, category, description, options FROM menu_items WHERE restaurant_id = ? AND available != 0 ORDER BY category, name').all(restaurantId);
}
function optionsOf(row) {
  try { const o = row.options ? JSON.parse(row.options) : null; return Array.isArray(o) && o.length ? o : null; } catch { return null; }
}
// A concrete orderable line: base item or a size variant (cart id = base::Size)
function variantsOf(row) {
  const opts = optionsOf(row);
  if (!opts) return [{ id: row.id, menu_item_id: row.id, name: row.name, price: Number(row.price), option: null, base: row.name }];
  return opts.map(o => ({ id: `${row.id}::${o.name}`, menu_item_id: row.id, name: `${row.name} (${o.name})`, price: Number(o.price), option: o.name, base: row.name }));
}
function allVariants(restaurantId) { return menuRows(restaurantId).flatMap(variantsOf); }

// Levenshtein similarity 0..1 for typo tolerance ("samosaa", "tiki")
function sim(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return 1 - dp[m][n] / Math.max(m, n);
}
// Best token-level typo match: does any word in the phrase nearly equal any word in the item name?
// Average of each phrase word's best match in the item name, so
// "butter chicken" vs "Butter Toast" scores ~0.55 (suggest), not 1.0 (auto-add).
const SIZE_WORDS = /^(large|big|small|regular|medium|bada|badi|chota|choti|vadda|nikka)$/;
function typoScore(phrase, itemName) {
  const pw = norm(phrase).split(' ').filter(w => w.length > 2 && !NUM[w] && !SIZE_WORDS.test(w));
  const iw = norm(itemName).split(' ').filter(w => w.length > 2);
  if (!pw.length || !iw.length) return 0;
  let total = 0;
  for (const a of pw) { let best = 0; for (const b of iw) best = Math.max(best, sim(a, b)); total += best; }
  return total / pw.length;
}

function fuzzy(needle, hay) {
  const n = norm(needle), h = norm(hay);
  if (!n || !h) return 0;
  if (h === n) return 2;
  if (h.includes(n)) return 1 + n.length / h.length;
  const ht = new Set(h.split(' '));
  const nt = n.split(' ');
  let m = 0; for (const t of nt) if (ht.has(t)) m++;
  return m / nt.length;
}

// ---------- Rule-based fallback (free, no API) ----------
function rulesParse(restaurantId, text) {
  const rows = menuRows(restaurantId);
  const variants = allVariants(restaurantId);
  const items = [], choices = [], unmatched = [];
  // split on commas / "and" / "+" / "aur" / "te" / newlines
  const parts = String(text).split(/,|\n|\+|\band\b|\baur\b|\bte\b|\bor\b/gi).map(s => s.trim()).filter(Boolean);
  for (const part of parts) {
    const p = norm(part);
    if (!p) continue;
    let qty = 1;
    const dm = p.match(/\b(\d{1,2})\b/);
    if (dm) qty = parseInt(dm[1], 10);
    else for (const [w, n] of Object.entries(NUM)) if (new RegExp(`\\b${w}\\b`).test(p)) { qty = n; break; }
    qty = Math.max(1, Math.min(20, qty));
    // best base item
    // score on the item words only (drop quantity + size words)
    const core = p.split(' ').filter(w => !/^\d+$/.test(w) && !NUM[w] && !SIZE_WORDS.test(w)).join(' ') || p;
    let scored = rows.map(r => ({ r, s: fuzzy(core, r.name) })).filter(x => x.s >= 0.75).sort((a, b) => b.s - a.s);
    if (!scored.length) {
      // typo-tolerant: "samosaa" -> Samosa, "tiki" -> Tikki
      scored = rows.map(r => ({ r, s: typoScore(core, r.name) })).filter(x => x.s >= 0.8).sort((a, b) => b.s - a.s);
    }
    if (!scored.length) {
      const sug = rows.map(r => ({ r, s: Math.max(fuzzy(core, `${r.name} ${r.category || ''} ${r.description || ''}`), typoScore(core, `${r.name} ${r.category || ''}`) * 0.9) }))
        .filter(x => x.s > 0.45).sort((a, b) => b.s - a.s).slice(0, 3).map(x => variantsOf(x.r)[0]);
      unmatched.push({ text: part, suggestions: sug });
      continue;
    }
    const row = scored[0].r;
    const vs = variantsOf(row);
    if (vs.length === 1) { items.push({ ...vs[0], quantity: qty }); continue; }
    // size mentioned?
    const hit = vs.find(v => v.option && new RegExp(`\\b${norm(v.option)}\\b`).test(p))
      || (/\b(large|big|bada|badi|vadda|vaddi)\b/.test(p) ? vs.find(v => /large|big/i.test(v.option)) : null)
      || (/\b(small|regular|chota|choti|nikka|nikki)\b/.test(p) ? vs.find(v => /small|regular/i.test(v.option)) : null);
    if (hit) items.push({ ...hit, quantity: qty });
    else choices.push({ text: part, quantity: qty, options: vs });
  }
  return { items, note: '', choices, unmatched, source: 'rules' };
}

// ---------- Claude parse (one shot, JSON only) ----------
function menuForPrompt(restaurantId) {
  return menuRows(restaurantId).map(r => {
    const opts = optionsOf(r);
    const sizes = opts ? ` sizes: ${opts.map(o => `${o.name} $${Number(o.price).toFixed(2)}`).join(', ')}` : ` $${Number(r.price).toFixed(2)}`;
    return `- ${r.name} [${r.category || ''}]${sizes}${r.description ? ` — ${r.description.slice(0, 80)}` : ''}`;
  }).join('\n');
}

async function llmParse(restaurantId, restaurantName, text, cart) {
  const system = `You turn ONE customer message into a draft food order for "${restaurantName}". You are a parser, not a chatbot. Never ask questions, never greet, never explain.

MENU (only these items exist):
${menuForPrompt(restaurantId)}

CURRENT CART (already added; do not repeat unless the customer says "another"/"more"):
${(cart || []).map(c => `- ${c.quantity} x ${c.name}`).join('\n') || '(empty)'}

RULES
- Understand English, Hindi, Punjabi, Hinglish/Punglish, and typos. "do chai" = 2 chai. "ik samosa" = 1 samosa.
- Map every requested thing to an EXACT menu item name. If the item has sizes and the customer named one (large/big/bada/small/regular/chota), include it in "size". If sizes exist but none was said, leave "size" null — the app will ask.
- If something is not on the menu, put it in "unmatched" with up to 3 closest menu item names as suggestions. Do not invent items.
- Special instructions (no sugar, less spicy, extra ginger, "one of them without onions") go in "note", short, in English.
- Quantities 1-20. Default 1.
- If the message is just a greeting or unrelated, return empty arrays.

Respond with ONLY this JSON:
{"items":[{"name":"EXACT menu name","size":"Large"|null,"quantity":2}],"note":"","unmatched":[{"text":"what they said","suggestions":["Menu Name"]}]}`;

  const res = await fetch(API, {
    method: 'POST',
    headers: { 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 400, temperature: 0, system, messages: [{ role: 'user', content: String(text).slice(0, 500) }] }),
  });
  if (!res.ok) throw new Error(`Claude ${res.status}`);
  const data = await res.json();
  const raw = (data.content || []).map(b => b.text || '').join('');
  const s = raw.indexOf('{'), e = raw.lastIndexOf('}');
  const out = JSON.parse(raw.slice(s, e + 1));

  const rows = menuRows(restaurantId);
  const items = [], choices = [], unmatched = [];
  for (const it of (out.items || [])) {
    if (!it || !it.name) continue;
    const qty = Math.max(1, Math.min(20, parseInt(it.quantity, 10) || 1));
    const row = rows.map(r => ({ r, s: Math.max(fuzzy(it.name, r.name), typoScore(it.name, r.name) * 0.9) })).sort((a, b) => b.s - a.s)[0];
    if (!row || row.s < 0.5) { unmatched.push({ text: it.name, suggestions: [] }); continue; }
    const vs = variantsOf(row.r);
    if (vs.length === 1) { items.push({ ...vs[0], quantity: qty }); continue; }
    const hit = it.size ? vs.find(v => v.option && norm(v.option) === norm(it.size)) || vs.find(v => v.option && fuzzy(it.size, v.option) >= 1) : null;
    if (hit) items.push({ ...hit, quantity: qty });
    else choices.push({ text: it.name, quantity: qty, options: vs });
  }
  for (const u of (out.unmatched || [])) {
    const sug = (u.suggestions || []).map(n => rows.map(r => ({ r, s: fuzzy(n, r.name) })).sort((a, b) => b.s - a.s)[0])
      .filter(x => x && x.s >= 0.5).map(x => variantsOf(x.r)[0]).slice(0, 3);
    unmatched.push({ text: String(u.text || '').slice(0, 60), suggestions: sug });
  }
  return { items, note: String(out.note || '').slice(0, 200), choices, unmatched, source: 'llm' };
}

// ---------- "my usual" ----------
function usualFor(customerId, restaurantId) {
  if (!customerId) return null;
  const last = db.prepare(`SELECT items FROM orders WHERE customer_id = ? AND restaurant_id = ? AND status NOT IN ('cancelled','awaiting_payment') ORDER BY created_at DESC LIMIT 1`).get(customerId, restaurantId);
  if (!last) return null;
  let items = [];
  try { items = JSON.parse(last.items); } catch { return null; }
  const variants = allVariants(restaurantId);
  const out = [];
  for (const it of items) {
    const v = variants.find(x => x.id === it.id) || variants.find(x => norm(x.name) === norm(it.name));
    if (v) out.push({ ...v, quantity: Math.max(1, Math.min(20, parseInt(it.quantity, 10) || 1)) });
  }
  return out.length ? out : null;
}

async function parseOrder({ restaurantId, restaurantName, text, cart, customerId }) {
  const t = String(text || '').trim();
  if (!t) return { items: [], note: '', choices: [], unmatched: [], source: 'none' };
  if (/\b(my usual|the usual|same as last time|same as before|usual|repeat (my )?last|last order|wahi|pichli wali)\b/i.test(t)) {
    const u = usualFor(customerId, restaurantId);
    if (u) return { items: u, note: '', choices: [], unmatched: [], usual: true, source: 'usual' };
    return { items: [], note: '', choices: [], unmatched: [], usual: false, noUsual: true, source: 'usual' };
  }
  if (KEY) {
    try { return await llmParse(restaurantId, restaurantName, t, cart); }
    catch (e) { console.warn('[sayit] llm failed, using rules:', e.message); }
  }
  return rulesParse(restaurantId, t);
}

module.exports = { parseOrder, rulesParse };
