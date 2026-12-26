#!/usr/bin/env python3
"""A pretend front panel for testing on a Windows laptop. Closing it is like unplugging it.

  python fake_panel.py CARDNUMBER [SECOND_CARDNUMBER]
"""
import json
import msvcrt
import re
import socket
import sys
import time

HELP = """
  C          put the card in / take it out
  W          swap to the second card (quick swap)
  Arrows     UP / DOWN
  Enter      OK
  Backspace  BACK
  S          service button
  Q          quit (same as unplugging the panel)
"""


def main():
    cards = [c.replace(":", "").replace(" ", "").upper() for c in sys.argv[1:3]]
    if not cards or not all(re.fullmatch(r"[0-9A-F]{8}([0-9A-F]{6})?", c) for c in cards):
        sys.exit("Give a card number: 8 or 14 characters, 0-9 and A-F.")

    server = socket.create_server(("127.0.0.1", 8766))
    server.settimeout(0.5)
    print("Waiting for the bridge...  (Ctrl+C to stop)")
    link = None
    while link is None:
        try:
            link, _ = server.accept()
        except socket.timeout:
            pass
    print("Bridge connected." + HELP)

    card = None

    def send(**msg):
        link.sendall((json.dumps(msg, separators=(",", ":")) + "\n").encode())
        if msg["ev"] != "state":
            print("sent", msg)

    last_state = 0.0
    while True:
        if time.monotonic() - last_state >= 3:
            send(ev="state", fw="fake", card=card)
            last_state = time.monotonic()
        if not msvcrt.kbhit():
            time.sleep(0.02)
            continue
        key = msvcrt.getwch()
        if key in ("\x00", "\xe0"):
            name = {"H": "up", "P": "down"}.get(msvcrt.getwch())
            if name:
                send(ev="key", k=name)
        elif key == "\r":
            send(ev="key", k="ok")
        elif key == "\b":
            send(ev="key", k="back")
        elif key.lower() == "s":
            send(ev="key", k="service")
        elif key.lower() == "c":
            if card:
                card = None
                send(ev="card_out")
            else:
                card = cards[0]
                send(ev="card_in", uid=card)
        elif key.lower() == "w" and len(cards) == 2:
            if card:
                send(ev="card_out")
            card = cards[1] if card == cards[0] else cards[0]
            send(ev="card_in", uid=card)
        elif key.lower() == "q":
            return


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, ConnectionError):
        pass
