import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { authHeaders } from '../utils/auth';
import PhoneAiPanel from '../components/PhoneAiPanel';
import { playNewOrderChime, autoUnlockOnFirstTap, startAlertLoop, stopAlertLoop } from '../utils/alertSound';
import { timeAgo, minutesSince } from '../utils/time';
import PhoneOrderSheet from '../components/PhoneOrderSheet';


function MerchantDashboard() {
  const { id } = useParams();
  const [tab, setTab] = useState('orders');
  const [data, setData] = useState(null);
  const [orders, setOrders] = useState([]);
  const [menu, setMenu] = useState([]);
  const [history, setHistory] = useState([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);
  const [notFound, setNotFoundState] = useState(false);
  const notFoundRef = useRef(false);
  const setNotFound = (v) => { notFoundRef.current = v; setNotFoundState(v); };
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem('appthru_sound') !== 'off');
  const [newIds, setNewIds] = useState(() => new Set());
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [stMonth, setStMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [stmt, setStmt] = useState(null);
  const [stmtLoading, setStmtLoading] = useState(false);
  const knownIdsRef = useRef(null);
  const soundOnRef = useRef(false);
  useEffect(() => { soundOnRef.current = soundOn; }, [soundOn]);
  useEffect(() => { autoUnlockOnFirstTap(); }, []);

  // Keep ringing until every new order has been tapped (acknowledged)
  useEffect(() => {
    if (soundOn && newIds.size > 0) startAlertLoop();
    else stopAlertLoop();
    return () => stopAlertLoop();
  }, [soundOn, newIds]);

  const acknowledge = (orderId) => {
    setNewIds(prev => {
      if (!prev.has(orderId)) return prev;
      const next = new Set(prev);
      next.delete(orderId);
      return next;
    });
  };

  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch(`/api/merchants/${id}/orders?limit=300`, { headers: { ...authHeaders() } });
      if (res.ok) { setHistory(await res.json()); setHistoryLoaded(true); }
    } catch {}
  }, [id]);
  useEffect(() => { if (tab === 'history' && !historyLoaded) loadHistory(); }, [tab, historyLoaded, loadHistory]);

  const loadStatement = useCallback(async (month) => {
    setStmtLoading(true);
    try {
      let st = null;
      for (let i = 0; i < 6; i++) { // Stripe fee lookups are batched; loop until all fetched
        const r = await fetch(`/api/merchants/${id}/statement?month=${month}`, { headers: { ...authHeaders() } });
        if (!r.ok) break;
        st = await r.json();
        setStmt(st);
        if (!st.fees_pending) break;
      }
    } catch {}
    setStmtLoading(false);
  }, [id]);
  useEffect(() => { if (tab === 'statement') loadStatement(stMonth); }, [tab, stMonth, loadStatement]);
  const shiftMonth = (n) => {
    const [y, m] = stMonth.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + n, 1));
    setStMonth(dt.toISOString().slice(0, 7));
  };
  const money = (v) => `$${Number(v || 0).toFixed(2)}`;

  const loadStats = useCallback(() => {
    fetch(`/api/merchants/${id}/stats`, { headers: { ...authHeaders() } })
      .then(async r => {
        if (r.status === 401 || r.status === 403) { setUnauthorized(true); return null; }
        if (r.status === 404) { setNotFound(true); return null; }
        if (!r.ok) { setTimeout(loadStats, 5000); return null; } // temporary error: keep trying
        return r.json();
      })
      .then(d => { if (d && d.restaurant) { setData(d); setNotFound(false); setLoading(false); } else if (notFoundRef.current) setLoading(false); })
      .catch(() => { setTimeout(loadStats, 5000); });
  }, [id]);

  const loadOrders = useCallback(async () => {
    try {
      const res = await fetch('/api/pickup-orders', { headers: { ...authHeaders() } });
      if (res.status === 401 || res.status === 403) { setUnauthorized(true); return; }
      if (!res.ok) return; // temporary error: keep last list, next poll retries
      const list = await res.json();
      const ids = new Set(list.map(o => o.id));
      if (knownIdsRef.current) {
        const fresh = list.filter(o => !knownIdsRef.current.has(o.id));
        if (fresh.length > 0) {
          setNewIds(prev => new Set([...prev, ...fresh.map(o => o.id)]));
          navigator.vibrate?.([300, 150, 300]);
        }
      }
      knownIdsRef.current = ids;
      setOrders(list);
    } catch {}
  }, []);

  const loadMenu = useCallback(() => {
    fetch(`/api/merchants/${id}/menu`, { headers: { ...authHeaders() } })
      .then(r => (r.ok ? r.json() : []))
      .then(setMenu)
      .catch(() => {});
  }, [id]);

  useEffect(() => {
    loadStats();
    loadOrders();
    loadMenu();
    const t = setInterval(loadOrders, 4000);
    const s = setInterval(loadStats, 30000);
    return () => { clearInterval(t); clearInterval(s); };
  }, [loadStats, loadOrders, loadMenu]);

  const isUnpaid = (o) => o.payment_status === 'unpaid';
  const payWord = (o) => (o.pay_method === 'cash' ? 'CASH' : 'TAP');
  const markPaid = async (orderId, method) => {
    await fetch(`/api/orders/${orderId}/mark-paid`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify({ method }) });
    loadOrders();
  };
  const onPhoneCreated = (o) => { if (knownIdsRef.current) knownIdsRef.current.add(o.id); loadOrders(); loadStats(); };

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
    loadOrders();
    loadStats();
  };

  const toggleItem = async (item) => {
    setMenu(m => m.map(x => (x.id === item.id ? { ...x, available: item.available ? 0 : 1 } : x)));
    await fetch(`/api/menu-items/${item.id}/availability`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ available: !item.available }),
    });
  };

  if (unauthorized) {
    return (
      <div className="error-page">
        <h2>Sign in required</h2>
        <p>Sign in as this restaurant's merchant to view the dashboard.</p>
        <Link to="/login" className="btn-primary">Merchant login</Link>
      </div>
    );
  }
  if (notFound) return <div className="error-page"><h2>Restaurant not found</h2></div>;
  if (loading || !data?.restaurant) return <div className="loading"><div className="spinner"></div></div>;

  const { restaurant, stats } = data;
  const menuByCat = menu.reduce((acc, it) => {
    (acc[it.category || 'Other'] = acc[it.category || 'Other'] || []).push(it);
    return acc;
  }, {});

  return (
    <div className="portal-page rs">
      {/* Header */}
      <div className="portal-header">
        <div className="portal-title">
          <h1>{restaurant.name}</h1>
          <span className="portal-status"><span className="portal-dot" /> Accepting orders</span>
        </div>
        <div className="portal-header-actions">
          <button className={`kitchen-sound-toggle ${soundOn ? 'on' : ''}`} onClick={() => {
            setSoundOn(v => { const n = !v; localStorage.setItem('appthru_sound', n ? 'on' : 'off'); if (n) playNewOrderChime(1); return n; });
            window.Notification?.requestPermission?.();
          }}>
            {soundOn ? 'Sound on' : 'Sound off'}
          </button>
          <button className="po-open-btn" onClick={() => setPhoneOpen(true)}>+ Phone order</button>
          <Link to={`/admin/${id}`} className="btn-secondary btn-sm">Settings</Link>
        </div>
      </div>

      {restaurant.approved === 0 && <div className="rm-pending" style={{ marginBottom: 16 }}><strong>Waiting for approval</strong><span>Customers cannot see your restaurant yet. We will email you as soon as it is live.</span></div>}

      {phoneOpen && <PhoneOrderSheet restaurantId={id} onClose={() => setPhoneOpen(false)} onCreated={onPhoneCreated} />}

      {/* Today at a glance */}
      <div className="portal-kpis">
        <div className="kpi">
          <div className="kpi-value">{stats.todayOrders ?? 0}</div>
          <div className="kpi-label">Orders (24h)</div>
        </div>
        <div className="kpi kpi-money">
          <div className="kpi-value">${(stats.todayRevenue ?? 0).toFixed(2)}</div>
          <div className="kpi-label">Sales (24h)</div>
        </div>
        <div className="kpi kpi-live">
          <div className="kpi-value">{orders.length}</div>
          <div className="kpi-label">In queue now</div>
        </div>
        <div className="kpi">
          <div className="kpi-value">${(stats.avgOrder ?? 0).toFixed(2)}</div>
          <div className="kpi-label">Avg order</div>
        </div>
      </div>

      {/* Tabs */}
      <div className="portal-tabs">
        <button className={tab === 'orders' ? 'portal-tab active' : 'portal-tab'} onClick={() => setTab('orders')}>
          Live Orders {orders.length > 0 && <span className="tab-badge">{orders.length}</span>}
        </button>
        <button className={tab === 'history' ? 'portal-tab active' : 'portal-tab'} onClick={() => setTab('history')}>History</button>
        <button className={tab === 'insights' ? 'portal-tab active' : 'portal-tab'} onClick={() => setTab('insights')}>Insights</button>
        <button className={tab === 'phoneai' ? 'portal-tab active' : 'portal-tab'} onClick={() => setTab('phoneai')}>Phone AI</button>
        <button className={tab === 'statement' ? 'portal-tab active' : 'portal-tab'} onClick={() => setTab('statement')}>Statement</button>
        <button className={tab === 'menu' ? 'portal-tab active' : 'portal-tab'} onClick={() => setTab('menu')}>Menu</button>
      </div>

      {/* ---- LIVE ORDERS ---- */}
      {tab === 'orders' && (
        orders.length === 0 ? (
          <div className="portal-empty">
            
            <h3>No orders in the queue</h3>
            <p>New orders appear here instantly{soundOn ? ' with a ring' : ' — enable sound above to hear them'}.</p>
          </div>
        ) : (
          <div className="portal-orders">
            {orders.map(o => (
              <div
                key={o.id}
                className={`portal-order status-${o.status} ${newIds.has(o.id) ? 'kitchen-card-new' : ''}`}
                onClick={() => acknowledge(o.id)}
              >
                {newIds.has(o.id) && <div className="kitchen-new-badge">NEW ORDER — tap to stop ringing</div>}
                <div className="po-top">
                  <span className="po-code">{o.pickup_code}{o.order_type === 'dinein' && <span className="dinein-badge">DINE-IN</span>}{o.source === 'phone' && <span className="phone-badge">PHONE</span>}{o.pay_method === 'cash' && <span className="cash-badge">CASH</span>}{o.scheduled_for && <span className="sched-badge">{'SCHEDULED ' + new Date(o.scheduled_for).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>}</span>
                  <span className={`po-time ${o.status === 'preparing' && minutesSince(o.created_at) > 45 ? 'kitchen-time-late' : ''}`}>{timeAgo(o.created_at)}</span>
                </div>
                <div className="po-customer">{o.customer_name || 'Guest'} · {o.customer_phone}</div>
                {o.note && <div className="order-note">Note: {o.note}</div>}
                {isUnpaid(o) && (
                  <div className="unpaid-bar" onClick={e => e.stopPropagation()}>
                    <span>NOT PAID · ${Number(o.total).toFixed(2)} · collect {payWord(o)} at pickup</span>
                    <button onClick={() => markPaid(o.id, o.pay_method === 'cash' ? 'cash' : 'tap')}>Mark paid</button>
                  </div>
                )}
                {(o.source === 'phone' || o.pay_method === 'cash') && !isUnpaid(o) && <div className="paid-bar">✓ PAID{o.payment_status === 'paid_in_store' ? ` (${payWord(o)})` : ''}</div>}
                <ul className="po-items">
                  {o.items.map((i, idx) => <li key={idx}>{i.quantity}× {i.name}</li>)}
                </ul>
                <div className="po-bottom">
                  <span className="po-total">${Number(o.total).toFixed(2)}</span>
                  {o.status === 'preparing' && minutesSince(o.created_at) <= 45 && (
                    <button className="btn-primary" onClick={() => updateStatus(o.id, 'ready')}>Ready · text customer</button>
                  )}
                  {o.status === 'preparing' && minutesSince(o.created_at) > 45 && (
                    <span className="po-old-actions">
                      <button className="btn-primary" onClick={(e) => { e.stopPropagation(); updateStatus(o.id, 'picked_up'); }}>Done · remove (no text)</button>
                      <button className="btn-secondary btn-sm" onClick={(e) => { e.stopPropagation(); updateStatus(o.id, 'ready'); }}>Text ready</button>
                    </span>
                  )}
                  {o.status === 'ready' && (
                    <button className="btn-secondary" onClick={() => updateStatus(o.id, 'picked_up')}>Picked up</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )
      )}

      {/* ---- INSIGHTS ---- */}
      {tab === 'history' && (
        <div className="history-panel">
          <div className="history-head">
            <span>{history.length} orders (newest first)</span>
            <button className="btn-secondary btn-sm" onClick={() => { setHistoryLoaded(false); loadHistory(); }}>Refresh</button>
          </div>
          {!historyLoaded && <p className="history-empty">Loading…</p>}
          {historyLoaded && history.length === 0 && <p className="history-empty">No orders yet.</p>}
          {history.map(o => (
            <div key={o.id} className="history-row">
              <div className="history-main">
                <span className="history-code">{o.pickup_code}</span>
                <span className="history-name">{o.customer_name || '—'}</span>
                {o.order_type === 'dinein' && <span className="dinein-badge">DINE-IN</span>}
                {o.source === 'phone' && <span className="phone-badge">PHONE</span>}
                <span className={`history-status hs-${o.status}`}>{o.status.replace('_',' ')}</span>
                <span className="history-total">${Number(o.total).toFixed(2)}</span>
              </div>
              <div className="history-sub">
                <span>{(o.items || []).map(i => `${i.quantity}× ${i.name}`).join(', ')}</span>
                <span className="history-time">{timeAgo(o.created_at)}</span>
              </div>
              {o.note && <div className="history-note">Note: {o.note}</div>}
            </div>
          ))}
        </div>
      )}

      {tab === 'phoneai' && <PhoneAiPanel restaurantId={id} />}

      {tab === 'statement' && (
        <div className="stmt">
          <div className="stmt-head">
            <button className="btn-secondary btn-sm" onClick={() => shiftMonth(-1)}>‹</button>
            <strong>{new Date(stMonth + '-01T12:00:00Z').toLocaleString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</strong>
            <button className="btn-secondary btn-sm" onClick={() => shiftMonth(1)} disabled={stMonth >= new Date().toISOString().slice(0, 7)}>›</button>
            <span className="stmt-spacer" />
            <button className="btn-secondary btn-sm" onClick={async () => {
              const r = await fetch(`/api/merchants/${id}/statement.csv?month=${stMonth}`, { headers: { ...authHeaders() } });
              const blob = await r.blob();
              const a = document.createElement('a');
              a.href = URL.createObjectURL(blob);
              a.download = `appthru-statement-${stMonth}.csv`;
              a.click();
            }}>⬇ Download CSV</button>
          </div>

          {(!stmt || stmt.month !== stMonth) && <p className="history-empty">{stmtLoading ? 'Building statement…' : 'No data.'}</p>}

          {stmt && stmt.month === stMonth && (
            <>
              <div className={`stmt-net ${stmt.settlement.net >= 0 ? 'pos' : 'neg'}`}>
                <div className="stmt-net-label">
                  {stmt.settlement.direction === 'appthru_pays_restaurant' ? 'App-Thru owes you' : 'You owe App-Thru'}
                </div>
                <div className="stmt-net-amount">{money(Math.abs(stmt.settlement.net))}</div>
                <div className="stmt-net-sub">
                  {money(stmt.settlement.owed_to_restaurant)} owed to you (online orders) − {money(stmt.settlement.owed_to_appthru)} owed to App-Thru (fees on in-store orders)
                  {stmt.fees_pending > 0 && <> · <em>{stmt.fees_pending} Stripe fee{stmt.fees_pending === 1 ? '' : 's'} still loading</em></>}
                </div>
              </div>

              <div className="stmt-grid">
                <div className="insight-card">
                  <h3>Online orders <small>paid in the app · App-Thru collected</small></h3>
                  <div className="insight-rows">
                    <div className="insight-row"><span>Orders</span><strong>{stmt.online.count}</strong></div>
                    <div className="insight-row"><span>Food</span><strong>{money(stmt.online.food)}</strong></div>
                    <div className="insight-row"><span>GST (5%)</span><strong>{money(stmt.online.gst)}</strong></div>
                    {stmt.online.appthru_fee > 0 && <div className="insight-row"><span>App-Thru fees paid by customers</span><strong>{money(stmt.online.appthru_fee)}</strong></div>}
                    <div className="insight-row"><span>Customers paid</span><strong>{money(stmt.online.total)}</strong></div>
                    {stmt.online.platform_fee > 0 && <div className="insight-row stmt-sub"><span>App-Thru fees paid by you (deducted)</span><strong>−{money(stmt.online.platform_fee)}</strong></div>}
                    <div className="insight-row stmt-sub"><span>Stripe fees ({stmt.online.stripe_fee_known}/{stmt.online.count} known) · paid by {stmt.processing_fee_payer === 'restaurant' ? 'you' : 'App-Thru'}</span><strong>{money(stmt.online.stripe_fee)}</strong></div>
                    <div className="insight-row stmt-total"><span>Owed to you</span><strong>{money(stmt.settlement.owed_to_restaurant)}</strong></div>
                  </div>
                </div>
                <div className="insight-card">
                  <h3>In-store orders <small>tap / cash at the counter · you collected</small></h3>
                  <div className="insight-rows">
                    <div className="insight-row"><span>Orders</span><strong>{stmt.instore.count}</strong></div>
                    <div className="insight-row"><span>Food</span><strong>{money(stmt.instore.food)}</strong></div>
                    <div className="insight-row"><span>GST (5%)</span><strong>{money(stmt.instore.gst)}</strong></div>
                    <div className="insight-row"><span>Collected by tap</span><strong>{money(stmt.instore.tap)}</strong></div>
                    <div className="insight-row"><span>Collected in cash</span><strong>{money(stmt.instore.cash)}</strong></div>
                    <div className="insight-row stmt-total"><span>App-Thru fees owed</span><strong>{money(stmt.settlement.owed_to_appthru)}</strong></div>
                  </div>
                </div>
                <div className="insight-card">
                  <h3>Other</h3>
                  <div className="insight-rows">
                    <div className="insight-row"><span>Cancelled / refunded (excluded)</span><strong>{stmt.cancelled.count} · {money(stmt.cancelled.refunded)}</strong></div>
                    {stmt.rewards && stmt.rewards.count > 0 && <div className="insight-row"><span>Rewards given (free items you funded)</span><strong>{stmt.rewards.count} · menu value {money(stmt.rewards.menu_value)}</strong></div>}
                    <div className="insight-row"><span>Still unpaid (not settled yet)</span><strong>{stmt.unpaid.count} · {money(stmt.unpaid.total)}</strong></div>
                    <div className="insight-row"><span>Total App-Thru fees this month</span><strong>{money(stmt.appthru.revenue)}</strong></div>
                  </div>
                  <p className="portal-hint">Full order-by-order detail is in the CSV. App-Thru fees shown without GST — confirm treatment with your accountant.</p>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'insights' && (
        <div className="portal-insights">
          <div className="insight-card">
            <h3>Sales</h3>
            <div className="insight-rows">
              <div className="insight-row"><span>Last 24 hours</span><strong>${(stats.todayRevenue ?? 0).toFixed(2)} · {stats.todayOrders ?? 0} orders</strong></div>
              <div className="insight-row"><span>Last 7 days</span><strong>${(stats.weekRevenue ?? 0).toFixed(2)} · {stats.weekOrders ?? 0} orders</strong></div>
              <div className="insight-row"><span>All time</span><strong>${stats.revenue.toFixed(2)} · {stats.totalOrders} orders</strong></div>
              <div className="insight-row"><span>Average order</span><strong>${(stats.avgOrder ?? 0).toFixed(2)}</strong></div>
            </div>
          </div>
          <div className="insight-card">
            <h3>Top sellers</h3>
            {(stats.topItems || []).length === 0 ? (
              <p className="portal-hint">Appears after your first orders.</p>
            ) : (
              <div className="insight-rows">
                {stats.topItems.map((t, i) => (
                  <div className="insight-row" key={t.name}>
                    <span>{i + 1}. {t.name}</span>
                    <strong>{t.qty} sold</strong>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="insight-card">
            <h3>Your links</h3>
            <div className="insight-rows">
              <div className="insight-row"><span>Kiosk screen</span><Link to={`/kiosk/${id}`} target="_blank" className="btn-secondary btn-sm">Open</Link></div>
              <div className="insight-row"><span>Kitchen tablet</span><Link to="/kitchen" target="_blank" className="btn-secondary btn-sm">Open</Link></div>
              <div className="insight-row"><span>QR signs</span><Link to={`/setup/${id}`} className="btn-secondary btn-sm">Print</Link></div>
              <div className="insight-row"><span>Accounting export (CSV)</span>
                <button className="btn-secondary btn-sm" onClick={async () => {
                  const r = await fetch(`/api/merchants/${id}/orders.csv`, { headers: { ...authHeaders() } });
                  const blob = await r.blob();
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(blob);
                  a.download = 'orders.csv';
                  a.click();
                }}>Download</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---- MENU ---- */}
      {tab === 'menu' && (
        <div className="portal-menu">
          <p className="portal-hint">Tap the toggle to mark an item sold out — it disappears from customers and the voice cashier instantly.</p>
          {Object.entries(menuByCat).map(([cat, items]) => (
            <div key={cat} className="portal-menu-section">
              <h3>{cat}</h3>
              {items.map(item => (
                <div key={item.id} className={`portal-menu-item ${item.available ? '' : 'sold-out'}`}>
                  <div className="pmi-info">
                    <strong>{item.name}</strong>
                    <span>${item.price.toFixed(2)}{item.available ? '' : ' · SOLD OUT'}</span>
                  </div>
                  <button
                    className={`availability-toggle ${item.available ? 'on' : ''}`}
                    onClick={() => toggleItem(item)}
                    aria-label={item.available ? 'Mark sold out' : 'Mark available'}
                  >
                    <span className="toggle-knob" />
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default MerchantDashboard;
