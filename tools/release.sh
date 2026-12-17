#!/bin/sh
# Make the admin preview live for everyone: tools/release.sh
set -e
cd "$(dirname "$0")/.."
[ -f next/version.json ] || { echo "no preview to release"; exit 1; }
V=$(sed -n 's/.*"version": "\(.*\)".*/\1/p' next/version.json)
grep -q "^const APP_VERSION = \"$V\";$" index.html || { echo "index.html isn't at $V; run tools/preview.sh $V first"; exit 1; }
N=$(sed -n 's/^const VERSION = "v\([0-9]*\)";$/\1/p' sw.js)
sed -i '' "s/^const VERSION = \"v$N\";$/const VERSION = \"v$((N + 1))\";/" sw.js
git rm -rq next
git add index.html sw.js
git commit -q -m "Release $V to everyone"
git push -q
echo "Released $V to everyone."
