#!/usr/bin/env python3
"""Build a deterministic, unsigned temporary-install XPI; stdlib only."""
import hashlib
import json
from pathlib import Path
import zipfile

root = Path(__file__).resolve().parents[1]
manifest = json.loads((root / 'extension/manifest.json').read_text())
version = manifest['version']
# The payload comes from the manifest itself, so a new content script can
# never be left out of the XPI. Order is preserved: the manifest lists the
# scripts in the order Firefox has to run them.
content_scripts = manifest['content_scripts']
names = ['manifest.json']
for script in content_scripts:
    names.extend(script.get('js', []))
    names.extend(script.get('css', []))
missing = [name for name in names if not (root / 'extension' / name).is_file()]
if missing:
    raise SystemExit(f'manifest lists files that do not exist: {missing}')
output = root / 'dist' / f'reddit-load-more-{version}.xpi'
output.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for name in names:
        info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
        info.external_attr = 0o100644 << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(info, (root / 'extension' / name).read_bytes())
print(json.dumps({'path': str(output), 'bytes': output.stat().st_size,
                  'sha256': hashlib.sha256(output.read_bytes()).hexdigest()}))
