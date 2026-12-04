#!/bin/sh
# GIT_ASKPASS for the git panel's network commands (ADR 0009). The clicking user's token is in
# this one child process's environment only; it never touches /workspace, .git/config or logs.
case "$1" in
  Username*) printf '%s\n' 'x-access-token' ;;
  Password*) printf '%s\n' "$JUNTO_GIT_TOKEN" ;;
esac
