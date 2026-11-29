import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { IOS_URL, ANDROID_URL } from '../components/GetApp';

// appthru.ca home page (website only). A scroll-driven story: one device
// stays pinned and changes as you scroll through the five steps of an order.
const CHAPTERS = [
  { k: 'scan', t: ['Scan at', 'the counter'], p: 'A QR code at the counter or on your table. No app to download, no account to make. Your phone camera is enough.' },
  { k: 'say', t: ['Say it', 'or tap it'], p: 'Tap what you want, or just say it the way you would at the counter: “two kadak chai and a samosa.” It lands in your cart.' },
  { k: 'kitchen', t: ['The kitchen', 'hears it'], p: 'Your order rings on the kitchen screen the second you pay, by card, Apple Pay, or cash at pickup.' },
  { k: 'text', t: ['A text when', 'it’s ready'], p: 'No hovering at the counter. Go sit, take a call, stay in the car. Your phone tells you when.' },
  { k: 'code', t: ['Walk up.', 'Show your code.'], p: 'One short code. Hand over, done. That is the whole line.' },
];

// Rotating food clips behind the headline (free stock footage from Pexels).
// To use your own: put .mp4 files in frontend/public/hero/ and change `v` to '/hero/yourclip.mp4'.
const PX = 'https://videos.pexels.com/video-files';
const PI = 'https://images.pexels.com/videos';
const CLIPS = [
  { label: 'Chai', v: `${PX}/3408135/3408135-hd_1320_720_24fps.mp4`, poster: `${PI}/3408135/free-video-3408135.jpg?auto=compress&w=1280` },
  { label: 'Samosas', v: `${PX}/35821202/15188472_1280_720_50fps.mp4`, poster: `${PI}/35821202/food-hot-oil-and-food-oily-food-making-35821202.jpeg?auto=compress&w=1280` },
  { label: 'Burgers', v: `${PX}/34556296/14641981_1280_720_24fps.mp4`, poster: `${PI}/34556296/pexels-photo-34556296.jpeg?auto=compress&w=1280` },
  { label: 'Coffee', v: `${PX}/6769791/6769791-hd_1280_720_24fps.mp4`, poster: `${PI}/6769791/pexels-photo-6769791.jpeg?auto=compress&w=1280` },
  { label: 'Biryani', v: `${PX}/34803551/14756637_1558_720_30fps.mp4`, poster: `${PI}/34803551/pexels-photo-34803551.jpeg?auto=compress&w=1280` },
  { label: 'Pizza', v: `${PX}/10802656/10802656-hd_1280_720_24fps.mp4`, poster: `${PI}/10802656/baking-cooking-healthy-cooking-home-cooking-10802656.jpeg?auto=compress&w=1280` },
];
const CLIP_MS = 6000;
// Which clip plays behind each step of the story (index into CLIPS)
const STORY_CLIPS = [3, 0, 1, 2, 4];

function StoryReel({ i, active }) {
  const still = typeof window !== 'undefined' && (
    (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
    (navigator.connection && navigator.connection.saveData));
  return (
    <div className="lx-sreel" aria-hidden="true">
      {STORY_CLIPS.map((ci, k) => {
        const c = CLIPS[ci];
        const load = active && !still && (k === i || k === i + 1);
        return (
          <div key={c.label} className={`lx-clip ${k === i ? 'on' : ''}`} style={{ backgroundImage: `url(${c.poster})` }}>
            {load && <video src={c.v} poster={c.poster} muted loop playsInline autoPlay preload="auto" />}
          </div>
        );
      })}
    </div>
  );
}

function HeroReel() {
  const [a, setA] = useState(0);
  const refs = useRef([]);
  const still = typeof window !== 'undefined' && (
    (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
    (navigator.connection && navigator.connection.saveData));
  useEffect(() => {
    if (still) return undefined;
    const t = setInterval(() => setA(x => (x + 1) % CLIPS.length), CLIP_MS);
    return () => clearInterval(t);
  }, [still]);
  useEffect(() => {
    refs.current.forEach((v, i) => {
      if (!v) return;
      if (i === a) { try { v.currentTime = 0; const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch {} }
      else if (i !== (a + 1) % CLIPS.length) { try { v.pause(); } catch {} }
    });
  }, [a]);
  const next = (a + 1) % CLIPS.length;
  return (
    <div className="lx-reel" aria-hidden="true">
      {CLIPS.map((c, i) => {
        const load = !still && (i === a || i === next);
        return (
          <div key={c.label} className={`lx-clip ${i === a ? 'on' : ''}`} style={{ backgroundImage: `url(${c.poster})` }}>
            {load && <video ref={el => { refs.current[i] = el; }} src={c.v} poster={c.poster} muted loop playsInline preload="auto" autoPlay={i === a} />}
          </div>
        );
      })}
      <div className="lx-reel-nav">
        {CLIPS.map((c, i) => (
          <button type="button" key={c.label} className={i === a ? 'on' : ''} onClick={() => setA(i)} tabIndex={-1}>
            <span>{c.label}</span><i style={i === a && !still ? { animationDuration: `${CLIP_MS}ms` } : undefined} />
          </button>
        ))}
      </div>
    </div>
  );
}

function useStory(ref, n) {
  const [s, set] = useState({ i: 0, f: 0, all: 0 });
  useEffect(() => {
    let raf = 0;
    const calc = () => {
      raf = 0;
      const el = ref.current; if (!el) return;
      const r = el.getBoundingClientRect();
      const total = r.height - window.innerHeight;
      const all = Math.min(1, Math.max(0, -r.top / (total || 1)));
      const x = all * n;
      const i = Math.min(n - 1, Math.floor(x));
      set({ i, f: Math.min(1, x - i), all });
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(calc); };
    calc();
    window.addEventListener('scroll', on, { passive: true });
    window.addEventListener('resize', on);
    return () => { window.removeEventListener('scroll', on); window.removeEventListener('resize', on); cancelAnimationFrame(raf); };
  }, [ref, n]);
  return s;
}

function Screen({ k }) {
  if (k === 'scan') return (
    <div className="lx-scr lx-scan">
      <span className="lx-scr-top">Camera</span>
      <div className="lx-qr"><i /><i /><i /><i /><b /></div>
      <span className="lx-chip">Open appthru.ca</span>
    </div>
  );
  if (k === 'say') return (
    <div className="lx-scr lx-say">
      <div className="lx-saybar"><em /> two kadak chai and a samosa</div>
      <div className="lx-added">Added · 2 × Kadak Chai, 1 × Samosa</div>
      <div className="lx-row"><span>Kadak Chai</span><b>2</b></div>
      <div className="lx-row"><span>Samosa</span><b>1</b></div>
      <div className="lx-row dim"><span>Bun Maska</span><b>+</b></div>
      <div className="lx-pay">View order · $9.44</div>
    </div>
  );
  if (k === 'kitchen') return (
    <div className="lx-scr lx-kitchen">
      <span className="lx-new">NEW ORDER</span>
      <div className="lx-kcode">L-42</div>
      <div className="lx-kname">Lavi · Pickup · Paid</div>
      <ul><li>2 × Kadak Chai</li><li>1 × Samosa</li></ul>
      <div className="lx-ready">Ready — text customer</div>
    </div>
  );
  if (k === 'text') return (
    <div className="lx-scr lx-text">
      <span className="lx-clock">10:14</span>
      <div className="lx-sms"><b>App-Thru</b>Your order is READY. Walk up and show code L-42.</div>
    </div>
  );
  return (
    <div className="lx-scr lx-code">
      <span className="lx-scr-top">Pickup code</span>
      <div className="lx-big">L<i>-</i>42</div>
      <span className="lx-ok">Ready. Show this at the counter</span>
    </div>
  );
}

export default function Landing() {
  const [restaurants, setRestaurants] = useState([]);
  const [menu, setMenu] = useState(false);
  const storyRef = useRef(null);
  const { i, f, all } = useStory(storyRef, CHAPTERS.length);
  useEffect(() => {
    fetch('/api/restaurants').then(r => (r.ok ? r.json() : [])).then(setRestaurants).catch(() => {});
  }, []);
  // The pinned scroll story needs the page itself (not <body>) to be the scroller
  useEffect(() => {
    document.documentElement.classList.add('lx-on');
    return () => document.documentElement.classList.remove('lx-on');
  }, []);
  // Tap-through: one tap moves the story to the next step (or a chosen one)
  const toStep = (j) => {
    const el = storyRef.current; if (!el) return;
    if (j >= CHAPTERS.length) { const nx = document.getElementById('places'); if (nx) nx.scrollIntoView({ behavior: 'smooth' }); return; }
    const total = el.offsetHeight - window.innerHeight;
    const top = el.getBoundingClientRect().top + window.scrollY + ((Math.max(0, j) + 0.5) / CHAPTERS.length) * total;
    window.scrollTo({ top, behavior: 'smooth' });
  };
  const storyActive = all > 0 || i > 0;
  const go = (id) => { setMenu(false); const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: 'smooth' }); };

  const ch = CHAPTERS[i];
  const wide = ch.k === 'kitchen';
  // device drifts and turns a little through each chapter
  const rot = (f - 0.5) * 14;
  const lift = (0.5 - f) * 26;
  const fade = f < 0.12 ? f / 0.12 : f > 0.9 ? (1 - f) / 0.1 : 1;

  return (
    <div className="lx">
      <header className="lx-nav">
        <a className="lx-logo" href="#top" onClick={(e) => { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>APP<span>-</span>THRU</a>
        <div className="lx-pill">
          <button type="button" onClick={() => setMenu(m => !m)} aria-expanded={menu}>Menu</button>
          <button type="button" className="acc" onClick={() => go('places')}>Order now</button>
        </div>
        {menu && (
          <nav className="lx-menu">
            <button type="button" onClick={() => go('story')}>How it works</button>
            <button type="button" onClick={() => go('places')}>Order now</button>
            <button type="button" onClick={() => go('restaurants')}>For restaurants</button>
            <button type="button" onClick={() => go('get')}>Get the app</button>
            <Link to="/login">Restaurant sign in</Link>
          </nav>
        )}
      </header>

      <section className="lx-hero" id="top">
        <HeroReel />
        <div className="lx-hero-in">
          <h1>Order ahead.<br /><span>Skip the line.</span></h1>
          <p>Local restaurants and cafés, ready when you are. Order on your phone, get a text, walk up and go.</p>
          <div className="lx-hero-cta">
            <button type="button" className="lx-btn acc" onClick={() => go('places')}>Order now</button>
            <button type="button" className="lx-btn line" onClick={() => go('story')}>See how it works</button>
          </div>
        </div>
        <div className="lx-scrollhint">Scroll</div>
      </section>

      <section className="lx-story" id="story" ref={storyRef} style={{ height: `${CHAPTERS.length * 100}vh` }}>
        <div className="lx-pin" onClick={() => toStep(i + 1)} role="button" tabIndex={0} aria-label="Next step"
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); toStep(i + 1); } if (e.key === 'ArrowLeft') toStep(i - 1); }}>
          <StoryReel i={i} active={storyActive} />
          <div className="lx-copy" style={{ opacity: fade, transform: `translateY(${(1 - fade) * 18}px)` }} key={ch.k}>
            <span className="lx-count">0{i + 1} / 0{CHAPTERS.length}</span>
            <h2>{ch.t[0]}<br />{ch.t[1]}</h2>
            <p>{ch.p}</p>
          </div>
          <div className="lx-stage">
            <div className="lx-glow" style={{ transform: `scale(${1 + all * 0.5})` }} />
            <div className={`lx-device ${wide ? 'wide' : ''}`} style={{ transform: `translateY(${lift}px) rotateY(${rot}deg) rotateX(${4 - f * 6}deg)` }}>
              <div className="lx-screen" style={{ opacity: Math.max(0.15, fade) }}><Screen k={ch.k} /></div>
            </div>
          </div>
          <div className="lx-steps" onClick={(e) => e.stopPropagation()}>
            {CHAPTERS.map((c, j) => (
              <button type="button" key={c.k} className={j === i ? 'on' : j < i ? 'done' : ''} onClick={() => toStep(j)} aria-label={`Step ${j + 1}`}>
                <i style={j === i ? { width: `${f * 100}%` } : undefined} />
              </button>
            ))}
          </div>
          <span className="lx-tap"><em />{i < CHAPTERS.length - 1 ? 'Tap to continue' : 'Tap to order'}</span>
        </div>
      </section>

      <section className="lx-sec" id="places">
        <div className="lx-wrap lx-head">
          <h2>Taking orders<br /><span>right now</span></h2>
          <p>Pick a place, order in under a minute, and we’ll text you when it’s ready.</p>
        </div>
        <div className="lx-places">
          {restaurants.map((r, idx) => (
            <Link key={r.id} to={`/restaurant/${r.id}`} className="lx-place">
              <div className="lx-place-meta">
                <span>{r.address || r.cuisine}</span>
                <span>{[r.cuisine, 'Pickup', 'Dine-in'].filter(Boolean).join(' · ')}</span>
                <span>0{idx + 1} / 0{restaurants.length}</span>
              </div>
              <div className="lx-place-main">
                <h3>{r.name}</h3>
                <div className="lx-place-side">
                  <p>Ready in about {r.delivery_time || '15–25 min'}. Card, Apple Pay or cash at pickup.</p>
                  <b>Order here →</b>
                </div>
              </div>
              {r.image && <div className="lx-place-img" style={{ backgroundImage: `url(${r.image})` }} />}
            </Link>
          ))}
          {restaurants.length === 0 && <p className="lx-wrap lx-dim">Loading places…</p>}
        </div>
      </section>

      <section className="lx-sec lx-ink" id="restaurants">
        <div className="lx-wrap">
          <div className="lx-head light">
            <h2>Your own<br /><span>order-ahead line</span></h2>
            <p>For restaurants and cafés. Customers scan, order and pay. Your kitchen screen rings. One tap texts them when it’s ready. No commission on your food.</p>
          </div>
          <ol className="lx-feats">
            <li><b>Live kitchen screen</b>A loud new-order alarm on any tablet or phone, or inside the App-Thru app.</li>
            <li><b>Ready texts</b>One tap tells the customer to walk up. No shouting names.</li>
            <li><b>Phone orders</b>Staff punch in call-in orders in seconds; pay by tap, cash or a texted link.</li>
            <li><b>QR signs</b>Counter and table signs printed from your dashboard.</li>
            <li><b>Works with Clover</b>Orders print on the printer you already have.</li>
            <li><b>Clean books</b>A monthly statement per location, ready for your accountant.</li>
          </ol>
          <div className="lx-hero-cta">
            <Link className="lx-btn acc" to="/register">List your restaurant</Link>
            <Link className="lx-btn line" to="/login">Restaurant sign in</Link>
          </div>
        </div>
      </section>

      <section className="lx-sec" id="get">
        <div className="lx-wrap lx-get">
          <h2>Next time,<br /><span>one tap</span></h2>
          <p>The app keeps your card, your orders and your usual. Free on iPhone and Android.</p>
          <div className="lx-hero-cta">
            <a className="lx-btn ink" href={IOS_URL} target="_blank" rel="noopener noreferrer">App Store</a>
            <a className="lx-btn ink" href={ANDROID_URL} target="_blank" rel="noopener noreferrer">Google Play</a>
          </div>
        </div>
      </section>

      <footer className="lx-foot">
        <div className="lx-wrap lx-foot-in">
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
