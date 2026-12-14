# The Adspherio iOS SDK for CocoaPods (plan 15 D6). It lives in the mirror repo
# (github.com/adspherio/adspherio-ios), where Package.swift and this file sit at the root:
#   pod 'Adspherio', :git => 'https://github.com/adspherio/adspherio-ios.git', :tag => '1.0.0'
Pod::Spec.new do |s|
  s.name             = 'Adspherio'
  s.version          = '1.0.0'
  s.summary          = 'Banner, interstitial, native and video ads from Adspherio, the Indian ad network.'
  s.description      = <<-DESC
    Native ads for iOS apps: banners, interstitials (image and video), native ads laid out by the
    app, and inline video. No advertising identifier (IDFA), no IDFV, no tracking prompt, no
    WebView and no third-party code.
  DESC
  s.homepage         = 'https://adspherio.com'
  s.license          = { :type => 'Proprietary', :text => 'Copyright Adspherio. All rights reserved.' }
  s.author           = { 'Adspherio' => 'support@adspherio.com' }
  s.source           = { :git => 'https://github.com/adspherio/adspherio-ios.git', :tag => s.version.to_s }

  s.ios.deployment_target = '15.0'
  s.swift_versions   = ['6.0']
  s.source_files     = 'Sources/Adspherio/**/*.swift'
  s.resource_bundles = { 'Adspherio' => ['Sources/Adspherio/Resources/PrivacyInfo.xcprivacy'] }
  s.frameworks       = 'UIKit', 'AVFoundation', 'CoreLocation', 'CryptoKit', 'Network', 'SafariServices', 'SwiftUI'
end
