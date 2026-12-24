#!/usr/bin/env python3
"""Package documentation/reference assets and verify each archived byte.

Run from any directory. Output is placed next to the source package directory.
This utility is for the blueprint; it is not a manuscript backup implementation.
"""
from pathlib import Path
import hashlib
import re
import zipfile

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT.parent / 'novel-studio-blueprint-v2.zip'
SKIP_PARTS = {'__pycache__', '.git', 'node_modules', '.next', 'data', 'dist'}

def included(path):
    return path.is_file() and not any(part in SKIP_PARTS for part in path.relative_to(ROOT).parts) and path.suffix != '.pyc'

files = sorted(p for p in ROOT.rglob('*') if included(p))
errors = []
for path in files:
    if path.suffix == '.md':
        for target in re.findall(r'\[[^\]\n]+\]\(([^)\s]+)\)', path.read_text()):
            if target.startswith(('https://', 'http://', 'mailto:', '#')):
                continue
            target_path = target.split('#', 1)[0]
            if target_path and not (path.parent / target_path).exists():
                errors.append(f'{path.relative_to(ROOT)} -> {target}')
if errors:
    raise SystemExit('Broken relative links:\n' + '\n'.join(errors))

manifest = ROOT / 'SHA256SUMS.txt'
manifest.write_text(''.join(f'{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.relative_to(ROOT).as_posix()}\n'
                           for p in files if p != manifest))
files = sorted(p for p in ROOT.rglob('*') if included(p))
with zipfile.ZipFile(OUTPUT, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for path in files:
        archive.write(path, f'{ROOT.name}/{path.relative_to(ROOT).as_posix()}')
with zipfile.ZipFile(OUTPUT) as archive:
    assert archive.testzip() is None, 'ZIP CRC check failed'
    for path in files:
        name = f'{ROOT.name}/{path.relative_to(ROOT).as_posix()}'
        assert archive.read(name) == path.read_bytes(), name
    for line in manifest.read_text().splitlines():
        expected, relative = line.split('  ', 1)
        actual = hashlib.sha256(archive.read(f'{ROOT.name}/{relative}')).hexdigest()
        assert actual == expected, relative
print(f'PASS: {len(files)} files; relative Markdown links valid; ZIP CRC and SHA-256 contents verified.')
print(f'{OUTPUT.name}: {OUTPUT.stat().st_size:,} bytes')
print('Archive SHA-256:', hashlib.sha256(OUTPUT.read_bytes()).hexdigest())
