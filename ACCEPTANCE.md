# Firefox live verification — 2026-10-25

A temporary add-on was tested in Firefox 158.0.1 on modern Reddit home and
r/aww in a logged-out session. Both feeds were first accessible without the
add-on, then tested with it in the same browser session and preferences.

Cumulative unique post IDs at initial / scroll / click / pause / Enter / pause:

- Home: **3 / 3 / 28 / 28 / 53 / 53**.
- r/aww: **3 / 3 / 27 / 27 / 52 / 52**.
- Completed feed-cursor requests for each: **0 / 0 / 1 / 1 / 2 / 2**.

Each trusted activation produced one new cursor request and new posts; waiting
at the boundary did not. Cumulative IDs were used because Reddit virtualizes its
feed and may remove older DOM elements. Mouse and keyboard activation were
checked, but this was not a full accessibility audit.

Earlier attempts sometimes encountered Reddit network-security refusals. The
successful test used ordinary access without a proxy, identity masking or
challenge manipulation. The cause of the earlier refusals was not established.
The sequential baseline and add-on phases can share cookie, timing and order
carryover; they are not a perfect causal isolation experiment.

This is not a claim about logged-in feeds, all communities and sort modes,
old/mobile Reddit, every Firefox version or future Reddit changes. The add-on
is unsigned and was installed temporarily for the test.

## Signing-compatibility correction — 2026-10-30

Version 0.1.1 changes the shared minimum Firefox version from 140.0 to 142.0.
Mozilla addons-linter 10.15.0 reproduced the original Android minimum-version
warning on the 0.1.0 XPI; the 0.1.1 XPI passed with warnings treated as errors:
0 errors, 0 warnings and 0 notices. No linter rules were disabled.

All five offline behavior groups passed. The packaged JavaScript and CSS are
byte-identical to version 0.1.0. In a new disposable Firefox 158.0.1 session,
the actual 0.1.1 XPI installed temporarily with the same extension ID and was
active, not app-disabled; the session and owned browser/driver processes exited.
The live runner now derives its XPI filename from the manifest version.

The two-route live Reddit evidence above remains the prior behavior evidence;
it was not rerun for this manifest-only change. Desktop versions 140–141 are now
excluded. Android runtime behavior remains untested and Android availability on
AMO is not newly declared. Local lint is not proof of a new AMO signing result;
no signing credentials or upload were used for this check.

## Version 0.2.0 acceptance — 2026-12-16

The product build (0.2.0: `gate.js` + `gate.css`, no diagnostics recorder) was
re-verified end to end with `tests/firefox_live.py --baseline-first` in headless
Firefox 162.0, logged out, on the same two routes. The package under test was
`dist/reddit-load-more-0.2.0.xpi` (sha256
1d9aa98deb22c57ecf21abfe74cdf8f9986bf28ddc4220d442f6a3a9d996d265), built from the
committed tree; evidence (screenshots, page sources, result.json) is retained
locally at `runtime/live-20261216-121252`, which is not committed.

Cumulative unique post IDs at initial / scroll / click / pause / Enter / pause:

- Home: **3 / 3 / 28 / 28 / 53 / 53** — identical to the 2026-10-25 record.
- r/aww: **3 / 3 / 27 / 27 / 52 / 52** — identical to the 2026-10-25 record.
- Completed feed-cursor requests for each: **0 / 0 / 1 / 1 / 2 / 2**.
- Gate controls visible: **0 / 1 / 0 / 1 / 0 / 1** — one per boundary, and none
  while a batch is admitted.

Both ordinary baselines (no add-on) answered 200 with the feed ready, so neither
run sat behind a Reddit block. Cursor endpoints: home
`/svc/shreddit/feeds/popular-feed`, r/aww
`/svc/shreddit/community-more-posts/best/`. Observed status text:
"Auto-loading paused. Load one more batch when you choose." and "Batch loaded.
The next batch will wait for Load more."

Mozilla addons-linter 10.18.0 reported **0 errors, 0 warnings and 0 notices** on
the product XPI, also with `--warnings-as-errors`, and the same on the diagnostic
variant. No linter rules were disabled. The tool was installed pinned and with
`--ignore-scripts` after a review of the published bundle and of the 68 original
sources embedded in its source map: no network, exec or credential access, and
the only environment variable it reads is `LOG_LEVEL`.

What this does not cover: logged-in feeds, other communities and sort modes, old
or mobile Reddit, Android, and every Firefox version. The 0.1.4 soft-navigation
fix — a feed boundary gated while the address bar shows a post — is not exercised
by this runner; it was verified separately with
`scripts/probes/spa_repro_step1.js` and `spa_repro_step2.js` on the
diagnostic 0.2.0 build, whose `gate.js` is byte-identical to the product's. The add-on
remains unsigned and was installed temporarily, and a local lint is not a
signing result.
