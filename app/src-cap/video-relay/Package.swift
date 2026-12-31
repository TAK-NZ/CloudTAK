// swift-tools-version: 5.9
import PackageDescription

// Relay.xcframework is the Go relay, built by go/build-ios.sh. It has to exist before Xcode
// resolves the packages.
let package = Package(
    name: "CloudtakVideoRelay",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "CloudtakVideoRelay",
            targets: ["VideoRelayPlugin"])
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "../../../ios/App/CapApp-SPM/symlinks/capacitor-ios")
    ],
    targets: [
        .binaryTarget(
            name: "Relay",
            path: "ios/Relay.xcframework"),
        .target(
            name: "VideoRelayPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios"),
                "Relay"
            ],
            path: "ios/Sources/VideoRelayPlugin",
            // the Go runtime resolves names with the system resolver
            linkerSettings: [.linkedLibrary("resolv")])
    ]
)
