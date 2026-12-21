import React from 'react';
import { BrowserRouter as Router, Routes, Route, useLocation, useNavigate, Link, useNavigationType } from 'react-router-dom';
import { CartProvider, useCart } from './context/CartContext';
import Navbar from './components/Navbar';
import CartSidebar from './components/CartSidebar';
import Home from './pages/Home';
import Restaurant from './pages/Restaurant';
import Search from './pages/Search';
import Checkout from './pages/Checkout';
import OrderConfirmation from './pages/OrderConfirmation';
import PayLink from './pages/PayLink';
import { GetAppPage } from './components/GetApp';
import Orders from './pages/Orders';
import KitchenPickup from './pages/KitchenPickup';
import VoiceOrder from './pages/VoiceOrder';
import Kiosk from './pages/Kiosk';
import KioskSelect from './pages/KioskSelect';
import RestaurantAdmin from './pages/RestaurantAdmin';
import MerchantRegister from './pages/MerchantRegister';
import MerchantLogin from './pages/MerchantLogin';
import MerchantDashboard from './pages/MerchantDashboard';
import SetupGuide from './pages/SetupGuide';
import OrderBoard from './pages/OrderBoard';
import { Privacy, Support, DeleteAccount } from './pages/Legal';
import { SignIn, AccountPage } from './pages/Account';
import AppHome from './pages/AppHome';
import Landing from './pages/Landing';
import { getToken, getRestaurantId, clearSession } from './utils/auth';
import { isNativeApp, getCustomerToken, isGuest, openInBrowser } from './utils/customer';
import { initEntry } from './utils/entry';
import Icon from './components/Icon';
import Rewards from './pages/Rewards';
import Welcome, { WELCOMED_KEY } from './pages/Welcome';

initEntry();

// Mobile app bottom tabs
function TabBar({ onCart }) {
  const { pathname } = useLocation();
  const { itemCount } = useCart();
  const tab = (to, label, icon, active) => (
    <Link to={to} className={`tab ${active ? 'on' : ''}`}><span className="tab-ic">{icon}</span><span>{label}</span></Link>
  );
  return (
    <nav className="app-tabbar">
      {tab('/', 'Home', <Icon name="home" size={22} />, pathname === '/')}
      {tab('/rewards', 'Rewards', <Icon name="gift" size={22} />, pathname.startsWith('/rewards'))}
      {tab('/orders', 'Orders', <Icon name="list" size={22} />, pathname.startsWith('/orders') || pathname.startsWith('/order/'))}
      <button type="button" className="tab" onClick={onCart}>
        <span className="tab-ic"><Icon name="bag" size={22} />{itemCount > 0 && <b className="tab-badge">{itemCount}</b>}</span><span>Cart</span>
      </button>
      {tab('/account', 'Account', <Icon name="user" size={22} />, pathname.startsWith('/account'))}
    </nav>
  );
}

// Restaurant mode inside the app: staff sign in once and run orders from here
const MODE_KEY = 'appthru_mode';
export const setRestaurantMode = (on) => { try { on ? localStorage.setItem(MODE_KEY, 'restaurant') : localStorage.removeItem(MODE_KEY); } catch {} };
const inRestaurantMode = () => { try { return localStorage.getItem(MODE_KEY) === 'restaurant' && !!getToken(); } catch { return false; } };

function MerchantTabBar() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const rid = getRestaurantId();
  const tab = (to, label, icon, active) => (
    <Link to={to} className={`tab ${active ? 'on' : ''}`}><span className="tab-ic">{icon}</span><span>{label}</span></Link>
  );
  if (!getToken() || !rid) return null;
  const Ic = ({ d }) => (<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>);
  const mtab = (to, label, d, active) => (
    <Link to={to} className={`tab ${active ? 'on' : ''}`}><span className="tab-ic"><Ic d={d} /></span><span>{label}</span></Link>
  );
  return (
    <nav className="app-tabbar merchant-tabbar">
      {mtab('/kitchen', 'Orders', 'M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0', pathname.startsWith('/kitchen'))}
      {mtab(`/merchant/${rid}`, 'Dashboard', 'M4 20V10M10 20V4M16 20v-7M22 20H2', pathname.startsWith('/merchant'))}
      {mtab(`/admin/${rid}`, 'Settings', 'M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4M14 4v4M6 10v4M12 16v4', pathname.startsWith('/admin') || pathname.startsWith('/setup'))}
      <button type="button" className="tab" onClick={() => {
        if (!window.confirm('Leave restaurant mode? You will stop hearing new orders on this device.')) return;
        setRestaurantMode(false); clearSession(); navigate('/', { replace: true });
      }}><span className="tab-ic"><Ic d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l4-4-4-4M14 12H4" /></span><span>Exit</span></button>
    </nav>
  );
}

// In the mobile app: start at sign-in, and send restaurant/merchant pages
// to the phone's browser instead of showing them inside the app.
// Only sign-up and the big-screen pages open in the browser; running the
// restaurant (orders, dashboard, settings) happens inside the app.
const MERCHANT_PATHS = /^\/(register|kiosk|board)/;
const RESTAURANT_APP_PATHS = /^\/(login|merchant|admin|kitchen|setup)/;
const OPEN_PATHS = /^\/(signin|welcome|privacy|support|delete-account|pay\/|order\/|app$)/;
function NativeGate() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  React.useEffect(() => {
    if (!isNativeApp()) return;
    if (MERCHANT_PATHS.test(pathname)) {
      openInBrowser(pathname + search);
      navigate('/', { replace: true });
      return;
    }
    if (RESTAURANT_APP_PATHS.test(pathname)) {
      if (pathname !== '/login' && !getToken()) navigate('/login', { replace: true });
      return;
    }
    // Staff device: reopen straight into the orders screen
    if (pathname === '/' && inRestaurantMode()) { navigate('/kitchen', { replace: true }); return; }
    if (!getCustomerToken() && !isGuest() && !OPEN_PATHS.test(pathname)) {
      // very first launch: a short welcome, then sign in
      let welcomed = true;
      try { welcomed = localStorage.getItem(WELCOMED_KEY) === '1'; } catch {}
      navigate(welcomed ? '/signin' : '/welcome', { replace: true });
    }
  }, [pathname, search, navigate]);
  return null;
}

// Merchant/staff screens get a clean portal chrome instead of the
// customer navbar (no search, cart, or 'List Your Restaurant').
function Shell() {
  const [cartOpen, setCartOpen] = React.useState(false);
  const { pathname } = useLocation();
  const isMerchantArea = /^\/(merchant|admin|kitchen|login|setup)/.test(pathname);
  const isKiosk = pathname.startsWith('/kiosk') || pathname.startsWith('/board');
  const native = isNativeApp();
  const isAuth = pathname.startsWith('/signin') || pathname.startsWith('/welcome');
  // Each move to another screen fades in, and a new screen starts at the top
  const mainRef = React.useRef(null);
  const navType = useNavigationType();
  React.useLayoutEffect(() => {
    const el = mainRef.current;
    if (el) { el.classList.remove('page-in'); void el.offsetWidth; el.classList.add('page-in'); }
    if (navType !== 'POP') window.scrollTo(0, 0);
  }, [pathname]); // eslint-disable-line

  return (
        <div className={`app ${native && !isAuth ? 'has-tabbar' : ''} ${!native && pathname === '/' ? 'is-landing' : ''}`}>
          <NativeGate />
          {isKiosk || isAuth || (!native && pathname === '/') || (native && /^\/(account|orders|rewards|checkout|restaurant\/[^/]+|order\/[^/]+)?$/.test(pathname)) ? null : (isMerchantArea && (native || pathname.startsWith('/kitchen'))) ? null : isMerchantArea ? (
            <nav className="portal-nav">
              <Link to="/" className="portal-brand">App-Thru <span>for restaurants</span></Link>
            </nav>
          ) : (
            <Navbar onCartClick={() => setCartOpen(true)} />
          )}
          <main className="main-content" ref={mainRef}>
            <Routes>
              <Route path="/" element={native ? <AppHome /> : <Landing />} />
              <Route path="/browse" element={<Home />} />
              <Route path="/signin" element={<SignIn />} />
              <Route path="/account" element={<AccountPage />} />
              <Route path="/restaurant/:id" element={<Restaurant />} />
              <Route path="/search" element={<Search />} />
              <Route path="/checkout" element={<Checkout />} />
              <Route path="/order/:id" element={<OrderConfirmation />} />
              <Route path="/pay/:id" element={<PayLink />} />
              <Route path="/app" element={<GetAppPage />} />
              <Route path="/orders" element={<Orders />} />
              <Route path="/rewards" element={<Rewards />} />
              <Route path="/welcome" element={<Welcome />} />
              <Route path="/kitchen" element={<KitchenPickup />} />
              <Route path="/voice" element={<VoiceOrder />} />
              <Route path="/kiosk" element={<KioskSelect />} />
              <Route path="/kiosk/:restaurantId" element={<Kiosk />} />
              <Route path="/board/:restaurantId" element={<OrderBoard />} />
              <Route path="/admin/:id" element={<RestaurantAdmin />} />
              <Route path="/register" element={<MerchantRegister />} />
              <Route path="/login" element={<MerchantLogin />} />
              <Route path="/merchant/:id" element={<MerchantDashboard />} />
              <Route path="/setup/:id" element={<SetupGuide />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/support" element={<Support />} />
              <Route path="/delete-account" element={<DeleteAccount />} />
            </Routes>
          </main>
          {native && !isAuth && !isMerchantArea && !isKiosk && <TabBar onCart={() => setCartOpen(true)} />}
          {native && isMerchantArea && <MerchantTabBar />}
          {!isMerchantArea && !isKiosk && !isAuth && (
            <CartSidebar isOpen={cartOpen} onClose={() => setCartOpen(false)} />
          )}
        </div>
  );
}

function App() {
  return (
    <CartProvider>
      <Router>
        <Shell />
      </Router>
    </CartProvider>
  );
}

export default App;
