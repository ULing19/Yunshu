#!/usr/bin/env bash
set -euo pipefail
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
project="$repo/client/src-tauri/gen/apple"
sources="$project/Sources/YunshuHost"
mkdir -p "$sources" "$project/YunshuCoreHeaders"
cp "$repo/ios/Shared/"*.swift "$repo/client/src-tauri/ios/ForegroundShare.swift" \
  "$repo/client/src-tauri/ios/SessionDisplay.swift" "$sources/"
cp "$repo/ios/native/include/airhand.h" "$project/YunshuCoreHeaders/"
# The existing Swift C ABI is part of Tauri's Rust archive in this target.
cat > "$project/YunshuCoreHeaders/module.modulemap" <<'MODULE'
module AirhandCore {
    header "airhand.h"
    export *
}
MODULE
ruby - "$project/project.yml" <<'RUBY'
require 'yaml'
path = ARGV.fetch(0)
spec = YAML.load_file(path)
apps = spec.fetch('targets').values.select { |target| target['type'] == 'application' && target['platform'] == 'iOS' }
abort 'Expected one Tauri iOS application' unless apps.size == 1
target = apps.first
abort 'Tauri project is missing its Sources directory' unless target.fetch('sources').any? { |s| (s.is_a?(Hash) ? s['path'] : s) == 'Sources' }
base = target.fetch('settings').fetch('base')
base['SWIFT_INCLUDE_PATHS'] = [base.fetch('SWIFT_INCLUDE_PATHS', '$(inherited)'), '$(PROJECT_DIR)/YunshuCoreHeaders'].flatten.uniq
base['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] = [base.fetch('SWIFT_ACTIVE_COMPILATION_CONDITIONS', '$(inherited)'), 'YUNSHU_FOREGROUND'].flatten.uniq
deps = target.fetch('dependencies')
%w[ReplayKit VideoToolbox CoreMedia CoreVideo ImageIO AudioToolbox UserNotifications].each do |framework|
  dep = { 'sdk' => "#{framework}.framework" }
  deps << dep unless deps.include?(dep)
end
File.write(path, YAML.dump(spec))
RUBY
(cd "$project" && xcodegen generate --no-env --spec project.yml)
