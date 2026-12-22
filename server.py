#!/usr/bin/env python3
"""PlotEditor backend (plot.json visual editor).

仅使用 Python 标准库 + 已安装的 pypinyin / jieba：
  python server.py
  python server.py --plot path/to/plot.json --port 8765 --no-open
  python server.py --data-dir path/to/data
"""

from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

TOOL_DIR = Path(__file__).resolve().parent
if str(TOOL_DIR) not in sys.path:
    sys.path.insert(0, str(TOOL_DIR))
import updater  # noqa: E402
ROOT = TOOL_DIR
STATIC_DIR = TOOL_DIR / "static"
EXAMPLE_DIR = STATIC_DIR / "example"
BACKUP_DIR = TOOL_DIR / "backups"
WORKSPACE_PATH = TOOL_DIR / ".workspace.json"
DATA_DIR = TOOL_DIR / "data"
DEFAULT_PLOT = DATA_DIR / "plot.json"
ITEMS_PATH = DATA_DIR / "items.json"
MUSIC_PATH = DATA_DIR / "music.json"
ACHIEVEMENTS_PATH = DATA_DIR / "achievements.json"

PLOT_PATH = DEFAULT_PLOT
SINGLE_MODE = False
LOCK = threading.Lock()
UPDATE_LOCK = threading.Lock()

IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
PLUGIN_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

AUDIO_MIME = {
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".opus": "audio/ogg",
    ".wav": "audio/wav",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".webm": "audio/webm",
}


def is_music_file_ref(file: str) -> bool:
    text = (file or "").strip()
    if not text:
        return False
    if re.match(r"^https?://", text, re.I):
        return True
    if re.match(r"^data:audio/", text, re.I):
        return True
    if re.match(r"^(?:[a-z]+:|[\\/])", text, re.I) or ".." in re.split(r"[\\/]", text):
        return False
    return True

# 分词 / 拼音逻辑放在 static/py/tokenizer.py，本地服务与 Pyodide 静态版共用同一份实现。
sys.path.insert(0, str(TOOL_DIR / "static" / "py"))
from tokenizer import (  # noqa: E402
    _prepare_pinyin,
    generate_code,
    generate_tokens,
    reflow_line,
)


def read_plot(path: Path) -> dict:
    raw = path.read_bytes()
    text = raw.decode("utf-8-sig")
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("plot.json 顶层必须是一个对象")
    if not isinstance(data.get("nodes"), dict):
        raise ValueError('plot.json 缺少 "nodes" 对象')
    return data


def serialize_plot(data: dict) -> bytes:
    text = json.dumps(data, ensure_ascii=False, indent=2)
    if text.startswith("\ufeff"):
        text = text.lstrip("\ufeff")
    text = text.replace("\r\n", "\n").replace("\n", "\r\n")
    return ("\ufeff" + text).encode("utf-8")


def backup_plot(path: Path) -> None:
    if not path.is_file():
        return
    try:
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        target = BACKUP_DIR / f"{path.stem}-{stamp}.json"
        suffix = 1
        while target.exists():
            target = BACKUP_DIR / f"{path.stem}-{stamp}-{suffix}.json"
            suffix += 1
        shutil.copy2(path, target)
        backups = sorted(BACKUP_DIR.glob(f"{path.stem}-*.json"), key=lambda p: p.stat().st_mtime)
        for old in backups[:-20]:
            try:
                old.unlink()
            except OSError:
                pass
    except OSError:
        pass


def write_plot(path: Path, data: dict) -> None:
    if not isinstance(data, dict) or not isinstance(data.get("nodes"), dict):
        raise ValueError("数据格式不正确：顶层需要 nodes 对象")
    path.parent.mkdir(parents=True, exist_ok=True)
    backup_plot(path)
    encoded = serialize_plot(data)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(encoded)
    os.replace(tmp, path)


def seed_example_data(data_dir: Path, target_plot: Path) -> bool:
    """数据目录缺少文件时用内置示例补全，保证首次启动即可直接使用。"""
    if not EXAMPLE_DIR.is_dir():
        return False
    data_dir.mkdir(parents=True, exist_ok=True)
    for name in ("plot.json", "items.json", "music.json", "achievements.json"):
        src = EXAMPLE_DIR / name
        dst = data_dir / name
        if src.is_file() and not dst.exists():
            shutil.copy2(src, dst)
    return target_plot.is_file()


def read_items() -> dict:
    data = json.loads(ITEMS_PATH.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        raise ValueError('items.json 顶层需要包含 "items" 数组')
    return data


def write_items(data: dict) -> None:
    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        raise ValueError('数据格式不正确：顶层需要 items 数组')
    ids: set[str] = set()
    for index, item in enumerate(data["items"]):
        if not isinstance(item, dict):
            raise ValueError(f"items[{index}] 必须是对象")
        item_id = item.get("id")
        if not isinstance(item_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", item_id):
            raise ValueError(f"items[{index}].id 必须是非空字母、数字、下划线或连字符")
        if item_id in ids:
            raise ValueError(f"道具编号重复：{item_id}")
        ids.add(item_id)
        for field in ("type", "name", "desc"):
            if field in item and not isinstance(item[field], str):
                raise ValueError(f"items[{index}].{field} 必须是字符串")
        if "box" in item and not isinstance(item["box"], bool):
            raise ValueError(f"items[{index}].box 必须是布尔值")
        if "doc" in item and (not isinstance(item["doc"], list) or not all(isinstance(line, str) for line in item["doc"])):
            raise ValueError(f"items[{index}].doc 必须是字符串数组")
    ITEMS_PATH.parent.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    if ITEMS_PATH.is_file():
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        target = BACKUP_DIR / f"items-{stamp}.json"
        suffix = 1
        while target.exists():
            target = BACKUP_DIR / f"items-{stamp}-{suffix}.json"
            suffix += 1
        shutil.copy2(ITEMS_PATH, target)
        backups = sorted(BACKUP_DIR.glob("items-*.json"), key=lambda path: path.stat().st_mtime)
        for old in backups[:-20]:
            old.unlink()
    text = json.dumps(data, ensure_ascii=False, indent=2).replace("\r\n", "\n").replace("\n", "\r\n")
    tmp = ITEMS_PATH.with_name(ITEMS_PATH.name + ".tmp")
    tmp.write_bytes(("\ufeff" + text).encode("utf-8"))
    os.replace(tmp, ITEMS_PATH)


def read_music() -> dict:
    data = json.loads(MUSIC_PATH.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict) or not isinstance(data.get("tracks"), list):
        raise ValueError('music.json 顶层需要包含 "tracks" 数组')
    return data


def write_music(data: dict) -> None:
    if not isinstance(data, dict) or not isinstance(data.get("tracks"), list):
        raise ValueError('数据格式不正确：顶层需要 tracks 数组')
    ids: set[int] = set()
    for index, track in enumerate(data["tracks"]):
        if not isinstance(track, dict):
            raise ValueError(f"tracks[{index}] 必须是对象")
        track_id = track.get("id")
        if isinstance(track_id, bool) or not isinstance(track_id, int) or track_id < 1:
            raise ValueError(f"tracks[{index}].id 必须是大于 0 的整数（0 保留为停止音乐）")
        if track_id in ids:
            raise ValueError(f"曲目编号重复：{track_id}")
        ids.add(track_id)
        for field in ("name", "file"):
            if not isinstance(track.get(field), str) or not track[field].strip():
                raise ValueError(f"tracks[{index}].{field} 不能为空")
        if not is_music_file_ref(track["file"]):
            raise ValueError(f"tracks[{index}].file 必须是相对路径（不能包含 ..）或 http(s) / data 音频地址")
    default_track = data.get("default_track", data["tracks"][0]["id"] if data["tracks"] else 0)
    if isinstance(default_track, bool) or not isinstance(default_track, int) or (default_track != 0 and default_track not in ids):
        raise ValueError("default_track 必须是 0 或曲目表中存在的编号")
    MUSIC_PATH.parent.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    if MUSIC_PATH.is_file():
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        target = BACKUP_DIR / f"music-{stamp}.json"
        suffix = 1
        while target.exists():
            target = BACKUP_DIR / f"music-{stamp}-{suffix}.json"
            suffix += 1
        shutil.copy2(MUSIC_PATH, target)
        backups = sorted(BACKUP_DIR.glob("music-*.json"), key=lambda path: path.stat().st_mtime)
        for old in backups[:-20]:
            old.unlink()
    text = json.dumps(data, ensure_ascii=False, indent=2).replace("\r\n", "\n").replace("\n", "\r\n")
    tmp = MUSIC_PATH.with_name(MUSIC_PATH.name + ".tmp")
    tmp.write_bytes(("\ufeff" + text).encode("utf-8"))
    os.replace(tmp, MUSIC_PATH)


def read_achievements() -> dict:
    data = json.loads(ACHIEVEMENTS_PATH.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict) or not isinstance(data.get("achievements"), list):
        raise ValueError('achievements.json 顶层需要包含 "achievements" 数组')
    return data


def write_achievements(data: dict) -> None:
    if not isinstance(data, dict) or not isinstance(data.get("achievements"), list):
        raise ValueError('数据格式不正确：顶层需要 achievements 数组')
    ids: set[str] = set()
    for index, item in enumerate(data["achievements"]):
        if not isinstance(item, dict):
            raise ValueError(f"achievements[{index}] 必须是对象")
        ach_id = item.get("id")
        if not isinstance(ach_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", ach_id):
            raise ValueError(f"achievements[{index}].id 必须是非空字母、数字、下划线或连字符")
        if ach_id in ids:
            raise ValueError(f"成就编号重复：{ach_id}")
        ids.add(ach_id)
        for field in ("name", "desc", "icon", "condition"):
            if field in item and not isinstance(item[field], str):
                raise ValueError(f"achievements[{index}].{field} 必须是字符串")
        if not isinstance(item.get("name"), str) or not item["name"].strip():
            raise ValueError(f"achievements[{index}].name 不能为空")
        if "ending" in item and not isinstance(item["ending"], bool):
            raise ValueError(f"achievements[{index}].ending 必须是布尔值")
        icon = item.get("icon", "")
        if isinstance(icon, str) and icon.strip():
            icon_path = icon.replace("\\", "/")
            if icon_path.startswith("/") or re.match(r"^[A-Za-z]:", icon_path) or ".." in icon_path.split("/"):
                raise ValueError(f"achievements[{index}].icon 必须是仓库内相对路径，不能包含 ..")
    ACHIEVEMENTS_PATH.parent.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    if ACHIEVEMENTS_PATH.is_file():
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        target = BACKUP_DIR / f"achievements-{stamp}.json"
        suffix = 1
        while target.exists():
            target = BACKUP_DIR / f"achievements-{stamp}-{suffix}.json"
            suffix += 1
        shutil.copy2(ACHIEVEMENTS_PATH, target)
        backups = sorted(BACKUP_DIR.glob("achievements-*.json"), key=lambda path: path.stat().st_mtime)
        for old in backups[:-20]:
            old.unlink()
    text = json.dumps(data, ensure_ascii=False, indent=2).replace("\r\n", "\n").replace("\n", "\r\n")
    tmp = ACHIEVEMENTS_PATH.with_name(ACHIEVEMENTS_PATH.name + ".tmp")
    tmp.write_bytes(("\ufeff" + text).encode("utf-8"))
    os.replace(tmp, ACHIEVEMENTS_PATH)


def plot_key(path: Path) -> str:
    try:
        return path.resolve().relative_to(ROOT).as_posix()
    except Exception:
        return path.resolve().as_posix()


def read_workspace() -> dict:
    if not WORKSPACE_PATH.is_file():
        return {"plots": {}}
    try:
        data = json.loads(WORKSPACE_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("plots"), dict):
            return data
    except Exception:
        pass
    return {"plots": {}}


def write_workspace(data: dict) -> None:
    tmp = WORKSPACE_PATH.with_name(WORKSPACE_PATH.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, WORKSPACE_PATH)


def workspace_entry() -> dict:
    ws = read_workspace()
    entry = ws["plots"].get(plot_key(PLOT_PATH), {})
    if not isinstance(entry, dict):
        entry = {}
    return {
        "layout": entry.get("layout", {}) if isinstance(entry.get("layout"), dict) else {},
        "varMeta": entry.get("varMeta", {}) if isinstance(entry.get("varMeta"), dict) else {},
    }


# ---------- 多脚本管理 ----------

SCRIPT_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
SCRIPT_FILES = ("plot.json", "items.json", "music.json", "achievements.json")


def scripts_dir() -> Path:
    return DATA_DIR / "scripts"


def scripts_index_path() -> Path:
    return scripts_dir() / "index.json"


def script_dir(script_id: str) -> Path:
    if not isinstance(script_id, str) or not SCRIPT_ID_RE.fullmatch(script_id):
        raise ValueError("脚本 id 不合法")
    return scripts_dir() / script_id


def write_plain_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, ensure_ascii=False, indent=2).replace("\r\n", "\n").replace("\n", "\r\n")
    path.write_bytes(("\ufeff" + text).encode("utf-8"))


def plugins_dir() -> Path:
    return DATA_DIR / "plugins"


def plugin_path(plugin_id: str) -> Path:
    if not isinstance(plugin_id, str) or not PLUGIN_ID_RE.fullmatch(plugin_id):
        raise ValueError("插件 id 只能包含字母、数字、点、下划线、连字符（1–64 位，且不能以符号开头）")
    folder = plugins_dir().resolve()
    target = (folder / f"{plugin_id}.json").resolve()
    try:
        target.relative_to(folder)
    except ValueError:
        raise ValueError("非法的插件 id")
    return target


def normalize_plugin(raw: dict) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("插件数据必须是对象")
    pid = str(raw.get("id") or "").strip()
    if not PLUGIN_ID_RE.fullmatch(pid):
        raise ValueError("插件 id 只能包含字母、数字、点、下划线、连字符（1–64 位，且不能以符号开头）")
    code = raw.get("code")
    if not isinstance(code, str) or not code.strip():
        raise ValueError("插件代码不能为空")
    permissions = raw.get("permissions")
    if not isinstance(permissions, list):
        permissions = []
    dependencies = raw.get("dependencies")
    if not isinstance(dependencies, list):
        dependencies = []
    config = raw.get("config")
    if not isinstance(config, dict):
        config = {}
    return {
        "id": pid,
        "name": str(raw.get("name") or pid).strip() or pid,
        "description": str(raw.get("description") or ""),
        "version": str(raw.get("version") or "1.0.0"),
        "apiVersion": str(raw.get("apiVersion") or "^1.0.0").strip() or "^1.0.0",
        "permissions": [str(p) for p in permissions],
        "dependencies": [str(d).strip() for d in dependencies if str(d).strip()],
        "pendingEnable": bool(raw.get("pendingEnable")),
        "enabled": raw.get("enabled") is not False,
        "code": code,
        "config": config,
        "createdAt": str(raw.get("createdAt") or ""),
        "updatedAt": str(raw.get("updatedAt") or ""),
    }


def read_plugins() -> list:
    folder = plugins_dir()
    if not folder.is_dir():
        return []
    out = []
    for f in sorted(folder.glob("*.json")):
        try:
            data = json.loads(f.read_text(encoding="utf-8-sig"))
            if isinstance(data, dict) and PLUGIN_ID_RE.fullmatch(str(data.get("id") or "")):
                out.append(normalize_plugin(data))
        except Exception:
            continue
    return out


def write_plugin(raw: dict) -> dict:
    rec = normalize_plugin(raw)
    target = plugin_path(rec["id"])
    prev = {}
    if target.is_file():
        try:
            prev = json.loads(target.read_text(encoding="utf-8-sig"))
            if not isinstance(prev, dict):
                prev = {}
        except Exception:
            prev = {}
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    rec["createdAt"] = str(prev.get("createdAt") or rec.get("createdAt") or now)
    rec["updatedAt"] = now
    write_plain_json(target, rec)
    return rec


def delete_plugin(plugin_id: str) -> None:
    target = plugin_path(str(plugin_id or "").strip())
    if not target.is_file():
        raise ValueError("插件不存在")
    target.unlink()


def ensure_script_files(folder: Path) -> None:
    defaults = {
        "plot.json": {"start_node": "", "nodes": {}},
        "items.json": {"items": []},
        "music.json": {"tracks": [], "default_track": 0},
        "achievements.json": {"achievements": []},
    }
    for fname, data in defaults.items():
        p = folder / fname
        if not p.is_file():
            write_plain_json(p, data)


def read_scripts_index() -> dict:
    index_file = scripts_index_path()
    if not index_file.is_file():
        return {"version": 1, "active": None, "scripts": []}
    try:
        data = json.loads(index_file.read_text(encoding="utf-8-sig"))
        if isinstance(data, dict) and isinstance(data.get("scripts"), list):
            scripts = [
                s for s in data["scripts"]
                if isinstance(s, dict) and isinstance(s.get("id"), str) and SCRIPT_ID_RE.fullmatch(s["id"])
            ]
            active = data.get("active") if isinstance(data.get("active"), str) else None
            return {"version": 1, "active": active, "scripts": scripts}
    except Exception:
        pass
    return {"version": 1, "active": None, "scripts": []}


def write_scripts_index(index: dict) -> None:
    folder = scripts_dir()
    folder.mkdir(parents=True, exist_ok=True)
    target = scripts_index_path()
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, target)


def script_summary(entry: dict) -> dict:
    sid = entry.get("id")
    node_count = 0
    try:
        plot_file = script_dir(sid) / "plot.json"
        if plot_file.is_file():
            node_count = len(read_plot(plot_file).get("nodes", {}))
    except Exception:
        node_count = 0
    return {
        "id": sid,
        "name": entry.get("name") or sid,
        "createdAt": entry.get("createdAt") or "",
        "updatedAt": entry.get("updatedAt") or "",
        "nodeCount": node_count,
    }


def apply_script_paths(script_id) -> None:
    global PLOT_PATH, ITEMS_PATH, MUSIC_PATH, ACHIEVEMENTS_PATH
    if SINGLE_MODE:
        return
    base = script_dir(script_id) if script_id else (scripts_dir() / "_none")
    PLOT_PATH = base / "plot.json"
    ITEMS_PATH = base / "items.json"
    MUSIC_PATH = base / "music.json"
    ACHIEVEMENTS_PATH = base / "achievements.json"


def sync_active_script() -> dict:
    if SINGLE_MODE:
        return {"version": 1, "active": None, "scripts": []}
    index = read_scripts_index()
    active = index.get("active")
    if active:
        try:
            if not script_dir(active).is_dir():
                active = None
        except ValueError:
            active = None
    apply_script_paths(active)
    index["active"] = active
    return index


def new_script_id() -> str:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    while True:
        sid = f"{stamp}-{secrets.token_hex(2)}"
        if not (scripts_dir() / sid).exists():
            return sid


def create_script_record(name: str, example: bool = False) -> dict:
    clean = (name or "").strip() or "未命名脚本"
    sid = new_script_id()
    folder = script_dir(sid)
    folder.mkdir(parents=True, exist_ok=False)
    if example and EXAMPLE_DIR.is_dir():
        for fname in SCRIPT_FILES:
            src = EXAMPLE_DIR / fname
            if src.is_file():
                shutil.copy2(src, folder / fname)
    ensure_script_files(folder)
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    entry = {"id": sid, "name": clean, "createdAt": now, "updatedAt": now}
    index = read_scripts_index()
    index["scripts"].append(entry)
    index["active"] = sid
    write_scripts_index(index)
    return entry


def rename_script_record(script_id: str, name: str) -> dict:
    clean = (name or "").strip()
    if not clean:
        raise ValueError("脚本名称不能为空")
    index = read_scripts_index()
    target = next((e for e in index["scripts"] if e.get("id") == script_id), None)
    if not target:
        raise ValueError("脚本不存在")
    target["name"] = clean
    target["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
    write_scripts_index(index)
    return target


def script_trash_dir() -> Path:
    return scripts_dir() / ".trash"


def delete_script_record(script_id: str, permanent: bool = False) -> dict:
    index = read_scripts_index()
    entry = next((e for e in index["scripts"] if e.get("id") == script_id), None)
    if not entry:
        raise ValueError("脚本不存在")
    index["scripts"] = [e for e in index["scripts"] if e.get("id") != script_id]
    folder = script_dir(script_id)
    if folder.is_dir() and permanent:
        shutil.rmtree(folder, ignore_errors=True)
    elif folder.is_dir():
        trash = script_trash_dir()
        trash.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        target = trash / f"{script_id}-{stamp}"
        n = 1
        while target.exists():
            target = trash / f"{script_id}-{stamp}-{n}"
            n += 1
        try:
            shutil.move(str(folder), str(target))
            write_plain_json(target / "_deleted.json", {
                "entry": entry,
                "deletedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            })
        except OSError:
            shutil.rmtree(folder, ignore_errors=True)
    if index.get("active") == script_id:
        index["active"] = None
    write_scripts_index(index)
    return index


def list_script_trash() -> list[dict]:
    trash = script_trash_dir()
    if not trash.is_dir():
        return []
    items: list[dict] = []
    for folder in trash.iterdir():
        if not folder.is_dir():
            continue
        meta_file = folder / "_deleted.json"
        if not meta_file.is_file():
            continue
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8-sig"))
        except Exception:
            continue
        entry = meta.get("entry") if isinstance(meta, dict) else None
        if not isinstance(entry, dict) or not isinstance(entry.get("id"), str):
            continue
        node_count = 0
        try:
            plot_file = folder / "plot.json"
            if plot_file.is_file():
                node_count = len(read_plot(plot_file).get("nodes", {}))
        except Exception:
            node_count = 0
        items.append({
            "trashName": folder.name,
            "id": entry["id"],
            "name": entry.get("name") or entry["id"],
            "deletedAt": meta.get("deletedAt") or "",
            "nodeCount": node_count,
        })
    items.sort(key=lambda it: it.get("deletedAt") or "", reverse=True)
    return items


def restore_script_record(trash_name: str) -> dict:
    if not isinstance(trash_name, str) or not re.fullmatch(r"[A-Za-z0-9._-]{1,120}", trash_name) or trash_name in (".", ".."):
        raise ValueError("回收站条目名称不合法")
    folder = script_trash_dir() / trash_name
    if not folder.is_dir():
        raise ValueError("回收站条目不存在")
    meta_file = folder / "_deleted.json"
    try:
        meta = json.loads(meta_file.read_text(encoding="utf-8-sig"))
    except Exception:
        raise ValueError("回收站条目缺少元数据")
    entry = meta.get("entry") if isinstance(meta, dict) else None
    if not isinstance(entry, dict) or not isinstance(entry.get("id"), str):
        raise ValueError("回收站条目元数据不完整")
    sid = entry["id"]
    index = read_scripts_index()
    if any(e.get("id") == sid for e in index["scripts"]) or script_dir(sid).exists():
        raise ValueError("同名脚本已存在，无法恢复")
    target = script_dir(sid)
    shutil.move(str(folder), str(target))
    try:
        (target / "_deleted.json").unlink()
    except OSError:
        pass
    index["scripts"].append(entry)
    write_scripts_index(index)
    return {"index": index, "entry": entry}


def touch_active_script() -> None:
    if SINGLE_MODE:
        return
    index = read_scripts_index()
    active = index.get("active")
    if not active:
        return
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    for entry in index["scripts"]:
        if entry.get("id") == active:
            entry["updatedAt"] = now
            write_scripts_index(index)
            return


def migrate_legacy_data() -> None:
    if scripts_index_path().is_file():
        return
    legacy_plot = DATA_DIR / "plot.json"
    if not legacy_plot.is_file():
        return
    sid = new_script_id()
    folder = script_dir(sid)
    folder.mkdir(parents=True, exist_ok=False)
    for fname in SCRIPT_FILES:
        src = DATA_DIR / fname
        if src.is_file():
            shutil.move(str(src), str(folder / fname))
    ensure_script_files(folder)
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    index = {
        "version": 1,
        "active": sid,
        "scripts": [{"id": sid, "name": "默认脚本", "createdAt": now, "updatedAt": now}],
    }
    write_scripts_index(index)


def _mcp_module():
    # 以 `python server.py` 直接运行时，本模块叫 __main__；mcp_server 内部 `import server` 会得到第二份副本，
    # 导致两边路径/状态不同步。先给同一对象补上 `server` 别名再导入。
    if "server" not in sys.modules:
        sys.modules["server"] = sys.modules[__name__]
    import mcp_server
    return mcp_server


class Handler(BaseHTTPRequestHandler):
    server_version = "PlotEditor/0.1"

    def log_message(self, fmt: str, *args) -> None:  # noqa: N802
        if getattr(self.server, "quiet", False):
            return
        sys.stderr.write("[plot-editor] %s - %s\n" % (self.address_string(), fmt % args))

    # ---------- helpers ----------
    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, obj: dict) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8")

    def _error(self, status: int, message: str) -> None:
        self._json(status, {"ok": False, "error": message})

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        if length > 64 * 1024 * 1024:
            raise ValueError("请求太大")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _serve_static(self, rel: str) -> None:
        rel = unquote(rel).lstrip("/")
        if not rel:
            rel = "index.html"
        candidate = (STATIC_DIR / rel).resolve()
        try:
            candidate.relative_to(STATIC_DIR.resolve())
        except ValueError:
            self._error(403, "forbidden")
            return

        if not candidate.is_file():
            self._error(404, "not found")
            return
        suffix = candidate.suffix.lower()
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".svg": "image/svg+xml",
            ".png": "image/png",
            ".woff2": "font/woff2",
            ".md": "text/markdown; charset=utf-8",
        }.get(suffix) or AUDIO_MIME.get(suffix, "application/octet-stream")
        self._send(200, candidate.read_bytes(), ctype)

    def _serve_music_file(self, query: str) -> None:
        params = parse_qs(query)
        raw = (params.get("path") or [""])[0]
        rel = unquote(raw).strip().replace("\\", "/")
        if not rel or rel.startswith("/") or re.match(r"^[A-Za-z]:", rel) or ".." in rel.split("/"):
            self._error(400, "invalid audio path")
            return
        suffix = Path(rel).suffix.lower()
        ctype = AUDIO_MIME.get(suffix)
        if not ctype:
            self._error(400, "unsupported audio type")
            return
        bases = [ROOT, MUSIC_PATH.parent, DATA_DIR, STATIC_DIR]
        candidate = None
        seen = set()
        for base in bases:
            try:
                base_resolved = base.resolve()
            except OSError:
                continue
            key = str(base_resolved)
            if key in seen:
                continue
            seen.add(key)
            target = (base_resolved / rel).resolve()
            try:
                target.relative_to(base_resolved)
            except ValueError:
                continue
            if target.is_file():
                candidate = target
                break
        if candidate is None:
            self._error(404, "audio file not found")
            return
        try:
            data = candidate.read_bytes()
        except OSError as exc:
            self._error(500, f"读取音频失败：{exc}")
            return
        start = 0
        end = len(data) - 1
        status = 200
        range_header = self.headers.get("Range")
        if range_header and range_header.startswith("bytes=") and data:
            spec = range_header[6:].split(",")[0].strip()
            if "-" in spec:
                left, right = spec.split("-", 1)
                try:
                    if left == "":
                        length = int(right)
                        if length <= 0:
                            raise ValueError
                        start = max(0, len(data) - length)
                    else:
                        start = int(left)
                        if right:
                            end = min(end, int(right))
                except ValueError:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{len(data)}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if start > end or start >= len(data):
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{len(data)}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                end = min(end, len(data) - 1)
                status = 206
        body = data[start:end + 1] if data else b""
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Accept-Ranges", "bytes")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # ---------- routes ----------
    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        route = parsed.path
        if route in ("/mcp", "/mcp/"):
            _mcp_module().handle_http(self, "GET")
            return
        if route == "/api/health":
            self._json(200, {
                "ok": True,
                "name": "plot-editor",
                "version": updater.read_version_info(ROOT)["version"],
                "scriptMode": not SINGLE_MODE,
                "plugins": True,
            })
            return
        if route == "/api/update/check":
            try:
                info = updater.check_update(ROOT)
            except updater.UpdateError as exc:
                self._error(502, str(exc))
                return
            except Exception as exc:
                self._error(500, f"检查更新失败：{exc}")
                return
            info["mode"] = "local"
            info["canAutoUpdate"] = True
            self._json(200, info)
            return
        if route == "/api/plugins":
            with LOCK:
                try:
                    plugins = read_plugins()
                except Exception as exc:
                    self._error(500, f"读取插件失败：{exc}")
                    return
            self._json(200, {"ok": True, "plugins": plugins})
            return
        if route == "/api/scripts":
            with LOCK:
                if SINGLE_MODE:
                    self._json(200, {"ok": True, "singleMode": True, "active": None, "scripts": []})
                    return
                index = sync_active_script()
                self._json(200, {
                    "ok": True,
                    "singleMode": False,
                    "active": index.get("active"),
                    "scripts": [script_summary(e) for e in index["scripts"]],
                })
            return
        if route == "/api/scripts/trash":
            with LOCK:
                try:
                    items = [] if SINGLE_MODE else list_script_trash()
                except Exception as exc:
                    self._error(500, f"读取回收站失败：{exc}")
                    return
            self._json(200, {"ok": True, "items": items})
            return
        if route == "/api/plot":
            with LOCK:
                sync_active_script()
                try:
                    data = read_plot(PLOT_PATH)
                except FileNotFoundError:
                    self._error(404, f"找不到剧情文件：{PLOT_PATH}")
                    return
                except Exception as exc:
                    self._error(500, f"读取 plot.json 失败：{exc}")
                    return
                self._json(
                    200,
                    {
                        "ok": True,
                        "data": data,
                        "path": plot_key(PLOT_PATH),
                        "absPath": str(PLOT_PATH),
                    },
                )
            return
        if route == "/api/items":
            with LOCK:
                sync_active_script()
                try:
                    data = read_items()
                except Exception as exc:
                    self._error(500, f"读取 items.json 失败：{exc}")
                    return
            self._json(200, {"ok": True, "data": data, "path": plot_key(ITEMS_PATH)})
            return
        if route == "/api/music":
            with LOCK:
                sync_active_script()
                try:
                    data = read_music()
                except Exception as exc:
                    self._error(500, f"读取 music.json 失败：{exc}")
                    return
            self._json(200, {"ok": True, "data": data, "path": plot_key(MUSIC_PATH)})
            return
        if route == "/api/achievements":
            with LOCK:
                sync_active_script()
                try:
                    data = read_achievements()
                except Exception as exc:
                    self._error(500, f"读取 achievements.json 失败：{exc}")
                    return
            self._json(200, {"ok": True, "data": data, "path": plot_key(ACHIEVEMENTS_PATH)})
            return
        if route == "/api/workspace":
            with LOCK:
                sync_active_script()
                try:
                    entry = workspace_entry()
                except Exception as exc:
                    self._error(500, f"读取工作区失败：{exc}")
                    return
            self._json(200, {"ok": True, **entry, "path": plot_key(PLOT_PATH)})
            return
        if route == "/api/music-file":
            with LOCK:
                sync_active_script()
            self._serve_music_file(parsed.query)
            return
        if route == "/" or route.startswith("/static/"):
            self._serve_static(route[len("/static/"):] if route.startswith("/static/") else "")
            return
        self._error(404, "not found")

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        route = parsed.path
        if route in ("/mcp", "/mcp/"):
            _mcp_module().handle_http(self, "POST")
            return
        try:
            body = self._read_json()
        except Exception as exc:
            self._error(400, f"请求不是合法 JSON：{exc}")
            return

        if route == "/api/update/apply":
            if not UPDATE_LOCK.acquire(blocking=False):
                self._error(409, "已有更新正在进行，请稍候")
                return
            restart = False
            try:
                try:
                    info = updater.check_update(ROOT)
                except updater.UpdateError as exc:
                    self._error(502, str(exc))
                    return
                if not info.get("updateAvailable"):
                    self._json(200, {
                        "ok": True,
                        "updated": False,
                        "upToDate": True,
                        "version": info.get("currentVersion") or updater.read_version_info(ROOT)["version"],
                    })
                    return
                tag = body.get("tag") if isinstance(body, dict) else None
                version = body.get("version") if isinstance(body, dict) else None
                if isinstance(tag, str) and tag.strip() and tag.strip() != info.get("tag"):
                    self._error(409, "远端版本已变化，请重新检查更新")
                    return
                if isinstance(version, str) and version.strip() and updater.normalize_version(version) != info.get("latestVersion"):
                    self._error(409, "请求的版本与最新版本不一致，请重新检查更新")
                    return
                try:
                    result = updater.apply_update(
                        ROOT,
                        info=info,
                        expected_tag=tag.strip() if isinstance(tag, str) and tag.strip() else None,
                        expected_version=version.strip() if isinstance(version, str) and version.strip() else None,
                    )
                except updater.UpdateError as exc:
                    self._error(502, str(exc))
                    return
                except Exception as exc:
                    self._error(500, f"应用更新失败：{exc}")
                    return
                restart = bool(result.get("updated")) and os.environ.get("PLOT_EDITOR_NO_AUTO_RESTART") != "1"
                result["restarting"] = restart
                result["currentVersion"] = updater.read_version_info(ROOT)["version"]
                self._json(200, result)
            finally:
                UPDATE_LOCK.release()
            if restart:
                threading.Thread(
                    target=_schedule_restart,
                    args=(self.server,),
                    name="plot-editor-update-restart",
                ).start()
            return

        if route == "/api/plugins":
            raw = body.get("plugin") if isinstance(body, dict) else None
            if not isinstance(raw, dict):
                self._error(400, "缺少 plugin 对象")
                return
            with LOCK:
                try:
                    plugin = write_plugin(raw)
                except ValueError as exc:
                    self._error(400, str(exc))
                    return
                except Exception as exc:
                    self._error(500, f"保存插件失败：{exc}")
                    return
            self._json(200, {"ok": True, "plugin": plugin})
            return

        if route == "/api/plugins/delete":
            pid = body.get("id") if isinstance(body, dict) else None
            with LOCK:
                try:
                    delete_plugin(pid)
                except ValueError as exc:
                    self._error(400, str(exc))
                    return
                except Exception as exc:
                    self._error(500, f"删除插件失败：{exc}")
                    return
            self._json(200, {"ok": True, "id": pid})
            return

        if route == "/api/scripts":
            if SINGLE_MODE:
                self._error(400, "当前为单文件模式，不支持多脚本")
                return
            name = body.get("name")
            if not isinstance(name, str) or not name.strip():
                self._error(400, "脚本名称不能为空")
                return
            example = bool(body.get("example"))
            with LOCK:
                try:
                    entry = create_script_record(name, example)
                except Exception as exc:
                    self._error(500, f"新建脚本失败：{exc}")
                    return
                index = read_scripts_index()
                self._json(200, {
                    "ok": True,
                    "script": script_summary(entry),
                    "active": index.get("active"),
                    "scripts": [script_summary(e) for e in index["scripts"]],
                })
            return

        if route == "/api/scripts/open":
            if SINGLE_MODE:
                self._error(400, "当前为单文件模式，不支持多脚本")
                return
            sid = body.get("id")
            if not isinstance(sid, str) or not sid:
                self._error(400, "缺少脚本 id")
                return
            with LOCK:
                try:
                    index = read_scripts_index()
                    target = next((e for e in index["scripts"] if e.get("id") == sid), None)
                    if not target or not script_dir(sid).is_dir():
                        self._error(404, "脚本不存在")
                        return
                    index["active"] = sid
                    write_scripts_index(index)
                    sync_active_script()
                    self._json(200, {
                        "ok": True,
                        "script": script_summary(target),
                        "active": sid,
                        "scripts": [script_summary(e) for e in index["scripts"]],
                    })
                except Exception as exc:
                    self._error(400, f"打开脚本失败：{exc}")
            return

        if route == "/api/scripts/rename":
            if SINGLE_MODE:
                self._error(400, "当前为单文件模式，不支持多脚本")
                return
            sid = body.get("id")
            name = body.get("name")
            if not isinstance(sid, str) or not sid:
                self._error(400, "缺少脚本 id")
                return
            if not isinstance(name, str) or not name.strip():
                self._error(400, "脚本名称不能为空")
                return
            with LOCK:
                try:
                    entry = rename_script_record(sid, name)
                except Exception as exc:
                    self._error(400, f"重命名脚本失败：{exc}")
                    return
                index = read_scripts_index()
                self._json(200, {
                    "ok": True,
                    "script": script_summary(entry),
                    "active": index.get("active"),
                    "scripts": [script_summary(e) for e in index["scripts"]],
                })
            return

        if route == "/api/scripts/delete":
            if SINGLE_MODE:
                self._error(400, "当前为单文件模式，不支持多脚本")
                return
            sid = body.get("id")
            if not isinstance(sid, str) or not sid:
                self._error(400, "缺少脚本 id")
                return
            with LOCK:
                try:
                    index = delete_script_record(sid, bool(body.get("permanent")))
                except Exception as exc:
                    self._error(400, f"删除脚本失败：{exc}")
                    return
                sync_active_script()
                self._json(200, {
                    "ok": True,
                    "active": index.get("active"),
                    "scripts": [script_summary(e) for e in index["scripts"]],
                })
            return

        if route == "/api/scripts/restore":
            if SINGLE_MODE:
                self._error(400, "当前为单文件模式，不支持多脚本")
                return
            trash_name = body.get("trashName")
            if not isinstance(trash_name, str) or not trash_name:
                self._error(400, "缺少回收站条目名称")
                return
            with LOCK:
                try:
                    restored = restore_script_record(trash_name)
                except Exception as exc:
                    self._error(400, f"恢复脚本失败：{exc}")
                    return
                index = restored["index"]
                self._json(200, {
                    "ok": True,
                    "script": script_summary(restored["entry"]),
                    "active": index.get("active"),
                    "scripts": [script_summary(e) for e in index["scripts"]],
                })
            return

        if route == "/api/plot":
            with LOCK:
                active = sync_active_script().get("active")
                if not SINGLE_MODE and not active:
                    self._error(400, "尚未打开脚本")
                    return
                try:
                    data = body.get("data")
                    write_plot(PLOT_PATH, data)
                    touch_active_script()
                    saved_at = time.strftime("%Y-%m-%d %H:%M:%S")
                except Exception as exc:
                    self._error(500, f"保存失败：{exc}")
                    return
            self._json(200, {"ok": True, "path": plot_key(PLOT_PATH), "savedAt": saved_at})
            return

        if route == "/api/items":
            with LOCK:
                active = sync_active_script().get("active")
                if not SINGLE_MODE and not active:
                    self._error(400, "尚未打开脚本")
                    return
                try:
                    write_items(body.get("data"))
                    touch_active_script()
                    saved_at = time.strftime("%Y-%m-%d %H:%M:%S")
                except Exception as exc:
                    self._error(400, f"保存 items.json 失败：{exc}")
                    return
            self._json(200, {"ok": True, "path": plot_key(ITEMS_PATH), "savedAt": saved_at})
            return

        if route == "/api/music":
            with LOCK:
                active = sync_active_script().get("active")
                if not SINGLE_MODE and not active:
                    self._error(400, "尚未打开脚本")
                    return
                try:
                    write_music(body.get("data"))
                    touch_active_script()
                    saved_at = time.strftime("%Y-%m-%d %H:%M:%S")
                except Exception as exc:
                    self._error(400, f"保存 music.json 失败：{exc}")
                    return
            self._json(200, {"ok": True, "path": plot_key(MUSIC_PATH), "savedAt": saved_at})
            return

        if route == "/api/achievements":
            with LOCK:
                active = sync_active_script().get("active")
                if not SINGLE_MODE and not active:
                    self._error(400, "尚未打开脚本")
                    return
                try:
                    write_achievements(body.get("data"))
                    touch_active_script()
                    saved_at = time.strftime("%Y-%m-%d %H:%M:%S")
                except Exception as exc:
                    self._error(400, f"保存 achievements.json 失败：{exc}")
                    return
            self._json(200, {"ok": True, "path": plot_key(ACHIEVEMENTS_PATH), "savedAt": saved_at})
            return

        if route == "/api/workspace":
            with LOCK:
                active = sync_active_script().get("active")
                if not SINGLE_MODE and not active:
                    self._error(400, "尚未打开脚本")
                    return
                try:
                    ws = read_workspace()
                    key = plot_key(PLOT_PATH)
                    entry = ws["plots"].get(key, {})
                    if not isinstance(entry, dict):
                        entry = {}
                    if isinstance(body.get("layout"), dict):
                        entry["layout"] = body["layout"]
                    if isinstance(body.get("varMeta"), dict):
                        entry["varMeta"] = body["varMeta"]
                    ws["plots"][key] = entry
                    write_workspace(ws)
                except Exception as exc:
                    self._error(500, f"保存工作区失败：{exc}")
                    return
            self._json(200, {"ok": True})
            return

        if route == "/api/pinyin":
            mode = body.get("mode", "reflow")
            try:
                _prepare_pinyin()
                if mode == "reflow":
                    raw = body.get("raw", "")
                    if not isinstance(raw, str):
                        raise ValueError("raw 必须是字符串")
                    result = reflow_line(raw)
                    self._json(200, {"ok": True, **result})
                    return
                if mode == "code":
                    raw = body.get("raw", "")
                    if not isinstance(raw, str):
                        raise ValueError("raw 必须是字符串")
                    result = generate_code(raw)
                    self._json(200, {"ok": True, **result})
                    return
                if mode == "tokens":
                    tokens = body.get("tokens", [])
                    if not isinstance(tokens, list):
                        raise ValueError("tokens 必须是数组")
                    self._json(200, {"ok": True, "pinyins": generate_tokens(tokens)})
                    return
                if mode == "reflow_many":
                    raws = body.get("raws", [])
                    if not isinstance(raws, list):
                        raise ValueError("raws 必须是数组")
                    results = [reflow_line(str(r if r is not None else "")) for r in raws]
                    self._json(200, {"ok": True, "results": results})
                    return
                raise ValueError(f"未知 mode：{mode}")
            except Exception as exc:
                self._error(400, f"生成拼音失败：{exc}")
            return

        self._error(404, "not found")

    def do_DELETE(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path in ("/mcp", "/mcp/"):
            _mcp_module().handle_http(self, "DELETE")
            return
        self._error(404, "not found")

    def do_OPTIONS(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path in ("/mcp", "/mcp/"):
            _mcp_module().handle_http(self, "OPTIONS")
            return
        self._error(404, "not found")


def _schedule_restart(server) -> None:
    """更新完成后关闭当前服务，并用相同参数启动新进程。"""
    try:
        time.sleep(0.6)
        try:
            server.shutdown()
        except Exception:
            pass
        try:
            server.server_close()
        except Exception:
            pass
        time.sleep(0.3)
        args = [sys.executable, str(Path(__file__).resolve())]
        args.extend(sys.argv[1:])
        if "--no-open" not in args:
            args.append("--no-open")
        env = os.environ.copy()
        env["PLOT_EDITOR_RESTART"] = "1"
        subprocess.Popen(args, cwd=str(TOOL_DIR), env=env)
    except Exception as exc:
        sys.stderr.write(f"[plot-editor] 自动重启失败：{exc}\n")


def _bind_server(host: str, port: int, wait_seconds: float = 0.0) -> ThreadingHTTPServer:
    deadline = time.time() + max(0.0, wait_seconds)
    while True:
        try:
            return ThreadingHTTPServer((host, port), Handler)
        except OSError:
            if time.time() >= deadline:
                raise
            time.sleep(0.2)


def find_free_port(start: int) -> int:
    import socket

    for port in range(start, start + 30):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("找不到可用端口")


def main() -> int:
    global PLOT_PATH, DATA_DIR, DEFAULT_PLOT, ITEMS_PATH, MUSIC_PATH, ACHIEVEMENTS_PATH, SINGLE_MODE
    parser = argparse.ArgumentParser(description="PlotEditor · plot.json 可视化剧情编辑器")
    parser.add_argument("--plot", default=None, help="单文件模式：只编辑指定的 plot.json（默认多脚本模式）")
    parser.add_argument("--data-dir", default=None, help="数据目录（默认 data/；单文件模式下为 plot.json 同目录）")
    parser.add_argument("--port", type=int, default=8765, help="本地服务端口（默认 8765，占用时自动顺延）")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址（默认仅本机）")
    parser.add_argument("--no-open", action="store_true", help="不要自动打开浏览器")
    parser.add_argument("--quiet", action="store_true", help="不打印请求日志")
    args = parser.parse_args()

    if args.plot:
        SINGLE_MODE = True
        PLOT_PATH = Path(args.plot).resolve()
        DATA_DIR = Path(args.data_dir).resolve() if args.data_dir else PLOT_PATH.parent
        DEFAULT_PLOT = DATA_DIR / "plot.json"
        ITEMS_PATH = DATA_DIR / "items.json"
        MUSIC_PATH = DATA_DIR / "music.json"
        ACHIEVEMENTS_PATH = DATA_DIR / "achievements.json"
        if not PLOT_PATH.is_file() and seed_example_data(DATA_DIR, PLOT_PATH):
            print(f"[提示] 已用内置示例初始化数据目录：{DATA_DIR}")
        if not PLOT_PATH.is_file():
            print(f"[错误] 找不到剧情文件：{PLOT_PATH}", file=sys.stderr)
            return 1
        try:
            read_plot(PLOT_PATH)
        except Exception as exc:
            print(f"[错误] 读取 {PLOT_PATH} 失败：{exc}", file=sys.stderr)
            return 1
    else:
        SINGLE_MODE = False
        DATA_DIR = Path(args.data_dir).resolve() if args.data_dir else DATA_DIR
        DEFAULT_PLOT = DATA_DIR / "plot.json"
        ITEMS_PATH = DATA_DIR / "items.json"
        MUSIC_PATH = DATA_DIR / "music.json"
        ACHIEVEMENTS_PATH = DATA_DIR / "achievements.json"
        migrate_legacy_data()
        sync_active_script()

    port = args.port
    restarting = os.environ.get("PLOT_EDITOR_RESTART") == "1"
    try:
        server = _bind_server(args.host, port, wait_seconds=5.0 if restarting else 0.0)
    except OSError:
        port = find_free_port(port + 1)
        server = ThreadingHTTPServer((args.host, port), Handler)
    server.quiet = args.quiet
    url = f"http://{args.host}:{port}/"
    print(f"PlotEditor · 剧情编辑器已启动：{url}（v{updater.read_version_info(ROOT)['version']}）")
    if SINGLE_MODE:
        print(f"目标文件：{PLOT_PATH}")
    else:
        print(f"脚本目录：{scripts_dir()}")
    mcp_url = f"http://{args.host}:{port}/mcp"
    print(f"MCP 端点（外部 Agent 接入）：{mcp_url}")
    print("  也可单独运行 `python mcp_server.py`（stdio）或 `python mcp_server.py --http` 启动 MCP 服务。")
    print("按 Ctrl+C 停止。")
    if not args.no_open:
        try:
            webbrowser.open(url)
        except Exception:
            pass
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止。")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
