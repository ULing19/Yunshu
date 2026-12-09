#!/usr/bin/env bash
set -euo pipefail
cd client
npx tauri ios build --ci --target aarch64-sim --no-sign
app=src-tauri/gen/apple/build/arm64-sim/Airhand.app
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
# The setup screen only appears after account IPC and a successful console WebSocket appInfo response.
cat > "$RUNNER_TEMP/onboarding.swift" <<'SWIFT'
import Foundation
import Vision
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
let image = URL(fileURLWithPath: CommandLine.arguments[1])
try VNImageRequestHandler(url: image).perform([request])
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ").lowercased()
exit(text.contains("connect to a relay server") && text.contains("tailscale") ? 0 : 1)
SWIFT
swiftc "$RUNNER_TEMP/onboarding.swift" -o "$RUNNER_TEMP/onboarding"
for _ in {1..24}; do
  xcrun simctl io "$udid" screenshot "$RUNNER_TEMP/onboarding.png"
  if "$RUNNER_TEMP/onboarding" "$RUNNER_TEMP/onboarding.png"; then exit 0; fi
  sleep 3
done
echo 'Controller did not reach relay setup' >&2
exit 1
