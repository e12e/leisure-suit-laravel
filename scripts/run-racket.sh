#!/bin/sh
# Portable launcher for Racket, Raco, Racks, and tools in the resolved Racket bin dir.

if [ $# -lt 1 ]; then
  printf 'Usage: run-racket.sh <tool> [args...]\n' >&2
  exit 2
fi

tool=$1
shift

case "$tool" in
  ""|*/*)
    printf "Unsupported tool '%s'; expected a plain executable basename\n" "$tool" >&2
    exit 127
    ;;
esac

is_known_tool=0
case "$tool" in
  racket|raco|racks)
    is_known_tool=1
    ;;
esac

macos_racket_dirs() {
  rev_dirs=""
  for d in /Applications/Racket\ v*/bin; do
    if [ -d "$d" ]; then
      if [ -z "$rev_dirs" ]; then
        rev_dirs="$d"
      else
        rev_dirs="$d
$rev_dirs"
      fi
    fi
  done
  if [ -d "/Applications/Racket/bin" ]; then
    if [ -z "$rev_dirs" ]; then
      rev_dirs="/Applications/Racket/bin"
    else
      rev_dirs="$rev_dirs
/Applications/Racket/bin"
    fi
  fi
  printf '%s\n' "$rev_dirs"
}

resolve_in_standard_dirs() {
  name=$1
  allow_path=$2

  if [ -n "${RACKET_BIN_DIR:-}" ]; then
    if [ -f "$RACKET_BIN_DIR/$name" ] && [ -x "$RACKET_BIN_DIR/$name" ]; then
      printf '%s\n' "$RACKET_BIN_DIR/$name"
      return 0
    fi
  fi

  if [ "$allow_path" -eq 1 ]; then
    if found=$(command -v "$name" 2>/dev/null) && [ -f "$found" ] && [ -x "$found" ]; then
      printf '%s\n' "$found"
      return 0
    fi
  fi

  old_ifs=$IFS
  IFS='
'
  for d in $(macos_racket_dirs); do
    if [ -n "$d" ] && [ -f "$d/$name" ] && [ -x "$d/$name" ]; then
      IFS=$old_ifs
      printf '%s\n' "$d/$name"
      return 0
    fi
  done
  IFS=$old_ifs

  if [ "$allow_path" -eq 1 ]; then
    for d in /opt/homebrew/bin /usr/local/bin /usr/bin; do
      if [ -f "$d/$name" ] && [ -x "$d/$name" ]; then
        printf '%s\n' "$d/$name"
        return 0
      fi
    done
  fi

  return 1
}

if bin=$(resolve_in_standard_dirs "$tool" "$is_known_tool"); then
  exec "$bin" "$@"
fi

if racket_bin=$(resolve_in_standard_dirs "racket" 1); then
  racket_dir=$(dirname "$racket_bin")
  if [ "$racket_dir" != "/usr/bin" ] && [ "$racket_dir" != "/bin" ]; then
    if [ -f "$racket_dir/$tool" ] && [ -x "$racket_dir/$tool" ]; then
      exec "$racket_dir/$tool" "$@"
    fi
  fi

  if [ "$tool" = "racks" ]; then
    console_dirs=$("$racket_bin" -e '(require setup/dirs) (for-each (lambda (d) (when d (displayln (path->string d)))) (list (find-user-console-bin-dir) (find-console-bin-dir)))' 2>/dev/null || true)
    old_ifs=$IFS
    IFS='
'
    for d in $console_dirs; do
      if [ -n "$d" ] && [ -f "$d/racks" ] && [ -x "$d/racks" ]; then
        IFS=$old_ifs
        exec "$d/racks" "$@"
      fi
    done
    IFS=$old_ifs
  fi
fi

if [ "$is_known_tool" -eq 1 ]; then
  printf "Could not locate '%s' on PATH or in RACKET_BIN_DIR / /Applications/Racket*\n" "$tool" >&2
else
  printf "Unsupported tool '%s'; expected racket, raco, racks, or a binary in the resolved Racket bin dir\n" "$tool" >&2
fi
exit 127
