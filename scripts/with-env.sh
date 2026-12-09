#!/usr/bin/env bash
# Run a command with the repository's .env loaded (see .env.example). Values already set in the
# shell win. The file is read as plain NAME=value lines, never executed.
#   bash scripts/with-env.sh tauri dev
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -f .env ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line#"${line%%[![:space:]]*}"}" # trim leading whitespace
    line="${line#export }"
    case "$line" in '' | '#'*) continue ;; esac
    name="${line%%=*}"
    [ "$name" = "$line" ] && continue
    name="${name%"${name##*[![:space:]]}"}"
    [[ "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    value="${line#*=}"
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    case "$value" in
      \"*\") value="${value:1:${#value}-2}" ;;
      \'*\') value="${value:1:${#value}-2}" ;;
    esac
    if [ -z "${!name+x}" ]; then
      export "$name=$value"
    fi
  done < .env
fi

exec "$@"
