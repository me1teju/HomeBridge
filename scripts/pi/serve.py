#!/usr/bin/env python3
"""Serves the built kiosk page on this computer only (127.0.0.1).

  python serve.py FOLDER [PORT]
"""
import functools
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class AppHandler(SimpleHTTPRequestHandler):
    def send_head(self):
        # The app is one page: every address that isn't a file gets index.html.
        if not os.path.isfile(self.translate_path(self.path)):
            self.path = "/index.html"
        return super().send_head()

    def end_headers(self):
        # Built files have their contents in their names, so they never change. The rest may.
        fresh = not self.path.startswith("/_expo/")
        self.send_header("Cache-Control", "no-store" if fresh else "public, max-age=31536000, immutable")
        super().end_headers()

    def log_message(self, *args):
        pass  # nothing should grow forever on the Pi


def main():
    folder = sys.argv[1]
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8080
    if not os.path.isfile(os.path.join(folder, "index.html")):
        sys.exit(f"No index.html in {folder}")
    handler = functools.partial(AppHandler, directory=folder)
    with ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        print(f"serving {folder} on http://localhost:{port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
