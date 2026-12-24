"""Verify packaged sources without dependencies or access to the original installation."""
import hashlib,json,pathlib,sys
root=pathlib.Path(__file__).resolve().parent
manifest=json.loads((root/'SOURCE_MANIFEST.json').read_text())
expected=set(manifest['files'])|{'SOURCE_MANIFEST.json'}
actual={p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file() and not ('--allow-git' in sys.argv and p.relative_to(root).parts[0]=='.git')}
ok=actual==expected
for name,expected_hash in manifest['files'].items():
 p=root/name
 ok=ok and p.is_file() and not p.is_symlink() and hashlib.sha256(p.read_bytes()).hexdigest()==expected_hash
print(json.dumps({'passed':ok,'files':len(manifest['files']),'unexpectedFiles':len(actual-expected)}))
sys.exit(0 if ok else 1)
