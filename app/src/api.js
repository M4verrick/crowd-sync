import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

// Web build: nginx serves the app and forwards /api to the API, so one origin.
// Native: set EXPO_PUBLIC_API_URL to an address the phone can reach.
const BASE = process.env.EXPO_PUBLIC_API_URL || (Platform.OS === 'web' ? '/api' : 'http://127.0.0.1:8095');

export async function api(path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10000); // a hanging request must not hide that we are offline
  try {
    res = await fetch(BASE + path, { method, headers, signal: abort.signal, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    const err = new Error('Cannot reach Crowd Sync. Check your connection.');
    err.offline = true;
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (res.status >= 502 && res.status <= 504) {
    const err = new Error('Cannot reach Crowd Sync right now.'); // the proxy is up but the API is not
    err.offline = true;
    throw err;
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = data?.detail;
    const message = Array.isArray(detail) ? detail.map((d) => d.msg).join('. ') : detail || `Request failed (${res.status})`;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return data;
}

function wsUrl(path) {
  if (BASE.startsWith('/')) {
    const { protocol, host } = window.location;
    return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}${BASE}${path}`;
  }
  return BASE.replace(/^http/, 'ws') + path;
}

// Live updates. Reconnects every few seconds while the screen is open.
// Returns whether the socket is currently connected.
export function useLive(eventId, token, onMessage) {
  const [connected, setConnected] = useState(false);
  const handler = useRef(onMessage);
  handler.current = onMessage;

  useEffect(() => {
    if (!eventId || !token) return undefined;
    let ws;
    let retry;
    let ping;
    let stopped = false;
    const connect = () => {
      ws = new WebSocket(wsUrl(`/events/${eventId}/live`));
      ws.onopen = () => {
        ws.send(JSON.stringify({ token }));
        setConnected(true);
        ping = setInterval(() => ws.readyState === 1 && ws.send('ping'), 25000);
      };
      ws.onmessage = (e) => handler.current(JSON.parse(e.data));
      ws.onclose = () => {
        setConnected(false);
        clearInterval(ping);
        if (!stopped) retry = setTimeout(connect, 3000);
      };
      ws.onerror = () => ws.close();
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearInterval(ping);
      ws?.close();
    };
  }, [eventId, token]);

  return connected;
}

// Venue metres <-> GPS, the same equirectangular formula as server/app/venue.py.
export function toGps(origin, x, y) {
  return {
    lat: origin.lat - y / 110540,
    lng: origin.lng + x / (111320 * Math.cos((origin.lat * Math.PI) / 180)),
  };
}
