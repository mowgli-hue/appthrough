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

module.exports = db;
