import React, { useEffect } from 'react';
import { isNativeApp } from '../utils/customer';

export const IOS_URL = 'https://apps.apple.com/ca/app/app-thru/id6818829743';
export const ANDROID_URL = 'https://play.google.com/store/apps/details?id=ca.appthru.app';

export function storeUrl() {
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return ANDROID_URL;
  if (/iphone|ipad|ipod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return IOS_URL;
  return null; // desktop: show both
}

// Card shown on the website (never inside the app itself)
export default function GetAppCard({ title = 'Get the App-Thru app', sub = 'Reorder in one tap and track every order.' }) {
  if (isNativeApp()) return null;
  const one = storeUrl();
  return (
    <div className="v2-card getapp">
      <img src="/applogo.png" alt="" className="getapp-logo" />
      <div className="getapp-text"><strong>{title}</strong><span>{sub}</span></div>
      <div className="getapp-btns">
        {one ? (
          <a className="v2-btn getapp-btn" href={one} target="_blank" rel="noopener noreferrer">Download</a>
        ) : (
          <>
            <a className="v2-btn getapp-btn" href={IOS_URL} target="_blank" rel="noopener noreferrer">App Store</a>
            <a className="v2-btn ghost getapp-btn" href={ANDROID_URL} target="_blank" rel="noopener noreferrer">Google Play</a>
          </>
        )}
      </div>
    </div>
  );
}

// appthru.ca/app -> sends each phone to its own store (use this link on signs, texts, social)
export function GetAppPage() {
  const one = storeUrl();
  useEffect(() => { if (one && !isNativeApp()) window.location.replace(one); }, [one]);
  return (
    <div className="v2"><div className="paylink" style={{ paddingTop: 48 }}>
      <GetAppCard title="Download App-Thru" sub="Order ahead. Skip the line." />
    </div></div>
  );
}
