#!/usr/bin/env bash
set -euo pipefail
repo=$(pwd)
fixture=$(mktemp -d "$RUNNER_TEMP/airhand-controller.XXXXXX")
# Generate isolated fixture credentials for this run. They stay on this disposable runner.
ssh-keygen -q -N '' -t ed25519 -f "$fixture/client-key"
ssh-keygen -q -N '' -t ed25519 -f "$fixture/host-key"
loopback=$(python3 -c 'import socket; print(socket.gethostbyname("localhost"))')
cat > "$fixture/sshd_config" <<EOF
AddressFamily inet
ListenAddress $loopback
Port 22022
HostKey $fixture/host-key
PidFile $fixture/ssh.pid
AuthorizedKeysFile $fixture/client-key.pub
StrictModes no
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM yes
AllowUsers $(id -un)
Subsystem sftp internal-sftp
EOF
sudo /usr/sbin/sshd -f "$fixture/sshd_config" -E "$fixture/sshd.log"
python3 .github/scripts/test-webdav.py "$fixture/dav.port" > "$fixture/dav.log" 2>&1 &
dav_pid=$!
cargo build --locked -p airhand-server
cargo build --locked --manifest-path ios/native/Cargo.toml --example fake_host
relay="$loopback:14433"
AIRHAND_LISTEN="$relay" AIRHAND_CERT="$fixture/relay.pem" AIRHAND_KEY="$fixture/relay.key" target/debug/airhand-server > "$fixture/relay.log" 2>&1 &
relay_pid=$!
ios/native/target/debug/examples/fake_host --server "$relay" --state "$fixture/host.json" --secs 2400 > "$fixture/host.log" 2>&1 &
host_pid=$!
cleanup() {
  kill "$host_pid" "$relay_pid" "$dav_pid" 2>/dev/null || true
  sudo kill "$(cat "$fixture/ssh.pid")" 2>/dev/null || true
  git restore -- client/src/main.tsx
  rm -f client/src/ios-controller-check.js client/src/ios-fixture.json
}
trap cleanup EXIT
python3 - "$fixture" "$relay" <<'PY'
from pathlib import Path
import getpass, json, sys, time
root = Path(sys.argv[1])
for attempt in range(90):
    try:
        host = json.loads((root / 'host.json').read_text())
        code = f"{int(host['reclaim']['code']):06}"
        pairing = str(host['pairing']['code'])
        if len(pairing) >= 4:
            break
    except (KeyError, FileNotFoundError, ValueError):
        pass
    time.sleep(1)
else:
    sys.exit('Test host did not register or create a pairing code')
config = dict(sshPort=22022, user=getpass.getuser(), key=(root/'client-key').read_text(),
              path=str(root/'transfer'), dav='http://localhost:'+(root/'dav.port').read_text(),
              relay=sys.argv[2], code=code, pairing=pairing)
Path('client/src/ios-fixture.json').write_text(json.dumps(config))
PY
cp .github/scripts/ios-controller-check.js client/src/
printf '\nimport "./ios-controller-check.js";\n' >> client/src/main.tsx
cd client
npx tauri ios build --ci --target aarch64-sim --no-sign
cd "$repo"
app=client/src-tauri/gen/apple/build/arm64-sim/Airhand.app
udid=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
for runtime, devices in reversed(list(json.load(sys.stdin)["devices"].items())):
    for dev in devices:
        if ".iOS-" in runtime and dev["name"].startswith("iPhone"):
            print(dev["udid"]); sys.exit()
sys.exit("No iPhone simulator available")')
xcrun simctl boot "$udid" || xcrun simctl bootstatus "$udid"
xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" "$app"
xcrun simctl launch "$udid" app.airhand.client
container=$(xcrun simctl get_app_container "$udid" app.airhand.client data)
result="$container/Documents/controller-result.txt"
for _ in {1..90}; do
  test -f "$result" && break
  sleep 2
done
if ! test -f "$result"; then
  xcrun simctl io "$udid" screenshot "$RUNNER_TEMP/controller.png"
  find "$container/Documents" -name 'step-*.txt' -exec basename {} \;
  echo 'Timed out waiting for the simulator controller' >&2
  exit 1
fi
cat "$result"
test "$(cat "$result")" = passed
cmp "$fixture/transfer" "$container/Documents/sftp.txt"
grep -q 'Airhand input round trip' "$fixture/host.log"
