#!/bin/bash
# Build the relay for Android into ../android/libs. Gradle runs this before it builds the plugin.
#
# Needs: Go (the version in go.mod is downloaded if the installed one is older), the Android SDK
# and an NDK (sdkmanager "ndk;29.0.14206865"), and unzip.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

command -v go >/dev/null || { echo "Error: Go is needed to build the video relay, see https://go.dev/dl/" >&2; exit 1; }
# exactly the version go.mod names. gomobile builds in a temporary module that would otherwise ask
# for a toolchain that does not exist
GOTOOLCHAIN="go$(sed -n 's/^go //p' go.mod)"
export GOTOOLCHAIN

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
if [ -z "${ANDROID_NDK_HOME:-}" ]; then
    ANDROID_NDK_HOME="$(find "$ANDROID_HOME/ndk" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort -V | tail -1)"
fi
[ -d "${ANDROID_NDK_HOME:-}" ] || { echo "Error: no Android NDK. Install one with: sdkmanager \"ndk;29.0.14206865\"" >&2; exit 1; }
export ANDROID_NDK_HOME

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# gomobile and gobind, at the versions go.mod pins
GOBIN="$work/bin" go install golang.org/x/mobile/cmd/gomobile golang.org/x/mobile/cmd/gobind

# 32 and 64 bit ARM: phones and tablets. The pages are 16 KB aligned, as Android 15 and later want
PATH="$work/bin:$PATH" gomobile bind -target=android/arm64,android/arm -androidapi 26 \
    -javapkg=io.cloudtak.videorelay \
    -ldflags='-s -w -extldflags=-Wl,-z,max-page-size=16384' \
    -o "$work/relay.aar" .

# A library project cannot depend on an .aar file, so its parts are used instead
unzip -q "$work/relay.aar" classes.jar 'jni/*' -d "$work/aar"
libs=../android/libs
rm -rf "$libs"
mkdir -p "$libs"
mv "$work/aar/classes.jar" "$libs/relay.jar"
mv "$work/aar/jni" "$libs/jni"
