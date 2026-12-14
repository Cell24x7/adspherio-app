#!/usr/bin/env bash
# Size budget of the SDK (plan 15 C9): what the SDK adds to an app's arm64 release binary must
# stay under 300 KB. Builds the package for generic iOS devices in Release (whole-module -O, the
# default for apps; code coverage off, which the package scheme would otherwise add), links the
# object into a dead-stripped dylib, strips its symbols, and counts the bytes of its code and data
# sections (__TEXT, __DATA_CONST, __DATA; zero-fill sections take no bytes and are not counted).
# Page padding and link-edit tables are not counted either, as they are shared with the app; the
# file size is printed for reference.
#   sdks/ios/scripts/size-check.sh [budget-in-bytes]
set -euo pipefail
cd "$(dirname "$0")/.."
budget="${1:-307200}"
derived="${DERIVED_DATA:-$(mktemp -d)}"

xcodebuild build -scheme Adspherio -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$derived" \
  CODE_SIGNING_ALLOWED=NO CLANG_COVERAGE_MAPPING=NO -quiet

object="$derived/Build/Products/Release-iphoneos/Adspherio.o"
if [ ! -f "$object" ]; then
  echo "Adspherio.o not found under $derived" >&2
  exit 1
fi
if xcrun size -m -arch arm64 "$object" | grep -q llvm_prf; then
  echo "The object has coverage instrumentation: the measurement would be wrong" >&2
  exit 1
fi
dylib="$derived/Adspherio-size.dylib"
xcrun -sdk iphoneos swiftc -target arm64-apple-ios15.0 -emit-library -o "$dylib" "$object" \
  -Xlinker -dead_strip -Xlinker -install_name -Xlinker @rpath/Adspherio.framework/Adspherio
xcrun strip -x "$dylib"
bytes="$(xcrun size -m -arch arm64 "$dylib" | awk '
  /^Segment/ { segment = $2 }
  /Section/ && $2 != "__bss:" && $2 != "__common:" \
    && (segment == "__TEXT:" || segment == "__DATA_CONST:" || segment == "__DATA:") { sum += $3 }
  END { print sum }')"
file_bytes="$(stat -f%z "$dylib")"
echo "Adspherio arm64 release: ${bytes} bytes of code and data (stripped dylib file ${file_bytes} bytes); budget ${budget} bytes"
if [ "$bytes" -gt "$budget" ]; then
  echo "Over the size budget" >&2
  exit 1
fi
