// src/lib/presenceService.js
// Real-time "who is online" for SSCBS OS, built on a Supabase Realtime presence channel.
//
// Supabase drops a session from the channel as soon as its connection closes, so the
// channel itself is the list of who is online. No client timestamps are compared: a
// visitor's device clock can be minutes off. A timer re-tracks a session the channel
// lost (e.g. after a reconnect) and rebuilds a channel that has stopped being joined.
import { presenceClient, hasValidCredentials } from './supabaseClient';

const CHANNEL_NAME = 'sscbs-os-presence-v8';
const ENSURE_TRACKED_INTERVAL_MS = 15000;
const REJOIN_DELAY_MS = 3500;
const PING_THROTTLE_MS = 10000;

let tabSessionId = null;
export function getTabSessionId() {
  if (!tabSessionId) {
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        tabSessionId = sessionStorage.getItem('sscbs_presence_tab_id');
        if (!tabSessionId) {
          tabSessionId = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
          sessionStorage.setItem('sscbs_presence_tab_id', tabSessionId);
        }
      }
    } catch {
      // sessionStorage blocked: fall through to an in-memory id
    }
    if (!tabSessionId) {
      tabSessionId = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    }
  }
  return tabSessionId;
}

export function getDeviceType() {
  if (typeof navigator === 'undefined') return 'Desktop';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Macintosh/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Desktop';
}

export function isMobileDevice(device) {
  return device === 'Android' || device === 'iOS';
}

let activeChannel = null;
const presenceSubscribers = new Set();
let heartbeatTimer = null;
let isListenersAttached = false;
let isReconnecting = false;
let missedJoinChecks = 0;

let currentUser = null;
let currentView = 'home';
let lastPingAt = 0;
// sessionId -> { signature, seenAt }: when this tab last saw each session change,
// measured on this device's own clock
const sessionActivity = new Map();

function isTabVisible() {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

// The channel is readable by anyone holding the public anon key, so the payload
// carries no personal data. The admin console resolves userId -> profile through
// the database, which only admins can read.
function buildPayload() {
  const sid = getTabSessionId();
  const isAuth = Boolean(currentUser && currentUser.id);
  return {
    sessionId: sid,
    userId: isAuth ? currentUser.id : sid,
    currentView: (currentView || 'home').toLowerCase(),
    device: getDeviceType(),
    visible: isTabVisible(),
    isRegistered: isAuth,
  };
}

function computePresence() {
  const now = Date.now();
  const merged = {};

  // 1. Everyone connected to the presence channel
  if (activeChannel && typeof activeChannel.presenceState === 'function') {
    try {
      const state = activeChannel.presenceState() || {};
      Object.keys(state).forEach((key) => {
        const presences = state[key];
        if (!Array.isArray(presences)) return;
        presences.forEach((p) => {
          if (!p || typeof p !== 'object' || !p.userId) return;
          const sid = p.sessionId || key;
          merged[sid] = { ...p, sessionId: sid, visible: p.visible !== false };
        });
      });
    } catch (e) {
      console.warn('[Presence] Error reading presence state:', e);
    }
  }

  // 2. Always include this tab, even before its own join has synced
  const self = buildPayload();
  merged[self.sessionId] = { ...self, isSelf: true };

  // 3. When did each session last change (page, visibility, sign-in)? Local clock only.
  Object.values(merged).forEach((p) => {
    const signature = `${p.currentView}|${p.visible}|${p.userId}`;
    const prev = sessionActivity.get(p.sessionId);
    if (!prev || prev.signature !== signature) sessionActivity.set(p.sessionId, { signature, seenAt: now });
    p.lastActiveAt = sessionActivity.get(p.sessionId).seenAt;
  });
  [...sessionActivity.keys()].forEach((sid) => { if (!merged[sid]) sessionActivity.delete(sid); });

  // 4. One row per signed-in person (several tabs or devices) or per guest tab,
  //    preferring a tab in the foreground, then the most recently active one
  const rank = (p) => (p.visible ? 1 : 0) * 1e15 + (p.lastActiveAt || 0);
  const unique = {};
  Object.values(merged).forEach((p) => {
    const key = p.isRegistered ? p.userId : p.sessionId;
    const existing = unique[key];
    const isSelf = Boolean(p.isSelf || existing?.isSelf);
    if (!existing || rank(p) >= rank(existing)) {
      unique[key] = { ...p, isSelf };
    } else if (isSelf) {
      existing.isSelf = true;
    }
  });

  const list = Object.values(unique);
  presenceSubscribers.forEach((cb) => {
    try { cb(list); } catch (e) { console.warn('[Presence] Subscriber error:', e); }
  });
  return list;
}

function track(force = false) {
  const now = Date.now();
  if (!force && now - lastPingAt < PING_THROTTLE_MS) return;
  lastPingAt = now;

  if (activeChannel && typeof activeChannel.track === 'function' && activeChannel.state === 'joined') {
    try {
      activeChannel.track(buildPayload()).catch((err) => console.warn('[Presence] Track error:', err));
    } catch {
      // the subscribe callback or the heartbeat will retry
    }
  }
  computePresence();
}

function untrack() {
  try {
    if (activeChannel && typeof activeChannel.untrack === 'function') activeChannel.untrack();
  } catch {
    // the connection closing removes this tab anyway
  }
}

// Drop the current channel and join again. Every failure schedules another try:
// a rejoin that fails must not leave the tab off the channel for good.
function rebuildChannel(delayMs) {
  if (isReconnecting) return;
  isReconnecting = true;
  setTimeout(() => {
    isReconnecting = false;
    if (activeChannel) {
      const old = activeChannel;
      activeChannel = null; // set first, so the old channel's CLOSED status is ignored
      try { presenceClient.removeChannel(old); } catch { /* already gone */ }
    }
    joinChannel();
  }, delayMs);
}

function joinChannel() {
  if (!hasValidCredentials || !presenceClient || activeChannel) return;
  try {
    missedJoinChecks = 0;
    const channel = presenceClient.channel(CHANNEL_NAME, {
      config: { presence: { key: getTabSessionId() } },
    });
    activeChannel = channel;

    channel
      .on('presence', { event: 'sync' }, computePresence)
      .on('presence', { event: 'join' }, computePresence)
      .on('presence', { event: 'leave' }, computePresence);

    channel.subscribe((status, err) => {
      if (channel !== activeChannel) return; // a replaced channel
      if (status === 'SUBSCRIBED') {
        isReconnecting = false;
        missedJoinChecks = 0;
        channel.track(buildPayload()).then(computePresence).catch(() => {});
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        console.warn(`[Presence] Channel ${status}, will rejoin:`, err);
        rebuildChannel(REJOIN_DELAY_MS);
      }
    });
  } catch (err) {
    console.warn('[Presence] Join error:', err);
  }
}

function startWatchdogs() {
  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => {
      if (!activeChannel) {
        joinChannel();
        return;
      }
      if (activeChannel.state !== 'joined') {
        missedJoinChecks += 1;
        if (missedJoinChecks >= 2) rebuildChannel(0);
        return;
      }
      missedJoinChecks = 0;
      const state = activeChannel.presenceState() || {};
      if (!state[getTabSessionId()]) track(true);
    }, ENSURE_TRACKED_INTERVAL_MS);
  }

  if (typeof window === 'undefined' || isListenersAttached) return;
  isListenersAttached = true;

  // Report foreground / background so the admin console can tell active from idle tabs.
  // A tab coming back to the foreground with a dead channel rejoins right away.
  const onForeground = () => {
    if (activeChannel && activeChannel.state !== 'joined' && activeChannel.state !== 'joining') {
      rebuildChannel(0);
    } else {
      track(true);
    }
  };
  document.addEventListener('visibilitychange', onForeground);
  window.addEventListener('focus', onForeground);
  // Restored from the back/forward cache after pagehide untracked it
  window.addEventListener('pageshow', (e) => { if (e.persisted) track(true); });
  // Leave the list the moment the tab closes or navigates away
  window.addEventListener('beforeunload', untrack);
  window.addEventListener('pagehide', untrack);
}

/**
 * Join (or update) this tab's presence. Call on every sign-in change and page change.
 * Works for signed-out visitors too.
 */
export function initGlobalPresence(user, view) {
  const prevUserId = currentUser?.id || null;
  const prevView = currentView;
  // A signed-out tab must stop reporting the previous user's id
  currentUser = user && user.id ? user : null;
  if (view) currentView = view;

  if (!hasValidCredentials || !presenceClient) {
    computePresence();
    return;
  }

  startWatchdogs();
  if (!activeChannel) {
    joinChannel();
    computePresence();
    return;
  }
  const changed = prevUserId !== (currentUser?.id || null) || prevView !== currentView;
  track(changed);
}

/**
 * Listen to the live presence list (admin console). Returns an unsubscribe function.
 */
export function subscribeToPresence(user, view, onSync) {
  if (typeof onSync === 'function') presenceSubscribers.add(onSync);
  initGlobalPresence(user, view);
  computePresence();
  return () => {
    if (typeof onSync === 'function') presenceSubscribers.delete(onSync);
  };
}
