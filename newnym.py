#!/usr/bin/env python3
"""Ask tor for a new circuit (SIGNAL NEWNYM) via the control port."""
import os
import socket
import sys
import time

session = os.environ.get("SESSION", "s1")
cookie_path = f"/var/lib/tor-{session}/control_auth_cookie"

try:
    cookie = open(cookie_path, "rb").read().hex()
except OSError as exc:
    sys.exit(f"cannot read control cookie: {exc}")

with socket.create_connection(("127.0.0.1", 9051), timeout=10) as sock:
    sock.sendall(f"AUTHENTICATE {cookie}\r\nSIGNAL NEWNYM\r\nQUIT\r\n".encode())
    time.sleep(0.5)
    print(sock.recv(4096).decode(errors="replace").strip())
