import React, { useEffect, useRef, useState } from 'react';
import { useCart } from '../context/CartContext';
import { customerHeaders, getCustomerToken } from '../utils/customer';

// "Just say it": type or speak an order, get a draft card, tap once to add.
// Not a chatbot — no replies, no back-and-forth. Unclear bits become buttons.
const EXAMPLES = ['2 karak chai and a samosa', 'one large chai, no sugar', 'my usual'];

function speechSupported() {
  return typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export default function SayItBar({ restaurant }) {
  const { cart, addItem } = useCart();
  const [text, setText] = useState('');
  const [draft, setDraft] = useState(null);   // { items, note, choices, unmatched, usual, noUsual }
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [added, setAdded] = useState(false);
  const [exIdx, setExIdx] = useState(0);
  const timer = useRef(null);
  const recRef = useRef(null);
  const lastSent = useRef('');
  const canSpeak = speechSupported();

  useEffect(() => { const t = setInterval(() => setExIdx(i => (i + 1) % EXAMPLES.length), 3200); return () => clearInterval(t); }, []);

  const parse = async (t) => {
    const q = t.trim();
    if (!q || q === lastSent.current) return;
    lastSent.current = q;
    setBusy(true); setAdded(false);
    try {
      const res = await fetch('/api/sayit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(getCustomerToken() ? customerHeaders() : {}) },
        body: JSON.stringify({
          restaurant_id: restaurant.id, text: q,
          cart: cart.restaurantId === restaurant.id ? cart.items.map(i => ({ name: i.name, quantity: i.quantity })) : [],
        }),
      });
      const d = await res.json();
      setDraft(res.ok ? d : { items: [], choices: [], unmatched: [{ text: q, suggestions: [] }] });
    } catch {
      setDraft({ items: [], choices: [], unmatched: [{ text: q, suggestions: [] }] });
    }
    setBusy(false);
  };

  const onChange = (v) => {
    setText(v);
    clearTimeout(timer.current);
    if (!v.trim()) { setDraft(null); lastSent.current = ''; return; }
    timer.current = setTimeout(() => parse(v), 650);
  };
  const onKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer.current); parse(text); e.currentTarget.blur(); } };

  const startListening = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;
    try {
      const rec = new SR();
      recRef.current = rec;
      rec.lang = navigator.language || 'en-CA';
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      let finalText = '';
      rec.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
        }
        setText((finalText + interim).trim());
      };
      rec.onend = () => { setListening(false); const t = (finalText || '').trim(); if (t) { setText(t); parse(t); } };
      rec.onerror = () => setListening(false);
      setListening(true); setDraft(null);
      rec.start();
    } catch { setListening(false); }
  };
  const stopListening = () => { try { recRef.current && recRef.current.stop(); } catch {} };

  // choice/unmatched resolution happens client-side: swap the line for the picked variant
  const pickChoice = (ci, variant) => {
    setDraft(d => {
      const ch = d.choices[ci];
      return { ...d, items: [...d.items, { ...variant, quantity: ch.quantity || 1 }], choices: d.choices.filter((_, i) => i !== ci) };
    });
  };
  const pickSuggestion = (ui, variant) => {
    setDraft(d => ({ ...d, items: [...d.items, { ...variant, quantity: 1 }], unmatched: d.unmatched.filter((_, i) => i !== ui) }));
  };
  const dropUnmatched = (ui) => setDraft(d => ({ ...d, unmatched: d.unmatched.filter((_, i) => i !== ui) }));
  const bumpQty = (idx, delta) => setDraft(d => ({ ...d, items: d.items.map((it, i) => (i === idx ? { ...it, quantity: Math.max(0, Math.min(20, it.quantity + delta)) } : it)).filter(it => it.quantity > 0) }));

  const total = draft ? draft.items.reduce((s, it) => s + it.price * it.quantity, 0) : 0;
  const count = draft ? draft.items.reduce((s, it) => s + it.quantity, 0) : 0;
  const restaurantInfo = { id: restaurant.id, name: restaurant.name, delivery_fee: restaurant.delivery_fee };

  const addAll = () => {
    if (!draft || !draft.items.length) return;
    for (const it of draft.items) {
      for (let k = 0; k < it.quantity; k++) addItem({ id: it.id, name: it.name, price: it.price }, restaurantInfo);
    }
    if (draft.note) {
      try { sessionStorage.setItem('appthru_sayit_note', draft.note); } catch {}
    }
    setAdded(true);
    setTimeout(() => { setDraft(null); setText(''); lastSent.current = ''; setAdded(false); }, 1400);
  };

  const hasDraft = draft && (draft.items.length || draft.choices.length || draft.unmatched.length || draft.noUsual);

  return (
    <div className="sayit">
      <div className={`sayit-bar ${listening ? 'listening' : ''}`}>
        <span className="sayit-ic" aria-hidden="true">✦</span>
        <input
          type="text"
          value={text}
          onChange={e => onChange(e.target.value)}
          onKeyDown={onKey}
          placeholder={listening ? 'Listening…' : `Just say it — “${EXAMPLES[exIdx]}”`}
          aria-label="Type or say your order"
          autoComplete="off"
          enterKeyHint="go"
        />
        {busy && <span className="sayit-spin" aria-label="Reading" />}
        {!busy && text && <button type="button" className="sayit-x" onClick={() => { setText(''); setDraft(null); lastSent.current = ''; }} aria-label="Clear">×</button>}
        {canSpeak && (
          <button type="button" className={`sayit-mic ${listening ? 'on' : ''}`} onClick={listening ? stopListening : startListening} aria-label={listening ? 'Stop' : 'Speak your order'}>
            {listening ? '■' : '🎤'}
          </button>
        )}
      </div>

      {hasDraft && (
        <div className={`sayit-card ${added ? 'added' : ''}`}>
          {draft.usual && <div className="sayit-tag">Your usual</div>}
          {draft.noUsual && <div className="sayit-muted">No past orders here yet — tell me what you'd like.</div>}

          {draft.items.map((it, i) => (
            <div className="sayit-line" key={it.id + i}>
              <span className="sayit-qty">
                <button type="button" onClick={() => bumpQty(i, -1)} aria-label="Less">−</button>
                <b>{it.quantity}</b>
                <button type="button" onClick={() => bumpQty(i, 1)} aria-label="More">+</button>
              </span>
              <span className="sayit-name">{it.name}</span>
              <span className="sayit-price">${(it.price * it.quantity).toFixed(2)}</span>
            </div>
          ))}

          {draft.choices.map((ch, ci) => (
            <div className="sayit-ask" key={'c' + ci}>
              <div className="sayit-ask-t">Which {ch.options[0]?.base || 'size'}{ch.quantity > 1 ? ` (×${ch.quantity})` : ''}?</div>
              <div className="sayit-opts">
                {ch.options.map(v => (
                  <button type="button" key={v.id} onClick={() => pickChoice(ci, v)}>{v.option} · ${v.price.toFixed(2)}</button>
                ))}
              </div>
            </div>
          ))}

          {draft.unmatched.map((u, ui) => (
            <div className="sayit-ask" key={'u' + ui}>
              <div className="sayit-ask-t">No “{u.text}” here{u.suggestions.length ? ' — did you mean:' : '.'}</div>
              <div className="sayit-opts">
                {u.suggestions.map(v => (
                  <button type="button" key={v.id} onClick={() => pickSuggestion(ui, v)}>{v.name} · ${v.price.toFixed(2)}</button>
                ))}
                <button type="button" className="ghost" onClick={() => dropUnmatched(ui)}>Skip</button>
              </div>
            </div>
          ))}

          {draft.note && <div className="sayit-note">📝 {draft.note}</div>}

          {draft.items.length > 0 && (
            <button type="button" className="sayit-add" onClick={addAll} disabled={added}>
              {added ? '✓ Added to your order' : `Add ${count} item${count === 1 ? '' : 's'} · $${total.toFixed(2)}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
