import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../components/Icon';
import { getCustomerToken, customerHeaders, updateProfile } from '../utils/customer';

const day = (s) => {
  const d = new Date(String(s).replace(' ', 'T') + 'Z');
  return isNaN(d) ? '' : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
};

// Rewards tab: every place where the customer has points, and what they can claim
export default function Rewards() {
  const signedIn = Boolean(getCustomerToken());
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);

  const load = () => fetch('/api/customers/me/rewards', { headers: { ...customerHeaders() } })
    .then(r => (r.ok ? r.json() : { phone_known: true, places: [] }))
    .then(setData).catch(() => setData({ phone_known: true, places: [] }));
  useEffect(() => { if (signedIn) load(); }, [signedIn]); // eslint-disable-line

  const savePhone = async (e) => {
    e.preventDefault();
    setErr('');
    if (phone.replace(/\D/g, '').length < 10) return setErr('Enter your 10-digit mobile number.');
    setSaving(true);
    const r = await fetch('/api/customers/me', { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...customerHeaders() }, body: JSON.stringify({ phone }) });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) return setErr(d.error || 'Could not save your number.');
    if (d.customer) updateProfile(d.customer);
    load();
  };

  return (
    <div className="v2">
      <div className="rw">
        <h1>Rewards</h1>
        <p className="rw-sub">Earn points when you order in the app. Claim your reward at checkout.</p>

        {!signedIn && (
          <div className="rw-empty">
            <Icon name="gift" size={40} />
            <h2>Sign in to see your points</h2>
            <p>Your points are saved to your account, so they follow you to any phone.</p>
            <Link to="/signin" className="v2-btn">Sign in</Link>
          </div>
        )}

        {signedIn && !data && <div className="loading"><div className="spinner"></div></div>}

        {signedIn && data && !data.phone_known && (
          <form className="rw-empty" onSubmit={savePhone}>
            <Icon name="phone" size={36} />
            <h2>Add your mobile number</h2>
            <p>Points are saved to the number you order with. Add it once and your points appear here.</p>
            <input type="tel" inputMode="tel" autoComplete="tel" placeholder="604 555 0123" value={phone} onChange={e => setPhone(e.target.value)} />
            {err && <span className="rw-err">{err}</span>}
            <button className="v2-btn" disabled={saving}>{saving ? 'Saving…' : 'Show my points'}</button>
          </form>
        )}

        {signedIn && data && data.phone_known && data.places.length === 0 && (
          <div className="rw-empty">
            <Icon name="gift" size={40} />
            <h2>No points yet</h2>
            <p>Order from a place that offers rewards and your points will show up here.</p>
            <Link to="/" className="v2-btn">Find a place</Link>
          </div>
        )}

        {signedIn && data && data.places.map(p => (
          <section key={p.restaurant_id} className={`rw-card ${p.can_claim ? 'ready' : ''}`}>
            <div className="rw-top">
              <div>
                <h2>{p.name}</h2>
                <span>{p.can_claim ? `${p.label} ready to claim` : `${p.to_go} more for a ${String(p.label).toLowerCase()}`}</span>
              </div>
              <strong>{p.points}<small>points</small></strong>
            </div>
            <div className="v2-rewards-bar"><i style={{ width: `${Math.min(100, (p.points / p.points_needed) * 100)}%` }} /></div>
            <div className="rw-actions">
              <Link to={`/restaurant/${p.restaurant_id}`} className="v2-btn">{p.can_claim ? 'Order and claim' : 'Order and earn'}</Link>
              <button type="button" className="v2-linkbtn" onClick={() => setOpen(open === p.restaurant_id ? null : p.restaurant_id)}>
                {open === p.restaurant_id ? 'Hide history' : 'Points history'}
              </button>
            </div>
            {open === p.restaurant_id && (
              <ul className="rw-hist">
                {p.history.map((h, i) => (
                  <li key={i}>
                    <span>{day(h.at)}{h.kind === 'redeem' ? ` · ${p.label} claimed` : h.kind === 'bonus' ? ' · Welcome bonus' : h.where ? ` · ${h.where}` : ''}</span>
                    <b className={h.points > 0 ? 'plus' : ''}>{h.points > 0 ? `+${h.points}` : h.points}</b>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
