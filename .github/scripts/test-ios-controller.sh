#!/usr/bin/env bash
set -euo pipefail
repo=$(pwd)
fixture=$(mktemp -d "$RUNNER_TEMP/airhand-controller.XXXXXX")
ssh_server_pid=
dav_pid=
relay_pid=
host_pid=
cleanup() {
  for pid in "$host_pid" "$relay_pid" "$dav_pid"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi
  done
  if [[ -n "$ssh_server_pid" ]]; then kill "$ssh_server_pid" 2>/dev/null || true; fi
  git restore -- client/src/main.tsx
  rm -f client/src/ios-controller-check.js client/src/ios-fixture.json
}
trap cleanup EXIT
report_controller_result() {
  local result
  result=$(cat "$1")
  case "$result" in
    passed|failed:AUTH_RUNTIME_DISABLED|failed:AUTH_PERMISSION_STATE|failed:AUTH_PERMISSION_START|\
    failed:AUTH_GATE_RENDER|failed:AUTH_GATE_MARKUP|failed:AUTH_PASSWORD_FORM|failed:AUTH_FIELD_LABELS|\
    failed:AUTH_NATIVE_SESSION_MISSING|failed:AUTH_STORAGE_ERROR|failed:AUTH_APPINFO_TIMEOUT|\
    failed:CONTROLLER_INITIALIZE|failed:CONTROLLER_AUTH_LOGIN|failed:CONTROLLER_IDLE_SHARE_STATE|\
    failed:CONTROLLER_SSH_PROBE|failed:CONTROLLER_SSH_CONNECT|failed:CONTROLLER_SSH_INTERACTIVE|\
    failed:CONTROLLER_SSH_EXEC|failed:CONTROLLER_SFTP|failed:CONTROLLER_WEBDAV|\
    failed:CONTROLLER_SERVER_CONFIG|failed:CONTROLLER_SESSION|failed:CONTROLLER_PUBLIC_DENIAL|failed:CONTROLLER_FRAME_DECODE|\
    failed:CONTROLLER_DIRECT_PATH|failed:CONTROLLER_SESSION_UI|failed:CONTROLLER_UNLOCK|failed:CONTROLLER_RESUME|failed:CONTROLLER_INPUT|failed:SESSION_ACCOUNT_REQUIRED|\
    failed:SESSION_DIRECT_REQUIRED|failed:SESSION_CODE_NOT_FOUND|failed:SESSION_HOST_OFFLINE|\
    failed:SESSION_HOST_BUSY|failed:SESSION_PAIRING_REQUIRED|failed:SESSION_PAIRING_FAILED|\
    failed:SESSION_PAIRING_UNAVAILABLE|failed:SESSION_SERVER_TIMEOUT|failed:SESSION_SERVER_UNREACHABLE|\
    failed:SESSION_CERT_MISMATCH|failed:SESSION_HOST_KEY_CHANGED|failed:SESSION_RATE_LIMITED|failed:SESSION_NOT_CONNECTED)
      printf '  controller-result=%s\n' "$result" ;;
    *) echo '  controller-result=unrecognized' ;;
  esac
}
# Failure evidence is limited to this disposable simulator's fake-account UI.
account_failure_diagnostics() {
  local container=$1
  local screenshot="$RUNNER_TEMP/airhand-ios-account-failure.png"
  xcrun simctl io "$udid" screenshot "$screenshot" >/dev/null 2>&1 || true
  echo "::error::Account login fixture failed; simulator screenshot: $screenshot"
  echo 'Account fixture checkpoints (fixed marker contents only):'
  for marker in "$container"/Documents/step-auth-*.txt; do
    [[ -f $marker ]] || continue
      case "$(basename "$marker")" in
      step-auth-runtime-enabled.txt|step-auth-runtime-disabled.txt|step-auth-permissions-verified.txt|step-auth-gate-visible.txt|step-auth-password-form-visible.txt|step-auth-login-form-visible.txt|step-auth-qr-polling.txt|step-auth-qr-poll-rejected.txt|step-auth-login-observed.txt|step-auth-native-session-present.txt|step-auth-native-session-missing.txt|step-auth-appinfo-started.txt|step-auth-appinfo-complete.txt)
        printf '  %s=%s\n' "$(basename "$marker" .txt)" "$(cat "$marker")" ;;
      step-auth-storage-path.txt|step-auth-storage-encode.txt|step-auth-storage-keychain_write.txt|step-auth-storage-session_file.txt|step-auth-storage-keychain_cleanup.txt)
        printf '  %s=%s\n' "$(basename "$marker" .txt)" "$(cat "$marker")" ;;
    esac
  done
  if [[ -f "$container/Documents/controller-result.txt" ]]; then
    report_controller_result "$container/Documents/controller-result.txt"
  fi
  # Service counters contain no account fields or endpoint data.
  if curl --fail --silent --show-error "http://$fixture_host:$(cat "$fixture/auth.port")/__test/stats" > "$fixture/failure-stats.json" 2>/dev/null; then
    python3 - "$fixture/failure-stats.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
keys = ('repoGets', 'repoPuts', 'davGets', 'davPuts', 'qrCreates', 'qrPolls',
        'qrPendingResponses', 'qrApprovedResponses', 'profileGets')
print('Account fixture counters: ' + ', '.join(f'{k}={d.get(k, 0)}' for k in keys))
PY
  else
    echo 'Account fixture counters unavailable'
  fi
  # OCR only reports booleans for expected labels; recognized text is never logged.
  swift - "$screenshot" <<'SWIFT' || echo 'Known-label OCR unavailable'
import Foundation
import Vision
let url = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
request.recognitionLanguages = ["en-US", "zh-Hans"]
do {
    try VNImageRequestHandler(url: url).perform([request])
    let strings = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string.lowercased() }
    let joined = strings.joined(separator: " ")
    let checks: [(String, [String])] = [
        ("login_title", ["sign in", "登录云枢"]),
        ("phone_label", ["mobile number", "手机号"]),
        ("password_label", ["account password", "请输入登录密码"]),
        ("submit_label", ["登录"]),
        ("qr_label", ["scan to log in", "扫码登录"]),
    ]
    for (name, terms) in checks {
        let found = terms.contains { joined.contains($0.lowercased()) }
        print("Known OCR \(name)=\(found)")
    }
} catch {
    fputs("Known-label OCR could not read screenshot\n", stderr)
    exit(1)
}
SWIFT
}
# Generate isolated fixture credentials for this run. They stay on this disposable runner.
interface=$(route -n get default | awk '/interface:/{print $2; exit}')
fixture_host=$(ipconfig getifaddr "$interface")
test -n "$fixture_host"
ssh-keygen -q -N '' -t ed25519 -f "$fixture/client-key"
ssh-keygen -q -N '' -t ed25519 -f "$fixture/host-key"
python3 -m venv "$fixture/venv"
"$fixture/venv/bin/python" -m pip install --disable-pip-version-check --no-input 'asyncssh==2.21.1'
"$fixture/venv/bin/python" -c 'import asyncssh; assert asyncssh.__version__ == "2.21.1"'
cat > "$fixture/ssh_fixture.py" <<'PY'
import asyncio
import pathlib
import shlex
import sys

import asyncssh

host, host_key, client_key, root, port_file = sys.argv[1:]
root = pathlib.Path(root)
root.mkdir(parents=True, exist_ok=True)


class SftpFixture(asyncssh.SFTPServer):
    def __init__(self, channel):
        super().__init__(channel, chroot=str(root))


async def process_factory(process):
    if process.command:
        # Refuse fixed power requests in the disposable fixture. This proves
        # the client surfaces an SSH rejection without affecting its runner.
        if shlex.split(process.command) in (["systemctl", "reboot"], ["systemctl", "poweroff"]):
            process.stderr.write("Power requests denied by test policy\n")
            process.exit(1)
            return
        if shlex.split(process.command) == ["printf", "apple-controller"]:
            process.stdout.write("apple-controller\n")
            process.exit(0)
            return
        process.stderr.write("unsupported test command\n")
        process.exit(127)
        return

    process.stdout.write("test-shell-ready\n")
    pending = ""
    try:
        while chunk := await process.stdin.read(1024):
            pending += chunk.replace("\r", "\n")
            while "\n" in pending:
                line, pending = pending.split("\n", 1)
                process.stdout.write(f"echo:{line}\n")
    except asyncssh.BreakReceived:
        pass
    process.exit(0)


async def main():
    server = await asyncssh.create_server(
        asyncssh.SSHServer,
        host,
        0,
        server_host_keys=[host_key],
        authorized_client_keys=[client_key],
        process_factory=process_factory,
        sftp_factory=SftpFixture,
    )
    pathlib.Path(port_file).write_text(str(server.get_port()))
    await asyncio.Event().wait()


asyncio.run(main())
PY
"$fixture/venv/bin/python" "$fixture/ssh_fixture.py" "$fixture_host" "$fixture/host-key" "$fixture/client-key.pub" "$fixture/sftp-root" "$fixture/ssh.port" > "$fixture/ssh-server.log" 2>&1 &
ssh_server_pid=$!
for _ in {1..40}; do
  if test -s "$fixture/ssh.port"; then break; fi
  if ! kill -0 "$ssh_server_pid" 2>/dev/null; then cat "$fixture/ssh-server.log" >&2; exit 1; fi
  sleep 0.25
done
if ! test -s "$fixture/ssh.port"; then cat "$fixture/ssh-server.log" >&2; exit 1; fi
ssh_port=$(cat "$fixture/ssh.port")
if ! nc -z "$fixture_host" "$ssh_port" || ! ssh-keyscan -T 2 -p "$ssh_port" "$fixture_host" > "$fixture/ssh-known-hosts" 2> "$fixture/keyscan.log"; then
  cat "$fixture/ssh-server.log" "$fixture/keyscan.log" >&2
  exit 1
fi
if ! ssh -F /dev/null -i "$fixture/client-key" -o IdentitiesOnly=yes -o BatchMode=yes \
  -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -p "$ssh_port" \
  "$(id -un)@$fixture_host" 'printf apple-controller' > "$fixture/ssh-cli.out" 2> "$fixture/ssh-cli.log"; then
  cat "$fixture/ssh-server.log" "$fixture/ssh-cli.log" >&2
  exit 1
fi
test "$(cat "$fixture/ssh-cli.out")" = apple-controller
python3 .github/scripts/test-webdav.py "$fixture/dav.port" "$fixture_host" "$fixture/auth.port" "$fixture/auth-local.port" > "$fixture/mock-services.log" 2>&1 &
dav_pid=$!
for _ in {1..40}; do
  if test -s "$fixture/dav.port" && test -s "$fixture/auth.port" && test -s "$fixture/auth-local.port"; then break; fi
  if ! kill -0 "$dav_pid" 2>/dev/null; then cat "$fixture/mock-services.log" >&2; exit 1; fi
  sleep 0.25
done
for port_file in dav.port auth.port auth-local.port; do
  if ! test -s "$fixture/$port_file"; then
    echo "Timed out waiting for the simulator service to write $port_file" >&2
    cat "$fixture/mock-services.log" >&2
    exit 1
  fi
done
auth_local_port=$(cat "$fixture/auth-local.port")
cargo build --locked -p airhand-server
# The real mobile host includes its direct listener and authenticated discovery.
# The fixture account has P2P-only permission. The public build must be denied
# code lookup before testing an explicitly addressed, paired LAN connection.
cargo build --locked --manifest-path ios/native/Cargo.toml --example fake_host
relay="$fixture_host:14433"
AIRHAND_LISTEN="$relay" AIRHAND_CERT="$fixture/relay.pem" AIRHAND_KEY="$fixture/relay.key" \
  AIRHAND_AUTH_LOCAL_PORT="$auth_local_port" target/debug/airhand-server > "$fixture/relay.log" 2>&1 &
relay_pid=$!
for _ in {1..40}; do
  if [[ -s "$fixture/relay.key" && -s "$fixture/relay.pem" ]]; then break; fi
  if ! kill -0 "$relay_pid" 2>/dev/null; then echo 'Disposable relay failed to start' >&2; exit 1; fi
  sleep 0.25
done
relay_fp=$(openssl x509 -in "$fixture/relay.pem" -outform DER | shasum -a 256 | awk '{print $1}')
if [[ ! $relay_fp =~ ^[[:xdigit:]]{64}$ ]]; then
  echo 'Invalid disposable relay certificate fingerprint' >&2
  exit 1
fi
ios/native/target/debug/examples/fake_host --server "$relay" --state "$fixture/host.json" --secs 2400 > "$fixture/host.log" 2>&1 &
host_pid=$!
python3 - "$fixture" "$relay" "$fixture_host" "$relay_fp" <<'PY'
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
config = dict(sshHost=sys.argv[3], sshPort=int((root/'ssh.port').read_text()), user=getpass.getuser(), key=(root/'client-key').read_text(),
              path='transfer', dav='http://'+sys.argv[3]+':'+(root/'dav.port').read_text(),
              auth='http://'+sys.argv[3]+':'+(root/'auth.port').read_text(),
              relay=sys.argv[2], relayFp=sys.argv[4], directAddr=sys.argv[3]+':4434',
              code=code, pairing=pairing)
Path('client/src/ios-fixture.json').write_text(json.dumps(config))
PY
cp .github/scripts/ios-controller-check.js client/src/
printf '\nimport "./ios-controller-check.js";\n' >> client/src/main.tsx
udid=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
for runtime, devices in reversed(list(json.load(sys.stdin)["devices"].items())):
    for dev in devices:
        if ".iOS-" in runtime and dev["name"].startswith("iPhone"):
            print(dev["udid"]); sys.exit()
sys.exit("No iPhone simulator available")')
xcrun simctl boot "$udid" || xcrun simctl bootstatus "$udid"
xcrun simctl bootstatus "$udid" -b
# Scope these build defaults to the two disposable simulators after the IPA archive.
export AIRHAND_SERVER="$relay"
export AIRHAND_SERVER_FP="$relay_fp"
export AIRHAND_LOCK_SERVERS=0
for mode in account public; do
  if [[ $mode == account ]]; then
    auth_url="http://$fixture_host:$(cat "$fixture/auth.port")"
    export AIRHAND_AUTH_URL="$auth_url"
    auth_mode=true
  else
    unset AIRHAND_AUTH_URL
    auth_url=
    auth_mode=false
  fi
  python3 - "$auth_mode" <<'PY'
import json, sys
from pathlib import Path
p = Path('client/src/ios-fixture.json')
data = json.loads(p.read_text())
data['authMode'] = sys.argv[1] == 'true'
p.write_text(json.dumps(data))
PY
  python3 .github/scripts/ios-build-defaults.py
  # The unsigned device IPA intentionally has no signing identity. The local
  # simulator fixture must retain Xcode's ad-hoc simulator signature so
  # Security.framework can exercise the same Keychain path as an installed app.
  (cd client && npx tauri ios build --ci --target aarch64-sim)
  app=client/src-tauri/gen/apple/build/arm64-sim/Airhand.app
  codesign -dv "$app" 2>&1 | grep -Fq 'Signature=adhoc'
  fixture_exe=$(plutil -extract CFBundleExecutable raw "$app/Info.plist")
  python3 .github/scripts/ios-build-defaults.py "$app/$fixture_exe"
  xcrun simctl terminate "$udid" app.airhand.client 2>/dev/null || true
  xcrun simctl uninstall "$udid" app.airhand.client 2>/dev/null || true
  xcrun simctl install "$udid" "$app"
  # Each build starts with a fresh app container so auth state cannot leak between modes.
  ssh -F /dev/null -i "$fixture/client-key" -o IdentitiesOnly=yes -o BatchMode=yes \
    -o UserKnownHostsFile="$fixture/ssh-known-hosts" -o StrictHostKeyChecking=yes \
    -p "$ssh_port" "$(id -un)@$fixture_host" 'printf apple-controller' > /dev/null
  stats_before="$fixture/$mode-stats-before.json"
  curl --fail --silent --show-error "http://$fixture_host:$(cat "$fixture/auth.port")/__test/stats" > "$stats_before"
  SIMCTL_CHILD_AIRHAND_LOG=info,airhand_ssh=debug xcrun simctl launch --stderr="$fixture/$mode-app-stderr.log" "$udid" app.airhand.client
  container=$(xcrun simctl get_app_container "$udid" app.airhand.client data)
  result="$container/Documents/controller-result.txt"
  if [[ $mode == account ]]; then
    login_result="$container/Documents/step-auth-login-form-visible.txt"
    for _ in {1..90}; do
      [[ -f $login_result || -f $result ]] && break
      sleep 1
    done
    if ! test -f "$login_result"; then
      account_failure_diagnostics "$container"
      echo 'The mock account service did not complete the login-form checkpoint' >&2; exit 1
    fi
    xcrun simctl io "$udid" screenshot "$RUNNER_TEMP/login-form.png"
    # Approve before the first Swift launch compiles the OCR check. The app
    # returns to QR mode after a short delay and must not time out meanwhile.
    curl --fail --silent --show-error -X POST "http://$fixture_host:$(cat "$fixture/auth.port")/__test/approve-qr" > /dev/null
    if ! swift .github/scripts/assert-ios-login-screen.swift "$RUNNER_TEMP/login-form.png" > /dev/null 2>&1; then
      account_failure_diagnostics "$container"
      echo 'The native OCR login-form assertion failed' >&2
      exit 1
    fi
  fi
  if [[ $mode == account ]]; then
    switch_ready="$container/Documents/step-switch-app.txt"
    for _ in {1..180}; do
      [[ -f "$switch_ready" || -f "$result" ]] && break
      sleep 1
    done
    if [[ -f "$switch_ready" ]]; then
      xcrun simctl launch "$udid" com.apple.Preferences
      sleep 3
      xcrun simctl launch "$udid" app.airhand.client
    fi
  fi
  for _ in {1..90}; do test -f "$result" && break; sleep 2; done
  if [[ ! -f "$result" ]]; then
    if [[ $mode == account ]]; then
      account_failure_diagnostics "$container"
    else
      xcrun simctl io "$udid" screenshot "$RUNNER_TEMP/controller-$mode.png"
    fi
    echo "Timed out waiting for the $mode simulator controller" >&2; exit 1
  fi
  if [[ $(cat "$result") != passed ]]; then
    find "$container/Documents" -type f -name 'step-*.txt' -exec basename {} \;
    if [[ $mode == account ]]; then account_failure_diagnostics "$container"; else report_controller_result "$result"; fi
    python3 - "$fixture/$mode-app-stderr.log" <<'PY'
from pathlib import Path
import sys
text = Path(sys.argv[1]).read_text(errors='replace')
for label in ('rejected a console connection', 'console connected', 'console disconnected', 'relay server changed'):
    print('Native console ' + label + '=' + str(text.count(label)))
PY
    echo "::error::The $mode simulator did not finish the functional checks"
    exit 1
  fi
  if [[ $mode == account ]]; then
    test "$(cat "$login_result")" = auth-login-form-visible
    test -f "$container/Documents/step-resume.txt"
    echo 'Verified an app switch and new direct-session statistics on the same session'
  else
    test -f "$container/Documents/step-account-required.txt"
    echo 'Public build received accountRequired before device lookup'
  fi
  test -f "$container/Documents/step-direct-path.txt"
  test -f "$container/Documents/step-session-ui.txt"
  test -f "$container/Documents/step-unlock.txt"
  cmp "$fixture/sftp-root/transfer" "$container/Documents/sftp.txt"
  # Input is delivered asynchronously, independently of the result file.
  for _ in {1..40}; do
    if grep -Fq "Yunshu $mode input round trip" "$fixture/host.log"; then break; fi
    sleep 0.25
  done
  if ! grep -Fq "Yunshu $mode input round trip" "$fixture/host.log"; then
    echo "::error::Missing $mode input round trip in host.log" >&2
    echo "=== host.log (tail) ===" >&2
    tail -n 80 "$fixture/host.log" >&2 || true
    echo "=== $mode-app-stderr.log (tail) ===" >&2
    tail -n 80 "$fixture/$mode-app-stderr.log" >&2 || true
    echo "=== relay.log (tail) ===" >&2
    tail -n 40 "$fixture/relay.log" >&2 || true
    exit 1
  fi
  echo "$mode direct media, H.264 decode and input round trip verified"
  curl --fail --silent --show-error "http://$fixture_host:$(cat "$fixture/auth.port")/__test/stats" > "$fixture/$mode-stats-after.json"
  python3 - "$stats_before" "$fixture/$mode-stats-after.json" "$mode" <<'PY'
import json, sys
before, after = (json.load(open(p)) for p in sys.argv[1:3])
delta = {k: after[k] - before[k] for k in after}
mode = sys.argv[3]
if mode == 'account':
    ok = delta['repoGets'] > 0 and delta['repoPuts'] > 0 and delta['davGets'] == 0 and delta['davPuts'] == 0
else:
    ok = delta['davGets'] > 0 and delta['davPuts'] > 0 and delta['repoGets'] == 0 and delta['repoPuts'] == 0
if not ok:
    raise SystemExit(f'{mode} sync reached the wrong transport: {delta}')
print(f'{mode} sync transport verified: {delta}')
PY
done
