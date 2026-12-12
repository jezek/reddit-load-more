/* Reddit Load more - diagnostics recorder (added in 0.1.3).
 *
 * OBSERVE ONLY. This file never changes how the gate behaves, never patches
 * the page beyond read-only observation and never touches the network. Its
 * only job is to answer one question after the fact: why did the feed keep
 * loading by itself? Three answers are possible and this log separates them:
 *
 *   1. the hook was never installed, or was taken away again
 *      -> events "patch" (declined) / "patch-clobbered"
 *   2. the gate saw the call and let it through
 *      -> event "call" with v:"pass" and the reason code r
 *   3. pagination never went through faceplate-partial at all
 *      -> event "cursor" (a feed request the platform saw) with no admission
 *         behind it, i.e. event "leak"
 *
 * Everything gate.js takes from here is optional: remove this file from the
 * manifest and the gate works exactly as before, and a broken recorder can
 * never break the gate (every entry point is guarded).
 *
 * Reading the log, in the console of the Reddit tab (F12 > Console):
 *   __rlm.summary()      compact counters and the current state
 *   __rlm.dump()         the full JSON: this session plus the previous ones
 *   copy(__rlm.dump())   the same, straight to the clipboard (Firefox console)
 *   __rlm.clear()        forget the persisted log
 *
 * The ring buffer is mirrored into localStorage (key "rlmDiagLog") so the log
 * survives reloads, closed tabs and browser restarts - the failure is
 * intermittent, so "only while the tab is open" would not be enough. Recorded
 * are URLs, counts and element attributes only: no post content, no cookies,
 * no credentials. Kill switch: localStorage.setItem('rlmDiag', '0') to switch
 * the recorder off, 'console' to also echo every event to the console.
 *
 * Keep the two matchers below in sync with source/extension/gate.js
 * (isFeedPage and the cursor-URL rule); a drift here hides the real reason.
 */
(() => {
  "use strict";
  const VERSION = "0.1.3";
  const LOG_KEY = "rlmDiagLog";
  const CONFIG_KEY = "rlmDiag";
  const MAX_EVENTS = 400;            // ring buffer for the current session
  const MAX_SESSIONS = 3;            // sessions kept in localStorage
  const MAX_SESSION_EVENTS = 150;    // per session older than the current one
  const MAX_STRING = 300;
  const MAX_SNAPSHOT = 1200;
  const MAX_PERSIST_CHARS = 60000;
  const HEARTBEAT_MS = 5000;
  const TICK_MS = 30000;
  const PERSIST_MS = 1000;
  const LEAK_GRACE_MS = 2500;
  const MAX_WARNINGS = 5;

  let store = null;
  try { store = window.localStorage; } catch (e) { store = null; }
  let config = "on";
  try {
    const value = store && store.getItem(CONFIG_KEY);
    if (value === "0" || value === "console") config = value;
  } catch (e) {}

  const now = () => { try { return Math.round(performance.now()); } catch (e) { return -1; } };
  const href = () => { try { return location.href; } catch (e) { return null; } };
  const pathname = () => { try { return location.pathname; } catch (e) { return null; } };
  const trim = (value, max) => typeof value === "string" && value.length > max
    ? value.slice(0, max) + "...[+" + (value.length - max) + " chars]" : value;

  // Mirrors of gate.js. Duplicated on purpose: the recorder must keep working
  // (and keep reporting) when the gate itself is not installed.
  const isFeedPage = () => /^\/(?:|(?:best|hot|new|top|rising|controversial)\/?|r\/[^/]+\/?(?:best|hot|new|top|rising|controversial)?\/?)$/.test(location.pathname);
  const CURSOR_PATH = /^\/svc\/shreddit\/(feeds\/[a-z0-9-]+-feed|community-more-posts\/(?:best|hot|new|top|rising|controversial)\/)$/;
  const isCursorUrl = (name) => {
    try {
      const url = new URL(name, location.href);
      if (url.origin !== location.origin || !url.searchParams.get("after")) return false;
      return CURSOR_PATH.test(url.pathname);
    } catch (e) { return false; }
  };

  const startedAt = new Date().toISOString();
  const events = [];
  let previous = [];
  let lastPersist = 0;
  let persistTimer = null;
  let warnings = 0;
  let gateProbe = null;
  // Counted here is only what the RECORDER sees; the gate's own call counters
  // travel with the probe (see gate.js publishProbe).
  const counters = {cursors: 0, leaks: 0, heartbeats: 0};

  function add(event, data) {
    if (config === "0") return;
    try {
      const record = {t: now(), ev: event};
      if (data) {
        for (const key in data) {
          const value = data[key];
          if (typeof value === "string") record[key] = trim(value, MAX_STRING);
          else if (Array.isArray(value)) record[key] = value.slice(0, 40);
          else record[key] = value;
        }
      }
      events.push(record);
      if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
      if (config === "console") { try { console.debug("[rlm] " + event, data || ""); } catch (e) {} }
      schedulePersist();
    } catch (e) {}
  }

  function session() { return {startedAt: startedAt, url: href(), events: events}; }

  function blob(sessions) {
    return {v: 1, updated: new Date().toISOString(), sessions: sessions};
  }

  // Trim oldest sessions first, then the oldest events of the newest one,
  // until the serialized log fits the storage budget.
  function fit(sessions) {
    let text = JSON.stringify(blob(sessions));
    while (text.length > MAX_PERSIST_CHARS) {
      if (sessions.length > 1) sessions = sessions.slice(1);
      else if (sessions[0].events.length > 25) sessions[0].events = sessions[0].events.slice(Math.ceil(sessions[0].events.length / 2));
      else break;
      text = JSON.stringify(blob(sessions));
    }
    return text;
  }

  function persist() {
    if (!store || config === "0") return;
    try {
      store.setItem(LOG_KEY, fit(previous.concat([session()])));
      lastPersist = Date.now();
    } catch (e) {}
  }

  function schedulePersist() {
    if (persistTimer !== null) return;
    const wait = Math.max(0, PERSIST_MS - (Date.now() - lastPersist));
    try { persistTimer = setTimeout(() => { persistTimer = null; persist(); }, wait); }
    catch (e) { persistTimer = null; }
  }

  try {
    const raw = store && store.getItem(LOG_KEY);
    if (raw) {
      const stored = JSON.parse(raw);
      if (stored && Array.isArray(stored.sessions)) {
        previous = stored.sessions.slice(-MAX_SESSIONS).map((s) => ({
          startedAt: s.startedAt, url: s.url,
          events: (s.events || []).slice(-MAX_SESSION_EVENTS)}));
      }
    }
  } catch (e) { add("previous-log-unreadable", {error: String(e)}); }

  function safeProbe() {
    try { return gateProbe ? gateProbe() : null; } catch (e) { return {error: String(e)}; }
  }

  function admissions() {
    const probe = safeProbe();
    if (!probe || typeof probe.admitted !== "number") return null;
    return probe.admitted + (probe.inFlight || 0);
  }

  // --- 1. feed cursor requests, seen by the platform (no fetch patching) ----
  let admittedSeen = 0;
  let leakTimer = null;

  function onCursor(name, start) {
    counters.cursors++;
    const seen = admissions();
    add("cursor", {url: trim(name, MAX_STRING), start: start, admitted: seen});
    if (seen === null) return;               // gate.js published no probe
    if (seen - admittedSeen > 0) { admittedSeen = seen; return; }   // our click
    if (leakTimer !== null) return;          // one leak check in flight
    leakTimer = setTimeout(() => {
      leakTimer = null;
      const after = admissions();
      if (after !== null && after - admittedSeen <= 0) {
        detectLeak("cursor-without-admission", {url: trim(name, MAX_STRING), admitted: after});
      }
    }, LEAK_GRACE_MS);
  }

  try {
    if (typeof PerformanceObserver !== "function") add("no-performance-observer");
    else {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.entryType !== "resource" || !isCursorUrl(entry.name)) continue;
          onCursor(entry.name, Math.round(entry.startTime));
        }
      }).observe({type: "resource", buffered: true});
      add("cursor-observer", {armed: true});
    }
  } catch (e) { add("cursor-observer-failed", {error: String(e)}); }

  // --- 2. what a leak looks like -------------------------------------------
  function snapshot() {
    const snap = {};
    try {
      const feed = document.querySelector("shreddit-feed");
      snap.feed = !!feed;
      snap.inShadow = !!feed && feed.getRootNode() !== document;
      const names = [];
      const seen = {};
      if (feed) {
        for (const element of feed.querySelectorAll("*")) {
          const name = element.localName;
          if (name && name.indexOf("-") > 0 && !seen[name] && names.length < 60) { seen[name] = 1; names.push(name); }
        }
      }
      snap.customElements = names;
      const boundary = document.querySelector('faceplate-partial[slot="load-after"]');
      snap.boundary = boundary ? {
        id: boundary.id || null,
        src: boundary.getAttribute("src"),
        connected: !!boundary.isConnected,
        inFeed: !!boundary.closest("shreddit-feed"),
        html: trim(boundary.outerHTML || "", MAX_SNAPSHOT)
      } : null;
      snap.partialDefined = !!customElements.get("faceplate-partial");
      snap.probe = safeProbe();
    } catch (e) { snap.error = String(e); }
    return snap;
  }

  function detectLeak(reason, extra) {
    counters.leaks++;
    add("leak", Object.assign({reason: reason}, extra || {}, snapshot()));
    if (warnings < MAX_WARNINGS) {
      warnings++;
      try { console.warn("[rlm] leak: " + reason + " - run __rlm.dump() and send the output"); } catch (e) {}
    }
  }

  // --- 3. heartbeat: the only witness when the hook itself disappears ------
  function sample() {
    const s = {};
    try {
      const feed = document.querySelector("shreddit-feed");
      const boundaries = document.querySelectorAll('faceplate-partial[slot="load-after"]');
      const last = boundaries[boundaries.length - 1];
      s.partialDefined = !!customElements.get("faceplate-partial");
      s.pathname = location.pathname;
      s.feed = !!feed;
      s.inShadow = !!feed && feed.getRootNode() !== document;
      s.posts = document.querySelectorAll("shreddit-post").length;
      s.boundaries = boundaries.length;
      if (last) {
        s.boundaryId = last.id || null;
        s.boundarySrc = last.getAttribute("src");
        s.boundaryInFeed = !!last.closest("shreddit-feed");
      }
      s.probe = safeProbe();
    } catch (e) { s.error = String(e); }
    return s;
  }

  const WATCHED = ["partialDefined", "feed", "inShadow", "boundaries", "pathname"];
  let lastSample = null;
  let lastTick = 0;

  function heartbeat() {
    counters.heartbeats++;
    let s;
    try { s = sample(); } catch (e) { return; }
    const probe = s.probe || {};
    const before = (lastSample && lastSample.probe) || {};
    // A hook that was ours and is not anymore: the gate is NOT in control and
    // nothing will be logged from now on except this. Report it, do not heal.
    if (before.patchOk === true && probe.patchOk === false) {
      add("patch-clobbered", {note: "_loadContent is no longer the gate wrapper; observe-only build, nothing was re-patched"});
    } else if (before.patchOk === false && probe.patchOk === true) {
      add("patch-restored", {});
    }
    let changed = !lastSample;
    for (const key of WATCHED) if (lastSample && lastSample[key] !== s[key]) changed = true;
    if (before.admitted !== probe.admitted || before.pending !== probe.pending) changed = true;
    if (changed || Date.now() - lastTick > TICK_MS) {
      lastTick = Date.now();
      add(changed ? "heartbeat" : "tick", s);
    }
    lastSample = s;
  }

  try { setInterval(heartbeat, HEARTBEAT_MS); } catch (e) { add("heartbeat-failed", {error: String(e)}); }

  try {
    window.addEventListener("pagehide", () => {
      if (persistTimer !== null) { clearTimeout(persistTimer); persistTimer = null; }
      persist();
    }, true);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") persist();
    });
  } catch (e) {}

  add("init", {
    version: VERSION,
    href: href(),
    pathname: pathname(),
    feedPage: (function () { try { return isFeedPage(); } catch (e) { return null; } })(),
    partialDefined: (function () { try { return !!customElements.get("faceplate-partial"); } catch (e) { return null; } })(),
    previousSessions: previous.length,
    storedEvents: previous.reduce((total, s) => total + s.events.length, 0)
  });

  try {
    window.__rlm = {
      version: VERSION,
      add: add,
      setProbe: function (fn) { gateProbe = typeof fn === "function" ? fn : null; },
      isCursorUrl: isCursorUrl,
      isFeedPage: isFeedPage,
      summary: function () {
        return {
          version: VERSION, url: href(), startedAt: startedAt,
          events: events.length, previousSessions: previous.length,
          counters: counters, probe: safeProbe(),
          next: "__rlm.dump() prints the full log; copy(__rlm.dump()) copies it"
        };
      },
      dump: function () {
        try {
          return JSON.stringify({
            rlmDiagnostics: {
              version: VERSION,
              generatedAt: new Date().toISOString(),
              page: {href: href(), pathname: pathname()},
              counters: counters,
              probe: safeProbe(),
              session: {startedAt: startedAt, url: href(), events: events},
              previous: previous
            }
          }, null, 1);
        } catch (e) { return JSON.stringify({error: String(e)}); }
      },
      clear: function () {
        try { if (store) store.removeItem(LOG_KEY); previous = []; return "cleared"; }
        catch (e) { return String(e); }
      }
    };
  } catch (e) {}
})();
