#!/usr/bin/env bash
# inbox-watch — R3 quick win: inbox file detection within 5 seconds.
#
# Event-driven when possible: this VM has no inotifywait, so the loop polls
# INBOX_DIR every WATCH_SECS (default 2s) and diffs a snapshot of
# relpath|mtime|size. New files are appended as timestamped lines to the log.
#
# The watcher only NOTICES — it never moves, parses, or otherwise processes
# files. Processing stays with the organizer / awake-loop machinery.
#
# It also watches the RELAY clone's inbox for strays: the relay clone
# (~/workspace/brain-bridge/dream-brain) is a mirror, not an intake — no
# machinery ever reads, commits, or pushes inbox files from it (relay.sh
# only ever pushes portal/sync-status.json). A file dropped there stalls
# silently forever. Lesson: the ui-check marker UICHECK-20261117-1623
# (Quibberbloom) sat untracked in the relay inbox Nov 17-22 2026 while
# four consolidations "skipped" it — it had never entered the pipeline.
# Strays are logged once when first seen, never moved or deleted.
#
# Usage: inbox-watch.sh {run|start|stop|status}
# Env overrides:
#   INBOX_DIR   directory to watch (default $HOME/workspace/company/dream-brain/inbox)
#   WATCH_SECS  poll interval, seconds (default 2; keep under 5 for the <5s goal)
#   WATCH_DIR   VM-local state dir (default $HOME/workspace/brain-bridge)
#   RELAY_INBOX_DIR  relay clone inbox (default $HOME/workspace/brain-bridge/dream-brain/inbox)
#   RELAY_REPO_DIR   relay clone root (default $HOME/workspace/brain-bridge/dream-brain)
#
# State/log (VM-local, never inside the repo):
#   $WATCH_DIR/.inbox-watch.snapshot   last-seen file listing
#   $WATCH_DIR/.inbox-watch.pid        PID file
#   $WATCH_DIR/inbox-watch.log         timestamped detections
set -euo pipefail

INBOX_DIR=${INBOX_DIR:-$HOME/workspace/company/dream-brain/inbox}
WATCH_SECS=${WATCH_SECS:-2}
WATCH_DIR=${WATCH_DIR:-$HOME/workspace/brain-bridge}
RELAY_INBOX_DIR=${RELAY_INBOX_DIR:-$HOME/workspace/brain-bridge/dream-brain/inbox}
RELAY_REPO_DIR=${RELAY_REPO_DIR:-$HOME/workspace/brain-bridge/dream-brain}
SNAP=$WATCH_DIR/.inbox-watch.snapshot
RELAY_SNAP=$WATCH_DIR/.inbox-watch.relay-snapshot
PIDFILE=$WATCH_DIR/.inbox-watch.pid
LOG=$WATCH_DIR/inbox-watch.log

now() { date -u +%FT%TZ; }
log() { printf '%s %s\n' "$(now)" "$*" >> "$LOG"; }

snapshot() { # prints sorted relpath|mtime|size for regular files, top level only
  if [ -d "$INBOX_DIR" ]; then
    find "$INBOX_DIR" -maxdepth 1 -type f -printf '%f|%T@|%s\n' 2>/dev/null | sort
  fi
}

relay_strays() { # prints sorted basenames of untracked top-level .md files
  # in the relay clone's inbox — files no intake ever reads. Empty on any
  # error (missing dir, no git repo): the main loop must never break.
  if [ -d "$RELAY_INBOX_DIR" ] && [ -d "$RELAY_REPO_DIR/.git" ]; then
    (cd "$RELAY_REPO_DIR" && git ls-files -o --exclude-standard -- inbox/ 2>/dev/null || true) \
      | sed 's|^inbox/||' | grep '\.md$' | sort || true
  fi
}

run_loop() {
  log "inbox-watch started (dir=$INBOX_DIR, every ${WATCH_SECS}s)"
  if [ ! -f "$SNAP" ]; then
    snapshot > "$SNAP"
    log "baseline recorded: $(wc -l < "$SNAP") files present; watching only"
  fi
  if [ ! -f "$RELAY_SNAP" ]; then
    relay_strays > "$RELAY_SNAP" || true
    log "relay-inbox baseline recorded: $(wc -l < "$RELAY_SNAP") stray file(s); watching only"
  fi
  while true; do
    new_snap=$(mktemp)
    snapshot > "$new_snap"
    # New files = lines present in new snap, absent in old. Compare by
    # relpath (field 1) only: mtime/size churn on an existing file is not
    # a new arrival and the organizer owns modification semantics.
    comm -13 \
      <(cut -d'|' -f1 "$SNAP" | sort) \
      <(cut -d'|' -f1 "$new_snap" | sort) \
      | while IFS= read -r f; do
          size=$(grep -m1 -F "${f}|" "$new_snap" | cut -d'|' -f3 || true)
          log "new: ${f} (${size:-?} bytes)"
        done
    mv "$new_snap" "$SNAP"
    # Relay strays: log each newly appeared untracked file once.
    relay_new=$(mktemp)
    relay_strays > "$relay_new" || true
    comm -13 "$RELAY_SNAP" "$relay_new" | while IFS= read -r f; do
      [ -n "$f" ] && log "relay-inbox stray: ${f} (untracked in relay clone — this dir is not an intake; files here never reach origin)"
    done
    mv "$relay_new" "$RELAY_SNAP"
    sleep "$WATCH_SECS"
  done
}

running_pid() {
  [ -f "$PIDFILE" ] || return 1
  local pid; pid=$(cat "$PIDFILE" 2>/dev/null || true)
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && { printf '%s' "$pid"; return 0; }
  return 1
}

cmd_start() {
  if pid=$(running_pid); then
    echo "inbox-watch already running (pid $pid)"; return 0
  fi
  mkdir -p "$WATCH_DIR"
  log "starting via nohup"
  nohup "$0" run >> "$LOG" 2>&1 &
  printf '%s\n' "$!" > "$PIDFILE"
  sleep 1
  if pid=$(running_pid); then echo "inbox-watch started (pid $pid)"
  else echo "failed to start — check $LOG"; return 1; fi
}

cmd_stop() {
  if pid=$(running_pid); then
    log "stopping (pid $pid)"
    kill "$pid" 2>/dev/null || true
    sleep 1
    kill -9 "$pid" 2>/dev/null || true
    rm -f "$PIDFILE"
    log "stopped"
    echo "inbox-watch stopped"
  else
    echo "inbox-watch not running"
    rm -f "$PIDFILE"
  fi
}

cmd_status() {
  if pid=$(running_pid); then
    echo "inbox-watch running (pid $pid), dir=$INBOX_DIR"
  else
    echo "inbox-watch not running"
  fi
}

case "${1:-}" in
  run)    run_loop ;;
  start)  cmd_start ;;
  stop)   cmd_stop ;;
  status) cmd_status ;;
  *) echo "usage: $0 {run|start|stop|status}" >&2; exit 2 ;;
esac
