#!/usr/bin/env bash
# helper.test.sh — live tests for the pi-awake-inhibit helper (design v2).
# Uses REAL (temporary) live state: the helper acquires a logind sleep lock + a
# powerdevil inhibition cookie for the duration of each test; every code path
# is self-releasing (SIGTERM, PDEATHSIG, or trap).
#
# Layers verified here (machine-readable handles, readable from a manager session):
#   Layer B: session-bus property HasInhibit + PolicyAgent ActiveInhibitions (tag "pi-keep-awake")
#   Layer A: not introspectable here (polkit) — real-world criterion covers it.
set -uo pipefail

HELPER="${HELPER:-/home/julian/.local/bin/pi-awake-inhibit}"
BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus"
BUSCTL="busctl --address $BUS_ADDRESS"
PM_SERVICE=org.freedesktop.PowerManagement
PM_PATH=/org/freedesktop/PowerManagement
PM_IFACE=org.freedesktop.PowerManagement
POLICY_PATH=/org/kde/Solid/PowerManagement/PolicyAgent
POLICY_IFACE=org.kde.Solid.PowerManagement.PolicyAgent
TAG="pi-keep-awake"
fail=0

say() { printf '%s\n' "$*"; }

has_tag() {
  $BUSCTL get-property "$PM_SERVICE" "$POLICY_PATH" "$POLICY_IFACE" ActiveInhibitions 2>/dev/null | grep -q "$TAG"
}

cleanup() {
  # never leak a live inhibition or a holder process into the next run
  pkill -f "$HELPER" 2>/dev/null
  sleep 1
}
trap cleanup EXIT

[ -x "$HELPER" ] || { say "FAIL: helper missing or not executable: $HELPER"; exit 1; }

# --- T1: spawn helper -> tag must appear in ActiveInhibitions within 15 s ---
say "== T1: helper acquires Layer B cookie (tag visible in ActiveInhibitions)"
"$HELPER" >/dev/null 2>&1 &
HPID=$!
ok=""
for i in $(seq 1 30); do
  sleep 0.5
  if has_tag; then ok=1; break; fi
done
if [ -n "$ok" ]; then
  say "PASS: T1 (tag visible after ~$((i / 2)) s)"
else
  say "FAIL: T1 (tag never appeared within 15 s)"
  fail=1
fi

# --- T2: HasInhibit method returns true while the lock is held ---
say "== T2: HasInhibit method is true during the turn"
v=$($BUSCTL call "$PM_SERVICE" "$PM_PATH" "org.freedesktop.PowerManagement.Inhibit" HasInhibit 2>/dev/null)
case "$v" in
  *true*) say "PASS: T2 ($v)" ;;
  *) say "FAIL: T2 (got: $v)"; fail=1 ;;
esac

# --- T3: SIGTERM -> helper exits 0 and the tag disappears ---
say "== T3: SIGTERM -> clean exit (0) + Layer B released"
kill -TERM "$HPID" 2>/dev/null || true
wait "$HPID"; rc=$?
gone=""
for i in $(seq 1 20); do
  sleep 0.25
  if ! has_tag; then gone=1; break; fi
done
if [ "$rc" -eq 0 ] && [ -n "$gone" ]; then
  say "PASS: T3 (exit=0, tag released)"
else
  say "FAIL: T3 (exit=$rc, released=${gone:-no})"
  fail=1
fi

# --- T4: PDEATHSIG — SIGKILL of the parent -> helper must self-terminate + release ---
say "== T4: parent SIGKILLed -> PDEATHSIG kills helper + releases (orphan safety)"
CHILD_FILE="$(mktemp)"
(
  "$HELPER" >/dev/null 2>&1 &
  echo $! >"$CHILD_FILE"
  sleep 60
) &
PARENT=$!
ok=""
for i in $(seq 1 30); do
  sleep 0.5
  if has_tag; then ok=1; break; fi
done
if [ -z "$ok" ]; then
  say "FAIL: T4 setup (tag never appeared under wrapper parent)"
  kill "$PARENT" 2>/dev/null
  fail=1
else
  CHILD=$(cat "$CHILD_FILE")
  kill -KILL "$PARENT" 2>/dev/null || true
  ok2=""
  for i in $(seq 1 40); do
    sleep 0.25
    if ! kill -0 "$CHILD" 2>/dev/null; then ok2=1; break; fi
  done
  sleep 0.5
  alive=$(kill -0 "$CHILD" 2>/dev/null && echo yes || echo no)
  if [ -n "$ok2" ] && ! has_tag; then
    say "PASS: T4 (orphan self-terminated, tag released)"
  else
    say "FAIL: T4 (helper still alive=$alive, tag=$(has_tag && echo present || echo gone))"
    fail=1
  fi
fi
rm -f "$CHILD_FILE"

say "== result:"
if [ "$fail" -eq 0 ]; then
  say "ALL HELPER TESTS PASSED"
else
  say "HELPER TESTS FAILED"
fi
exit "$fail"
