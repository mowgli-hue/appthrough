import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { IOS_URL, ANDROID_URL } from '../components/GetApp';

// appthru.ca home page (website only; the app has its own home screen)
export default function Landing() {
  const [restaurants, setRestaurants] = useState([]);
  useEffect(() => {
    fetch('/api/restaurants').then(r => (r.ok ? r.json() : [])).then(setRestaurants).catch(() => {});
  }, []);

  return (
    <div className="lp">
      <section className="lp-hero">
        <div className="lp-wrap lp-hero-grid">
          <div>
            <p className="lp-eyebrow">Order ahead · Pickup · Dine-in</p>
            <h1>Order ahead.<br /><em>Skip the line.</em></h1>
            <p className="lp-lead">Order from local restaurants and cafés on your phone. We text you the moment it's ready, so you walk up, show your code and go.</p>
            <div className="lp-cta">
              <a className="lp-btn" href="#places">Order now</a>
              <a className="lp-btn ghost" href={IOS_URL} target="_blank" rel="noopener noreferrer"> App Store</a>
              <a className="lp-btn ghost" href={ANDROID_URL} target="_blank" rel="noopener noreferrer">▶ Google Play</a>
            </div>
            <p className="lp-fine">No app needed to order. Scan the code at the counter or order right here.</p>
          </div>
          <div className="lp-phone" aria-hidden="true">
            <div className="lp-ticket">
              <span className="lp-ticket-l">Pickup code</span>
              <span className="lp-ticket-c">L<i>-</i>42</span>
              <span className="lp-ticket-s">● Ready — walk up and show this</span>
            </div>
            <div className="lp-sms">🛎️ App-Thru: Your order is READY! Walk up and show code L-42.</div>
          </div>
        </div>
      </section>

      <section className="lp-sec">
        <div className="lp-wrap">
          <h2>How it works</h2>
          <div className="lp-steps">
            <div className="lp-step"><b>1</b><h3>Order from your phone</h3><p>Scan the QR at the restaurant or open App-Thru. Tap what you want, or just say it: “two kadak chai and a samosa”.</p></div>
            <div className="lp-step"><b>2</b><h3>Pay how you like</h3><p>Card, Apple Pay, or cash at pickup. Your order goes straight to the kitchen.</p></div>
            <div className="lp-step"><b>3</b><h3>Get a text when it's ready</h3><p>No standing at the counter. Walk up, show your pickup code, and you're done.</p></div>
          </div>
        </div>
      </section>

      <section className="lp-sec" id="places">
        <div className="lp-wrap">
          <h2>Order now</h2>
          <p className="lp-sub">Places taking App-Thru orders today.</p>
          <div className="lp-places">
            {restaurants.map(r => (
              <Link key={r.id} to={`/restaurant/${r.id}`} className="lp-place">
                <div className="lp-place-img" style={r.image ? { backgroundImage: `url(${r.image})` } : undefined} />
                <div className="lp-place-info">
                  <strong>{r.name}</strong>
                  <span>{[r.cuisine, r.address].filter(Boolean).join(' · ')}</span>
                  <em>● Taking orders · {r.delivery_time || '15–25 min'}</em>
                </div>
              </Link>
            ))}
            {restaurants.length === 0 && <p className="lp-sub">Loading places…</p>}
          </div>
        </div>
      </section>

      <section className="lp-sec lp-dark" id="restaurants">
        <div className="lp-wrap lp-two">
          <div>
            <p className="lp-eyebrow">For restaurants &amp; cafés</p>
            <h2>Your own order-ahead line, running in a day.</h2>
            <p className="lp-lead">Customers scan, order and pay. Your kitchen screen rings. One tap texts them when it's ready. No tablets to buy, no delivery drivers, no commission on your food.</p>
            <div className="lp-cta">
              <Link className="lp-btn light" to="/register">List your restaurant</Link>
              <Link className="lp-btn ghost-light" to="/login">Restaurant sign in</Link>
            </div>
          </div>
          <ul className="lp-list">
            <li><b>Live kitchen screen</b> with a loud new-order alarm, on any tablet or phone</li>
            <li><b>“Ready” texts</b> sent to the customer with one tap</li>
            <li><b>Phone orders</b>: staff punch in call-in orders in seconds</li>
            <li><b>QR signs</b> for the counter and tables, printed from your dashboard</li>
            <li><b>Works with Clover</b>: orders print on your existing printer</li>
            <li><b>Card, Apple Pay or cash</b>, with a monthly statement per location</li>
            <li><b>You keep your menu prices.</b> Customers pay a small service fee on online orders</li>
          </ul>
        </div>
      </section>

      <section className="lp-sec">
        <div className="lp-wrap lp-get">
          <img src="/applogo.png" alt="App-Thru" />
          <div>
            <h2>Get the app</h2>
            <p className="lp-sub">Reorder in one tap, save your card, and see every order in one place.</p>
          </div>
          <div className="lp-cta">
            <a className="lp-btn" href={IOS_URL} target="_blank" rel="noopener noreferrer"> App Store</a>
            <a className="lp-btn" href={ANDROID_URL} target="_blank" rel="noopener noreferrer">▶ Google Play</a>
          </div>
        </div>
      </section>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-in">
          <span>© {new Date().getFullYear()} App-Thru · Made in British Columbia by Jungle Labs Inc.</span>
          <nav>
            <Link to="/support">Support</Link>
            <Link to="/privacy">Privacy</Link>
            <Link to="/login">Restaurant sign in</Link>
            <Link to="/register">List your restaurant</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
