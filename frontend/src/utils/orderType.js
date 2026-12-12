// The customer's Dine-in / Takeout choice, remembered between the menu and checkout
const KEY = 'appthru_order_type';
export function getOrderType() {
  try { return localStorage.getItem(KEY) === 'dinein' ? 'dinein' : 'pickup'; } catch { return 'pickup'; }
}
export function saveOrderType(t) {
  try { localStorage.setItem(KEY, t === 'dinein' ? 'dinein' : 'pickup'); } catch {}
}
