const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

// DATABASE_PATH lets production point at a mounted volume (e.g. /data/food_delivery.db)
const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, 'food_delivery.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS restaurants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    image TEXT NOT NULL,
    cuisine TEXT NOT NULL,
    rating REAL DEFAULT 4.5,
    delivery_time TEXT NOT NULL,
    delivery_fee REAL DEFAULT 2.99,
    min_order REAL DEFAULT 10.00,
    address TEXT,
    description TEXT,
    featured INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    image TEXT NOT NULL,
    icon TEXT
  );

  CREATE TABLE IF NOT EXISTS menu_items (
    id TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    price REAL NOT NULL,
    image TEXT,
    category TEXT,
    popular INTEGER DEFAULT 0,
    FOREIGN KEY (restaurant_id) REFERENCES restaurants(id)
  );

  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL,
    items TEXT NOT NULL,
    subtotal REAL NOT NULL,
    delivery_fee REAL NOT NULL,
    tax REAL NOT NULL,
    total REAL NOT NULL,
    status TEXT DEFAULT 'confirmed',
    delivery_address TEXT,
    order_type TEXT DEFAULT 'delivery',
    pickup_code TEXT,
    customer_name TEXT,
    customer_phone TEXT,
    ready_at DATETIME,
    picked_up_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (restaurant_id) REFERENCES restaurants(id)
  );
`);

// --- Lightweight migrations for older DBs ---
const orderCols = db.prepare("PRAGMA table_info(orders)").all().map(c => c.name);
const addCol = (name, type) => {
  if (!orderCols.includes(name)) {
    db.exec(`ALTER TABLE orders ADD COLUMN ${name} ${type}`);
  }
};
addCol('order_type', "TEXT DEFAULT 'delivery'");
addCol('pickup_code', 'TEXT');
addCol('customer_name', 'TEXT');
addCol('customer_phone', 'TEXT');
addCol('ready_at', 'DATETIME');
addCol('picked_up_at', 'DATETIME');
addCol('service_fee', 'REAL DEFAULT 0');
addCol('note', 'TEXT');

// Per-restaurant drive-thru config so any restaurant can onboard.
const restaurantCols = db.prepare('PRAGMA table_info(restaurants)').all().map(c => c.name);
const addRestaurantCol = (name, type) => {
  if (!restaurantCols.includes(name)) {
    db.exec(`ALTER TABLE restaurants ADD COLUMN ${name} ${type}`);
  }
};
addRestaurantCol('greeting', 'TEXT');
addRestaurantCol('supported_languages', "TEXT DEFAULT 'en,es,fr'");
addRestaurantCol('default_language', "TEXT DEFAULT 'en'");
addRestaurantCol('agent_voice', "TEXT DEFAULT 'friendly'");
addRestaurantCol('pickup_instructions', 'TEXT');
addRestaurantCol('drive_thru_enabled', 'INTEGER DEFAULT 1');
addRestaurantCol('prep_minutes', 'INTEGER DEFAULT 15');
addRestaurantCol('notification_phone', 'TEXT');
addRestaurantCol('notification_email', 'TEXT');
addRestaurantCol('clover_mid', 'TEXT');
addRestaurantCol('clover_token', 'TEXT');

// Size/portion options per item (JSON: [{"name":"Regular","price":3.29}, ...])
const menuCols0 = db.prepare('PRAGMA table_info(menu_items)').all().map(c => c.name);
if (!menuCols0.includes('options')) {
  db.exec('ALTER TABLE menu_items ADD COLUMN options TEXT');
}

// Menu item availability (86'd items)
const menuCols = db.prepare('PRAGMA table_info(menu_items)').all().map(c => c.name);
if (!menuCols.includes('available')) {
  db.exec('ALTER TABLE menu_items ADD COLUMN available INTEGER DEFAULT 1');
}
try { db.exec('ALTER TABLE menu_items ADD COLUMN modifiers TEXT'); } catch {}
for (const sql of ['ALTER TABLE restaurants ADD COLUMN open_time TEXT', 'ALTER TABLE restaurants ADD COLUMN close_time TEXT', 'ALTER TABLE orders ADD COLUMN scheduled_for TEXT']) { try { db.exec(sql); } catch {} }


// Merchants table for authentication
db.exec(`
  CREATE TABLE IF NOT EXISTS merchants (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    restaurant_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (restaurant_id) REFERENCES restaurants(id)
  );
`);

// Payment tracking
db.exec(`
  CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    stripe_payment_intent TEXT,
    amount_cents INTEGER NOT NULL,
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id)
  );
`);

// Customer accounts (app sign-in). Orders link via orders.customer_id.
db.exec(`
  CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);
addCol('customer_id', 'TEXT');
const customerCols = db.prepare('PRAGMA table_info(customers)').all().map(c => c.name);
for (const [n, t] of [['stripe_customer_id', 'TEXT'], ['google_sub', 'TEXT'], ['apple_sub', 'TEXT'], ['avatar_url', 'TEXT'], ['auth_provider', "TEXT DEFAULT 'email'"]]) {
  if (!customerCols.includes(n)) db.exec(`ALTER TABLE customers ADD COLUMN ${n} ${t}`);
}

// Add payment_id to orders
addCol('payment_id', 'TEXT');
addCol('payment_status', "TEXT DEFAULT 'pending'");
// 'app' (customer ordered in App-Thru) or 'phone' (staff entered a call-in order)
addCol('source', "TEXT DEFAULT 'app'");
addCol('clover_order_id', 'TEXT');
addCol('pay_method', 'TEXT'); // card | link | cash | tap (how the customer pays / paid)
// Accounting: actual processor fee per payment (from Stripe), refunds
const pcols = db.prepare('PRAGMA table_info(payments)').all().map(c => c.name);
for (const [n, t] of [['stripe_fee_cents', 'INTEGER'], ['stripe_net_cents', 'INTEGER'], ['refunded_cents', 'INTEGER DEFAULT 0'], ['fee_checked_at', 'DATETIME']]) {
  if (!pcols.includes(n)) db.exec(`ALTER TABLE payments ADD COLUMN ${n} ${t}`);
}
const rcols = db.prepare('PRAGMA table_info(restaurants)').all().map(c => c.name);
if (!rcols.includes('accept_cash')) db.exec('ALTER TABLE restaurants ADD COLUMN accept_cash INTEGER DEFAULT 1');
// Who absorbs card processing (Stripe) fees on online orders: 'appthru' | 'restaurant'
if (!rcols.includes('processing_fee_payer')) db.exec("ALTER TABLE restaurants ADD COLUMN processing_fee_payer TEXT DEFAULT 'appthru'");

// Rewards: points per dollar, claim a free item. One balance per phone number per brand.
db.exec(`
  CREATE TABLE IF NOT EXISTS rewards_ledger (
    id TEXT PRIMARY KEY,
    group_key TEXT NOT NULL,
    phone TEXT NOT NULL,
    restaurant_id TEXT,
    order_id TEXT,
    kind TEXT NOT NULL,
    points INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS rewards_ledger_who ON rewards_ledger (group_key, phone);
  CREATE UNIQUE INDEX IF NOT EXISTS rewards_ledger_once ON rewards_ledger (order_id, kind);
`);
if (!rcols.includes('rewards_enabled')) {
  db.exec('ALTER TABLE restaurants ADD COLUMN rewards_enabled INTEGER DEFAULT 0');
  db.exec('ALTER TABLE restaurants ADD COLUMN rewards_points INTEGER DEFAULT 30');
  db.exec("ALTER TABLE restaurants ADD COLUMN rewards_label TEXT DEFAULT 'Free item'");
  db.exec('ALTER TABLE restaurants ADD COLUMN rewards_category TEXT');
  db.exec('ALTER TABLE restaurants ADD COLUMN rewards_max_value REAL DEFAULT 4.5');
  db.exec('ALTER TABLE restaurants ADD COLUMN rewards_group TEXT');
  // First rollout: The Chai Bar starts with a free regular chai at 30 points
  db.prepare("UPDATE restaurants SET rewards_enabled = 1, rewards_points = 30, rewards_label = 'Free chai', rewards_category = 'Chai' WHERE name LIKE 'The Chai Bar%'").run();
}
addCol('reward_value', 'REAL DEFAULT 0'); // menu value of a free reward item on this order

// Who pays the App-Thru fee on online orders: 'restaurant' (deducted from the
// payout; customer pays food + tax only) or 'customer' (added at checkout)
if (!rcols.includes('appthru_fee_payer')) db.exec("ALTER TABLE restaurants ADD COLUMN appthru_fee_payer TEXT DEFAULT 'restaurant'");
addCol('platform_fee', 'REAL DEFAULT 0'); // App-Thru fee charged to the restaurant for this order

// One-time changes that must not re-run on every start
db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT)');
const once = (key, fn) => {
  if (db.prepare('SELECT 1 FROM app_meta WHERE key = ?').get(key)) return;
  fn();
  db.prepare("INSERT INTO app_meta (key, value) VALUES (?, datetime('now'))").run(key);
};
// Card processing (Stripe) fees are paid by the restaurant, for every restaurant
once('stripe_fees_to_restaurant_v1', () => {
  db.prepare("UPDATE restaurants SET processing_fee_payer = 'restaurant'").run();
});

// Public phone number customers call (separate from the private number that gets order alert texts)
if (!rcols.includes('contact_phone')) db.exec('ALTER TABLE restaurants ADD COLUMN contact_phone TEXT');
once('chaibar_contact_phone_v1', () => {
  db.prepare("UPDATE restaurants SET contact_phone = '6044960508' WHERE name LIKE 'The Chai Bar%'").run();
});

// New restaurants wait for App-Thru's approval before customers can see them (existing ones stay live)
if (!rcols.includes('approved')) db.exec('ALTER TABLE restaurants ADD COLUMN approved INTEGER DEFAULT 1');

// Time the restaurant promised for one order ("ready in 15 min"), and when they set it
addCol('eta_minutes', 'INTEGER');
addCol('eta_set_at', 'DATETIME');

// Locations that belong to one owner share a brand_key: staff (and the phone
// assistant) signed in at one location can enter phone orders for the others
if (!rcols.includes('brand_key')) db.exec('ALTER TABLE restaurants ADD COLUMN brand_key TEXT');
once('chaibar_brand_v1', () => {
  db.prepare("UPDATE restaurants SET brand_key = 'the-chai-bar' WHERE name LIKE 'The Chai Bar%' AND approved != 0").run();
});

// The Chai Bar: bring the menu in line with the BC prices on thechaibar.ca/menu?province=BC
// [name in App-Thru, old price, BC price]. Only rows still at the old price are changed.
// What is in the food, in a line: shown under the item in the app and read by the phone assistant.
// Only fills an empty description; anything the restaurant wrote is left alone.
once('chaibar_item_about_v1', () => {
  const ABOUT = [
    ['Special Kadak Chai', 'Strong, bold milk chai.'],
    ['Adhrak Chai', 'Milk chai with fresh ginger and warming spices. A little spicy and sweet.'],
    ['Gur Wali Chai', 'Chai sweetened with jaggery (gur) and spices.'],
    ['Tulsi Chai', 'Assam tea with tulsi and fresh ground spices.'],
    ['Aloo Tikki Burger', 'Crispy potato patty in a bun with veggies and two chutneys.'],
    ['Fully Loaded Burger', 'Veggie burger, crunchy outside, with avocado mint chutney.'],
    ['Paneer Noodle Burger', 'Seasoned paneer and vegetable patty in a bun.'],
    ['Spicy Paneer Burger', 'Thick fried paneer patty with a bit of heat, spicy mayo, onions and lettuce.'],
    ['Tikki Noodle Burger', 'Crispy aloo tikki with noodles in a soft bun.'],
    ['Veg Cheese Burger', 'Crisp veggie patty with cheese, sauce and toppings.'],
    ['Veg Samosa 2pcs', 'Two pieces per order.'],
  ];
  const shops = db.prepare("SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%'").all();
  let n = 0;
  for (const shop of shops) for (const [name, about] of ABOUT) {
    n += db.prepare("UPDATE menu_items SET description = ? WHERE restaurant_id = ? AND lower(name) = lower(?) AND length(trim(replace(coalesce(description, ''), '.', ''))) = 0").run(about, shop.id, name).changes;
  }
  if (n) console.log(`[menu] added ${n} item descriptions for The Chai Bar`);
});

// Photos for items that had none, from The Chai Bar's own menu page. Only fills an empty photo.
once('chaibar_item_photos_v1', () => {
  const BASE = 'https://thechaibar.ca/chaibar-login/uploads/';
  const PHOTOS = [['Adhrak Chai', '1790785165_5a7099e4b5.png'], ['Ajwani Chai', '1749702940_1fbebc5ab8.png'], ['Green Tea', '1749702888_40a0a384e3.png'],
    ['Illaichi Chai', '1749702846_73116e798f.png'], ['Kesar Wali Chai', '1786963193_17d3e9b046.png'], ['Aloo Prantha', '1749701320_7fb5ca13e6.png'],
    ['Gobhi Parantha', '1749701248_407801e931.png'], ['Plain Prantha', '1749701292_a627e34a09.png'], ['Special Mix Prantha', '1749701268_39fdee0cf0.png'],
    ['Stuff Kulcha', '1759527451_09d6231b8d.jpg'], ['Honey', '1749891294_1e0f60c360.png'], ['Chaat Papri', '1749889207_b4c367b9ae.png'],
    ['Tava Tikki Chaat', '1749889196_7abbefcc28.png'], ['Veg Pakora', '1749889878_be19e630fa.png'], ['Bread Pakora', '1749889733_b7a4935916.png'],
    ['Mix Pakora Platter', '1749889842_100a73f9a3.png'], ['Paneer Pakora', '1749889694_794f9e66c1.png'], ['Biscoff Shake', '1781286197_194a36938b.jpeg'],
    ['Butterscotch Shake', '1781286137_c7d8d320c9.jpeg'], ['Mango Banana Smoothie', '1781285990_53bc781591.jpeg'], ['Strawberry Banana Smoothie', '1781286056_4ad80c654d.jpeg'],
    ['Black Coffee', '1749701959_c5db60b7a1.png'], ['Herb & Garlic Topping', '1749117612_454933149d.png']];
  const shops = db.prepare("SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%'").all();
  let n = 0;
  for (const shop of shops) for (const [name, file] of PHOTOS) {
    n += db.prepare("UPDATE menu_items SET image = ? WHERE restaurant_id = ? AND lower(name) = lower(?) AND length(trim(coalesce(image, ''))) = 0").run(BASE + file, shop.id, name).changes;
  }
  if (n) console.log(`[menu] added ${n} item photos for The Chai Bar`);
});

// Several items were showing another item's photo (every sweet had the brownie, four cold
// drinks had the shikanji). Give each its own photo from The Chai Bar's menu where one exists,
// otherwise clear it so the app shows its plain icon instead of the wrong food.
// Only touches an item that still has the wrong photo.
once('chaibar_photo_fixes_v1', () => {
  const BASE = 'https://thechaibar.ca/chaibar-login/uploads/';
  const FIX = [
    ['Choori Desi Ghee', '1749707586_c5d827ebf7.png', '1749701457_495c835772.png'],
    ['Half Lb Sweets', '1749707586_c5d827ebf7.png', '1749103692_be2d33de40.png'],
    ['Sweets 1Lbs', '1749707586_c5d827ebf7.png', '1749103692_be2d33de40.png'],
    ['Mathi 10 Pcs', '1749707586_c5d827ebf7.png', ''],
    ['Baccha Combo', '1749117348_847d37decf.png', ''],
    ['Extra Cheese', '1749117348_847d37decf.png', ''],
    ['Mix Pickle', '1749117348_847d37decf.png', ''],
    ['Lime Mojito', '1749888868_766e1cfcd9.png', '1749892587_f46c09f04e.png'],
    ['Classic Cold Coffee', '1749888868_766e1cfcd9.png', '1749705342_1ae229b2cc.png'],
    ['Bottle Of Water', '1749888868_766e1cfcd9.png', ''],
    ['Lemon Ice Tea', '1749888868_766e1cfcd9.png', ''],
    ['Indian Mocha Iced Capp', '1749705398_e117dd48f3.png', ''],
    ['Special Desi Wrap', '1749701008_f920861348.png', ''],
  ];
  const shops = db.prepare("SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%'").all();
  let n = 0;
  for (const shop of shops) for (const [name, wrong, right] of FIX) {
    n += db.prepare("UPDATE menu_items SET image = ? WHERE restaurant_id = ? AND lower(name) = lower(?) AND image LIKE ?").run(right ? BASE + right : '', shop.id, name, '%' + wrong).changes;
  }
  if (n) console.log(`[menu] corrected ${n} item photos for The Chai Bar`);
});

// The Chai Bar's own two-second moving pictures (steam, a wink, a sparkle), one per item.
// The files live in frontend/public/menu/chai-bar. Items without one keep the photo they had.
once('chaibar_item_loops_v1', () => {
  const BASE = '/menu/chai-bar/';
  const LOOPS = [
    ["Adhrak Chai", "chai/adrak-chai.webp"], ["Ajwani Chai", "chai/ajwaini-chai.webp"], ["All in One Bagels", "sides/all-in-one-bagels.webp"],
    ["Almond Banana Shake", "shakes/almond-banana-shake.webp"], ["Aloo Prantha", "parathas/aloo-paratha.webp"], ["Aloo Tikki Burger", "burgers/aloo-tikki-burger.webp"],
    ["Anaar Shikanji", "cold-drinks/anar-shikanji.webp"], ["Biscoff Shake", "special-menu/biscoff-shake.webp"], ["Black Coffee", "hot-coffee/black-coffee.webp"],
    ["Blueberry Shake", "shakes/blueberry-shake.webp"], ["Bread Pakora", "pakodas/bread-pakoda.webp"], ["Brownie Sundae", "sweets/brownie-sundae.webp"],
    ["Butter", "sides/butter.webp"], ["Butterscotch Shake", "special-menu/butterscotch-shake.webp"], ["Canteen Bread(4pcs)", "special-menu/canteen-bread-4pcs-.webp"],
    ["Chaat Papri", "finger-food/chaat-papdi.webp"], ["Chai Choori Combo", "special-menu/chai-choori-combo.webp"], ["Cheese Toast", "sandwiches/cheese-toast.webp"],
    ["Choco Cold Coffee", "cold-coffee/indian-choco.webp"], ["Chocolate Chai", "chai/chocolate-chai.webp"], ["Chocolate Shake", "shakes/chocolate-shake.webp"],
    ["Choori Desi Ghee", "sweets/desi-ghee-choori.webp"], ["Coconut Lassi", "cold-drinks/coconut-lassi.webp"], ["Cold Sandwich", "sandwiches/cold-sandwich.webp"],
    ["Corn Mayo Sandwich", "sandwiches/corn-mayo-sandwich.webp"], ["Cream Cheese Topping", "sides/cream-cheese-topping.webp"], ["Dahi", "sides/dahi.webp"],
    ["Dahi Bhalle", "special-menu/dahi-bhalle.webp"], ["Desi Biscuits", "sweets/desi-biscuits.webp"], ["Dryfruit Choori", "special-menu/dry-fruit-choori.webp"],
    ["Fries", "sides/french-fries.webp"], ["Fully Loaded Burger", "burgers/fully-loaded-burger.webp"], ["Fully Loaded Wrap", "wraps/fully-loaded-wrap.webp"],
    ["Gobhi Parantha", "parathas/gobhi-paratha.webp"], ["Green Tea", "chai/green-tea.webp"], ["Grilled Veg Sandwich", "sandwiches/grilled-veg-sandwich.webp"],
    ["Gur Wali Chai", "chai/gur-wali-chai.webp"], ["Half Lb Sweets", "sweets/mix-sweets.webp"], ["Herb & Garlic Topping", "sides/herbs-garlic-topping.webp"],
    ["Honey", "sides/honey.webp"], ["Hot Chocolate", "hot-coffee/hot-chocolate.webp"], ["Illaichi Chai", "chai/elaichi-chai.webp"],
    ["Indian  Coffee [Cold]", "cold-coffee/indian-coffee.webp"], ["Indian Choco", "hot-coffee/indian-choco.webp"], ["Indian Coffee", "hot-coffee/indian-coffee.webp"],
    ["Indian Hazelnut", "hot-coffee/indian-hazelnut.webp"], ["Indian Hazelnut [Cold]", "cold-coffee/indian-hazelnut.webp"], ["Indian Iced Capp", "cold-coffee/indian-iced-cap.webp"],
    ["Indian Strong", "hot-coffee/indian-strong.webp"], ["Indian Strong [Cold]", "cold-coffee/indian-strong.webp"], ["Juice", "cold-drinks/juice.webp"],
    ["Kashmiri Chai", "chai/kashmiri-chai.webp"], ["Kesar Badam Milk", "hot-coffee/kesar-badam-milk.webp"], ["Kesar Wali Chai", "chai/kesar-chai.webp"],
    ["Lemon Soda", "cold-drinks/lemon-soda.webp"], ["Lime Mojito", "summer-drinks/mojito-lime.webp"], ["Loaded Fries", "special-menu/loaded-fries.webp"],
    ["Mango Banana Smoothie", "special-menu/mango-banana-smoothie.webp"], ["Mango Chai", "chai/mango-chai.webp"], ["Mango Lassi", "cold-drinks/mango-lassi.webp"],
    ["Mango Shake", "shakes/mango-shake.webp"], ["Masala Cutting Chai", "chai/masala-cutting-chai.webp"], ["Methi Paratha", "parathas/methi-paratha.webp"],
    ["Mint Dipping", "sides/mint-dipping.webp"], ["Mix Pakora Platter", "pakodas/mix-pakoda-platter.webp"], ["Mojito Guava", "summer-drinks/mojito-guava.webp"],
    ["Noodle Club Sandwich", "sandwiches/noodle-club-sandwich.webp"], ["Noodle Spring rolls", "finger-food/noodle-spring-rolls.webp"], ["Orange Lemonade", "cold-drinks/orange-lemonade.webp"],
    ["Oreo Shake", "shakes/oreo-shake.webp"], ["Paan Chai", "chai/paan-chai.webp"], ["Paneer Noodle Burger", "burgers/paneer-noodle-burger.webp"],
    ["Paneer Noodle Sandwich", "special-menu/paneer-noodle-sandwich.webp"], ["Paneer Pakora", "pakodas/paneer-pakoda.webp"], ["Paneer Paratha", "parathas/paneer-paratha.webp"],
    ["Paneer Tka Tak", "sandwiches/paneer-tka-tak.webp"], ["Parle G", "sweets/parle-g.webp"], ["Peri Peri Fries", "sides/peri-peri-fries.webp"],
    ["Plain Prantha", "parathas/plain-paratha.webp"], ["Rajma Chawal", "finger-food/rajma-chawal.webp"], ["Rose Chai", "chai/rose-chai.webp"],
    ["Rose Lassi", "summer-drinks/rose-lassi.webp"], ["Salted Lassi", "cold-drinks/salted-lassi.webp"], ["Samosa Chaat", "finger-food/samosa-chaat.webp"],
    ["Soft Drinks", "cold-drinks/soft-drinks.webp"], ["Special CB Sandwich", "sandwiches/special-cb-sandwich.webp"], ["Special Kadak Chai", "chai/special-kadak-chai.webp"],
    ["Special Lemonade", "cold-drinks/special-lemonade.webp"], ["Special Mix Prantha", "parathas/special-mix-paratha.webp"], ["Spicy Paneer Burger", "burgers/spicy-paneer-burger.webp"],
    ["Spicy Paneer Wrap", "wraps/spicy-paneer-wrap.webp"], ["Spl. Avocado Sandwich", "special-menu/spl-avocado-sandwich.webp"], ["Spring Rolls", "finger-food/spring-rolls.webp"],
    ["Strawberry Banana Smoothie", "special-menu/strawberry-banana-smoothie.webp"], ["Strawberry Shake", "shakes/strawberry-shake.webp"], ["Stuff Kulcha", "special-menu/stuffed-kulcha.webp"],
    ["Sweet Lassi", "cold-drinks/sweet-lassi.webp"], ["Sweets 1Lbs", "sweets/mix-sweets.webp"], ["Tamarind Dipping", "sides/tamarind-dipping.webp"],
    ["Tava Tikki Chaat", "finger-food/tawa-tikki-chaat.webp"], ["Tikki Noodle Burger", "burgers/tikki-noodle-burger.webp"], ["Tulsi Chai", "chai/tulsi-chai.webp"],
    ["Ultimate Veggie Wrap", "wraps/ultimate-veggie-wrap.webp"], ["Vanilla Shake", "shakes/vanilla-shake.webp"], ["Veg Cheese Burger", "burgers/veg-cheese-burger.webp"],
    ["Veg Noodle Wrap", "wraps/veg-noodle-wrap.webp"], ["Veg Pakora", "pakodas/veg-pakoda.webp"], ["Veg Samosa 2pcs", "finger-food/veg-samosa-2-pc.webp"],
    ["Watermelon Punch", "summer-drinks/watermelon-punch.webp"]];
  const shops = db.prepare("SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%'").all();
  let n = 0;
  for (const shop of shops) for (const [name, file] of LOOPS) {
    n += db.prepare('UPDATE menu_items SET image = ? WHERE restaurant_id = ? AND lower(name) = lower(?)').run(BASE + file, shop.id, name).changes;
  }
  if (n) console.log(`[menu] set ${n} moving pictures for The Chai Bar`);
});

// Chai made your way: sugar, strength, and ginger or elaichi as paid extras, chosen inside the
// chai itself (app, phone assistant and kitchen ticket all use it). "Add Ginger" and "Add Ilaichi"
// stop being separate menu items, since they are now choices on every chai.
once('chaibar_chai_options_v1', () => {
  const sugar = { name: 'Sugar', pick: 'one', default: 'Regular', choices: [{ name: 'No sugar' }, { name: 'Less sugar' }, { name: 'Regular' }, { name: 'Extra sugar' }] };
  const strength = { name: 'Strength', pick: 'one', default: 'Regular', choices: [{ name: 'Regular' }, { name: 'Kadak' }] };
  const extras = { name: 'Extras', pick: 'many', choices: [{ name: 'Extra ginger', price: 0.5 }, { name: 'Extra elaichi', price: 0.5 }] };
  const shops = db.prepare("SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%'").all();
  let n = 0, hidden = 0;
  for (const shop of shops) {
    const chais = db.prepare("SELECT id, name FROM menu_items WHERE restaurant_id = ? AND category = 'Chai' AND (modifiers IS NULL OR modifiers = '')").all(shop.id);
    for (const it of chais) {
      if (/^add /i.test(it.name)) continue;
      const strong = /kadak/i.test(it.name); // already the strong one
      const plain = /green tea|badam milk/i.test(it.name); // no chai strength to choose
      const groups = [sugar, ...(strong || plain ? [] : [strength]), ...(plain ? [] : [extras])];
      db.prepare('UPDATE menu_items SET modifiers = ? WHERE id = ?').run(JSON.stringify(groups), it.id); n++;
    }
    hidden += db.prepare("UPDATE menu_items SET available = 0 WHERE restaurant_id = ? AND lower(name) IN ('add ginger', 'add ilaichi')").run(shop.id).changes;
  }
  if (n) console.log(`[menu] chai options added to ${n} items; ${hidden} separate add-on items hidden`);
});

// Butter and Dahi belong under Sides, as on The Chai Bar's own menu, not among the paranthas
once('chaibar_sides_v1', () => {
  const n = db.prepare("UPDATE menu_items SET category = 'Sides' WHERE lower(name) IN ('butter', 'dahi') AND category LIKE 'Par%' AND restaurant_id IN (SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%')").run().changes;
  if (n) console.log(`[menu] moved ${n} Butter/Dahi items to Sides for The Chai Bar`);
});

// Paranthas show The Chai Bar's own photos of the real dish (from its menu page) instead of the
// drawn loops. Only swaps an item that still has the loop, so a photo the owner set is kept.
once('chaibar_real_parantha_photos_v1', () => {
  const BASE = 'https://thechaibar.ca/chaibar-login/uploads/';
  const REAL = [['Aloo Prantha', '1749701320_7fb5ca13e6.png'], ['Gobhi Parantha', '1749701248_407801e931.png'], ['Methi Paratha', '1749701227_7c2eaa1f86.png'],
    ['Paneer Paratha', '1749701171_bb39315725.png'], ['Plain Prantha', '1749701292_a627e34a09.png'], ['Special Mix Prantha', '1749701268_39fdee0cf0.png'],
    ['Stuff Kulcha', '1759527451_09d6231b8d.jpg']];
  let n = 0;
  for (const [name, file] of REAL) {
    n += db.prepare("UPDATE menu_items SET image = ? WHERE lower(name) = lower(?) AND (image LIKE '/menu/chai-bar/%' OR coalesce(image, '') = '') AND restaurant_id IN (SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%')").run(BASE + file, name).changes;
  }
  if (n) console.log(`[menu] ${n} paranthas now use The Chai Bar's real photos`);
});

// The restaurant's own photographs of its paranthas (shot in store), in place of the franchisor's
// picture. A photo the owner set by hand in the dashboard is left alone.
once('chaibar_own_parantha_photos_v1', () => {
  const OWN = [['Aloo Prantha', 'parantha.jpg'], ['Gobhi Parantha', 'parantha.jpg'], ['Paneer Paratha', 'parantha.jpg'], ['Special Mix Prantha', 'parantha.jpg'], ['Methi Paratha', 'methi-parantha.jpg']];
  let n = 0;
  for (const [name, file] of OWN) {
    n += db.prepare("UPDATE menu_items SET image = ? WHERE lower(name) = lower(?) AND (image LIKE '%thechaibar.ca%' OR image LIKE '/menu/chai-bar/%' OR coalesce(image, '') = '') AND restaurant_id IN (SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%')").run('/menu/chai-bar/real/' + file, name).changes;
  }
  if (n) console.log(`[menu] ${n} paranthas now use the restaurant's own photos`);
});

// Stuff Kulcha is a snack, not a parantha: it sits under Finger Food
once('chaibar_kulcha_finger_food_v1', () => {
  const n = db.prepare("UPDATE menu_items SET category = 'Finger Food' WHERE lower(name) IN ('stuff kulcha', 'stuffed kulcha') AND category LIKE 'Par%' AND restaurant_id IN (SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%')").run().changes;
  if (n) console.log(`[menu] moved ${n} Stuff Kulcha items to Finger Food for The Chai Bar`);
});

// Mix Prantha Roll comes off the menu. It is switched off, not deleted, so past orders keep
// their item and the owner can bring it back from the dashboard's Menu tab.
once('chaibar_remove_mix_prantha_roll_v1', () => {
  const n = db.prepare("UPDATE menu_items SET available = 0 WHERE lower(name) IN ('mix prantha roll', 'mix parantha roll', 'mix paratha roll') AND restaurant_id IN (SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%')").run().changes;
  if (n) console.log(`[menu] Mix Prantha Roll switched off at ${n} Chai Bar locations`);
});

// Opening hours, used for the pickup times customers can schedule. From The Chai Bar's
// own locations page; the owner can change them in Settings. Scott Road is not listed there.
once('chaibar_hours_v1', () => {
  const set = (like, open, close) => db.prepare("UPDATE restaurants SET open_time = ?, close_time = ? WHERE name LIKE ? AND coalesce(open_time, '') = ''").run(open, close, like).changes;
  const n = set('The Chai Bar%King George%', '08:00', '02:00') + set('The Chai Bar%White Rock%', '12:00', '23:00');
  if (n) console.log(`[hours] opening hours set for ${n} Chai Bar locations`);
});

once('chaibar_bc_menu_v1', () => {
  const PRICES = [["Aloo Tikki Burger", 6.99, 7.99], ["Fully Loaded Burger", 9.99, 10.99], ["Paneer Noodle Burger", 9.49, 10.49], ["Spicy Paneer Burger", 8.49, 9.49], ["Tikki Noodle Burger", 8.49, 9.49], ["Veg Cheese Burger", 7.99, 8.99], ["Samosa Chaat", 7.99, 8.99], ["Spring Rolls", 9.99, 10.99], ["Tava Tikki Chaat", 9.99, 10.99], ["Veg Samosa 2pcs", 3.99, 4.99], ["Bread Pakora", 6.99, 7.99], ["Mix Pakora Platter", 13.99, 14.99], ["Paneer Pakora", 7.99, 8.99], ["Veg Pakora", 6.99, 7.99], ["Aloo Prantha", 4.49, 5.49], ["Methi Paratha", 4.29, 4.79], ["Cheese Toast", 4.99, 5.99], ["Cold Sandwich", 2.99, 3.99], ["Corn Mayo Sandwich", 7.99, 8.99], ["Grilled Veg Sandwich", 6.99, 7.99], ["Noodle Club Sandwich", 8.99, 9.99], ["Paneer Tka Tak", 7.99, 8.99], ["Special CB Sandwich", 8.99, 9.99], ["Almond Banana Shake", 6.49, 7.49], ["Blueberry Shake", 6.49, 6.99], ["Chocolate Shake", 5.99, 6.99], ["Mango Shake", 6.49, 7.49], ["Oreo Shake", 5.99, 6.99], ["Strawberry Shake", 5.99, 6.99], ["Vanilla Shake", 5.99, 6.99], ["Dahi", 2.49, 2.99], ["Canteen Bread(4pcs)", 5.99, 6.99], ["Brownie Sundae", 5.99, 4.99], ["Desi Biscuits", 4.25, 3.99], ["Fully Loaded Wrap", 9.99, 10.99], ["Spicy Paneer Wrap", 8.99, 9.99], ["Ultimate Veggie Wrap", 7.99, 8.99], ["Veg Noodle Wrap", 8.99, 9.99]];
  const ADD = [["Green Tea", 2.99, "Chai"], ["Black Coffee", 2.49, "Coffee"], ["Honey", 0.79, "Sides"], ["Biscoff Shake", 6.99, "Shakes"], ["Butterscotch Shake", 6.99, "Shakes"], ["Mango Banana Smoothie", 8.99, "Shakes"], ["Strawberry Banana Smoothie", 8.99, "Shakes"]];
  const { v4: uuid } = require('uuid');
  const shops = db.prepare("SELECT id FROM restaurants WHERE name LIKE 'The Chai Bar%'").all();
  let changed = 0, added = 0;
  for (const shop of shops) {
    for (const [name, was, now] of PRICES) {
      const rows = db.prepare('SELECT id, price, options FROM menu_items WHERE restaurant_id = ? AND lower(name) = lower(?)').all(shop.id, name);
      for (const it of rows) {
        if (Math.abs(Number(it.price) - was) > 0.011) continue; // already edited by the restaurant: leave it
        let options = it.options;
        try {
          const o = JSON.parse(it.options || 'null');
          // sized items (half / full): the smaller size moves to the BC price, the larger size is left alone
          if (Array.isArray(o) && o.length && Math.abs(Number(o[0].price) - was) < 0.011) { o[0].price = now; options = JSON.stringify(o); }
        } catch {}
        db.prepare('UPDATE menu_items SET price = ?, options = ? WHERE id = ?').run(now, options, it.id);
        changed++;
      }
    }
    for (const [name, price, category] of ADD) {
      if (db.prepare('SELECT 1 FROM menu_items WHERE restaurant_id = ? AND lower(name) = lower(?)').get(shop.id, name)) continue;
      db.prepare('INSERT INTO menu_items (id, restaurant_id, name, description, price, image, category, popular) VALUES (?, ?, ?, ?, ?, ?, ?, 0)').run(uuid(), shop.id, name, '', price, '', category);
      added++;
    }
  }
  console.log(`[menu] The Chai Bar BC prices: ${changed} prices updated, ${added} items added across ${shops.length} locations`);
});

// Key a restaurant gives its phone assistant so it can send orders (only a hash is stored)
if (!rcols.includes('agent_key_hash')) db.exec('ALTER TABLE restaurants ADD COLUMN agent_key_hash TEXT');

module.exports = db;
