#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Elite 脚本下发 · 桌面版外壳。

后台仍是本机 HTTP 服务（elite_daemon），窗口用 WebView2 打开同一份
plugin/ui 页面，和 ai-usage 插件的界面完全一致。

- 数据目录就是 exe 旁边：data/settings.json、traces/、last_settings.json。
- 第一次启动会把 last_settings.json 里的 IP/端口/脚本迁到 data/settings.json。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import webview

import elite_daemon as daemon
from daemon_log import get_logger, install_excepthooks, setup_logging
from sender import DEFAULT_HOST, DEFAULT_PORT, DEFAULT_TIMEOUT

TITLE = "Elite 脚本下发"
GEOMETRY_KEY = "web_geometry"
SHELL_LOG = get_logger("shell")


def app_root():
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


def load_json(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_json(path, data):
    try:
        Path(path).write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    except OSError:
        pass


def find_ui(root):
    root = Path(root)
    candidates = [root / "ui", root / "_internal" / "ui"]
    if getattr(sys, "frozen", False):
        candidates.append(Path(getattr(sys, "_MEIPASS", root)) / "ui")
    else:
        candidates.append(Path(__file__).resolve().parent / "plugin" / "ui")
    for cand in candidates:
        try:
            if (cand / "index.html").is_file():
                return cand
        except OSError:
            continue
    return None


def read_geometry(saved):
    geo = saved.get(GEOMETRY_KEY)
    if not isinstance(geo, dict):
        return {}
    try:
        width = int(geo.get("width") or 1280)
        height = int(geo.get("height") or 840)
        x = int(geo.get("x"))
        y = int(geo.get("y"))
    except (TypeError, ValueError):
        return {}
    width = max(900, min(4000, width))
    height = max(620, min(4000, height))
    if x < -10000 or y < -10000 or x > 10000 or y > 10000:
        return {"width": width, "height": height}
    return {"width": width, "height": height, "x": x, "y": y}


def seed_settings(saved, args):
    seed = {}
    for key in ("host", "port", "timeout", "script_text"):
        value = saved.get(key)
        if value not in (None, ""):
            seed[key] = value
    if saved.get("sample_step_mm") is not None:
        seed["sample_step_mm"] = saved["sample_step_mm"]
    if saved.get("distance_filter_enabled") is not None:
        seed["distance_filter"] = bool(saved["distance_filter_enabled"])
    seed["script_visible"] = True
    if args.host:
        seed["host"] = args.host
    if args.port:
        seed["port"] = args.port
    if args.timeout:
        seed["timeout"] = args.timeout
    return seed


def parse_args(argv):
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--host", default=None)
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--timeout", type=float, default=None)
    return parser.parse_known_args(list(argv or []))


def main(argv=None):
    args, _unknown = parse_args(sys.argv[1:] if argv is None else argv)
    root = app_root()
    setup_logging(root / "data" / "logs")
    install_excepthooks(SHELL_LOG)
    SHELL_LOG.info("桌面外壳启动  root=%s", root)
    saved = load_json(root / "last_settings.json")
    ui_dir = find_ui(root)
    if ui_dir is None:
        return _fail(root, "找不到页面目录 ui/index.html。")

    daemon.configure(root=root, ui_dir=ui_dir)
    had_settings = (root / "data" / "settings.json").is_file()
    try:
        server_app, server = daemon.serve()
    except SystemExit as exc:
        return _fail(root, "后台启动失败：%s" % exc)
    if not had_settings:
        try:
            server_app.update_settings(seed_settings(saved, args))
        except Exception:
            pass

    geometry = read_geometry(saved)
    holder = {"geom": None}
    window = webview.create_window(
        TITLE,
        "http://127.0.0.1:%d/" % server_app.port,
        width=geometry.get("width", 1280),
        height=geometry.get("height", 840),
        x=geometry.get("x"),
        y=geometry.get("y"),
        resizable=True,
        min_size=(900, 620),
        text_select=True,
        zoomable=False,
        background_color="#F3F5F8",
    )

    def remember(*_args):
        try:
            holder["geom"] = (
                int(window.x), int(window.y), int(window.width), int(window.height)
            )
        except Exception:
            pass

    def persist():
        geom = holder["geom"]
        if not geom:
            return
        data = load_json(root / "last_settings.json")
        data[GEOMETRY_KEY] = {
            "x": geom[0], "y": geom[1], "width": geom[2], "height": geom[3]
        }
        save_json(root / "last_settings.json", data)

    if window is not None:
        window.events.moved += remember
        window.events.resized += remember
        window.events.closing += lambda *_: (remember(), persist())

    code = 0
    try:
        webview.start()
    except Exception:
        SHELL_LOG.exception("窗口启动失败")
        code = 1
    finally:
        remember()
        persist()
        try:
            server_app.stop_listen()
        except Exception:
            pass
        try:
            server.shutdown()
            server.server_close()
        except Exception:
            pass
    SHELL_LOG.info("桌面外壳退出")
    return code


def _fail(root, message):
    SHELL_LOG.error("%s", message)
    log = root / "desktop_error.log"
    try:
        log.write_text(message + "\n", encoding="utf-8")
    except OSError:
        pass
    try:
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, message, TITLE, 0x10)
    except Exception:
        pass
    return 1


if __name__ == "__main__":
    sys.exit(main())
