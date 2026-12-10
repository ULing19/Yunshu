#!/usr/bin/env bash
set -euo pipefail

# Exercise the same bundle and Launch Services entry point as a Finder double click.
working=$(mktemp -d "$RUNNER_TEMP/yunshu-launch.XXXXXX")
mkdir "$working/volume"
hdiutil attach -readonly -nobrowse -mountpoint "$working/volume" "$1" > /dev/null
trap 'hdiutil detach "$working/volume" > /dev/null || true' EXIT
app="$working/Airhand.app"
ditto "$working/volume/Airhand.app" "$app"
codesign --verify --deep --strict "$app"

cat > "$working/window.swift" <<'SWIFT'
import AppKit
import CoreGraphics
import Foundation

let identifier = "app.airhand.client"
let pidFile = URL(fileURLWithPath: CommandLine.arguments[1])
let mode = CommandLine.arguments[2]
let expectedPID = (try? String(contentsOf: pidFile, encoding: .utf8)).flatMap(Int32.init)
let until = Date().addingTimeInterval(40)
var hideRequested = false
while Date() < until {
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
    if let app = apps.first(where: { expectedPID == nil || $0.processIdentifier == expectedPID }),
       let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
        let visible = windows.contains { w in
            guard (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == app.processIdentifier,
                  (w[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
                  let bounds = w[kCGWindowBounds as String] as? [String: Any],
                  let width = bounds["Width"] as? NSNumber, let height = bounds["Height"] as? NSNumber else { return false }
            return width.doubleValue > 300 && height.doubleValue > 200
        }
        if mode == "hide" {
            // hide() reports whether the request was accepted, not whether the
            // app has completed the asynchronous hide transition. Keep polling
            // the real window state instead of treating a transient false as
            // a failed hide (which made the smoke test time out before reopen).
            if visible && !hideRequested {
                hideRequested = app.hide()
            }
            if app.isHidden || !visible { print("The cloud runner hid the console for the reopen check"); exit(0) }
        }
        if mode == "visible" && visible && !app.isHidden && app.activationPolicy == .regular {
            if expectedPID == nil { try String(app.processIdentifier).write(to: pidFile, atomically: true, encoding: .utf8) }
            if let window = windows.first(where: { w in
                (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == app.processIdentifier &&
                (w[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 &&
                (((w[kCGWindowBounds as String] as? [String: Any])?["Width"] as? NSNumber)?.doubleValue ?? 0) > 300
            }), let id = window[kCGWindowNumber as String] as? NSNumber {
                try id.stringValue.write(to: pidFile.deletingLastPathComponent().appendingPathComponent("window-id"), atomically: true, encoding: .utf8)
            }
            print("Launch Services displayed the Yunshu console for PID \(app.processIdentifier)")
            exit(0)
        }
    }
    Thread.sleep(forTimeInterval: 0.3)
}
fputs("Console window check failed in \(mode) mode\n", stderr)
exit(1)
SWIFT
swiftc "$working/window.swift" -o "$working/window"
verify_login() {
  if [[ "${EXPECT_LOGIN:-false}" != true ]]; then return 0; fi
  cat > "$working/login.swift" <<'SWIFT'
import Foundation
import Vision
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US", "zh-Hans"]
try VNImageRequestHandler(url: URL(fileURLWithPath: CommandLine.arguments[1])).perform([request])
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ").lowercased()
let heading = text.contains("sign in") || text.contains("登录")
let method = text.contains("password") || text.contains("sms") || text.contains("验证码") || text.contains("密码")
exit(heading && method ? 0 : 1)
SWIFT
  swiftc "$working/login.swift" -o "$working/login"
  id=$(cat "$working/window-id")
  for _ in {1..15}; do
    if screencapture -x -o -l "$id" "$working/login.png" && "$working/login" "$working/login.png"; then
      echo 'The shipped macOS app displayed the sign-in page and its authentication options.'
      return 0
    fi
    sleep 2
  done
  echo '::error::The shipped macOS app did not display the sign-in page.'
  return 1
}

open "$app"
"$working/window" "$working/pid" visible
pid=$(cat "$working/pid")
trap 'kill "$pid" 2>/dev/null || true; hdiutil detach "$working/volume" > /dev/null || true' EXIT
verify_login
"$working/window" "$working/pid" hide
open "$app"
"$working/window" "$working/pid" visible

verify_login
