#!/usr/bin/env bash
# doorbell-watch — Phase 7A JIT doorbell runner: sweep loop, VM side.
#
# inbox-watch.sh (2s) and relay-fastpoll.sh (30s) DETECT; this loop RINGS.
# Every SWEEP_SECS (default 30) it runs one `node scripts/doorbell.mjs` sweep,
# which tails inbox-watch.log + fastpoll.log via marker files and appends
# doorbell events to the VM-local event log. Detection -> doorbell latency <60s.
#
# The doorbell is notice-only: it never moves, parses, or processes files and
# never writes knowledge/, inbox/, or portal/. Sync is never slowed.
#
# Usage: doorbell-watch.sh {run|start|stop|status}
# Env overrides:
#   SWEEP_SECS   seconds between sweeps (default 30; keep <= 55 for the <60s goal)
#   WATCH_DIR    VM-local state dir (default $HOME/workspace/brain-bridge)
#   DOORBELL_SCRIPT  path to doorbell.mjs (default: this repo's scripts/doorbell.mjs)
#
# State/log (VM-local, never inside the repo):
#   $WATCH_DIR/.doorbell.pid          PID file
#   $WATCH_DIR/doorbell-watch.log     sweep summaries
#   $WATCH_DIR/doorbell-events.jsonl  the doorbell event log
#   $WATCH_DIR/.doorbell-markers/     exactly-once marker files (30-day rotation)
set -euo pipefail

SWEEP_SECS=${SWEEP_SECS:-30}
WATCH_DIR=${WATCH_DIR:-$HOME/workspace/brain-bridge}
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DOORBELL_SCRIPT=${DOORBELL_SCRIPT:-$SCRIPT_DIR/doorbell.mjs}
PIDFILE=$WATCH_DIR/.doorbell.pid
LOG=$WATCH_DIR/doorbell-watch.log
# 7B micro-consolidation trigger: fires when a push-kind doorbell event lands.
# Post-event only, backgrounded, never slows the sweep loop.
MC_SCRIPT=${MICRO_CONSOLIDATE_SCRIPT:-$SCRIPT_DIR/micro-consolidate.mjs}
EVENT_LOG=$WATCH_DIR/doorbell-events.jsonl
SEEN_FILE=$WATCH_DIR/.doorbell-events.seen

now() { date -u +%FT%TZ; }

run_loop() {
  echo "$(now) doorbell-watch started (every ${SWEEP_SECS}s)" >> "$LOG"
  while true; do
    if ! node "$DOORBELL_SCRIPT" >> "$LOG" 2>&1; then
      echo "$(now) doorbell sweep exited nonzero" >> "$LOG"
    fi
    # 7B: a push-kind event row was appended -> trigger micro-consolidation.
    if [ -f "$EVENT_LOG" ] && [ -x "$MC_SCRIPT" ]; then
      total=$(wc -l < "$EVENT_LOG" | tr -d ' ')
      seen=0
      if [ -f "$SEEN_FILE" ]; then
        seen=$(tr -d ' ' < "$SEEN_FILE" 2>/dev/null || echo 0)
      fi
      case "$seen" in ''|*[!0-9]*) seen=0 ;; esac
      case "$total" in ''|*[!0-9]*) total=0 ;; esac
      if [ "$total" -gt "$seen" ]; then
        if tail -n +"$((seen + 1))" "$EVENT_LOG" 2>/dev/null | grep -q '"kind":"push"'; then
          echo "$(now) push event detected -> triggering micro-consolidate (background)" >> "$LOG"
          timeout 300 node "$MC_SCRIPT" --trigger >> "$LOG" 2>&1 &
        fi
        printf '%s\n' "$total" > "$SEEN_FILE"
      fi
    fi
    # SSH-relay fanout: VM doorbell events -> box .wake-requested (backgrounded, never slows the loop)
    # Default ON (flipped 2026-10-22 after the live box proof passed — reviewer's safety condition)
    if [ "${DOORBELL_SSH_RELAY:-1}" = "1" ]; then
      timeout "${DOORBELL_SSH_RELAY_TIMEOUT:-25}" node "$SCRIPT_DIR/doorbell-ssh-relay.mjs" --hook >> "$LOG" 2>&1 &
    fi
    sleep "$SWEEP_SECS"
  done
}

cmd_start() {
  if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    echo "doorbell-watch already running (pid $(cat "$PIDFILE"))"; exit 0
  fi
  nohup bash "$0" run >> "$LOG" 2>&1 &
  echo $! > "$PIDFILE"
  echo "doorbell-watch started (pid $!)"
}

cmd_stop() {
  if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    kill "$(cat "$PIDFILE")" && rm -f "$PIDFILE" && echo "doorbell-watch stopped"
  else
    echo "doorbell-watch not running"; rm -f "$PIDFILE"
  fi
}

cmd_status() {
  if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    echo "doorbell-watch running (pid $(cat "$PIDFILE"))"
  else
    echo "doorbell-watch NOT running"
  fi
}

case "${1:-}" in
  run) run_loop ;;
  start) cmd_start ;;
  stop) cmd_stop ;;
  status) cmd_status ;;
  *) echo "usage: doorbell-watch.sh {run|start|stop|status}" >&2; exit 2 ;;
esac
