// Item options beyond size: sugar level, strength, paid extras. One system for the
// app, the staff phone screen, the phone assistant and the kitchen ticket.
//
// menu_items.modifiers is a JSON list of groups:
//   { name: 'Sugar', pick: 'one', default: 'Regular', choices: [{ name: 'Less sugar' }, ...] }
//   { name: 'Extras', pick: 'many', choices: [{ name: 'Extra ginger', price: 0.5 }, ...] }
const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// How people (and voice agents) actually say it
const SAY = [
  [/^(no|without|bina|zero) (sugar|sweet|mitha|meetha|cheeni|chini)$|^sugar ?free$|^unsweetened$|^fikk?i$/, 'no sugar'],
  [/^(less|low|light|half|ghat+|kam|thodi) (sugar|sweet|mitha|mithi|meetha|meethi|cheeni|chini)$|^less sweet$|^(ghat+|kam) mith[ai]$/, 'less sugar'],
  [/^(extra|more|zyada|vadh|jyada) (sugar|sweet|mitha|mithi|meetha|meethi|cheeni|chini)$|^(extra|more) sweet$|^sweeter$/, 'extra sugar'],
  [/^(normal|regular|medium) (sugar|sweet|mitha|meetha)$/, 'regular'],
  [/^(extra |add |with )?(ginger|adrak|adhrak)$/, 'extra ginger'],
  [/^(extra |add |with )?(elaichi|ilaichi|illaichi|cardamom)$/, 'extra elaichi'],
  [/^(strong|extra strong|kadak|karak|kadi|tez)$/, 'kadak'],
];
const say = (t) => { const n = norm(t); const hit = SAY.find(([re]) => re.test(n)); return hit ? hit[1] : n; };

function groupsOf(mi) {
  let g = [];
  try { g = JSON.parse((mi && mi.modifiers) || '[]'); } catch {}
  if (!Array.isArray(g)) return [];
  return g.filter(x => x && x.name && Array.isArray(x.choices) && x.choices.length)
    .map(x => ({ name: String(x.name), pick: x.pick === 'many' ? 'many' : 'one', default: x.default ? String(x.default) : '',
      choices: x.choices.filter(c => c && c.name).map(c => ({ name: String(c.name), price: Math.max(0, Number(c.price) || 0) })) }));
}

// For menus read aloud or shown to an agent: "Sugar: No sugar / Less sugar / Regular / Extra sugar"
function describe(mi) {
  return groupsOf(mi).map(g => `${g.name}: ${g.choices.map(c => c.name + (c.price ? ` +$${c.price.toFixed(2)}` : '')).join(' / ')}`).join('; ');
}

// wanted: what the customer picked, as words. Returns the chosen names in menu order and the added price.
// A group's default choice is accepted and simply not listed.
function apply(mi, wanted) {
  const groups = groupsOf(mi);
  const list = (Array.isArray(wanted) ? wanted : String(wanted || '').split(/\s*(?:,|;|\band\b|&|\+)\s*/)).map(w => String(w || '').trim()).filter(Boolean).slice(0, 12);
  if (!list.length) return { names: [], extra: 0 };
  if (!groups.length) return { error: `${mi.name} has no options to change. Put the request in the note instead.` };
  const picked = new Map(); // group index -> [choices]
  for (const w of list) {
    const key = say(w);
    let found = null;
    for (let gi = 0; gi < groups.length && !found; gi++) {
      const c = groups[gi].choices.find(ch => norm(ch.name) === key || say(ch.name) === key);
      if (c) found = { gi, c };
    }
    if (!found) { // one clear partial match across all groups ("ginger" -> "Extra ginger")
      const hits = [];
      groups.forEach((g, gi) => g.choices.forEach(c => { if ((' ' + norm(c.name) + ' ').includes(' ' + key + ' ')) hits.push({ gi, c }); }));
      if (hits.length === 1) found = hits[0];
    }
    if (!found && key === 'kadak' && /kadak/i.test(mi.name)) continue; // it already is
    if (!found) return { error: `"${w}" is not an option for ${mi.name}. Options: ${describe(mi)}.` };
    const g = groups[found.gi];
    const cur = picked.get(found.gi) || [];
    if (g.pick === 'one') picked.set(found.gi, [found.c]);
    else if (!cur.includes(found.c)) picked.set(found.gi, [...cur, found.c]);
  }
  const names = []; let extra = 0;
  groups.forEach((g, gi) => {
    for (const c of g.choices) {
      if (!(picked.get(gi) || []).includes(c)) continue;
      if (g.pick === 'one' && g.default && norm(c.name) === norm(g.default)) continue;
      names.push(c.name); extra += c.price;
    }
  });
  return { names, extra: Math.round(extra * 100) / 100 };
}

// Cart line ids carry the choices after "~" so two different chais are two lines
const baseId = (id) => String(id || '').split('~')[0];
const lineId = (id, names) => (names && names.length ? `${id}~${names.map(n => norm(n).replace(/ /g, '-')).join('+')}` : id);
const lineName = (name, names) => (names && names.length ? `${name} — ${names.join(', ')}` : name);

// A customer's note on one item ("no onions", "cut in half"): plain text, one line, kept short
const cleanNote = (t) => String(t || '').replace(/[\u0000-\u001f\u007f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
const noteId = (id, note) => {
  if (!note) return id;
  let h = 0;
  for (let i = 0; i < note.length; i++) h = (h * 31 + note.charCodeAt(i)) >>> 0;
  return `${id}~n${h.toString(36)}`;
};
const noteName = (name, note) => (note ? `${name} — Note: ${note}` : name);

module.exports = { groupsOf, describe, apply, baseId, lineId, lineName, cleanNote, noteId, noteName };
