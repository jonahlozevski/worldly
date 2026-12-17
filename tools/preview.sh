#!/bin/sh
# Publish the current index.html as an admin-only preview: tools/preview.sh 1.1.0
# Only next/ is committed; the live index.html stays as it is for everyone else.
set -e
cd "$(dirname "$0")/.."
V="$1"
echo "$V" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "usage: tools/preview.sh X.Y.Z"; exit 1; }
LIVE=$(git show HEAD:index.html | sed -n 's/^const APP_VERSION = "\(.*\)";$/\1/p')
[ "$V" != "$LIVE" ] || { echo "$V is already live; pick a higher version"; exit 1; }
sed -i '' "s/^const APP_VERSION = \".*\";$/const APP_VERSION = \"$V\";/" index.html
mkdir -p next
# the preview lives one folder down: <base href="../"> makes every relative path point at the shared files
sed 's|^<meta charset="utf-8">$|<meta charset="utf-8">\
<base href="../">|' index.html > next/index.html
grep -q '<base href="../">' next/index.html || { echo "couldn't add the base tag"; exit 1; }
printf '{"version": "%s"}\n' "$V" > next/version.json
git add next
git commit -q -m "Preview $V (admin only)" -- next
git push -q
echo "Preview $V is up for the admin account. Live stays at $LIVE."
