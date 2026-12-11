/* No browser APIs or privileged data: this deliberately runs in the page world. */
(() => {
  "use strict";
  const registry = window.customElements;
  if (!registry) return;
  // One gate record per boundary element. A WeakMap keyed by the element is
  // not enough on its own: the record has to remember whether its batch was
  // already admitted, because Reddit may reuse the same boundary element for
  // the next page (it rewrites src in place) instead of creating a new one.
  const gates = new WeakMap();
  const patched = new WeakSet();

  function isFeedPage() {
    return /^\/(?:|(?:best|hot|new|top|rising|controversial)\/?|r\/[^/]+\/?(?:best|hot|new|top|rising|controversial)?\/?)$/.test(location.pathname);
  }

  function isNextBatch(partial) {
    if (!isFeedPage() || partial.localName !== "faceplate-partial" ||
        partial.getAttribute("slot") !== "load-after" ||
        !partial.closest("shreddit-feed")) return false;
    try {
      const url = new URL(partial.getAttribute("src") || "", location.href);
      return url.origin === location.origin && !!url.searchParams.get("after") &&
        (/^\/svc\/shreddit\/feeds\/[a-z0-9-]+-feed$/.test(url.pathname) ||
         /^\/svc\/shreddit\/community-more-posts\/(?:best|hot|new|top|rising|controversial)\/$/.test(url.pathname));
    } catch { return false; }
  }

  function waitForUser(partial, original, args) {
    let gate = gates.get(partial);
    if (gate && !gate.admitted) {
      // This boundary already waits for a choice: duplicate native calls share
      // one promise instead of stacking a second control on it.
      gate.original = original;
      gate.args = args;
      return gate.promise;
    }
    if (!gate) {
      const wrapper = document.createElement("section");
      wrapper.className = "reddit-load-more-boundary";
      wrapper.setAttribute("aria-label", "Reddit feed batch boundary");
      const status = document.createElement("p");
      status.setAttribute("role", "status");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "reddit-load-more-button";
      button.textContent = "Load more";
      wrapper.append(status, button);
      gate = {wrapper, status, button, admitted: false, loading: false, resolve: null, promise: null};
      gate.button.addEventListener("click", async (event) => {
        // A page calling button.click() must not silently re-enable auto-loading.
        if (!event.isTrusted || gate.loading || gate.admitted || !partial.isConnected) return;
        gate.loading = true;
        gate.button.disabled = true;
        gate.status.textContent = "Loading one batch…";
        try {
          const result = await Reflect.apply(gate.original, partial, gate.args);
          if (!result) throw new Error("No feed response");
          gate.status.textContent = "Batch loaded. The next batch will wait for Load more.";
          gate.button.hidden = true;
          // Admitted exactly once. Clearing this is what re-arms the gate: a
          // reused boundary element must wait for a fresh choice, and never
          // receive the previous, already resolved batch response again.
          gate.admitted = true;
          gate.resolve(result);
        } catch {
          gate.status.textContent = "Could not load this batch. Choose Load more to retry.";
          gate.button.disabled = false;
          gate.loading = false;
        }
      });
      gates.set(partial, gate);
    }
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

  function patch(ctor) {
    if (!ctor || patched.has(ctor)) return;
    const prototype = ctor.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "_loadContent");
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable) return;
    const original = descriptor.value;
    Object.defineProperty(prototype, "_loadContent", {
      ...descriptor,
      value: function (...args) {
        if (!isNextBatch(this)) return Reflect.apply(original, this, args);
        return waitForUser(this, original, args);
      }
    });
    patched.add(ctor);
  }

  // Patch before define() upgrades existing HTML. whenDefined() alone is too late
  // for a connectedCallback that starts loading synchronously during upgrade.
  const define = registry.define;
  registry.define = function (name, ctor, ...options) {
    if (name === "faceplate-partial") patch(ctor);
    return Reflect.apply(define, this, [name, ctor, ...options]);
  };
  patch(registry.get("faceplate-partial"));
})();
