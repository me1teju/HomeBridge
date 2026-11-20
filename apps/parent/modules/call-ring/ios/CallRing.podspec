Pod::Spec.new do |s|
  s.name           = 'CallRing'
  s.version        = '1.0.0'
  s.summary        = 'HomeBridge ringing on iPhone (CallKit + PushKit)'
  s.description    = 'HomeBridge ringing on iPhone (CallKit + PushKit)'
  s.license        = 'UNLICENSED'
  s.author         = 'HomeBridge'
  s.homepage       = 'https://example.invalid/homebridge'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'CallKit', 'PushKit', 'AVFoundation'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,swift}"
end
