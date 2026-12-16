const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const os = require('node:os');
const source = fs.readFileSync(path.join(__dirname, '../extension/gate.js'), 'utf8');

function fixture({page = '/', src = '/svc/shreddit/feeds/popular-feed?after=cursor',
                  slot = 'load-after', feed = true, existing = true, load,
                  diag = false, brokenDiag = false} = {}) {
  const wrappers = [];
  let requests = 0;
  class Element {
    constructor(name) { this.localName = name; this.attrs = {}; this.children = []; this.listeners = {}; this.isConnected = true; }
    setAttribute(k, v) { this.attrs[k] = v; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    closest() { return feed ? {} : null; }
    before(node) { wrappers.push(node); }
    append(...nodes) { this.children.push(...nodes); }
    addEventListener(k, fn) { this.listeners[k] = fn; }
    click(trusted = true) { return this.listeners.click({isTrusted: trusted}); }
  }
  class Partial extends Element {
    constructor() { super('faceplate-partial'); this.attrs = {slot, src}; }
    _loadContent(...args) { requests++; return load ? load(...args) : Promise.resolve('<article>batch</article>'); }
  }
  const registry = {ctor: existing ? Partial : null, get() { return this.ctor; },
    define(name, ctor) { this.ctor = ctor; this.upgrade?.(new ctor()); }};
  // The 0.1.3 recorder is optional: without it the gate must behave exactly
  // as before, and with a throwing one it must still behave exactly as before.
  const events = [];
  let probe = null;
  const sink = diag || brokenDiag ? {
    add(event, data) {
      if (brokenDiag) throw Error('recorder broken');
      events.push(Object.assign({ev: event}, data));
    },
    setProbe(fn) { probe = fn; }
  } : undefined;
  vm.runInNewContext(source, {window: {customElements: registry, __rlm: sink},
    location: new URL(page, 'https://www.reddit.com'), URL,
    document: {createElement(name) { return new Element(name); }}});
  if (!existing) registry.define('faceplate-partial', Partial);
  return {Partial, registry, wrappers, requests: () => requests, events,
    probe: () => (probe ? probe() : null),
    button: () => wrappers.at(-1).children[1], status: () => wrappers.at(-1).children[0]};
}

test('no native request until trusted choice; duplicate calls/clicks admit one batch', async () => {
  const f = fixture(); const p = new f.Partial();
  const wait = p._loadContent();
  assert.equal(wait, p._loadContent());
  assert.equal(f.wrappers.length, 1); assert.equal(f.requests(), 0);
  await f.button().click(false); assert.equal(f.requests(), 0);
  const one = f.button().click(); const two = f.button().click();
  await Promise.all([one, two]);
  assert.equal(await wait, '<article>batch</article>'); assert.equal(f.requests(), 1);
  assert.equal(f.button().hidden, true);
  new f.Partial()._loadContent();
  assert.equal(f.requests(), 1); assert.equal(f.wrappers.length, 2);
});

test('only supported feed cursor partials are paused; unrelated requests preserve return', async () => {
  const cases = [
    {name: 'home', page: '/', paused: true},
    {name: 'subreddit', page: '/r/aww/', src: '/svc/shreddit/community-more-posts/best/?after=c', paused: true},
    {name: 'sorted subreddit', page: '/r/aww/top/', paused: true},
    // 0.1.4: the address bar no longer decides. A feed boundary reached
    // after a soft navigation into a post is STILL a feed boundary (Matej's
    // 2026-12-13 capture: the feed stays mounted and keeps paginating).
    {name: 'feed boundary on a comment page (SPA)', page: '/r/aww/comments/abc/title/', paused: true},
    {name: 'sidebar', src: '/svc/shreddit/feeds/subreddit-right-rail?after=c'},
    {name: 'initial batch', src: '/svc/shreddit/feeds/popular-feed'},
    {name: 'empty cursor', src: '/svc/shreddit/feeds/popular-feed?after='},
    {name: 'other origin', src: 'https://other.example/svc/shreddit/feeds/popular-feed?after=c'},
    {name: 'not feed slot', slot: 'load-before'},
    {name: 'not feed descendant', feed: false},
    {name: 'login partial', src: '/svc/shreddit/partial/id/login?after=c'},
    {name: 'media', src: '/image.png?after=c'},
    // Live December 2026 shapes, copied from runtime evidence: the boundary
    // partial and its cursor src are UNCHANGED, so the matcher must still fire.
    {name: 'dec 2026 home partial', page: '/', src: '/svc/shreddit/feeds/popular-feed?after=dDNfMXloc3F1dw%3D%3D&distance=4&adDistance=2&navigationSessionId=65fc56f6-b3a6-4475-8b46-b04bf3aa4292&ad_posts_served=1&cursor=dDNfMXloc3F1dw%3D%3D&sort=BEST', paused: true},
    {name: 'dec 2026 subreddit partial', page: '/r/aww/', src: '/svc/shreddit/community-more-posts/best/?after=dDNfMXlpYzduaw%3D%3D&t=DAY&name=aww&adDistance=2&ad_posts_served=1&navigationSessionId=9502b5f8-7e2a-43de-ae42-0b804d33a528&feedLength=4', paused: true},
    // Matej's LOGGED-IN front page, captured 2026-12-12 with the read-only
    // console probe (scripts/probes/logged_in_boundary_probe.js): the front
    // page is the personalized "for you" feed, a different endpoint from the
    // logged-out popular feed. The matcher must accept it (gateWouldPause).
    {name: 'dec 2026 logged-in home (for-you) partial', page: '/', src: '/svc/shreddit/feeds/interest-home-feed?after=dDNfMXlpOG9kcA%3D%3D&distance=4&adDistance=1&navigationSessionId=c97417de-f4f4-4d97-8bda-82e6586a9a5f&ad_posts_served=1&cursor=dDNfMXlpOG9kcA%3D%3D&feed=for-you', paused: true},
    {name: 'dec 2026 logged-in home next page', page: '/', src: '/svc/shreddit/feeds/interest-home-feed?after=dDNfMXlpbjE0dg%3D%3D&distance=32&adDistance=6&navigationSessionId=c97417de-f4f4-4d97-8bda-82e6586a9a5f&ad_posts_served=4&cursor=dDNfMXlpbjE0dg%3D%3D&feed=for-you&referer=www.reddit.com', paused: true},
  ];
  for (const c of cases) {
    const f = fixture(c); const result = new f.Partial()._loadContent();
    assert.equal(f.requests(), c.paused ? 0 : 1, c.name);
    if (!c.paused) assert.equal(await result, '<article>batch</article>', c.name);
  }
});

test('failed response is retryable without rejecting the waiting native loader', async () => {
  let attempt = 0;
  const f = fixture({load: () => {if (++attempt === 1) throw Error('offline'); return 'recovered';}});
  const waiting = new f.Partial()._loadContent();
  await f.button().click();
  assert.equal(f.button().disabled, false); assert.match(f.status().textContent, /retry/);
  await f.button().click(); assert.equal(await waiting, 'recovered'); assert.equal(f.requests(), 2);
});

test('late definition is patched before native upgrade calls the loader', () => {
  const f = fixture({existing: false});
  f.registry.upgrade = p => {p._loadContent();};
  // A second ctor, defined after script registration, simulates a new page bundle.
  class Later extends f.Partial { _loadContent() { return super._loadContent(); } }
  f.registry.define('faceplate-partial', Later);
  assert.equal(f.requests(), 0); assert.equal(f.wrappers.length, 1);
});

test('detached gate cannot load after navigation', async () => {
  const f = fixture(); const p = new f.Partial(); p._loadContent(); p.isConnected = false;
  await f.button().click(); assert.equal(f.requests(), 0);
});

test('a reused boundary element is gated again after its batch loaded', async () => {
  const f = fixture(); const p = new f.Partial();
  const first = p._loadContent();
  await f.button().click();
  assert.equal(await first, '<article>batch</article>');
  assert.equal(f.requests(), 1);
  assert.equal(f.button().hidden, true);
  // Reddit may keep the SAME boundary element for the next page and only
  // rewrite its src. The gate has to pause again: returning the previous,
  // already resolved response would let the feed paginate with no choice at
  // all - the reported "infinite scroll after the first Load more" symptom.
  let settled = false;
  const second = p._loadContent();
  second.then(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(settled, false, 'reused element resolved without a choice');
  assert.equal(f.requests(), 1, 'reused element fetched without a choice');
  assert.equal(f.button().hidden, false, 'no Load more control after reusing the element');
  await f.button().click();
  assert.equal(await second, '<article>batch</article>');
  assert.equal(f.requests(), 2);
});


test('a failed batch does not consume the gate; a reused element re-arms after success', async () => {
  let attempt = 0;
  const f = fixture({load: () => { if (++attempt === 1) throw Error('offline'); return 'batch-' + attempt; }});
  const p = new f.Partial();
  const first = p._loadContent();
  await f.button().click();
  assert.match(f.status().textContent, /retry/);
  assert.equal(f.button().hidden, false, 'a failed batch hid the control');
  // A failure leaves the boundary waiting, and a call on the same element
  // shares that wait instead of fetching or resolving on its own.
  const second = p._loadContent();
  assert.equal(second, first, 'awaiting boundary produced a second promise');
  assert.equal(f.requests(), 1);
  await f.button().click();
  assert.equal(await second, 'batch-2');
  assert.equal(f.requests(), 2);
  // After the success the element may be reused for the next page: gate again.
  const third = p._loadContent();
  assert.notEqual(third, second, 'a reused element kept the stale resolved promise');
  assert.equal(f.requests(), 2);
  await f.button().click();
  assert.equal(await third, 'batch-3');
  assert.equal(f.requests(), 3);
});

test('every boundary-shaped call is reported with its verdict and reason', () => {
  // The reason codes are what makes an intermittent "it scrolled away" report
  // decidable after the fact: hook missing, matcher declined (and which rule),
  // or a seam this build never sees.
  const cases = [
    {name: 'home cursor', src: '/svc/shreddit/feeds/popular-feed?after=c', v: 'gated', r: 'cursor'},
    {name: 'logged-in for-you', src: '/svc/shreddit/feeds/interest-home-feed?after=c&feed=for-you', v: 'gated', r: 'cursor'},
    {name: 'subreddit', page: '/r/aww/', src: '/svc/shreddit/community-more-posts/best/?after=c', v: 'gated', r: 'cursor'},
    {name: 'comment page', page: '/r/aww/comments/abc/title/', src: '/svc/shreddit/feeds/popular-feed?after=c', v: 'gated', r: 'cursor'},
    {name: 'right rail', src: '/svc/shreddit/feeds/subreddit-right-rail?after=c', v: 'pass', r: 'pathname-not-a-cursor'},
    {name: 'first page, no cursor yet', src: '/svc/shreddit/feeds/popular-feed', v: 'pass', r: 'no-after-param'},
    {name: 'empty cursor', src: '/svc/shreddit/feeds/popular-feed?after=', v: 'pass', r: 'no-after-param'},
    {name: 'other origin', src: 'https://other.example/svc/shreddit/feeds/popular-feed?after=c', v: 'pass', r: 'foreign-origin'},
    {name: 'other slot', slot: 'load-before', src: '/svc/shreddit/feeds/popular-feed?after=c', v: 'pass', r: 'not-load-after-slot'},
    {name: 'outside a feed', feed: false, src: '/svc/shreddit/feeds/popular-feed?after=c', v: 'pass', r: 'no-feed-ancestor'},
  ];
  for (const c of cases) {
    const f = fixture(Object.assign({diag: true}, c));
    new f.Partial()._loadContent();
    const call = f.events.find((e) => e.ev === 'call');
    assert.ok(call, c.name + ': the call was recorded');
    assert.equal(call.v, c.v, c.name);
    assert.equal(call.r, c.r, c.name);
  }
});

test('the gate reports its lifecycle and still ignores synthetic clicks', async () => {
  const f = fixture({diag: true});
  const partial = new f.Partial();
  const waiting = partial._loadContent();
  assert.deepEqual(f.events.map((e) => e.ev), ['gate-start', 'patch', 'call', 'armed']);
  assert.equal(f.events[3].fresh, true);
  assert.equal(f.probe().patchOk, true);
  await f.button().click(false);
  assert.deepEqual(f.events.at(-1), {ev: 'click-ignored', reason: 'untrusted'});
  await f.button().click();
  assert.equal(await waiting, '<article>batch</article>');
  assert.equal(f.events.at(-1).ev, 'admitted');
  assert.equal(f.probe().admitted, 1);
  assert.equal(f.probe().pending, 0);
  partial.attrs.src = '/svc/shreddit/feeds/popular-feed?after=next';
  const again = partial._loadContent();
  assert.equal(f.events.at(-1).ev, 'armed');
  assert.equal(f.events.at(-1).fresh, false);
  assert.equal(f.probe().pending, 1);
  await f.button().click();
  await again;
  assert.equal(f.probe().admitted, 2);
});

test('a broken recorder cannot break the gate', async () => {
  const f = fixture({brokenDiag: true});
  const waiting = new f.Partial()._loadContent();
  assert.equal(f.requests(), 0);
  await f.button().click();
  assert.equal(await waiting, '<article>batch</article>');
  assert.equal(f.requests(), 1);
});

test('a feed boundary is gated after a soft navigation into a post (0.1.4)', async () => {
  // Matej's capture, 2026-12-13: Reddit is a SPA. He loaded r/Slovakia/new,
  // used Load more once, clicked into posts, and the mounted feed kept
  // paginating with the address bar on a comment page. 0.1.3 declined exactly
  // there (r:"not-feed-page") and the feed scrolled away on its own; four
  // leaks, every one of them preceded by that reason. The decision must not
  // read location.pathname - only the element and its cursor src decide.
  const f = fixture({page: '/r/aww/comments/1abc/repro/',
                     src: '/svc/shreddit/community-more-posts/new/?after=c&name=aww&feedLength=32',
                     diag: true});
  const partial = new f.Partial();
  const waiting = partial._loadContent();
  assert.equal(f.requests(), 0, 'no native request while the boundary waits');
  const call = f.events.find((e) => e.ev === 'call');
  assert.equal(call.v, 'gated');
  assert.equal(call.r, 'cursor');
  assert.equal(call.page, '/r/aww/comments/1abc/repro/', 'the pathname is logged, not judged');
  await f.button().click();
  assert.equal(await waiting, '<article>batch</article>');
  assert.equal(f.requests(), 1);
  assert.equal(f.probe().admitted, 1);
});

test('the product manifest ships no recorder', () => {
  // 0.2.0: the recorder is a diagnostic build option, not part of the product.
  // If it ever reappears here, the shipped add-on would collect again and the
  // {"required": ["none"]} declaration would need revisiting.
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../extension/manifest.json'), 'utf8'));
  for (const script of manifest.content_scripts) {
    assert.ok(!script.js.includes('diagnostics.js'),
      'diagnostics.js is not part of the product build - use tools/package.py --diag');
    assert.ok(script.js.includes('gate.js'));
  }
});

test('package.py builds a product XPI and a diagnostic XPI from one tree', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rlm-build-'));
  const build = (extra) => JSON.parse(execFileSync('python3',
    [path.join(__dirname, '../tools/package.py'), '--out-dir', tmp].concat(extra), {encoding: 'utf8'}));
  const inspect = (xpi) => JSON.parse(execFileSync('python3', ['-c',
    'import json, sys, zipfile\n'
    + 'z = zipfile.ZipFile(sys.argv[1])\n'
    + 'm = json.loads(z.read("manifest.json"))\n'
    + 'g = m["browser_specific_settings"]["gecko"]\n'
    + 'print(json.dumps({"names": sorted(z.namelist()), "js": m["content_scripts"][0]["js"],\n'
    + '                   "version": m["version"], "id": g["id"], "name": m["name"]}))', xpi],
    {encoding: 'utf8'}));
  try {
    const product = build([]);
    const diag = build(['--diag']);
    const p = inspect(product.path);
    const d = inspect(diag.path);
    assert.equal(product.variant, 'product');
    assert.equal(diag.variant, 'diag');
    assert.deepEqual(p.names, ['gate.css', 'gate.js', 'manifest.json']);
    assert.deepEqual(d.names, ['diagnostics.js', 'gate.css', 'gate.js', 'manifest.json']);
    assert.deepEqual(p.js, ['gate.js']);
    assert.deepEqual(d.js, ['diagnostics.js', 'gate.js'], 'the recorder must load before the gate');
    assert.equal(d.version, p.version, 'one source of truth for the version');
    assert.notEqual(d.id, p.id, 'Firefox can never confuse the two');
    assert.match(d.name, /diagnostics/);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});
