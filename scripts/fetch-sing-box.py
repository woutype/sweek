#!/usr/bin/env python3
"""
Downloads official sing-box binaries for Linux (x86_64) and Windows (x86_64)
into src-tauri/binaries/ so Sweek compiles as a 100% self-contained portable app
with zero runtime downloads.
"""
import io
import os
import shutil
import stat
import tarfile
import urllib.request
import zipfile

VERSION = "1.14.8"
LINUX_URL = f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-linux-amd64.tar.gz"
WINDOWS_URL = f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-windows-amd64.zip"

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN_DIR = os.path.join(ROOT, "src-tauri", "binaries")

def download_bytes(url: str) -> bytes:
    print(f"Downloading {url} ...")
    req = urllib.request.Request(url, headers={"User-Agent": "Sweek-Builder/0.1"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()

def main() -> None:
    os.makedirs(BIN_DIR, exist_ok=True)

    linux_dst = os.path.join(BIN_DIR, "sing-box-x86_64-unknown-linux-gnu")
    if not os.path.exists(linux_dst):
        raw = download_bytes(LINUX_URL)
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
            for member in tf.getmembers():
                if member.name.endswith("/sing-box") or member.name == "sing-box":
                    extracted = tf.extractfile(member)
                    assert extracted is not None
                    with open(linux_dst, "wb") as f:
                        shutil.copyfileobj(extracted, f)
                    os.chmod(
                        linux_dst,
                        os.stat(linux_dst).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH,
                    )
                    print(f"Saved {linux_dst}")
                    break
    else:
        print(f"Already exists: {linux_dst}")

    win_msvc_dst = os.path.join(BIN_DIR, "sing-box-x86_64-pc-windows-msvc.exe")
    win_gnu_dst = os.path.join(BIN_DIR, "sing-box-x86_64-pc-windows-gnu.exe")
    if not os.path.exists(win_msvc_dst):
        raw = download_bytes(WINDOWS_URL)
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            for name in zf.namelist():
                if name.endswith("/sing-box.exe") or name == "sing-box.exe":
                    with zf.open(name) as src, open(win_msvc_dst, "wb") as dst:
                        shutil.copyfileobj(src, dst)
                    shutil.copy2(win_msvc_dst, win_gnu_dst)
                    print(f"Saved {win_msvc_dst} and {win_gnu_dst}")
                    break
    else:
        if not os.path.exists(win_gnu_dst):
            shutil.copy2(win_msvc_dst, win_gnu_dst)
        print(f"Already exists: {win_msvc_dst}")

if __name__ == "__main__":
    main()
