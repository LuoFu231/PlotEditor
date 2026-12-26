"""Shared tokenization and pinyin helpers for the plot editor.

Used by server.py locally and loaded into Pyodide for the static (GitHub Pages)
build so both produce byte-identical output.
"""

from __future__ import annotations

import json
import re

DIRECTIVE_RE = re.compile(r"([#@]\((?!\s*par\s*,)[^)]*\))( ?)")
CHINESE_RE = re.compile(r"[\u4e00-\u9fff]+")
PARAM_MARK = "\u00a7"  # § 不属中文/空白，会被 tokenize_plain 切成单独一块
# #(par,变量名)：正文里的变量占位块，自成一块（占一格拼音、拼音留空）
PAR_DIRECTIVE_RE = re.compile(r"[#@]\(\s*par\s*,[^)]*\)")
PAR_MARK_BASE = 0xE000  # 私用区字符：每个 #(par,…) 换成一个单字符，tokenize_plain 会切成单独一块

_JIEBA_READY = False


def _prepare_pinyin():
    global _JIEBA_READY
    if _JIEBA_READY:
        return
    try:
        import jieba  # type: ignore

        jieba.setLogLevel(20)
    except Exception:
        pass
    _JIEBA_READY = True


def _jieba_cut(text: str) -> list[str]:
    try:
        import jieba  # type: ignore

        return [w for w in jieba.lcut(text) if w.strip()]
    except Exception:
        # 没装 jieba 时退化成按字切分，仍能生成拼音
        return list(text)


def _word_pinyin(word: str) -> str:
    try:
        from pypinyin import Style, pinyin  # type: ignore
    except Exception:
        return word
    try:
        return "".join(p[0] for p in pinyin(word, style=Style.NORMAL, heteronym=False))
    except Exception:
        return word


def token_pinyin(token: str) -> str:
    """按「一块」生成拼音：中文转拼音，其余字符原样保留，保证与原文 1:1 对应。"""
    if not token:
        return ""
    if not CHINESE_RE.search(token):
        return token
    out: list[str] = []
    pos = 0
    for m in CHINESE_RE.finditer(token):
        if m.start() > pos:
            out.append(token[pos:m.start()])
        out.append(_word_pinyin(m.group(0)))
        pos = m.end()
    if pos < len(token):
        out.append(token[pos:])
    return "".join(out)


def tokenize_plain(text: str) -> tuple[list[str], list[str]]:
    """与仓库 plot.json 同风格的分词：英文逐字母、中文按词（jieba）、标点逐字；
    空白不单独成块，而是粘到后一个块的块首（如 `y' W`），无后续块时并入最后一块。"""
    raw_tokens: list[str] = []
    py_tokens: list[str] = []
    pending_ws = ""
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch.isspace():
            j = i
            while j < n and text[j].isspace():
                j += 1
            pending_ws += text[i:j]
            i = j
            continue
        if CHINESE_RE.match(ch):
            j = i
            while j < n and CHINESE_RE.match(text[j]):
                j += 1
            for k, word in enumerate(_jieba_cut(text[i:j])):
                tok = (pending_ws if k == 0 else "") + word
                if k == 0:
                    pending_ws = ""
                raw_tokens.append(tok)
                py_tokens.append(token_pinyin(tok))
            i = j
            continue
        # 英文逐字母，其余字符（标点 / 数字 / 符号）逐字
        tok = pending_ws + ch
        pending_ws = ""
        raw_tokens.append(tok)
        py_tokens.append(token_pinyin(tok))
        i += 1
    if pending_ws:
        if raw_tokens:
            raw_tokens[-1] += pending_ws
            py_tokens[-1] = token_pinyin(raw_tokens[-1]) if CHINESE_RE.search(raw_tokens[-1]) else raw_tokens[-1]
        else:
            raw_tokens.append(pending_ws)
            py_tokens.append(pending_ws)
    return raw_tokens, py_tokens


def split_directive_parts(raw: str) -> list[dict]:
    """把一行切成指令片段和文本片段，指令片段保留自己后面那一个分隔空格。"""
    parts: list[dict] = []
    pos = 0
    for m in DIRECTIVE_RE.finditer(raw):
        if m.start() > pos:
            parts.append({"type": "text", "raw": raw[pos:m.start()]})
        parts.append({"type": "dir", "raw": m.group(0)})
        pos = m.end()
    if pos < len(raw):
        parts.append({"type": "text", "raw": raw[pos:]})
    if not parts:
        parts.append({"type": "text", "raw": raw})
    return parts


def text_part_tokens(raw_part: str) -> list[str]:
    if not raw_part or not raw_part.strip():
        return []
    if raw_part.strip() == "'":
        return []
    text = raw_part
    trailing = text.endswith("'")
    tokens = text.split("'")
    if trailing:
        tokens = tokens[:-1]
    if len(tokens) == 1 and tokens[0] == "":
        return []
    return tokens


def mask_par_directives(text: str) -> tuple[str, dict]:
    """把 #(par,变量) 换成单个私用区字符，还原表交回；tokenize_plain 会把它切成单独一块。"""
    table: dict[str, str] = {}

    def repl(m):
        ch = chr(PAR_MARK_BASE + len(table))
        table[ch] = m.group(0)
        return ch

    return PAR_DIRECTIVE_RE.sub(repl, text), table


def reflow_line(raw: str) -> dict:
    """重新分词并生成拼音（保留指令本身与指令后的空格）。"""
    out_parts: list[str] = []
    pinyins: list[str] = []
    for part in split_directive_parts(raw):
        if part["type"] == "dir":
            out_parts.append(part["raw"])
            continue
        original = part["raw"]
        masked, par_table = mask_par_directives(original)
        protected = re.sub(r"(^|')parameter(?='|$)", lambda m: m.group(1) + PARAM_MARK, masked)
        clean = re.sub(r"\s*" + PARAM_MARK + r"\s*", PARAM_MARK, protected.replace("'", ""))
        if not clean.strip():
            # 「#(sts,0) '」这种只有指令和空引号的行：原样保留
            out_parts.append(original)
            continue
        raw_tokens, py_tokens = tokenize_plain(clean)
        if not raw_tokens:
            out_parts.append(original)
            continue
        for k, tok in enumerate(raw_tokens):
            if PARAM_MARK in tok:
                raw_tokens[k] = tok.replace(PARAM_MARK, "parameter")
                py_tokens[k] = ""
            for ch, directive in par_table.items():
                if ch in tok:
                    raw_tokens[k] = tok.replace(ch, directive)
                    py_tokens[k] = ""
        rebuilt = "'".join(raw_tokens)
        if protected.rstrip().endswith("'") and protected.strip() != "'":
            rebuilt += "'"
        out_parts.append(rebuilt)
        pinyins.extend(py_tokens)
    code = "'".join(p for p in pinyins)
    return {"raw": "".join(out_parts), "code": code}


def generate_code(raw: str) -> dict:
    """保留现有分词（不重排 raw），只按原文每块生成对应拼音。"""
    pinyins: list[str] = []
    for part in split_directive_parts(raw):
        if part["type"] == "dir":
            continue
        for token in text_part_tokens(part["raw"]):
            stripped = token.strip()
            if stripped == "parameter" or PAR_DIRECTIVE_RE.fullmatch(stripped):
                pinyins.append("")
            else:
                pinyins.append(token_pinyin(token))
    while pinyins and pinyins[-1] == "":
        pinyins.pop()
    return {"raw": raw, "code": "'".join(pinyins)}


def generate_tokens(tokens: list) -> list[str]:
    return [token_pinyin(str(t)) for t in tokens]


def handle_request(payload_json: str) -> str:
    """与 server.py 的 POST /api/pinyin 行为一致，供 Pyodide 调用。"""
    try:
        body = json.loads(payload_json)
        if not isinstance(body, dict):
            raise ValueError("请求必须是 JSON 对象")
        mode = body.get("mode", "reflow")
        _prepare_pinyin()
        if mode == "reflow":
            raw = body.get("raw", "")
            if not isinstance(raw, str):
                raise ValueError("raw 必须是字符串")
            return json.dumps({"ok": True, **reflow_line(raw)}, ensure_ascii=False)
        if mode == "code":
            raw = body.get("raw", "")
            if not isinstance(raw, str):
                raise ValueError("raw 必须是字符串")
            return json.dumps({"ok": True, **generate_code(raw)}, ensure_ascii=False)
        if mode == "tokens":
            tokens = body.get("tokens", [])
            if not isinstance(tokens, list):
                raise ValueError("tokens 必须是数组")
            return json.dumps({"ok": True, "pinyins": generate_tokens(tokens)}, ensure_ascii=False)
        if mode == "reflow_many":
            raws = body.get("raws", [])
            if not isinstance(raws, list):
                raise ValueError("raws 必须是数组")
            results = [reflow_line(str(r if r is not None else "")) for r in raws]
            return json.dumps({"ok": True, "results": results}, ensure_ascii=False)
        raise ValueError(f"未知 mode：{mode}")
    except Exception as exc:
        return json.dumps({"ok": False, "error": f"生成拼音失败：{exc}"}, ensure_ascii=False)
