#!/usr/bin/env python3
"""Build a deterministic, unsigned XPI; stdlib only.

Two variants come from one source tree, so a diagnostic build always matches
the code that is installed:

    python3 tools/package.py          the product - no recorder; this is the
                                      package that may be submitted to Mozilla
    python3 tools/package.py --diag   the diagnostic build - the same sources
                                      plus extension/diagnostics.js, under a
                                      distinct name and ID, for temporary
                                      installation only; never submitted

--diag patches the manifest in memory, so version and description cannot drift
between the variants: only the name, the ID and the script list differ.
"""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description='Build the add-on XPI')
parser.add_argument('--diag', action='store_true',
                    help='build the diagnostic variant (recorder included)')
parser.add_argument('--out-dir', default=None,
                    help='write the XPI here instead of dist/')
args = parser.parse_args()

manifest_path = root / 'extension/manifest.json'
manifest = json.loads(manifest_path.read_text())
version = manifest['version']
manifest_bytes = manifest_path.read_bytes()
suffix = ''

if args.diag:
    suffix = '-diag'
    manifest['name'] += ' (diagnostics)'
    gecko = manifest['browser_specific_settings']['gecko']
    local, _, domain = gecko['id'].partition('@')
    gecko['id'] = local + '-diag@' + domain
    for script in manifest['content_scripts']:
        js = script.setdefault('js', [])
        if 'diagnostics.js' not in js:
            js.insert(0, 'diagnostics.js')   # the recorder runs before the gate
    manifest_bytes = (json.dumps(manifest, indent=2) + chr(10)).encode()

# The payload comes from the manifest itself, so a new content script can
# never be left out of the XPI. Order is preserved: the manifest lists the
# scripts in the order Firefox has to run them.
names = ['manifest.json']
for script in manifest['content_scripts']:
    names.extend(script.get('js', []))
    names.extend(script.get('css', []))
missing = [name for name in names if not (root / 'extension' / name).is_file()]
if missing:
    raise SystemExit('manifest lists files that do not exist: ' + str(missing))

out_dir = Path(args.out_dir) if args.out_dir else root / 'dist'
out_dir.mkdir(parents=True, exist_ok=True)
output = out_dir / ('reddit-load-more-' + version + suffix + '.xpi')
with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for name in names:
        info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
        info.external_attr = 0o100644 << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        payload = manifest_bytes if name == 'manifest.json' else (root / 'extension' / name).read_bytes()
        archive.writestr(info, payload)
print(json.dumps({'path': str(output), 'variant': 'diag' if args.diag else 'product',
                  'version': version, 'bytes': output.stat().st_size,
                  'sha256': hashlib.sha256(output.read_bytes()).hexdigest()}))
