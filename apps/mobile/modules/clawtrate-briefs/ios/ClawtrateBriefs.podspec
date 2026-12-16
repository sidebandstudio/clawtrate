# This install's key for its notifications' briefs (docs/design/push.md, option B).
# Autolinked from apps/mobile/modules. JavaScript calls it only in a build made with EXPO_PUBLIC_CLAWTRATE_BRIEFS.
Pod::Spec.new do |s|
  s.name           = 'ClawtrateBriefs'
  s.version        = '0.1.0'
  s.summary        = 'The key notifications are sealed to, kept in the keychain the extension reads.'
  s.license        = 'MIT'
  s.author         = 'Clawtrate contributors'
  s.homepage       = 'https://clawtrate.dev'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
