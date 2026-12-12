const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../extension/diagnostics.js'), 'utf8');

const CURSOR = 'https://www.reddit.com/svc/shreddit/feeds/interest-home-feed?after=abc&feed=for-you';

// A browser-shaped sandbox: the recorder must run (and be testable) without a
// real page. Timers are captured, never fired on their own, so a test decides
// when the leak grace period and the throttled persist run.
function harness({config, stored} = {}) {
  const data = new Map();
  if (stored !== undefined) data.set('rlmDiagLog', stored);
  if (config !== undefined) data.set('rlmDiag', config);
  const store = {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key)
  };
  const timers = [];
  const observers = [];
  const warnings = [];
  const sandbox = {
    window: {localStorage: store, addEventListener() {}},
    location: new URL('https://www.reddit.com/'),
    URL,
    performance: {now: () => 1},
    document: {querySelector: () => null, querySelectorAll: () => [],
               addEventListener() {}, visibilityState: 'visible'},
    customElements: {get: () => undefined},
    console: {debug() {}, warn: (message) => warnings.push(message)},
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    setInterval: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    PerformanceObserver: class {
      constructor(callback) { this.callback = callback; observers.push(this); }
      observe() {}
    }
  };
  vm.runInNewContext(source, sandbox);
  return {
    api: sandbox.window.__rlm, data, warnings,
    events: () => JSON.parse(sandbox.window.__rlm.dump()).rlmDiagnostics.session.events,
    runTimers: () => { for (const fn of timers.splice(0)) fn(); },
    emit: (names) => { for (const observer of observers) {
      observer.callback({getEntries: () => names.map((name) => ({entryType: 'resource', name, startTime: 5}))});
    } }
  };
}

test('the ring buffer is capped and the dump is valid JSON', () => {
  const h = harness();
  for (let i = 0; i < 500; i++) h.api.add('flood', {i: i});
  const events = h.events();
  assert.equal(events.length, 400);
  assert.equal(events[0].i, 100);
  assert.equal(events.at(-1).i, 499);
  assert.ok(h.warnings.every((w) => typeof w === 'string'));
});

test('the log is mirrored into localStorage and read back after a reload', () => {
  const first = harness();
  first.api.add('before-reload', {note: 'the feed scrolled away'});
  first.runTimers();
  const stored = first.data.get('rlmDiagLog');
  assert.ok(stored, 'the recorder wrote to localStorage');
  const second = harness({stored: stored});
  const dump = JSON.parse(second.api.dump()).rlmDiagnostics;
  assert.equal(dump.previous.length, 1);
  assert.ok(JSON.stringify(dump.previous).includes('before-reload'));
});

test('the kill switch records nothing at all', () => {
  const h = harness({config: '0'});
  h.api.add('anything', {});
  h.runTimers();
  assert.equal(h.events().length, 0);
  assert.equal(h.data.has('rlmDiagLog'), false);
});

test('a feed request with no admitted batch behind it is a leak', () => {
  const h = harness();
  h.api.setProbe(() => ({admitted: 0, inFlight: 0}));
  h.emit([CURSOR]);
  assert.ok(h.events().some((e) => e.ev === 'cursor'));
  h.runTimers();
  const leak = h.events().find((e) => e.ev === 'leak');
  assert.ok(leak, 'the leak was reported');
  assert.equal(leak.reason, 'cursor-without-admission');
  assert.equal(h.warnings.length, 1);
});

test('a batch the gate admitted is not a leak, even if it lands late', () => {
  let admitted = 0;
  const h = harness();
  h.api.setProbe(() => ({admitted: admitted, inFlight: 0}));
  h.emit([CURSOR]);
  admitted = 1;               // the click's fetch completed just before the entry
  h.runTimers();
  assert.ok(!h.events().some((e) => e.ev === 'leak'));
});

test('the cursor matcher accepts the December 2026 shapes and rejects the rest', () => {
  const h = harness();
  const yes = [
    '/svc/shreddit/feeds/popular-feed?after=dDNfMXloc3F1dw%3D%3D&distance=4',
    '/svc/shreddit/community-more-posts/best/?after=dDNfMXlpYzduaw%3D%3D&t=DAY',
    '/svc/shreddit/feeds/interest-home-feed?after=dDNfMXlpOG9kcA%3D%3D&feed=for-you'
  ];
  const no = [
    '/svc/shreddit/feeds/popular-feed',
    '/svc/shreddit/feeds/popular-feed?after=',
    '/svc/shreddit/feeds/subreddit-right-rail?after=c',
    '/svc/shreddit/partial/id/login?after=c',
    'https://other.example/svc/shreddit/feeds/popular-feed?after=c',
    '/image.png?after=c'
  ];
  for (const url of yes) assert.equal(h.api.isCursorUrl(url), true, url);
  for (const url of no) assert.equal(h.api.isCursorUrl(url), false, url);
  assert.equal(h.api.isFeedPage(), true);
});
