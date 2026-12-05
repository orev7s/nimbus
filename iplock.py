#!/usr/bin/env python3
"""Exit-IP lock for one Nimbus browser container (talks to the local tor control port).

  iplock.py ensure        pin the exit relay when IPLOCK=1, and repair a dead pin
  iplock.py pin           pin the exit relay that is currently in use
  iplock.py unpin         release the pin (a new circuit may pick another exit)
  iplock.py newip [lock]  release the pin, get a fresh circuit, re-pin when 'lock'
  iplock.py status        print the pinned relay fingerprint (empty when unpinned)

Pinning sets ExitNodes=<that relay> + StrictNodes=1 and a very long
MaxCircuitDirtiness, so neither the 10-minute circuit rotation nor a rebuilt
circuit changes the exit IP mid-session. The pin is stored on the profile
volume so it survives container restarts.
"""
import base64
import ipaddress
import os
import socket
import subprocess
import sys

SESSION = os.environ.get("SESSION", "s1")
COOKIE = "/var/lib/tor-%s/control_auth_cookie" % SESSION
PIN_FILE = "/home/ff/.mozilla/exit_fp"
IP_URLS = ("https://icanhazip.com", "https://api.ipify.org", "https://ifconfig.me/ip")
PINNED_DIRTINESS = "2592000"
NORMAL_DIRTINESS = "600"


class Control:
    def __init__(self):
        self.sock = socket.create_connection(("127.0.0.1", 9051), timeout=60)
        self.rd = self.sock.makefile("rb")
        self.cmd("AUTHENTICATE " + open(COOKIE, "rb").read().hex())

    def _line(self):
        raw = self.rd.readline()
        if not raw:
            raise OSError("control connection closed")
        return raw.decode(errors="replace").rstrip("\r\n")

    def cmd(self, line):
        self.sock.sendall((line + "\r\n").encode())
        out = []
        while True:
            text = self._line()
            out.append(text)
            if text[3:4] == "+":
                while True:
                    text = self._line()
                    if text == ".":
                        break
                    out.append(text)
            elif text[3:4] == " ":
                if not text.startswith("250"):
                    raise OSError(text)
                return out

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass


def exit_ip(timeout=20):
    for url in IP_URLS:
        try:
            res = subprocess.run(
                ["curl", "-s", "--max-time", str(timeout), "--socks5-hostname",
                 "127.0.0.1:9050", url],
                capture_output=True, text=True, timeout=timeout + 5)
            ip = str(ipaddress.ip_address(res.stdout.strip()))
            return ip
        except Exception:  # noqa: BLE001
            continue
    return ""


def find_exit_fp(ctl, ip):
    lines = ctl.cmd("GETINFO ns/all")
    for i, line in enumerate(lines):
        if not line.startswith("r "):
            continue
        f = line.split()
        if len(f) < 7 or f[6] != ip:
            continue
        flags = []
        for nxt in lines[i + 1:]:
            if nxt.startswith("r "):
                break
            if nxt.startswith("s "):
                flags = nxt.split()[1:]
                break
        if "Exit" in flags and "BadExit" not in flags:
            ident = f[2] + "=" * (-len(f[2]) % 4)
            return base64.b64decode(ident).hex().upper()
    return ""


def write_pin(fp):
    if fp:
        with open(PIN_FILE, "w") as fh:
            fh.write(fp)
    else:
        try:
            os.remove(PIN_FILE)
        except OSError:
            pass


def pin():
    ip = exit_ip()
    if not ip:
        print("pin: could not learn the exit ip")
        return 1
    ctl = Control()
    try:
        fp = find_exit_fp(ctl, ip)
        if not fp:
            ctl.cmd("SETCONF MaxCircuitDirtiness=" + PINNED_DIRTINESS)
            print("pin: exit %s not matched to a relay; circuit kept without relay pin" % ip)
            return 2
        ctl.cmd("SETCONF ExitNodes=$%s StrictNodes=1 MaxCircuitDirtiness=%s"
                % (fp, PINNED_DIRTINESS))
    finally:
        ctl.close()
    write_pin(fp)
    print("pinned %s %s" % (ip, fp))
    return 0


def unpin():
    ctl = Control()
    try:
        ctl.cmd("RESETCONF ExitNodes StrictNodes")
        ctl.cmd("SETCONF MaxCircuitDirtiness=" + NORMAL_DIRTINESS)
    finally:
        ctl.close()
    write_pin("")
    print("unpinned")
    return 0


def newip(lock):
    unpin()
    ctl = Control()
    try:
        ctl.cmd("SIGNAL NEWNYM")
    finally:
        ctl.close()
    return pin() if lock else 0


def ensure():
    if os.environ.get("IPLOCK", "1") != "1":
        return 0
    if os.path.exists(PIN_FILE):
        if exit_ip():
            print("pin ok")
            return 0
        print("pinned relay unreachable; choosing a new one")
        unpin()
    return pin()


def main():
    action = sys.argv[1] if len(sys.argv) > 1 else "status"
    if action == "ensure":
        return ensure()
    if action == "pin":
        return pin()
    if action == "unpin":
        return unpin()
    if action == "newip":
        return newip(len(sys.argv) > 2 and sys.argv[2] == "lock")
    if action == "status":
        try:
            print(open(PIN_FILE).read().strip())
        except OSError:
            print("")
        return 0
    print(__doc__)
    return 64


if __name__ == "__main__":
    sys.exit(main())
