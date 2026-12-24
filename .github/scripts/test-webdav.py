#!/usr/bin/env python3
"""Local WebDAV collection and mock account service for the iOS simulator."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from threading import Thread
from urllib.parse import parse_qs, urlsplit
import json
import base64
import hmac
import sys
import time


class FixtureServer(ThreadingHTTPServer):
    def server_bind(self) -> None:
        # The simulator connects by IP. Reverse DNS can stall all three listeners on CI.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


class FixtureState:
    files: dict[str, bytes] = {}
    dav_gets = 0
    dav_puts = 0
    repo_gets = 0
    repo_puts = 0
    qr_creates = 0
    qr_polls = 0
    qr_pending_responses = 0
    qr_approved_responses = 0
    profile_gets = 0
    allow_qr_approval = False
    qr_sessions: dict[str, str] = {}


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
        challenge_number = FixtureState.qr_creates
        qr_id = f"ios-simulator-login-{challenge_number}"
        poll_secret = f"ios-simulator-poll-secret-{challenge_number}"
        FixtureState.qr_sessions[qr_id] = poll_secret
        self.json_reply(
            200,
            {
                "ok": True,
                "qr_id": qr_id,
                "poll_secret": poll_secret,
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
                                  "qrPendingResponses": FixtureState.qr_pending_responses,
                                  "qrApprovedResponses": FixtureState.qr_approved_responses,
                                  "profileGets": FixtureState.profile_gets})
            return
        if path == "/v1/auth/qr/poll":
            query = parse_qs(urlsplit(self.path).query)
            qr_id = query.get("id", [""])[0]
            poll_secret = query.get("secret", [""])[0]
            expected_secret = FixtureState.qr_sessions.get(qr_id, "")
            if not expected_secret or not hmac.compare_digest(poll_secret, expected_secret):
                self.json_reply(401, {"error": "unauthorized"})
                return
            FixtureState.qr_polls += 1
            if FixtureState.allow_qr_approval:
                FixtureState.qr_approved_responses += 1
                self.json_reply(200, {"status": "approved", "access_token": self.token, "expires_in": 3600,
                                      "user": {"id": "ios-simulator-test-user", "phone": "13800000000", "password_set": True}})
            else:
                FixtureState.qr_pending_responses += 1
                self.json_reply(200, {"status": "pending", "expires_in": 180})
            return
        if not self.authorized():
            self.json_reply(401, {"error": "unauthorized"})
            return
        if path == "/v1/me":
            FixtureState.profile_gets += 1
            # Account-enabled clients require the same-account pairing lease on
            # every authenticated profile refresh, including after app resume.
            pairing_lease = {
                "account_id": "ios-simulator-test-user",
                "current": "11" * 32,
                "previous": "22" * 32,
                "expires_at": int(time.time() * 1000) + 120_000,
            }
            self.json_reply(200, {"id": "ios-simulator-test-user", "phone": "13800000000",
                                  "password_set": True, "relay_allowed": False,
                                  "pairing_lease": pairing_lease})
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
dav_server = FixtureServer((bind_address, 0), Collection)
auth_server = FixtureServer((bind_address, 0), AccountService)
local_auth_server = FixtureServer(("127.0.0.1", 0), AccountService)
Path(dav_path).write_text(str(dav_server.server_port))
Path(auth_path).write_text(str(auth_server.server_port))
Path(local_auth_path).write_text(str(local_auth_server.server_port))
Thread(target=dav_server.serve_forever, daemon=True).start()
Thread(target=local_auth_server.serve_forever, daemon=True).start()
auth_server.serve_forever()
