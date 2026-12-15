"""Start the service, and if it dies on the way up, say why over HTTP.

A container that exits on boot — a malformed secret, a refused database
address — is otherwise visible only in Cloudflare's log, and the Worker in
front of it can report nothing but "exit code 1". So this runs uvicorn as a
child, passes its output through unchanged, and if it exits with an error it
answers every request for one minute with 503 and the LAST line of the error:
the line that names the problem. Then it exits, so the next request starts the
service afresh and picks up whatever was fixed in the meantime.

The line is scrubbed of anything shaped like a connection string or a
password before it is shown, because a refused address is the commonest cause
and the address carries the database password.
"""
import collections
import http.server
import os
import re
import subprocess
import sys
import threading
import time

PORT = int(os.environ.get("PORT", "8080"))
WORKERS = os.environ.get("WEB_CONCURRENCY", "1")
SHOW_FOR_SECONDS = 60

cmd = [sys.executable, "-m", "uvicorn", "app.main:app",
       "--host", "0.0.0.0", "--port", str(PORT), "--workers", WORKERS]
child = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         text=True, bufsize=1)
tail = collections.deque(maxlen=40)
for line in child.stdout:
    sys.stdout.write(line)
    sys.stdout.flush()
    tail.append(line.rstrip("\n"))
code = child.wait()
if code == 0:
    sys.exit(0)


def reason():
    lines = [l for l in tail if l.strip()]
    # The exception line: "SomeError: message", the last one in the output.
    pick = next((l for l in reversed(lines)
                 if re.match(r"^[A-Za-z_][\w.]*(Error|Exception|Missing)\b.*:", l.strip())),
                lines[-1] if lines else f"exited with code {code}")
    pick = re.sub(r"postgres(ql)?://\S+", "postgres://<hidden>", pick)
    pick = re.sub(r"(password|secret|key)=\S+", r"\1=<hidden>", pick, flags=re.I)
    return pick.strip()[:600]


body = ("BOOT FAILED: " + reason()).encode()


class Handler(http.server.BaseHTTPRequestHandler):
    # HTTP/1.1 with a length: Cloudflare's hop to the container does not
    # reliably read an HTTP/1.0 answer that ends by closing the connection.
    protocol_version = "HTTP/1.1"

    def _answer(self):
        self.send_response(503)
        self.send_header("content-type", "text/plain; charset=utf-8")
        self.send_header("x-edusoft-boot-failed", "1")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    do_GET = do_POST = do_HEAD = do_PUT = do_DELETE = do_PATCH = _answer

    def log_message(self, *a):
        pass


server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
time.sleep(SHOW_FOR_SECONDS)
sys.exit(code)
