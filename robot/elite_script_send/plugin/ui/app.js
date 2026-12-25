(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  // 1x 屏也固定按 2 倍画再缩回，避免细线出现毛边
  var DPR = function () { return 2; };

  // ---------------- api ----------------
  async function api(path, opts) {
    var o = Object.assign({ cache: "no-store" }, opts || {});
    if (o.body !== undefined && typeof o.body !== "string") {
      o.body = JSON.stringify(o.body);
      o.headers = Object.assign({ "Content-Type": "application/json" }, o.headers || {});
    }
    var res = await fetch(path, o);
    if (!res.ok) {
      var msg = "HTTP " + res.status;
      try {
        var j = await res.json();
        if (j && j.error) msg = j.error;
      } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    var data;
    try {
      data = await res.json();
    } catch (e) {
      throw new Error("后台返回不是 JSON");
    }
    return data;
  }

  async function must(path, opts) {
    var d = await api(path, opts);
    if (d && d.ok === false) throw new Error(d.error || d.message || "操作失败");
    return d;
  }

  function post(path, body) {
    return api(path, { method: "POST", body: body || {} });
  }

  // ---------------- state ----------------
  var S = {
    ready: false,
    settings: null,
    link: "off",
    listening: false,
    recording: false,
    bus: false,
    count: 0,
    rev: -1,
    points: [],
    pose: null,
    busy: null,
    task: null,
    saved: [],
    source: "live",
    loadedFile: "",
    viewBFile: "",
    logSince: 0,
    autoStarted: false,
    tickBusy: false,
    pointsBusy: false,
    lastMessageAt: 0
  };

  var CAM = { yaw: 0.75, pitch: 0.5, dist: 1, panX: 0, panY: 0 };

  // ---------------- toast / footer ----------------
  var footTimer = 0;
  function setFoot(text, kind) {
    var el = $("footMsg");
    el.textContent = text || "";
    el.className = kind || "";
    if (footTimer) clearTimeout(footTimer);
    if (kind !== "busy") {
      footTimer = setTimeout(function () {
        if (!S.busy) { el.className = ""; }
      }, 6000);
    }
  }
  function toast(text, kind) {
    S.lastMessageAt = Date.now();
    setFoot(text, kind === "err" ? "err" : kind === "busy" ? "busy" : "ok");
  }
  function esc(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---------------- trajectory views ----------------
  function niceStep(span) {
    var raw = Math.max(span, 1) / 5;
    var mag = Math.pow(10, Math.floor(Math.log10(raw)));
    var nrm = raw / mag;
    if (nrm < 1.5) return mag;
    if (nrm < 3.5) return 2 * mag;
    if (nrm < 7.5) return 5 * mag;
    return 10 * mag;
  }

  function boundsOf(pts, includeOrigin) {
    if (!pts.length) return { c: [0, 0, 0], r: 1 };
    var min = [pts[0].x, pts[0].y, pts[0].z];
    var max = [pts[0].x, pts[0].y, pts[0].z];
    for (var i = 1; i < pts.length; i++) {
      var p = pts[i];
      if (p.x < min[0]) min[0] = p.x;
      if (p.y < min[1]) min[1] = p.y;
      if (p.z < min[2]) min[2] = p.z;
      if (p.x > max[0]) max[0] = p.x;
      if (p.y > max[1]) max[1] = p.y;
      if (p.z > max[2]) max[2] = p.z;
    }
    if (includeOrigin) {
      for (var k = 0; k < 3; k++) {
        if (min[k] > 0) min[k] = 0;
        if (max[k] < 0) max[k] = 0;
      }
    }
    var c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    var r = 1;
    for (var m = 0; m < 3; m++) {
      r = Math.max(r, Math.abs(min[m] - c[m]), Math.abs(max[m] - c[m]));
    }
    return { c: c, r: r, min: min, max: max };
  }

  function project(x, y, z, b, w, h) {
    x -= b.c[0]; y -= b.c[1]; z -= b.c[2];
    var cy = Math.cos(CAM.yaw), sy = Math.sin(CAM.yaw);
    var cp = Math.cos(CAM.pitch), sp = Math.sin(CAM.pitch);
    var x1 = x * cy - y * sy;
    var y1 = x * sy + y * cy;
    var z2 = y1 * sp + z * cp;
    var scale = Math.min(w, h) * 0.86 / (b.r * CAM.dist * 2);
    return [w / 2 + x1 * scale + CAM.panX, h / 2 - z2 * scale + CAM.panY];
  }

  function drawAxes(ctx, w, h, b) {
    var step = niceStep(b.r * 2);
    var reach = Math.ceil((b.r * 1.15) / step) * step;
    var cols = ["#E53935", "#43A047", "#1E88E5"];
    var names = ["X mm", "Y mm", "Z mm"];
    ctx.font = "10.5px Consolas, Microsoft YaHei";
    for (var a = 0; a < 3; a++) {
      var p0 = [0, 0, 0], p1 = [0, 0, 0];
      p1[a] = reach;
      var A = project(p0[0], p0[1], p0[2], b, w, h);
      var C = project(p1[0], p1[1], p1[2], b, w, h);
      ctx.strokeStyle = cols[a];
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(A[0], A[1]);
      ctx.lineTo(C[0], C[1]);
      ctx.stroke();
      ctx.fillStyle = cols[a];
      ctx.fillText(names[a], C[0] + 5, C[1] - 4);
      ctx.lineWidth = 1;
      for (var v = -reach; v <= reach + 1e-6; v += step) {
        if (Math.abs(v) < 1e-9) continue;
        var t0 = [0, 0, 0], t1 = [0, 0, 0];
        t0[a] = v; t1[a] = v;
        var side = (a + 1) % 3;
        t0[side] = -step * 0.08;
        t1[side] = step * 0.08;
        var U = project(t0[0], t0[1], t0[2], b, w, h);
        var W = project(t1[0], t1[1], t1[2], b, w, h);
        ctx.beginPath();
        ctx.moveTo(U[0], U[1]);
        ctx.lineTo(W[0], W[1]);
        ctx.stroke();
        ctx.fillStyle = cols[a];
        ctx.fillText(String(Math.round(v)), W[0] + 3, W[1] + 3);
      }
    }
    var o = project(0, 0, 0, b, w, h);
    ctx.fillStyle = "#E5E7EB";
    ctx.beginPath();
    ctx.arc(o[0], o[1], 3, 0, 6.2832);
    ctx.fill();
    ctx.fillText("O", o[0] + 7, o[1] - 7);
  }

  // Elite CS 的 Rx/Ry/Rz 是 RPY 欧拉角（度）：绕固定轴先 Rx、再 Ry、再 Rz，即 R = Rz(Rz) * Ry(Ry) * Rx(Rx)。
  // 返回工具坐标系三根轴在基座系下的方向
  function rotvecAxes(rx, ry, rz) {
    var x = Number(rx) * Math.PI / 180;
    var y = Number(ry) * Math.PI / 180;
    var z = Number(rz) * Math.PI / 180;
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return null;
    var cx = Math.cos(x), sx = Math.sin(x);
    var cy = Math.cos(y), sy = Math.sin(y);
    var cz = Math.cos(z), sz = Math.sin(z);
    var R = [
      [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
      [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
      [-sy, cy * sx, cy * cx]
    ];
    // 列向量 = 工具 X / Y / Z 轴
    return [
      [R[0][0], R[1][0], R[2][0]],
      [R[0][1], R[1][1], R[2][1]],
      [R[0][2], R[1][2], R[2][2]]
    ];
  }

  var POSE_COLS = ["#FF6B6B", "#69DB7C", "#74C0FC"];

  function drawPoseFrame(ctx, p, b, w, h, lenMm, strong) {
    var axes = rotvecAxes(p.rx, p.ry, p.rz);
    if (!axes) return;
    var o = project(p.x, p.y, p.z, b, w, h);
    ctx.save();
    ctx.lineCap = "round";
    for (var a = 0; a < 3; a++) {
      var d = axes[a];
      var e = project(p.x + d[0] * lenMm, p.y + d[1] * lenMm, p.z + d[2] * lenMm, b, w, h);
      var dx = e[0] - o[0], dy = e[1] - o[1];
      var len = Math.sqrt(dx * dx + dy * dy);
      ctx.strokeStyle = POSE_COLS[a];
      ctx.globalAlpha = strong ? 1 : 0.8;
      ctx.lineWidth = strong ? 2.2 : 1.2;
      ctx.beginPath();
      ctx.moveTo(o[0], o[1]);
      ctx.lineTo(e[0], e[1]);
      ctx.stroke();
      // 轴够长时在末端加小箭头，看得出正方向
      if (len > 7) {
        var ux = dx / len, uy = dy / len;
        var hs = strong ? 5 : 3.6;
        ctx.beginPath();
        ctx.moveTo(e[0], e[1]);
        ctx.lineTo(e[0] - ux * hs - uy * hs * 0.55, e[1] - uy * hs + ux * hs * 0.55);
        ctx.moveTo(e[0], e[1]);
        ctx.lineTo(e[0] - ux * hs + uy * hs * 0.55, e[1] - uy * hs - ux * hs * 0.55);
        ctx.stroke();
      }
    }
    ctx.restore();
    if (strong) {
      ctx.fillStyle = "#F8FAFC";
      ctx.beginPath();
      ctx.arc(o[0], o[1], 3, 0, 6.2832);
      ctx.fill();
    }
  }

  function TrajView(canvas, color, emptyText) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.color = color;
    this.emptyText = emptyText;
    this.pts = [];
    this.total = 0;
    this.version = 0;
    this.boundsCache = {};
    this.screen = [];
    this.raf = 0;
    this.drag = null;
    this.hover = -1;
    this.bind();
  }

  TrajView.prototype.setPoints = function (pts, total) {
    this.pts = pts || [];
    this.total = total == null ? this.pts.length : total;
    this.version += 1;
    this.boundsCache = {};
    this.schedule();
  };

  TrajView.prototype.bounds = function (includeOrigin) {
    var key = includeOrigin ? "origin" : "plain";
    var hit = this.boundsCache[key];
    if (hit && hit.version === this.version) return hit.value;
    var value = boundsOf(this.pts, includeOrigin);
    this.boundsCache[key] = { version: this.version, value: value };
    return value;
  };

  TrajView.prototype.schedule = function () {
    var self = this;
    if (this.raf) return;
    this.raf = requestAnimationFrame(function () {
      self.raf = 0;
      self.draw();
    });
  };

  TrajView.prototype.size = function () {
    var dpr = DPR();
    var w = this.canvas.clientWidth;
    var h = this.canvas.clientHeight;
    if (w < 2 || h < 2) return null;
    var cw = Math.round(w * dpr);
    var ch = Math.round(h * dpr);
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: w, h: h };
  };

  TrajView.prototype.draw = function () {
    var s = this.size();
    if (!s) return;
    var w = s.w, h = s.h, ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0D1117";
    ctx.fillRect(0, 0, w, h);
    var showAxes = $("chkAxes").checked;
    var b = this.bounds(showAxes);
    if (showAxes) drawAxes(ctx, w, h, b);
    if (!this.pts.length) {
      ctx.fillStyle = "#6B7280";
      ctx.font = '12px "Microsoft YaHei"';
      ctx.fillText(this.emptyText, 14, 46);
      this.screen = [];
      return;
    }
    var cy = Math.cos(CAM.yaw), sy = Math.sin(CAM.yaw);
    var cp = Math.cos(CAM.pitch), sp = Math.sin(CAM.pitch);
    var scale = Math.min(w, h) * 0.86 / (b.r * CAM.dist * 2);
    var ox = w / 2 + CAM.panX;
    var oy = h / 2 + CAM.panY;
    var screen = new Array(this.pts.length);
    ctx.strokeStyle = this.color;
    ctx.lineWidth = 1.7;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    for (var i = 0; i < this.pts.length; i++) {
      var p = this.pts[i];
      var x = p.x - b.c[0];
      var y = p.y - b.c[1];
      var z = p.z - b.c[2];
      var x1 = x * cy - y * sy;
      var y1 = x * sy + y * cy;
      var sx = ox + x1 * scale;
      var sy2 = oy - (y1 * sp + z * cp) * scale;
      screen[i] = [sx, sy2];
      if (i === 0) ctx.moveTo(sx, sy2);
      else ctx.lineTo(sx, sy2);
    }
    this.screen = screen;
    ctx.stroke();
    var s0 = screen[0];
    var e0 = screen[screen.length - 1];
    ctx.fillStyle = "#4CAF50";
    ctx.beginPath();
    ctx.arc(s0[0], s0[1], 4.5, 0, 6.2832);
    ctx.fill();
    ctx.fillStyle = "#FF5252";
    ctx.beginPath();
    ctx.arc(e0[0], e0[1], 4.5, 0, 6.2832);
    ctx.fill();
    ctx.fillStyle = "#9CA3AF";
    ctx.font = "10.5px Consolas, Microsoft YaHei";
    var label = "TCP " + this.total + " 点";
    if (this.pts.length !== this.total) label += " · 显示 " + this.pts.length;
    ctx.fillText(label, 12, h - 10);
    this.drawPoses(ctx, w, h, b, scale);
  };

  // 姿态：默认只在轨迹末端（当前 TCP 位置）画一组姿态坐标轴；悬停其他点时临时加画该点的姿态
  TrajView.prototype.drawPoses = function (ctx, w, h, b, scale) {
    var chk = $("chkPose");
    if (!chk || !chk.checked || !this.pts.length) return;
    var has = false;
    for (var i = 0; i < this.pts.length; i++) {
      if (this.pts[i].rx != null) { has = true; break; }
    }
    if (!has) return;
    // 画面里只有一组，画得比原先沿途的小标记稍大、线条稍粗
    var axisPx = Math.max(22, Math.min(38, Math.min(w, h) * 0.065));
    var lenMm = axisPx / Math.max(scale, 1e-9);
    var end = this.pts.length - 1;
    var hover = this.hover;
    var hoverOk = hover >= 0 && hover < this.pts.length && this.pts[hover].rx != null;
    if (this.pts[end].rx != null && !(hoverOk && hover === end)) {
      drawPoseFrame(ctx, this.pts[end], b, w, h, lenMm, true);
    }
    if (hoverOk) {
      drawPoseFrame(ctx, this.pts[hover], b, w, h, lenMm * 1.15, true);
    }
    ctx.save();
    ctx.font = "10.5px Consolas, Microsoft YaHei";
    ctx.textAlign = "right";
    var lx = w - 12, ly = h - 10;
    var parts = [["蓝", "#74C0FC"], ["Z ", "#9CA3AF"], ["绿", "#69DB7C"], ["Y ", "#9CA3AF"], ["红", "#FF6B6B"], ["X ", "#9CA3AF"], ["姿态 ", "#9CA3AF"]];
    for (var m = 0; m < parts.length; m++) {
      ctx.fillStyle = parts[m][1];
      ctx.fillText(parts[m][0], lx, ly);
      lx -= ctx.measureText(parts[m][0]).width;
    }
    ctx.restore();
  };

  TrajView.prototype.nearest = function (mx, my) {
    if (!this.pts.length) return -1;
    var best = -1, bd = 14 * 14;
    if (this.screen.length === this.pts.length) {
      for (var j = 0; j < this.screen.length; j++) {
        var q0 = this.screen[j];
        var d0 = (q0[0] - mx) * (q0[0] - mx) + (q0[1] - my) * (q0[1] - my);
        if (d0 < bd) { bd = d0; best = j; }
      }
      return best;
    }
    var w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    var b = this.bounds($("chkAxes").checked);
    for (var i = 0; i < this.pts.length; i++) {
      var p = this.pts[i];
      var q = project(p.x, p.y, p.z, b, w, h);
      var d = (q[0] - mx) * (q[0] - mx) + (q[1] - my) * (q[1] - my);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  };

  TrajView.prototype.bind = function () {
    var self = this;
    var cv = this.canvas;
    cv.addEventListener("contextmenu", function (e) { e.preventDefault(); });
    cv.addEventListener("mousedown", function (e) {
      var pan = e.button === 2 || e.button === 1 || (e.button === 0 && e.shiftKey);
      if (e.button !== 0 && !pan) return;
      self.drag = { x: e.clientX, y: e.clientY, pan: pan };
      cv.style.cursor = pan ? "move" : "grabbing";
      e.preventDefault();
    });
    window.addEventListener("mousemove", function (e) {
      if (!self.drag) return;
      var dx = e.clientX - self.drag.x;
      var dy = e.clientY - self.drag.y;
      self.drag.x = e.clientX;
      self.drag.y = e.clientY;
      if (self.drag.pan) {
        CAM.panX += dx;
        CAM.panY += dy;
      } else {
        CAM.yaw += dx * 0.008;
        CAM.pitch += dy * 0.008;
        if (CAM.pitch > 1.4) CAM.pitch = 1.4;
        if (CAM.pitch < -1.4) CAM.pitch = -1.4;
      }
      viewA.schedule();
      viewB.schedule();
    });
    window.addEventListener("mouseup", function () {
      if (!self.drag) return;
      self.drag = null;
      cv.style.cursor = "grab";
    });
    cv.addEventListener("mousemove", function (e) {
      if (self.drag) return;
      var rect = cv.getBoundingClientRect();
      var idx = self.nearest(e.clientX - rect.left, e.clientY - rect.top);
      var info = $("hoverInfo");
      if (idx !== self.hover) {
        self.hover = idx;
        self.schedule();
      }
      if (idx < 0) { info.textContent = ""; return; }
      var p = self.pts[idx];
      var text = "X=" + fmt(p.x, 2) + "  Y=" + fmt(p.y, 2) + "  Z=" + fmt(p.z, 2) + " mm";
      if (p.rx != null) text += "   Rx=" + fmt(p.rx, 2) + "  Ry=" + fmt(p.ry, 2) + "  Rz=" + fmt(p.rz, 2) + " °";
      if (p.t != null) text += "   t=" + fmt(p.t, 2) + " s";
      info.textContent = text;
    });
    cv.addEventListener("mouseleave", function () {
      $("hoverInfo").textContent = "";
      if (self.hover !== -1) { self.hover = -1; self.schedule(); }
    });
    cv.addEventListener("wheel", function (e) {
      e.preventDefault();
      CAM.dist *= (e.deltaY > 0 ? 1.08 : 0.92);
      if (CAM.dist < 0.2) CAM.dist = 0.2;
      if (CAM.dist > 8) CAM.dist = 8;
      viewA.schedule();
      viewB.schedule();
    }, { passive: false });
    cv.addEventListener("dblclick", function () {
      CAM.yaw = 0.75; CAM.pitch = 0.5; CAM.dist = 1; CAM.panX = 0; CAM.panY = 0;
      viewA.schedule();
      viewB.schedule();
    });
  };

  var viewA = new TrajView($("cvA"), "#F5B301", "记录后在这里画出 TCP 轨迹");
  var viewB = new TrajView($("cvB"), "#22D3EE", "选一份已保存轨迹做对比");

  // ---------------- format helpers ----------------
  function fmt(v, digits) {
    if (v === null || v === undefined || isNaN(Number(v))) return "—";
    return Number(v).toFixed(digits);
  }
  function fmtOrEmpty(v, digits) {
    if (v === null || v === undefined || isNaN(Number(v))) return "";
    return Number(v).toFixed(digits);
  }

  function pathLength(pts) {
    var len = 0;
    for (var i = 1; i < pts.length; i++) {
      var a = pts[i - 1], b = pts[i];
      var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      len += Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    return len;
  }

  function renderStat(pts, total, duration) {
    var text = "轨迹 " + (total == null ? pts.length : total) + " 点";
    if (pts.length > 1) text += " · 路径 " + pathLength(pts).toFixed(1) + " mm";
    if (duration) text += " · 时长 " + Number(duration).toFixed(1) + " s";
    $("statA").textContent = text;
  }

  // ---------------- status ----------------
  function linkLabel(link) {
    if (link === "connected") return "已连接";
    if (link === "connecting") return "连接中";
    if (link === "retry") return "重连中";
    if (link === "stopped") return "已停止";
    return "未连接";
  }
  function linkKind(link) {
    if (link === "connected") return "ok";
    if (link === "connecting") return "busy";
    if (link === "retry") return "err";
    return "";
  }

  function renderPose(p) {
    S.pose = p || null;
    var vals = ["px", "py", "pz", "prx", "pry", "prz"];
    var joints = ["j1", "j2", "j3", "j4", "j5", "j6"];
    if (!p) {
      vals.forEach(function (id) { $(id).textContent = "—"; });
      joints.forEach(function (id) { $(id).textContent = "—"; });
      return;
    }
    $("px").textContent = fmt(p.x, 2);
    $("py").textContent = fmt(p.y, 2);
    $("pz").textContent = fmt(p.z, 2);
    $("prx").textContent = fmt(p.rx, 3);
    $("pry").textContent = fmt(p.ry, 3);
    $("prz").textContent = fmt(p.rz, 3);
    var j = p.j || [];
    for (var i = 0; i < 6; i++) $("j" + (i + 1)).textContent = fmt(j[i], 3);
  }

  function renderStatus(st) {
    var MODE_TEXT = {
      0: "断开", 1: "确认安全", 2: "上电中", 3: "已下电", 4: "已上电",
      5: "待机", 6: "拖动", 7: "运行", 8: "升级中"
    };
    var link = st.link || "off";
    var kind = linkKind(link);
    $("armDot").className = "dot " + kind;
    $("armLink").textContent = (st.link_text || linkLabel(link)).replace("正在连接…", "连接中…");
    $("armPower").textContent = st.power === "on" ? "已上电" : st.power === "off" ? "已下电" : "未知";
    $("armBrake").textContent = st.brake === "released" ? "已松闸"
      : st.brake === "locked" ? "未松闸" : "未知";
    var mode = st.robot_mode;
    $("armMode").textContent = mode == null ? "—" : (MODE_TEXT[mode] || ("模式 " + mode));
    var warns = [];
    if (st.estop) warns.push("急停");
    if (st.protect) warns.push("保护停");
    if (st.alarm) warns.push("报警");
    $("armWarn").textContent = warns.join(" · ");
    var task = st.task || {};
    $("armTask").textContent = task.running === true ? "运行中"
      : task.paused ? "已暂停" : task.running === false ? "已停止" : "未知";
    $("armTaskAt").textContent = task.at || "";
    $("armTaskReply").textContent = task.reply || "";
    $("armTaskReply").title = task.reply || "";
    $("armAge").textContent = st.pose_age == null ? "" : (st.pose_age < 10 ? st.pose_age.toFixed(1) + "s 前" : "");

    var p1 = $("pillArm");
    p1.className = "pill " + (kind === "ok" ? "ok" : kind === "busy" ? "busy" : kind === "err" ? "err" : "");
    p1.querySelector("em").textContent = linkLabel(link);
    var p2 = $("pillTask");
    p2.className = "pill " + (task.running === true || task.paused ? "busy" : "");
    p2.querySelector("em").textContent = task.running === true ? "运行中"
      : task.paused ? "已暂停" : task.running === false ? "已停止" : "未知";
    var p3 = $("pillTraj");
    p3.className = "pill " + (st.count ? "ok" : "");
    p3.querySelector("em").textContent = (st.count || 0) + " 点";
  }

  function renderButtons() {
    var listen = $("btnListen");
    listen.textContent = S.listening ? "停止监听" : "监听";
    listen.className = "btn " + (S.listening ? "" : "primary");
    var rec = $("btnRecord");
    rec.textContent = S.recording ? "停止记录" : "记录";
    rec.className = "btn " + (S.recording ? "warn" : "primary");
    $("btnRecStart").disabled = S.recording;
    $("btnRecStop").disabled = !S.recording;
    $("btnSaveTraj").disabled = !S.count;
    $("btnClearTraj").disabled = !S.count && !S.recording;
    var busy = !!S.busy;
    var cmdBtns = document.querySelectorAll("[data-cmd]");
    for (var i = 0; i < cmdBtns.length; i++) cmdBtns[i].disabled = busy;
    $("btnSendScript").disabled = busy;
    $("busyTag").textContent = busy ? "正在执行 " + S.busy + "…" : "";
    $("btnListen").disabled = busy;
    $("btnRecord").disabled = busy;
    var running = !!(S.task && S.task.running === true);
    var playBtn = document.querySelector('[data-cmd="play"]');
    if (playBtn) {
      playBtn.disabled = busy || running;
      playBtn.textContent = running ? "运行中" : "运行";
      playBtn.title = running ? "程序正在运行，先停止再运行" : "";
    }
  }

  // ---------------- log ----------------
  function appendLog(lines) {
    if (!lines || !lines.length) return;
    var box = $("logBox");
    var atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 6;
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      var div = document.createElement("div");
      div.className = "line " + (l.kind || "info");
      div.innerHTML = '<span class="t">' + esc(l.t) + "</span>" + esc(l.text);
      box.appendChild(div);
      S.logSince = Math.max(S.logSince, l.id || 0);
    }
    while (box.children.length > 500) box.removeChild(box.firstChild);
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  // ---------------- settings ----------------
  function initSettings(s) {
    S.settings = s || {};
    $("inHost").value = s.host || "";
    $("inPort").value = s.port || 30001;
    $("inTimeout").value = s.timeout || 5;
    $("inStep").value = s.sample_step_mm || 1;
    $("chkDistance").checked = !!s.distance_filter;
    $("inStep").disabled = !s.distance_filter;
    $("chkAutoClear").checked = !!s.auto_clear_on_run;
    $("chkScript").checked = !!s.script_visible;
    $("scriptBox").classList.toggle("hidden", !s.script_visible);
    if (typeof s.script_text === "string") $("txtScript").value = s.script_text;
  }

  var settingsTimer = 0;
  function persist(patch, delay) {
    if (settingsTimer) clearTimeout(settingsTimer);
    settingsTimer = setTimeout(function () {
      post("/api/settings", patch).catch(function () { });
    }, delay == null ? 0 : delay);
  }

  function connPatch() {
    return {
      host: $("inHost").value.trim(),
      port: Number($("inPort").value) || 30001,
      timeout: Number($("inTimeout").value) || 5
    };
  }

  // ---------------- saved trajectories ----------------
  function fillSelect(sel, files, keep) {
    var cur = keep == null ? sel.value : keep;
    sel.innerHTML = "";
    var live = document.createElement("option");
    live.value = "";
    live.textContent = "实时轨迹（当前）";
    sel.appendChild(live);
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var o = document.createElement("option");
      o.value = f.file;
      var when = (f.mtime || "").slice(5, 16);
      o.textContent = f.file.replace(/\.csv$/i, "") + " · " + f.count + " 点" + (when ? " · " + when : "");
      sel.appendChild(o);
    }
    if (cur === "") sel.value = "";
    else if (cur && files.some(function (f) { return f.file === cur; })) sel.value = cur;
    else sel.value = files.length ? files[0].file : "";
  }

  async function refreshSaved() {
    try {
      var d = await api("/api/saved");
      S.saved = d.files || [];
      fillSelect($("selFileA"), S.saved, S.loadedFile || $("selFileA").value);
      fillSelect($("selFileB"), S.saved, S.viewBFile || $("selFileB").value);
      if (S.compare && !S.viewBFile) {
        var pick = pickOtherFile();
        if (pick) loadB(pick);
      }
    } catch (e) { /* ignore */ }
  }

  function pickOtherFile() {
    if (!S.saved.length) return "";
    for (var i = 0; i < S.saved.length; i++) {
      if (S.saved[i].file !== S.loadedFile) return S.saved[i].file;
    }
    return S.saved[0].file;
  }

  async function loadA(file) {
    if (!file) {
      S.source = "live";
      S.loadedFile = "";
      $("tagA").textContent = "实时轨迹";
      viewA.setPoints(S.points, S.count);
      renderStat(S.points, S.count);
      $("saveState").textContent = "";
      return;
    }
    try {
      var d = await api("/api/trajectory?file=" + encodeURIComponent(file));
      S.source = "file";
      S.loadedFile = file;
      $("tagA").textContent = "已载入 " + file;
      viewA.setPoints(d.points, d.count);
      renderStat(d.points, d.count, d.duration);
      $("saveState").textContent = file + " · " + d.count + " 点";
      toast("已显示 " + file + "（" + d.count + " 点）", "ok");
    } catch (e) {
      toast("读取轨迹失败：" + e.message, "err");
    }
  }

  async function loadB(file) {
    if (!file) return;
    try {
      var d = await api("/api/trajectory?file=" + encodeURIComponent(file));
      S.viewBFile = file;
      $("tagB").textContent = "对比 " + file;
      viewB.setPoints(d.points, d.count);
      toast("对比轨迹 " + file + "（" + d.count + " 点）", "ok");
    } catch (e) {
      toast("读取对比轨迹失败：" + e.message, "err");
    }
  }

  function setCompare(on) {
    S.compare = !!on;
    $("chkCompare").checked = S.compare;
    $("paneB").classList.toggle("hidden", !S.compare);
    if (S.compare) {
      if (!S.saved.length) {
        toast("还没有保存的轨迹，先点「保存轨迹」", "err");
      } else if (!S.viewBFile) {
        var pick = pickOtherFile();
        $("selFileB").value = pick;
        loadB(pick);
      }
    }
    setTimeout(function () {
      viewA.schedule();
      viewB.schedule();
    }, 30);
  }

  var delArmed = 0;

  function disarmDelete() {
    if (delArmed) {
      clearTimeout(delArmed);
      delArmed = 0;
    }
    var btn = $("btnDelA");
    btn.textContent = "删除";
    btn.classList.remove("danger");
    delete btn.dataset.file;
  }

  async function deleteTrajectory(file) {
    if (!file) return;
    try {
      await must("/api/delete", { method: "POST", body: { file: file } });
      toast("已删除 " + file, "ok");
      if (S.loadedFile === file) {
        S.source = "live";
        S.loadedFile = "";
        $("tagA").textContent = "实时轨迹";
        viewA.setPoints(S.points, S.count);
        renderStat(S.points, S.count);
        $("saveState").textContent = "";
      }
      if (S.viewBFile === file) {
        S.viewBFile = "";
        viewB.setPoints([], 0);
        $("tagB").textContent = "对比轨迹";
        if (S.compare) setCompare(false);
      }
      await refreshSaved();
    } catch (e) {
      toast("删除失败：" + e.message, "err");
    }
  }

  // ---------------- polling ----------------
  async function tick() {
    if (S.tickBusy) return;
    S.tickBusy = true;
    try {
      var st = await api(
        "/api/state?log_since=" + S.logSince + "&rev=" + S.rev +
        "&points=1&full=" + (S.ready ? 0 : 1)
      );
      applyState(st);
    } catch (e) {
      $("footPort").textContent = "";
      setFoot("后台没有响应：" + e.message, "err");
    } finally {
      S.tickBusy = false;
    }
  }

  function applyState(st) {
    if (st.port) $("footPort").textContent = "127.0.0.1:" + st.port;
    if (!S.ready) {
      initSettings(st.settings || {});
      S.ready = true;
      refreshSaved();
      if (!st.listening && !S.autoStarted) {
        S.autoStarted = true;
        post("/api/listen", { on: true }).catch(function () { });
      }
    }
    S.link = st.link || "off";
    S.listening = !!st.listening;
    S.recording = !!st.recording;
    S.busy = st.busy || null;
    S.count = st.count || 0;
    S.task = st.task || null;
    renderPose(st.pose);
    renderStatus(st);
    renderButtons();
    appendLog(st.log);
    if (st.points) {
      S.points = st.points.map(function (p) {
        return Array.isArray(p) ? { x: p[0], y: p[1], z: p[2] } : p;
      });
      S.count = st.count || S.points.length;
      if (S.source === "live") {
        viewA.setPoints(S.points, st.count);
        renderStat(S.points, st.count);
      }
    }
    if (typeof st.rev === "number") S.rev = st.rev;
    if (!S.busy && Date.now() - S.lastMessageAt > 6000 && $("footMsg").className === "busy") {
      setFoot("就绪", "");
    }
    $("tagA").textContent = S.source === "file"
      ? (S.loadedFile ? "已载入 " + S.loadedFile : "已载入轨迹")
      : ("实时轨迹" + (S.recording ? " · 记录中" : ""));
  }

  // ---------------- commands ----------------
  async function runCmd(cmd, label) {
    if (S.busy && cmd !== "estop") {
      toast("正在执行「" + S.busy + "」，等它结束", "err");
      return;
    }
    try {
      if (cmd === "play" && $("chkAutoClear").checked) {
        await must("/api/clear", { method: "POST", body: {} });
        S.rev = -1;
        if (S.source === "live") viewA.setPoints([], 0);
      }
      toast(label + " 执行中…", "busy");
      var r = await api("/api/cmd", { method: "POST", body: { cmd: cmd } });
      if (r.ok === false) throw new Error(r.error || r.message || "执行失败");
      toast(label + "：" + (r.message || "完成"), "ok");
    } catch (e) {
      toast(label + "失败：" + e.message, "err");
    }
    tick();
  }

  async function toggleListen() {
    try {
      var patch = Object.assign(connPatch(), { on: !S.listening });
      var r = await must("/api/listen", { method: "POST", body: patch });
      S.listening = !S.listening;
      renderButtons();
      toast(S.listening ? "开始监听" : "停止监听", "ok");
    } catch (e) {
      toast("监听失败：" + e.message, "err");
    }
    tick();
  }

  async function toggleRecord() {
    try {
      var on = !S.recording;
      if (on) {
        S.source = "live";
        S.loadedFile = "";
        $("tagA").textContent = "实时轨迹";
        viewA.setPoints([], 0);
        $("saveState").textContent = "";
      }
      await must("/api/record", { method: "POST", body: { on: on } });
      toast(on ? "开始记录（未保存）" : "停止记录，点「保存轨迹」才写文件", "ok");
    } catch (e) {
      toast("记录失败：" + e.message, "err");
    }
    tick();
  }

  async function saveTrajectory() {
    try {
      var r = await must("/api/save", { method: "POST", body: {} });
      $("saveState").textContent = "已保存 " + r.file;
      toast("已保存 " + r.file + "（" + r.count + " 点）", "ok");
      await refreshSaved();
    } catch (e) {
      toast("保存失败：" + e.message, "err");
    }
  }

  async function clearTrajectory() {
    try {
      await must("/api/clear", { method: "POST", body: {} });
      S.rev = -1;
      if (S.source === "live") viewA.setPoints([], 0);
      renderStat([], 0);
      $("saveState").textContent = "";
      toast("已清除当前轨迹", "ok");
    } catch (e) {
      toast("清除失败：" + e.message, "err");
    }
    tick();
  }

  async function sendScript() {
    var text = $("txtScript").value;
    if (!text.trim()) { toast("脚本内容为空", "err"); return; }
    try {
      toast("下发脚本中…", "busy");
      var r = await must("/api/script", { method: "POST", body: { text: text } });
      toast("脚本已下发：" + (r.message || ""), "ok");
    } catch (e) {
      toast("下发失败：" + e.message, "err");
    }
    tick();
  }

  async function copyPose(kind) {
    var p = S.pose;
    var text = "";
    if (kind === "cart") {
      if (!p) { toast("还没有笛卡尔坐标", "err"); return; }
      var parts = [p.x, p.y, p.z, p.rx, p.ry, p.rz].map(function (v, i) {
        return fmtOrEmpty(v, i < 3 ? 2 : 3);
      });
      if (parts.some(function (v) { return v === ""; })) { toast("坐标不完整，稍后再试", "err"); return; }
      text = parts.join(",");
    } else {
      if (!p || !p.j || p.j.length < 6) { toast("还没有关节角", "err"); return; }
      text = p.j.slice(0, 6).map(function (v) { return fmtOrEmpty(v, 3); }).join(",");
      if (text.indexOf(",") < 0 || /(^|,)(,|$)/.test(text)) { toast("关节角不完整，稍后再试", "err"); return; }
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (err2) { /* ignore */ }
      document.body.removeChild(ta);
    }
    toast((kind === "cart" ? "笛卡尔" : "关节") + "已复制：" + text, "ok");
  }

  // ---------------- bind ----------------
  document.querySelectorAll("[data-cmd]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      runCmd(btn.dataset.cmd, btn.textContent.trim());
    });
  });
  $("btnEstop").addEventListener("click", function () { runCmd("estop", "急停"); });
  $("btnPing").addEventListener("click", function () {
    persist(connPatch(), 0);
    runCmd("ping", "测连");
  });
  $("btnListen").addEventListener("click", toggleListen);
  $("btnRecord").addEventListener("click", toggleRecord);
  $("btnRecStart").addEventListener("click", function () {
    if (S.recording) return;
    toggleRecord();
  });
  $("btnRecStop").addEventListener("click", function () {
    if (!S.recording) return;
    toggleRecord();
  });
  $("btnSaveTraj").addEventListener("click", saveTrajectory);
  $("btnClearTraj").addEventListener("click", clearTrajectory);
  $("btnSendScript").addEventListener("click", sendScript);
  $("btnClearScript").addEventListener("click", function () {
    $("txtScript").value = "";
    persist({ script_text: "" }, 0);
  });
  $("btnCopyCart").addEventListener("click", function () { copyPose("cart"); });
  $("btnCopyJoint").addEventListener("click", function () { copyPose("joint"); });

  $("btnShowA").addEventListener("click", function () { loadA($("selFileA").value); });
  $("btnDelA").addEventListener("click", function () {
    var file = $("selFileA").value;
    if (!file) { toast("先选一个已保存轨迹", "err"); return; }
    var btn = $("btnDelA");
    if (!delArmed) {
      btn.dataset.file = file;
      btn.textContent = "确认删除";
      btn.classList.add("danger");
      delArmed = setTimeout(disarmDelete, 3000);
      return;
    }
    var target = btn.dataset.file || file;
    disarmDelete();
    deleteTrajectory(target);
  });
  $("btnShowB").addEventListener("click", function () { loadB($("selFileB").value); });
  $("selFileA").addEventListener("change", disarmDelete);
  $("btnCloseB").addEventListener("click", function () { setCompare(false); });
  $("chkCompare").addEventListener("change", function () { setCompare($("chkCompare").checked); });

  $("inHost").addEventListener("change", function () { persist({ host: $("inHost").value.trim() }); });
  $("inPort").addEventListener("change", function () { persist({ port: Number($("inPort").value) || 30001 }); });
  $("inTimeout").addEventListener("change", function () { persist({ timeout: Number($("inTimeout").value) || 5 }); });
  $("inStep").addEventListener("change", function () {
    persist({ sample_step_mm: Number($("inStep").value) || 1 });
  });
  $("chkDistance").addEventListener("change", function () {
    $("inStep").disabled = !$("chkDistance").checked;
    persist({ distance_filter: $("chkDistance").checked });
  });
  $("chkAutoClear").addEventListener("change", function () {
    persist({ auto_clear_on_run: $("chkAutoClear").checked });
  });
  $("chkScript").addEventListener("change", function () {
    var on = $("chkScript").checked;
    $("scriptBox").classList.toggle("hidden", !on);
    persist({ script_visible: on });
  });
  $("txtScript").addEventListener("input", function () {
    persist({ script_text: $("txtScript").value }, 900);
  });
  $("chkAxes").addEventListener("change", function () {
    viewA.schedule();
    viewB.schedule();
  });
  $("chkPose").addEventListener("change", function () {
    viewA.schedule();
    viewB.schedule();
  });
  $("btnClearLog").addEventListener("click", function () {
    $("logBox").innerHTML = "";
  });

  window.addEventListener("resize", function () {
    viewA.schedule();
    viewB.schedule();
  });
  if (window.ResizeObserver) {
    var ro = new ResizeObserver(function () {
      viewA.schedule();
      viewB.schedule();
    });
    ro.observe($("views"));
  }
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) tick();
  });

  // ---------------- boot ----------------
  setFoot("正在连接插件后台…", "busy");
  async function loop() {
    await tick();
    // 记录时跟得更紧；空闲时 8 Hz 足够，少占 CPU
    setTimeout(loop, (S.recording || S.busy) ? 60 : 120);
  }
  loop();
  setInterval(refreshSaved, 8000);
})();
