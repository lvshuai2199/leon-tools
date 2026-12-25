#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Elite 脚本下发插件后台。

给 ai-usage 挂件的 elite-script-send 插件用：本机 HTTP + JSON，页面从
http://127.0.0.1:<port>/ 打开。机器人侧复用 sender / state_listener / trajectory，
这里只做状态聚合、轨迹内存与落盘、以及命令串行化。

- 127.0.0.1 专用，端口从 17801 起找空位；页面用 /api/ping 探端口。
- 轨迹只有点「保存轨迹」才写 traces/*.csv + *.html；停止记录只留在内存里显示。
- 后台进程由挂件拉起，工作目录是插件目录，数据写在 data/ 和 traces/ 下。
"""
from __future__ import annotations

import csv
import json
import os
import socket
import sys
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from daemon_log import get_logger, install_excepthooks, log_file_path, setup_logging
from sender import (
    DEFAULT_HOST,
    DEFAULT_PORT,
    DEFAULT_TIMEOUT,
    SendError,
    brake_releasing,
    close_popup,
    dashboard_cmd,
    emergency_stop,
    play,
    powering_off,
    powering_on,
    send_text,
    stop_task,
    task,
)
from state_listener import RobotStateStream, format_pose
from trajectory import keep_sample, pose_sample, tcp_xyz, write_csv, write_html

APP_ID = "elite-script-send"
APP_VERSION = 1
PORT_BASE = 17801
PORT_TRIES = 24
POINTS_LIMIT = 3000
LOAD_LIMIT = 4000
MAX_SAMPLES = 500000
LOG_MAX = 800

LOG = get_logger("daemon")


def resolve_root():
    """插件目录：优先当前目录（挂件把 daemon 的工作目录设成插件目录）。"""
    candidates = [Path.cwd()]
    if getattr(sys, "frozen", False):
        exe = Path(sys.executable).resolve()
        candidates.extend([exe.parent, exe.parent.parent])
    else:
        candidates.append(Path(__file__).resolve().parent)
    for cand in candidates:
        try:
            if (cand / "ui" / "index.html").is_file():
                return cand
        except OSError:
            continue
    return candidates[0]


ROOT = resolve_root()
DATA_DIR = ROOT / "data"
TRACES_DIR = ROOT / "traces"
UI_DIR = ROOT / "ui"
SETTINGS_PATH = DATA_DIR / "settings.json"

DEFAULT_SETTINGS = {
    "host": DEFAULT_HOST,
    "port": DEFAULT_PORT,
    "timeout": DEFAULT_TIMEOUT,
    "sample_step_mm": 1.0,
    "distance_filter": False,
    "auto_clear_on_run": True,
    "script_visible": False,
    "script_text": "",
}


def init_logging():
    """日志目录跟着数据目录走：<root>/data/logs/daemon.log。"""
    path = setup_logging(DATA_DIR / "logs")
    install_excepthooks(LOG)
    return path


def load_settings():
    data = {}
    try:
        raw = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            data = raw
    except (OSError, ValueError):
        pass
    out = dict(DEFAULT_SETTINGS)
    for key, default in DEFAULT_SETTINGS.items():
        value = data.get(key, default)
        out[key] = value
    for key in ("port",):
        try:
            out[key] = int(out[key])
        except (TypeError, ValueError):
            out[key] = DEFAULT_SETTINGS[key]
    for key in ("timeout", "sample_step_mm"):
        try:
            out[key] = float(out[key])
        except (TypeError, ValueError):
            out[key] = DEFAULT_SETTINGS[key]
    for key in ("distance_filter", "auto_clear_on_run", "script_visible"):
        out[key] = bool(out[key])
    out["script_text"] = str(out.get("script_text") or "")
    out["host"] = str(out.get("host") or DEFAULT_HOST)
    return out


def save_settings(data):
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = SETTINGS_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, SETTINGS_PATH)
    except OSError:
        pass


def _round(value, digits):
    try:
        return round(float(value), digits)
    except (TypeError, ValueError):
        return None


def live_points(samples, limit):
    """实时绘制点：带上旋转矢量 Rx/Ry/Rz（度），界面据此画姿态。抽样方式与 tcp_xyz 相同。"""
    out = []
    total = len(samples)
    if total > limit:
        step = float(total - 1) / float(limit - 1)
        rows = [samples[int(round(i * step))] for i in range(limit)]
    else:
        rows = samples
    for row in rows:
        x, y, z = row.get("x_mm"), row.get("y_mm"), row.get("z_mm")
        if x is None or y is None or z is None:
            continue
        px = {"x": _round(x, 2), "y": _round(y, 2), "z": _round(z, 2)}
        rx, ry, rz = row.get("rx_deg"), row.get("ry_deg"), row.get("rz_deg")
        if rx is not None and ry is not None and rz is not None:
            px["rx"], px["ry"], px["rz"] = _round(rx, 3), _round(ry, 3), _round(rz, 3)
        if row.get("t_s") is not None:
            px["t"] = _round(row.get("t_s"), 3)
        out.append(px)
    return out


def _mtime_text(path):
    try:
        return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(path.stat().st_mtime))
    except OSError:
        return ""


def read_trajectory_file(path):
    """读 traces 里的 CSV，返回展示用点（降采样）与统计。"""
    path = Path(path)
    rows = []
    try:
        with path.open("r", encoding="utf-8-sig", newline="") as fp:
            for row in csv.DictReader(fp):
                rows.append(row)
    except OSError as exc:
        raise SendError("读取轨迹失败: %s" % exc)
    if not rows:
        return {"file": path.name, "count": 0, "points": [], "duration": 0.0}

    def num(row, key):
        try:
            return float(row.get(key) or "")
        except (TypeError, ValueError):
            return None

    total = len(rows)
    step = max(1.0, (total - 1) / float(LOAD_LIMIT - 1)) if total > LOAD_LIMIT else 1.0
    points = []
    index = 0.0
    last_t = None
    while int(index) < total and len(points) < LOAD_LIMIT:
        row = rows[int(index)]
        x, y, z = num(row, "x_mm"), num(row, "y_mm"), num(row, "z_mm")
        if x is not None and y is not None and z is not None:
            px = {"x": round(x, 3), "y": round(y, 3), "z": round(z, 3)}
            rx, ry, rz = num(row, "rx_deg"), num(row, "ry_deg"), num(row, "rz_deg")
            if rx is not None:
                px["rx"], px["ry"], px["rz"] = round(rx, 3), round(ry or 0, 3), round(rz or 0, 3)
            point_t = num(row, "t_s")
            if point_t is not None:
                px["t"] = round(point_t, 3)
                last_t = point_t
            joints = [num(row, "j%d_deg" % i) for i in range(1, 7)]
            if all(v is not None for v in joints):
                px["j"] = [round(v, 3) for v in joints]
            points.append(px)
        index += step
    return {
        "file": path.name,
        "count": total,
        "points": points,
        "duration": last_t or 0.0,
        "mtime": _mtime_text(path),
    }


class EliteApp(object):
    def __init__(self):
        self.settings = load_settings()
        self.lock = threading.RLock()
        self.logs = deque(maxlen=LOG_MAX)
        self.log_seq = 0
        self.link = "off"          # off / connecting / connected / retry / stopped
        self.link_text = "未连接"
        self.listen_thread = None
        self.listen_stop = threading.Event()
        self.listening = False
        self.latest_pose = None
        self.latest_pose_at = 0.0
        self.recording = False
        self.samples = []
        self.rec_t0 = None
        self.rev = 0
        self.power = "unknown"      # on / off / unknown
        self.brake = "unknown"      # released / locked / unknown
        self.task = {"running": None, "paused": False, "reply": "", "at": ""}
        self.robot_mode = None
        self.estop = None
        self.protect = None
        self.alarm = None
        self.busy = None
        self.busy_lock = threading.Lock()
        self.stop_event = threading.Event()
        self.server = None
        self.port = 0
        self.saved_counts = {}
        self.log("插件后台已启动  %s" % ROOT)

    # ---------- log ----------
    def log(self, text, kind="info"):
        with self.lock:
            self.log_seq += 1
            self.logs.append({
                "id": self.log_seq,
                "t": time.strftime("%H:%M:%S"),
                "text": str(text),
                "kind": kind,
            })
        text = str(text)
        if kind == "err":
            LOG.error("%s", text)
        elif kind == "busy":
            LOG.warning("%s", text)
        else:
            LOG.info("%s", text)

    def logs_since(self, since):
        with self.lock:
            return [row for row in self.logs if row["id"] > since]

    # ---------- settings ----------
    def update_settings(self, patch):
        with self.lock:
            changed = [
                key for key in DEFAULT_SETTINGS
                if key in patch and patch[key] != self.settings.get(key)
            ]
            for key in DEFAULT_SETTINGS:
                if key in patch:
                    self.settings[key] = patch[key]
            # 归一化
            try:
                self.settings["port"] = int(self.settings["port"])
            except (TypeError, ValueError):
                self.settings["port"] = DEFAULT_PORT
            try:
                self.settings["timeout"] = max(0.5, float(self.settings["timeout"]))
            except (TypeError, ValueError):
                self.settings["timeout"] = DEFAULT_TIMEOUT
            try:
                self.settings["sample_step_mm"] = min(50.0, max(0.01, float(self.settings["sample_step_mm"])))
            except (TypeError, ValueError):
                self.settings["sample_step_mm"] = 1.0
            for key in ("distance_filter", "auto_clear_on_run", "script_visible"):
                self.settings[key] = bool(self.settings[key])
            self.settings["script_text"] = str(self.settings.get("script_text") or "")
            self.settings["host"] = str(self.settings.get("host") or DEFAULT_HOST)
            save_settings(self.settings)
            if changed:
                LOG.debug("设置已更新: %s", ", ".join(changed))
            return dict(self.settings)

    def params(self):
        with self.lock:
            return (
                self.settings["host"],
                int(self.settings["port"]),
                float(self.settings["timeout"]),
            )

    # ---------- listen ----------
    def start_listen(self):
        with self.lock:
            if self.listening:
                return
            self.listen_stop = threading.Event()
            stop = self.listen_stop
            self.listening = True
            self.link = "connecting"
            self.link_text = "正在连接…"
        self.log("开始监听机器人状态", "info")
        self.listen_thread = threading.Thread(target=self._listen_worker, args=(stop,), daemon=True)
        self.listen_thread.start()

    def stop_listen(self):
        with self.lock:
            if not self.listening:
                return
            self.listen_stop.set()
            self.listening = False
            self.link = "stopped"
            self.link_text = "已停止"
            self.task = {"running": None, "paused": False, "reply": "", "at": ""}
            self.robot_mode = None
            self.estop = None
            self.protect = None
            self.alarm = None
            if self.recording:
                self.recording = False
                self.rec_t0 = None
        self.log("停止监听", "info")

    def _listen_worker(self, stop):
        stream = RobotStateStream()
        while not stop.is_set():
            sock = None
            try:
                host, port, timeout = self.params()
                sock = socket.create_connection((host, port), timeout=3)
                sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                sock.settimeout(1.0)
                stream.reset()
                with self.lock:
                    self.link = "connected"
                    self.link_text = "已连接 %s:%s" % (host, port)
                self.log("监听中  %s:%s" % (host, port), "ok")
                while not stop.is_set():
                    try:
                        chunk = sock.recv(8192)
                    except socket.timeout:
                        continue
                    if not chunk:
                        raise OSError("连接已关闭")
                    poses = stream.feed(chunk)
                    if not poses:
                        continue
                    now = time.time()
                    with self.lock:
                        self.latest_pose = poses[-1]
                        self.latest_pose_at = now
                        robot = poses[-1].get("robot")
                        if robot:
                            self._apply_robot(robot)
                        if self.recording and self.rec_t0 is not None:
                            t0 = self.rec_t0
                            prev = self.samples[-1] if self.samples else None
                            appended = False
                            for parsed in poses:
                                if len(self.samples) >= MAX_SAMPLES:
                                    break
                                sample = pose_sample(parsed, t0, now)
                                if not self._keep_sample(prev, sample):
                                    continue
                                self.samples.append(sample)
                                prev = sample
                                appended = True
                            if appended:
                                self.rev += 1
            except Exception as exc:
                if stop.is_set():
                    break
                LOG.debug("监听异常 %s: %s", type(exc).__name__, exc)
                with self.lock:
                    was_retry = self.link == "retry"
                    self.link = "retry"
                    self.link_text = "断开，重连中  %s" % exc
                if not was_retry:
                    self.log("断开，重连中  %s" % exc, "err")
                stop.wait(1.5)
            finally:
                if sock is not None:
                    try:
                        sock.close()
                    except Exception:
                        pass

    def _apply_robot(self, robot):
        """机器人模式子报文：上电、抱闸、程序运行都从这里来，不再轮询 Dashboard。"""
        power_on = robot.get("power_on")
        if power_on is not None:
            power = "on" if power_on else "off"
            if power != self.power:
                LOG.info("上电状态 %s -> %s", self.power, power)
            self.power = power
        mode = robot.get("mode")
        if mode is not None:
            prev_brake = self.brake
            self.robot_mode = mode
            if mode == 7:
                self.brake = "released"
            elif mode in (5, 6):
                self.brake = "locked"
            else:
                self.brake = "unknown"
            if self.brake != prev_brake:
                LOG.info("抱闸状态 %s -> %s（模式 %s）", prev_brake, self.brake, mode)
        running = bool(robot.get("program_running"))
        paused = bool(robot.get("program_paused"))
        if (self.task.get("running") != running) or (self.task.get("paused") != paused):
            self.task = {
                "running": running,
                "paused": paused,
                "reply": "程序运行中" if running else ("程序已暂停" if paused else "程序未运行"),
                "at": time.strftime("%H:%M:%S"),
            }
        else:
            self.task["running"] = running
            self.task["paused"] = paused
        estop = robot.get("emergency_stopped")
        if estop is not None and estop != self.estop and (self.estop is not None or estop):
            LOG.warning("急停状态 %s -> %s", self.estop, estop)
        self.estop = estop
        protect = robot.get("protective_stopped")
        if protect is not None and protect != self.protect and (self.protect is not None or protect):
            LOG.warning("防护停止 %s -> %s", self.protect, protect)
        self.protect = protect
        alarm = robot.get("alarm")
        if alarm is not None and alarm != self.alarm and (self.alarm is not None or alarm):
            if alarm:
                LOG.error("报警状态 %s -> %s", self.alarm, alarm)
            else:
                LOG.info("报警状态 %s -> %s", self.alarm, alarm)
        self.alarm = alarm

    def _keep_sample(self, prev, sample):
        if not self.settings["distance_filter"]:
            return True
        return keep_sample(prev, sample, float(self.settings["sample_step_mm"]), strict=True)

    # ---------- record / trajectory ----------
    def start_record(self):
        if not self.listening:
            self.start_listen()
        with self.lock:
            self.samples = []
            self.rec_t0 = time.time()
            self.recording = True
            self.rev += 1
            step = float(self.settings["sample_step_mm"])
            distance = bool(self.settings["distance_filter"])
        if distance:
            self.log("开始记录 TCP / 关节，按距离记录：超过 %.2f mm" % step, "info")
        else:
            self.log("开始记录 TCP / 关节", "info")

    def stop_record(self):
        with self.lock:
            if not self.recording:
                return
            self.recording = False
            self.rec_t0 = None
            count = len(self.samples)
        self.log("停止记录，暂存 %d 点（未保存）" % count, "ok")

    def clear_trajectory(self, quiet=False):
        with self.lock:
            was = self.recording
            self.samples = []
            self.rec_t0 = time.time() if was else None
            self.rev += 1
        if not quiet:
            self.log("已清除当前轨迹" + ("，继续记录" if was else ""), "info")

    def save_trajectory(self):
        with self.lock:
            samples = list(self.samples)
            recording = self.recording
        if not samples:
            raise SendError("当前没有轨迹点，无法保存")
        stamp = time.strftime("%Y%m%d_%H%M%S")
        base = "traj_%s" % stamp
        csv_path = TRACES_DIR / (base + ".csv")
        suffix = 1
        while csv_path.exists():
            csv_path = TRACES_DIR / ("%s_%d.csv" % (base, suffix))
            suffix += 1
        try:
            write_csv(csv_path, samples)
            html_path = write_html(csv_path.with_suffix(".html"), samples)
        except OSError as exc:
            raise SendError("保存轨迹失败: %s" % exc)
        if recording:
            self.log("已保存 %d 点（记录继续）  %s" % (len(samples), csv_path.name), "ok")
        else:
            self.log("已保存 %d 点  %s" % (len(samples), csv_path.name), "ok")
        return {
            "file": csv_path.name,
            "html": html_path.name,
            "count": len(samples),
            "path": str(csv_path),
        }

    def list_saved(self):
        out = []
        try:
            TRACES_DIR.mkdir(parents=True, exist_ok=True)
            files = [p for p in TRACES_DIR.glob("traj_*.csv") if p.is_file()]
        except OSError:
            return out
        files.sort(key=lambda p: (p.stat().st_mtime, p.name), reverse=True)
        valid = set()
        for path in files[:200]:
            try:
                stat = path.stat()
            except OSError:
                continue
            key = (path.name, int(stat.st_mtime), stat.st_size)
            count = self.saved_counts.get(key)
            if count is None:
                count = 0
                try:
                    with path.open("r", encoding="utf-8-sig") as fp:
                        count = max(0, sum(1 for _ in fp) - 1)
                except OSError:
                    pass
                self.saved_counts[key] = count
            valid.add(key)
            out.append({
                "file": path.name,
                "mtime": _mtime_text(path),
                "count": count,
                "has_html": path.with_suffix(".html").is_file(),
            })
        self.saved_counts = {k: v for k, v in self.saved_counts.items() if k in valid}
        return out

    def read_trajectory(self, name):
        return read_trajectory_file(TRACES_DIR / name)

    def delete_trajectory(self, name):
        safe = Path(str(name or "")).name
        if not safe.startswith("traj_") or not safe.endswith(".csv"):
            raise SendError("文件名不合法")
        csv_path = TRACES_DIR / safe
        html_path = csv_path.with_suffix(".html")
        removed = []
        try:
            if csv_path.is_file():
                csv_path.unlink()
                removed.append(csv_path.name)
            if html_path.is_file():
                html_path.unlink()
                removed.append(html_path.name)
        except OSError as exc:
            raise SendError("删除失败: %s" % exc)
        if not removed:
            raise SendError("文件不存在")
        self.log("已删除轨迹  %s" % ", ".join(removed), "ok")
        return {"ok": True, "file": safe, "removed": removed}

    # ---------- commands ----------
    def run_command(self, cmd):
        owns_busy = cmd != "estop"
        with self.busy_lock:
            if self.busy and owns_busy:
                raise SendError("正在执行「%s」，等它结束再点" % self.busy)
            if owns_busy:
                self.busy = cmd
        host, port, timeout = self.params()
        started = time.time()
        if cmd != "estop":
            self.stop_event.clear()
        try:
            if cmd == "play":
                with self.lock:
                    if self.task.get("running"):
                        raise SendError("程序正在运行，先停止再运行")
            if cmd == "power_on":
                result = powering_on(host=host, timeout=timeout)
                if result.get("ok"):
                    with self.lock:
                        self.power = "on"
            elif cmd == "power_off":
                result = powering_off(host=host, timeout=timeout, stop_event=self.stop_event)
                if result.get("ok"):
                    with self.lock:
                        self.power = "off"
                        self.brake = "unknown"
            elif cmd == "brake":
                result = brake_releasing(host=host, timeout=timeout, stop_event=self.stop_event)
                if result.get("ok"):
                    with self.lock:
                        self.brake = "released"
            elif cmd == "power_on_brake":
                power = powering_on(host=host, timeout=timeout)
                if not power.get("ok"):
                    result = power
                else:
                    brake = brake_releasing(host=host, timeout=timeout, stop_event=self.stop_event)
                    with self.lock:
                        self.power = "on"
                        if brake.get("ok"):
                            self.brake = "released"
                    result = {
                        "ok": brake.get("ok"),
                        "reply": "%s / %s" % (power.get("reply", ""), brake.get("reply", "")),
                        "message": "上电+松闸完成" if brake.get("ok") else ("松闸失败：" + str(brake.get("message") or brake.get("reply"))),
                    }
            elif cmd == "play":
                result = play(host=host, timeout=timeout)
            elif cmd == "stop":
                result = stop_task(host=host, timeout=timeout)
            elif cmd == "task":
                result = task(host=host, timeout=timeout)
                with self.lock:
                    self.task = {
                        "running": result.get("running"),
                        "paused": False,
                        "reply": result.get("reply", ""),
                        "at": time.strftime("%H:%M:%S"),
                    }
            elif cmd == "close_popup":
                result = close_popup(host=host, timeout=timeout)
            elif cmd == "estop":
                self.stop_event.set()
                result = emergency_stop(host=host, timeout=timeout)
            elif cmd == "ping":
                try:
                    with socket.create_connection((host, port), timeout=timeout):
                        pass
                except OSError as exc:
                    raise SendError("连接失败（%s:%s）: %s" % (host, port, exc))
                result = {
                    "ok": True,
                    "message": "已连通 %s:%s" % (host, port),
                    "reply": "",
                }
            else:
                raise SendError("未知命令: %s" % cmd)
        finally:
            if owns_busy:
                with self.busy_lock:
                    self.busy = None
        elapsed = int((time.time() - started) * 1000)
        ok = result.get("ok") is not False
        text = result.get("message") or result.get("reply") or ""
        extra = result.get("reply") or ""
        line = text if (not extra or extra == text) else "%s  %s" % (text, extra)
        self.log("%s  %s  %sms" % (cmd, line, elapsed), "ok" if ok else "err")
        return {
            "ok": ok,
            "cmd": cmd,
            "message": text,
            "reply": extra,
            "duration_ms": elapsed,
        }

    def send_script(self, text):
        text = str(text or "")
        if not text.strip():
            raise SendError("脚本内容为空")
        host, port, timeout = self.params()
        with self.busy_lock:
            self.busy = "下发脚本"
        try:
            result = send_text(text, host=host, port=port, timeout=timeout, read_reply=False)
        finally:
            with self.busy_lock:
                self.busy = None
        self.log("下发脚本  %s bytes  %sms  %s:%s" % (
            result.get("bytes_sent"), result.get("duration_ms"), host, port), "ok")
        return {
            "ok": True,
            "message": "已下发 %s bytes" % result.get("bytes_sent"),
            "reply": result.get("reply", ""),
            "bytes_sent": result.get("bytes_sent"),
        }

    # ---------- snapshot ----------
    def snapshot(self, log_since=0, rev=None, with_points=False, full=False):
        with self.lock:
            pose = None
            parsed = self.latest_pose
            if parsed:
                shown = format_pose(parsed)
                xyz = shown.get("xyz_mm")
                rpy = shown.get("rpy_deg")
                joints = shown.get("joints_deg")
                pose = {
                    "x": _round(xyz[0], 2) if xyz else None,
                    "y": _round(xyz[1], 2) if xyz else None,
                    "z": _round(xyz[2], 2) if xyz else None,
                    "rx": _round(rpy[0], 3) if rpy else None,
                    "ry": _round(rpy[1], 3) if rpy else None,
                    "rz": _round(rpy[2], 3) if rpy else None,
                    "j": [_round(v, 3) for v in joints] if joints else None,
                }
            settings = dict(self.settings)
            script_text = settings.pop("script_text", None)
            settings["script_len"] = len(script_text or "")
            if full:
                settings["script_text"] = script_text or ""
            data = {
                "ok": True,
                "app": APP_ID,
                "port": self.port,
                "root": str(ROOT),
                "settings": settings,
                "listening": self.listening,
                "link": self.link,
                "link_text": self.link_text,
                "pose": pose,
                "pose_age": _round(time.time() - self.latest_pose_at, 2) if self.latest_pose_at else None,
                "recording": self.recording,
                "count": len(self.samples),
                "rev": self.rev,
                "power": self.power,
                "brake": self.brake,
                "robot_mode": self.robot_mode,
                "estop": self.estop,
                "protect": self.protect,
                "alarm": self.alarm,
                "task": dict(self.task),
                "busy": self.busy,
            }
            if with_points:
                if rev is None or rev != self.rev:
                    data["points"] = live_points(self.samples, POINTS_LIMIT)
                else:
                    data["points"] = None
        data["log"] = self.logs_since(log_since)
        data["log_last"] = self.log_seq
        return data

    def points(self, rev=None):
        with self.lock:
            if rev is not None and rev == self.rev:
                return {"ok": True, "rev": self.rev, "total": len(self.samples), "points": None}
            pts = tcp_xyz(self.samples, limit=POINTS_LIMIT)
            return {
                "ok": True,
                "rev": self.rev,
                "total": len(self.samples),
                "points": [[_round(x, 2), _round(y, 2), _round(z, 2)] for x, y, z in pts],
            }


class Handler(BaseHTTPRequestHandler):
    server_version = "EliteScriptSend/1"
    app = None  # type: EliteApp

    # ---- helpers ----
    def _origin_allowed(self, origin):
        if not origin:
            return True
        if origin == "https://cuw.plugin":
            return True
        # 本机回环页面（跳转前探测、开发时另起静态服务）放行；外站来源仍拒绝。
        if origin.startswith("http://127.0.0.1:") or origin.startswith("http://localhost:"):
            return True
        return False

    def _json(self, payload, code=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        origin = self.headers.get("Origin")
        if origin and self._origin_allowed(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _file(self, path, content_type):
        try:
            body = path.read_bytes()
        except OSError:
            self._json({"ok": False, "error": "not found"}, 404)
            return
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _body(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}

    def log_message(self, fmt, *args):  # 只进后台日志，不刷 stderr
        pass

    # ---- routes ----
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        try:
            if path in ("/", "/index.html"):
                self._file(UI_DIR / "index.html", "text/html; charset=utf-8")
                return
            if path.startswith("/ui/"):
                name = path[len("/ui/"):]
                if "/" in name or "\\" in name or name.startswith("."):
                    self._json({"ok": False, "error": "bad path"}, 400)
                    return
                ctype = {
                    ".js": "application/javascript; charset=utf-8",
                    ".css": "text/css; charset=utf-8",
                    ".png": "image/png",
                    ".svg": "image/svg+xml",
                    ".html": "text/html; charset=utf-8",
                }.get(Path(name).suffix.lower(), "application/octet-stream")
                self._file(UI_DIR / name, ctype)
                return
            if path == "/api/ping":
                self._json({"ok": True, "app": APP_ID, "version": APP_VERSION, "port": self.app.port})
                return
            if path == "/api/state":
                since = int((query.get("log_since") or ["0"])[0] or 0)
                rev_raw = (query.get("rev") or [""])[0]
                rev_num = int(rev_raw) if rev_raw.lstrip("-").isdigit() else None
                with_points = (query.get("points") or ["0"])[0] == "1"
                full = (query.get("full") or ["0"])[0] == "1"
                self._json(self.app.snapshot(
                    log_since=since, rev=rev_num, with_points=with_points, full=full))
                return
            if path == "/api/points":
                rev = query.get("rev")
                rev_num = int(rev[0]) if rev and rev[0].lstrip("-").isdigit() else None
                self._json(self.app.points(rev_num))
                return
            if path == "/api/saved":
                self._json({"ok": True, "files": self.app.list_saved()})
                return
            if path == "/api/trajectory":
                name = (query.get("file") or [""])[0]
                safe = Path(name).name
                if not safe.startswith("traj_") or not safe.endswith(".csv"):
                    self._json({"ok": False, "error": "文件名不合法"}, 400)
                    return
                target = TRACES_DIR / safe
                if not target.is_file():
                    self._json({"ok": False, "error": "文件不存在"}, 404)
                    return
                self._json(self.app.read_trajectory(safe))
                return
            if path == "/api/log":
                since = int((query.get("since") or ["0"])[0] or 0)
                self._json({"ok": True, "log": self.app.logs_since(since), "last": self.app.log_seq})
                return
            self._json({"ok": False, "error": "not found"}, 404)
        except SendError as exc:
            self._json({"ok": False, "error": exc.message}, 400)
        except Exception as exc:  # noqa: BLE001
            LOG.exception("GET %s 异常", path)
            self._json({"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}, 500)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        origin = self.headers.get("Origin")
        if origin and not self._origin_allowed(origin):
            self._json({"ok": False, "error": "来源不允许"}, 403)
            return
        try:
            body = self._body()
            if path == "/api/settings":
                settings = self.app.update_settings(body)
                self._json({"ok": True, "settings": settings})
                return
            if path == "/api/listen":
                if body.get("on"):
                    patch = {}
                    for key in ("host", "port", "timeout"):
                        if key in body:
                            patch[key] = body[key]
                    changed = False
                    if patch:
                        with self.app.lock:
                            for key, value in patch.items():
                                if self.app.settings.get(key) != value:
                                    changed = True
                                    break
                        self.app.update_settings(patch)
                    if changed and self.app.listening:
                        self.app.stop_listen()
                    self.app.start_listen()
                else:
                    self.app.stop_listen()
                self._json({"ok": True, "link": self.app.link, "link_text": self.app.link_text})
                return
            if path == "/api/record":
                if body.get("on"):
                    self.app.start_record()
                else:
                    self.app.stop_record()
                self._json({"ok": True, "recording": self.app.recording, "count": len(self.app.samples)})
                return
            if path == "/api/clear":
                self.app.clear_trajectory()
                self._json({"ok": True, "count": len(self.app.samples), "rev": self.app.rev})
                return
            if path == "/api/save":
                result = self.app.save_trajectory()
                self._json({"ok": True, **result})
                return
            if path == "/api/delete":
                result = self.app.delete_trajectory(body.get("file"))
                self._json(result)
                return
            if path == "/api/cmd":
                cmd = str(body.get("cmd") or "")
                self._json(self.app.run_command(cmd))
                return
            if path == "/api/script":
                self._json(self.app.send_script(body.get("text")))
                return
            self._json({"ok": False, "error": "not found"}, 404)
        except SendError as exc:
            self.app.log("%s" % exc.message, "err")
            self._json({"ok": False, "error": exc.message}, 200)
        except Exception as exc:  # noqa: BLE001
            LOG.exception("POST %s 异常", path)
            self.app.log("后台异常 %s: %s" % (type(exc).__name__, exc), "err")
            self._json({"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}, 500)


class _ExclusiveServer(ThreadingHTTPServer):
    # Windows 上 SO_REUSEADDR 允许重复绑同一端口，会和已有实例抢请求；
    # 这里关掉复用，端口被占就直接换下一个。
    allow_reuse_address = False
    daemon_threads = True


def _bind_server(app):
    last_error = None
    for offset in range(PORT_TRIES):
        port = PORT_BASE + offset
        try:
            httpd = _ExclusiveServer(("127.0.0.1", port), Handler)
        except OSError as exc:
            last_error = exc
            LOG.debug("端口 %s 不可用: %s", port, exc)
            continue
        app.port = port
        return httpd
    raise SystemExit("端口 %d-%d 都被占用：%s" % (PORT_BASE, PORT_BASE + PORT_TRIES - 1, last_error))


def configure(root, ui_dir=None):
    """桌面版本进程内起后台时，把数据目录和页面目录指到调用方。"""
    global ROOT, DATA_DIR, TRACES_DIR, UI_DIR, SETTINGS_PATH
    ROOT = Path(root).resolve()
    UI_DIR = Path(ui_dir).resolve() if ui_dir else (ROOT / "ui")
    DATA_DIR = ROOT / "data"
    TRACES_DIR = ROOT / "traces"
    SETTINGS_PATH = DATA_DIR / "settings.json"
    init_logging()


def serve():
    """在当前线程外起 HTTP 服务，返回 (app, server)。"""
    init_logging()
    LOG.info("后台启动  pid=%s  python=%s  root=%s  log=%s" % (
        os.getpid(), sys.version.split()[0], ROOT, log_file_path()))
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    TRACES_DIR.mkdir(parents=True, exist_ok=True)
    app = EliteApp()
    Handler.app = app
    server = _bind_server(app)
    app.server = server
    threading.Thread(
        target=server.serve_forever,
        kwargs={"poll_interval": 0.3},
        daemon=True,
    ).start()
    app.log("HTTP 已监听  http://127.0.0.1:%d/" % app.port, "ok")
    try:
        (DATA_DIR / "port.txt").write_text(str(app.port), encoding="utf-8")
    except OSError:
        pass
    return app, server


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--root" in argv:
        try:
            global ROOT, DATA_DIR, TRACES_DIR, UI_DIR, SETTINGS_PATH
            idx = argv.index("--root")
            ROOT = Path(argv[idx + 1]).resolve()
            DATA_DIR = ROOT / "data"
            TRACES_DIR = ROOT / "traces"
            UI_DIR = ROOT / "ui"
            SETTINGS_PATH = DATA_DIR / "settings.json"
        except (IndexError, OSError):
            pass
    init_logging()
    LOG.info("后台启动  pid=%s  python=%s  root=%s  log=%s" % (
        os.getpid(), sys.version.split()[0], ROOT, log_file_path()))
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    TRACES_DIR.mkdir(parents=True, exist_ok=True)

    app = EliteApp()
    Handler.app = app
    server = _bind_server(app)
    app.server = server
    app.log("HTTP 已监听  http://127.0.0.1:%d/" % app.port, "ok")
    try:
        (DATA_DIR / "port.txt").write_text(str(app.port), encoding="utf-8")
    except OSError:
        pass
    try:
        server.serve_forever(poll_interval=0.3)
    except KeyboardInterrupt:
        pass
    finally:
        app.stop_listen()
        LOG.info("后台退出")
        try:
            server.server_close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
