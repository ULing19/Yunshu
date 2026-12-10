#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
if python3 --version >/dev/null 2>&1; then
  python=python3
else
  python=python
fi

"$python" "$root/assets/prepare_system_icon.py"
generated_icons=$(mktemp -d)
trap 'rm -rf "$generated_icons"' EXIT
(
  cd "$root/client"
  npx tauri icon ../assets/system-icon.png -o "$generated_icons"
)
find "$generated_icons" -maxdepth 1 -type f -exec cp -f {} "$root/client/src-tauri/icons/" \;
"$python" "$root/assets/normalize_icns.py" "$root/client/src-tauri/icons/icon.icns"
"$python" - "$root" <<'PYTHON'
from pathlib import Path
import sys
from PIL import Image
root = Path(sys.argv[1])
with Image.open(root / "assets/brand-mark.png") as mark:
    mark.resize((64, 64), Image.Resampling.LANCZOS).save(root / "client/src-tauri/icons/tray.png")
PYTHON
cp "$root/assets/brand-mark.png" "$root/client/public/brand-mark.png"
"$python" "$root/android/scripts/gen_icons.py"
"$python" "$root/ios/scripts/gen-icons.py"
