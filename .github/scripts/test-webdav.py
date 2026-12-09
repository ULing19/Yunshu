#!/usr/bin/env python3
"""A local, in-memory WebDAV collection for the simulator integration check."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import sys


class Collection(BaseHTTPRequestHandler):
    files = {}

    def do_GET(self):
        body = self.files.get(self.path)
        if body is None:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_PUT(self):
        self.files[self.path] = self.rfile.read(int(self.headers["Content-Length"]))
        self.send_response(201)
        self.end_headers()

    def do_DELETE(self):
        self.files.pop(self.path, None)
        self.send_response(204)
        self.end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()


with HTTPServer((sys.argv[2], 0), Collection) as server:
    Path(sys.argv[1]).write_text(str(server.server_port))
    server.serve_forever()
