"""Provide allowlisted app defaults to Cargo when Xcode filters its environment."""
import os
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[2]
config = root / "client/src-tauri/.cargo/ios-build-defaults.json"
keys = ("AIRHAND_SERVER", "AIRHAND_SERVER_FP", "AIRHAND_SCANDROP_URL",
        "AIRHAND_AUTH_URL", "AIRHAND_LOCK_SERVERS", "AIRHAND_UPDATE_REPO")

if len(sys.argv) == 2:
    # Inspect only the public app configuration that the caller intended to embed.
    # Never print the values or the executable's strings.
    binary = Path(sys.argv[1]).read_bytes()
    for key in keys[:4]:
        value = os.environ.get(key, "").strip()
        if value and value.encode() not in binary:
            sys.exit(f"The device executable is missing {key}")
    print("Verified requested service defaults in the archived device executable")
else:
    import json
    entries = {}
    for key in keys:
        value = os.environ.get(key, "").strip()
        if any(ord(c) < 32 for c in value):
            sys.exit(f"Invalid multiline build default for {key}")
        entries[key] = value
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text(json.dumps(entries, ensure_ascii=False), encoding="utf-8")
