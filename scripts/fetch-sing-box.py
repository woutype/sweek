#!/usr/bin/env python3
"""
Downloads official sing-box binaries for Linux (x86_64), Windows (x86_64),
and macOS (arm64 + x86_64) into src-tauri/binaries/ so Sweek compiles as
a 100% self-contained portable app with zero runtime downloads.
"""
import io
import os
import shutil
import stat
import sys
import tarfile
import urllib.request
import zipfile

VERSION = "1.14.8"
LINUX_URL = f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-linux-amd64.tar.gz"
WINDOWS_URL = f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-windows-amd64.zip"
MACOS_ARM64_URL = f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-darwin-arm64.tar.gz"
MACOS_AMD64_URL = f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-darwin-amd64.tar.gz"

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN_DIR = os.path.join(ROOT, "src-tauri", "binaries")


def download_bytes(url: str) -> bytes:
    print(f"Downloading {url} ...")
    req = urllib.request.Request(url, headers={"User-Agent": "Sweek-Builder/0.2"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def extract_tar_binary(url: str, dst: str) -> None:
    if os.path.exists(dst):
        print(f"Already exists: {dst}")
        return
    raw = download_bytes(url)
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
        for member in tf.getmembers():
            if member.name.endswith("/sing-box") or member.name == "sing-box":
                extracted = tf.extractfile(member)
                assert extracted is not None
                with open(dst, "wb") as f:
                    shutil.copyfileobj(extracted, f)
                os.chmod(
                    dst,
                    os.stat(dst).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH,
                )
                print(f"Saved {dst}")
                break


def main() -> None:
    os.makedirs(BIN_DIR, exist_ok=True)
    only_macos = "--macos" in sys.argv

    if not only_macos:
        extract_tar_binary(LINUX_URL, os.path.join(BIN_DIR, "sing-box-x86_64-unknown-linux-gnu"))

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

    if only_macos or sys.platform == "darwin" or "--all" in sys.argv:
        extract_tar_binary(MACOS_ARM64_URL, os.path.join(BIN_DIR, "sing-box-aarch64-apple-darwin"))
        extract_tar_binary(MACOS_AMD64_URL, os.path.join(BIN_DIR, "sing-box-x86_64-apple-darwin"))


if __name__ == "__main__":
    main()
