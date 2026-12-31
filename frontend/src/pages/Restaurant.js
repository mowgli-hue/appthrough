import React, { useState, useEffect, useRef } from 'react';
import Icon from '../components/Icon';
import { useParams, useNavigate } from 'react-router-dom';
import MenuItem from '../components/MenuItem';
import SayItBar from '../components/SayItBar';
import { homeRestaurantId, homePath, moveHomeRestaurant } from '../utils/entry';
import { getOrderType, saveOrderType } from '../utils/orderType';
import { isNativeApp, customerHeaders } from '../utils/customer';
import { storeUrl } from '../components/GetApp';
import { useCart } from '../context/CartContext';

function Restaurant() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { itemCount, subtotal, tax, cart } = useCart();
  const [restaurant, setRestaurant] = useState(null);
  const [locOpen, setLocOpen] = useState(false);
  const [orderType, setOrderTypeState] = useState(getOrderType);
  const pickType = (t) => { setOrderTypeState(t); saveOrderType(t); };
  const [bannerOff, setBannerOff] = useState(() => { try { return sessionStorage.getItem('appthru_banner_off') === '1'; } catch { return false; } });
  const cartTotal = Math.round((subtotal + tax + (Number(restaurant && restaurant.customer_fee) || 0)) * 100) / 100;
  const [loading, setLoading] = useState(true);
  const [activeCat, setActiveCat] = useState('');
  // The menu opens on its categories; tapping one shows only that category's items
  const [openCat, setOpenCat] = useState(null);
  useEffect(() => { setOpenCat(null); }, [id]);
  // A category opens on its first few items; one tap shows the rest
  const [seeAll, setSeeAll] = useState(false);
  useEffect(() => { setSeeAll(false); }, [openCat]);
  useEffect(() => {
    const onPop = () => setOpenCat((window.history.state && window.history.state.atCat) || null);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const [query, setQuery] = useState('');
  const tabsRef = useRef(null);

  useEffect(() => {
    fetch(`/api/restaurants/${id}`, { headers: { ...customerHeaders() } })
      .then(r => (r.ok ? r.json() : null))
      .then(data => { setRestaurant(data); setLoading(false); })
      .catch(() => setLoading(false));
  }, [id]);

  // Highlight the category tab for the section currently on screen
  useEffect(() => {
    if (!restaurant) return;
    const sections = Array.from(document.querySelectorAll('.v2-menu-section'));
    if (!sections.length || !('IntersectionObserver' in window)) return;
    const obs = new IntersectionObserver((entries) => {
      const vis = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (vis[0]) setActiveCat(vis[0].target.dataset.cat);
    }, { rootMargin: '-80px 0px -65% 0px' });
    sections.forEach(s => obs.observe(s));
    return () => obs.disconnect();
  }, [restaurant, query]);

  // Keep the active tab visible by sliding ONLY the tab strip sideways.
  // (scrollIntoView also scrolls the page on iOS with a sticky bar, which
  // yanked customers back to the top of the menu while they scrolled.)
  useEffect(() => {
    const strip = tabsRef.current;
    const el = strip?.querySelector('.v2-tab.on');
    if (!strip || !el) return;
    const sr = strip.getBoundingClientRect(), er = el.getBoundingClientRect();
    const left = strip.scrollLeft + (er.left - sr.left) - (strip.clientWidth - er.width) / 2;
    try { strip.scrollTo({ left: Math.max(0, left), behavior: 'smooth' }); }
    catch { strip.scrollLeft = Math.max(0, left); }
  }, [activeCat]);

  if (loading) return <div className="v2"><div className="loading"><div className="spinner"></div></div></div>;
  if (!restaurant) {
    return (
      <div className="v2"><div className="v2-empty">
        <div className="ic"><Icon name="plate" size={44} /></div>
        <h2>This place isn't taking orders</h2>
        <p>It may have closed or moved. Pick another spot.</p>
        <button className="v2-btn" onClick={() => navigate(homePath())}>{homeRestaurantId() && homeRestaurantId() !== id ? 'Back to the menu' : 'See places'}</button>
      </div></div>
    );
  }

  const restaurantInfo = { id: restaurant.id, name: restaurant.name, delivery_fee: restaurant.delivery_fee };
  const cats = Object.keys(restaurant.menu || {});
  // A small picture on each category tab: the first photo in that category
  const catPic = (c) => ((restaurant.menu || {})[c] || []).map(i => i.image).find(Boolean) || '';
  const menuTop = () => setTimeout(() => {
    const menu = document.querySelector('.v2-menu');
    const bar = document.querySelector('.v2-tabs');
    if (menu) window.scrollTo({ top: Math.max(0, menu.offsetTop - (bar ? bar.offsetHeight : 0) - 6), behavior: 'auto' });
  }, 0);
  // The phone's back button returns to the categories instead of leaving the restaurant
  const openCategory = (c) => {
    setOpenCat(c); setActiveCat(c);
    try { window.history.pushState({ ...(window.history.state || {}), atCat: c }, ''); } catch {}
    menuTop();
  };
  const switchCategory = (c) => {
    setOpenCat(c); setActiveCat(c);
    try { window.history.replaceState({ ...(window.history.state || {}), atCat: c }, ''); } catch {}
    menuTop();
  };
  const allCategories = () => {
    if (window.history.state && window.history.state.atCat) window.history.back();
    else setOpenCat(null);
    menuTop();
  };
  const firstFew = typeof window !== 'undefined' && window.innerWidth >= 1024 ? 10 : 6;
  const thisCart = cart.restaurantId === restaurant.id;

  // Menu search: matches item name, description, or category (case/accent-insensitive)
  const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const q = norm(query.trim());
  const searching = q.length > 0;
  const shownMenu = Object.entries(restaurant.menu || {})
    .map(([category, items]) => [category, searching
      ? items.filter(it => norm(`${it.name} ${it.description || ''} ${category}`).includes(q))
      : items])
    .filter(([, items]) => items.length > 0);
  const resultCount = shownMenu.reduce((n, [, items]) => n + items.length, 0);
  const onSearch = (v) => {
    setQuery(v);
    // If the search bar is pinned at the top, jump back to the start of the
    // menu so the (shorter) results aren't scrolled out of view.
    const bar = document.querySelector('.v2-tabs');
    const menu = document.querySelector('.v2-menu');
    if (bar && menu && bar.getBoundingClientRect().top <= 1) {
      window.scrollTo({ top: Math.max(0, menu.offsetTop - bar.offsetHeight), behavior: 'auto' });
    }
  };

  const locs = restaurant.locations || [];
  const multi = locs.length > 1;
  const here = locs.find(l => l.id === restaurant.id) || { label: restaurant.name };
  const brand = String(restaurant.name).split(/\s+[—–-]\s+/)[0];
  const goLocation = (lid) => {
    setLocOpen(false);
    if (lid === restaurant.id) return;
    moveHomeRestaurant(lid);
    navigate(`/restaurant/${lid}`, { replace: true });
  };

  return (
    <div className="v2">
      {locOpen && (
        <div className="sheet-overlay" onClick={() => setLocOpen(false)}>
          <div className="option-sheet" role="dialog" aria-label="Choose a location" onClick={e => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <div>
                <h3 className="sheet-title">Choose a location</h3>
                <p className="sheet-sub">{brand} · {locs.length} locations</p>
              </div>
              <button className="sheet-close" onClick={() => setLocOpen(false)} aria-label="Close">×</button>
            </div>
            <div className="v2-loclist">
              {locs.map(l => (
                <button type="button" key={l.id} className={l.id === restaurant.id ? 'on' : ''} onClick={() => goLocation(l.id)}>
                  <span><strong>{l.label}</strong><small>{l.address}</small></span>
                  <em>{l.id === restaurant.id ? 'Ordering here' : (l.delivery_time || 'Select')}</em>
                </button>
              ))}
            </div>
            {thisCart && itemCount > 0 && <p className="v2-locnote">Your current order stays with {here.label}. Adding items at another location starts a new order.</p>}
          </div>
        </div>
      )}
      <div className="v2-rest-hero" style={restaurant.image ? { backgroundImage: `url(${restaurant.image})` } : undefined}>
        {homeRestaurantId() !== restaurant.id && (
          <button className="v2-back" onClick={() => (homeRestaurantId() ? navigate(homePath()) : window.history.length > 1 ? navigate(-1) : navigate('/'))} aria-label="Back">←</button>
        )}
      </div>

      <div className="v2-rest-info">
        <div className="v2-card v2-headcard">
          <div className="v2-head-main">
          <h1 className="v2-rest-name">{multi ? brand : restaurant.name}</h1>
          {multi ? (
            <button type="button" className="v2-locbtn" onClick={() => setLocOpen(true)} aria-haspopup="dialog">
              <Icon name="pin" size={18} />
              <span><strong>{here.label}</strong><small>{restaurant.address}</small></span>
              <em>Change</em>
            </button>
          ) : (restaurant.address || restaurant.cuisine) && (
            <p className="v2-rest-sub">{[restaurant.cuisine, restaurant.address].filter(Boolean).join(' · ')}</p>
          )}
          <div className="v2-rest-pills">
            <span className="v2-pill ok">● Taking orders</span>
            <span className="v2-pill"><Icon name="clock" size={14} /> {restaurant.delivery_time || '15–25 min'}</span>
            {restaurant.rewards && !(restaurant.my_rewards && restaurant.my_rewards.points > 0) && (
              <span className="v2-pill accent"><Icon name="gift" size={14} /> 1 point per $1 · {restaurant.rewards.label} at {restaurant.rewards.points_needed}</span>
            )}
          </div>
          </div>
          <div className="v2-ordertype" role="radiogroup" aria-label="Dine-in or takeout">
            <button type="button" role="radio" aria-checked={orderType === 'dinein'} className={orderType === 'dinein' ? 'on' : ''} onClick={() => pickType('dinein')}>
              <strong>Dine-in</strong><span>Eat here</span>
            </button>
            <button type="button" role="radio" aria-checked={orderType === 'pickup'} className={orderType === 'pickup' ? 'on' : ''} onClick={() => pickType('pickup')}>
              <strong>Takeout</strong><span>Grab it and go</span>
            </button>
          </div>
        </div>
      </div>

      {restaurant.rewards && restaurant.my_rewards && restaurant.my_rewards.points > 0 && (
        <div className="v2-rewards-strip">
          <strong>Rewards</strong>
          {restaurant.my_rewards && restaurant.my_rewards.points > 0 ? (
            <span className="mine">
              {restaurant.my_rewards.can_claim
                ? `You have ${restaurant.my_rewards.points} points. Your ${String(restaurant.my_rewards.label).toLowerCase()} is ready: claim it at checkout.`
                : `You have ${restaurant.my_rewards.points} points. ${restaurant.my_rewards.to_go} more for a ${String(restaurant.my_rewards.label).toLowerCase()}.`}
              <i className="v2-rewards-bar"><i style={{ width: `${Math.min(100, (restaurant.my_rewards.points / restaurant.my_rewards.points_needed) * 100)}%` }} /></i>
              {restaurant.my_rewards.can_claim && (
                <button type="button" className="v2-claim-btn" onClick={() => {
                  try { sessionStorage.setItem('appthru_reward_claim', JSON.stringify({ restaurantId: restaurant.id, restaurantName: restaurant.name })); } catch {}
                  navigate('/checkout');
                }}>Claim my {String(restaurant.my_rewards.label).toLowerCase()}</button>
              )}
            </span>
          ) : (
            <span>1 point for every $1. {restaurant.rewards.label} at {restaurant.rewards.points_needed} points.</span>
          )}
        </div>
      )}
      <SayItBar restaurant={restaurant} />

      <nav className="v2-tabs" aria-label="Search and categories">
        <div className="v2-search-row">
          <label className="v2-search">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2"/><path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
            <input
              type="search"
              inputMode="search"
              enterKeyHint="search"
              placeholder={`Search ${restaurant.name} menu`}
              value={query}
              onChange={e => onSearch(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
              aria-label="Search the menu"
            />
            {query && <button type="button" className="v2-search-x" onClick={() => setQuery('')} aria-label="Clear search">×</button>}
          </label>
        </div>
        {cats.length > 1 && !searching && openCat && (
          <div className="v2-tabs-inner" ref={tabsRef}>
            {cats.map(c => (
              <button key={c} className={`v2-tab ${openCat === c ? 'on' : ''}`} onClick={() => switchCategory(c)}>
                {catPic(c) && <img className="v2-tab-pic" src={catPic(c)} alt="" loading="lazy" />}
                <span>{c}</span>
              </button>
            ))}
          </div>
        )}
        {searching && (
          <div className="v2-search-meta">{resultCount ? `${resultCount} item${resultCount === 1 ? '' : 's'} match “${query.trim()}”` : ''}</div>
        )}
      </nav>

      <div className="v2-menu">
        {searching && resultCount === 0 && (
          <div className="v2-search-empty">
            <p>No items match “{query.trim()}”.</p>
            <button className="v2-btn ghost" onClick={() => setQuery('')}>Show full menu</button>
          </div>
        )}
        {!searching && !openCat && cats.length > 1 && (
          <>
            <h2 className="v2-crave">What are you craving?</h2>
            <div className="v2-cats">
              {cats.map(c => (
                <button key={c} type="button" className="v2-cat" onClick={() => openCategory(c)}>
                  <span className="v2-cat-pic">{catPic(c) && <img src={catPic(c)} alt="" loading="lazy" />}</span>
                  <span className="v2-cat-name">{c} <i aria-hidden="true">↗</i></span>
                  <span className="v2-cat-n">{(restaurant.menu[c] || []).length} items</span>
                </button>
              ))}
            </div>
          </>
        )}
        {!searching && openCat && cats.length > 1 && (
          <button type="button" className="v2-allcats" onClick={allCategories}>← All categories</button>
        )}
        {shownMenu.filter(([category]) => searching || cats.length <= 1 || category === openCat).map(([category, items]) => (
          <section key={category} className="v2-menu-section" id={`cat-${category}`} data-cat={category}>
            <h2 className="v2-menu-title">{category}</h2>
            <div className="v2-menu-list">
              {(searching || seeAll || cats.length <= 1 ? items : items.slice(0, firstFew)).map(item => <MenuItem key={item.id} item={item} restaurant={restaurantInfo} />)}
            </div>
            {!searching && !seeAll && cats.length > 1 && items.length > firstFew && (
              <button type="button" className="v2-seeall" onClick={() => setSeeAll(true)}>See all {items.length} items</button>
            )}
          </section>
        ))}
      </div>

      {!isNativeApp() && !bannerOff && (
        <div className="v2-appbanner">
          <img src="/favicon-64.png" alt="" />
          <div>
            <strong>Get the app</strong>
            <span>Order {String(restaurant.name).split(/\s+[—–-]\s+/)[0]} in one tap{restaurant.rewards ? ' and collect points' : ''}.</span>
          </div>
          <a className="v2-appbanner-btn" href={storeUrl() || '/app'} target="_blank" rel="noopener noreferrer">Download</a>
          <button type="button" className="v2-appbanner-x" aria-label="Hide" onClick={() => { setBannerOff(true); try { sessionStorage.setItem('appthru_banner_off', '1'); } catch {} }}>×</button>
        </div>
      )}


      {itemCount > 0 && thisCart && (
        <button className="v2-cartbar" onClick={() => navigate('/checkout')}>
          <span className="n">{itemCount}</span>
          <span className="l">View order</span>
          <span className="t">${cartTotal.toFixed(2)}</span>
        </button>
      )}
    </div>
  );
}

export default Restaurant;
