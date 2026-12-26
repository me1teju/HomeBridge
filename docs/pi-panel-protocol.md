# Front panel protocol (version 1)

The one shared description of what the ESP32 front panel, the Pi's panel bridge and the kiosk
web page say to each other. Change all three together with this file.

## ESP32 to Pi (USB serial)

- 115200 baud, the board's **COM/UART** port.
- One JSON object per line, ending with `\n`, at most 200 characters.

| When | Line |
|---|---|
| At start, then every 3 s | `{"ev":"state","fw":"1.0","card":"F1929821"}` or `"card":null` |
| Card put in | `{"ev":"card_in","uid":"F1929821"}` |
| Card gone for about 1 s | `{"ev":"card_out"}` |
| Button pressed | `{"ev":"key","k":"up"}` |

- `uid` and `card`: capital hex, exactly 8 or 14 characters (the server's rule).
- `k`: `up`, `down`, `ok`, `back`, `service`. Kept for a later keypad: `0`-`9`, `*`, `#`.
- One line per press, no auto-repeat. Buttons are debounced (at least 30 ms).
- A different card swapped in always sends `card_out` first, then `card_in`.

## Bridge to web page (WebSocket)

- `ws://127.0.0.1:8765` only, never on the network.
- The same messages as above, plus `{"ev":"panel","connected":true}` or `false`.
- On a new connection the bridge sends `panel` first, then the last `state` if it has one.
- The bridge drops lines that are not valid JSON or do not match the tables above
  (the ESP32 also prints start-up text when it boots).

## Web page to bridge

`{"cmd":"restart"}` ("Restart kiosk" on the service screen). Nothing else is accepted, and the
bridge only restarts the computer when started with `--allow-restart` (on the Pi).

## Who decides what

- The ESP32 reports only. It holds no secrets and never goes online.
- The bridge finds the panel by its USB ID and `state` lines, never by port order.
  If no `state` line arrives for 10 s, it reports `connected:false`.
- The page treats `state` as the truth: if its card differs from what it last saw, it acts as
  if it received `card_out` and/or `card_in`.

## Not yet
Messages from the Pi to the ESP32 (for example the box lock).
