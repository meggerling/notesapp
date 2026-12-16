#!/usr/bin/env bash
# Build the iOS app and upload it to App Store Connect, where it shows up in TestFlight.
#
#   npm run testflight
#
# Signing and upload use the Apple ID signed in to Xcode (Settings → Accounts).
# To upload without Xcode's account (e.g. from CI), set an App Store Connect API key:
#   ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH (path to the AuthKey_XXXX.p8 file).
set -euo pipefail
cd "$(dirname "$0")/.."   # apps/web

# Every upload needs a new, higher build number; the date and time always are.
BUILD="$(date +%y%m%d.%H%M)"
ARCHIVE="$HOME/Library/Developer/Xcode/Archives/$(date +%F)/Quill Notes $BUILD.xcarchive"
EXPORT_DIR="$(mktemp -d)"

AUTH=(-allowProvisioningUpdates)
if [[ -n "${ASC_KEY_ID:-}" ]]; then
  AUTH+=(-authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID" -authenticationKeyPath "$ASC_KEY_PATH")
fi

echo "› Building the web app (bundled, pointing at .env.ios's server)"
unset CAP_LIVE_URL
npm run build:ios
npx cap sync ios

echo "› Archiving build $BUILD"
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination "generic/platform=iOS" -archivePath "$ARCHIVE" \
  CURRENT_PROJECT_VERSION="$BUILD" "${AUTH[@]}" -quiet archive

echo "› Uploading to App Store Connect"
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist ios/ExportOptions.plist \
  -exportPath "$EXPORT_DIR" "${AUTH[@]}"

echo
echo "✓ Uploaded build $BUILD. It appears in App Store Connect → TestFlight after processing (about 10–30 min)."
echo "  The archive is in Xcode's Organizer (Window → Organizer) if you need it."
