import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '../components/Icon';

export const WELCOMED_KEY = 'appthru_welcomed';

const STEPS = [
  { icon: 'bag', title: 'Order ahead. Skip the line.', body: 'Pick a place, order on your phone and walk up when it is ready. Dine in or take it to go.' },
  { icon: 'gift', title: 'Earn points on every order', body: 'Every dollar you spend earns points toward free items at the places you love.' },
  { icon: 'bell', title: 'We text you when it is ready', body: 'No waiting at the counter. Show your pickup code and you are done.' },
];

// First launch of the app: three short screens, then sign in
export default function Welcome() {
  const [i, setI] = useState(0);
  const navigate = useNavigate();
  const done = () => { try { localStorage.setItem(WELCOMED_KEY, '1'); } catch {} navigate('/signin', { replace: true }); };
  const s = STEPS[i];
  const last = i === STEPS.length - 1;
  return (
    <div className="wl">
      <button type="button" className="wl-skip" onClick={done}>Skip</button>
      <div className="wl-mid" key={i}>
        <div className="wl-ic"><Icon name={s.icon} size={44} /></div>
        <h1>{s.title}</h1>
        <p>{s.body}</p>
      </div>
      <div className="wl-dots" aria-hidden="true">{STEPS.map((_, k) => <i key={k} className={k === i ? 'on' : ''} />)}</div>
      <button type="button" className="wl-btn" onClick={() => (last ? done() : setI(i + 1))}>{last ? 'Get started' : 'Next'}</button>
    </div>
  );
}
