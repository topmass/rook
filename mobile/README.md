# Rook companion builds

Run the Android setup on Linux x86-64. Source the environment file before each build session.

```sh
scripts/android-setup.sh
source "${XDG_DATA_HOME:-$HOME/.local/share}/android-toolchain/env.sh"
pnpm --dir mobile install --frozen-lockfile
pnpm --dir mobile run sync
scripts/capped mobile/android/gradlew -p mobile/android --no-daemon assembleDebug
```

The preview command verifies the signer, manifest, and packaged web files before it stages the APK.
The privacy check requires a local `rook/private-names.txt` under `XDG_CONFIG_HOME` or `~/.config`.
List one private name or host per line. Set `ROOK_PRIVATE_NAMES` to use another file.

```sh
pnpm --dir mobile run preview
```

The APK lands in `~/dropzone/rook-apk` with the local commit's short SHA in its name.

## LAN certificates

For a LAN host with a private CA, append `#ca=https://your-device.example.ts.net` to its HTTPS origin.
Rook reads the CA from that verified Tailscale host without a session cookie.
The bridge also accepts a PEM certificate and the desktop's SHA-256 fingerprint through `hosts.add(url, { pem, fingerprint })`.

## iOS media

The shared web bundle and Capacitor dependencies are ready for an iOS shell.
The iOS shell needs a `WKURLSchemeHandler` backed by `RookCore` for the full-clip speech route.
