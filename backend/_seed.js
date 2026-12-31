const db = require('./database'); const { v4: uuid } = require('uuid');
const id = uuid();
const need = db.prepare('PRAGMA table_info(restaurants)').all().filter(c => c.notnull && c.dflt_value === null && c.name !== 'id');
const vals = { name: 'Test Cafe', address: 'x' };
db.prepare(`INSERT INTO restaurants (id, ${need.map(c => c.name).join(',')}) VALUES (?, ${need.map(() => '?').join(',')})`).run(id, ...need.map(c => vals[c.name] !== undefined ? vals[c.name] : (/INT|REAL/i.test(c.type) ? 0 : 'x')));
db.prepare("UPDATE restaurants SET approved = 1, accept_cash = 1 WHERE id = ?").run(id);
db.prepare("INSERT INTO merchants (id, email, password_hash, restaurant_id) VALUES (?,?,?,?)").run(uuid(), 't@t.t', 'x', id);
const add = (n, p, o, m) => { const mid = uuid(); db.prepare("INSERT INTO menu_items (id, restaurant_id, name, description, price, image, category, popular, options, available, modifiers) VALUES (?,?,?,?,?,?,?,0,?,1,?)").run(mid, id, n, '', p, '', 'C', o || null, m || null); return mid; };
console.log(JSON.stringify({ id, chai: add('Kadak Chai', 3.25, JSON.stringify([{ name: 'Regular', price: 3.25 }, { name: 'Large', price: 4.25 }]), JSON.stringify([{ name: 'Sugar', pick: 'one', default: 'Regular', choices: [{ name: 'Less sugar' }, { name: 'Regular' }] }])), bur: add('Burger', 7.99) }));
