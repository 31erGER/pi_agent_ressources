#!/usr/bin/env python3
"""pi-awake-inhibit — hold the PC's sleep inhibition for one pi agent turn.

Design v2, two layers, both held for the lifetime of THIS process:

  Layer A (hard, logind):
    org.freedesktop.login1 Inhibit(what="sleep", who, why, mode="block")
    -> holds the returned fd. Nothing can sleep the machine while the fd is
    open (powerdevil attempts, logind idle, anything). Same call
    `systemd-inhibit` uses. Released when the fd closes (process exit, even a
    crash).

  Layer B (KDE-native, the same D-Bus API as the tray "block screen sleep"
  toggle — powerdevil legacy fdo interface, bridged to PolicyAgent):
    org.freedesktop.PowerManagement.Inhibit Inhibit(who, why) -> cookie
    -> policy-blocks powerdevil's own 15-min idle-suspend action (and the 5 s
    AddInhibition grace window is covered by Layer A).
    On UnInhibit(cookie), powerdevil emits InhibitionsChanged and RE-REGISTERS
    all action idle timeouts -> the user's configured idle-sleep timer starts
    a FRESH countdown (KDE's timer is one-shot on Wayland). This is what
    guarantees "sleep within N minutes of the last activity" after a turn.
    The cookie is bound to our D-Bus connection: if we die without releasing,
    powerdevil's service watcher releases it automatically (crash-safe).

Release: SIGTERM / SIGINT / parent death (prctl PR_SET_PDEATHSIG) /
bus disconnect. Cleanup = UnInhibit(cookie) (synchronous, best-effort) +
close(fd).

Exit codes: 0 = at least one layer held and released cleanly
           1 = both acquisitions failed at startup
           2 = unexpected error

Env: PI_AWAKE_SESSION_BUS — D-Bus address of the KDE session bus
     (default: unix:path=/run/user/<uid>/bus)
"""

import ctypes
import os
import signal
import sys
import threading

WHO = "pi-keep-awake"
WHY = "pi agent turn in progress"

LOGIN1 = "org.freedesktop.login1"
LOGIN1_PATH = "/org/freedesktop/login1"
# NOTE: this system's hardened dbus policy (org.freedesktop.login1.conf) only
# allows Inhibit via the Manager interface — the root-interface variant is
# rejected by dbus-daemon ("2 matched rules"). systemd-inhibit uses Manager.
LOGIN1_IFACE = "org.freedesktop.login1.Manager"

PM_SERVICE = "org.freedesktop.PowerManagement.Inhibit"
PM_PATH = "/org/freedesktop/PowerManagement/Inhibit"
PM_IFACE = "org.freedesktop.PowerManagement.Inhibit"

ACQUIRE_TIMEOUT_MS = 3000
RELEASE_TIMEOUT_MS = 1500


def main() -> int:
    import gi

    gi.require_version("Gio", "2.0")
    gi.require_version("GLib", "2.0")
    from gi.repository import Gio, GLib

    # ── Orphan safety ─────────────────────────────────────────────────────
    # If our parent (the pi process) dies — including a SIGKILL — the kernel
    # sends us SIGTERM, so we never hold a lock without an owner.
    libc = ctypes.CDLL("libc.so.6", use_errno=True)
    libc.prctl.restype = ctypes.c_int
    libc.prctl.argtypes = [ctypes.c_int, ctypes.c_int]
    libc.prctl(1, signal.SIGTERM)  # PR_SET_PDEATHSIG

    stop_event = threading.Event()
    loop: GLib.MainLoop | None = None

    def request_stop(*_):
        stop_event.set()
        if loop is not None:
            try:
                loop.quit()
            except Exception:
                pass

    signal.signal(signal.SIGTERM, lambda *_: request_stop())
    signal.signal(signal.SIGINT, lambda *_: request_stop())

    state = {
        "sys_bus": None,
        "logind_fd": None,
        "sess_bus": None,
        "cookie": None,
    }

    def cleanup():
        # Layer B: synchronous, best-effort release (powerdevil auto-releases
        # via its service watcher if this somehow fails / connection is gone).
        if state["sess_bus"] is not None and state["cookie"] is not None:
            try:
                state["sess_bus"].call_sync(
                    PM_SERVICE,
                    PM_PATH,
                    PM_IFACE,
                    "UnInhibit",
                    GLib.Variant("(u)", (state["cookie"],)),
                    None,
                    Gio.DBusCallFlags.NONE,
                    RELEASE_TIMEOUT_MS,
                    None,
                )
            except Exception:
                pass
        # Layer A: closing the fd releases the logind lock.
        if state["logind_fd"] is not None:
            try:
                os.close(state["logind_fd"])
            except OSError:
                pass

    def log(msg: str):
        print(f"pi-awake-inhibit: {msg}", file=sys.stderr, flush=True)

    # ── Layer A: hard logind sleep lock (system bus, fd passing) ──────────
    a_ok = False
    try:
        state["sys_bus"] = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
        res = state["sys_bus"].call_sync(
            LOGIN1,
            LOGIN1_PATH,
            LOGIN1_IFACE,
            "Inhibit",
            GLib.Variant("(ssss)", ("sleep", WHO, WHY, "block")),
            None,
            Gio.DBusCallFlags.NONE,
            ACQUIRE_TIMEOUT_MS,
            None,
        )
        state["logind_fd"] = int(res.unpack()[0])
        a_ok = True
    except Exception as exc:  # noqa: BLE001 — partial protection is better than none
        log(f"layer A (logind) failed: {exc}")
    if stop_event.is_set():
        cleanup()
        return 0

    # ── Layer B: powerdevil inhibition cookie (KDE session bus) ───────────
    # NOTE: Gio.DBusConnection.new_for_address_sync is NOT usable against this
    # machine's dbus-broker (messages rejected as "not registered" even after
    # the sync connect returns). The well-worn path works: set
    # DBUS_SESSION_BUS_ADDRESS and use Gio.bus_get_sync(SESSION).
    b_ok = False
    try:
        addr = os.environ.get("PI_AWAKE_SESSION_BUS") or (
            f"unix:path=/run/user/{os.getuid()}/bus"
        )
        os.environ["DBUS_SESSION_BUS_ADDRESS"] = addr
        state["sess_bus"] = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        res = state["sess_bus"].call_sync(
            PM_SERVICE,
            PM_PATH,
            PM_IFACE,
            "Inhibit",
            GLib.Variant("(ss)", (WHO, WHY)),
            None,
            Gio.DBusCallFlags.NONE,
            ACQUIRE_TIMEOUT_MS,
            None,
        )
        state["cookie"] = int(res.unpack()[0])
        b_ok = True
    except Exception as exc:  # noqa: BLE001
        log(f"layer B (powerdevil) failed: {exc}")
    if stop_event.is_set():
        cleanup()
        return 0

    if not (a_ok or b_ok):
        cleanup()
        log("both layers failed to acquire; nothing held")
        return 1

    log(f"pid={os.getpid()} ready: A={'fd ' + str(state['logind_fd']) if a_ok else 'FAILED'}"
        f" B={'cookie ' + str(state['cookie']) if b_ok else 'FAILED'}")

    # ── Hold for the turn's lifetime ──────────────────────────────────────
    # Keep the loop alive until SIGTERM/SIGINT (extension release, or PDEATHSIG
    # on parent death). NOTE: no bus-disconnect watch needed — if the session
    # bus drops, powerdevil auto-releases our cookie (service watcher) and the
    # logind lock correctly stays with the (still active) turn until release.
    def _keep_alive():
        return GLib.SOURCE_REMOVE if stop_event.is_set() else GLib.SOURCE_CONTINUE

    loop = GLib.MainLoop()
    GLib.timeout_add(500, _keep_alive)
    try:
        loop.run()
    finally:
        cleanup()
        log("released, exit 0")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        print(f"pi-awake-inhibit: unexpected error: {exc}", file=sys.stderr, flush=True)
        sys.exit(2)
