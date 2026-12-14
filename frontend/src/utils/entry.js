import { isNativeApp } from './customer';

// When a customer opens a restaurant's own ordering link (QR code, the
// restaurant's website, a shared link), they stay inside that restaurant:
// "back" and "home" never drop them on the App-Thru website.
const KEY = 'appthru_home_restaurant';

export function initEntry() {
  if (isNativeApp()) return;
  try {
    const p = window.location.pathname;
    const m = p.match(/^\/restaurant\/([^/]+)/);
    if (m) sessionStorage.setItem(KEY, m[1]);
    else if (p === '/' || p === '/browse') sessionStorage.removeItem(KEY);
  } catch {}
}

// Switching to another location of the same restaurant keeps the visitor "inside" it
export function moveHomeRestaurant(id) {
  try { if (sessionStorage.getItem(KEY)) sessionStorage.setItem(KEY, id); } catch {}
}

export function homeRestaurantId() {
  if (isNativeApp()) return null;
  try { return sessionStorage.getItem(KEY) || null; } catch { return null; }
}

// Where "home" is for this visitor
export function homePath() {
  const id = homeRestaurantId();
  return id ? `/restaurant/${id}` : '/';
}
