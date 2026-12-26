#!/usr/bin/env python3
"""PlotEditor MCP server.

把 PlotEditor 的剧本编辑能力暴露成 MCP 工具，让外部 MCP 客户端（Claude Desktop /
Cursor / VS Code Copilot / Cline 等）通过 MCP 协议驱动编辑器完成从零到构建。

两种运行方式：
  python mcp_server.py --data-dir data
      stdio 传输（默认），供桌面 MCP 客户端以子进程方式启动。
  python mcp_server.py --http --port 8766 --data-dir data
      Streamable HTTP 传输，端点为 http://127.0.0.1:8766/mcp。

同时 `python server.py` 启动的编辑器服务也内置了同一个端点：
  http://127.0.0.1:8765/mcp
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

import server as pe
import updater

MCP_SERVER_INFO = {
    "name": "plot-editor",
    "version": updater.read_version_info(Path(__file__).resolve().parent)["version"],
}
MCP_SUPPORTED_PROTOCOLS = ("2025-06-18", "2025-03-26", "2024-11-05")
MCP_DEFAULT_PROTOCOL = "2025-06-18"
MCP_MAX_BODY = 64 * 1024 * 1024
SCRIPT_RESULT_BUDGET = 14000

ITEM_TYPES = ["物品", "文档", "卡牌盒", "消耗品"]
EFFECT_OPS = ["set", "add", "sub", "toggle", "get"]
COND_OPS = ["==", "!=", ">=", "<=", ">", "<"]
VAR_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
PAR_DIRECTIVE_RE = re.compile(r"[#@]\(\s*par\s*,\s*([^)]*)\)")
KNOWN_DIRECTIVES = {
    "fcl", "bcl", "stc", "sts", "stl", "cls", "sgm",
    "doc", "get", "msc", "ach", "par",
}
SENTENCE_ENDERS = set("。！？!?…；;｡")
SENTENCE_CLOSERS = set("”’」』）)】》\"'…")
_MISSING = object()


class ToolError(Exception):
    """工具执行错误（以 isError 结果返回给 MCP 客户端）。"""


class RpcError(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


# ---------------------------------------------------------------- config / io

def configure(data_dir: str | None = None, plot: str | None = None) -> None:
    """初始化 server 模块的数据路径（与 server.py 的 main 保持同一套规则）。"""
    if plot:
        pe.SINGLE_MODE = True
        pe.PLOT_PATH = Path(plot).resolve()
        pe.DATA_DIR = Path(data_dir).resolve() if data_dir else pe.PLOT_PATH.parent
        pe.DEFAULT_PLOT = pe.DATA_DIR / "plot.json"
        pe.ITEMS_PATH = pe.DATA_DIR / "items.json"
        pe.MUSIC_PATH = pe.DATA_DIR / "music.json"
        pe.ACHIEVEMENTS_PATH = pe.DATA_DIR / "achievements.json"
        if not pe.PLOT_PATH.is_file():
            pe.seed_example_data(pe.DATA_DIR, pe.PLOT_PATH)
        if not pe.PLOT_PATH.is_file():
            raise FileNotFoundError(f"找不到剧情文件：{pe.PLOT_PATH}")
        pe.read_plot(pe.PLOT_PATH)
    else:
        pe.SINGLE_MODE = False
        pe.DATA_DIR = Path(data_dir).resolve() if data_dir else pe.DATA_DIR
        pe.DEFAULT_PLOT = pe.DATA_DIR / "plot.json"
        pe.ITEMS_PATH = pe.DATA_DIR / "items.json"
        pe.MUSIC_PATH = pe.DATA_DIR / "music.json"
        pe.ACHIEVEMENTS_PATH = pe.DATA_DIR / "achievements.json"
        pe.migrate_legacy_data()
        pe.sync_active_script()


def _ensure_script_open() -> None:
    if pe.SINGLE_MODE:
        if not pe.PLOT_PATH.is_file():
            raise ToolError(f"找不到剧情文件：{pe.PLOT_PATH}")
        return
    index = pe.sync_active_script()
    if not index.get("active"):
        raise ToolError("尚未打开脚本：请先调用 create_script 新建脚本，或 open_script 打开已有脚本（list_scripts 查看现有脚本）。")
    if not pe.PLOT_PATH.is_file():
        raise ToolError(f"找不到当前脚本的 plot.json：{pe.PLOT_PATH}")


def _read_plot_current() -> dict:
    try:
        return pe.read_plot(pe.PLOT_PATH)
    except FileNotFoundError:
        raise ToolError(f"找不到 plot.json：{pe.PLOT_PATH}")
    except Exception as exc:
        raise ToolError(f"读取 plot.json 失败：{exc}")


def _read_items_current() -> dict:
    if not pe.ITEMS_PATH.is_file():
        return {"items": []}
    try:
        return pe.read_items()
    except Exception as exc:
        raise ToolError(f"读取 items.json 失败：{exc}")


def _read_music_current() -> dict:
    if not pe.MUSIC_PATH.is_file():
        return {"tracks": [], "default_track": 0}
    try:
        return pe.read_music()
    except Exception as exc:
        raise ToolError(f"读取 music.json 失败：{exc}")


def _read_achievements_current() -> dict:
    if not pe.ACHIEVEMENTS_PATH.is_file():
        return {"achievements": []}
    try:
        return pe.read_achievements()
    except Exception as exc:
        raise ToolError(f"读取 achievements.json 失败：{exc}")


def _read_var_meta() -> dict:
    try:
        meta = pe.workspace_entry().get("varMeta", {})
        return meta if isinstance(meta, dict) else {}
    except Exception:
        return {}


def _workspace_mutate(mutator: Callable[[dict], None]) -> None:
    ws = pe.read_workspace()
    key = pe.plot_key(pe.PLOT_PATH)
    entry = ws["plots"].get(key)
    if not isinstance(entry, dict):
        entry = {}
    mutator(entry)
    ws["plots"][key] = entry
    pe.write_workspace(ws)


def _write_var_meta(name: str, meta: dict) -> None:
    def mutate(entry: dict) -> None:
        vm = entry.get("varMeta")
        if not isinstance(vm, dict):
            vm = {}
        if meta:
            vm[name] = meta
        else:
            vm.pop(name, None)
        entry["varMeta"] = vm

    _workspace_mutate(mutate)


def _rename_layout(old_id: str, new_id: str) -> None:
    def mutate(entry: dict) -> None:
        layout = entry.get("layout")
        if isinstance(layout, dict) and old_id in layout:
            layout[new_id] = layout[old_id]
            del layout[old_id]
            entry["layout"] = layout

    try:
        _workspace_mutate(mutate)
    except Exception:
        pass


def _remove_layout(node_id: str) -> None:
    def mutate(entry: dict) -> None:
        layout = entry.get("layout")
        if isinstance(layout, dict) and node_id in layout:
            del layout[node_id]
            entry["layout"] = layout

    try:
        _workspace_mutate(mutate)
    except Exception:
        pass


def _touch() -> None:
    try:
        pe.touch_active_script()
    except Exception:
        pass


# --------------------------------------------------------------- text helpers

def strip_directives(raw: str) -> str:
    return re.sub(r"[#@]\([^)]*\)\s?", "", str(raw or ""))


def is_directive_only_line(line: str) -> bool:
    s = str(line or "")
    return bool(re.search(r"[#@]\(", s)) and not strip_directives(s).strip()


def split_sentences(paragraph: str) -> list[str]:
    s = str(paragraph or "")
    out: list[str] = []
    cur = ""
    i = 0
    n = len(s)
    while i < n:
        ch = s[i]
        cur += ch
        if ch in SENTENCE_ENDERS:
            while i + 1 < n and (s[i + 1] in SENTENCE_ENDERS or s[i + 1] in SENTENCE_CLOSERS):
                i += 1
                cur += s[i]
            if cur.strip():
                out.append(cur.strip())
            cur = ""
        i += 1
    if cur.strip():
        out.append(cur.strip())
    return out


def split_passage_to_lines(text: Any, mode: str = "sentence", max_len: int = 0) -> list[str]:
    normalized = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    lines: list[str] = []
    for raw_line in normalized.split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        if mode == "whole":
            if max_len and len(line) > max_len:
                for i in range(0, len(line), max_len):
                    lines.append(line[i:i + max_len])
            else:
                lines.append(line)
        else:
            pieces = split_sentences(line)
            if not pieces:
                continue
            if max_len:
                for piece in pieces:
                    if len(piece) <= max_len:
                        lines.append(piece)
                    else:
                        for i in range(0, len(piece), max_len):
                            lines.append(piece[i:i + max_len])
            else:
                lines.extend(pieces)
    return lines


def raw_to_editable_line(raw: Any) -> str:
    return str(raw or "").replace("'", "")


def combined_raw_text(arr: Any) -> str:
    if not isinstance(arr, list):
        return ""
    lines: list[str] = []
    for i in range(0, len(arr), 2):
        lines.append(raw_to_editable_line(arr[i]))
    return "\n".join(lines)


def text_to_pairs(text: Any) -> list[str]:
    if isinstance(text, list):
        source = "\n".join(str(x) for x in text)
    else:
        source = "" if text is None else str(text)
    if not source.strip():
        return ["", ""]
    lines = split_passage_to_lines(source, "sentence", 0)
    if not lines:
        return ["", ""]
    try:
        pe._prepare_pinyin()
    except Exception:
        pass
    pairs: list[str] = []
    for line in lines:
        if line == "":
            pairs.extend(["", ""])
            continue
        if is_directive_only_line(line):
            pairs.extend([line + "'", ""])
            continue
        raw = line
        try:
            result = pe.reflow_line(raw)
            pairs.extend([str(result.get("raw", raw)), str(result.get("code", ""))])
        except Exception:
            pairs.extend([raw, ""])
    return pairs


# ---------------------------------------------------------- condition helpers

def split_top_js(s: str, op: str) -> list[str]:
    out: list[str] = []
    cur = ""
    depth = 0
    i = 0
    n = len(s)
    while i < n:
        c = s[i]
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
        elif depth == 0 and i + 1 < n and c == op[0] and s[i + 1] == op[1]:
            out.append(cur.strip())
            cur = ""
            i += 2
            continue
        cur += c
        i += 1
    out.append(cur.strip())
    return out


def strip_outer_parens_js(t: str) -> str:
    s = t.strip()
    while len(s) >= 2 and s[0] == "(" and s[-1] == ")":
        depth = 0
        wrapped = True
        for i in range(len(s) - 1):
            if s[i] == "(":
                depth += 1
            elif s[i] == ")":
                depth -= 1
            if depth == 0:
                wrapped = False
                break
        if not wrapped:
            break
        s = s[1:-1].strip()
    return s


def condition_syntax_error_after_balance(s: str, depth: int) -> str | None:
    if depth != 0:
        return "括号没有配对"
    for or_term in split_top_js(s, "||"):
        if not or_term:
            return "|| 有一边是空的"
        for and_term in split_top_js(or_term, "&&"):
            if not and_term:
                return "&& 有一边是空的"
            t = strip_outer_parens_js(and_term)
            if "||" in t or "&&" in t:
                inner = condition_syntax_error(t)
                if inner:
                    return inner
                continue
            if re.fullmatch(r'!?has_item\s*\(\s*(?:"[A-Za-z0-9_-]+"|[A-Za-z0-9_-]+)\s*\)', t):
                continue
            if "has_item" in t:
                return "道具条件格式应为 has_item(编号) 或 !has_item(编号)"
            m = re.match(r"^(\S+)\s+(\S+)\s*(.*)$", t)
            if not m:
                if not t.strip():
                    return "缺少变量名"
                return "缺少运算符（比较要写 ==，不是 =）"
            name, op, right_raw = m.group(1), m.group(2), m.group(3)
            right = right_raw.strip()
            if not name:
                return "缺少变量名"
            if not VAR_NAME_RE.fullmatch(name):
                return f'变量名 "{name}" 不合法（只能包含字母、数字、下划线，且不能以数字开头）'
            if not op:
                return "缺少运算符（比较要写 ==，不是 =）"
            if op not in COND_OPS:
                return f'运算符 "{op}" 不认识（比较要写 ==，不是 =）'
            if not right:
                return f"运算符 {op} 后面没有值"
    return None


def condition_syntax_error(expr: Any) -> str | None:
    s = str(expr or "").strip()
    if not s:
        return None
    depth = 0
    for c in s:
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth < 0:
                return "右括号多了一个"
    return condition_syntax_error_after_balance(s, depth)


def condition_item_ids(expr: Any) -> list[str]:
    return [
        m.group(1) or m.group(2)
        for m in re.finditer(
            r'!?has_item\s*\(\s*(?:"([A-Za-z0-9_-]+)"|([A-Za-z0-9_-]+))\s*\)',
            str(expr or ""),
        )
    ]


def extract_condition_vars(expr: Any) -> list[str]:
    return re.findall(
        r"(?<![A-Za-z0-9_-])([A-Za-z_][A-Za-z0-9_]*)\s*(?:==|!=|>=|<=|>|<)",
        str(expr or ""),
    )


# ------------------------------------------------------------ data utilities

def item_list(items_data: dict) -> list:
    items = items_data.get("items") if isinstance(items_data, dict) else None
    return items if isinstance(items, list) else []


def item_ids_set(items_data: dict) -> set[str]:
    out: set[str] = set()
    for item in item_list(items_data):
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            out.add(item["id"])
    return out


def music_tracks(music_data: dict) -> list:
    tracks = music_data.get("tracks") if isinstance(music_data, dict) else None
    return tracks if isinstance(tracks, list) else []


def music_track_ids(music_data: dict) -> set[int]:
    out: set[int] = set()
    for track in music_tracks(music_data):
        if isinstance(track, dict):
            tid = track.get("id")
            if isinstance(tid, int) and not isinstance(tid, bool):
                out.add(tid)
    return out


def achievements_list(ach_data: dict) -> list:
    items = ach_data.get("achievements") if isinstance(ach_data, dict) else None
    return items if isinstance(items, list) else []


def achievement_ids(ach_data: dict) -> set[str]:
    out: set[str] = set()
    for ach in achievements_list(ach_data):
        if isinstance(ach, dict) and isinstance(ach.get("id"), str):
            out.add(ach["id"])
    return out


def is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def effect_value_type(value: Any) -> str:
    if isinstance(value, bool):
        return "bool"
    if is_number(value):
        return "int"
    if isinstance(value, str):
        return "string"
    return "unknown"


def effect_op_label(op: Any) -> str:
    labels = {"set": "设置", "add": "增加", "sub": "减少", "toggle": "取反", "get": "获得道具"}
    return labels.get(str(op or "set"), str(op))


def js_type_name(value: Any) -> str:
    if value is None:
        return "object"
    if isinstance(value, bool):
        return "boolean"
    if is_number(value):
        return "number"
    if isinstance(value, str):
        return "string"
    return "object"


def _check_condition(cond: Any, where: str, items_data: dict) -> str:
    if cond is None:
        return ""
    s = str(cond).strip()
    if not s:
        return ""
    err = condition_syntax_error(s)
    if err:
        raise ToolError(f"{where} 条件语法错误：{err}")
    ids = item_ids_set(items_data)
    for item_id in condition_item_ids(s):
        if item_id not in ids:
            raise ToolError(f"{where} 引用了不存在的道具「{item_id}」，请先用 create_item 创建道具")
    return s


def normalize_choices(raw_list: Any, items_data: dict) -> list[dict]:
    if not isinstance(raw_list, list):
        raise ToolError("choices 必须是数组")
    out: list[dict] = []
    for i, raw in enumerate(raw_list):
        if not isinstance(raw, dict):
            raise ToolError(f"choices[{i}] 必须是对象")
        choice: dict[str, Any] = {
            "text": "" if raw.get("text") is None else str(raw.get("text")),
            "to_id": str(raw.get("to_id", raw.get("to", "")) or "").strip(),
        }
        cond = raw.get("condition")
        if cond is not None and str(cond).strip():
            choice["condition"] = _check_condition(cond, f"choices[{i}]", items_data)
        out.append(choice)
    return out


def normalize_effects(raw_list: Any, items_data: dict) -> list[dict]:
    if not isinstance(raw_list, list):
        raise ToolError("effects 必须是数组")
    ids = item_ids_set(items_data)
    out: list[dict] = []
    for i, raw in enumerate(raw_list):
        if not isinstance(raw, dict):
            raise ToolError(f"effects[{i}] 必须是对象")
        op = str(raw.get("op") if raw.get("op") is not None else "").strip()
        if op not in EFFECT_OPS:
            raise ToolError(f"effects[{i}].op 无效：{op}（支持 set/add/sub/toggle/get）")
        key = str(raw.get("key") if raw.get("key") is not None else "").strip()
        if not key:
            raise ToolError(f"effects[{i}].key 不能为空")
        if op != "get" and not VAR_NAME_RE.fullmatch(key):
            raise ToolError(f"effects[{i}].key 变量名「{key}」不合法：只能包含字母、数字、下划线，且不能以数字开头")
        eff: dict[str, Any] = {"op": op, "key": key}
        if op == "get":
            if key not in ids:
                raise ToolError(f"effects[{i}] 获得道具引用了不存在的道具「{key}」，请先用 create_item 创建道具")
        elif op != "toggle":
            value = raw.get("value", _MISSING)
            if isinstance(value, str) and re.fullmatch(r"-?\d+(?:\.\d+)?", value.strip()):
                num = float(value.strip())
                value = int(num) if num.is_integer() else num
            if op == "set":
                if value is _MISSING or value is None or not isinstance(value, (bool, int, float, str)):
                    raise ToolError(f"effects[{i}].value 需要是数字、布尔值或字符串")
            elif op == "add":
                if value is _MISSING or value is None or isinstance(value, bool) or not isinstance(value, (int, float, str)):
                    raise ToolError(f"effects[{i}] 增加操作需要数字或字符串 value")
            elif op == "sub":
                if not is_number(value) or not math.isfinite(float(value)):
                    raise ToolError(f"effects[{i}] 减少操作需要数字 value")
            eff["value"] = value
        cond = raw.get("condition")
        if cond is not None and str(cond).strip():
            eff["condition"] = _check_condition(cond, f"effects[{i}]", items_data)
        out.append(eff)
    return out


def normalize_random_texts(raw_list: Any, items_data: dict) -> list[dict]:
    if not isinstance(raw_list, list):
        raise ToolError("random_texts 必须是数组")
    out: list[dict] = []
    for i, raw in enumerate(raw_list):
        if not isinstance(raw, dict):
            raise ToolError(f"random_texts[{i}] 必须是对象")
        entry: dict[str, Any] = {"text": text_to_pairs(raw.get("text"))}
        cond = raw.get("condition")
        if cond is not None and str(cond).strip():
            entry["condition"] = _check_condition(cond, f"random_texts[{i}]", items_data)
        weight = raw.get("weight")
        if weight is not None and weight != "":
            if isinstance(weight, bool) or not is_number(weight) or weight < 0:
                raise ToolError(f"random_texts[{i}].weight 必须是非负数字")
            entry["weight"] = weight
        out.append(entry)
    return out


def prepare_node_fields(args: dict, existing: dict | None, items_data: dict) -> dict:
    fields: dict[str, Any] = {}
    if "text" in args or existing is None:
        fields["text"] = text_to_pairs(args.get("text"))
    if "choices" in args:
        fields["choices"] = normalize_choices(args.get("choices"), items_data)
    if "effects" in args:
        fields["effects"] = normalize_effects(args.get("effects"), items_data)
    if "random_texts" in args:
        fields["random_texts"] = normalize_random_texts(args.get("random_texts"), items_data)
    if "parameter" in args:
        raise ToolError("parameter 字段已移除：变量占位改为在 text 里写 #(par,变量名)，并在 effects 里给同名变量赋值")
    if "hide_bar" in args:
        fields["hide_bar"] = False if args.get("hide_bar") is None else bool(args.get("hide_bar"))
    return fields


def missing_targets(choices: Any, nodes: dict) -> list[str]:
    missing: list[str] = []
    if not isinstance(choices, list):
        return missing
    for c in choices:
        if isinstance(c, dict):
            to_id = c.get("to_id")
            if to_id and to_id not in nodes and to_id not in missing:
                missing.append(to_id)
    return missing


def unique_node_id(nodes: dict, base: str = "node") -> str:
    if base not in nodes:
        return base
    i = 1
    while f"{base}_{i}" in nodes:
        i += 1
    return f"{base}_{i}"


# --------------------------------------------------------------- validation

def analyze_variables(data: dict, var_meta: dict | None = None) -> dict:
    var_meta = var_meta if isinstance(var_meta, dict) else {}
    by_name: dict[str, dict] = {}

    def ensure(name: str) -> dict:
        if name not in by_name:
            by_name[name] = {"name": name, "writes": [], "reads": [], "types": set()}
        return by_name[name]

    nodes = data.get("nodes") if isinstance(data, dict) else {}
    if not isinstance(nodes, dict):
        nodes = {}
    for nid, node in nodes.items():
        if not isinstance(node, dict):
            continue
        effects = node.get("effects")
        if isinstance(effects, list):
            for ei, eff in enumerate(effects):
                if not isinstance(eff, dict):
                    continue
                key = eff.get("key")
                op = eff.get("op")
                if key and op != "get":
                    v = ensure(str(key))
                    v["writes"].append({
                        "nodeId": nid,
                        "where": f"effects[{ei}] {effect_op_label(op)}",
                        "detail": f"{effect_op_label(op)} {key} = {json.dumps(eff.get('value'), ensure_ascii=False)}",
                        "section": "effects",
                        "effectIndex": ei,
                        "field": "value",
                    })
                    if op == "toggle":
                        v["types"].add("bool")
                    elif op in ("add", "sub"):
                        value = eff.get("value")
                        if is_number(value):
                            v["types"].add("int")
                        elif isinstance(value, str) and op == "add":
                            v["types"].add("string")
                    elif op in ("set", None, ""):
                        t = effect_value_type(eff.get("value"))
                        if t != "unknown":
                            v["types"].add(t)

        def add_condition(cond: Any, where: str, extra: dict) -> None:
            if not cond or not str(cond).strip():
                return
            for name in extract_condition_vars(cond):
                v = ensure(name)
                v["reads"].append({"nodeId": nid, "where": where, "detail": str(cond), **extra})

        if isinstance(effects, list):
            for ei, eff in enumerate(effects):
                if isinstance(eff, dict) and eff.get("condition"):
                    add_condition(eff.get("condition"), f"effects[{ei}].condition", {
                        "section": "effects", "effectIndex": ei, "field": "condition",
                    })
        choices = node.get("choices")
        if isinstance(choices, list):
            for ci, c in enumerate(choices):
                if isinstance(c, dict) and c.get("condition"):
                    add_condition(c.get("condition"), f"choices[{ci}].condition", {
                        "section": "choices", "choiceIndex": ci,
                    })
        rts = node.get("random_texts")
        if isinstance(rts, list):
            for ri, rt in enumerate(rts):
                if isinstance(rt, dict) and rt.get("condition"):
                    add_condition(rt.get("condition"), f"random_texts[{ri}].condition", {
                        "section": "random", "rtIndex": ri, "field": "condition",
                    })
        def add_par_directives(texts: list[str], where_prefix: str, extra: dict) -> None:
            for raw_text in texts:
                for pm in PAR_DIRECTIVE_RE.finditer(raw_text):
                    pname = pm.group(1).strip()
                    if not pname:
                        continue
                    v = ensure(pname)
                    v["reads"].append({
                        "nodeId": nid,
                        "where": f"{where_prefix} {pm.group(0)}",
                        "detail": pm.group(0),
                        **extra,
                    })
                    info = var_meta.get(pname)
                    if isinstance(info, dict) and info.get("type"):
                        v["types"].add(str(info["type"]))

        node_text = node.get("text")
        if isinstance(node_text, list):
            add_par_directives([str(x) for x in node_text], "text", {"section": "text", "field": "raw"})
        if isinstance(rts, list):
            for ri, rt in enumerate(rts):
                if isinstance(rt, dict) and isinstance(rt.get("text"), list):
                    add_par_directives([str(x) for x in rt["text"]], f"random_texts[{ri}].text", {
                        "section": "random", "rtIndex": ri, "field": "raw",
                    })

    all_names = set(by_name.keys())
    for nid, node in nodes.items():
        if not isinstance(node, dict):
            continue
        effects = node.get("effects")
        if not isinstance(effects, list):
            continue
        for ei, eff in enumerate(effects):
            if not isinstance(eff, dict):
                continue
            op = eff.get("op") or "set"
            value = eff.get("value")
            if op == "set" and isinstance(value, str) and value in all_names:
                v = ensure(value)
                v["reads"].append({
                    "nodeId": nid,
                    "where": f"effects[{ei}].value",
                    "detail": f"设置 {eff.get('key')} = {value}（复制变量）",
                    "section": "effects",
                    "effectIndex": ei,
                    "field": "value",
                })
    return {"byName": by_name, "allNames": all_names}


def directive_errors(raw: str, items_ids: set[str], music_ids: set[int], ach_ids: set[str], extra_directives: set[str] | None = None) -> list[dict]:
    out: list[dict] = []
    known = KNOWN_DIRECTIVES | (extra_directives or set())
    for m in re.finditer(r"[#@]\(([^)]*)\)", raw):
        full = m.group(0)
        inside = m.group(1)
        parts = [s.strip() for s in inside.split(",")]
        name = parts[0]
        if name not in known:
            out.append({"severity": "warning", "message": f"未知指令 {full}（内置指令和 plugin_directives 都没有声明它，游戏可能当成正文念出来）"})
            continue
        next_idx = m.end()
        next_ch = raw[next_idx] if next_idx < len(raw) else ""
        trailing_marker = next_ch == "'" and next_idx == len(raw) - 1
        if name != "par" and next_ch and not trailing_marker and not next_ch.isspace():
            out.append({"severity": "warning", "message": f'指令 {full} 后面缺少空格（建议写成 "{full} "，否则会与后文连在一起）'})
        args = parts[1:]

        def int_arg(s: str) -> bool:
            return bool(re.fullmatch(r"-?\d+", s))

        if name in ("fcl", "bcl"):
            if len(args) != 3 or not all(int_arg(a) for a in args) or any(int(a) < 0 or int(a) > 255 for a in args):
                out.append({"severity": "warning", "message": f"指令 {full} 需要 3 个 0..255 的数字，如 #({name},8,8,8)"})
        elif name in ("stc", "sts"):
            if len(args) != 1 or not int_arg(args[0]) or int(args[0]) < 0:
                out.append({"severity": "warning", "message": f"指令 {full} 需要 1 个非负整数毫秒值"})
        elif name == "stl":
            if len(args) != 1 or args[0] not in ("l", "m", "r"):
                out.append({"severity": "warning", "message": f"指令 {full} 的对齐只能是 l / m / r"})
        elif name == "cls":
            if len(args) != 0 and not (len(args) == 1 and args[0] == ""):
                out.append({"severity": "warning", "message": f"指令 {full} 不需要参数"})
        elif name == "sgm":
            key = args[0] if args else ""
            ok = bool(key) and re.fullmatch(r"[^\s,]+", key) is not None and all(re.fullmatch(r"[A-Za-z0-9_]+", a) is not None for a in args[1:])
            if not ok:
                out.append({"severity": "warning", "message": f"指令 {full} 参数不合法（应为 #(sgm,<小游戏id>,<参数…>)；参数只能包含字母、数字、下划线）"})
        elif name == "doc":
            if len(args) != 1 or args[0] not in ("b", "e"):
                out.append({"severity": "warning", "message": f"指令 {full} 需要 b 或 e（#(doc,b) / #(doc,e)）"})
        elif name == "get":
            if len(args) != 1 or not args[0]:
                out.append({"severity": "warning", "message": f"指令 {full} 需要一个道具编号，如 #(get,1)"})
            elif args[0] not in items_ids:
                out.append({"severity": "warning", "message": f"指令 {full} 引用了 items.json 中不存在的道具编号"})
        elif name == "msc":
            if len(args) != 1 or not int_arg(args[0]) or int(args[0]) < 0 or (int(args[0]) != 0 and int(args[0]) not in music_ids):
                out.append({"severity": "warning", "message": f"指令 {full} 的曲号应为 0（停止）或 music.json 中已定义的曲目编号"})
        elif name == "ach":
            if len(args) != 1 or not args[0]:
                out.append({"severity": "warning", "message": f"指令 {full} 需要一个成就编号，如 #(ach,first_ending)"})
            elif args[0] not in ach_ids:
                out.append({"severity": "warning", "message": f"指令 {full} 引用了 achievements.json 中不存在的成就编号"})
        elif name == "par":
            if len(args) != 1 or not VAR_NAME_RE.fullmatch(args[0]):
                out.append({"severity": "warning", "message": f"指令 {full} 需要一个变量名，如 #(par,变量名)（变量名只能包含字母、数字、下划线，且不能以数字开头）"})
    without_valid = re.sub(r"[#@]\([^)]*\)", "", raw)
    if re.search(r"[#@]\([^)]*$", without_valid):
        out.append({"severity": "error", "message": '指令括号没有闭合（缺少右括号 ")"）'})
    return out


def validate_all(data: dict, items_data: dict, music_data: dict, ach_data: dict, var_meta: dict, extra_directives: set[str] | None = None) -> list[dict]:
    issues: list[dict] = []
    nodes = data.get("nodes") if isinstance(data, dict) else {}
    if not isinstance(nodes, dict):
        nodes = {}
    ids = list(nodes.keys())
    items_ids = item_ids_set(items_data)
    music_ids = music_track_ids(music_data)
    ach_ids = achievement_ids(ach_data)

    def push(severity: str, node_id: str | None, section: str | None, message: str, **extra: Any) -> None:
        item: dict[str, Any] = {"severity": severity, "nodeId": node_id or None, "section": section or None, "message": message}
        item.update(extra)
        issues.append(item)

    if not ids:
        push("error", None, None, "剧情里没有任何节点。")
    start_node = data.get("start_node") if isinstance(data, dict) else None
    if not isinstance(start_node, str) or not start_node:
        if ids:
            push("warning", None, None, "没有设置 start_node，游戏会回退到第一个节点。")
    elif start_node not in nodes:
        push("error", start_node, "basic", f"start_node 指向不存在的节点「{start_node}」。", field="id")

    analyze = analyze_variables(data, var_meta)
    all_vars = analyze["byName"]

    def check_condition(cond: Any, node_id: str, where: str, section: str, **extra: Any) -> None:
        if cond is None or not str(cond).strip():
            return
        err = condition_syntax_error(cond)
        if err:
            push("error", node_id, section, f"{where} 条件语法错误：{err}（条件：{cond}）", **extra)
        for item_id in condition_item_ids(cond):
            if item_id not in items_ids:
                push("error", node_id, section, f"{where} 引用了不存在的道具编号「{item_id}」。", **extra)

    def check_text_array(arr: Any, node_id: str, where: str, section: str, **loc_base: Any) -> None:
        if arr is _MISSING:
            return
        if not isinstance(arr, list):
            if isinstance(arr, str) and arr == "":
                push("warning", node_id, section, f"{where} 是空字符串而不是数组（游戏会忽略它）；在检查器里添加段落会自动改成数组。", **loc_base)
            else:
                push("error", node_id, section, f"{where} 必须是数组（当前是 {js_type_name(arr)}，游戏会忽略这段正文）。", **loc_base)
            return
        for i, item in enumerate(arr):
            loc = dict(loc_base)
            loc.update({
                "arrayIndex": i,
                "pairIndex": i // 2,
                "field": "raw" if i % 2 == 0 else "code",
            })
            if not isinstance(item, str):
                push("error", node_id, section, f"{where}[{i}] 不是字符串，游戏读取时会崩。", **loc)
                continue
            for e in directive_errors(item, items_ids, music_ids, ach_ids, extra_directives):
                push(e["severity"], node_id, section, f"{where}[{i}]（原文「{item}」）：{e['message']}", **loc)
        if len(arr) % 2 == 1:
            loc = dict(loc_base)
            loc.update({"pairIndex": len(arr) // 2, "field": "raw"})
            push("warning", node_id, section, f"{where} 数组长度是奇数（{len(arr)}），最后一项会被游戏忽略。", **loc)

    for node_id, node_raw in nodes.items():
        if not isinstance(node_raw, dict):
            push("error", node_id, "node", "节点数据不是对象，游戏读取时会崩。")
            continue
        node = node_raw
        par_texts: list[str] = []
        if isinstance(node.get("text"), list):
            par_texts.extend(str(x) for x in node["text"])
        par_rts = node.get("random_texts")
        if isinstance(par_rts, list):
            for rt in par_rts:
                if isinstance(rt, dict) and isinstance(rt.get("text"), list):
                    par_texts.extend(str(x) for x in rt["text"])
        for par_text in par_texts:
            for pm in PAR_DIRECTIVE_RE.finditer(par_text):
                pname = pm.group(1).strip()
                if not VAR_NAME_RE.fullmatch(pname):
                    push("error", node_id, "text", f"变量占位指令 {pm.group(0)} 的变量名「{pname}」不合法：只能包含字母、数字、下划线，且不能以数字开头。", field="raw")
                    continue
                p_info = all_vars.get(pname)
                if p_info and not p_info["writes"] and pname != "random_text":
                    push("warning", node_id, "text", f"变量占位指令 {pm.group(0)} 引用的变量 {pname} 没有被任何 effects 赋值。", field="raw")
        hide_bar = node.get("hide_bar", _MISSING)
        if hide_bar is not _MISSING and not isinstance(hide_bar, bool):
            push("warning", node_id, "basic", "hide_bar 必须是 true / false。", field="hideBar")

        check_text_array(node.get("text", _MISSING), node_id, "text", "text")

        rts = node.get("random_texts", _MISSING)
        if rts is not _MISSING:
            if not isinstance(rts, list):
                push("error", node_id, "random", "random_texts 必须是数组。")
            else:
                for ri, rt in enumerate(rts):
                    if not isinstance(rt, dict):
                        push("error", node_id, "random", f"random_texts[{ri}] 不是对象。", rtIndex=ri)
                        continue
                    check_text_array(rt.get("text", _MISSING), node_id, f"random_texts[{ri}].text", "random", rtIndex=ri)
                    check_condition(rt.get("condition"), node_id, f"random_texts[{ri}]", "random", rtIndex=ri, field="condition")
                    if isinstance(rt.get("condition"), str) and re.search(r"\brandom_text\b", rt["condition"]):
                        push("warning", node_id, "random", f"random_texts[{ri}].condition 里的 random_text 在这一步还没抽定，条件永远不成立。", rtIndex=ri, field="condition")
                    if "weight" in rt:
                        weight = rt.get("weight")
                        if isinstance(weight, bool) or not is_number(weight) or weight < 0:
                            push("error", node_id, "random", f"random_texts[{ri}].weight 必须是非负数字。", rtIndex=ri, field="weight")

        choices = node.get("choices", _MISSING)
        if choices is not _MISSING:
            if not isinstance(choices, list):
                push("error", node_id, "choices", "choices 必须是数组。")
            else:
                for ci, c in enumerate(choices):
                    if not isinstance(c, dict):
                        push("error", node_id, "choices", f"choices[{ci}] 不是对象。", choiceIndex=ci)
                        continue
                    if not isinstance(c.get("text"), str):
                        push("error", node_id, "choices", f"choices[{ci}].text 缺失或不是字符串（游戏读取时会崩）。", choiceIndex=ci, field="text")
                    to_id = c.get("to_id")
                    if not isinstance(to_id, str):
                        push("error", node_id, "choices", f"choices[{ci}].to_id 缺失或不是字符串（游戏读取时会崩）。", choiceIndex=ci, field="to_id")
                    elif to_id and to_id not in nodes:
                        push("error", node_id, "choices", f"choices[{ci}] 的 to_id「{to_id}」指向不存在的节点。", choiceIndex=ci, field="to_id")
                    check_condition(c.get("condition"), node_id, f"choices[{ci}]", "choices", choiceIndex=ci, field="condition")
                    if "condition" in c and not isinstance(c["condition"], str):
                        push("error", node_id, "choices", f"choices[{ci}].condition 必须是字符串。", choiceIndex=ci, field="condition")
                    cond_text = c.get("condition") if isinstance(c.get("condition"), str) else ""
                    if re.search(r"\brandom_text\b", cond_text):
                        rt_count = len(rts) if isinstance(rts, list) else 0
                        if rt_count == 0:
                            push("warning", node_id, "choices", f"choices[{ci}].condition 使用了 random_text，但这一节没有随机正文，条件永远不成立。", choiceIndex=ci, field="condition")
                        else:
                            for m in re.finditer(r"\brandom_text\s*(==|!=|>=|<=|>|<)\s*(-?\d+)", cond_text):
                                num = int(m.group(2))
                                if num < 1 or num > rt_count:
                                    push("warning", node_id, "choices", f"choices[{ci}].condition 里的 random_text 序号 {num} 超出范围（这一节有 {rt_count} 条随机正文，序号从 1 开始）。", choiceIndex=ci, field="condition")
                                    break

        effects = node.get("effects", _MISSING)
        if effects is not _MISSING:
            if not isinstance(effects, list):
                push("error", node_id, "effects", "effects 必须是数组。")
            else:
                for ei, eff in enumerate(effects):
                    if not isinstance(eff, dict):
                        push("error", node_id, "effects", f"effects[{ei}] 不是对象。", effectIndex=ei)
                        continue
                    op = eff.get("op")
                    if op not in EFFECT_OPS:
                        push("error", node_id, "effects", f"effects[{ei}].op = {json.dumps(op, ensure_ascii=False)} 不认识（支持：设置 / 增加 / 减少 / 取反 / 获得道具）。", effectIndex=ei, field="op")
                    key = eff.get("key")
                    if op == "get":
                        if not isinstance(key, str) or not key.strip():
                            push("error", node_id, "effects", f"effects[{ei}] 获得道具没有选择道具编号。", effectIndex=ei, field="key")
                        elif key not in items_ids:
                            push("error", node_id, "effects", f"effects[{ei}] 引用了不存在的道具编号「{key}」。", effectIndex=ei, field="key")
                    elif not isinstance(key, str) or not key.strip():
                        push("warning", node_id, "effects", f"effects[{ei}] 没有填写变量名 key，游戏里不会生效。", effectIndex=ei, field="key")
                    elif not VAR_NAME_RE.fullmatch(key):
                        push("error", node_id, "effects", f"effects[{ei}].key 变量名「{key}」不合法：只能包含字母、数字、下划线，且不能以数字开头。", effectIndex=ei, field="key")
                    check_condition(eff.get("condition"), node_id, f"effects[{ei}]", "effects", effectIndex=ei, field="condition")
                    if "condition" in eff and not isinstance(eff["condition"], str):
                        push("error", node_id, "effects", f"effects[{ei}].condition 必须是字符串。", effectIndex=ei, field="condition")
                    has_value = "value" in eff
                    value = eff.get("value")
                    if op == "set" and not has_value:
                        push("error", node_id, "effects", f"effects[{ei}] 是设置操作但没有 value。", effectIndex=ei, field="value")
                    if op == "set" and has_value and not isinstance(value, (bool, int, float, str)):
                        push("error", node_id, "effects", f"effects[{ei}].value 类型不支持（只能是 bool / number / string）。", effectIndex=ei, field="value")
                    if op == "add" and (isinstance(value, bool) or not isinstance(value, (int, float, str))):
                        push("warning", node_id, "effects", f"effects[{ei}] 增加操作的 value 不是数字或字符串，游戏里会忽略。", effectIndex=ei, field="value")
                    if op == "sub" and not is_number(value):
                        push("warning", node_id, "effects", f"effects[{ei}] 减少操作的 value 必须是数字。", effectIndex=ei, field="value")
                    if op in ("set", "add", "sub") and not has_value:
                        push("warning", node_id, "effects", f"effects[{ei}] 缺少 value。", effectIndex=ei, field="value")

    def ref_extra(ref: dict | None) -> dict:
        if not isinstance(ref, dict):
            return {}
        out: dict[str, Any] = {}
        for key in ("choiceIndex", "rtIndex", "effectIndex"):
            if ref.get(key) is not None:
                out[key] = ref[key]
        if ref.get("field"):
            out["field"] = ref["field"]
        return out

    for v in all_vars.values():
        if v["reads"] and not v["writes"] and v["name"] != "random_text":
            first = v["reads"][0]
            push("warning", first["nodeId"], first.get("section") or "basic",
                 f"变量 {v['name']} 只在条件 / #(par,变量名) 中被读取，从未被任何 effects 赋值，运行期会取默认值 / 条件不成立。",
                 **ref_extra(first))
        if len(v["types"]) > 1:
            first = v["writes"][0] if v["writes"] else (v["reads"][0] if v["reads"] else None)
            types_text = " / ".join(sorted(v["types"]))
            push("warning", first["nodeId"] if first else None, (first.get("section") if first else None) or "effects",
                 f"变量 {v['name']} 在不同位置被写成 {types_text}，类型不一致。",
                 **ref_extra(first))

    if ids:
        reachable: set[str] = set(ids)
        if isinstance(start_node, str) and start_node in nodes:
            reachable = {start_node}
            queue = [start_node]
            for cur in queue:
                node = nodes.get(cur)
                if not isinstance(node, dict):
                    continue
                for c in node.get("choices") if isinstance(node.get("choices"), list) else []:
                    if isinstance(c, dict) and c.get("to_id") and c["to_id"] in nodes and c["to_id"] not in reachable:
                        reachable.add(c["to_id"])
                        queue.append(c["to_id"])
        if len(reachable) < len(ids):
            for node_id in ids:
                if node_id not in reachable:
                    push("warning", node_id, "node", f"节点不可达：从 start_node「{start_node}」出发走不到这里。")

    order = {"error": 0, "warning": 1, "info": 2}

    def loc_num(v: Any) -> int:
        return v if isinstance(v, int) and not isinstance(v, bool) else 9999

    issues.sort(key=lambda it: (
        order.get(it.get("severity"), 9),
        str(it.get("nodeId") or ""),
        loc_num(it.get("pairIndex")),
        loc_num(it.get("rtIndex")),
        loc_num(it.get("choiceIndex")),
        loc_num(it.get("effectIndex")),
    ))
    return issues


def validate_items_data(data: Any) -> dict:
    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        raise ToolError("items.json 顶层需要包含 items 数组")
    ids: set[str] = set()
    for index, item in enumerate(data["items"]):
        if not isinstance(item, dict):
            raise ToolError(f"items[{index}] 必须是对象")
        item_id = item.get("id")
        if not isinstance(item_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", item_id):
            raise ToolError(f"items[{index}].id 必须由字母、数字、下划线或连字符组成")
        if item_id in ids:
            raise ToolError(f"道具编号重复：{item_id}")
        ids.add(item_id)
        for field in ("type", "name", "desc"):
            if field in item and not isinstance(item[field], str):
                raise ToolError(f"items[{index}].{field} 必须是字符串")
        if "box" in item and not isinstance(item["box"], bool):
            raise ToolError(f"items[{index}].box 必须是布尔值")
        if "doc" in item and (not isinstance(item["doc"], list) or not all(isinstance(line, str) for line in item["doc"])):
            raise ToolError(f"items[{index}].doc 必须是字符串数组")
        effects = item.get("effects")
        if "effects" in item and not isinstance(effects, list):
            raise ToolError(f"items[{index}].effects 必须是数组")
        for ei, effect in enumerate(effects if isinstance(effects, list) else []):
            if not isinstance(effect, dict):
                raise ToolError(f"items[{index}].effects[{ei}] 必须是对象")
            if effect.get("op") not in EFFECT_OPS:
                raise ToolError(f"items[{index}].effects[{ei}].op 无效")
            if not isinstance(effect.get("key"), str) or not effect["key"].strip():
                raise ToolError(f"items[{index}].effects[{ei}].key 不能为空")
            if "condition" in effect and not isinstance(effect["condition"], str):
                raise ToolError(f"items[{index}].effects[{ei}].condition 必须是字符串")
            if effect.get("op") not in ("toggle", "get"):
                value = effect.get("value")
                if isinstance(value, bool):
                    pass
                elif not isinstance(value, (int, float, str)):
                    raise ToolError(f"items[{index}].effects[{ei}].value 必须是数字、布尔值或字符串")
        if item.get("type") == "消耗品" and (not isinstance(effects, list) or len(effects) == 0):
            raise ToolError(f"消耗品「{item.get('name') or item.get('id')}」至少需要一个使用效果")
    return data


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


def validate_music_data(data: Any) -> dict:
    if not isinstance(data, dict) or not isinstance(data.get("tracks"), list):
        raise ToolError("music.json 顶层需要包含 tracks 数组")
    ids: set[int] = set()
    for index, track in enumerate(data["tracks"]):
        if not isinstance(track, dict):
            raise ToolError(f"tracks[{index}] 必须是对象")
        track_id = track.get("id")
        if isinstance(track_id, bool) or not isinstance(track_id, int) or track_id < 1:
            raise ToolError(f"tracks[{index}].id 必须是大于 0 的整数（0 保留为停止音乐）")
        if track_id in ids:
            raise ToolError(f"曲目编号重复：{track_id}")
        ids.add(track_id)
        for field in ("name", "file"):
            if not isinstance(track.get(field), str) or not track[field].strip():
                raise ToolError(f"tracks[{index}].{field} 不能为空")
        file = track["file"]
        if not is_music_file_ref(file):
            raise ToolError(f"tracks[{index}].file 必须是相对路径（不能包含 ..）或 http(s) / data 音频地址")
    if "default_track" not in data:
        data["default_track"] = tracks_default(music_tracks(data))
    default_track = data.get("default_track")
    if isinstance(default_track, bool) or not isinstance(default_track, int) or (default_track != 0 and default_track not in ids):
        raise ToolError("default_track 必须是 0 或曲目表中存在的编号")
    return data


def tracks_default(tracks: list) -> int:
    if tracks and isinstance(tracks[0], dict):
        tid = tracks[0].get("id")
        if isinstance(tid, int) and not isinstance(tid, bool):
            return tid
    return 0


def validate_achievements_data(data: Any) -> dict:
    if not isinstance(data, dict) or not isinstance(data.get("achievements"), list):
        raise ToolError("achievements.json 顶层需要包含 achievements 数组")
    ids: set[str] = set()
    for index, ach in enumerate(data["achievements"]):
        if not isinstance(ach, dict):
            raise ToolError(f"achievements[{index}] 必须是对象")
        ach_id = ach.get("id")
        if not isinstance(ach_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", ach_id):
            raise ToolError(f"achievements[{index}].id 必须由字母、数字、下划线或连字符组成")
        if ach_id in ids:
            raise ToolError(f"成就编号重复：{ach_id}")
        ids.add(ach_id)
        for field in ("name", "desc", "icon", "condition"):
            if field in ach and not isinstance(ach[field], str):
                raise ToolError(f"achievements[{index}].{field} 必须是字符串")
        if not isinstance(ach.get("name"), str) or not ach["name"].strip():
            raise ToolError(f"achievements[{index}].name 不能为空")
        if "ending" in ach and not isinstance(ach["ending"], bool):
            raise ToolError(f"achievements[{index}].ending 必须是布尔值")
        icon = ach.get("icon", "")
        if isinstance(icon, str) and icon.strip():
            icon_path = icon.replace("\\", "/")
            if icon_path.startswith("/") or re.match(r"^[A-Za-z]:", icon_path) or ".." in icon_path.split("/"):
                raise ToolError(f"achievements[{index}].icon 必须是仓库内的相对路径，不能包含 ..")
    return data


def validation_snapshot(data: dict, items_data: dict, music_data: dict, ach_data: dict, var_meta: dict, full: bool = False, extra_directives: set[str] | None = None) -> dict:
    issues = validate_all(data, items_data, music_data, ach_data, var_meta, extra_directives)
    errors: list[str] = []
    warnings: list[str] = []
    for it in issues:
        prefix = f"[{it['nodeId']}] " if it.get("nodeId") else ""
        line = prefix + str(it.get("message") or "")
        if it.get("severity") == "error":
            errors.append(line)
        elif it.get("severity") == "warning":
            warnings.append(line)
    return {
        "error_count": len(errors),
        "warning_count": len(warnings),
        "errors": errors[:40 if full else 8],
        "warnings": warnings[:20 if full else 4],
    }


# ---------------------------------------------------------- reference lookup

def find_directive_uses(data: dict, dir_name: str, arg_value: str) -> list[str]:
    hits: list[str] = []
    target = str(arg_value)
    nodes = data.get("nodes") if isinstance(data, dict) else {}
    if not isinstance(nodes, dict):
        return hits

    def scan_line(line: Any, where: str) -> None:
        if not isinstance(line, str):
            return
        for m in re.finditer(r"[#@]\(([^)]*)\)", line):
            parts = [s.strip() for s in m.group(1).split(",")]
            if len(parts) > 1 and parts[0] == dir_name and parts[1] == target:
                hits.append(where)
                return

    for node_id, node in nodes.items():
        if not isinstance(node, dict):
            continue
        if isinstance(node.get("text"), list):
            for i, line in enumerate(node["text"]):
                scan_line(line, f"{node_id} text[{i}]")
        rts = node.get("random_texts")
        if isinstance(rts, list):
            for ri, rt in enumerate(rts):
                if isinstance(rt, dict) and isinstance(rt.get("text"), list):
                    for i, line in enumerate(rt["text"]):
                        scan_line(line, f"{node_id} random_texts[{ri}].text[{i}]")
        choices = node.get("choices")
        if isinstance(choices, list):
            for ci, c in enumerate(choices):
                if isinstance(c, dict):
                    scan_line(c.get("text"), f"{node_id} choices[{ci}].text")
    return hits


def collect_item_references(data: dict, items_data: dict, item_id: str) -> list[str]:
    refs: list[dict] = []
    nodes = data.get("nodes") if isinstance(data, dict) else {}
    if not isinstance(nodes, dict):
        nodes = {}

    def add_directive_refs(line: Any, ref: dict) -> None:
        if not isinstance(line, str):
            return
        for m in re.finditer(r"[#@]\(([^)]*)\)", line):
            parts = [s.strip() for s in m.group(1).split(",")]
            if len(parts) < 2 or parts[0] != "get" or parts[1] != item_id:
                continue
            snippet = re.sub(r"\s+", " ", line).strip()[:80]
            refs.append({**ref, "detail": f"{m.group(0)}{f' · {snippet}' if snippet else ''}"})

    def scan_text_array(arr: Any, node_id: str, section: str, where_prefix: str, **extra: Any) -> None:
        if not isinstance(arr, list):
            return
        for i, line in enumerate(arr):
            add_directive_refs(line, {"nodeId": node_id, "section": section, **extra, "where": f"{where_prefix}[{i}]"})

    for node_id, node in nodes.items():
        if not isinstance(node, dict):
            continue
        scan_text_array(node.get("text"), node_id, "text", "text")
        rts = node.get("random_texts")
        if isinstance(rts, list):
            for ri, rt in enumerate(rts):
                if not isinstance(rt, dict):
                    continue
                scan_text_array(rt.get("text"), node_id, "random", f"random_texts[{ri}].text", rtIndex=ri)
                if rt.get("condition") and item_id in condition_item_ids(rt["condition"]):
                    refs.append({"nodeId": node_id, "section": "random", "rtIndex": ri, "where": f"random_texts[{ri}].condition", "detail": str(rt["condition"])})
        choices = node.get("choices")
        if isinstance(choices, list):
            for ci, c in enumerate(choices):
                if not isinstance(c, dict):
                    continue
                add_directive_refs(c.get("text"), {"nodeId": node_id, "section": "choices", "choiceIndex": ci, "where": f"choices[{ci}].text"})
                if c.get("condition") and item_id in condition_item_ids(c["condition"]):
                    refs.append({"nodeId": node_id, "section": "choices", "choiceIndex": ci, "where": f"choices[{ci}].condition", "detail": str(c["condition"])})
        effects = node.get("effects")
        if isinstance(effects, list):
            for ei, eff in enumerate(effects):
                if not isinstance(eff, dict):
                    continue
                if eff.get("op") == "get" and eff.get("key") == item_id:
                    refs.append({"nodeId": node_id, "section": "effects", "effectIndex": ei, "where": f"effects[{ei}].key", "detail": f"获得道具 {item_id}"})
                if eff.get("condition") and item_id in condition_item_ids(eff["condition"]):
                    refs.append({"nodeId": node_id, "section": "effects", "effectIndex": ei, "where": f"effects[{ei}].condition", "detail": str(eff["condition"])})
    for other in item_list(items_data):
        if not isinstance(other, dict) or not isinstance(other.get("effects"), list):
            continue
        for ei, eff in enumerate(other["effects"]):
            if not isinstance(eff, dict):
                continue
            if eff.get("op") == "get" and eff.get("key") == item_id:
                refs.append({"itemId": other.get("id"), "where": f"道具 {other.get('id')} 的 effects[{ei}].key", "detail": f"获得道具 {item_id}"})
            if eff.get("condition") and item_id in condition_item_ids(eff["condition"]):
                refs.append({"itemId": other.get("id"), "where": f"道具 {other.get('id')} 的 effects[{ei}].condition", "detail": str(eff["condition"])})
    out: list[str] = []
    for r in refs:
        text = f"{r.get('nodeId') or r.get('itemId') or ''} {r.get('where') or ''}".strip()
        if text:
            out.append(text)
    return out


def variable_summary(data: dict, var_meta: dict) -> list[dict]:
    try:
        analyze = analyze_variables(data, var_meta)
    except Exception:
        return []
    out: list[dict] = []
    for v in analyze["byName"].values():
        meta = var_meta.get(v["name"]) if isinstance(var_meta, dict) else {}
        if not isinstance(meta, dict):
            meta = {}
        entry: dict[str, Any] = {
            "name": v["name"],
            "types": sorted(v["types"]),
            "writes": len(v["writes"]),
            "reads": len(v["reads"]),
        }
        if meta.get("description"):
            entry["description"] = meta["description"]
        if meta.get("initial") not in (None, ""):
            entry["initial"] = meta["initial"]
        out.append(entry)
    out.sort(key=lambda e: (str(e["name"]).lower(), str(e["name"])))
    return out


# -------------------------------------------------------------- script tools

def tool_list_scripts(args: dict) -> dict:
    if pe.SINGLE_MODE:
        plot = _read_plot_current()
        node_count = len(plot.get("nodes") or {})
        return {
            "ok": True,
            "single_mode": True,
            "active": None,
            "active_name": pe.PLOT_PATH.name,
            "scripts": [{
                "id": None,
                "name": pe.PLOT_PATH.name,
                "path": str(pe.PLOT_PATH),
                "nodeCount": node_count,
            }],
            "summary": f"单文件模式：{pe.PLOT_PATH.name}（{node_count} 个节点）",
        }
    index = pe.sync_active_script()
    scripts = [pe.script_summary(e) for e in index.get("scripts", [])]
    active = index.get("active")
    active_name = next((s["name"] for s in scripts if s["id"] == active), None)
    if active_name:
        summary = f"共 {len(scripts)} 个脚本，当前打开「{active_name}」"
    elif scripts:
        summary = f"共 {len(scripts)} 个脚本，当前没有打开的脚本"
    else:
        summary = "还没有任何脚本，请调用 create_script 新建"
    return {
        "ok": True,
        "single_mode": False,
        "active": active,
        "active_name": active_name,
        "scripts": scripts,
        "summary": summary,
    }


def tool_create_script(args: dict) -> dict:
    if pe.SINGLE_MODE:
        raise ToolError("当前是单文件模式，不支持多脚本；直接编辑当前 plot.json 即可。")
    name = str(args.get("name") if args.get("name") is not None else "").strip()
    if not name:
        raise ToolError("脚本名称不能为空")
    example = bool(args.get("example"))
    entry = pe.create_script_record(name, example)
    pe.sync_active_script()
    summary = pe.script_summary(entry)
    return {
        "ok": True,
        "script": summary,
        "active": summary["id"],
        "note": "已复制内置示例脚本，可在此基础上修改。" if example else "空脚本已创建：从 create_node 开始构建，第一个节点会自动成为起点。",
        "summary": f"已新建脚本「{summary['name']}」（{summary['id']}）并设为当前脚本",
    }


def tool_open_script(args: dict) -> dict:
    if pe.SINGLE_MODE:
        raise ToolError("当前是单文件模式，不支持多脚本。")
    sid = str(args.get("id") if args.get("id") is not None else "").strip()
    if not sid:
        raise ToolError("缺少脚本 id")
    index = pe.read_scripts_index()
    target = next((e for e in index["scripts"] if e.get("id") == sid), None)
    if not target or not pe.script_dir(sid).is_dir():
        raise ToolError(f"脚本「{sid}」不存在；请用 list_scripts 查看现有脚本")
    index["active"] = sid
    pe.write_scripts_index(index)
    pe.sync_active_script()
    summary = pe.script_summary(target)
    return {
        "ok": True,
        "script": summary,
        "active": sid,
        "summary": f"已打开脚本「{summary['name']}」（{sid}，{summary['nodeCount']} 个节点）",
    }


def tool_rename_script(args: dict) -> dict:
    if pe.SINGLE_MODE:
        raise ToolError("当前是单文件模式，不支持多脚本。")
    index = pe.read_scripts_index()
    sid = str(args.get("id") if args.get("id") is not None else "").strip() or (index.get("active") or "")
    if not sid:
        raise ToolError("缺少脚本 id（当前也没有打开的脚本）")
    name = str(args.get("name") if args.get("name") is not None else "").strip()
    if not name:
        raise ToolError("脚本名称不能为空")
    target = next((e for e in index["scripts"] if e.get("id") == sid), None)
    if not target:
        raise ToolError(f"脚本「{sid}」不存在")
    old_name = target.get("name") or sid
    target["name"] = name
    target["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
    pe.write_scripts_index(index)
    return {"ok": True, "script": pe.script_summary(target), "summary": f"脚本已重命名：{old_name} → {name}"}


def tool_delete_script(args: dict) -> dict:
    if pe.SINGLE_MODE:
        raise ToolError("当前是单文件模式，不支持多脚本。")
    sid = str(args.get("id") if args.get("id") is not None else "").strip()
    if not sid:
        raise ToolError("缺少脚本 id")
    index = pe.delete_script_record(sid)
    pe.sync_active_script()
    scripts = [pe.script_summary(e) for e in index.get("scripts", [])]
    return {
        "ok": True,
        "active": index.get("active"),
        "scripts": scripts,
        "summary": f"已删除脚本 {sid}（不可恢复）",
    }


def tool_get_script(args: dict) -> dict:
    _ensure_script_open()
    data = _read_plot_current()
    items_data = _read_items_current()
    music_data = _read_music_current()
    ach_data = _read_achievements_current()
    var_meta = _read_var_meta()

    all_nodes: dict[str, dict] = {}
    raw_nodes = data.get("nodes") if isinstance(data.get("nodes"), dict) else {}
    for nid, node in raw_nodes.items():
        if not isinstance(node, dict):
            continue
        out: dict[str, Any] = {"text": combined_raw_text(node.get("text"))}
        if node.get("hide_bar"):
            out["hide_bar"] = True
        rts = node.get("random_texts")
        if isinstance(rts, list) and rts:
            rt_out: list[dict] = []
            for rt in rts:
                entry: dict[str, Any] = {"text": combined_raw_text(rt.get("text") if isinstance(rt, dict) else None)}
                if isinstance(rt, dict) and rt.get("condition"):
                    entry["condition"] = rt["condition"]
                if isinstance(rt, dict) and rt.get("weight") is not None:
                    entry["weight"] = rt["weight"]
                rt_out.append(entry)
            out["random_texts"] = rt_out
        choices = node.get("choices")
        if isinstance(choices, list) and choices:
            c_out: list[dict] = []
            for c in choices:
                entry = {
                    "text": str(c.get("text")) if isinstance(c, dict) and c.get("text") is not None else "",
                    "to_id": str(c.get("to_id")) if isinstance(c, dict) and c.get("to_id") is not None else "",
                }
                if isinstance(c, dict) and c.get("condition"):
                    entry["condition"] = c["condition"]
                c_out.append(entry)
            out["choices"] = c_out
        effects = node.get("effects")
        if isinstance(effects, list) and effects:
            out["effects"] = effects
        all_nodes[nid] = out

    all_ids = list(all_nodes.keys())
    extra_directives = _parse_extra_directives(args.get("plugin_directives"))
    issues = validation_snapshot(data, items_data, music_data, ach_data, var_meta, full=False, extra_directives=extra_directives)
    script_name = ""
    script_id = None
    if not pe.SINGLE_MODE:
        try:
            index = pe.read_scripts_index()
            script_id = index.get("active")
            entry = next((e for e in index["scripts"] if e.get("id") == script_id), None)
            script_name = (entry or {}).get("name") or ""
        except Exception:
            pass
    else:
        script_name = pe.PLOT_PATH.name

    workspace = pe.workspace_entry() if hasattr(pe, "workspace_entry") else {}
    layout = workspace.get("layout") if isinstance(workspace, dict) else None
    result: dict[str, Any] = {
        "ok": True,
        "script_id": script_id,
        "script_name": script_name,
        "start_node": data.get("start_node") or "",
        "node_count": len(all_ids),
        "node_ids": all_ids,
        "nodes": {},
        "layout": layout if isinstance(layout, dict) else {},
        "items": item_list(items_data),
        "achievements": achievements_list(ach_data),
        "music": {
            "default_track": music_data.get("default_track", 0) if isinstance(music_data, dict) else 0,
            "tracks": music_tracks(music_data),
        },
        "variables": variable_summary(data, var_meta),
        "issues": issues,
    }

    raw_filter = args.get("node_ids")
    filter_ids: list[str] = []
    if isinstance(raw_filter, list):
        filter_ids = [str(v if v is not None else "").strip() for v in raw_filter]
        filter_ids = [v for v in filter_ids if v]
    selected_ids = all_ids
    if filter_ids:
        wanted = set(filter_ids)
        selected_ids = [i for i in all_ids if i in wanted]
        missing = [i for i in filter_ids if i not in all_nodes]
        if missing:
            result["missing_node_ids"] = missing

    for nid in selected_ids:
        result["nodes"][nid] = all_nodes[nid]
        if len(json.dumps(result, ensure_ascii=False, separators=(",", ":"))) > SCRIPT_RESULT_BUDGET:
            del result["nodes"][nid]
            result.setdefault("omitted_nodes", []).append(nid)
    if result.get("omitted_nodes"):
        result["note"] = "返回内容超过单次上限，部分节点已省略；可用 get_script({ node_ids: [...] }) 分批读取被省略的节点。"

    parts = [
        f"{result['node_count']} 个节点",
        f"{len(item_list(items_data))} 个道具",
        f"{len(achievements_list(ach_data))} 个成就",
        f"{len(music_tracks(music_data))} 首曲目",
        f"{len(result['variables'])} 个变量",
    ]
    if issues["error_count"]:
        parts.append(f"{issues['error_count']} 个错误")
    elif issues["warning_count"]:
        parts.append(f"{issues['warning_count']} 个警告")
    result["summary"] = f"读取脚本（{'、'.join(parts)}）"
    return result


def _parse_extra_directives(raw: Any) -> set[str]:
    if isinstance(raw, str):
        raw = [s for s in raw.replace(" ", ",").split(",")]
    if not isinstance(raw, list):
        return set()
    return {str(v).strip().lstrip("#@").strip() for v in raw if str(v).strip()}


def tool_validate_script(args: dict) -> dict:
    _ensure_script_open()
    data = _read_plot_current()
    items_data = _read_items_current()
    music_data = _read_music_current()
    ach_data = _read_achievements_current()
    var_meta = _read_var_meta()
    extra_directives = _parse_extra_directives(args.get("plugin_directives"))
    v = validation_snapshot(data, items_data, music_data, ach_data, var_meta, full=True, extra_directives=extra_directives)
    if v["error_count"] == 0:
        summary = f"校验通过（{v['warning_count']} 个警告）"
    else:
        summary = f"校验发现 {v['error_count']} 个错误、{v['warning_count']} 个警告"
    return {"ok": v["error_count"] == 0, **v, "summary": summary}


# ----------------------------------------------------------------- node tools

def tool_create_node(args: dict) -> dict:
    _ensure_script_open()
    data = _read_plot_current()
    items_data = _read_items_current()
    nodes = data.get("nodes")
    if not isinstance(nodes, dict):
        nodes = {}
        data["nodes"] = nodes
    raw_id = str(args.get("id") if args.get("id") is not None else "").strip()
    node_id = raw_id or unique_node_id(nodes, "node")
    if re.search(r"\s", node_id):
        raise ToolError("节点 id 不能包含空白字符")
    if node_id in nodes:
        raise ToolError(f"节点「{node_id}」已存在；请用 update_node 修改它，或换一个 id")
    fields = prepare_node_fields(args, None, items_data)
    node: dict[str, Any] = {"text": fields.get("text") or ["", ""]}
    if fields.get("hide_bar") is True:
        node["hide_bar"] = True
    if "random_texts" in fields:
        node["random_texts"] = fields["random_texts"]
    if "choices" in fields:
        node["choices"] = fields["choices"]
    if "effects" in fields:
        node["effects"] = fields["effects"]
    nodes[node_id] = node
    start_node = data.get("start_node")
    if not start_node or start_node not in nodes or args.get("set_start") is True:
        data["start_node"] = node_id
    pe.write_plot(pe.PLOT_PATH, data)
    _touch()
    parts: list[str] = []
    if len(node["text"]) > 2:
        parts.append(f"{len(node['text']) // 2} 段正文")
    if node.get("choices"):
        parts.append(f"{len(node['choices'])} 个选项")
    if node.get("effects"):
        parts.append(f"{len(node['effects'])} 个效果")
    summary = f"创建节点 {node_id}"
    if parts:
        summary += "（" + "、".join(parts) + "）"
    result: dict[str, Any] = {
        "ok": True,
        "node": node_id,
        "summary": summary,
    }
    missing = missing_targets(node.get("choices"), nodes)
    if missing:
        result["missing_targets"] = missing
    return result


def tool_update_node(args: dict) -> dict:
    _ensure_script_open()
    data = _read_plot_current()
    items_data = _read_items_current()
    nodes = data.get("nodes")
    if not isinstance(nodes, dict):
        nodes = {}
    node_id = str(args.get("id") if args.get("id") is not None else "").strip()
    node = nodes.get(node_id)
    if not isinstance(node, dict):
        raise ToolError(f"节点「{node_id}」不存在；请先用 get_script 查看现有节点 id")
    fields = prepare_node_fields(args, node, items_data)
    changed: list[str] = []
    if "text" in fields:
        node["text"] = fields["text"]
        changed.append("正文")
    if "choices" in fields:
        node["choices"] = fields["choices"]
        changed.append("选项")
    if "effects" in fields:
        node["effects"] = fields["effects"]
        changed.append("效果")
    if "random_texts" in fields:
        node["random_texts"] = fields["random_texts"]
        changed.append("随机正文")
    if "hide_bar" in fields:
        if fields["hide_bar"] is True:
            node["hide_bar"] = True
            changed.append("隐藏底栏")
        elif "hide_bar" in node:
            del node["hide_bar"]
            changed.append("显示底栏")
    if args.get("set_start") is True and data.get("start_node") != node_id:
        data["start_node"] = node_id
        changed.append("设为起点")
    if not changed:
        raise ToolError("没有提供任何要修改的字段（text / choices / effects / random_texts / hide_bar / set_start）")
    pe.write_plot(pe.PLOT_PATH, data)
    _touch()
    result: dict[str, Any] = {
        "ok": True,
        "node": node_id,
        "summary": f"更新节点 {node_id}：{'、'.join(changed)}",
    }
    missing = missing_targets(node.get("choices"), nodes)
    if missing:
        result["missing_targets"] = missing
    return result


def tool_delete_node(args: dict) -> dict:
    _ensure_script_open()
    data = _read_plot_current()
    nodes = data.get("nodes")
    if not isinstance(nodes, dict):
        nodes = {}
    node_id = str(args.get("id") if args.get("id") is not None else "").strip()
    if node_id not in nodes:
        raise ToolError(f"节点「{node_id}」不存在")
    for other in nodes.values():
        if not isinstance(other, dict) or not isinstance(other.get("choices"), list):
            continue
        for c in other["choices"]:
            if isinstance(c, dict) and c.get("to_id") == node_id:
                c["to_id"] = ""
    del nodes[node_id]
    if data.get("start_node") == node_id:
        data["start_node"] = next(iter(nodes.keys()), "")
    pe.write_plot(pe.PLOT_PATH, data)
    _remove_layout(node_id)
    _touch()
    return {"ok": True, "summary": f"删除节点 {node_id}"}


def tool_rename_node(args: dict) -> dict:
    _ensure_script_open()
    data = _read_plot_current()
    nodes = data.get("nodes")
    if not isinstance(nodes, dict):
        nodes = {}
    old_id = str(args.get("id") if args.get("id") is not None else "").strip()
    raw_new = args.get("new_id", args.get("newId", args.get("to")))
    new_id = str(raw_new if raw_new is not None else "").strip()
    if old_id not in nodes:
        raise ToolError(f"节点「{old_id}」不存在；请先用 get_script 查看现有节点 id")
    if not new_id:
        raise ToolError("新节点 id 不能为空")
    if new_id == old_id:
        raise ToolError("新旧节点 id 相同")
    if re.search(r"\s", new_id):
        raise ToolError("节点 id 不能包含空白字符")
    if new_id in nodes:
        raise ToolError(f"节点「{new_id}」已存在")
    new_nodes: dict[str, Any] = {}
    for nid, node in nodes.items():
        new_nodes[new_id if nid == old_id else nid] = node
    data["nodes"] = new_nodes
    for node in new_nodes.values():
        if not isinstance(node, dict) or not isinstance(node.get("choices"), list):
            continue
        for c in node["choices"]:
            if isinstance(c, dict) and c.get("to_id") == old_id:
                c["to_id"] = new_id
    if data.get("start_node") == old_id:
        data["start_node"] = new_id
    pe.write_plot(pe.PLOT_PATH, data)
    _rename_layout(old_id, new_id)
    _touch()
    return {
        "ok": True,
        "node": new_id,
        "previous_id": old_id,
        "summary": f"重命名节点 {old_id} → {new_id}",
    }


def tool_set_start_node(args: dict) -> dict:
    _ensure_script_open()
    data = _read_plot_current()
    nodes = data.get("nodes")
    if not isinstance(nodes, dict):
        nodes = {}
    node_id = str(args.get("id") if args.get("id") is not None else "").strip()
    if node_id not in nodes:
        raise ToolError(f"节点「{node_id}」不存在")
    data["start_node"] = node_id
    pe.write_plot(pe.PLOT_PATH, data)
    _touch()
    return {"ok": True, "node": node_id, "summary": f"设置起点 {node_id}"}


def tool_update_variable(args: dict) -> dict:
    _ensure_script_open()
    name = str(args.get("name") if args.get("name") is not None else "").strip()
    if not name:
        raise ToolError("变量名不能为空")
    if not VAR_NAME_RE.fullmatch(name):
        raise ToolError("变量名只能包含字母、数字、下划线，且不能以数字开头")
    data = _read_plot_current()
    var_meta = _read_var_meta()
    analyze = analyze_variables(data, var_meta)
    if name not in analyze["byName"]:
        raise ToolError(f"变量「{name}」尚未在节点条件 / 效果 / #(par,变量名) 中使用，变量管理里还看不到它；请先创建引用它的节点或效果")
    changed: list[str] = []
    next_meta: dict[str, Any] = {}
    existing = var_meta.get(name)
    if isinstance(existing, dict):
        next_meta = dict(existing)
    if "description" in args:
        desc = str(args.get("description") if args.get("description") is not None else "").strip()
        if desc:
            next_meta["description"] = desc
        else:
            next_meta.pop("description", None)
        changed.append("说明" if desc else "清除说明")
    if "initial" in args:
        initial = str(args.get("initial") if args.get("initial") is not None else "").strip()
        if initial:
            next_meta["initial"] = initial
        else:
            next_meta.pop("initial", None)
        changed.append("初始值备注" if initial else "清除初始值备注")
    if not changed:
        raise ToolError("没有提供任何要修改的字段（description / initial）")
    _write_var_meta(name, next_meta)
    return {
        "ok": True,
        "variable": name,
        "meta": next_meta,
        "summary": f"更新变量 {name}：{'、'.join(changed)}",
    }


# ----------------------------------------------------------------- item tools

def tool_create_item(args: dict) -> dict:
    _ensure_script_open()
    items_data = _read_items_current()
    list_ref = items_data.get("items")
    if not isinstance(list_ref, list):
        list_ref = []
        items_data["items"] = list_ref
    item_id = str(args.get("id") if args.get("id") is not None else "").strip()
    if not item_id:
        raise ToolError("道具 id 不能为空")
    if not re.fullmatch(r"[A-Za-z0-9_-]+", item_id):
        raise ToolError("道具 id 只能包含字母、数字、下划线或连字符")
    if any(isinstance(it, dict) and it.get("id") == item_id for it in list_ref):
        raise ToolError(f"道具「{item_id}」已存在")
    item_type = str(args.get("type") if args.get("type") is not None else "物品").strip() or "物品"
    if item_type not in ITEM_TYPES:
        raise ToolError(f"道具类型无效：{item_type}（支持 {' / '.join(ITEM_TYPES)}）")
    name = str(args.get("name") if args.get("name") is not None else "").strip()
    if not name:
        raise ToolError("道具名称不能为空")
    item: dict[str, Any] = {"id": item_id, "type": item_type, "name": name}
    if "desc" in args:
        item["desc"] = str(args.get("desc") if args.get("desc") is not None else "")
    if "doc" in args:
        doc = args.get("doc")
        if not isinstance(doc, list):
            raise ToolError("doc 必须是字符串数组")
        item["doc"] = [str(x) for x in doc]
    if "effects" in args:
        item["effects"] = normalize_effects(args.get("effects"), items_data)
    if "box" in args:
        item["box"] = bool(args.get("box"))
    if item_type == "消耗品" and not item.get("effects"):
        raise ToolError("消耗品至少需要一个使用效果（effects）")
    list_ref.append(item)
    validate_items_data(items_data)
    pe.write_items(items_data)
    _touch()
    return {"ok": True, "item": item_id, "summary": f"创建道具 {item_id}（{item_type}·{name}）"}


def tool_update_item(args: dict) -> dict:
    _ensure_script_open()
    items_data = _read_items_current()
    list_ref = item_list(items_data)
    item_id = str(args.get("id") if args.get("id") is not None else "").strip()
    index = next((i for i, it in enumerate(list_ref) if isinstance(it, dict) and it.get("id") == item_id), -1)
    if index < 0:
        raise ToolError(f"道具「{item_id}」不存在；请先用 get_script 查看现有道具 id")
    prev = list_ref[index]
    next_item: dict[str, Any] = dict(prev)
    changed: list[str] = []
    if "type" in args:
        item_type = str(args.get("type") if args.get("type") is not None else "物品").strip() or "物品"
        if item_type not in ITEM_TYPES:
            raise ToolError(f"道具类型无效：{item_type}（支持 {' / '.join(ITEM_TYPES)}）")
        next_item["type"] = item_type
        if item_type == "卡牌盒":
            next_item["box"] = True
        else:
            next_item.pop("box", None)
        changed.append("类型")
    if "name" in args:
        name = str(args.get("name") if args.get("name") is not None else "").strip()
        if not name:
            raise ToolError("道具名称不能为空")
        next_item["name"] = name
        changed.append("名称")
    if "desc" in args:
        next_item["desc"] = str(args.get("desc") if args.get("desc") is not None else "")
        changed.append("描述")
    if "doc" in args:
        doc = args.get("doc")
        if not isinstance(doc, list):
            raise ToolError("doc 必须是字符串数组")
        next_item["doc"] = [str(x) for x in doc]
        changed.append("文档")
    if "effects" in args:
        next_item["effects"] = normalize_effects(args.get("effects"), items_data)
        changed.append("效果")
    if "box" in args:
        if bool(args.get("box")):
            next_item["box"] = True
        else:
            next_item.pop("box", None)
        changed.append("卡牌盒标记")
    if not changed:
        raise ToolError("没有提供任何要修改的字段（type / name / desc / doc / effects / box）")
    if next_item.get("type") == "消耗品" and not next_item.get("effects"):
        raise ToolError("消耗品至少需要一个使用效果（effects）")
    list_ref[index] = next_item
    validate_items_data(items_data)
    pe.write_items(items_data)
    _touch()
    return {"ok": True, "item": item_id, "summary": f"更新道具 {item_id}：{'、'.join(changed)}"}


def tool_delete_item(args: dict) -> dict:
    _ensure_script_open()
    data = _read_plot_current()
    items_data = _read_items_current()
    list_ref = item_list(items_data)
    item_id = str(args.get("id") if args.get("id") is not None else "").strip()
    index = next((i for i, it in enumerate(list_ref) if isinstance(it, dict) and it.get("id") == item_id), -1)
    if index < 0:
        raise ToolError(f"道具「{item_id}」不存在")
    refs = collect_item_references(data, items_data, item_id)
    del list_ref[index]
    validate_items_data(items_data)
    pe.write_items(items_data)
    _touch()
    result: dict[str, Any] = {"ok": True, "summary": f"删除道具 {item_id}"}
    if refs:
        result["references"] = refs[:12]
        result["note"] = "这些位置仍在引用被删的道具，请继续用工具修复（#(get) / get 效果 / has_item 条件）。"
    return result


# ---------------------------------------------------------- achievement tools

def tool_create_achievement(args: dict) -> dict:
    _ensure_script_open()
    ach_data = _read_achievements_current()
    items_data = _read_items_current()
    list_ref = ach_data.get("achievements")
    if not isinstance(list_ref, list):
        list_ref = []
        ach_data["achievements"] = list_ref
    ach_id = str(args.get("id") if args.get("id") is not None else "").strip()
    if not ach_id:
        raise ToolError("成就 id 不能为空")
    if not re.fullmatch(r"[A-Za-z0-9_-]+", ach_id):
        raise ToolError("成就 id 只能包含字母、数字、下划线或连字符")
    if any(isinstance(a, dict) and a.get("id") == ach_id for a in list_ref):
        raise ToolError(f"成就「{ach_id}」已存在")
    name = str(args.get("name") if args.get("name") is not None else "").strip()
    if not name:
        raise ToolError("成就名称不能为空")
    ach: dict[str, Any] = {
        "id": ach_id,
        "name": name,
        "desc": str(args.get("desc") if args.get("desc") is not None else ""),
        "icon": str(args.get("icon") if args.get("icon") is not None else ""),
        "ending": bool(args.get("ending")),
    }
    cond = str(args.get("condition") if args.get("condition") is not None else "").strip()
    if cond:
        ach["condition"] = _check_condition(cond, "condition", items_data)
    list_ref.append(ach)
    validate_achievements_data(ach_data)
    pe.write_achievements(ach_data)
    _touch()
    return {"ok": True, "achievement": ach_id, "summary": f"创建成就 {ach_id}（{name}）"}


def tool_update_achievement(args: dict) -> dict:
    _ensure_script_open()
    ach_data = _read_achievements_current()
    items_data = _read_items_current()
    list_ref = achievements_list(ach_data)
    ach_id = str(args.get("id") if args.get("id") is not None else "").strip()
    index = next((i for i, a in enumerate(list_ref) if isinstance(a, dict) and a.get("id") == ach_id), -1)
    if index < 0:
        raise ToolError(f"成就「{ach_id}」不存在；请先用 get_script 查看现有成就 id")
    prev = list_ref[index]
    next_ach: dict[str, Any] = dict(prev)
    changed: list[str] = []
    if "name" in args:
        name = str(args.get("name") if args.get("name") is not None else "").strip()
        if not name:
            raise ToolError("成就名称不能为空")
        next_ach["name"] = name
        changed.append("名称")
    if "desc" in args:
        next_ach["desc"] = str(args.get("desc") if args.get("desc") is not None else "")
        changed.append("描述")
    if "icon" in args:
        next_ach["icon"] = str(args.get("icon") if args.get("icon") is not None else "").strip()
        changed.append("图标")
    if "condition" in args:
        cond = str(args.get("condition") if args.get("condition") is not None else "").strip()
        if cond:
            next_ach["condition"] = _check_condition(cond, "成就 condition", items_data)
        else:
            next_ach.pop("condition", None)
        changed.append("条件")
    if "ending" in args:
        next_ach["ending"] = bool(args.get("ending"))
        changed.append("结局标记")
    if not changed:
        raise ToolError("没有提供任何要修改的字段（name / desc / icon / condition / ending）")
    list_ref[index] = next_ach
    validate_achievements_data(ach_data)
    pe.write_achievements(ach_data)
    _touch()
    return {"ok": True, "achievement": ach_id, "summary": f"更新成就 {ach_id}：{'、'.join(changed)}"}


def tool_delete_achievement(args: dict) -> dict:
    _ensure_script_open()
    data = _read_plot_current()
    ach_data = _read_achievements_current()
    list_ref = achievements_list(ach_data)
    ach_id = str(args.get("id") if args.get("id") is not None else "").strip()
    index = next((i for i, a in enumerate(list_ref) if isinstance(a, dict) and a.get("id") == ach_id), -1)
    if index < 0:
        raise ToolError(f"成就「{ach_id}」不存在")
    refs = find_directive_uses(data, "ach", ach_id)
    del list_ref[index]
    validate_achievements_data(ach_data)
    pe.write_achievements(ach_data)
    _touch()
    result: dict[str, Any] = {"ok": True, "summary": f"删除成就 {ach_id}"}
    if refs:
        result["references"] = refs[:12]
        result["note"] = "这些位置仍在用 #(ach,id) 解锁被删的成就，请继续用工具修复。"
    return result


# ---------------------------------------------------------------- music tools

def _check_track_file(file: str) -> None:
    if not file:
        raise ToolError("曲目文件不能为空（例如 assets/sounds/theme.ogg）")
    if not is_music_file_ref(file):
        raise ToolError("曲目文件必须是相对路径（不能以 / 开头或包含 ..）或 http(s) / data 音频地址")


def tool_create_music_track(args: dict) -> dict:
    _ensure_script_open()
    music_data = _read_music_current()
    tracks = music_data.get("tracks")
    if not isinstance(tracks, list):
        tracks = []
        music_data["tracks"] = tracks
    raw_id = args.get("id")
    if raw_id is None or raw_id == "":
        used = {t.get("id") for t in tracks if isinstance(t, dict)}
        n = 1
        while n in used:
            n += 1
        track_id = n
    else:
        if isinstance(raw_id, bool) or not isinstance(raw_id, int) or raw_id < 1:
            raise ToolError("曲目编号必须是大于 0 的整数")
        if any(isinstance(t, dict) and t.get("id") == raw_id for t in tracks):
            raise ToolError(f"曲目编号 {raw_id} 已存在")
        track_id = raw_id
    name = str(args.get("name") if args.get("name") is not None else "").strip()
    file = str(args.get("file") if args.get("file") is not None else "").strip()
    if not name:
        raise ToolError("曲目名称不能为空")
    _check_track_file(file)
    prev_default = music_data.get("default_track")
    track = {"id": track_id, "name": name, "file": file}
    tracks.append(track)
    if not music_data.get("default_track"):
        music_data["default_track"] = track_id
    try:
        validate_music_data(music_data)
    except Exception:
        tracks.pop()
        music_data["default_track"] = prev_default
        raise
    pe.write_music(music_data)
    _touch()
    return {"ok": True, "track": track_id, "summary": f"创建曲目 {track_id}（{name}）"}


def tool_update_music_track(args: dict) -> dict:
    _ensure_script_open()
    raw_id = args.get("id")
    if isinstance(raw_id, bool) or not isinstance(raw_id, int) or raw_id < 1:
        raise ToolError("曲目编号必须是大于 0 的整数")
    track_id = raw_id
    music_data = _read_music_current()
    tracks = music_tracks(music_data)
    index = next((i for i, t in enumerate(tracks) if isinstance(t, dict) and t.get("id") == track_id), -1)
    if index < 0:
        raise ToolError(f"曲目 {track_id} 不存在；请先用 get_script 查看现有曲目编号")
    prev_track = tracks[index]
    prev_default = music_data.get("default_track")
    next_track: dict[str, Any] = dict(prev_track)
    changed: list[str] = []
    if "name" in args:
        name = str(args.get("name") if args.get("name") is not None else "").strip()
        if not name:
            raise ToolError("曲目名称不能为空")
        next_track["name"] = name
        changed.append("曲名")
    if "file" in args:
        file = str(args.get("file") if args.get("file") is not None else "").strip()
        _check_track_file(file)
        next_track["file"] = file
        changed.append("文件")
    if "default" in args:
        is_default = bool(args.get("default"))
        music_data["default_track"] = track_id if is_default else 0
        changed.append("设为默认曲目" if is_default else "取消默认曲目")
    if not changed:
        raise ToolError("没有提供任何要修改的字段（name / file / default）")
    tracks[index] = next_track
    try:
        validate_music_data(music_data)
    except Exception:
        tracks[index] = prev_track
        music_data["default_track"] = prev_default
        raise
    pe.write_music(music_data)
    _touch()
    return {"ok": True, "track": track_id, "summary": f"更新曲目 {track_id}：{'、'.join(changed)}"}


def tool_delete_music_track(args: dict) -> dict:
    _ensure_script_open()
    raw_id = args.get("id")
    if isinstance(raw_id, bool) or not isinstance(raw_id, int) or raw_id < 1:
        raise ToolError("曲目编号必须是大于 0 的整数")
    track_id = raw_id
    data = _read_plot_current()
    music_data = _read_music_current()
    tracks = music_tracks(music_data)
    index = next((i for i, t in enumerate(tracks) if isinstance(t, dict) and t.get("id") == track_id), -1)
    if index < 0:
        raise ToolError(f"曲目 {track_id} 不存在")
    refs = find_directive_uses(data, "msc", str(track_id))
    prev_track = tracks[index]
    prev_default = music_data.get("default_track")
    del tracks[index]
    if music_data.get("default_track") == track_id:
        music_data["default_track"] = tracks_default(tracks)
    try:
        validate_music_data(music_data)
    except Exception:
        tracks.insert(index, prev_track)
        music_data["default_track"] = prev_default
        raise
    pe.write_music(music_data)
    _touch()
    result: dict[str, Any] = {"ok": True, "summary": f"删除曲目 {track_id}"}
    if refs:
        result["references"] = refs[:12]
        result["note"] = "这些位置仍在用 #(msc,id) 切换到被删的曲目，请继续用工具修复。"
    return result


# ------------------------------------------------------------- tool schemas

CHOICE_SCHEMA = {
    "type": "object",
    "properties": {
        "text": {"type": "string", "description": "选项文字；留空且 to_id 非空 = 自动出口（有正文时显示「继续」，没有正文时自动跳转）"},
        "to_id": {"type": "string", "description": "跳转到的节点 id；留空 = 占位空行（不显示）"},
        "condition": {"type": "string", "description": "可选，显示条件。语法：变量 比较符 值（如 coins >= 2、flag == false、name == \"阿明\"），或 has_item(道具id) / !has_item(道具id)，可用 && || 与括号；不支持 !flag 这种写法。有随机正文的节点可以用内置变量 random_text（如 random_text == 2，只有抽中第 2 条随机正文时才显示这个选项）"},
    },
    "required": ["text", "to_id"],
}

EFFECT_SCHEMA = {
    "type": "object",
    "properties": {
        "op": {"type": "string", "enum": EFFECT_OPS, "description": "set 赋值 / add 增加（数字相加或字符串追加）/ sub 减少（数字相减）/ toggle 布尔取反 / get 发放道具"},
        "key": {"type": "string", "description": "变量名（只能包含字母、数字、下划线，且不能以数字开头）；op=get 时填已创建的道具 id"},
        "value": {"description": "set 必填（数字 / 布尔 / 字符串），add 填数字或字符串，sub 填数字；toggle 和 get 不需要 value"},
        "condition": {"type": "string", "description": "可选，满足条件才执行。语法同选项 condition（变量 比较符 值，或 has_item(道具id) / !has_item(道具id)）"},
    },
    "required": ["op", "key"],
}

RANDOM_SCHEMA = {
    "type": "object",
    "properties": {
        "text": {"type": "string", "description": "随机正文（纯文本，多行用换行分隔；可包含指令）。满足条件（或无条件）的候选随机抽一条，追加在主正文 text 后面播放"},
        "condition": {"type": "string", "description": "可选，满足条件时才会抽到这段（语法同选项 condition；抽选之前判断，不能用 random_text）"},
        "weight": {"type": "number", "description": "可选，抽选权重（默认 1；概率 = 权重 ÷ 所有符合条件候选的权重之和；0 = 不会被抽到）"},
    },
    "required": ["text"],
}

TOOL_DEFS = [
    {
        "name": "list_scripts",
        "description": "列出 data/scripts 里的所有脚本（id、名称、节点数、更新时间）以及当前打开的是哪一个。不知道有哪些脚本时先调用。",
        "inputSchema": {"type": "object", "properties": {}, "required": []},
        "annotations": {"readOnlyHint": True},
    },
    {
        "name": "create_script",
        "description": "新建一个脚本并立即设为当前脚本。example=false 创建空脚本（默认，从零构建用这个）；example=true 复制内置示例脚本。多脚本模式下使用；单文件模式不支持。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "脚本名称（必填）"},
                "example": {"type": "boolean", "description": "可选，true = 复制内置示例脚本；默认 false = 空脚本"},
            },
            "required": ["name"],
        },
        "annotations": {"destructiveHint": True},
    },
    {
        "name": "open_script",
        "description": "切换当前脚本；之后所有工具都读写这个脚本。",
        "inputSchema": {
            "type": "object",
            "properties": {"id": {"type": "string", "description": "脚本 id（来自 list_scripts）"}},
            "required": ["id"],
        },
    },
    {
        "name": "rename_script",
        "description": "修改脚本名称（id 不变）。省略 id 时重命名当前脚本。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "脚本 id；省略 = 当前脚本"},
                "name": {"type": "string", "description": "新名称（必填）"},
            },
            "required": ["name"],
        },
    },
    {
        "name": "delete_script",
        "description": "删除指定脚本及其目录（不可恢复）；如果删的是当前脚本，之后需要 create_script 或 open_script。",
        "inputSchema": {
            "type": "object",
            "properties": {"id": {"type": "string", "description": "要删除的脚本 id"}},
            "required": ["id"],
        },
        "annotations": {"destructiveHint": True},
    },
    {
        "name": "get_script",
        "description": "读取当前脚本：节点正文（纯文本，变量占位写作 #(par,变量名)）、hide_bar、随机正文、选项、效果、node_ids、节点布局、变量列表、当前校验问题，以及道具、成就、音乐。编辑前或不确定现状时先调用；脚本很大时可用 node_ids 只读指定节点。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "node_ids": {"type": "array", "items": {"type": "string"}, "description": "可选，只返回这些节点 id 的内容（其余元数据仍会返回）"},
                "plugin_directives": {"type": "array", "items": {"type": "string"}, "description": "可选，已启用插件注册的自定义指令名（如 mycmd），避免被当成未知指令"},
            },
            "required": [],
        },
        "annotations": {"readOnlyHint": True},
    },
    {
        "name": "create_node",
        "description": "创建新的剧情节点。正文会自动切句、分词并生成拼音；choices 可以指向稍后才创建的节点（返回的 missing_targets 会列出还没建的节点 id）。正文里可写指令： #(fcl,r,g,b) 文字色、#(bcl,r,g,b) 背景色、#(stc,毫秒) 逐字速度、#(sts,毫秒) 句间停顿、#(stl,l|m|r) 对齐、#(cls) 清屏、#(par,变量名) 变量占位（显示时整块换成这个变量的当前值）、#(doc,b|e) 文档显示、#(get,道具id) 获得道具、#(ach,成就id) 解锁成就、#(msc,曲目编号) 切换音乐（0=停止）、#(sgm,小游戏id,参数…) 进入玩家自定义 HTML 小游戏（仅在玩家已创建对应 id 时使用）；指令后面接正文时要加一个空格。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "节点 id，建议英文小写字母/数字/下划线，如 station_start；省略则自动生成"},
                "text": {"type": "string", "description": "节点正文（纯文本，不要写拼音或单引号分词；可包含指令，如 #(bcl,8,8,8)、#(msc,1)、#(par,变量名)；指令后面接正文时要加一个空格）"},
                "choices": {"type": "array", "items": CHOICE_SCHEMA, "description": "选项列表；没有可用出口的节点会被当作结局"},
                "effects": {"type": "array", "items": EFFECT_SCHEMA, "description": "进入该节点时执行的效果"},
                "random_texts": {"type": "array", "items": RANDOM_SCHEMA, "description": "随机正文候选（抽中后追加在主正文后面）"},
                "hide_bar": {"type": "boolean", "description": "可选，是否隐藏底栏"},
                "set_start": {"type": "boolean", "description": "是否设为脚本起点"},
            },
        },
    },
    {
        "name": "update_node",
        "description": "更新已有节点；只修改传入的字段，其余保持不变。传入的 choices / effects / random_texts 会整体替换旧值（传空数组 = 清空）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "要修改的节点 id（必填）"},
                "text": {"type": "string", "description": "新的节点正文（整体替换）"},
                "choices": {"type": "array", "items": CHOICE_SCHEMA, "description": "新的选项列表（整体替换；[] 清空）"},
                "effects": {"type": "array", "items": EFFECT_SCHEMA, "description": "新的效果列表（整体替换；[] 清空）"},
                "random_texts": {"type": "array", "items": RANDOM_SCHEMA, "description": "新的随机正文列表（整体替换；[] 清空）"},
                "hide_bar": {"type": "boolean", "description": "是否隐藏底栏；传 false 清除"},
                "set_start": {"type": "boolean", "description": "传 true 把该节点设为起点"},
            },
            "required": ["id"],
        },
    },
    {
        "name": "delete_node",
        "description": "删除一个节点；指向它的选项会被清空 to_id（变成占位空行）。",
        "inputSchema": {
            "type": "object",
            "properties": {"id": {"type": "string", "description": "要删除的节点 id"}},
            "required": ["id"],
        },
        "annotations": {"destructiveHint": True},
    },
    {
        "name": "rename_node",
        "description": "重命名节点 id（会同步更新所有选项的 to_id、起点与工作区布局）。节点 id 建议英文小写字母、数字、下划线。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "原节点 id"},
                "new_id": {"type": "string", "description": "新节点 id（不能与现有节点重复，不能包含空白）"},
            },
            "required": ["id", "new_id"],
        },
    },
    {
        "name": "set_start_node",
        "description": "把已有节点设为脚本起点。",
        "inputSchema": {
            "type": "object",
            "properties": {"id": {"type": "string", "description": "节点 id"}},
            "required": ["id"],
        },
    },
    {
        "name": "update_variable",
        "description": "更新变量管理里的变量说明与初始值备注（只保存在工作区，不写入 plot.json；initial 只是备注，不参与运行期赋值）。变量必须已经在节点的条件 / 效果 / #(par,变量名) 中使用；传空字符串清除对应字段。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "变量名（必填，只能包含字母、数字、下划线，且不能以数字开头）"},
                "description": {"type": "string", "description": "变量说明；传空字符串清除"},
                "initial": {"type": "string", "description": "初始值备注（只保存到工作区，不参与运行期赋值）；传空字符串清除"},
            },
            "required": ["name"],
        },
    },
    {
        "name": "create_item",
        "description": "新建道具 / 文档 / 卡牌盒 / 消耗品。文档用 doc 数组（每行一段）；消耗品必须至少有一个使用效果（effects）；卡牌盒设 box=true 或 type=卡牌盒。剧情里用 #(get,id)、effects 的 get、has_item(id) 引用它。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "道具 id（字母、数字、下划线或连字符，创建后固定）"},
                "type": {"type": "string", "enum": ITEM_TYPES, "description": "道具类型，默认「物品」"},
                "name": {"type": "string", "description": "显示名称"},
                "desc": {"type": "string", "description": "描述文字"},
                "doc": {"type": "array", "items": {"type": "string"}, "description": "文档内容（每行一段，仅文档类型使用）"},
                "effects": {"type": "array", "items": EFFECT_SCHEMA, "description": "使用效果（消耗品必填）"},
                "box": {"type": "boolean", "description": "可选，是否卡牌盒（type=卡牌盒 时会自动设为 true）"},
            },
            "required": ["id", "name"],
        },
    },
    {
        "name": "update_item",
        "description": "更新已有道具的字段；只修改传入的字段，doc / effects 传数组会整体替换（传空数组清空，但消耗品不能没有 effects）。道具 id 固定不可改。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "要修改的道具 id（必填）"},
                "type": {"type": "string", "enum": ITEM_TYPES, "description": "新类型；改成卡牌盒会自动设 box=true，改成其他类型会移除 box"},
                "name": {"type": "string", "description": "显示名称"},
                "desc": {"type": "string", "description": "描述文字"},
                "doc": {"type": "array", "items": {"type": "string"}, "description": "文档内容（每行一段，整体替换）"},
                "effects": {"type": "array", "items": EFFECT_SCHEMA, "description": "使用效果（整体替换）"},
                "box": {"type": "boolean", "description": "是否卡牌盒；传 false 移除 box"},
            },
            "required": ["id"],
        },
    },
    {
        "name": "delete_item",
        "description": "删除一个道具；会返回仍引用它的位置（#(get)、get 效果、has_item 条件），删除后校验会报错，需要继续修复这些引用。",
        "inputSchema": {
            "type": "object",
            "properties": {"id": {"type": "string", "description": "要删除的道具 id"}},
            "required": ["id"],
        },
        "annotations": {"destructiveHint": True},
    },
    {
        "name": "create_achievement",
        "description": "新建成就。condition 是自动解锁条件（留空表示不自动解锁，只能用 #(ach,id) 解锁）；ending=true 表示达成任意结局自动解锁。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "成就 id（字母、数字、下划线或连字符，创建后固定）"},
                "name": {"type": "string", "description": "成就名称"},
                "desc": {"type": "string", "description": "成就描述"},
                "icon": {"type": "string", "description": "可选，仓库内相对路径图标"},
                "condition": {"type": "string", "description": "可选，解锁条件表达式（变量 比较符 值，或 has_item(道具id) / !has_item(道具id)）"},
                "ending": {"type": "boolean", "description": "是否为结局成就"},
            },
            "required": ["id", "name"],
        },
    },
    {
        "name": "update_achievement",
        "description": "更新已有成就的字段（编号固定）；只修改传入字段，condition 传空字符串清除解锁条件。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "要修改的成就 id（必填）"},
                "name": {"type": "string", "description": "成就名称"},
                "desc": {"type": "string", "description": "成就描述"},
                "icon": {"type": "string", "description": "仓库内相对路径图标；传空字符串清除"},
                "condition": {"type": "string", "description": "解锁条件表达式；传空字符串清除"},
                "ending": {"type": "boolean", "description": "是否为结局成就"},
            },
            "required": ["id"],
        },
    },
    {
        "name": "delete_achievement",
        "description": "删除一个成就；会返回仍在剧情里用 #(ach,id) 引用它的位置。",
        "inputSchema": {
            "type": "object",
            "properties": {"id": {"type": "string", "description": "要删除的成就 id"}},
            "required": ["id"],
        },
        "annotations": {"destructiveHint": True},
    },
    {
        "name": "create_music_track",
        "description": "新增背景音乐曲目（供 #(msc,N) 指令使用；0 保留为停止音乐）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "integer", "description": "曲目编号（正整数），省略则自动取最小可用编号"},
                "name": {"type": "string", "description": "曲目名称"},
                "file": {"type": "string", "description": "相对路径或 http(s) / data 音频地址，如 assets/sounds/theme.ogg"},
            },
            "required": ["name", "file"],
        },
    },
    {
        "name": "update_music_track",
        "description": "更新已有曲目的名称 / 文件，或设为默认曲目（编号固定，不能改 id）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "integer", "description": "要修改的曲目编号（必填，正整数）"},
                "name": {"type": "string", "description": "曲目名称"},
                "file": {"type": "string", "description": "相对路径或 http(s) / data 音频地址，如 assets/sounds/theme.ogg"},
                "default": {"type": "boolean", "description": "传 true 设为开局默认曲目；传 false 取消默认（default_track=0）"},
            },
            "required": ["id"],
        },
    },
    {
        "name": "delete_music_track",
        "description": "删除一个曲目（若删的是默认曲目会自动改用第一首剩余曲目或 0）；会返回仍用 #(msc,id) 引用它的位置。",
        "inputSchema": {
            "type": "object",
            "properties": {"id": {"type": "integer", "description": "要删除的曲目编号（正整数）"}},
            "required": ["id"],
        },
        "annotations": {"destructiveHint": True},
    },
    {
        "name": "validate_script",
        "description": "对当前脚本运行完整校验，返回所有错误与警告（节点引用、条件语法、变量未赋值、不可达节点、指令参数等）。修改完成后用它自检。离线 MCP 无法读取编辑器里启用的插件，若脚本用了插件自定义指令，请通过 plugin_directives 传入这些指令名，避免被当成未知指令。",
        "inputSchema": {"type": "object", "properties": {"plugin_directives": {"type": "array", "items": {"type": "string"}, "description": "可选，已启用插件注册的自定义指令名（如 mycmd）"}}, "required": []},
        "annotations": {"readOnlyHint": True},
    },
]

TOOL_HANDLERS: dict[str, Callable[[dict], dict]] = {
    "list_scripts": tool_list_scripts,
    "create_script": tool_create_script,
    "open_script": tool_open_script,
    "rename_script": tool_rename_script,
    "delete_script": tool_delete_script,
    "get_script": tool_get_script,
    "validate_script": tool_validate_script,
    "create_node": tool_create_node,
    "update_node": tool_update_node,
    "delete_node": tool_delete_node,
    "rename_node": tool_rename_node,
    "set_start_node": tool_set_start_node,
    "update_variable": tool_update_variable,
    "create_item": tool_create_item,
    "update_item": tool_update_item,
    "delete_item": tool_delete_item,
    "create_achievement": tool_create_achievement,
    "update_achievement": tool_update_achievement,
    "delete_achievement": tool_delete_achievement,
    "create_music_track": tool_create_music_track,
    "update_music_track": tool_update_music_track,
    "delete_music_track": tool_delete_music_track,
}


MCP_INSTRUCTIONS = "\n".join([
    "你是通过 MCP 连接 PlotEditor（剧情编辑器）的外部 Agent。工具直接读写磁盘上的当前脚本（plot.json / items.json / music.json / achievements.json），不需要浏览器，也不依赖内置 Agent。",
    "",
    "推荐工作流程：",
    "1. 不知道现状时先调用 list_scripts 查看脚本列表；没有脚本或用户要求新建时调用 create_script（name 必填；example=false 创建空脚本，example=true 复制内置示例）；open_script 切换当前脚本；rename_script 修改脚本名称。",
    "2. 编辑前先调用 get_script 查看当前脚本（节点正文、选项、效果、道具、成就、音乐、变量、校验问题），不要臆造已有 id。",
    "3. 用 create_node / update_node / delete_node / rename_node / set_start_node 管理节点；用 create_item / update_item / delete_item 管理道具；用 create_achievement / update_achievement / delete_achievement 管理成就；用 create_music_track / update_music_track / delete_music_track 管理曲目；用 update_variable 写变量说明与初始值备注（initial 只是备注，不参与运行期赋值）。",
    "4. 每次修改后调用 validate_script，直到 error_count == 0；工具返回 ok:false 时阅读 error 并修正参数后重试。",
    "5. 如果用户要求「写一个故事 / 从零开始」，默认创作一个完整可玩的中文短篇：一个起点、2–4 个分支节点、至少两个结局，按需加入变量与道具，并确保 validate_script 无错误。",
    "",
    "正文 text 只写纯文本（不要写拼音、单引号分词或成对数组），程序会自动切句、分词并生成拼音。每段 1–3 句，自然、有画面感。",
    "",
    "正文指令（写在 text 行首或单独成行；指令后面接正文时要加一个空格，如 #(msc,1) 夜色渐深。；整行只有指令时不用加空格）：",
    "- #(fcl,r,g,b) 文字色（0–255 三个整数）；#(bcl,r,g,b) 背景色",
    "- #(stc,毫秒) 逐字速度、#(sts,毫秒) 句间停顿、#(stl,l|m|r) 对齐",
    "- #(cls) 清屏、#(doc,b) / #(doc,e) 开始 / 结束文档显示模式",
    "- #(get,道具id) 获得道具、#(ach,成就id) 解锁成就、#(msc,曲目编号) 切换背景音乐（0 = 停止音乐）",
    "- #(sgm,小游戏id,参数…) 进入玩家在浏览器「小游戏」里自定义的 HTML 小游戏（仅在玩家已创建对应 id 时使用；参数值只能包含字母、数字、下划线）。",
    "",
    "条件 condition（选项、随机正文、效果上的可选条件；空条件恒真）：",
    "- 顶层可用 ||、&& 与括号组合；原子形式只有两种：",
    "  a) 变量 比较符 值：比较符为 ==、!=、>=、<=、>、<，值写数字 / 布尔 true|false / 字符串；如 coins >= 2、flag == false、name == \"阿明\"。变量名只能包含字母、数字、下划线，且不能以数字开头（如 is_game_my_game_win），不能使用连字符或空格。",
    "  b) has_item(道具id) 或 !has_item(道具id)。",
    "- 不支持 !flag 或单独变量名；否定布尔变量请写 flag == false 或 flag != true。",
    "- 条件里用到的道具 id 必须先用 create_item 创建。",
    "",
    "效果 effects（进入节点时或使用消耗品时执行；op 只能是 set / add / sub / toggle / get）：",
    "- set：赋值，必须带 value（布尔 / 数字 / 字符串）；变量第一次出现建议用 set 初始化。",
    "- add：数字相加或字符串追加；sub：数字相减；toggle：布尔取反（不需要 value）。",
    "- get：发放道具，key 必须是已创建的道具 id（不需要 value）。",
    "- 每条效果可带 condition，满足条件才执行。",
    "",
    "节点字段：text（主正文）、hide_bar（隐藏底栏）、random_texts（{text, condition?, weight?}）、choices（{text, to_id, condition?}）、effects。变量占位写在正文里： #(par,变量名)（显示时整块换成这个变量的当前值），并在 effects 里给同名变量赋值。变量名只能包含字母、数字、下划线，且不能以数字开头。",
    "random_texts 规则：满足条件（或无条件）的候选按 weight（默认 1，0 = 不抽）加权随机抽一条；random_text 是内置变量，值为这一节抽中的随机正文序号（从 1 开始），只能在选项的 condition 里使用（如 random_text == 2）；这一节没抽随机正文时条件不成立。",
    "choices 规则：text 非空 = 玩家可点的按钮；text 留空且 to_id 非空 = 自动出口；to_id 留空 = 占位空行；条件不成立的选项不会出现；如果没有任何可用出口，节点会被当作结局。",
    "",
    "节点 id 用英文小写字母、数字、下划线（如 station_start、bell_1、ending_leave）；道具 / 成就 id 只能用字母、数字、下划线、连字符。",
    "写操作会立即落盘（server 会保留最近备份）；编辑器页面不会自动刷新，外部编辑期间不要同时在页面里保存同一个脚本，编辑完在页面里刷新/重新打开脚本即可看到结果。",
])


# ------------------------------------------------------------- MCP protocol

def _rpc_result(msg_id: Any, result: Any) -> dict:
    return {"jsonrpc": "2.0", "id": msg_id, "result": result}


def _rpc_error(msg_id: Any, code: int, message: str) -> dict:
    return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": message}}


def _tool_result(result: Any, error_message: str | None = None, is_error: bool = False) -> dict:
    if is_error:
        payload: dict[str, Any] = {"ok": False, "error": error_message or "未知错误"}
    else:
        if isinstance(result, dict):
            payload = result
            payload.setdefault("ok", True)
        else:
            payload = {"ok": True, "result": result}
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    return {"content": [{"type": "text", "text": text}], "isError": bool(is_error)}


def _call_tool(params: Any) -> dict:
    if not isinstance(params, dict):
        raise RpcError(-32602, "tools/call 参数必须是对象")
    name = params.get("name")
    if not isinstance(name, str) or not name:
        raise RpcError(-32602, "tools/call 缺少工具名 name")
    handler = TOOL_HANDLERS.get(name)
    if handler is None:
        raise RpcError(-32602, f"未知工具：{name}")
    args = params.get("arguments")
    if args is None:
        args = {}
    if not isinstance(args, dict):
        return _tool_result(None, "arguments 必须是对象", True)
    try:
        with pe.LOCK:
            result = handler(args)
    except ToolError as exc:
        return _tool_result(None, str(exc), True)
    except RpcError:
        raise
    except Exception as exc:
        return _tool_result(None, f"{type(exc).__name__}: {exc}", True)
    return _tool_result(result)


def handle_message(msg: Any) -> dict | None:
    if not isinstance(msg, dict):
        return _rpc_error(None, -32600, "Invalid Request")
    method = msg.get("method")
    has_id = "id" in msg
    msg_id = msg.get("id")
    if not isinstance(method, str):
        if has_id:
            return _rpc_error(msg_id, -32600, "Invalid Request: 缺少 method")
        return None
    if method.startswith("notifications/") or not has_id:
        return None
    try:
        if method == "initialize":
            params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
            requested = params.get("protocolVersion")
            version = requested if requested in MCP_SUPPORTED_PROTOCOLS else MCP_DEFAULT_PROTOCOL
            result = {
                "protocolVersion": version,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": MCP_SERVER_INFO,
                "instructions": MCP_INSTRUCTIONS,
            }
            return _rpc_result(msg_id, result)
        if method == "ping":
            return _rpc_result(msg_id, {})
        if method == "tools/list":
            return _rpc_result(msg_id, {"tools": TOOL_DEFS})
        if method == "tools/call":
            return _rpc_result(msg_id, _call_tool(msg.get("params")))
        return _rpc_error(msg_id, -32601, f"Method not found: {method}")
    except RpcError as exc:
        return _rpc_error(msg_id, exc.code, exc.message)
    except Exception as exc:
        return _rpc_error(msg_id, -32603, f"Internal error: {exc}")


def _handle_payload(payload: Any) -> tuple[int, Any]:
    """返回 (HTTP 状态码, 响应对象或 None)。"""
    if isinstance(payload, list):
        responses = []
        for item in payload:
            resp = handle_message(item)
            if resp is not None:
                responses.append(resp)
        if not responses:
            return 202, None
        return 200, responses
    resp = handle_message(payload)
    if resp is None:
        return 202, None
    return 200, resp


# --------------------------------------------------------------- HTTP bridge

def _cors_headers(handler: Any) -> dict[str, str]:
    origin = handler.headers.get("Origin") if getattr(handler, "headers", None) else None
    return {
        "Access-Control-Allow-Origin": origin if origin else "*",
        "Vary": "Origin",
        "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID",
        "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
        "Access-Control-Max-Age": "600",
    }


def _http_send(handler: Any, status: int, body: bytes, content_type: str | None = None, extra: dict[str, str] | None = None) -> None:
    handler.send_response(status)
    if content_type:
        handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    for k, v in _cors_headers(handler).items():
        handler.send_header(k, v)
    if extra:
        for k, v in extra.items():
            handler.send_header(k, v)
    handler.end_headers()
    if body:
        handler.wfile.write(body)


def _http_json(handler: Any, status: int, obj: Any, extra: dict[str, str] | None = None) -> None:
    body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    _http_send(handler, status, body, "application/json; charset=utf-8", extra)


def handle_http(handler: Any, method: str) -> None:
    """供 server.py 的 Handler 与独立 mcp_server HTTP 服务共用的 /mcp 处理。"""
    if method == "OPTIONS":
        _http_send(handler, 204, b"")
        return
    if method == "GET":
        _http_send(
            handler,
            405,
            json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32000, "message": "GET 不支持：本服务器不使用 SSE 推送，请使用 POST。"}}, ensure_ascii=False).encode("utf-8"),
            "application/json; charset=utf-8",
            {"Allow": "POST, DELETE, OPTIONS"},
        )
        return
    if method == "DELETE":
        _http_json(handler, 200, {"ok": True})
        return
    if method != "POST":
        _http_json(handler, 405, {"ok": False, "error": "method not allowed"}, {"Allow": "POST, DELETE, OPTIONS"})
        return

    proto = handler.headers.get("MCP-Protocol-Version")
    if proto and proto not in MCP_SUPPORTED_PROTOCOLS:
        _http_json(handler, 400, _rpc_error(None, -32000, f"Unsupported MCP-Protocol-Version: {proto}"))
        return

    try:
        length = int(handler.headers.get("Content-Length", "0") or "0")
    except ValueError:
        length = 0
    if length <= 0:
        _http_json(handler, 400, _rpc_error(None, -32700, "Parse error: 请求体为空"))
        return
    if length > MCP_MAX_BODY:
        _http_json(handler, 413, _rpc_error(None, -32000, "请求太大"))
        return
    raw = handler.rfile.read(length)
    try:
        payload = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        _http_json(handler, 400, _rpc_error(None, -32700, f"Parse error: {exc}"))
        return

    try:
        status, response = _handle_payload(payload)
    except Exception as exc:
        _http_json(handler, 500, _rpc_error(None, -32603, f"Internal error: {exc}"))
        return
    if response is None:
        _http_send(handler, status, b"")
        return
    _http_json(handler, status, response)


class MCPHttpHandler(BaseHTTPRequestHandler):
    server_version = "PlotEditorMCP/0.3"

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: N802
        if getattr(self.server, "quiet", False):
            return
        sys.stderr.write("[plot-editor-mcp] %s - %s\n" % (self.address_string(), fmt % args))

    def do_GET(self) -> None:  # noqa: N802
        handle_http(self, "GET")

    def do_POST(self) -> None:  # noqa: N802
        handle_http(self, "POST")

    def do_DELETE(self) -> None:  # noqa: N802
        handle_http(self, "DELETE")

    def do_OPTIONS(self) -> None:  # noqa: N802
        handle_http(self, "OPTIONS")


# --------------------------------------------------------------------- stdio

def _write_stdio(obj: Any) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def serve_stdio() -> int:
    # Windows 下管道默认按本地代码页（如 GBK）编解码，而 MCP 协议要求 stdio 使用 UTF-8；
    # 不强制指定的话中文正文会被客户端按 UTF-8 解码成乱码甚至解析失败。
    for stream, errors in ((sys.stdin, "replace"), (sys.stdout, "strict"), (sys.stderr, "replace")):
        try:
            stream.reconfigure(encoding="utf-8", errors=errors)
        except Exception:
            pass
    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        try:
            payload = json.loads(text)
        except Exception as exc:
            _write_stdio(_rpc_error(None, -32700, f"Parse error: {exc}"))
            continue
        if isinstance(payload, list):
            for item in payload:
                resp = handle_message(item)
                if resp is not None:
                    _write_stdio(resp)
        else:
            resp = handle_message(payload)
            if resp is not None:
                _write_stdio(resp)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="PlotEditor MCP server（供外部 MCP 客户端连接剧情编辑器）")
    parser.add_argument("--http", action="store_true", help="使用 Streamable HTTP 传输（默认 stdio）")
    parser.add_argument("--host", default="127.0.0.1", help="HTTP 监听地址（默认仅本机）")
    parser.add_argument("--port", type=int, default=8766, help="HTTP 端口（默认 8766，占用时自动顺延）")
    parser.add_argument("--data-dir", default=None, help="数据目录（默认 data/；单文件模式下为 plot.json 同目录）")
    parser.add_argument("--plot", default=None, help="单文件模式：只编辑指定的 plot.json（默认多脚本模式）")
    parser.add_argument("--quiet", action="store_true", help="不打印 HTTP 请求日志")
    args = parser.parse_args()

    try:
        configure(args.data_dir, args.plot)
    except Exception as exc:
        print(f"[错误] 初始化数据目录失败：{exc}", file=sys.stderr)
        return 1

    if not args.http:
        return serve_stdio()

    port = args.port
    try:
        httpd = ThreadingHTTPServer((args.host, port), MCPHttpHandler)
    except OSError:
        port = pe.find_free_port(port + 1)
        httpd = ThreadingHTTPServer((args.host, port), MCPHttpHandler)
    httpd.quiet = args.quiet
    print(f"PlotEditor MCP server 已启动：http://{args.host}:{port}/mcp")
    print("按 Ctrl+C 停止。")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止。")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

