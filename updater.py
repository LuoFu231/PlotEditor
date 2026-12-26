#!/usr/bin/env python3
"""PlotEditor 更新检查与自动更新（仅使用 Python 标准库）。

更新源为 GitHub 仓库的 release / tag：
- 优先读取 releases/latest，没有 release 时回退到 tags 列表；
- 下载对应 tag 的源码 ZIP，校验路径与版本后覆盖程序文件；
- 保留 data/、backups/、.workspace.json 与 .git 等用户数据 / 仓库目录。
"""

from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

DEFAULT_REPO = "LuoFu231/PlotEditor"
DEFAULT_VERSION = "0.6.0"
DEFAULT_API_BASE = "https://api.github.com"
USER_AGENT = "PlotEditor-Updater/1.0"
MAX_ARCHIVE_BYTES = 200 * 1024 * 1024

PROTECTED_TOP = {
    ".git",
    "data",
    "backups",
    "__pycache__",
    ".venv",
    "venv",
    "node_modules",
}
PROTECTED_FILES = {".workspace.json"}

_VERSION_RE = re.compile(
    r"^[vV]?(\d+)(?:\.(\d+))?(?:\.(\d+))?"
    r"(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$"
)


class UpdateError(RuntimeError):
    """更新失败（网络、版本或更新包校验错误）。"""


def version_file(root: Path) -> Path:
    return Path(root) / "static" / "version.json"


def normalize_version(value: object) -> str:
    text = str(value or "").strip()
    if text[:1] in ("v", "V"):
        text = text[1:]
    return text.strip()


def parse_version(value: object):
    match = _VERSION_RE.match(str(value or "").strip())
    if not match:
        return None
    nums = tuple(int(match.group(i) or 0) for i in (1, 2, 3))
    pre = match.group(4) or ""
    return nums, pre


def version_key(value: object):
    parsed = parse_version(value)
    if not parsed:
        return None
    nums, pre = parsed
    if not pre:
        # 正式版高于同号的预发布版
        return nums, 1, ()
    parts = []
    for part in pre.split("."):
        if part.isdigit():
            parts.append((0, int(part)))
        else:
            parts.append((1, part))
    return nums, 0, tuple(parts)


def is_newer(latest: object, current: object) -> bool:
    latest_key = version_key(latest)
    current_key = version_key(current)
    if latest_key is None or current_key is None:
        return False
    return latest_key > current_key


def read_version_info(root: Path) -> dict:
    path = version_file(root)
    data = {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8-sig"))
        if isinstance(raw, dict):
            data = raw
    except (OSError, ValueError):
        data = {}
    version = normalize_version(data.get("version")) or DEFAULT_VERSION
    repo = str(data.get("repo") or DEFAULT_REPO).strip().strip("/") or DEFAULT_REPO
    return {"version": version, "repo": repo}


def _api_base() -> str:
    return (os.environ.get("PLOT_EDITOR_UPDATE_API") or DEFAULT_API_BASE).rstrip("/")


def _repo_for(root: Path, repo: str | None = None) -> str:
    if repo:
        return repo.strip().strip("/")
    env_repo = (os.environ.get("PLOT_EDITOR_REPO") or "").strip().strip("/")
    if env_repo:
        return env_repo
    return read_version_info(root)["repo"]


def _archive_url(repo: str, tag: str) -> str:
    base = (os.environ.get("PLOT_EDITOR_UPDATE_DOWNLOAD_BASE") or "").strip().rstrip("/")
    quoted = urllib.parse.quote(tag, safe="")
    if base:
        return f"{base}/{quoted}.zip"
    return f"https://github.com/{repo}/archive/refs/tags/{quoted}.zip"


def _fetch_json(url: str, timeout: float):
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": USER_AGENT,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read(2 * 1024 * 1024)
        return json.loads(raw.decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        if exc.code in (401, 403, 429):
            raise UpdateError(f"GitHub API 访问受限（HTTP {exc.code}），请稍后再试") from exc
        raise UpdateError(f"检查更新失败：HTTP {exc.code}") from exc
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        raise UpdateError(f"无法连接更新服务器：{reason}") from exc
    except (TimeoutError, OSError) as exc:
        raise UpdateError(f"无法连接更新服务器：{exc}") from exc
    except ValueError as exc:
        raise UpdateError("更新服务器返回了无法解析的数据") from exc


def _release_info(release: dict, repo: str) -> dict | None:
    tag = str(release.get("tag_name") or "").strip()
    version = normalize_version(tag)
    if not tag or not parse_version(version):
        return None
    return {
        "tag": tag,
        "latestVersion": version,
        "name": str(release.get("name") or tag),
        "notes": str(release.get("body") or ""),
        "publishedAt": str(release.get("published_at") or ""),
        "htmlUrl": str(release.get("html_url") or f"https://github.com/{repo}/releases/tag/{urllib.parse.quote(tag)}"),
        "downloadUrl": _archive_url(repo, tag),
        "source": "release",
    }


def _tag_info(tag: str, repo: str) -> dict | None:
    tag = str(tag or "").strip()
    version = normalize_version(tag)
    if not tag or not parse_version(version):
        return None
    return {
        "tag": tag,
        "latestVersion": version,
        "name": tag,
        "notes": "",
        "publishedAt": "",
        "htmlUrl": f"https://github.com/{repo}/releases/tag/{urllib.parse.quote(tag)}",
        "downloadUrl": _archive_url(repo, tag),
        "source": "tag",
    }


def check_update(root: Path | None = None, repo: str | None = None, timeout: float = 8.0) -> dict:
    root = Path(root or Path(__file__).resolve().parent).resolve()
    version_info = read_version_info(root)
    current = version_info["version"]
    repo = _repo_for(root, repo)
    api_base = _api_base()
    latest = None

    release = _fetch_json(f"{api_base}/repos/{repo}/releases/latest", timeout)
    if isinstance(release, dict):
        latest = _release_info(release, repo)

    if latest is None:
        tags = _fetch_json(f"{api_base}/repos/{repo}/tags?per_page=100", timeout)
        if isinstance(tags, list):
            best = None
            for item in tags:
                if not isinstance(item, dict):
                    continue
                candidate = _tag_info(item.get("name"), repo)
                if not candidate:
                    continue
                if best is None or version_key(candidate["latestVersion"]) > version_key(best["latestVersion"]):
                    best = candidate
            latest = best

    if latest is None:
        raise UpdateError("仓库里没有找到可用的版本标签")

    latest_version = latest["latestVersion"]
    update_available = is_newer(latest_version, current)
    return {
        "ok": True,
        "currentVersion": current,
        "latestVersion": latest_version,
        "tag": latest["tag"],
        "name": latest["name"],
        "notes": latest["notes"],
        "publishedAt": latest["publishedAt"],
        "htmlUrl": latest["htmlUrl"],
        "downloadUrl": latest["downloadUrl"],
        "repo": repo,
        "source": latest["source"],
        "updateAvailable": update_available,
        "checkedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    }


def _download_archive(url: str, target: Path, timeout: float = 60.0) -> None:
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/zip",
            "User-Agent": USER_AGENT,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response, open(target, "wb") as out:
            total = 0
            while True:
                chunk = response.read(64 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_ARCHIVE_BYTES:
                    raise UpdateError("更新包超过大小限制")
                out.write(chunk)
    except urllib.error.HTTPError as exc:
        raise UpdateError(f"下载更新包失败：HTTP {exc.code}") from exc
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        raise UpdateError(f"下载更新包失败：{reason}") from exc
    except (TimeoutError, OSError) as exc:
        raise UpdateError(f"下载更新包失败：{exc}") from exc


def _is_symlink(info: zipfile.ZipInfo) -> bool:
    mode = (info.external_attr >> 16) & 0o170000
    return mode == 0o120000


def _archive_entries(zf: zipfile.ZipFile, expected_version: str | None) -> list[tuple[zipfile.ZipInfo, tuple[str, ...]]]:
    files = [info for info in zf.infolist() if not info.is_dir()]
    parsed: list[tuple[zipfile.ZipInfo, list[str]]] = []
    for info in files:
        if _is_symlink(info):
            raise UpdateError(f"更新包包含不安全的符号链接：{info.filename}")
        raw = info.filename.replace("\\", "/")
        if raw.startswith("/") or re.match(r"^[A-Za-z]:", raw):
            raise UpdateError(f"更新包包含非法路径：{info.filename}")
        parts = [part for part in raw.split("/") if part not in ("", ".")]
        if not parts:
            continue
        if any(part == ".." for part in parts):
            raise UpdateError(f"更新包包含非法路径：{info.filename}")
        parsed.append((info, parts))

    if not parsed:
        raise UpdateError("更新包里没有文件")

    firsts = {parts[0] for _, parts in parsed}
    strip = len(firsts) == 1 and all(len(parts) > 1 for _, parts in parsed)
    entries: list[tuple[zipfile.ZipInfo, tuple[str, ...]]] = []
    for info, parts in parsed:
        rel_parts = tuple(parts[1:] if strip else parts)
        if not rel_parts:
            continue
        rel = "/".join(rel_parts)
        if rel_parts[0] in PROTECTED_TOP or "__pycache__" in rel_parts or rel in PROTECTED_FILES:
            continue
        entries.append((info, rel_parts))

    if not entries:
        raise UpdateError("更新包里没有可更新的程序文件")

    # 校验更新包自带的版本号，防止下载到错误 tag / 缓存页面
    version_entry = next((info for info, parts in entries if tuple(parts) == ("static", "version.json")), None)
    if version_entry is not None and expected_version:
        try:
            raw_version = json.loads(zf.read(version_entry).decode("utf-8-sig"))
            packaged = normalize_version(raw_version.get("version") if isinstance(raw_version, dict) else "")
        except (ValueError, UnicodeDecodeError, KeyError):
            packaged = ""
        if packaged and packaged != normalize_version(expected_version):
            raise UpdateError(f"更新包版本不匹配：期望 {expected_version}，实际 {packaged}")
    return entries


def _extract_archive(archive: Path, staging: Path, expected_version: str | None) -> list[str]:
    try:
        with zipfile.ZipFile(archive) as zf:
            entries = _archive_entries(zf, expected_version)
            rel_files: list[str] = []
            for info, parts in entries:
                dest = staging.joinpath(*parts)
                try:
                    dest.resolve().relative_to(staging.resolve())
                except ValueError as exc:
                    raise UpdateError(f"更新包包含非法路径：{info.filename}") from exc
                dest.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info) as src, open(dest, "wb") as out:
                    shutil.copyfileobj(src, out)
                rel_files.append("/".join(parts))
            return rel_files
    except zipfile.BadZipFile as exc:
        raise UpdateError("更新包不是有效的 ZIP 文件") from exc


def apply_update(
    root: Path | None = None,
    info: dict | None = None,
    expected_tag: str | None = None,
    expected_version: str | None = None,
    timeout: float = 60.0,
) -> dict:
    root = Path(root or Path(__file__).resolve().parent).resolve()
    if info is None:
        info = check_update(root, timeout=min(timeout, 15.0))
    if expected_tag and info.get("tag") != expected_tag:
        raise UpdateError("远端版本已变化，请重新检查更新")
    latest = str(info.get("latestVersion") or "").strip()
    if expected_version and latest and normalize_version(expected_version) != normalize_version(latest):
        raise UpdateError("请求的版本与最新版本不一致，请重新检查更新")
    if not info.get("updateAvailable"):
        return {
            "ok": True,
            "updated": False,
            "upToDate": True,
            "version": info.get("currentVersion") or read_version_info(root)["version"],
        }

    tag = str(info.get("tag") or "").strip()
    download_url = str(info.get("downloadUrl") or "").strip()
    if not tag or not download_url:
        raise UpdateError("更新信息缺少下载地址")

    tmp_dir = Path(tempfile.mkdtemp(prefix=".plot-update-", dir=str(root)))
    try:
        archive = tmp_dir / "update.zip"
        staging = tmp_dir / "new"
        staging.mkdir(parents=True, exist_ok=True)
        _download_archive(download_url, archive, timeout=timeout)
        rel_files = _extract_archive(archive, staging, latest)

        backup_root = root / "backups" / f"update-{time.strftime('%Y%m%d-%H%M%S')}"
        suffix = 1
        while backup_root.exists():
            backup_root = root / "backups" / f"update-{time.strftime('%Y%m%d-%H%M%S')}-{suffix}"
            suffix += 1
        backed_up = 0
        updated = 0
        for rel in rel_files:
            src = staging / rel
            target = root / rel
            if target.exists() and target.is_dir():
                raise UpdateError(f"目标路径是目录，无法覆盖：{rel}")
            if target.is_file():
                backup_target = backup_root / rel
                backup_target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(target, backup_target)
                backed_up += 1
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(src, target)
            updated += 1

        if "static/version.json" not in rel_files and latest:
            vf = version_file(root)
            vf.parent.mkdir(parents=True, exist_ok=True)
            vf.write_text(
                json.dumps({"version": latest, "repo": info.get("repo") or DEFAULT_REPO}, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            updated += 1

        return {
            "ok": True,
            "updated": True,
            "version": latest,
            "tag": tag,
            "updatedFiles": updated,
            "backedUpFiles": backed_up,
            "backupDir": str(backup_root) if backed_up else "",
            "restartRequired": True,
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
