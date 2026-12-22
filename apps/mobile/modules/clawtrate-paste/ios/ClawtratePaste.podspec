# Images pasted into the iPhone composer (src/host/pickers.ts).
# Autolinked from apps/mobile/modules.
Pod::Spec.new do |s|
  s.name           = 'ClawtratePaste'
  s.version        = '0.1.0'
  s.summary        = 'Paste and Command+V of images into the composer.'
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
