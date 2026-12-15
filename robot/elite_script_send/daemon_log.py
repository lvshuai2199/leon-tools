#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Elite 脚本下发 · 日志模块（后台、桌面外壳、后续新模块共用）。

进程入口调一次 setup_logging()，其余模块用 get_logger("xxx") 取子 logger：

    from daemon_log import get_logger, setup_logging
    setup_logging(ROOT / "data" / "logs")
    log = get_logger("trajectory")
    log.info("...")

- 文件：<log_dir>/daemon.log，按大小轮转（2 MB × 4 份，UTF-8）。
- 控制台：保留原来「[级别] 消息」的 stdout 输出，挂件靠它收集后台日志。
- 级别：默认 INFO；ELITE_LOG_LEVEL=DEBUG 打开调试日志。
- 目录：调用方传；ELITE_LOG_DIR 可临时覆盖。
"""
from __future__ import annotations

import logging
import os
import sys
import threading
from logging.handlers import RotatingFileHandler
from pathlib import Path

BASE_LOGGER = "elite"
LOG_FILENAME = "daemon.log"
MAX_BYTES = 2 * 1024 * 1024
BACKUP_COUNT = 4
FILE_FORMAT = "%(asctime)s [%(levelname)-5s] %(name)s | %(message)s"
CONSOLE_FORMAT = "[%(levelname)s] %(message)s"
DATE_FORMAT = "%Y-%m-%d %H:%M:%S"

_state = {"sig": None, "path": None}


def log_level():
    """ELITE_LOG_LEVEL 支持 DEBUG/INFO/WARNING/ERROR 或数字，缺省 INFO。"""
    raw = os.environ.get("ELITE_LOG_LEVEL", "").strip().upper()
    if not raw:
        return logging.INFO
    if raw.isdigit():
        return int(raw)
    return getattr(logging, raw, logging.INFO)


def get_logger(name=""):
    """子模块用 get_logger("trajectory") 拿到 elite.trajectory。"""
    if not name:
        return logging.getLogger(BASE_LOGGER)
    return logging.getLogger("%s.%s" % (BASE_LOGGER, name))


def setup_logging(log_dir=None, level=None, console=True, max_bytes=MAX_BYTES, backup_count=BACKUP_COUNT):
    """建文件 + 控制台 handler；重复调用只在目录/级别变化时重建。返回日志文件路径。"""
    level = log_level() if level is None else level
    env_dir = os.environ.get("ELITE_LOG_DIR", "").strip()
    directory = Path(env_dir) if env_dir else Path(log_dir or (Path.cwd() / "data" / "logs"))
    path = directory / LOG_FILENAME
    base = get_logger()
    base.propagate = False
    sig = (str(path), level, max_bytes, backup_count, bool(console))
    if _state["sig"] == sig and base.handlers:
        return _state["path"]
    for handler in list(base.handlers):
        base.removeHandler(handler)
        try:
            handler.close()
        except Exception:
            pass
    base.setLevel(logging.DEBUG)
    try:
        directory.mkdir(parents=True, exist_ok=True)
        file_handler = RotatingFileHandler(
            path, maxBytes=max_bytes, backupCount=backup_count, encoding="utf-8"
        )
        file_handler.setLevel(level)
        file_handler.setFormatter(logging.Formatter(FILE_FORMAT, DATE_FORMAT))
        base.addHandler(file_handler)
    except OSError:
        path = None
    stream = sys.stdout
    if console and stream is not None and hasattr(stream, "write"):
        console_handler = logging.StreamHandler(stream)
        console_handler.setLevel(level)
        console_handler.setFormatter(logging.Formatter(CONSOLE_FORMAT, DATE_FORMAT))
        base.addHandler(console_handler)
    _state["sig"] = sig
    _state["path"] = path
    return path


def log_file_path():
    """当前日志文件；没建起来（目录不可写）时为 None。"""
    return _state["path"]


def install_excepthooks(logger=None):
    """主线程/子线程漏网的异常写进日志。窗口版没有控制台，靠这个留痕。"""
    log = logger or get_logger("crash")

    def _main_hook(exc_type, exc, tb):
        if issubclass(exc_type, KeyboardInterrupt):
            sys.__excepthook__(exc_type, exc, tb)
            return
        log.error("未捕获异常，进程退出", exc_info=(exc_type, exc, tb))

    sys.excepthook = _main_hook
    if hasattr(threading, "excepthook"):
        def _thread_hook(args):
            if args.exc_type is SystemExit:
                return
            name = getattr(getattr(args, "thread", None), "name", "?")
            log.error(
                "线程 %s 未捕获异常", name,
                exc_info=(args.exc_type, args.exc_value, args.exc_traceback),
            )

        threading.excepthook = _thread_hook
