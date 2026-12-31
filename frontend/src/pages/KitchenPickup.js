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
  const [restName, setRestName] = useState('');
  const [pendingApproval, setPendingApproval] = useState(false);
  const [wait, setWait] = useState('');
  const WAITS = ['5-10 min', '10-15 min', '15-20 min', '20-30 min', '30-45 min'];
  // The wait time customers see before ordering: change it here when it gets busy
  const changeWait = async (v) => {
    const before = wait;
    setWait(v);
    const r = await fetch(`/api/restaurants/${getRestaurantId()}/config`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify({ delivery_time: v }) }).catch(() => null);
    if (!r || !r.ok) { setWait(before); window.alert('Could not change the wait time. Check your connection and try again.'); }
  };
  // "Ready in 15 min" for one order: the customer's order page counts down from it
  const setEta = async (orderId, minutes) => {
    setOrders(list => list.map(o => (o.id === orderId ? { ...o, eta_minutes: minutes } : o)));
    const r = await fetch(`/api/orders/${orderId}/eta`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify({ minutes }) }).catch(() => null);
    if (!r || !r.ok) { window.alert('Could not set the time. Check your connection and try again.'); load(); }
  };
  useEffect(() => {
    const rid = getRestaurantId();
    if (!rid) return;
    fetch(`/api/restaurants/${rid}`, { headers: { ...authHeaders() } }).then(r => (r.ok ? r.json() : null)).then(d => { if (d && d.name) { setRestName(d.name); setPendingApproval(d.approved === 0); setWait(d.delivery_time || ''); } }).catch(() => {});
  }, []);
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
      <div className="rm"><div className="rm-empty">
        <h2>Sign in to see orders</h2>
        <p>Use your restaurant's App-Thru login.</p>
        <Link to="/login" className="rm-btn" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>Restaurant sign in</Link>
      </div></div>
    );
  }

  if (loading) {
    return <div className="loading"><div className="spinner"></div></div>;
  }

  const preparing = orders.filter(o => o.status !== 'ready');
  const ready = orders.filter(o => o.status === 'ready');
  const list = view === 'ready' ? ready : preparing;
  const late = (o) => o.status === 'preparing' && minutesSince(o.created_at) > 45;

  return (
    <div className="rm">
      <header className="rm-head">
        <div className="rm-title">
          <h1>{restName || 'Orders'}</h1>
          <span className="rm-live"><i /> Live · {orders.length} in queue</span>
        </div>
        <button type="button" className={`rm-sound ${soundOn ? 'on' : ''}`} onClick={toggleSound} aria-pressed={soundOn}>
          <span className="rm-sound-knob" />
          <span className="rm-sound-t">{soundOn ? 'Sound on' : 'Sound off'}</span>
        </button>
      </header>

      {pendingApproval && <div className="rm-pending"><strong>Waiting for approval</strong><span>Customers cannot see your restaurant yet. We will email you as soon as it is live. You can set up your menu and settings in the meantime.</span></div>}
      <label className="rm-wait">
        <span><strong>Wait time customers see</strong><small>Change it any time, for example when it gets busy</small></span>
        <select value={WAITS.includes(wait) ? wait : ''} onChange={e => e.target.value && changeWait(e.target.value)}>
          {!WAITS.includes(wait) && <option value="">{wait || 'Not set'}</option>}
          {WAITS.map(w => <option key={w} value={w}>{w}</option>)}
        </select>
      </label>
      <div className="rm-seg" role="tablist">
        <button type="button" role="tab" aria-selected={view === 'orders'} className={view === 'orders' ? 'on' : ''} onClick={() => setView('orders')}>Preparing<b>{preparing.length}</b></button>
        <button type="button" role="tab" aria-selected={view === 'ready'} className={view === 'ready' ? 'on' : ''} onClick={() => setView('ready')}>Ready<b>{ready.length}</b></button>
        <button type="button" role="tab" aria-selected={view === 'stock'} className={view === 'stock' ? 'on' : ''} onClick={() => { setView('stock'); loadMenu(); }}>Sold out</button>
      </div>

      {phoneOpen && (
        <PhoneOrderSheet restaurantId={getRestaurantId()} onClose={() => setPhoneOpen(false)} onCreated={onPhoneCreated} />
      )}

      {view === 'stock' && (
        <div className="rm-stock">
          <p className="rm-hint">Switch an item off when it runs out. Customers stop seeing it straight away.</p>
          {menu.map(item => (
            <div key={item.id} className={`rm-stock-row ${item.available ? '' : 'off'}`}>
              <div><strong>{item.name}</strong><span>{item.category}{item.available ? '' : ' · Sold out'}</span></div>
              <button type="button" className={`rm-switch ${item.available ? 'on' : ''}`} onClick={() => toggleItem(item)} aria-label={item.available ? 'Mark sold out' : 'Mark available'}><i /></button>
            </div>
          ))}
        </div>
      )}

      {view !== 'stock' && (list.length === 0 ? (
        <div className="rm-empty">
          <div className="rm-empty-ring"><i /></div>
          <h2>{view === 'ready' ? 'Nothing waiting for pickup' : 'All caught up'}</h2>
          <p>{view === 'ready' ? 'Orders you mark ready will wait here until they are picked up.' : `New orders show up here the moment they are placed${soundOn ? ', with a ring.' : '. Turn sound on to hear them.'}`}</p>
        </div>
      ) : (
        <div className="rm-list">
          {list.map(order => {
            const isNew = newIds.has(order.id);
            return (
              <article key={order.id} className={`rm-card ${isNew ? 'new' : ''} ${order.status === 'ready' ? 'ready' : ''}`} onClick={() => acknowledge(order.id)}>
                {isNew && <div className="rm-newbar">New order · tap to stop ringing</div>}
                <div className="rm-card-top">
                  <span className="rm-code">{order.pickup_code}</span>
                  <span className={`rm-time ${late(order) ? 'late' : ''}`}>{timeAgo(order.created_at)}<small>{formatTime(order.created_at)}</small></span>
                </div>
                <div className="rm-who">
                  <strong>{order.customer_name || 'Guest'}</strong>
                  {order.customer_phone && <a href={`tel:${order.customer_phone}`} onClick={e => e.stopPropagation()}>{order.customer_phone}</a>}
                </div>
                <div className="rm-chips">
                  <span className="rm-chip">{order.order_type === 'dinein' ? 'Dine-in' : 'Takeout'}</span>
                  {order.source === 'phone' && <span className="rm-chip">Phone order</span>}
                  {isUnpaid(order)
                    ? <span className="rm-chip warn">Not paid · {payWord(order) === 'CASH' ? 'cash' : 'tap'}</span>
                    : <span className="rm-chip ok">Paid{order.payment_status === 'paid_in_store' ? ` · ${payWord(order) === 'CASH' ? 'cash' : 'tap'}` : ''}</span>}
                </div>
                {order.scheduled_for && <div className="rm-sched">Scheduled · {new Date(order.scheduled_for).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</div>}
                <ul className="rm-items">
                  {order.items.map((item, k) => (<li key={k}><b>{item.quantity}</b><span>{item.name}</span></li>))}
                </ul>
                {order.note && <div className="rm-note"><b>Note</b>{order.note}</div>}
                {isUnpaid(order) && (
                  <div className="rm-unpaid" onClick={e => e.stopPropagation()}>
                    <span>Collect <strong>${Number(order.total).toFixed(2)}</strong> by {payWord(order) === 'CASH' ? 'cash' : 'tap'} at pickup</span>
                    <button type="button" onClick={() => markPaid(order.id, order.pay_method === 'cash' ? 'cash' : 'tap')}>Mark paid</button>
                  </div>
                )}
                {order.status === 'preparing' && !late(order) && (
                  <div className="rm-eta" onClick={e => e.stopPropagation()}>
                    <span>Ready in</span>
                    {[5, 10, 15, 20, 30].map(m => (
                      <button type="button" key={m} className={Number(order.eta_minutes) === m ? 'on' : ''} onClick={() => setEta(order.id, m)}>{m}</button>
                    ))}
                    <span>min</span>
                  </div>
                )}
                <div className="rm-actions" onClick={e => e.stopPropagation()}>
                  <span className="rm-total">${Number(order.total).toFixed(2)}</span>
                  {order.status === 'preparing' && !late(order) && (
                    <button type="button" className="rm-btn" onClick={() => updateStatus(order.id, 'ready')}>Ready · text customer</button>
                  )}
                  {late(order) && (
                    <>
                      <button type="button" className="rm-btn ghost" onClick={() => updateStatus(order.id, 'ready')}>Text ready</button>
                      <button type="button" className="rm-btn" onClick={() => updateStatus(order.id, 'picked_up')}>Done · remove</button>
                    </>
                  )}
                  {order.status === 'ready' && (
                    <button type="button" className="rm-btn green" onClick={() => updateStatus(order.id, 'picked_up')}>Picked up</button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ))}

      <button type="button" className="rm-fab" onClick={() => setPhoneOpen(true)}>+ Phone order</button>
    </div>
  );
}

export default KitchenPickup;
