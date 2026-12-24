#!/bin/bash
# Build a modern PreTeXt project (one with project.ptx and no SConstruct).
#
#   pretext-build.sh [REPO_DIR] [OUTPUT_DIR]
#
# What it does, in order:
#   1. Picks the PreTeXt CLI. The image ships one version. If the repository's
#      requirements.txt pins another exact 2.x version ("pretext == 2.58.1"),
#      that version is installed once into a cache and used instead.
#   2. Picks the target from project.ptx instead of guessing names: the target
#      named by PROOFDESK_PRETEXT_TARGET if it exists, otherwise the first html
#      target (the first pdf target when BUILD_PDF=1).
#   3. Runs "pretext build <target>" and keeps its log.
#   4. Decides the result from what was produced, not from guesses:
#        - fresh HTML (or a PDF) and exit 0: success;
#        - fresh output but a non-zero exit: success with warnings, and the
#          errors PreTeXt reported are printed in a block at the end;
#        - no fresh output: failure, with the errors and the end of the log.
#
# Environment
#   BUILD_PDF=1                  build the first pdf target into OUTPUT_DIR/textbook.pdf
#   PROOFDESK_PRETEXT_TARGET     target name to build instead of the first one
#   SECTION_XMLID                rebuild only this subtree (html, after a full build)
#   PRETEXT_BIN                  CLI to use when there is no pin (default: pretext)
#   PROOFDESK_PRETEXT_CACHE      where pinned versions are installed
#   PROOFDESK_PRETEXT_HELPER     path to pretext_project.py

set -uo pipefail

REPO_DIR="${1:-/repo}"
OUTPUT_DIR="${2:-/output}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HELPER="${PROOFDESK_PRETEXT_HELPER:-${SCRIPT_DIR}/pretext_project.py}"
[ -f "$HELPER" ] || HELPER=/usr/local/lib/proofdesk/pretext_project.py
CACHE_DIR="${PROOFDESK_PRETEXT_CACHE:-/var/cache/proofdesk/pretext}"
PRETEXT="${PRETEXT_BIN:-pretext}"
SAFE_NAME='^[A-Za-z0-9][A-Za-z0-9_.-]*$'

# Resolves a path that may not exist yet. "realpath -m" is GNU only, and the
# tests also run this script on macOS.
resolve_path() { python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$1"; }

strip_colors() { sed -E 's/\x1b\[[0-9;]*[A-Za-z]//g'; }

# Lines a reader needs from a PreTeXt log: its own errors and fatal messages.
error_lines() {
    strip_colors < "$1" \
        | grep -E 'PTX:(ERROR|FATAL)|(^|[[:space:]])(error|fatal|critical):|Traceback|Error:' \
        | grep -vE '^\s*$' \
        | awk '!seen[$0]++' \
        | head -n 40
}

fail() {
    echo ""
    echo "❌ BUILD FAILED: $1"
    exit 1
}

cd "$REPO_DIR" || fail "repository folder $REPO_DIR is missing"
[ -f project.ptx ] || fail "no project.ptx in the repository root"
command -v python3 >/dev/null 2>&1 || fail "python3 is missing from the build image"

# ── 1. Which PreTeXt CLI ─────────────────────────────────────────────────────
version_of() { "$1" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1; }

DEFAULT_VERSION=""
command -v "$PRETEXT" >/dev/null 2>&1 && DEFAULT_VERSION="$(version_of "$PRETEXT")"

PINNED=""
[ -f requirements.txt ] && PINNED="$(python3 "$HELPER" pinned-version requirements.txt)"

if [ -n "$PINNED" ] && [ "$PINNED" != "$DEFAULT_VERSION" ]; then
    VENV="${CACHE_DIR}/${PINNED}"
    if [ ! -x "${VENV}/bin/pretext" ]; then
        echo "  requirements.txt pins PreTeXt ${PINNED}; installing it once (image has ${DEFAULT_VERSION:-none})"
        mkdir -p "$CACHE_DIR"
        if python3 -m venv "$VENV" \
            && "${VENV}/bin/pip" install --quiet --disable-pip-version-check "pretext[prefigure]==${PINNED}"; then
            "${VENV}/bin/prefig" init >/dev/null 2>&1 || true
        else
            echo "  ⚠ Could not install PreTeXt ${PINNED}; using the image's version (${DEFAULT_VERSION:-none}) instead"
            rm -rf "$VENV"
        fi
    fi
    [ -x "${VENV}/bin/pretext" ] && PRETEXT="${VENV}/bin/pretext"
fi

command -v "$PRETEXT" >/dev/null 2>&1 \
    || fail "the PreTeXt CLI is not installed in the build image. Rebuild the mra-pretext-builder image."
echo "  Using PreTeXt $(version_of "$PRETEXT")"

# ── 2. Which target ──────────────────────────────────────────────────────────
FORMAT=html
[ "${BUILD_PDF:-}" = "1" ] && FORMAT=pdf

WANTED="${PROOFDESK_PRETEXT_TARGET:-}"
if [ -n "$WANTED" ] && ! [[ "$WANTED" =~ $SAFE_NAME ]]; then
    echo "  ⚠ Ignoring PROOFDESK_PRETEXT_TARGET: not a plain target name"
    WANTED=""
fi

PICKED=""
[ -n "$WANTED" ] && PICKED="$(python3 "$HELPER" pick-target project.ptx "$FORMAT" "$WANTED")"
if [ -z "$PICKED" ]; then
    [ -n "$WANTED" ] && echo "  ⚠ project.ptx has no ${FORMAT} target named ${WANTED}; using the first ${FORMAT} target"
    PICKED="$(python3 "$HELPER" pick-target project.ptx "$FORMAT")"
    PICK_STATUS=$?
    if [ -z "$PICKED" ]; then
        [ "$PICK_STATUS" = "3" ] && fail "project.ptx is not well-formed XML"
        echo "  Targets in project.ptx:"
        python3 "$HELPER" list-targets project.ptx | sed 's/^/    /'
        fail "project.ptx has no target with format=\"${FORMAT}\""
    fi
fi
IFS=$'\t' read -r TARGET _ TARGET_OUT <<< "$PICKED"
echo "  Target: ${TARGET} (${FORMAT}) -> ${TARGET_OUT#"$PWD"/}"

# ── 3. Build ─────────────────────────────────────────────────────────────────
ARGS=(build "$TARGET")
PARTIAL=false
XMLID="${SECTION_XMLID:-}"
if [ "$FORMAT" = html ] && [ -n "$XMLID" ]; then
    if ! [[ "$XMLID" =~ $SAFE_NAME ]]; then
        echo "  ⚠ Ignoring SECTION_XMLID: not a plain xml:id"
    elif [ -f "${TARGET_OUT}/index.html" ]; then
        ARGS+=(-x "$XMLID")
        PARTIAL=true
        echo "  Rebuilding only ${XMLID}"
    fi
fi

# A full build starts from an empty target folder, so pages left from an older
# build are never shown as new. Only folders inside the repository are cleared.
REPO_REAL="$(pwd -P)"
OUT_REAL="$(resolve_path "$TARGET_OUT")"
if [ "$PARTIAL" = false ] && [ "$FORMAT" = html ] && [[ "$OUT_REAL" == "$REPO_REAL"/* ]]; then
    rm -rf "$OUT_REAL"
fi

LOG="$(mktemp /tmp/pretext-build-log.XXXXXX)"
MARKER="$(mktemp /tmp/pretext-build-start.XXXXXX)"
echo "  Running: pretext ${ARGS[*]}"
"$PRETEXT" "${ARGS[@]}" 2>&1 | tee "$LOG"
STATUS=${PIPESTATUS[0]}

# ── 4. Result ────────────────────────────────────────────────────────────────
report_errors() {
    local lines
    lines="$(error_lines "$LOG")"
    if [ -n "$lines" ]; then
        echo ""
        echo "=== PreTeXt reported these errors ==="
        echo "$lines"
    fi
}

if [ "$FORMAT" = pdf ]; then
    PDF_FILE="$(find "$TARGET_OUT" -name '*.pdf' -type f -newer "$MARKER" 2>/dev/null | head -n 1)"
    if [ -z "$PDF_FILE" ]; then
        report_errors
        echo ""
        echo "=== End of the PreTeXt log ==="
        strip_colors < "$LOG" | tail -n 40
        fail "pretext build ${TARGET} produced no PDF (exit code ${STATUS})"
    fi
    mkdir -p "$OUTPUT_DIR"
    cp "$PDF_FILE" "${OUTPUT_DIR}/textbook.pdf"
    [ "$STATUS" -ne 0 ] && report_errors
    echo ""
    echo "✅ BUILD SUCCESSFUL - PDF written to textbook.pdf"
    exit 0
fi

FRESH=$(find "$TARGET_OUT" -name '*.html' -type f -newer "$MARKER" 2>/dev/null | wc -l)
if [ "$FRESH" -eq 0 ]; then
    report_errors
    echo ""
    echo "=== End of the PreTeXt log ==="
    strip_colors < "$LOG" | tail -n 40
    fail "pretext build ${TARGET} produced no HTML (exit code ${STATUS})"
fi

mkdir -p "$OUTPUT_DIR"
OUTPUT_REAL="$(resolve_path "$OUTPUT_DIR")"
if [ "$PARTIAL" = false ] && [ "$OUTPUT_REAL" != "/" ]; then
    find "$OUTPUT_REAL" -mindepth 1 -delete 2>/dev/null || true
fi
cp -a "$TARGET_OUT"/. "$OUTPUT_REAL"/

TOTAL=$(find "$OUTPUT_REAL" -name '*.html' -type f | wc -l)
if [ "$STATUS" -ne 0 ]; then
    report_errors
    echo ""
    echo "⚠ BUILD FINISHED WITH ERRORS - $TOTAL HTML files generated; pretext exited with code ${STATUS}."
    echo "  The pages above may be missing figures or links. Fix the errors listed and rebuild."
else
    echo ""
    echo "✅ BUILD SUCCESSFUL - $TOTAL HTML files generated"
fi
exit 0
