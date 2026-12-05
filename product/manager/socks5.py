"""Authenticated SOCKS5 front door for "use your own browser".

The listener is the only published port. The profile is chosen by the SOCKS5
username; the password is the manager token. Once authenticated, the client's
own SOCKS CONNECT is forwarded verbatim to that profile's Tor, so the tunnel is
transparent and runs at Tor's native speed.
"""
import asyncio
import hmac
import logging
import time

log = logging.getLogger("manager.socks")

START_LOCK = asyncio.Lock()      # one start-or-create at a time, per process
HEARTBEAT_SECONDS = 15           # keeps the ephemeral wiper away while in use


async def _pump(src, dst):
    """Copy bytes one way; on EOF half-close dst so the peer can still reply."""
    try:
        while True:
            data = await src.read(65536)
            if not data:
                break
            dst.write(data)
            await dst.drain()
    except (ConnectionError, asyncio.IncompleteReadError):
        pass
    finally:
        try:
            dst.write_eof()
        except Exception:  # noqa: BLE001
            pass


async def _fail(writer, rep):
    """Best-effort SOCKS5 failure reply, then close."""
    try:
        writer.write(b"\x05" + bytes([rep]) + b"\x00\x01\x00\x00\x00\x00\x00\x00")
        await writer.drain()
    except Exception:  # noqa: BLE001
        pass


async def _handshake(reader, writer, store, token):
    """Negotiate method 0x02 and run RFC1929 auth. Returns a profile id or None."""
    ver, nmethods = await reader.readexactly(2)
    if ver != 5:
        return None
    methods = await reader.readexactly(nmethods)
    if 0x02 not in methods:
        writer.write(b"\x05\xff")
        await writer.drain()
        return None
    writer.write(b"\x05\x02")
    await writer.drain()

    ver, ulen = await reader.readexactly(2)
    if ver != 1:
        return None
    uname = await reader.readexactly(ulen)
    plen = (await reader.readexactly(1))[0]
    passwd = await reader.readexactly(plen)

    pid = uname.decode(errors="replace")
    ok = store.get(pid) is not None and hmac.compare_digest(passwd, token.encode())
    if not ok:
        writer.write(b"\x01\x01")
        await writer.drain()
        log.warning("socks auth failed for profile %r", pid)
        return None
    writer.write(b"\x01\x00")
    await writer.drain()
    return pid


async def _touch(store, pid):
    while True:
        await asyncio.sleep(HEARTBEAT_SECONDS)
        p = store.get(pid)
        if p is None:
            return
        p["last_heartbeat"] = int(time.time())
        store.save()


async def _handle(reader, writer, store, ops, token):
    beat = None
    tor_writer = None
    try:
        pid = await _handshake(reader, writer, store, token)
        if pid is None:
            return

        async with START_LOCK:
            p = store.get(pid)
            if p is None:
                await _fail(writer, 0x07)
                return
            if await asyncio.to_thread(ops.state, pid) != "running":
                await asyncio.to_thread(ops.ensure_running, pid, p["fp"], p.get("iplock", True))
            p["last_heartbeat"] = int(time.time())
            store.save()
        beat = asyncio.create_task(_touch(store, pid))

        try:
            tor_reader, tor_writer = await asyncio.open_connection(f"bl-{pid}", 9050)
        except OSError as e:
            log.warning("socks upstream unreachable for %s: %s", pid, e)
            await _fail(writer, 0x01)
            return

        tor_writer.write(b"\x05\x01\x00")
        await tor_writer.drain()
        try:
            greeting = await tor_reader.readexactly(2)
        except asyncio.IncompleteReadError:
            greeting = b""
        if greeting != b"\x05\x00":
            log.warning("socks upstream rejected no-auth for %s", pid)
            await _fail(writer, 0x01)
            return

        await asyncio.gather(
            _pump(reader, tor_writer),
            _pump(tor_reader, writer),
        )
    except (asyncio.IncompleteReadError, ConnectionError):
        pass
    except Exception as e:  # noqa: BLE001
        log.warning("socks connection error: %s", e)
    finally:
        if beat:
            beat.cancel()
        for w in (writer, tor_writer):
            if w is not None:
                try:
                    w.close()
                except Exception:  # noqa: BLE001
                    pass


async def start(store, ops, token, bind="0.0.0.0", port=8091):
    async def handle(reader, writer):
        await _handle(reader, writer, store, ops, token)

    server = await asyncio.start_server(handle, bind, port, backlog=128)
    log.info("socks5 listening on %s:%d", bind, port)
    return server