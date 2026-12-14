// swift-tools-version:6.0
// The Adspherio iOS SDK (plan 15 S1). No third-party dependencies. iOS 15 is the lowest target
// the current Xcode can build for (C10).
import PackageDescription

let package = Package(
    name: "Adspherio",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "Adspherio", targets: ["Adspherio"]),
    ],
    targets: [
        .target(
            name: "Adspherio",
            path: "Sources/Adspherio",
            resources: [.copy("Resources/PrivacyInfo.xcprivacy")]
        ),
        .testTarget(
            name: "AdspherioTests",
            dependencies: ["Adspherio"],
            path: "Tests/AdspherioTests"
        ),
    ],
    swiftLanguageModes: [.v6]
)
