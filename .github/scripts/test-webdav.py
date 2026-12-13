#!/usr/bin/env python3
"""Local WebDAV collection and mock account service for the iOS simulator."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
import json
import base64
import sys


class FixtureState:
    files: dict[str, bytes] = {}
    dav_gets = 0
    dav_puts = 0
    repo_gets = 0
    repo_puts = 0
    qr_creates = 0
    qr_polls = 0
    profile_gets = 0
    allow_qr_approval = False


class QuietHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def reply(self, status: int, body: bytes = b"", content_type: str = "application/json") -> None:
        self.send_response(status)
        if body:
            self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def json_reply(self, status: int, value: object) -> None:
        self.reply(status, json.dumps(value, separators=(",", ":")).encode())

    def log_message(self, _format: str, *_args: object) -> None:
        return


class Collection(QuietHandler):
    def authorized(self) -> bool:
        expected = "Basic " + base64.b64encode(b"fixture-user:disposable-dav-password").decode()
        if self.headers.get("Authorization") == expected:
            return True
        self.reply(401)
        self.close_connection = True
        return False

    def do_GET(self) -> None:
        if not self.authorized():
            return
        FixtureState.dav_gets += 1
        body = FixtureState.files.get(self.path)
        if body is None:
            self.reply(404)
            return
        self.reply(200, body)

    def do_PUT(self) -> None:
        if not self.authorized():
            return
        FixtureState.dav_puts += 1
        FixtureState.files[self.path] = self.rfile.read(int(self.headers["Content-Length"]))
        self.reply(201)

    def do_DELETE(self) -> None:
        if not self.authorized():
            return
        FixtureState.files.pop(self.path, None)
        self.reply(204)

    def do_OPTIONS(self) -> None:
        if not self.authorized():
            return
        self.reply(200)


class AccountService(QuietHandler):
    token = "ios-simulator-test-session"

    def authorized(self) -> bool:
        return self.headers.get("Authorization") == f"Bearer {self.token}"

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        if path == "/__test/approve-qr":
            FixtureState.allow_qr_approval = True
            self.json_reply(200, {"ok": True})
            return
        if path != "/v1/auth/qr/create":
            self.json_reply(404, {"error": "not_found"})
            return
        FixtureState.qr_creates += 1
        self.json_reply(
            200,
            {
                "ok": True,
                "qr_id": "ios-simulator-login",
                "poll_secret": "ios-simulator-poll-secret",
                "qr_payload": "yunshu://ios-simulator-test-login",
                "expires_in": 180,
            },
        )

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if path == "/__test/stats":
            self.json_reply(200, {"davGets": FixtureState.dav_gets, "davPuts": FixtureState.dav_puts,
                                  "repoGets": FixtureState.repo_gets, "repoPuts": FixtureState.repo_puts,
                                  "qrCreates": FixtureState.qr_creates, "qrPolls": FixtureState.qr_polls,
                                  "profileGets": FixtureState.profile_gets})
            return
        if path == "/v1/auth/qr/poll":
            FixtureState.qr_polls += 1
            if FixtureState.qr_creates == 0:
                self.json_reply(400, {"error": "login_not_started"})
            elif FixtureState.allow_qr_approval:
                self.json_reply(200, {"status": "approved", "access_token": self.token, "expires_in": 3600,
                                      "user": {"id": "ios-simulator-test-user", "phone": "13800000000", "password_set": True}})
            else:
                self.json_reply(200, {"status": "pending", "expires_in": 180})
            return
        if not self.authorized():
            self.json_reply(401, {"error": "unauthorized"})
            return
        if path == "/v1/me":
            FixtureState.profile_gets += 1
            self.json_reply(200, {"id": "ios-simulator-test-user", "phone": "13800000000",
                                  "password_set": True, "relay_allowed": False})
            return
        if path.startswith("/v1/repo/"):
            FixtureState.repo_gets += 1
            body = FixtureState.files.get(path)
            if body is None:
                self.reply(404)
            else:
                self.reply(200, body)
            return
        self.json_reply(404, {"error": "not_found"})

    def do_PUT(self) -> None:
        if urlsplit(self.path).path.startswith("/v1/repo/"):
            FixtureState.repo_puts += 1
        if not self.authorized():
            self.json_reply(401, {"error": "unauthorized"})
            return
        if not urlsplit(self.path).path.startswith("/v1/repo/"):
            self.json_reply(404, {"error": "not_found"})
            return
        FixtureState.files[urlsplit(self.path).path] = self.rfile.read(int(self.headers["Content-Length"]))
        self.reply(201)


if len(sys.argv) != 5:
    raise SystemExit("usage: test-webdav.py DAV_PORT_FILE BIND_ADDRESS AUTH_PORT_FILE LOCAL_AUTH_PORT_FILE")

dav_path, bind_address, auth_path, local_auth_path = sys.argv[1:]
dav_server = ThreadingHTTPServer((bind_address, 0), Collection)
auth_server = ThreadingHTTPServer((bind_address, 0), AccountService)
local_auth_server = ThreadingHTTPServer(("127.0.0.1", 0), AccountService)
dav_server.daemon_threads = True
auth_server.daemon_threads = True
local_auth_server.daemon_threads = True
Path(dav_path).write_text(str(dav_server.server_port))
Path(auth_path).write_text(str(auth_server.server_port))
Path(local_auth_path).write_text(str(local_auth_server.server_port))
Thread(target=dav_server.serve_forever, daemon=True).start()
Thread(target=local_auth_server.serve_forever, daemon=True).start()
auth_server.serve_forever()
