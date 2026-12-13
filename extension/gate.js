/* No browser APIs or privileged data: this deliberately runs in the page world. */
(() => {
  "use strict";
  const registry = window.customElements;
  if (!registry) return;
  // Optional diagnostics sink (extension/diagnostics.js, listed before this
  // file in the manifest). Every use is optional and guarded: without it the
  // gate behaves exactly as it did in 0.1.2, and a broken recorder can never
  // break the gate.
  const sink = window.__rlm && typeof window.__rlm.add === "function" ? window.__rlm : null;
  const note = (event, data) => { if (!sink) return; try { sink.add(event, data); } catch (e) {} };
  // Counters the diagnostics heartbeat reads through setProbe(); "pending" is
  // derived, so it cannot drift: armed gates minus admitted ones.
  const stats = {calls: 0, gated: 0, passed: 0, other: 0, armed: 0, admitted: 0,
                 inFlight: 0, clicks: 0, ignored: 0, failed: 0};
  let wrapper = null;      // the installed _loadContent replacement
  let patchedCtor = null;  // the constructor it was installed on
  // One gate record per boundary element. A WeakMap keyed by the element is
  // not enough on its own: the record has to remember whether its batch was
  // already admitted, because Reddit may reuse the same boundary element for
  // the next page (it rewrites src in place) instead of creating a new one.
  const gates = new WeakMap();
  const patched = new WeakSet();

  function isFeedPage() {
    return /^\/(?:|(?:best|hot|new|top|rising|controversial)\/?|r\/[^/]+\/?(?:best|hot|new|top|rising|controversial)?\/?)$/.test(location.pathname);
  }

  // What identifies a feed batch is the ELEMENT, not the address bar. 0.1.3
  // also demanded that location.pathname be a feed route; on a SPA that is
  // wrong: Reddit keeps the feed mounted and paginating after a soft navigation
  // into a post, the pathname is then a comment page, the gate stepped aside
  // and the feed scrolled away on its own. Matej's capture of 2026-12-13 is the
  // proof - four leaks, every declined call r:"not-feed-page" on a boundary
  // that was slot=load-after, inside a shreddit-feed, connected, carrying a
  // valid cursor src - and .scratch/repro-013b reproduces it deterministically.
  // The pathname is still recorded on every call, as context. Keep the cursor
  // rule in sync with diagnostics.js (CURSOR_PATH).
  function classify(partial) {
    if (partial.localName !== "faceplate-partial") return {pause: false, reason: "not-a-partial"};
    const slot = read(partial, "slot");
    if (slot !== "load-after") return {pause: false, reason: "not-load-after-slot"};
    if (!closestFeed(partial)) return {pause: false, reason: "no-feed-ancestor"};
    let url;
    try { url = new URL(partial.getAttribute("src") || "", location.href); }
    catch (e) { return {pause: false, reason: "unparsable-src"}; }
    if (url.origin !== location.origin) return {pause: false, reason: "foreign-origin"};
    if (!url.searchParams.get("after")) return {pause: false, reason: "no-after-param"};
    if (!/^\/svc\/shreddit\/feeds\/[a-z0-9-]+-feed$/.test(url.pathname) &&
        !/^\/svc\/shreddit\/community-more-posts\/(?:best|hot|new|top|rising|controversial)\/$/.test(url.pathname)) {
      return {pause: false, reason: "pathname-not-a-cursor"};
    }
    return {pause: true, reason: "cursor"};
  }

  const read = (element, name) => { try { return element.getAttribute(name); } catch (e) { return null; } };
  const closestFeed = (element) => { try { return !!element.closest("shreddit-feed"); } catch (e) { return null; } };
  const pagePath = () => { try { return location.pathname; } catch (e) { return null; } };
  const shortSrc = (element) => { const src = read(element, "src"); return typeof src === "string" ? src.slice(0, 200) : null; };
  const looksLikeCursor = (src) => !!src && /[?&]after=/.test(src);

  function waitForUser(partial, original, args) {
    let gate = gates.get(partial);
    if (gate && !gate.admitted) {
      // This boundary already waits for a choice: duplicate native calls share
      // one promise instead of stacking a second control on it.
      gate.original = original;
      gate.args = args;
      return gate.promise;
    }
    const fresh = !gate;
    if (!gate) {
      const wrapperElement = document.createElement("section");
      wrapperElement.className = "reddit-load-more-boundary";
      wrapperElement.setAttribute("aria-label", "Reddit feed batch boundary");
      const status = document.createElement("p");
      status.setAttribute("role", "status");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "reddit-load-more-button";
      button.textContent = "Load more";
      wrapperElement.append(status, button);
      gate = {wrapper: wrapperElement, status, button, admitted: false, loading: false, resolve: null, promise: null};
      gate.button.addEventListener("click", async (event) => {
        // A page calling button.click() must not silently re-enable auto-loading.
        if (!event.isTrusted) return ignored("untrusted");
        if (gate.loading) return ignored("loading");
        if (gate.admitted) return ignored("already-admitted");
        if (!partial.isConnected) return ignored("detached");
        stats.clicks++;
        gate.loading = true;
        gate.button.disabled = true;
        gate.status.textContent = "Loading one batch…";
        stats.inFlight++;
        try {
          const result = await Reflect.apply(gate.original, partial, gate.args);
          if (!result) throw new Error("No feed response");
          gate.status.textContent = "Batch loaded. The next batch will wait for Load more.";
          gate.button.hidden = true;
          // Admitted exactly once. Clearing this is what re-arms the gate: a
          // reused boundary element must wait for a fresh choice, and never
          // receive the previous, already resolved batch response again.
          gate.admitted = true;
          stats.admitted++;
          note("admitted", {id: partial.id || null, src: shortSrc(partial),
                            type: typeof result, length: typeof result === "string" ? result.length : -1});
          gate.resolve(result);
        } catch (e) {
          gate.status.textContent = "Could not load this batch. Choose Load more to retry.";
          gate.button.disabled = false;
          gate.loading = false;
          stats.failed++;
          note("batch-failed", {id: partial.id || null, error: String((e && e.message) || e)});
        } finally {
          stats.inFlight--;
        }
      });
      gates.set(partial, gate);
    }
    stats.armed++;
    note("armed", {fresh: fresh, id: partial.id || null, src: shortSrc(partial)});
    gate.original = original;
    gate.args = args;
    gate.admitted = false;
    gate.loading = false;
    gate.button.hidden = false;
    gate.button.disabled = false;
    gate.status.textContent = "Auto-loading paused. Load one more batch when you choose.";
    // before() moves the control, so this also re-inserts it when the feed has
    // replaced the boundary element's surroundings.
    partial.before(gate.wrapper);
    gate.promise = new Promise((resolve) => { gate.resolve = resolve; });
    return gate.promise;
  }

  function ignored(reason) {
    stats.ignored++;
    note("click-ignored", {reason: reason});
  }

  function patchIsOurs() {
    if (!patchedCtor) return null;
    try {
      const descriptor = Object.getOwnPropertyDescriptor(patchedCtor.prototype, "_loadContent");
      return !!descriptor && descriptor.value === wrapper;
    } catch (e) { return null; }
  }

  function publishProbe() {
    if (!sink || typeof sink.setProbe !== "function") return;
    try {
      sink.setProbe(() => Object.assign({patchOk: patchIsOurs(),
                                         pending: stats.armed - stats.admitted}, stats));
    } catch (e) {}
  }

  function patch(ctor) {
    if (!ctor || patched.has(ctor)) return;
    const prototype = ctor.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "_loadContent");
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) {
      note("patch", {outcome: "declined",
                     reason: !descriptor ? "no-_loadContent"
                       : typeof descriptor.value !== "function" ? "not-a-function" : "not-configurable"});
      return;
    }
    const original = descriptor.value;
    // One wrapper for the (single) faceplate-partial constructor; if Reddit
    // ever defined a second one, the probe reports the last patched constructor.
    wrapper = function (...args) {
      stats.calls++;
      const slot = read(this, "slot");
      const src = shortSrc(this);
      // Record only the calls that could be a feed batch: the load-after slot,
      // or any partial carrying an "after" cursor (a seam that moved to another
      // slot would still show up). Everything else is counted, not recorded,
      // so a busy page cannot flush the ring buffer.
      if (slot !== "load-after" && !looksLikeCursor(src)) {
        stats.other++;
        return Reflect.apply(original, this, args);
      }
      const verdict = classify(this);
      if (verdict.pause) stats.gated++; else stats.passed++;
      note("call", {v: verdict.pause ? "gated" : "pass", r: verdict.reason,
                    id: this.id || null, slot: slot, src: src, page: pagePath(),
                    inFeed: closestFeed(this), connected: !!this.isConnected});
      if (!verdict.pause) return Reflect.apply(original, this, args);
      return waitForUser(this, original, args);
    };
    patchedCtor = ctor;
    Object.defineProperty(prototype, "_loadContent", {
      ...descriptor,
      value: wrapper
    });
    patched.add(ctor);
    note("patch", {outcome: "applied"});
    publishProbe();
  }

  note("gate-start", {href: (function () { try { return location.href; } catch (e) { return null; } })(),
                      pathname: (function () { try { return location.pathname; } catch (e) { return null; } })(),
                      feedPage: (function () { try { return isFeedPage(); } catch (e) { return null; } })(),
                      partialDefined: (function () { try { return !!registry.get("faceplate-partial"); } catch (e) { return null; } })()});

  // Patch before define() upgrades existing HTML. whenDefined() alone is too late
  // for a connectedCallback that starts loading synchronously during upgrade.
  const define = registry.define;
  registry.define = function (name, ctor, ...options) {
    if (name === "faceplate-partial") {
      note("define", {name: name, definedBefore: !!registry.get(name)});
      patch(ctor);
    }
    return Reflect.apply(define, this, [name, ctor, ...options]);
  };
  patch(registry.get("faceplate-partial"));
  publishProbe();
})();
