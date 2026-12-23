# Takes away an alert React Native put up (src/join-requests.ts).
# Autolinked from apps/mobile/modules.
Pod::Spec.new do |s|
  s.name           = 'ClawtrateAlerts'
  s.version        = '0.1.0'
  s.summary        = 'Closes an alert that asks about something no longer waiting.'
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
