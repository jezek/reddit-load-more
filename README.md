# Reddit Load more for Firefox

Pause automatic pagination on Reddit feeds and choose when to load the next batch.
At the feed boundary, select **Load more** with a mouse or focus it and press Enter.
Each activation admits one batch chosen by Reddit; subsequent batches wait again.

## Installation for testing

1. Clone or download this repository.
2. In Firefox, open `about:debugging#/runtime/this-firefox`.
3. Select **Load Temporary Add-on** and choose `extension/manifest.json`.
4. Refresh any open Reddit tabs and scroll to the end of the loaded feed.

Alternatively, build an XPI with `python3 tools/package.py` and select the
`dist/reddit-load-more-<version>.xpi` it reports (the version comes from
`extension/manifest.json`). The package is unsigned: temporary add-ons
are removed when Firefox restarts. Permanent installation requires Mozilla signing.
To remove it sooner, disable or remove the add-on in Firefox and refresh Reddit.

## Verification and limitations

The add-on was most recently re-verified on 2026-12-16 (version 0.2.0) in
Firefox 162.0; the earlier record is 2026-10-25 on Firefox 158.0.1. Both were
logged-out sessions on modern Reddit home and r/aww and both reproduced the
same cumulative post sequence. Both feeds paused without automatic cursor
requests; a trusted click and then a focused Enter each loaded one batch,
followed by another stable pause. The tests and their limits are described in
[ACCEPTANCE.md](ACCEPTANCE.md).
The manifest requires Firefox 142 or newer; other versions, logged-in feeds,
old/mobile Reddit and all communities or sort modes have not all been tested.
Mouse and keyboard activation were tested, but this is not a full accessibility audit.

### Version 0.2.0 the product build ships no recorder

The diagnostics recorder added in 0.1.3 is **not part of the shipped add-on**.
Both packages are built from one source tree, so a diagnostic build always
matches the code that is installed:

    python3 tools/package.py          # dist/reddit-load-more-<version>.xpi
    python3 tools/package.py --diag   # dist/reddit-load-more-<version>-diag.xpi

--`diag builds the diagnostic variant: the identical `gate.js`, plus
`diagnostics.js`, under the name "Reddit Load more (diagnostics)" and the ID
`reddit-load-more-diag@...`, so Firefox can never confuse the two. It exists for
temporary installation while diagnosing a report and is never submitted. The
manifest is patched in memory, so version and description cannot drift between
the variants; a test asserts the product manifest never lists the recorder and
that the two packages differ exactly as described.

While diagnosing, install **one** variant at a time: two content scripts would
each wrap `_loadContent` and a batch would then need two clicks. Temporary
add-ons disappear on a Firefox restart, which is the clean way back to the
product build.

`gate.js` still contains a few guarded reporting calls; with no recorder loaded
they do nothing, and the offline suite pins both directions. The product add-on
therefore collects, stores and transmits nothing, which keeps its
`data_collection_permissions` declaration of `none` accurate.

### Version 0.1.4 the gate stops reading the address bar

Reddit is a single-page app: after you click into a post it keeps the feed you
came from mounted, and that feed keeps paginating as you scroll. 0.1.3 paused
the feed only while the address bar still looked like a feed route
(`/`, `/r/x/new/` &hellip;), so on a comment page the gate stood aside and
the feed loaded batch after batch with no control - the "Load more worked once
and then it scrolled forever" report. The decision now reads the element and
its cursor URL only: a `faceplate-partial` in the `load-after` slot inside a
`shreddit-feed`, same origin, carrying an `after` cursor for a feed endpoint.
The current pathname is still written to the diagnostics log on every call, as
context. No other rule, permission or behaviour changed.

### Version 0.1.3 diagnostics

0.1.3 adds an **observe-only** recorder, so an intermittent failure can be
captured and sent back. It changes no gate behaviour, adds no permission and
sends nothing anywhere: the log stays in the page.

It separates the three ways a feed can keep loading by itself:

| what the log shows | what it means |
| --- | --- |
| `patch` with `outcome: "declined"`, or `patch-clobbered` | the hook was not installed, or Reddit replaced `_loadContent` afterwards |
| `call` with `v: "pass"` and a reason `r` | the gate saw the call and let it through; `r` names the rule that declined it |
| `cursor`, then `leak` | a feed request happened with no admitted batch behind it: pagination no longer goes through `faceplate-partial` |

**Capturing a failure.** On the Reddit tab, open the console (F12 > Console)
and run:

```js
__rlm.summary()      // counters and the current state
copy(__rlm.dump())   // the whole log onto the clipboard - send this
```

The log is mirrored into `localStorage` (key `rlmDiagLog`), so it survives a
reload, a closed tab and a browser restart, and `dump()` also returns the
previous sessions. It holds URLs, counts and element attributes only: no post
content, no cookies, no credentials. `__rlm.clear()` forgets it. To switch the
recorder off completely use `localStorage.setItem('rlmDiag', '0')`;
`'console'` additionally echoes every event while the page is open.

### Version 0.1.2 re-arm correction

The gate armed once per boundary element and never re-armed it. Reddit may
reuse the same `faceplate-partial` for the next page and only rewrite its
`src`; the next call then received the previous, already resolved response, so
no control appeared, no request was made and the native loader was handed stale
HTML. The gate now keeps one record per boundary element and re-arms it after
every admitted batch: one control per batch, one native request per trusted
activation, and a failed batch stays retryable. The matcher, permissions,
extension ID, minimum Firefox version, JavaScript seam and CSS are otherwise
unchanged.

The live acceptance record in [ACCEPTANCE.md](ACCEPTANCE.md) was re-run for
0.2.0 on 2026-12-16 (Firefox 162.0); the 0.1.2 build itself was never re-run.

### Version 0.1.1 compatibility correction

The shared Firefox minimum is now **142.0** (previously 140.0). Mozilla's
`data_collection_permissions` declaration is supported from desktop Firefox 140
but only from Firefox for Android 142. Without an Android override, the shared
minimum also applies to Android, which caused the signing-validation warning.
This change retains the no-data-collection declaration and leaves the extension's
JavaScript, CSS, permissions and ID unchanged. Desktop Firefox 140–141 can no
longer install or run this version; desktop Firefox 142+ remains eligible.

Android runtime behavior has **not** been tested. There is deliberately no
`gecko_android` declaration advertising Android compatibility on AMO; adding one
requires separate mobile verification. If installed by another permitted route,
the shared minimum also excludes Android Firefox 140–141. A 142+ minimum is not
a claim of tested Android support.

References: [Mozilla data-consent version requirements](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/)
and [Mozilla platform compatibility rules](https://extensionworkshop.com/documentation/publish/version-compatibility/).

Reddit can change its internal components at any time. The add-on is a browsing
aid, not a security boundary, and automatic loading may resume if Reddit changes.
It has no telemetry, external dependencies, remotely loaded extension code or
account credentials. It does not globally block media or network requests.

## Development

The Manifest V3 content script runs in the page MAIN world at document start.
It intercepts the native `faceplate-partial._loadContent` feed-pagination seam
only on recognized feed routes and cursor requests, then allows one native batch
per activation. Unrelated partials pass through.

Run the offline behavior checks with Node.js:

```sh
node --test tests/gate.test.cjs
```

Build an unsigned XPI with Python 3's standard library:

```sh
python3 tools/package.py
```

The optional live test uses a locally installed Firefox and geckodriver and
writes evidence only to the directory you specify:

```sh
python3 -I -B tests/firefox_live.py --baseline-first --evidence /absolute/new/private/evidence-directory
```

The live runner is environment-specific and uses a disposable browser session;
read its options before running it. No personal Firefox profile is required.

## License

[MIT](LICENSE)
