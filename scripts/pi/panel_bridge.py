#!/usr/bin/env python3
"""Passes the front panel's messages (USB serial) to the kiosk page (WebSocket).

See docs/pi-panel-protocol.md. Listens on 127.0.0.1 only.

  python panel_bridge.py                                 find the ESP32 on USB
  python panel_bridge.py --port socket://127.0.0.1:8766  use fake_panel.py
"""
import argparse
import asyncio
import json
import re
import subprocess
import time

import serial
from serial.tools import list_ports
from websockets.asyncio.server import broadcast, serve
from websockets.exceptions import ConnectionClosed

UID = re.compile(r"[0-9A-F]{8}([0-9A-F]{6})?")
KEYS = {"up", "down", "ok", "back", "service", *"0123456789*#"}
# USB-to-serial chips used on ESP32-S3 boards' COM/UART port (WCH, Silicon Labs), and Espressif.
USB_IDS = {(0x1A86, 0x55D3), (0x1A86, 0x7523), (0x10C4, 0xEA60), (0x303A, 0x1001)}
SILENCE_S = 10
MAX_LINE = 200


def parse(line: str):
    """The message as a dict if the line follows the protocol, else None."""
    if len(line) > MAX_LINE:
        return None
    try:
        msg = json.loads(line)
    except (ValueError, RecursionError):
        return None
    if not isinstance(msg, dict):
        return None

    def is_uid(value):
        return isinstance(value, str) and UID.fullmatch(value) is not None

    ev = msg.get("ev")
    if ev == "state" and isinstance(msg.get("fw"), str) and "card" in msg:
        if msg["card"] is None or is_uid(msg["card"]):
            return {"ev": "state", "fw": msg["fw"], "card": msg["card"]}
    elif ev == "card_in" and is_uid(msg.get("uid")):
        return {"ev": "card_in", "uid": msg["uid"]}
    elif ev == "card_out":
        return {"ev": "card_out"}
    elif ev == "key" and isinstance(msg.get("k"), str) and msg["k"] in KEYS:
        return {"ev": "key", "k": msg["k"]}
    return None


class Bridge:
    def __init__(self, allow_restart=False):
        self.allow_restart = allow_restart
        self.clients = set()
        self.connected = False
        self.state = None

    def send(self, msg):
        broadcast(self.clients, json.dumps(msg))

    def set_connected(self, on):
        if on == self.connected:
            return
        self.connected = on
        if not on:
            self.state = None
        print("panel connected" if on else "panel disconnected", flush=True)
        self.send({"ev": "panel", "connected": on})

    def handle(self, msg):
        """A valid message from the panel."""
        if msg["ev"] == "state":
            self.state = msg
            self.set_connected(True)
        elif not self.connected:
            return  # nothing counts before the first state line
        elif msg["ev"] == "card_in" and self.state:
            self.state = {**self.state, "card": msg["uid"]}
        elif msg["ev"] == "card_out" and self.state:
            self.state = {**self.state, "card": None}
        self.send(msg)

    def command(self, message):
        """The only thing the page may ask for: restart the Pi."""
        try:
            wanted = json.loads(message) == {"cmd": "restart"}
        except (ValueError, RecursionError):
            return
        if not wanted:
            return
        print("restart requested", flush=True)
        if self.allow_restart:
            subprocess.run(["sudo", "-n", "systemctl", "reboot"], check=False)

    async def client(self, ws):
        try:
            await ws.send(json.dumps({"ev": "panel", "connected": self.connected}))
            if self.state:
                await ws.send(json.dumps(self.state))
            self.clients.add(ws)
            async for message in ws:
                self.command(message)
        except ConnectionClosed:
            pass
        finally:
            self.clients.discard(ws)


def candidates(port):
    """Ports to try: the one given, or every USB port that looks like an ESP32."""
    if port:
        return [port]
    return [p.device for p in list_ports.comports() if (p.vid, p.pid) in USB_IDS]


def open_port(name):
    link = serial.serial_for_url(name, baudrate=115200, timeout=0.2, do_not_open=True)
    # Leave these off, or opening the port restarts the ESP32.
    link.dtr = False
    link.rts = False
    link.open()
    return link


async def read_panel(bridge, port):
    while True:
        for name in candidates(port):
            try:
                link = await asyncio.to_thread(open_port, name)
            except (OSError, serial.SerialException):
                continue
            try:
                buffer = b""
                last_state = time.monotonic()
                while time.monotonic() - last_state < SILENCE_S:
                    buffer += await asyncio.to_thread(link.read, max(1, link.in_waiting))
                    *lines, buffer = buffer.split(b"\n")
                    buffer = buffer[-MAX_LINE * 2:]
                    for raw in lines:
                        msg = parse(raw.decode("ascii", "replace").strip())
                        if msg:
                            if msg["ev"] == "state":
                                last_state = time.monotonic()
                            bridge.handle(msg)
            except (OSError, serial.SerialException):
                pass
            finally:
                link.close()
                bridge.set_connected(False)
        await asyncio.sleep(1)


def local_origins():
    # Only pages served by this computer may listen (any port).
    return [re.compile(r"http://(localhost|127\.0\.0\.1)(:\d+)?")]


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", help="serial port or pyserial URL (default: find by USB ID)")
    parser.add_argument("--allow-restart", action="store_true", help="on the Pi: let the page restart it")
    args = parser.parse_args()
    bridge = Bridge(args.allow_restart)
    async with serve(bridge.client, "127.0.0.1", 8765, origins=local_origins()):
        print("bridge ready on ws://127.0.0.1:8765", flush=True)
        await read_panel(bridge, args.port)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
