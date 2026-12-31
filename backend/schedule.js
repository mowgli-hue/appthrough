// Order now, pick up later. Pickup times are offered in 15-minute steps inside the
// restaurant's opening hours, for the rest of today and tomorrow.
const TZ = 'America/Vancouver';
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const local = (d) => {
  const o = {};
  for (const p of fmt.formatToParts(d)) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: (+o.hour) % 24, min: +o.minute };
};
// Midnight (local) of a calendar day, as a real instant; daylight saving is handled by trying both offsets
function localMidnight(y, m, d) {
  for (const off of [8, 7]) {
    const t = new Date(Date.UTC(y, m - 1, d, off, 0));
    const p = local(t);
    if (p.h === 0 && p.min === 0 && p.d === new Date(Date.UTC(y, m - 1, d)).getUTCDate()) return t;
  }
  return new Date(Date.UTC(y, m - 1, d, 8, 0));
}
const hm = (t, fallback) => {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m || +m[1] > 23 || +m[2] > 59) return fallback;
  return +m[1] * 60 + +m[2];
};
const cleanTime = (t) => { const v = hm(t, null); return v === null ? '' : `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`; };
const timeLabel = (d) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(d);
const weekday = (d) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(d);

function hoursOf(restaurant) {
  const open = hm(restaurant.open_time, 9 * 60);
  let close = hm(restaurant.close_time, 21 * 60);
  if (close <= open) close += 24 * 60; // open past midnight
  return { open, close, set: Boolean(cleanTime(restaurant.open_time) && cleanTime(restaurant.close_time)) };
}

// Every pickup time a customer may choose right now
function slots(restaurant, now = new Date()) {
  const { open, close } = hoursOf(restaurant);
  const wait = Math.max(...(String(restaurant.delivery_time || '').match(/\d+/g) || ['20']).map(Number), 15);
  const earliest = now.getTime() + (wait + 10) * 60000;
  const today = local(now);
  const todayKey = `${today.y}-${today.m}-${today.d}`;
  const tm = local(new Date(localMidnight(today.y, today.m, today.d).getTime() + 30 * 3600000));
  const tomorrowKey = `${tm.y}-${tm.m}-${tm.d}`;
  const out = [];
  for (const k of [-1, 0, 1]) { // service days: last night's (if open past midnight), today's, tomorrow's
    const base = new Date(Date.UTC(today.y, today.m - 1, today.d) + k * 86400000);
    const mid = localMidnight(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate());
    for (let t = open; t <= close - 15; t += 15) {
      const at = new Date(mid.getTime() + t * 60000);
      if (at.getTime() < earliest) continue;
      const p = local(at);
      const key = `${p.y}-${p.m}-${p.d}`;
      const day = key === todayKey ? 'Today' : key === tomorrowKey ? 'Tomorrow' : null;
      if (!day) continue;
      out.push({ at: at.toISOString(), day, time: timeLabel(at), short: `${day === 'Today' ? 'today' : weekday(at)} ${timeLabel(at)}` });
    }
  }
  const seen = new Set();
  return out.filter(s => !seen.has(s.at) && seen.add(s.at)).sort((a, b) => a.at.localeCompare(b.at));
}

// The slot matching what the customer sent, or null if it is not (or no longer) on offer
function check(restaurant, iso, now = new Date()) {
  const want = new Date(String(iso || ''));
  if (isNaN(want)) return null;
  return slots(restaurant, now).find(s => new Date(s.at).getTime() === want.getTime()) || null;
}

function offer(restaurant, now = new Date()) {
  const list = slots(restaurant, now);
  const days = [];
  for (const s of list) {
    let d = days.find(x => x.day === s.day);
    if (!d) { d = { day: s.day, slots: [] }; days.push(d); }
    d.slots.push({ at: s.at, time: s.time });
  }
  return { days, hours_set: hoursOf(restaurant).set };
}

module.exports = { slots, check, offer, cleanTime, timeLabel, weekday };
