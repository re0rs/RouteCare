#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
: "${BUILD_TOOLS:?}" "${ANDROID_JAR:?}" "${ECJ_JAR:?}" "${KEYSTORE:?}"
out=$(mktemp -d)
mkdir -p "$out/classes" "$out/dex" ../../web/downloads
java -jar "$ECJ_JAR" -1.8 -proc:none -bootclasspath "$ANDROID_JAR:$BUILD_TOOLS/core-lambda-stubs.jar" -d "$out/classes" src/cn/routecare/app/*.java
(cd "$out/classes" && zip -qr "$out/classes.jar" .)
"$BUILD_TOOLS/d8" --lib "$ANDROID_JAR" --min-api 26 --output "$out/dex" "$out/classes.jar"
"$BUILD_TOOLS/aapt2" link -I "$ANDROID_JAR" --manifest AndroidManifest.xml -o "$out/base.apk"
(cd "$out/dex" && zip -q "$out/base.apk" classes.dex)
"$BUILD_TOOLS/zipalign" -f 4 "$out/base.apk" "$out/aligned.apk"
"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KS_PASS --out ../../web/downloads/RouteCare.apk "$out/aligned.apk"
"$BUILD_TOOLS/apksigner" verify ../../web/downloads/RouteCare.apk
