#!/bin/sh
# Junto installer (SPEC F10.0). To read it before running:
#   curl -fsSL <url> -o install.sh && less install.sh && sh install.sh
#
# Host (before any server exists):  curl -fsSL https://raw.githubusercontent.com/Junto-Chat/junto/main/install.sh | sh -s -- up
# Member (served by a room server):  curl -fsSL https://<host>.<tailnet>.ts.net/install.sh | sh
#
# The whole script is a function called on the LAST line, so a half-downloaded script runs nothing.
# It never uses sudo: the binary goes to ~/.local/bin.

say() { printf 'junto: %s\n' "$*"; }
fail() {
  printf 'junto: error: %s\n' "$*" >&2
  exit 1
}

add_to_path() {
  line='export PATH="$HOME/.local/bin:$PATH"  # added by junto installer'
  case "${SHELL:-}" in
    */zsh) profile="$HOME/.zshrc" ;;
    */bash) if [ "$(uname -s)" = Darwin ]; then profile="$HOME/.bash_profile"; else profile="$HOME/.bashrc"; fi ;;
    */fish)
      profile="$HOME/.config/fish/conf.d/junto.fish"
      line='fish_add_path $HOME/.local/bin  # added by junto installer'
      mkdir -p "$(dirname "$profile")"
      ;;
    *) profile="$HOME/.profile" ;;
  esac
  if [ -f "$profile" ] && grep -q 'added by junto installer' "$profile"; then return 0; fi
  printf '\n%s\n' "$line" >>"$profile"
  say "added ~/.local/bin to your PATH in $profile (new terminals will pick it up)"
}

main() {
  set -eu
  SERVER="__JUNTO_SERVER__"
  RELEASES="https://github.com/Junto-Chat/junto/releases/latest/download"
  MODE=join
  RUN=1
  for a in "$@"; do
    case "$a" in
      up) MODE=up ;;
      --no-run) RUN=0 ;;
      *) fail "unknown argument: $a" ;;
    esac
  done
  case "$SERVER" in __*) SERVER="" ;; esac

  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) fail "unsupported OS: $(uname -s) (Linux and macOS are supported)" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "unsupported CPU: $(uname -m)" ;;
  esac
  name="junto-$os-$arch"
  if [ -n "$SERVER" ]; then base="$SERVER/download"; else base="$RELEASES"; fi
  command -v curl >/dev/null 2>&1 || fail "curl is required"

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT INT TERM
  say "downloading $name from $base"
  curl -fsSL "$base/$name" -o "$tmp/$name" || fail "download failed"
  curl -fsSL "$base/checksums.txt" -o "$tmp/checksums.txt" || fail "download of checksums.txt failed"

  say "verifying checksum"
  want=$(grep " $name\$" "$tmp/checksums.txt" | cut -d' ' -f1)
  [ -n "$want" ] || fail "no checksum listed for $name"
  if command -v sha256sum >/dev/null 2>&1; then
    got=$(sha256sum "$tmp/$name" | cut -d' ' -f1)
  else
    got=$(shasum -a 256 "$tmp/$name" | cut -d' ' -f1)
  fi
  [ "$want" = "$got" ] || fail "checksum mismatch; nothing was installed"

  mkdir -p "$HOME/.local/bin"
  chmod 755 "$tmp/$name"
  mv "$tmp/$name" "$HOME/.local/bin/junto"
  say "installed $HOME/.local/bin/junto"
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) add_to_path ;;
  esac

  [ "$RUN" = 1 ] || exit 0
  # stdin is this script (curl | sh), so hand the CLI the terminal for its questions.
  if [ "$MODE" = up ]; then
    exec "$HOME/.local/bin/junto" up </dev/tty
  elif [ -n "$SERVER" ]; then
    exec "$HOME/.local/bin/junto" join "$SERVER" </dev/tty
  else
    say "installed. Run: junto join <room server url>   (or: junto up, to host a table)"
  fi
}

main "$@"
