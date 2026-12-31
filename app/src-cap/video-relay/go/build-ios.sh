#!/bin/bash
# Build the relay for iOS into ../ios/Relay.xcframework. Run it before Xcode resolves the packages:
# unlike Gradle on Android, Xcode does not run it by itself.
#
# Needs: a Mac with Xcode, and Go (the version in go.mod is downloaded if the installed one is older).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

command -v go >/dev/null || { echo "Error: Go is needed to build the video relay, see https://go.dev/dl/" >&2; exit 1; }
[ "$(uname)" = Darwin ] || { echo "Error: the iOS relay can only be built on a Mac" >&2; exit 1; }
# exactly the version go.mod names, see build-android.sh
GOTOOLCHAIN="go$(sed -n 's/^go //p' go.mod)"
export GOTOOLCHAIN

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# gomobile and gobind, at the versions go.mod pins
GOBIN="$work/bin" go install golang.org/x/mobile/cmd/gomobile golang.org/x/mobile/cmd/gobind

# devices and simulators, for the iOS version the Swift packages target
PATH="$work/bin:$PATH" gomobile bind -target=ios -iosversion=16.0 -ldflags='-s -w' \
    -o "$work/Relay.xcframework" .

mkdir -p ../ios
rm -rf ../ios/Relay.xcframework
mv "$work/Relay.xcframework" ../ios/Relay.xcframework
