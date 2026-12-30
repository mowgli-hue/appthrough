import React, { useEffect, useRef, useState } from 'react';

// A small living picture for every menu item: steam curls off hot drinks,
// bubbles rise in cold ones, food gets a slow drift and a passing glint.
// Pure CSS, no video files, and it only moves while it is on screen.
const COLD = /cold|iced|\bice\b|shake|smoothie|lassi|mojito|lemonade|soda|shikanji|punch|juice|soft drink|water|sundae/i;
const HOT = /chai|\btea\b|coffee|cappuccino|\bcapp\b|mocha|hot chocolate|badam milk|strong|hazelnut|choco/i;

export function kindOf(item) {
  const t = `${(item && item.category) || ''} ${(item && item.name) || ''}`;
  if (/sweets|pakora|burger|sandwich|wrap|parantha|finger|meal|bagel|sides/i.test((item && item.category) || '') && !/chai|coffee/i.test((item && item.name) || '')) return 'food';
  if (COLD.test(t)) return 'cold';
  if (HOT.test(t)) return 'hot';
  return 'food';
}

function Glyph({ kind }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' };
  if (kind === 'hot') return (
    <svg className="iv-glyph" viewBox="0 0 48 48" {...p}><path d="M12 22h20v8a9 9 0 0 1-9 9h-2a9 9 0 0 1-9-9v-8z" /><path d="M32 24h3a4 4 0 0 1 0 8h-3" /><path d="M9 42h26" /></svg>
  );
  if (kind === 'cold') return (
    <svg className="iv-glyph" viewBox="0 0 48 48" {...p}><path d="M14 16h20l-2.5 24a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2L14 16z" /><path d="M15 24h18" /><path d="M26 16l3-10h5" /></svg>
  );
  return (
    <svg className="iv-glyph" viewBox="0 0 48 48" {...p}><path d="M8 34h32" /><path d="M11 34a13 13 0 0 1 26 0" /><path d="M24 17v4" /><path d="M6 39h36" /></svg>
  );
}

export default function ItemVisual({ item, size = 'md' }) {
  const ref = useRef(null);
  const [on, setOn] = useState(false);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setOn(true); return undefined; }
    const io = new IntersectionObserver(([e]) => setOn(e.isIntersecting), { rootMargin: '60px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const kind = kindOf(item);
  const hasImg = Boolean(item && item.image) && !bad;
  // A picture that already moves (the restaurant's own loop) needs no steam or glint drawn over it
  const moving = hasImg && /\/menu\/.+\.(webp|gif)$/i.test(item.image);
  return (
    <div ref={ref} className={`iv iv-${kind} iv-${size} ${on && !moving ? 'iv-on' : ''} ${hasImg ? '' : 'iv-empty'} ${moving ? 'iv-loop' : ''}`}>
      {hasImg
        ? <img className="iv-img" src={item.image} alt={item.name} loading="lazy" onError={() => setBad(true)} />
        : <Glyph kind={kind} />}
      {!moving && kind === 'hot' && <span className="iv-steam" aria-hidden="true"><i /><i /><i /></span>}
      {!moving && kind === 'cold' && <span className="iv-bubbles" aria-hidden="true"><i /><i /><i /><i /></span>}
      {!moving && kind === 'food' && <span className="iv-shine" aria-hidden="true" />}
    </div>
  );
}
