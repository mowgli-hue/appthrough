import React, { useEffect, useRef, useState } from 'react';
import Icon from './Icon';
import { useCart } from '../context/CartContext';
import { customerHeaders, getCustomerToken } from '../utils/customer';

// "Just say it": type or speak an order, get a draft card, tap once to add.
// Not a chatbot — no replies, no back-and-forth. Unclear bits become buttons.
const EXAMPLES = ['2 karak chai and a samosa', 'one large chai, no sugar', 'my usual'];

function speechSupported() {
  return typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export default function SayItBar({ restaurant }) {
  const { cart, addItem, removeItem } = useCart();
  const [text, setText] = useState('');
  const [draft, setDraft] = useState(null);   // { items, note, choices, unmatched, usual, noUsual }
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [added, setAdded] = useState(false);
  const [exIdx, setExIdx] = useState(0);
  const timer = useRef(null);
  const recRef = useRef(null);
  const lastSent = useRef('');
  const [serverStt, setServerStt] = useState(false);
  const [justAdded, setJustAdded] = useState(null); // lines auto-added to the cart (with Undo)
  const autoRef = useRef(false);
  const doneTimer = useRef(null);
  const mediaRef = useRef(null);
  const nativeSpeech = speechSupported();
  const canRecord = typeof navigator !== 'undefined' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && typeof window.MediaRecorder !== 'undefined';
  // Inside the iPhone/Android app there is no built-in speech recognizer, so we
  // record the audio and let the server transcribe it.
  useEffect(() => {
    if (nativeSpeech) return;
    fetch('/api/voice/status').then(r => r.json()).then(d => setServerStt(Boolean(d && d.stt))).catch(() => {});
  }, [nativeSpeech]);
  const canSpeak = nativeSpeech || (serverStt && canRecord);

  useEffect(() => { const t = setInterval(() => setExIdx(i => (i + 1) % EXAMPLES.length), 3200); return () => clearInterval(t); }, []);

  const restaurantInfo = { id: restaurant.id, name: restaurant.name, delivery_fee: restaurant.delivery_fee };
  const putInCart = (lines) => {
    for (const it of lines) for (let k = 0; k < it.quantity; k++) addItem({ id: it.id, name: it.name, price: it.price }, restaurantInfo);
  };
  const saveNote = (n) => { if (n) { try { sessionStorage.setItem('appthru_sayit_note', n); } catch {} } };

  // auto = spoken (or Enter): clear items go straight into the cart, no tap.
  const parse = async (t, alts = [], auto = false) => {
    const q = t.trim();
    if (!q || (q === lastSent.current && !auto)) return;
    lastSent.current = q;
    autoRef.current = auto;
    setBusy(true); setAdded(false); setJustAdded(null);
    try {
      const res = await fetch('/api/sayit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(getCustomerToken() ? customerHeaders() : {}) },
        body: JSON.stringify({
          restaurant_id: restaurant.id, text: q, alts,
          cart: cart.restaurantId === restaurant.id ? cart.items.map(i => ({ name: i.name, quantity: i.quantity })) : [],
        }),
      });
      const d = await res.json();
      if (res.ok && auto && d.items && d.items.length) {
        putInCart(d.items); saveNote(d.note);
        setJustAdded(d.items);
        const rest = { ...d, items: [] };
        setDraft((rest.choices.length || rest.unmatched.length) ? rest : null);
        if (!rest.choices.length && !rest.unmatched.length) { setText(''); lastSent.current = ''; }
        clearTimeout(doneTimer.current); doneTimer.current = setTimeout(() => setJustAdded(null), 6000);
      } else {
        setDraft(res.ok ? d : { items: [], choices: [], unmatched: [{ text: q, suggestions: [] }] });
      }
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
  const onKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer.current); parse(text, [], true); e.currentTarget.blur(); } };
  const undo = () => { if (!justAdded) return; for (const it of justAdded) for (let k = 0; k < it.quantity; k++) removeItem(it.id); setJustAdded(null); };

  // In-app path: record -> stop automatically after ~1.3s of silence -> server transcribes
  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(m => window.MediaRecorder.isTypeSupported && window.MediaRecorder.isTypeSupported(m)) || '';
      const rec = new window.MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks = [];
      let ctx = null, raf = null, stopped = false;
      const stopAll = () => { if (stopped) return; stopped = true; try { rec.state !== 'inactive' && rec.stop(); } catch {} };
      mediaRef.current = { stop: stopAll };
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = async () => {
        cancelAnimationFrame(raf); try { ctx && ctx.close(); } catch {}
        stream.getTracks().forEach(t => t.stop());
        setListening(false);
        const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' });
        if (blob.size < 1500) return;
        setBusy(true); setText('…');
        try {
          const r = await fetch('/api/voice/stt', { method: 'POST', headers: { 'Content-Type': (blob.type || 'audio/webm').split(';')[0] }, body: blob });
          const d = await r.json();
          const t = (d.text || '').trim();
          setBusy(false);
          if (t) { setText(t); parse(t, [], true); } else setText('');
        } catch { setBusy(false); setText(''); }
      };
      // silence detection
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        ctx = new AC();
        const src = ctx.createMediaStreamSource(stream);
        const an = ctx.createAnalyser(); an.fftSize = 512; src.connect(an);
        const buf = new Uint8Array(an.fftSize);
        let spoke = false, quietSince = 0; const t0 = Date.now();
        const tick = () => {
          an.getByteTimeDomainData(buf);
          let sum = 0; for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
          const rms = Math.sqrt(sum / buf.length);
          const now = Date.now();
          if (rms > 0.035) { spoke = true; quietSince = 0; }
          else if (spoke) { if (!quietSince) quietSince = now; if (now - quietSince > 1300) return stopAll(); }
          if (now - t0 > (spoke ? 20000 : 7000)) return stopAll();
          raf = requestAnimationFrame(tick);
        };
        tick();
      } catch { setTimeout(stopAll, 8000); }
      setListening(true); setDraft(null); setJustAdded(null); setText('');
      rec.start();
    } catch { setListening(false); }
  };

  const startListening = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return startRecording();
    try {
      const rec = new SR();
      recRef.current = rec;
      // Indian-English recognition hears "kadak chai", "samosa", "paratha" far better
      const desi = /indian|chai|punjabi|pakistani|desi|tiffin|south asian/i.test(`${restaurant.cuisine || ''} ${restaurant.name || ''}`);
      rec.lang = desi ? 'en-IN' : (navigator.language || 'en-CA');
      rec.interimResults = true;
      rec.maxAlternatives = 4;
      let finalText = '';
      const altSets = [];
      rec.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) {
            finalText += r[0].transcript;
            const others = []; for (let k = 1; k < r.length; k++) others.push(r[k].transcript);
            altSets.push(others);
          } else interim += r[0].transcript;
        }
        setText((finalText + interim).trim());
      };
      rec.onend = () => {
        setListening(false);
        const t = (finalText || '').trim();
        if (!t) return;
        const alts = [];
        for (let k = 0; k < 3; k++) { const a = altSets.map(s2 => s2[k] || '').join(' ').trim(); if (a && a !== t) alts.push(a); }
        setText(t); parse(t, alts, true);
      };
      rec.onerror = () => setListening(false);
      rec.continuous = false; // ends by itself when you stop talking
      setListening(true); setDraft(null); setJustAdded(null);
      rec.start();
    } catch { setListening(false); }
  };
  const stopListening = () => { try { recRef.current && recRef.current.stop(); } catch {} try { mediaRef.current && mediaRef.current.stop(); } catch {} };

  // choice/unmatched resolution happens client-side: swap the line for the picked variant
  const closeIfEmpty = (d) => ((d.items.length || d.choices.length || d.unmatched.length) ? d : null);
  const pickChoice = (ci, variant) => {
    const ch = draft.choices[ci];
    const line = { ...variant, quantity: ch.quantity || 1 };
    if (autoRef.current) {
      putInCart([line]); setJustAdded(prev => [...(prev || []), line]);
      const d = closeIfEmpty({ ...draft, choices: draft.choices.filter((_, i) => i !== ci) });
      setDraft(d); if (!d) { setText(''); lastSent.current = ''; }
    } else {
      setDraft(d => ({ ...d, items: [...d.items, line], choices: d.choices.filter((_, i) => i !== ci) }));
    }
  };
  const pickSuggestion = (ui, variant) => {
    const line = { ...variant, quantity: 1 };
    if (autoRef.current) {
      putInCart([line]); setJustAdded(prev => [...(prev || []), line]);
      const d = closeIfEmpty({ ...draft, unmatched: draft.unmatched.filter((_, i) => i !== ui) });
      setDraft(d); if (!d) { setText(''); lastSent.current = ''; }
    } else {
      setDraft(d => ({ ...d, items: [...d.items, line], unmatched: d.unmatched.filter((_, i) => i !== ui) }));
    }
  };
  const dropUnmatched = (ui) => setDraft(d => ({ ...d, unmatched: d.unmatched.filter((_, i) => i !== ui) }));
  const bumpQty = (idx, delta) => setDraft(d => ({ ...d, items: d.items.map((it, i) => (i === idx ? { ...it, quantity: Math.max(0, Math.min(20, it.quantity + delta)) } : it)).filter(it => it.quantity > 0) }));

  const total = draft ? draft.items.reduce((s, it) => s + it.price * it.quantity, 0) : 0;
  const count = draft ? draft.items.reduce((s, it) => s + it.quantity, 0) : 0;
  const addAll = () => {
    if (!draft || !draft.items.length) return;
    putInCart(draft.items); saveNote(draft.note);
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
            {listening ? '■' : <Icon name="mic" size={18} />}
          </button>
        )}
      </div>

      {justAdded && justAdded.length > 0 && (
        <div className="sayit-done">
          <span>✓ Added {justAdded.map(it => `${it.quantity} × ${it.name}`).join(', ')}</span>
          <button type="button" onClick={undo}>Undo</button>
        </div>
      )}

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
              {(() => {
                const oneItem = ch.options.every(v => v.base === ch.options[0].base);
                return (
                  <>
                    <div className="sayit-ask-t">
                      {oneItem ? `Which ${ch.options[0].base}` : (ch.guess ? `“${ch.text}” — did you mean` : `Which one for “${ch.text}”`)}{ch.quantity > 1 ? ` (×${ch.quantity})` : ''}?
                    </div>
                    <div className="sayit-opts">
                      {ch.options.map(v => (
                        <button type="button" key={v.id} onClick={() => pickChoice(ci, v)}>{oneItem ? v.option : v.name} · ${v.price.toFixed(2)}</button>
                      ))}
                      <button type="button" className="ghost" onClick={() => setDraft(d => ({ ...d, choices: d.choices.filter((_, i) => i !== ci) }))}>Skip</button>
                    </div>
                  </>
                );
              })()}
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

          {draft.note && <div className="sayit-note"><b>Note:</b> {draft.note}</div>}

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
