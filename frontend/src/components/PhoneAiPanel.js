import React, { useCallback, useEffect, useState } from 'react';
import { authHeaders } from '../utils/auth';

// What the phone assistant (the AI answering the restaurant's line) has brought in.
const dayStr = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver' }).format(d);
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return dayStr(d); };
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const RANGES = [['Today', 0], ['7 days', 6], ['30 days', 29]];

export default function PhoneAiPanel({ restaurantId }) {
  const [from, setFrom] = useState(() => daysAgo(29));
  const [to, setTo] = useState(() => dayStr(new Date()));
  const [location, setLocation] = useState(restaurantId);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true); setErr('');
    try {
      const q = new URLSearchParams({ from, to, location }).toString();
      const r = await fetch(`/api/merchants/${restaurantId}/phone-ai?${q}`, { headers: { ...authHeaders() } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not load');
      setData(j);
    } catch (e) { setErr(e.message || 'Could not load'); }
    setBusy(false);
  }, [restaurantId, from, to, location]);
  useEffect(() => { load(); }, [load]);

  const preset = (n) => { setTo(dayStr(new Date())); setFrom(daysAgo(n)); };
  const activePreset = (n) => to === dayStr(new Date()) && from === daysAgo(n);
  const when = (t) => new Date(String(t).replace(' ', 'T') + 'Z').toLocaleString('en-CA', { timeZone: 'America/Vancouver', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const state = (o) => (o.status === 'cancelled' ? ['Cancelled', 'bad'] : !o.paid ? ['Not paid', 'warn'] : ['ready', 'picked_up', 'completed', 'delivered'].includes(o.status) ? ['Completed', 'ok'] : ['In the kitchen', '']);

  return (
    <div className="pai">
      <div className="pai-head">
        <div>
          <h2>Phone AI</h2>
          <p>Orders your AI phone cashier took on calls.</p>
        </div>
        <button className="btn-secondary btn-sm" onClick={load} disabled={busy}>{busy ? 'Loading…' : 'Refresh'}</button>
      </div>

      <div className="pai-filters">
        <div className="pai-presets">
          {RANGES.map(([label, n]) => (
            <button key={label} type="button" className={activePreset(n) ? 'on' : ''} onClick={() => preset(n)}>{label}</button>
          ))}
        </div>
        <label>From <input type="date" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} /></label>
        <label>To <input type="date" value={to} min={from} onChange={e => e.target.value && setTo(e.target.value)} /></label>
        {data && data.locations.length > 1 && (
          <label>Location
            <select value={location} onChange={e => setLocation(e.target.value)}>
              {data.locations.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
              <option value="all">All locations</option>
            </select>
          </label>
        )}
      </div>

      {err && <p className="history-empty">{err}</p>}
      {data && (
        <>
          <div className="pai-cards">
            <div className="pai-card"><span>AI orders received</span><strong>{data.received}</strong><small>{data.in_progress > 0 ? `${data.in_progress} in the kitchen now` : 'placed by the phone assistant'}</small></div>
            <div className="pai-card"><span>Completed</span><strong>{data.completed}</strong><small>made and paid</small></div>
            <div className="pai-card accent"><span>Revenue</span><strong>{money(data.revenue)}</strong><small>from completed AI orders</small></div>
            <div className="pai-card"><span>Average order</span><strong>{money(data.average)}</strong><small>per completed order</small></div>
            <div className={`pai-card ${data.cancelled + data.unpaid > 0 ? 'warn' : ''}`}><span>Cancelled / not paid</span><strong>{data.cancelled} / {data.unpaid}</strong><small>{data.unpaid > 0 ? `${money(data.unpaid_value)} still to collect` : 'nothing outstanding'}</small></div>
          </div>

          <h3 className="pai-sub">Latest AI orders</h3>
          {data.recent.length === 0 && <p className="history-empty">No phone-assistant orders in these dates.</p>}
          {data.recent.map(o => {
            const [label, tone] = state(o);
            return (
              <div key={o.id} className="history-row">
                <div className="history-main">
                  <span className="history-code">{o.code}</span>
                  <span className="history-name">{o.type}{data.location === 'all' && o.where ? ` · ${o.where}` : ''}</span>
                  <span className={`pai-state ${tone}`}>{label}</span>
                  <span className="history-total">{money(o.total)}</span>
                </div>
                <div className="history-sub">
                  <span>{o.items.join(', ')}</span>
                  <span className="history-time">{when(o.at)}</span>
                </div>
                {o.note && <div className="history-note">Note: {o.note}</div>}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
