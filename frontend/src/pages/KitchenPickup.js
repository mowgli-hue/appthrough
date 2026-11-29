import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { authHeaders, getToken, getRestaurantId } from '../utils/auth';
import { playNewOrderChime, autoUnlockOnFirstTap, startAlertLoop, stopAlertLoop } from '../utils/alertSound';
import { formatTime, timeAgo, minutesSince } from '../utils/time';
import PhoneOrderSheet from '../components/PhoneOrderSheet';


function KitchenPickup() {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [unauthorized, setUnauthorized] = useState(!getToken());
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem('appthru_sound') !== 'off');
  const [view, setView] = useState('orders'); // orders | stock
  const [menu, setMenu] = useState([]);
  const [newIds, setNewIds] = useState(() => new Set());
  const [phoneOpen, setPhoneOpen] = useState(false);
  const knownIdsRef = useRef(null); // null until first successful load
  const soundOnRef = useRef(false);
  useEffect(() => { soundOnRef.current = soundOn; }, [soundOn]);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/pickup-orders', { headers: { ...authHeaders() } });
      if (res.status === 401 || res.status === 403) {
        setUnauthorized(true);
        return;
      }
      if (!res.ok) return; // temporary error: keep showing the last list
      const data = await res.json();
      setUnauthorized(false);
      setOrders(data);

      // Ring + highlight when an order we haven't seen arrives (skip first load)
      const ids = new Set(data.map(o => o.id));
      if (knownIdsRef.current) {
        const fresh = data.filter(o => !knownIdsRef.current.has(o.id)).map(o => o.id);
        if (fresh.length > 0) {
          setNewIds(prev => new Set([...prev, ...fresh]));
          navigator.vibrate?.([300, 150, 300]);
          if (window.Notification?.permission === 'granted') {
            new Notification('New pickup order!', { body: `${fresh.length} new order(s) in the queue` });
          }
        }
      }
      knownIdsRef.current = ids;
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const interval = setInterval(load, 4000);
    return () => clearInterval(interval);
  }, [load]);

  // Keep the screen on while the orders screen is open (staff tablet / phone)
  useEffect(() => {
    let lock = null, off = false;
    const get = async () => { try { if (!off && navigator.wakeLock && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch {} };
    get();
    document.addEventListener('visibilitychange', get);
    return () => { off = true; document.removeEventListener('visibilitychange', get); try { lock && lock.release(); } catch {} };
  }, []);

  const acknowledge = (orderId) => {
    setNewIds(prev => {
      if (!prev.has(orderId)) return prev;
      const next = new Set(prev);
      next.delete(orderId);
      return next;
    });
  };

  useEffect(() => { autoUnlockOnFirstTap(); }, []);

  // Keep ringing until every new order has been tapped (acknowledged)
  useEffect(() => {
    if (soundOn && newIds.size > 0) startAlertLoop();
    else stopAlertLoop();
    return () => stopAlertLoop();
  }, [soundOn, newIds]);

  const loadMenu = useCallback(() => {
    const rid = getRestaurantId();
    if (!rid) return;
    fetch(`/api/merchants/${rid}/menu`, { headers: { ...authHeaders() } })
      .then(r => (r.ok ? r.json() : []))
      .then(setMenu)
      .catch(() => {});
  }, []);
  useEffect(() => { loadMenu(); }, [loadMenu]);

  const toggleItem = async (item) => {
    setMenu(m => m.map(x => (x.id === item.id ? { ...x, available: item.available ? 0 : 1 } : x)));
    await fetch(`/api/menu-items/${item.id}/availability`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ available: !item.available }),
    });
  };

  const toggleSound = () => {
    setSoundOn(prev => {
      const next = !prev;
      localStorage.setItem('appthru_sound', next ? 'on' : 'off');
      if (next) {
        playNewOrderChime(1); // user gesture unlocks audio + confirms volume
        window.Notification?.requestPermission?.();
      }
      return next;
    });
  };

  const isUnpaid = (o) => o.payment_status === 'unpaid';
  const payWord = (o) => (o.pay_method === 'cash' ? 'CASH' : 'TAP');
  const markPaid = async (orderId, method) => {
    await fetch(`/api/orders/${orderId}/mark-paid`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify({ method }) });
    load();
  };
  // Staff created this order themselves: don't ring for it
  const onPhoneCreated = (o) => { if (knownIdsRef.current) knownIdsRef.current.add(o.id); load(); };

  const updateStatus = async (orderId, status) => {
    const ord = orders.find(o => o.id === orderId);
    if (status === 'picked_up' && ord && isUnpaid(ord)) {
      if (!window.confirm(`${ord.pickup_code} is NOT PAID ($${Number(ord.total).toFixed(2)} ${payWord(ord)}).\n\nOK = customer paid now, mark paid & picked up.`)) return;
      await fetch(`/api/orders/${orderId}/mark-paid`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify({ method: ord.pay_method === 'cash' ? 'cash' : 'tap' }) });
    }
    acknowledge(orderId);
    await fetch(`/api/orders/${orderId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ status }),
    });
    load();
  };

  if (unauthorized) {
    return (
      <div className="kitchen-page">
        <div className="kitchen-header kitchen-header-simple">
          <h1>Orders</h1>
        </div>
        <p>Sign in as the restaurant to see orders.</p>
        <Link to="/login" className="btn-primary">Merchant login</Link>
      </div>
    );
  }

  if (loading) {
    return <div className="loading"><div className="spinner"></div></div>;
  }

  return (
    <div className="kitchen-page">
      <div className="kitchen-header kitchen-header-simple">
        <div className="kitchen-views">
          <button className={view === 'orders' ? 'kview active' : 'kview'} onClick={() => setView('orders')}>Orders</button>
          <button className={view === 'stock' ? 'kview active' : 'kview'} onClick={() => { setView('stock'); loadMenu(); }}>Sold out</button>
        </div>
        <button className="po-open-btn" onClick={() => setPhoneOpen(true)}>📞 + Phone order</button>
        <button
          className={`kitchen-sound-toggle ${soundOn ? 'on' : ''}`}
          onClick={toggleSound}
        >
          {soundOn ? '🔔 Sound on' : '🔕 Tap to enable sound'}
        </button>
      </div>

      {phoneOpen && (
        <PhoneOrderSheet restaurantId={getRestaurantId()} onClose={() => setPhoneOpen(false)} onCreated={onPhoneCreated} />
      )}

      {view === 'stock' && (
        <div className="portal-menu">
          <p className="portal-hint">Flip the toggle when something runs out — customers stop seeing it instantly.</p>
          {menu.map(item => (
            <div key={item.id} className={`portal-menu-item ${item.available ? '' : 'sold-out'}`}>
              <div className="pmi-info">
                <strong>{item.name}</strong>
                <span>{item.category}{item.available ? '' : ' · SOLD OUT'}</span>
              </div>
              <button className={`availability-toggle ${item.available ? 'on' : ''}`} onClick={() => toggleItem(item)}>
                <span className="toggle-knob" />
              </button>
            </div>
          ))}
        </div>
      )}

      {view === 'orders' && (orders.length === 0 ? (
        <div className="no-results">
          <span className="no-results-icon">🧑‍🍳</span>
          <h2>No pickup orders in the queue</h2>
          <p>New walk-up pickup orders will appear here in real time.</p>
        </div>
      ) : (
        <div className="kitchen-grid">
          {orders.map(order => (
            <div
              key={order.id}
              className={`kitchen-card status-${order.status} ${newIds.has(order.id) ? 'kitchen-card-new' : ''}`}
              onClick={() => acknowledge(order.id)}
            >
              {newIds.has(order.id) && <div className="kitchen-new-badge">NEW ORDER — tap to stop ringing</div>}
              <div className="kitchen-card-top">
                <div className="kitchen-code">{order.pickup_code}{order.order_type === 'dinein' && <span className="dinein-badge">DINE-IN</span>}{order.source === 'phone' && <span className="phone-badge">📞 PHONE</span>}{order.pay_method === 'cash' && <span className="cash-badge">💵 CASH</span>}</div>
                <span className={`status-badge status-${order.status}`}>
                  {order.status}
                </span>
              </div>
              <div className="kitchen-meta">
                <strong>{order.customer_name || 'Guest'}</strong>
                <span>📞 {order.customer_phone}</span>
                <span className={`kitchen-time ${order.status === 'preparing' && minutesSince(order.created_at) > 45 ? 'kitchen-time-late' : ''}`}>
                  {timeAgo(order.created_at)} · {formatTime(order.created_at)}
                </span>
              </div>
              {order.note && <div className="order-note">📝 {order.note}</div>}
              {isUnpaid(order) && (
                <div className="unpaid-bar" onClick={e => e.stopPropagation()}>
                  <span>{order.pay_method === 'cash' ? '💵' : '💳'} NOT PAID · ${Number(order.total).toFixed(2)} · collect {payWord(order)} at pickup</span>
                  <button onClick={() => markPaid(order.id, order.pay_method === 'cash' ? 'cash' : 'tap')}>Mark paid</button>
                </div>
              )}
              {(order.source === 'phone' || order.pay_method === 'cash') && !isUnpaid(order) && <div className="paid-bar">✓ PAID{order.payment_status === 'paid_in_store' ? ` (${payWord(order)})` : ''}</div>}
              <ul className="kitchen-items">
                {order.items.map((item, i) => (
                  <li key={i}>
                    <span>{item.quantity}x {item.name}</span>
                  </li>
                ))}
              </ul>
              <div className="kitchen-actions">
                {order.status === 'preparing' && minutesSince(order.created_at) <= 45 && (
                  <button
                    className="btn-primary"
                    onClick={() => updateStatus(order.id, 'ready')}
                  >
                    🛎️ Mark Ready &amp; Notify
                  </button>
                )}
                {order.status === 'preparing' && minutesSince(order.created_at) > 45 && (
                  <>
                    <button className="btn-primary" onClick={(e) => { e.stopPropagation(); updateStatus(order.id, 'picked_up'); }}>
                      ✓ Done — remove (no text)
                    </button>
                    <button className="btn-secondary" onClick={(e) => { e.stopPropagation(); updateStatus(order.id, 'ready'); }}>
                      Text customer it's ready
                    </button>
                  </>
                )}
                {order.status === 'ready' && (
                  <button
                    className="btn-secondary"
                    onClick={() => updateStatus(order.id, 'picked_up')}
                  >
                    ✅ Mark Picked Up
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export default KitchenPickup;
