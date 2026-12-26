#!/usr/bin/env python3
"""
Downloads official sing-box binaries for Linux (x86_64/aarch64), Windows (x86_64/aarch64),
and macOS (arm64 + x86_64) into src-tauri/binaries/ with SHA-256 verification and version checks.
"""
import hashlib
import io
import json
import os
import platform
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

VERSION = "1.14.8"

ARTIFACTS = {
    "linux-amd64": {
        "url": f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-linux-amd64.tar.gz",
        "sha256": "6e8f1df4be5a483351e55a2e6ab24e21b7a2c804d2d787a7899c7a969ee9f9b7",
        "format": "tar.gz",
        "targets": ["sing-box-x86_64-unknown-linux-gnu"],
        "exec": True,
    },
    "linux-arm64": {
        "url": f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-linux-arm64.tar.gz",
        "sha256": "26f6c5b2d0b5aa6d7397e55dfe594bdcd4cdb2a40e196bbe01c2acacd111fd70",
        "format": "tar.gz",
        "targets": ["sing-box-aarch64-unknown-linux-gnu"],
        "exec": True,
    },
    "windows-amd64": {
        "url": f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-windows-amd64.zip",
        "sha256": "2d92eebbfe43cba7830eabac506309a97bf7ba6b2e8ba54543dc49baf3fb84f6",
        "format": "zip",
        "targets": [
            "sing-box-x86_64-pc-windows-msvc.exe",
            "sing-box-x86_64-pc-windows-gnu.exe",
        ],
        "exec": False,
    },
    "windows-arm64": {
        "url": f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-windows-arm64.zip",
        "sha256": "20dbd31f7e016162159dc2028fb23ca48ac083ad71b7b99d881283093b5b3e9a",
        "format": "zip",
        "targets": ["sing-box-aarch64-pc-windows-msvc.exe"],
        "exec": False,
    },
    "darwin-arm64": {
        "url": f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-darwin-arm64.tar.gz",
        "sha256": "89026ec3dc441b8d0c78f2ca80c7d01629e89b389324eec21d1273902ce564f6",
        "format": "tar.gz",
        "targets": ["sing-box-aarch64-apple-darwin"],
        "exec": True,
    },
    "darwin-amd64": {
        "url": f"https://github.com/SagerNet/sing-box/releases/download/v{VERSION}/sing-box-{VERSION}-darwin-amd64.tar.gz",
        "sha256": "9b17083faf6a9641653f2ad40e21397061cff2268b2d6937b36406f37d26dad7",
        "format": "tar.gz",
        "targets": ["sing-box-x86_64-apple-darwin"],
        "exec": True,
    },
}

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN_DIR = os.path.join(ROOT, "src-tauri", "binaries")
STAMP_FILE = os.path.join(BIN_DIR, ".sing-box-versions.json")


def load_stamps() -> dict:
    if os.path.isfile(STAMP_FILE):
        try:
            with open(STAMP_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, dict):
                    return data
        except (OSError, json.JSONDecodeError):
            pass
    return {}


def save_stamps(stamps: dict) -> None:
    fd, tmp = tempfile.mkstemp(dir=BIN_DIR, prefix=".stamp-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(stamps, f, indent=2, sort_keys=True)
        os.replace(tmp, STAMP_FILE)
    except Exception:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


def host_can_run(target_name: str) -> bool:
    machine = platform.machine().lower()
    is_arm64 = machine in ("aarch64", "arm64")
    is_x64 = machine in ("x86_64", "amd64")
    if sys.platform.startswith("linux"):
        return (is_x64 and "x86_64-unknown-linux" in target_name) or (
            is_arm64 and "aarch64-unknown-linux" in target_name
        )
    if sys.platform == "darwin":
        return (is_arm64 and "aarch64-apple-darwin" in target_name) or (
            is_x64 and "x86_64-apple-darwin" in target_name
        )
    if sys.platform == "win32":
        return (is_x64 and "x86_64-pc-windows" in target_name) or (
            is_arm64 and "aarch64-pc-windows" in target_name
        )
    return False


def binary_matches_version(dst: str, target_name: str, stamps: dict) -> bool:
    if not os.path.isfile(dst):
        return False
    if host_can_run(target_name):
        try:
            res = subprocess.run(
                [dst, "version"], capture_output=True, text=True, timeout=5
            )
            if res.returncode == 0 and VERSION in res.stdout:
                return True
        except Exception:
            pass
    return stamps.get(target_name) == VERSION


def download_and_verify(url: str, expected_sha256: str) -> bytes:
    print(f"Downloading {url} ...")
    req = urllib.request.Request(url, headers={"User-Agent": "Sweek-Builder/0.2"})
    with urllib.request.urlopen(req, timeout=90) as resp:
        raw = resp.read()
    actual = hashlib.sha256(raw).hexdigest().lower()
    if actual != expected_sha256.lower():
        raise RuntimeError(
            f"SHA-256 mismatch for {url}: expected {expected_sha256}, got {actual}"
        )
    return raw


def write_atomic(dst: str, data_stream, make_exec: bool) -> None:
    fd, tmp_path = tempfile.mkstemp(dir=BIN_DIR, prefix=".tmp-sing-box-")
    try:
        with os.fdopen(fd, "wb") as out:
            shutil.copyfileobj(data_stream, out)
        if make_exec:
            os.chmod(
                tmp_path,
                os.stat(tmp_path).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH,
            )
        os.replace(tmp_path, dst)
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise


def install_artifact(key: str, stamps: dict) -> None:
    spec = ARTIFACTS[key]
    targets = spec["targets"]
    if all(binary_matches_version(os.path.join(BIN_DIR, t), t, stamps) for t in targets):
        for t in targets:
            print(f"Up-to-date ({VERSION}): {os.path.join(BIN_DIR, t)}")
        return

    raw = download_and_verify(spec["url"], spec["sha256"])
    primary_dst = os.path.join(BIN_DIR, targets[0])
    found = False

    if spec["format"] == "tar.gz":
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
            for member in tf.getmembers():
                if not member.isfile():
                    continue
                base = os.path.basename(member.name)
                if base == "sing-box":
                    extracted = tf.extractfile(member)
                    if extracted is None:
                        continue
                    write_atomic(primary_dst, extracted, spec["exec"])
                    found = True
                    break
    elif spec["format"] == "zip":
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                base = os.path.basename(info.filename)
                if base == "sing-box.exe":
                    with zf.open(info) as extracted:
                        write_atomic(primary_dst, extracted, spec["exec"])
                    found = True
                    break
    else:
        raise RuntimeError(f"Unsupported archive format: {spec['format']}")

    if not found:
        raise RuntimeError(f"sing-box binary not found inside {spec['url']}")

    for extra_target in targets[1:]:
        extra_dst = os.path.join(BIN_DIR, extra_target)
        with open(primary_dst, "rb") as src:
            write_atomic(extra_dst, src, spec["exec"])

    for t in targets:
        stamps[t] = VERSION
        print(f"Saved {os.path.join(BIN_DIR, t)} (v{VERSION}, sha256 verified)")


def main() -> None:
    os.makedirs(BIN_DIR, exist_ok=True)
    stamps = load_stamps()
    args = set(sys.argv[1:])
    only_macos = "--macos" in args
    want_all = "--all" in args
    want_arm64 = "--arm64" in args or platform.machine().lower() in ("aarch64", "arm64")

    if not only_macos:
        install_artifact("linux-amd64", stamps)
        install_artifact("windows-amd64", stamps)
        if want_all or want_arm64:
            install_artifact("linux-arm64", stamps)
            install_artifact("windows-arm64", stamps)

    if only_macos or sys.platform == "darwin" or want_all:
        install_artifact("darwin-arm64", stamps)
        install_artifact("darwin-amd64", stamps)

    save_stamps(stamps)


if __name__ == "__main__":
    main()
