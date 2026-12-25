#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 || $(uname -s) != Darwin ]]; then
  echo "Run on macOS: bash scripts/sign-macos-release.sh <bundle-directory> <app-entitlements.plist>" >&2
  exit 1
fi

bundle_dir=$1
app_entitlements=$2
: "${APPLE_SIGNING_IDENTITY:?Set the Developer ID Application identity}"
: "${APPLE_CERTIFICATE:?Set the base64-encoded Developer ID Application .p12}"
: "${APPLE_CERTIFICATE_PASSWORD:?Set the .p12 export password}"
: "${APPLE_API_KEY:?Set the App Store Connect Key ID}"
: "${APPLE_API_ISSUER:?Set the App Store Connect Issuer ID}"
: "${APPLE_API_PRIVATE_KEY:?Set the contents of the App Store Connect .p8}"

work_dir=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/lumiverse-macos-sign.XXXXXX")
keychain="$work_dir/signing.keychain-db"
trap 'security delete-keychain "$keychain" >/dev/null 2>&1 || true; rm -rf -- "$work_dir"' EXIT

shopt -s nullglob
apps=("$bundle_dir"/macos/*.app)
if (( ${#apps[@]} == 0 )); then
  # The verified Intel handoff contains the app inside the updater archive.
  tar -xzf "$bundle_dir/macos/Lumiverse.app.tar.gz" -C "$work_dir"
  apps=("$work_dir"/*.app)
fi
if (( ${#apps[@]} != 1 )) || [[ ! -d "${apps[0]}" || -L "${apps[0]}" ]]; then
  echo "Expected one macOS application bundle in $bundle_dir" >&2
  exit 1
fi

app_name=${apps[0]##*/}
image_dir="$work_dir/installer"
app="$image_dir/$app_name"
server="$app/Contents/MacOS/lumiverse-server"
mkdir "$image_dir"
ditto "${apps[0]}" "$app"
if [[ ! -x "$server" || -L "$server" ]]; then
  echo "The macOS app must contain the bundled Lumiverse server executable." >&2
  exit 1
fi

certificate="$work_dir/signing.p12"
notary_key="$work_dir/AuthKey.p8"
(
  umask 077
  printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$certificate"
  printf '%s\n' "$APPLE_API_PRIVATE_KEY" > "$notary_key"
)
keychain_password=$(openssl rand -hex 24)
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$certificate" -f pkcs12 -t cert -k "$keychain" \
  -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain"
keychain_search=("$keychain")
while IFS='"' read -r _ existing_keychain _; do
  if [[ -n "$existing_keychain" && "$existing_keychain" != "$keychain" ]]; then
    keychain_search+=("$existing_keychain")
  fi
done < <(security list-keychains -d user)
security list-keychains -d user -s "${keychain_search[@]}"

identity_hash=$(security find-identity -v -p codesigning "$keychain" |
  awk -F '"' -v identity="$APPLE_SIGNING_IDENTITY" '$2 == identity { sub(/[[:space:]]+$/, "", $1); sub(/^.*[[:space:]]/, "", $1); print $1 }')
if [[ "$APPLE_SIGNING_IDENTITY" != 'Developer ID Application: '* || ! "$identity_hash" =~ ^[[:xdigit:]]{40}$ ]]; then
  echo "The .p12 must contain the configured Developer ID Application certificate and private key." >&2
  exit 1
fi

sign_options=(--force --sign "$identity_hash" --keychain "$keychain" --timestamp)
codesign "${sign_options[@]}" --options runtime "$server"
codesign "${sign_options[@]}" --options runtime --entitlements "$app_entitlements" "$app"
codesign --verify --deep --strict --verbose=2 "$app"

env -i PATH=/usr/bin:/bin TMPDIR="$work_dir" "$server" --check \
  --config-dir "$work_dir/check/config" --cache-dir "$work_dir/check/cache" --data-dir "$work_dir/check/data"

notary_auth=(--key "$notary_key" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER")
notarytool=$(xcrun --find notarytool)

run_notarytool() {
  local timeout_ms=$1
  shift
  bun --no-env-file -e '
    const [timeoutMs, ...command] = process.argv.slice(1);
    const result = Bun.spawnSync(command, {
      timeout: Number(timeoutMs), killSignal: "SIGKILL", stdout: "inherit", stderr: "inherit",
    });
    if (result.signalCode === "SIGKILL") {
      console.error(`notarytool ${command[1]} stopped after ${Number(timeoutMs) / 1000} seconds.`);
      process.exit(124);
    }
    process.exit(result.exitCode ?? 1);
  ' -- "$timeout_ms" "$notarytool" "$@" "${notary_auth[@]}"
}

notarize() {
  local submission=$1 result="$work_dir/notary-result.plist" id upload_exit
  local filename=${submission##*/}
  # notarytool's own timeout covers polling only. Bound the upload separately.
  echo "Uploading $filename to Apple for notarization."
  run_notarytool 300000 submit "$submission" --output-format plist > "$result" || {
    upload_exit=$?
    if [[ "$upload_exit" != 124 ]]; then
      return "$upload_exit"
    fi
    echo "Retrying the $filename upload without S3 Transfer Acceleration."
    run_notarytool 300000 submit "$submission" --no-s3-acceleration --output-format plist > "$result" || return
  }
  id=$(/usr/libexec/PlistBuddy -c 'Print :id' "$result")
  echo "Waiting for Apple to notarize $filename (submission $id)."

  # Retry timed-out status requests against the same submission within one polling budget.
  local deadline=$((SECONDS + 1200)) wait_errors="$work_dir/notary-wait.log"
  local attempt remaining wait_exit status=""
  for attempt in 1 2 3; do
    remaining=$((deadline - SECONDS))
    (( remaining > 0 )) || break
    wait_exit=0
    run_notarytool "$(((remaining + 60) * 1000))" wait "$id" --timeout "${remaining}s" --output-format plist \
      > "$result" 2> "$wait_errors" || wait_exit=$?
    cat "$wait_errors" >&2
    if (( wait_exit == 0 )); then
      status=$(/usr/libexec/PlistBuddy -c 'Print :status' "$result") || return
      break
    fi
    if (( attempt == 3 || SECONDS + 5 >= deadline )) || ! grep -Fq 'NSURLErrorDomain Code=-1001' "$wait_errors"; then
      break
    fi
    echo "Retrying the $filename notarization status check (submission $id)."
    sleep 5
  done
  if [[ -z "$status" ]]; then
    echo "Could not confirm notarization for $filename (submission $id)." >&2
    return 1
  fi
  if [[ "$status" != Accepted ]]; then
    run_notarytool 60000 log "$id" >&2 || true
    echo "Apple notarization failed for $filename (submission $id): $status." >&2
    return 1
  fi
  echo "Apple accepted $filename (submission $id)."
}

ditto -c -k --keepParent "$app" "$work_dir/Lumiverse.zip"
notarize "$work_dir/Lumiverse.zip"
xcrun stapler staple "$app"
xcrun stapler validate "$app"

# The updater gets the stapled app. The installer gets its own ticket.
COPYFILE_DISABLE=1 tar -czf "$work_dir/Lumiverse.app.tar.gz" -C "$image_dir" "$app_name"
ln -s /Applications "$image_dir/Applications"
hdiutil create -quiet -ov -format UDZO -volname "Lumiverse Desktop" -srcfolder "$image_dir" "$work_dir/Lumiverse.dmg"
codesign "${sign_options[@]}" "$work_dir/Lumiverse.dmg"
notarize "$work_dir/Lumiverse.dmg"
xcrun stapler staple "$work_dir/Lumiverse.dmg"
xcrun stapler validate "$work_dir/Lumiverse.dmg"

mkdir -p "$bundle_dir/dmg"
mv -f "$work_dir/Lumiverse.app.tar.gz" "$bundle_dir/macos/"
mv -f "$work_dir/Lumiverse.dmg" "$bundle_dir/dmg/"
