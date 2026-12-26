#!/usr/bin/env python3
"""Package the reviewed extension runtime without development or student data."""
import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

parser = argparse.ArgumentParser()
parser.add_argument('output', type=Path)
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
manifest = json.loads((root / 'manifest.json').read_text())
assert manifest['manifest_version'] == 3
files = [root / 'manifest.json', *sorted((root / 'src').iterdir())]
with ZipFile(args.output, 'w', compression=ZIP_DEFLATED) as archive:
    for file in files:
        if file.is_file():
            archive.write(file, file.relative_to(root))
with ZipFile(args.output) as archive:
    assert archive.testzip() is None
    assert 'src/period-engine.js' in archive.namelist()
    assert json.loads(archive.read('manifest.json')) == manifest
print(args.output.resolve())
