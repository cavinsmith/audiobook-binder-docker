#!/usr/bin/env bash
# bind.sh — Convert MP3 files to an M4B audiobook via audiobook-binder
#
# Usage:
#   ./bind.sh [OPTIONS] file1.mp3 file2.mp3 ...
#   ./bind.sh [OPTIONS] *.mp3
#
# Options:
#   -t TITLE        Book title              (default: "Audiobook")
#   -a AUTHOR       Author name
#   -y YEAR         Publication year
#   -d DESC         Description / comment
#   -g GENRE        Genre                   (default: "Audiobook")
#   -c IMAGE        Cover image file (jpg/png)
#   -C "ch1,ch2"    Comma-separated chapter titles  (overrides filename-based)
#   -b BITRATE      Audio bitrate           (default: 64k)
#   -o OUTPUT       Output filename         (default: <title>.m4b)
#   -s SERVER       Server URL              (default: http://localhost:3000)
#   -h              Show this help
#
# Examples:
#   ./bind.sh -t "Dune" -a "Frank Herbert" -c cover.jpg *.mp3
#   ./bind.sh -t "Foundation" -a "Asimov" -o foundation.m4b -s http://192.168.1.10:3000 *.mp3
#   ./bind.sh -C "Prologue,Chapter 1,Chapter 2" *.mp3

set -euo pipefail

SERVER="${AUDIOBOOK_SERVER:-http://localhost:3000}"
TITLE="Audiobook"
AUTHOR=""
YEAR=""
DESC=""
GENRE="Audiobook"
COVER=""
CHAPTERS=""
BITRATE="64k"
OUTPUT=""

usage() {
  sed -n '2,/^$/p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}

while getopts ":t:a:y:d:g:c:C:b:o:s:h" opt; do
  case $opt in
    t) TITLE="$OPTARG" ;;
    a) AUTHOR="$OPTARG" ;;
    y) YEAR="$OPTARG" ;;
    d) DESC="$OPTARG" ;;
    g) GENRE="$OPTARG" ;;
    c) COVER="$OPTARG" ;;
    C) CHAPTERS="$OPTARG" ;;
    b) BITRATE="$OPTARG" ;;
    o) OUTPUT="$OPTARG" ;;
    s) SERVER="$OPTARG" ;;
    h) usage ;;
    :) echo "Option -$OPTARG requires an argument." >&2; exit 1 ;;
    \?) echo "Unknown option: -$OPTARG" >&2; exit 1 ;;
  esac
done

shift $((OPTIND - 1))

if [[ $# -eq 0 ]]; then
  echo "Error: no MP3 files specified." >&2
  echo "Usage: $0 [OPTIONS] file1.mp3 file2.mp3 ..." >&2
  exit 1
fi

# Default output filename derived from title
if [[ -z "$OUTPUT" ]]; then
  OUTPUT="${TITLE// /_}.m4b"
fi

echo "==> Server  : $SERVER"
echo "==> Title   : $TITLE"
[[ -n "$AUTHOR" ]]   && echo "==> Author  : $AUTHOR"
[[ -n "$YEAR" ]]     && echo "==> Year    : $YEAR"
[[ -n "$COVER" ]]    && echo "==> Cover   : $COVER"
echo "==> Tracks  : $# file(s)"
echo "==> Output  : $OUTPUT"
echo

# Build curl arguments
CURL_ARGS=(
  --silent --show-error
  --output "$OUTPUT"
  -F "title=$TITLE"
  -F "genre=$GENRE"
  -F "bitrate=$BITRATE"
)

[[ -n "$AUTHOR" ]]   && CURL_ARGS+=(-F "author=$AUTHOR")
[[ -n "$YEAR" ]]     && CURL_ARGS+=(-F "year=$YEAR")
[[ -n "$DESC" ]]     && CURL_ARGS+=(-F "description=$DESC")
[[ -n "$CHAPTERS" ]] && CURL_ARGS+=(-F "chapters=$CHAPTERS")
[[ -n "$COVER" ]]    && CURL_ARGS+=(-F "cover=@$COVER")

for f in "$@"; do
  CURL_ARGS+=(-F "files=@$f")
done

echo "==> Sending to $SERVER/convert …"
HTTP_CODE=$(curl "${CURL_ARGS[@]}" -w "%{http_code}" "$SERVER/convert")

if [[ "$HTTP_CODE" == "200" ]]; then
  SIZE=$(du -sh "$OUTPUT" 2>/dev/null | cut -f1)
  echo "==> Done! Saved to: $OUTPUT ($SIZE)"
else
  echo "==> Error: server returned HTTP $HTTP_CODE" >&2
  # Print the response body (which curl saved to OUTPUT) if it looks like JSON
  if [[ -f "$OUTPUT" ]] && head -c1 "$OUTPUT" 2>/dev/null | grep -q '{'; then
    cat "$OUTPUT" >&2
    rm -f "$OUTPUT"
  fi
  exit 1
fi
