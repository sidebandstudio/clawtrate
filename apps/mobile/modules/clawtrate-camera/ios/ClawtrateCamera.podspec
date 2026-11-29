# Whether the device has a camera, before "+" → Camera opens it (src/host/pickers.ts).
# Autolinked from apps/mobile/modules.
Pod::Spec.new do |s|
  s.name           = 'ClawtrateCamera'
  s.version        = '0.1.0'
  s.summary        = 'Whether the system camera picker has a camera to open.'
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
