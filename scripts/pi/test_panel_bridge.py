"""Run from this folder:  python -m unittest test_panel_bridge"""
import json
import unittest

import panel_bridge

# Recorded from the Wokwi simulation, plus the start-up noise a real board prints.
RECORDED = """ESP-ROM:esp32s3-20210327
{"ev":"state","fw":"1.0","card":null}
{"ev":"key","k":"up"}
{"ev":"card_in","uid":"F1929821"}
{"ev":"state","fw":"1.0","card":"F1929821"}
{"ev":"card_out"}
{"ev":"card_in","uid":"04112233445566"}"""


class ParseTest(unittest.TestCase):
    def test_recorded_lines(self):
        kinds = [m["ev"] for m in map(panel_bridge.parse, RECORDED.splitlines()) if m]
        self.assertEqual(kinds, ["state", "key", "card_in", "state", "card_out", "card_in"])

    def test_bad_lines_are_dropped(self):
        for line in [
            "",
            "hello",
            "[1]",
            '{"ev":"card_in","uid":"f1929821"}',
            '{"ev":"card_in","uid":"F192982"}',
            '{"ev":"key","k":"reboot"}',
            '{"ev":"key","k":["up"]}',
            '{"ev":"state","card":null}',
            '{"ev":"panel","connected":true}',
            json.dumps({"ev": "key", "k": "up", "x": "y" * 300}),
        ]:
            self.assertIsNone(panel_bridge.parse(line), line)

    def test_nothing_counts_before_the_first_state(self):
        bridge = panel_bridge.Bridge()
        bridge.handle({"ev": "card_in", "uid": "F1929821"})
        self.assertFalse(bridge.connected)
        bridge.handle({"ev": "state", "fw": "1.0", "card": None})
        bridge.handle({"ev": "card_in", "uid": "F1929821"})
        self.assertEqual(bridge.state["card"], "F1929821")


if __name__ == "__main__":
    unittest.main()
