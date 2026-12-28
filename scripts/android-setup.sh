#!/usr/bin/env bash
# Install the Linux x86-64 Android toolchain and a local preview signing key.
set -euo pipefail

[[ $(uname -s)-$(uname -m) == Linux-x86_64 ]] || {
    echo 'The Android setup requires Linux x86-64.' >&2
    exit 1
}

data=${XDG_DATA_HOME:-$HOME/.local/share}
toolchain=$data/android-toolchain
signing=${XDG_CONFIG_HOME:-$HOME/.config}/rook/android
export JAVA_HOME=$toolchain/jdk-21
export ANDROID_HOME=$data/android-sdk
export GRADLE_USER_HOME=$toolchain/gradle
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
sdk_tools=$ANDROID_HOME/cmdline-tools/20.0
sdkmanager=$sdk_tools/bin/sdkmanager
props=$signing/preview-signing.properties

umask 077
mkdir -p "$toolchain" "$ANDROID_HOME" "$signing"
exec 9>>"$toolchain/setup.lock"
flock 9
scratch=$(mktemp -d "$toolchain/setup.XXXXXX")
trap 'rm -r "$scratch"' EXIT

download() {
    local url=$1 checksum=$2 archive=$3
    curl --fail --silent --show-error --location --retry 3 --proto '=https' \
        -A 'OpenAI File Downloader, XaiImageApiFetch/1.0' -o "$archive" "$url"
    printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check --status
}

if [[ ! -f "$JAVA_HOME/.rook-installed" ]]; then
    download 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz' \
        bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e "$scratch/jdk.tar.gz"
    mkdir -p "$JAVA_HOME"
    tar -xzf "$scratch/jdk.tar.gz" --strip-components=1 -C "$JAVA_HOME"
    "$JAVA_HOME/bin/java" -version
    touch "$JAVA_HOME/.rook-installed"
fi

if [[ ! -x "$sdkmanager" ]]; then
    download 'https://dl.google.com/android/repository/commandlinetools-linux-14742923_latest.zip' \
        04453066b540409d975c676d781da1477479dde3761310f1a7eb92a1dfb15af7 "$scratch/cmdline.zip"
    unzip -q "$scratch/cmdline.zip" -d "$scratch"
    mkdir -p "$sdk_tools"
    cp -a "$scratch/cmdline-tools/." "$sdk_tools/"
fi

packages=('platform-tools' 'platforms;android-36' 'build-tools;35.0.0'
    'emulator' 'system-images;android-36;google_apis;x86_64')
missing=()
for package in "${packages[@]}"; do
    [[ -f "$ANDROID_HOME/${package//;/\/}/package.xml" ]] || missing+=("$package")
done
if (( ${#missing[@]} )); then
    # yes receives SIGPIPE after sdkmanager consumes the last answer.
    set +o pipefail
    yes | "$sdkmanager" --sdk_root="$ANDROID_HOME" --licenses
    set -o pipefail
    test -s "$ANDROID_HOME/licenses/android-sdk-license"
    "$sdkmanager" --sdk_root="$ANDROID_HOME" --install "${missing[@]}"
    for package in "${missing[@]}"; do
        test -f "$ANDROID_HOME/${package//;/\/}/package.xml"
    done
fi

if [[ ! -e "$props" && ! -e "$signing/preview.keystore" ]]; then
    ROOK_PREVIEW_PASSWORD=$(openssl rand -hex 32)
    export ROOK_PREVIEW_PASSWORD
    "$JAVA_HOME/bin/keytool" -genkeypair -storetype PKCS12 -keyalg RSA -keysize 3072 \
        -validity 3650 -dname 'CN=Rook Preview' -alias rook-preview \
        -keystore "$scratch/preview.keystore" -storepass:env ROOK_PREVIEW_PASSWORD
    printf 'storeFile=preview.keystore\nstorePassword=%s\nkeyAlias=rook-preview\nkeyPassword=%s\n' \
        "$ROOK_PREVIEW_PASSWORD" "$ROOK_PREVIEW_PASSWORD" > "$scratch/preview-signing.properties"
    install -m 600 "$scratch/preview.keystore" "$signing/preview.keystore"
    install -m 600 "$scratch/preview-signing.properties" "$props"
    unset ROOK_PREVIEW_PASSWORD
fi
test -s "$props"
test -s "$signing/preview.keystore"

{
    printf 'export JAVA_HOME=%q\nANDROID_HOME=%q\nGRADLE_USER_HOME=%q\nROOK_ANDROID_KEYSTORE_PROPS=%q\n' \
        "$JAVA_HOME" "$ANDROID_HOME" "$GRADLE_USER_HOME" "$props"
    printf 'export ANDROID_HOME GRADLE_USER_HOME ROOK_ANDROID_KEYSTORE_PROPS\n'
    printf 'export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"\n'
} > "$scratch/env.sh"
install -m 600 "$scratch/env.sh" "$toolchain/env.sh"
printf 'Android toolchain ready. Run: source %q\n' "$toolchain/env.sh"
