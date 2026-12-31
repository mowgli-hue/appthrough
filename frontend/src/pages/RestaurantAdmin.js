import React, { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { authHeaders } from '../utils/auth';

function RestaurantAdmin() {
  const { id } = useParams();
  const [restaurant, setRestaurant] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [form, setForm] = useState({
    greeting: '',
    pickup_instructions: '',
    agent_voice: 'friendly',
    drive_thru_enabled: true,
    accept_cash: true,
    processing_fee_payer: 'appthru',
    delivery_time: '',
    open_time: '',
    close_time: '',
    appthru_fee_payer: 'restaurant',
    rewards_enabled: false,
    rewards_points: 30,
    rewards_label: 'Free item',
    rewards_category: '',
    rewards_max_value: 4.5,
    notification_phone: '',
    contact_phone: '',
    notification_email: '',
    clover_mid: '',
    clover_token: '',
  });
  const [cloverStatus, setCloverStatus] = useState(null);
  // Phone assistant key: shown once when created
  const [agentKey, setAgentKey] = useState('');
  const [agentKeySet, setAgentKeySet] = useState(false);
  const [agentMsg, setAgentMsg] = useState('');
  const createAgentKey = async () => {
    if (agentKeySet && !window.confirm('Create a new key? The old key stops working straight away.')) return;
    setAgentMsg('');
    const r = await fetch(`/api/merchants/${id}/agent-key`, { method: 'POST', headers: { ...authHeaders() } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.key) return setAgentMsg('Could not create a key. Sign in as this restaurant and try again.');
    setAgentKey(d.key); setAgentKeySet(true);
  };
  const removeAgentKey = async () => {
    if (!window.confirm('Turn off the assistant key? The phone assistant will no longer be able to send orders.')) return;
    const r = await fetch(`/api/merchants/${id}/agent-key`, { method: 'DELETE', headers: { ...authHeaders() } });
    if (r.ok) { setAgentKey(''); setAgentKeySet(false); setAgentMsg('Key turned off.'); }
  };
  const testClover = async () => {
    setCloverStatus({ ok: null, message: 'Testing…' });
    const r = await fetch(`/api/merchants/${id}/clover/test`, { headers: { ...authHeaders() } });
    setCloverStatus(r.ok ? await r.json() : { ok: false, message: 'Sign in as this restaurant to test.' });
  };

  useEffect(() => {
    fetch(`/api/merchants/${id}/settings`, { headers: { ...authHeaders() } })
      .then(r => (r.ok ? r.json() : fetch(`/api/restaurants/${id}`, { headers: { ...authHeaders() } }).then(x => x.json())))
      .then(data => {
        setRestaurant(data);
        setForm({
          greeting: data.greeting || '',
          pickup_instructions: data.pickup_instructions || '',
          agent_voice: data.agent_voice || 'friendly',
          drive_thru_enabled: data.drive_thru_enabled !== 0,
          accept_cash: data.accept_cash !== 0,
          processing_fee_payer: data.processing_fee_payer === 'restaurant' ? 'restaurant' : 'appthru',
          delivery_time: data.delivery_time || '',
          open_time: data.open_time || '',
          close_time: data.close_time || '',
          appthru_fee_payer: data.appthru_fee_payer === 'customer' ? 'customer' : 'restaurant',
          rewards_enabled: Boolean(data.rewards_enabled),
          rewards_points: data.rewards_points || 30,
          rewards_label: data.rewards_label || 'Free item',
          rewards_category: data.rewards_category || '',
          rewards_max_value: data.rewards_max_value || 4.5,
          notification_phone: data.notification_phone || '',
          contact_phone: data.contact_phone || '',
          notification_email: data.notification_email || '',
          clover_mid: data.clover_mid || '',
          clover_token: data.clover_token || '',
        });
        setAgentKeySet(Boolean(data.agent_key_set));
        setLoading(false);
      });
  }, [id]);

  const handleSave = async () => {
    setSaving(true);
    setSaved(false);
    setSaveError('');
    const res = await fetch(`/api/restaurants/${id}/config`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(form),
    });
    setSaving(false);
    if (res.status === 401 || res.status === 403) {
      setSaveError('You must be signed in as this restaurant\'s merchant to save changes.');
      return;
    }
    if (!res.ok) {
      setSaveError('Could not save changes. Please try again.');
      return;
    }
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  };

  const update = (key, value) => setForm(f => ({ ...f, [key]: value }));

  if (loading) {
    return <div className="loading"><div className="spinner"></div></div>;
  }

  return (
    <div className="admin-page rs">
      <div className="rs-head">
        <h1>Settings</h1>
        <p>{restaurant.name}</p>
      </div>

      <div className="rs-stack">
        <section className="admin-card">
          <h3>Ordering</h3>
          <p className="rs-sub">What customers see when they order.</p>
          <label className="admin-label">
            Wait time shown to customers
            <small>How long an order usually takes. Customers see this on your menu page before they order. Change it any time, for example when you get busy.</small>
            <div className="admin-wait">
              {['5-10 min', '10-15 min', '15-20 min', '20-30 min'].map(t => (
                <button type="button" key={t} className={form.delivery_time === t ? 'on' : ''} onClick={() => update('delivery_time', t)}>{t}</button>
              ))}
            </div>
            <input
              type="text"
              className="admin-select"
              maxLength={30}
              placeholder="Or type your own, e.g. 8-12 min"
              value={form.delivery_time}
              onChange={e => update('delivery_time', e.target.value)}
            />
          </label>

          <label className="admin-label">
            Opening hours
            <small>Customers can schedule an order for later today or tomorrow, at any time inside these hours. If you close after midnight, just enter that time (for example 02:00).</small>
            <div className="admin-hours">
              <span>Open <input type="time" className="admin-select" value={form.open_time} onChange={e => update('open_time', e.target.value)} /></span>
              <span>Close <input type="time" className="admin-select" value={form.close_time} onChange={e => update('close_time', e.target.value)} /></span>
            </div>
          </label>

          <label className="admin-label">
            Cash at pickup
            <small>Let customers choose "Cash at pickup" in the app. Staff mark the order paid when they collect.</small>
            <div className="admin-toggle-row">
              <button
                className={`admin-toggle ${form.accept_cash ? 'on' : ''}`}
                onClick={() => update('accept_cash', !form.accept_cash)}
              >
                <span className="admin-toggle-knob" />
              </button>
              <span>{form.accept_cash ? 'Allowed' : 'Card only'}</span>
            </div>
          </label>

          <label className="admin-label">
            Pickup instructions
            <small>Shown to customers after they order (e.g. "Pick up at window #2")</small>
            <textarea
              className="admin-textarea"
              placeholder="Pick up at the counter near the entrance"
              value={form.pickup_instructions}
              onChange={e => update('pickup_instructions', e.target.value)}
              rows={2}
            />
          </label>

        </section>

        <section className="admin-card">
          <h3>Rewards</h3>
          
          <label className="admin-label">
            Rewards
            <small>Customers earn 1 point for every $1 they spend (before tax). When they reach the points below they can add one free item to an order. You fund the free item; it appears on your monthly Statement.</small>
            <div className="admin-toggle-row">
              <button
                className={`admin-toggle ${form.rewards_enabled ? 'on' : ''}`}
                onClick={() => update('rewards_enabled', !form.rewards_enabled)}
              >
                <span className="admin-toggle-knob" />
              </button>
              <span>{form.rewards_enabled ? 'On' : 'Off'}</span>
            </div>
          </label>
          {form.rewards_enabled && (
            <>
              <label className="admin-label">
                Points needed for the free item
                <input className="admin-select" type="number" min="1" value={form.rewards_points} onChange={e => update('rewards_points', e.target.value)} />
              </label>
              <label className="admin-label">
                What customers see
                <small>For example "Free chai".</small>
                <input className="admin-select" type="text" maxLength={40} value={form.rewards_label} onChange={e => update('rewards_label', e.target.value)} />
              </label>
              <label className="admin-label">
                Menu category the free item comes from
                <small>Type the category exactly as it appears on your menu, for example "Chai". Customers get the smallest size. Leave blank to allow any item.</small>
                <input className="admin-select" type="text" maxLength={60} value={form.rewards_category} onChange={e => update('rewards_category', e.target.value)} />
              </label>
              <label className="admin-label">
                Highest menu price that can be free ($)
                <small>Items priced above this cannot be claimed.</small>
                <input className="admin-select" type="number" min="1" step="0.25" value={form.rewards_max_value} onChange={e => update('rewards_max_value', e.target.value)} />
              </label>
            </>
          )}

        </section>

        <section className="admin-card">
          <h3>Fees</h3>
          
          <label className="admin-label">
            App-Thru fee on online orders
            <small>Who pays App-Thru's per-order fee when a customer pays in the app. If you pay, customers see food and tax only: the fee comes off your payout for orders paid in the app, and is billed on the monthly Statement for app orders paid in cash at pickup. Orders your staff enter by phone have no fee.</small>
            <div className="admin-toggle-row">
              <button
                className={`admin-toggle ${form.appthru_fee_payer === 'customer' ? 'on' : ''}`}
                onClick={() => update('appthru_fee_payer', form.appthru_fee_payer === 'customer' ? 'restaurant' : 'customer')}
              >
                <span className="admin-toggle-knob" />
              </button>
              <span>{form.appthru_fee_payer === 'customer' ? 'Customer pays (added at checkout)' : 'Restaurant pays (deducted from payout)'}</span>
            </div>
          </label>

          <label className="admin-label">
            Card processing fees (Stripe) on app orders
            <small>Who absorbs Stripe's ~2.9% + $0.30 on online payments. Shows on the monthly Statement.</small>
            <div className="admin-toggle-row">
              <button
                className={`admin-toggle ${form.processing_fee_payer === 'restaurant' ? 'on' : ''}`}
                onClick={() => update('processing_fee_payer', form.processing_fee_payer === 'restaurant' ? 'appthru' : 'restaurant')}
              >
                <span className="admin-toggle-knob" />
              </button>
              <span>{form.processing_fee_payer === 'restaurant' ? 'Restaurant pays (deducted from payout)' : 'App-Thru pays'}</span>
            </div>
          </label>

        </section>

        <section className="admin-card">
          <h3>Alerts and contact</h3>
          <p className="rs-sub">Where new orders are sent, and the number customers call.</p>
          <label className="admin-label">
            New-order text alerts
            <small>We text this number every time an order comes in (owner or manager's mobile)</small>
            <input
              type="tel"
              className="admin-textarea"
              style={{ minHeight: 'auto', padding: '10px 14px' }}
              placeholder="+1 403 555 0123"
              value={form.notification_phone}
              onChange={e => update('notification_phone', e.target.value)}
            />
          </label>

          <label className="admin-label">
            New-order email alerts
            <small>We also email this address every time an order comes in</small>
            <input
              type="email"
              className="admin-textarea"
              style={{ minHeight: 'auto', padding: '10px 14px' }}
              placeholder="orders@yourrestaurant.com"
              value={form.notification_email}
              onChange={e => update('notification_email', e.target.value)}
            />
          </label>

          <label className="admin-label">
            Phone number customers call
            <small>Shown as the "Call" button on the customer's order page. If blank, the alert number above is used.</small>
            <input
              type="tel"
              className="admin-textarea"
              style={{ minHeight: 'auto', padding: '10px 14px' }}
              placeholder="604 555 0123"
              value={form.contact_phone}
              onChange={e => update('contact_phone', e.target.value)}
            />
          </label>

        </section>

        <section className="admin-card">
          <h3>Phone assistant</h3>
          <p className="rs-sub">Lets a voice assistant that answers your phone send orders to your Orders screen.</p>
          <div className="admin-label">
            Assistant key
            <small>Give this key to whoever sets up your phone assistant. Orders it sends arrive as phone orders, for this location or your other locations. Keep the key private: anyone who has it can place orders.</small>
            {agentKey ? (
              <div className="rs-key">
                <code>{agentKey}</code>
                <button type="button" className="btn-secondary btn-sm" onClick={() => { navigator.clipboard?.writeText(agentKey); setAgentMsg('Copied.'); }}>Copy</button>
              </div>
            ) : (
              <span className="rs-keystate">{agentKeySet ? 'A key is active. It is only shown when created.' : 'No key yet.'}</span>
            )}
            {agentKey && <small>Copy it now. For safety it will not be shown again.</small>}
            <div className="admin-toggle-row">
              <button type="button" className="btn-secondary btn-sm" onClick={createAgentKey}>{agentKeySet ? 'Create a new key' : 'Create key'}</button>
              {agentKeySet && <button type="button" className="btn-secondary btn-sm" onClick={removeAgentKey}>Turn off</button>}
              {agentMsg && <span>{agentMsg}</span>}
            </div>
          </div>
        </section>

        <section className="admin-card">
          <h3>Clover POS</h3>
          <p className="rs-sub">Optional.</p>
          <div className="admin-clover">
                        <p className="admin-hint">Paid App-Thru orders appear on your Clover and print automatically. In your Clover dashboard: Account &amp; Setup → API tokens → create a token with Orders, Payments and Merchant access. Your Merchant ID is in the dashboard address bar after <code>/m/</code>.</p>
            <input className="admin-textarea" style={{ minHeight: 'auto', padding: '10px 14px' }} placeholder="Clover Merchant ID (e.g. 450SYFQ0RVPA1)" value={form.clover_mid} onChange={e => update('clover_mid', e.target.value)} />
            <input className="admin-textarea" style={{ minHeight: 'auto', padding: '10px 14px', marginTop: 8 }} type="password" placeholder="Clover API token" value={form.clover_token} onChange={e => update('clover_token', e.target.value)} />
            <button type="button" className="btn-secondary btn-sm" style={{ marginTop: 8 }} onClick={testClover}>Test connection</button>
            {cloverStatus && <p className={`admin-hint ${cloverStatus.ok ? 'ok' : cloverStatus.ok === false ? 'bad' : ''}`}>{cloverStatus.message}</p>}
          </div>

        </section>

        <section className="admin-card">
          <h3>In-store screens</h3>
          
          <label className="admin-label">
            Voice kiosk
            <small>Lets customers order by voice on a tablet in the store.</small>
            <div className="admin-toggle-row">
              <button
                className={`admin-toggle ${form.drive_thru_enabled ? 'on' : ''}`}
                onClick={() => update('drive_thru_enabled', !form.drive_thru_enabled)}
              >
                <span className="admin-toggle-knob" />
              </button>
              <span>{form.drive_thru_enabled ? 'Enabled' : 'Disabled'}</span>
            </div>
          </label>

          <label className="admin-label">
            Kiosk greeting
            <small>What the kiosk says when a customer walks up. Leave blank for the default.</small>
            <textarea
              className="admin-textarea"
              placeholder={`Welcome to ${restaurant.name}! How are you doing today?`}
              value={form.greeting}
              onChange={e => update('greeting', e.target.value)}
              rows={3}
            />
          </label>

          <label className="admin-label">
            Kiosk voice style
            <select
              className="admin-select"
              value={form.agent_voice}
              onChange={e => update('agent_voice', e.target.value)}
            >
              <option value="friendly">Friendly</option>
              <option value="professional">Professional</option>
              <option value="casual">Casual</option>
              <option value="enthusiastic">Enthusiastic</option>
            </select>
          </label>

          <div className="rs-links">
            <Link to={`/kiosk/${id}`} target="_blank" className="rs-link"><strong>Kiosk screen</strong><small>Voice ordering on a tablet</small></Link>
            <Link to={`/board/${id}`} target="_blank" className="rs-link"><strong>Order status board</strong><small>For a TV in the store</small></Link>
            <Link to={`/setup/${id}`} className="rs-link"><strong>QR signs</strong><small>Print for counter and tables</small></Link>
          </div>
        </section>

      </div>

      <div className="admin-save-bar">
        <button className="btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? 'Saving…' : 'Save changes'}
        </button>
        {saved && <span className="admin-saved">Saved</span>}
        {saveError && <span style={{ color: '#e53e3e', marginLeft: 12 }}>{saveError}</span>}
      </div>
    </div>
  );
}

export default RestaurantAdmin;
