"""Generate current-byte integrity metadata from the reviewed path inventory, not old hashes."""
import pathlib,json,hashlib,sys
root=pathlib.Path(__file__).resolve().parents[1]
names=json.loads((root/'SOURCE_ALLOWLIST.json').read_text())
actual={p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file() and p.relative_to(root).parts[0]!='.git' and p.name!='SOURCE_MANIFEST.json'}
assert len(names)==len(set(names)) and actual==set(names), 'allowlist mismatch'
for n in names:
 assert not pathlib.PurePosixPath(n).is_absolute() and '..' not in pathlib.PurePosixPath(n).parts and not (root/n).is_symlink(), 'unsafe path'
m={'version':1,'files':{n:hashlib.sha256((root/n).read_bytes()).hexdigest() for n in names}}
(root/'SOURCE_MANIFEST.json').write_text(json.dumps(m,indent=2)+'\n',encoding='utf-8',newline='\n')
print('Generated current source manifest:',len(names))
