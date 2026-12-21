#!/usr/bin/env bash
set -euo pipefail
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
project="$repo/client/src-tauri/gen/apple"
sources="$project/Sources/YunshuHost"
mkdir -p "$sources" "$project/YunshuCoreHeaders" "$project/YunshuBroadcast"
cp "$repo/ios/Broadcast/SampleHandler.swift" "$project/YunshuBroadcast/"
cp "$repo/ios/Shared/"*.swift "$repo/client/src-tauri/ios/ForegroundShare.swift" \
  "$repo/client/src-tauri/ios/SessionDisplay.swift" \
  "$repo/client/src-tauri/ios/QrScanner.swift" "$sources/"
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
require 'json'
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
frameworks = %w[ReplayKit VideoToolbox CoreMedia CoreVideo ImageIO AudioToolbox UserNotifications]
app_frameworks = frameworks + %w[AVFoundation PhotosUI Vision CoreImage]
app_frameworks.each do |framework|
  dep = { 'sdk' => "#{framework}.framework" }
  deps << dep unless deps.include?(dep)
end
# Build the upload extension against the small mobile core. Keep Tauri, account
# storage and UIKit app lifecycle code exclusively in the containing app.
group = 'group.app.airhand.client'
target['entitlements'] ||= { 'path' => 'Yunshu.entitlements' }
target['entitlements']['properties'] ||= {}
target['entitlements']['properties']['com.apple.security.application-groups'] = [group]
version = JSON.parse(File.read(File.expand_path('../../tauri.conf.json', File.dirname(path)))).fetch('version').split('-').first
name = 'YunshuBroadcast'
extension = { 'target' => name, 'embed' => true }
deps << extension unless deps.include?(extension)
spec.fetch('targets')[name] = {
  'type' => 'app-extension', 'platform' => 'iOS', 'deploymentTarget' => '17.4',
  'sources' => ['YunshuBroadcast', { 'path' => 'Sources/YunshuHost', 'excludes' => ['ForegroundShare.swift', 'SessionDisplay.swift', 'QrScanner.swift'] }],
  'dependencies' => frameworks.map { |framework| { 'sdk' => "#{framework}.framework" } },
  'preBuildScripts' => [{
    'name' => 'Build broadcast core', 'basedOnDependencyAnalysis' => false,
    'script' => '"$PROJECT_DIR/../../../../ios/scripts/build-rust.sh" "$PLATFORM_NAME" release'
  }],
  'settings' => { 'base' => {
    'PRODUCT_BUNDLE_IDENTIFIER' => 'app.airhand.client.broadcast', 'TARGETED_DEVICE_FAMILY' => '1,2',
    'SWIFT_VERSION' => '5.0', 'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => '$(inherited) YUNSHU_BROADCAST',
    'SWIFT_INCLUDE_PATHS' => '$(PROJECT_DIR)/YunshuCoreHeaders',
    'LIBRARY_SEARCH_PATHS' => '$(PROJECT_DIR)/../../../../ios/build/rust/$(PLATFORM_NAME)',
    'OTHER_LDFLAGS' => '-lairhand_ios', 'SKIP_INSTALL' => 'YES',
    'APPLICATION_EXTENSION_API_ONLY' => 'YES', 'ENABLE_USER_SCRIPT_SANDBOXING' => 'NO',
    'MARKETING_VERSION' => version, 'CURRENT_PROJECT_VERSION' => version
  } },
  'entitlements' => { 'path' => 'YunshuBroadcast/Broadcast.entitlements', 'properties' => {
    'com.apple.security.application-groups' => [group]
  } },
  'info' => { 'path' => 'YunshuBroadcast/Info.plist', 'properties' => {
    'CFBundleDisplayName' => '云枢', 'AirhandAppGroup' => group,
    'CFBundleShortVersionString' => '$(MARKETING_VERSION)', 'CFBundleVersion' => '$(CURRENT_PROJECT_VERSION)',
    'NSExtension' => {
      'NSExtensionPointIdentifier' => 'com.apple.broadcast-services-upload',
      'NSExtensionPrincipalClass' => '$(PRODUCT_MODULE_NAME).SampleHandler',
      'RPBroadcastProcessMode' => 'RPBroadcastProcessModeSampleBuffer'
    }
  } }
}
File.write(path, YAML.dump(spec))
RUBY
(cd "$project" && xcodegen generate --no-env --spec project.yml)
