import React, { useState, useEffect } from 'react';
import { useCart } from '../context/CartContext';
import ItemVisual from './ItemVisual';

// Items can have size/portion options (Regular/Large, Half/Full plate).
// Tapping + on an item with options opens a premium bottom-sheet picker.
// Option picks become distinct cart lines: "Adrak Chai (Large)".
function MenuItem({ item, restaurant }) {
  const { addItem, removeItem, cart } = useCart();
  const [pop, setPop] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [selected, setSelected] = useState(0);
  const [qty, setQty] = useState(1);
  const [picks, setPicks] = useState({});

  let options = null;
  try { options = item.options ? JSON.parse(item.options) : null; } catch {}
  const hasOptions = Array.isArray(options) && options.length >= 2;

  // Choices beyond size (sugar, strength, paid extras)
  let groups = [];
  try { groups = item.modifiers ? JSON.parse(item.modifiers) : []; } catch {}
  groups = Array.isArray(groups) ? groups.filter(g => g && g.name && Array.isArray(g.choices) && g.choices.length) : [];
  const hasChoices = groups.length > 0;
  const needsSheet = hasOptions || hasChoices;
  const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/ /g, '-');
  // What was picked, in menu order, leaving out each group's default
  const chosenNames = () => groups.flatMap(g => g.choices.filter(c => {
    const p = picks[g.name];
    if (g.pick === 'many') return Array.isArray(p) && p.includes(c.name);
    return p === c.name && c.name !== g.default;
  }).map(c => c.name));
  const chosenExtra = () => groups.reduce((sum, g) => sum + g.choices.reduce((t, c) => {
    const p = picks[g.name];
    const on = g.pick === 'many' ? (Array.isArray(p) && p.includes(c.name)) : p === c.name;
    return t + (on ? Number(c.price) || 0 : 0);
  }, 0), 0);
  const pick = (g, c) => setPicks(prev => {
    if (g.pick === 'many') {
      const cur = Array.isArray(prev[g.name]) ? prev[g.name] : [];
      return { ...prev, [g.name]: cur.includes(c.name) ? cur.filter(n => n !== c.name) : [...cur, c.name] };
    }
    return { ...prev, [g.name]: c.name };
  });
  const isOn = (g, c) => (g.pick === 'many' ? (Array.isArray(picks[g.name]) && picks[g.name].includes(c.name)) : (picks[g.name] || g.default) === c.name);

  const variantId = (opt) => `${item.id}::${opt.name}`;
  const cartItem = cart.items.find(i => i.id === item.id);
  // Every line of this item in the cart, whatever size or choices it has
  const myLines = cart.items.filter(i => i.id === item.id || String(i.id).startsWith(`${item.id}::`) || String(i.id).startsWith(`${item.id}~`));
  const totalInCart = needsSheet ? myLines.reduce((s, l) => s + l.quantity, 0) : (cartItem?.quantity || 0);

  const bump = () => { setPop(true); setTimeout(() => setPop(false), 300); };
  const addPlain = () => { addItem(item, restaurant); bump(); };

  const openSheet = () => { setSelected(0); setQty(1); setPicks({}); setClosing(false); setSheetOpen(true); };
  const closeSheet = () => { setClosing(true); setTimeout(() => { setSheetOpen(false); setClosing(false); }, 220); };

  useEffect(() => {
    if (!sheetOpen) return;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, [sheetOpen]);

  const confirmAdd = () => {
    const opt = hasOptions ? options[selected] : null;
    const names = chosenNames();
    const base = opt ? variantId(opt) : item.id;
    const line = {
      ...item,
      id: names.length ? `${base}~${names.map(slug).join('+')}` : base,
      name: `${item.name}${opt ? ` (${opt.name})` : ''}${names.length ? ` — ${names.join(', ')}` : ''}`,
      price: Math.round(((opt ? opt.price : item.price) + chosenExtra()) * 100) / 100,
      mods: names,
    };
    for (let i = 0; i < qty; i++) addItem(line, restaurant);
    bump();
    closeSheet();
  };

  const fromPrice = hasOptions ? Math.min(...options.map(o => o.price)) : item.price;
  const priceLabel = hasOptions
    ? `From $${fromPrice.toFixed(2)}`
    : `$${item.price.toFixed(2)}`;
  const sheetTotal = needsSheet && sheetOpen ? (((hasOptions ? options[selected].price : item.price) + chosenExtra()) * qty) : 0;

  const actionControl = needsSheet ? (
    <button
      className={`add-btn ${pop ? 'pop' : ''}`}
      onClick={openSheet}
      aria-label={`Choose options for ${item.name}`}
    >
      {totalInCart > 0 ? totalInCart : '+'}
    </button>
  ) : cartItem ? (
    <div className={`item-stepper ${pop ? 'pop' : ''}`}>
      <button className="stepper-btn" onClick={() => removeItem(item.id)} aria-label="Remove one">−</button>
      <span className="stepper-qty">{cartItem.quantity}</span>
      <button className="stepper-btn stepper-add" onClick={addPlain} aria-label="Add one">+</button>
    </div>
  ) : (
    <button className={`add-btn ${pop ? 'pop' : ''}`} onClick={addPlain} aria-label={`Add ${item.name}`}>
      +
    </button>
  );

  return (
    <div className={`menu-item mi-pro ${totalInCart ? 'menu-item-selected' : ''}`}>
      <div className="menu-item-info">
        <div className="menu-item-header">
          <h4>{item.name}{item.popular === 1 && <span className="popular-badge">Popular</span>}</h4>
        </div>
        {item.description && <p className="menu-item-description">{item.description}</p>}
        <p className="menu-item-price">
          {priceLabel}
          {hasOptions && <span className="size-hint">{options.map(o => o.name).join(' / ')}</span>}
        </p>
      </div>
      <div className="menu-item-media">
        <ItemVisual item={item} />
        <div className="menu-item-float">{actionControl}</div>
      </div>

      {needsSheet && sheetOpen && (
        <div className={`sheet-overlay ${closing ? 'sheet-closing' : ''}`} onClick={closeSheet}>
          <div className="option-sheet" onClick={e => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <ItemVisual item={item} size="sheet" />
              <div>
                <h3 className="sheet-title">{item.name}</h3>
                <p className="sheet-sub">{hasOptions ? (hasChoices ? 'Size and how you like it' : 'Choose your size') : 'Make it your way'}</p>
              </div>
              <button className="sheet-close" onClick={closeSheet} aria-label="Close">×</button>
            </div>

            <div className="sheet-scroll">
            {hasOptions && (
              <>
                {hasChoices && <span className="sheet-group-h">Size</span>}
                <div className="sheet-options" role="radiogroup" aria-label="Size">
                  {options.map((opt, i) => (
                    <button
                      key={opt.name}
                      className={`sheet-option ${i === selected ? 'chosen' : ''}`}
                      onClick={() => setSelected(i)}
                      role="radio"
                      aria-checked={i === selected}
                    >
                      <span className={`radio-dot ${i === selected ? 'on' : ''}`} />
                      <span className="sheet-option-name">{opt.name}</span>
                      <span className="sheet-option-price">${opt.price.toFixed(2)}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {groups.map(g => (
              <div key={g.name} className="sheet-group">
                <span className="sheet-group-h">{g.name}{g.pick === 'many' && <i> optional</i>}</span>
                <div className="sheet-chips" role={g.pick === 'many' ? 'group' : 'radiogroup'} aria-label={g.name}>
                  {g.choices.map(c => (
                    <button
                      key={c.name}
                      type="button"
                      className={`sheet-chip ${isOn(g, c) ? 'on' : ''}`}
                      onClick={() => pick(g, c)}
                      role={g.pick === 'many' ? 'checkbox' : 'radio'}
                      aria-checked={isOn(g, c)}
                    >
                      {c.name}{Number(c.price) > 0 && <b> +${Number(c.price).toFixed(2)}</b>}
                    </button>
                  ))}
                </div>
              </div>
            ))}

            {myLines.length > 0 && (
              <div className="sheet-incart">
                <span className="sheet-incart-h">In your order</span>
                {myLines.map(l => (
                  <div key={l.id} className="sheet-incart-row">
                    <span>{l.quantity} × {String(l.name).replace(item.name, '').replace(/^\s*[(—-]?\s*/, '').replace(/\)\s*—/, ' ·').replace(/\)$/, '') || item.name}</span>
                    <button type="button" onClick={() => removeItem(l.id)}>{l.quantity > 1 ? 'Remove one' : 'Remove'}</button>
                  </div>
                ))}
              </div>
            )}
            </div>

            <div className="sheet-footer">
              <div className="sheet-stepper">
                <button className="stepper-btn" onClick={() => setQty(q => Math.max(1, q - 1))} aria-label="Less">−</button>
                <span className="stepper-qty">{qty}</span>
                <button className="stepper-btn stepper-add" onClick={() => setQty(q => Math.min(20, q + 1))} aria-label="More">+</button>
              </div>
              <button className="sheet-add-btn" onClick={confirmAdd}>
                Add to cart · ${sheetTotal.toFixed(2)}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default MenuItem;
