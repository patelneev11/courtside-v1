Pod::Spec.new do |s|
  s.name = 'CourtsideGoogleAuth'
  s.version = '0.1.0'
  s.summary = 'Google sign-in in the system authentication session'
  s.author = 'Courtside'
  s.homepage = 'https://github.com/patelneev11/courtside-v1'
  s.license = 'UNLICENSED'
  s.platforms = { :ios => '15.1' }
  s.source = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
