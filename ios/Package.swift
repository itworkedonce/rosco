// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "RoscoCore",
    /* CryptoKit (AppleSignIn) needs 10.15 when the checks run on macOS */
    platforms: [.macOS(.v10_15), .iOS(.v16)],
    products: [.library(name: "RoscoCore", targets: ["RoscoCore"])],
    targets: [
        .target(name: "RoscoCore", path: "Rosco/Core"),
        .executableTarget(name: "RoscoCoreChecks", dependencies: ["RoscoCore"], path: "Tests")
    ]
)
