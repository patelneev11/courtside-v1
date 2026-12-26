Pod::Spec.new do |s|
  s.name = 'CourtsideClipPlayer'
  s.version = '0.1.0'
  s.summary = 'Courtside private clip playback'
  s.license = { :type => 'UNLICENSED' }
  s.author = 'Courtside'
  s.homepage = 'https://github.com/patelneev11/courtside-v1'
  s.source = { :git => 'https://github.com/patelneev11/courtside-v1.git' }
  s.platforms = { :ios => '15.1' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.source_files = '**/*.swift'
  s.dependency 'ExpoModulesCore'
end
