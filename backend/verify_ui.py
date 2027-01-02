"""Exercise the built site against a disposable, deterministic preview."""

import os
import socket
import subprocess
import threading
import time
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn

from corrections import CorrectionStore
from preview import create_app

FRONTEND = Path(__file__).resolve().parents[1] / "frontend"


def verify():
    with TemporaryDirectory() as tmp, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{sock.getsockname()[1]}"
        database = Path(tmp) / "reports.db"
        CorrectionStore.initialize(database)
        app = create_app(
            FRONTEND / "dist",
            database,
            clock=lambda: datetime(2027, 1, 2, tzinfo=UTC),
        )
        # The Windows proactor can raise WinError 10054 during shutdown when
        # the browser drops a connection. This worker handles only sockets.
        loop = "asyncio:SelectorEventLoop" if os.name == "nt" else "auto"
        server = uvicorn.Server(uvicorn.Config(app, log_level="error", loop=loop))
        worker = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        worker.start()
        try:
            deadline = time.monotonic() + 10
            while not server.started:
                if not worker.is_alive() or time.monotonic() >= deadline:
                    raise RuntimeError("Preview did not start")
                time.sleep(0.05)
            subprocess.run(
                ["node", "verify.mjs"],
                cwd=FRONTEND,
                env={**os.environ, "PREVIEW_URL": url},
                check=True,
                timeout=120,
            )
        finally:
            server.should_exit = True
            worker.join(timeout=5)


if __name__ == "__main__":
    verify()
