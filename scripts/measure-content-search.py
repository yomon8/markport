#!/usr/bin/env python3
"""Exercise a streaming search on a disposable large Git repository (Linux).

Run after make build VERSION=dev. By default this needs 300k inodes and
roughly 1.3 GiB of free temporary space. Timings exclude fixture setup.
"""
import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import urllib.request


def measure(binary, root, count, file_size, tracked):
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(XDG_CACHE_HOME=str(root / ".git" / "perf-cache"),
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
    subprocess.run(["git", "init", "-q", str(root)], check=True, env=env)
    ordinary = b"ordinary text\n".ljust(file_size, b" ")
    targets = []
    for i in range(count):
        folder = root / f"dir-{i // 1000:06d}"
        if i % 1000 == 0:
            folder.mkdir()
        path = folder / f"file-{i:09d}.txt"
        if i in (0, count - 1):
            targets.append(path.relative_to(root).as_posix())
            path.write_bytes(b"unique-needle\n")
        else:
            path.write_bytes(ordinary)

    if tracked:
        subprocess.run(["git", "-C", str(root), "add", "-f", "."], check=True, env=env)
        # Tracked matches must remain visible even if a rule matches them.
        exclude = root / ".git" / "info" / "exclude"
        exclude.parent.mkdir(exist_ok=True)
        exclude.write_text("\n".join(targets) + "\n")

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    process = subprocess.Popen([binary, str(root), "--port", str(port)],
                               stdout=subprocess.DEVNULL, env=env)
    try:
        for _ in range(100):
            try:
                with urllib.request.urlopen(base + "/api/instance", timeout=5):
                    break
            except OSError:
                if process.poll() is not None:
                    raise RuntimeError("server exited")
                time.sleep(0.05)
        else:
            raise RuntimeError("server startup timed out")
        start = time.perf_counter()
        found = []
        first = None
        progress = 0
        with urllib.request.urlopen(base + "/api/content-search?stream=1&q=unique-needle", timeout=60) as response:
            for line in response:
                event = json.loads(line)
                if event["type"] == "progress":
                    progress += 1
                if event["type"] == "matches":
                    if first is None:
                        first = time.perf_counter() - start
                    found.extend(m["path"] for m in event["matches"])
        elapsed = time.perf_counter() - start
        if event["type"] != "done" or event["filesScanned"] != count or found != targets:
            raise RuntimeError((event, found))
        status = Path(f"/proc/{process.pid}/status").read_text().splitlines()
        peak = next(int(line.split()[1]) for line in status if line.startswith("VmHWM:"))
        print(json.dumps({"files": count, "tracked": tracked, "bytes": event["bytesRead"], "progress_events": progress,
                          "first_match_s": first, "total_s": elapsed, "peak_rss_kib": peak, "matches": found}))
    finally:
        process.terminate()
        process.wait(timeout=15)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", default="./dist/markport")
    parser.add_argument("--files", type=int, default=300000)
    parser.add_argument("--file-size", type=int, default=256)
    parser.add_argument("--tracked", action="store_true", help="stage all fixture files before measuring")
    args = parser.parse_args()
    if args.files < 2 or not 14 <= args.file_size <= 10 << 20:
        parser.error("select at least two files with sizes between 14 bytes and 10 MiB")
    with tempfile.TemporaryDirectory(prefix="markport-large-search-") as directory:
        measure(args.binary, Path(directory), args.files, args.file_size, args.tracked)
