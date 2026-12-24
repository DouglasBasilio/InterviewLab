"""Build the source ZIP from SOURCE_MANIFEST.json only (explicit file list), plus SHA256SUMS.txt.
Usage: python -I scripts/package-source.py --out <new or empty directory>
Never overwrites; never includes anything that is not listed in the verified manifest."""
import argparse, hashlib, json, pathlib, subprocess, sys, zipfile

root = pathlib.Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--out', required=True)
parser.add_argument('--allow-git', action='store_true')
args = parser.parse_args()
out = pathlib.Path(args.out).resolve()
if root in out.parents or out == root:
    sys.exit('refusing to write the package inside the source tree')
check = subprocess.run([sys.executable, '-I', str(root / 'verify-source.py')] + (['--allow-git'] if args.allow_git else []), capture_output=True, text=True)
if check.returncode != 0:
    sys.exit('verify-source.py failed; refusing to package: ' + check.stdout.strip())
manifest = json.loads((root / 'SOURCE_MANIFEST.json').read_text())
names = sorted(set(manifest['files']) | {'SOURCE_MANIFEST.json'})
version = json.loads((root / 'package.json').read_text())['version']
out.mkdir(parents=True, exist_ok=True)
archive = out / f'InterviewLab-V1-{version}-source.zip'
with zipfile.ZipFile(archive, 'x', compression=zipfile.ZIP_DEFLATED) as z:
    for name in names:
        info = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        z.writestr(info, (root / name).read_bytes())
with zipfile.ZipFile(archive) as z:
    assert sorted(z.namelist()) == names and z.testzip() is None
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
manifest_digest = hashlib.sha256((root / 'SOURCE_MANIFEST.json').read_bytes()).hexdigest()
with (out / 'SHA256SUMS.txt').open('x') as f:
    f.write(f'{digest}  {archive.name}\n{manifest_digest}  SOURCE_MANIFEST.json\n')
print(json.dumps({'archive': archive.name, 'entries': len(names), 'sha256': digest}))
