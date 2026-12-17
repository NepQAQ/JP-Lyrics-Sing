"""Online SQLite backup with integrity checks and seven daily restore points."""
from datetime import date
import os
from pathlib import Path
import sqlite3

os.umask(0o077)
directory = Path('/var/backups/se-no/daily')
directory.mkdir(mode=0o700, parents=True, exist_ok=True)
name = directory / (date.today().isoformat() + '.db')
tmp = name.with_suffix('.partial')
if tmp.exists():
    tmp.unlink()
source = sqlite3.connect('file:/var/lib/se-no/library.db?mode=ro', uri=True)
target = sqlite3.connect(tmp)
try:
    source.backup(target, pages=256)
    if target.execute('PRAGMA integrity_check').fetchone() != ('ok',):
        raise RuntimeError('Integrity check failed')
    if target.execute('PRAGMA foreign_key_check').fetchone():
        raise RuntimeError('Invalid references')
    if target.execute('PRAGMA user_version').fetchone() != (1,):
        raise RuntimeError('Unexpected database version')
finally:
    target.close()
    source.close()
tmp.replace(name)
for old in sorted(directory.glob('????-??-??.db'))[:-7]:
    old.unlink()
