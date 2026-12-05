#!/bin/sh
# Install the cogitate CLI from GitHub releases.
#
#   curl -fsSL https://raw.githubusercontent.com/kshehadeh/cogitate/main/install.sh | sh
#   curl -fsSL .../install.sh | sh -s -- --version v0.2.0 --dir /usr/local/bin
#
# Environment:
#   COGITATE_VERSION      release tag to install (default: latest)
#   COGITATE_INSTALL_DIR  install directory (default: $HOME/.local/bin)
#   GITHUB_TOKEN/GH_TOKEN token for private repositories; otherwise `gh auth token` is tried
set -eu

REPO="${COGITATE_REPO:-kshehadeh/cogitate}"
VERSION="${COGITATE_VERSION:-latest}"
INSTALL_DIR="${COGITATE_INSTALL_DIR:-$HOME/.local/bin}"
API="https://api.github.com/repos/$REPO"

say() { printf 'cogitate-install: %s\n' "$*" >&2; }
die() { say "error: $*"; exit 1; }

usage() {
  cat <<USAGE
Usage: install.sh [--version <tag>] [--dir <path>]

  --version <tag>  Release to install, for example v0.2.0 (default: latest)
  --dir <path>     Install directory (default: \$HOME/.local/bin)
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) [ $# -ge 2 ] || die "--version needs a value"; VERSION="$2"; shift 2 ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a value"; INSTALL_DIR="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
done

command -v curl >/dev/null 2>&1 || die "curl is required"
command -v tar >/dev/null 2>&1 || die "tar is required"

# --- platform ---------------------------------------------------------------
os="$(uname -s)"
arch="$(uname -m)"
case "$os" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  MINGW*|MSYS*|CYGWIN*) die "on Windows, download the windows-x64 zip from https://github.com/$REPO/releases" ;;
  *) die "unsupported operating system: $os" ;;
esac
case "$arch" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) die "unsupported architecture: $arch" ;;
esac
# A shell running under Rosetta reports x86_64 on Apple silicon; prefer the native build.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi
target="$os-$arch"
if [ "$os" = linux ]; then
  if [ -f /etc/alpine-release ] || ls /lib/ld-musl-* >/dev/null 2>&1 || (ldd --version 2>&1 | grep -qi musl); then
    target="$target-musl"
  fi
fi

# --- authentication ----------------------------------------------------------
token="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
if [ -z "$token" ] && command -v gh >/dev/null 2>&1; then
  token="$(gh auth token 2>/dev/null || true)"
fi

api_get() {
  # $1 = URL, $2 = Accept header, $3 = output file
  if [ -n "$token" ]; then
    curl -fsSL -H "Accept: $2" -H "Authorization: Bearer $token" -H "X-GitHub-Api-Version: 2022-11-28" -o "$3" "$1"
  else
    curl -fsSL -H "Accept: $2" -o "$3" "$1"
  fi
}

tmp="$(mktemp -d 2>/dev/null || mktemp -d -t cogitate)"
trap 'rm -rf "$tmp"' EXIT INT TERM

# --- resolve the release -----------------------------------------------------
if [ "$VERSION" = latest ]; then
  release_url="$API/releases/latest"
else
  case "$VERSION" in v*) ;; *) VERSION="v$VERSION" ;; esac
  release_url="$API/releases/tags/$VERSION"
fi
if ! api_get "$release_url" "application/vnd.github+json" "$tmp/release.json" 2>/dev/null; then
  if [ -z "$token" ]; then
    die "could not read release '$VERSION' from $REPO. If the repository is private, set GITHUB_TOKEN or log in with 'gh auth login'."
  fi
  die "release '$VERSION' not found in $REPO"
fi

# One JSON field per line, so this works without jq.
tr ',{}' '\n\n\n' < "$tmp/release.json" | sed 's/^[[:space:]]*//' > "$tmp/fields"
tag="$(sed -n 's/^"tag_name":[[:space:]]*"\([^"]*\)".*/\1/p' "$tmp/fields" | head -n 1)"
[ -n "$tag" ] || die "could not determine the release tag"
asset="cogitate-$tag-$target.tar.gz"

# Prints the API URL of the named asset ("url" comes before "name" in each asset object).
asset_api_url() {
  awk -v want="\"name\":\"$1\"" '
    /^"url":/ { url = $0 }
    { line = $0; gsub(/[[:space:]]/, "", line) }
    line == want { sub(/^"url":[[:space:]]*"/, "", url); sub(/".*$/, "", url); print url; exit }
  ' "$tmp/fields"
}

download() {
  # $1 = asset name, $2 = output file
  url="$(asset_api_url "$1")"
  [ -n "$url" ] || die "release $tag has no asset named $1"
  if [ -n "$token" ]; then
    api_get "$url" "application/octet-stream" "$2"
  else
    curl -fsSL -o "$2" "https://github.com/$REPO/releases/download/$tag/$1"
  fi
}

say "installing cogitate $tag ($target) into $INSTALL_DIR"
download "$asset" "$tmp/$asset" || die "download of $asset failed"
download "SHA256SUMS.txt" "$tmp/SHA256SUMS.txt" || die "download of SHA256SUMS.txt failed"

# --- verify and install ------------------------------------------------------
expected="$(awk -v f="$asset" '$2 == f { print $1 }' "$tmp/SHA256SUMS.txt")"
[ -n "$expected" ] || die "SHA256SUMS.txt has no entry for $asset"
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmp/$asset" | awk '{ print $1 }')"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$tmp/$asset" | awk '{ print $1 }')"
else
  die "sha256sum or shasum is required to verify the download"
fi
[ "$actual" = "$expected" ] || die "checksum mismatch for $asset (expected $expected, got $actual)"

tar -xzf "$tmp/$asset" -C "$tmp"
bin="$tmp/cogitate-$tag-$target/cogitate"
[ -f "$bin" ] || die "archive does not contain cogitate"
mkdir -p "$INSTALL_DIR"
chmod +x "$bin"
mv -f "$bin" "$INSTALL_DIR/cogitate"

say "installed $("$INSTALL_DIR/cogitate" --version) at $INSTALL_DIR/cogitate"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) say "note: $INSTALL_DIR is not on your PATH. Add it with:"
     say "  export PATH=\"$INSTALL_DIR:\$PATH\"" ;;
esac
