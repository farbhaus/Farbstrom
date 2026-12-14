#!/usr/bin/env bash
# Print one release's notes from CHANGELOG.md: the body of its `## vX.Y.Z`
# section, up to the next `## ` heading, without the heading itself.
#
#   scripts/release-notes.sh v1.2.3      (a bare 1.2.3 works too)
#
# Exits 1 when the section is missing or empty. The release workflow runs this
# twice: before publishing, to refuse a tag nobody wrote notes for, and after,
# to fill in the GitHub Release.

set -euo pipefail

cd "$(dirname "$0")/.."

[ $# -eq 1 ] || { echo "usage: $0 <vX.Y.Z>" >&2; exit 2; }
tag="v${1#v}"

notes=$(awk -v tag="$tag" '
    $1 == "##" { if (found) exit; found = ($2 == tag); next }
    found
' CHANGELOG.md)

# Trim leading and trailing blank lines.
notes=$(printf '%s\n' "$notes" | sed -e '/./,$!d' | sed -e ':a' -e '/^\n*$/{$d;N;ba' -e '}')

if [ -z "$notes" ]; then
    echo "error: CHANGELOG.md has no notes for $tag — add a '## $tag' section, commit it, and re-tag." >&2
    exit 1
fi
printf '%s\n' "$notes"
