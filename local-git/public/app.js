"use strict";

const app = document.querySelector("#app");
const modal = document.querySelector("#modal");
const toast = document.querySelector("#toast");

const state = {
  home: null,
  repo: localStorage.getItem("local-git-repo") || "",
  ws: null,
  log: null,
  diff: null,
  tab: localStorage.getItem("local-git-tab") || "log",
  logMax: Number(localStorage.getItem("local-git-max")) || 80,
  file: "",
  logFile: "",
  sha: "",
  target: "",
  picks: {},
  fileSide: "",
  selectedFiles: [],
  selectedSide: "",
  anchorFile: "",
  message: "",
  busy: "",
  busyText: "",
  selectedBranch: "",
  graphRef: "",
  repoFilter: "",
  branchFilter: "",
  collapsedRepos: {},
  stashId: "",
  stashDiff: null,
  stashError: "",
  preferStash: false,
  conflictData: null,
  conflictChoices: {},
  conflictEditMode: false,
  conflictDraft: "",
};

const LETTER = { M: "修改", A: "新增", D: "删除", R: "重命名", C: "复制", U: "冲突", "?": "未跟踪" };
const LANE_COLORS = ["#58a6ff", "#3fb950", "#d29922", "#bc8cff", "#f85149", "#39c5cf", "#f778ba", "#8b949e"];

const ICONS = {
  fetch: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v8.5M4.5 7.5 8 11l3.5-3.5M3 13.5h10"/></svg>`,
  pull: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v9M4.5 7.5 8 11l3.5-3.5M2.5 13.5h11"/></svg>`,
  push: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13.5v-9M4.5 8 8 4.5 11.5 8M2.5 2.5h11"/></svg>`,
  branch: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.8"/><circle cx="11.5" cy="5.5" r="1.8"/><circle cx="4.5" cy="12.5" r="1.8"/><path d="M4.5 5.3v5.4M11.5 7.3c0 2.7-7 1.8-7 4"/></svg>`,
  merge: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.8"/><circle cx="4.5" cy="12.5" r="1.8"/><circle cx="11.5" cy="10.5" r="1.8"/><path d="M4.5 5.3v5.4M4.5 5.3c0 3 7 1.2 7 3.4"/></svg>`,
  worktree: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="5" height="4.5" rx="1"/><rect x="9" y="9" width="5" height="4.5" rx="1"/><path d="M4.5 7v4h4.5"/></svg>`,
  refresh: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7M13.5 2.5v2.8h-2.8"/></svg>`,
  folder: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.3 1.5h5.3A1.2 1.2 0 0 1 14 5.7v6.1A1.2 1.2 0 0 1 12.8 13H3.2A1.2 1.2 0 0 1 2 11.8Z"/></svg>`,
  clone: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v7M5 6.5 8 9.5l3-3M3 11.5v1.5h10v-1.5"/></svg>`,
  settings: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="2.2"/><path d="M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1"/></svg>`,
  plus: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>`,
};

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function isConflict(change) {
  if (!change) return false;
  const x = change.index || "";
  const y = change.worktree || "";
  return x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D");
}

function isStaged(change) {
  return Boolean(change) && !isConflict(change) && "MADRC".includes(change.index || "");
}

function isUnstaged(change) {
  if (!change) return false;
  if (isConflict(change)) return true;
  return change.worktree === "?" || "MADRC".includes(change.worktree || "");
}

function statusCode(change, side) {
  if (isConflict(change)) return "U";
  const raw = side === "staged" ? change.index : change.worktree;
  return raw === "?" ? "A" : raw || "M";
}

function statusClass(change, side) {
  if (isConflict(change)) return "st-U";
  const raw = side === "staged" ? change.index : change.worktree;
  if (raw === "?") return "st-Q";
  return `st-${raw || "M"}`;
}

function statusTitle(change, side) {
  if (isConflict(change)) return "冲突";
  const raw = side === "staged" ? change.index : change.worktree;
  return LETTER[raw] || raw || "";
}

function pathBits(filePath) {
  const text = String(filePath || "");
  const slash = text.lastIndexOf("/");
  if (slash === -1) return { name: text, parent: "" };
  return { name: text.slice(slash + 1), parent: text.slice(0, slash) };
}

function stagedCount() {
  return (state.ws?.changes || []).filter(isStaged).length;
}

function filesOnSide(side) {
  const list = state.ws?.changes || [];
  if (side === "conflict") return list.filter(isConflict);
  if (side === "staged") return list.filter(isStaged);
  return list.filter((c) => isUnstaged(c) && !isConflict(c));
}

function selectedFilesFor(side) {
  if (state.selectedSide !== side || !state.selectedFiles.length) return [];
  const valid = new Set(filesOnSide(side).map((c) => c.path));
  return state.selectedFiles.filter((p) => valid.has(p));
}

function pickKey(file, index) {
  return `${index}\n${file}`;
}

function hintTone(hints) {
  const text = (hints || []).join("\n");
  return /冲突|二进制|未提交|过大|对不上|空白|合并提交|已经包含/.test(text) ? "warn" : "info";
}

function showToast(message) {
  toast.hidden = false;
  toast.textContent = message;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    toast.hidden = true;
  }, 2600);
}

function confirmBox(title, content, okText, danger) {
  return new Promise((resolve) => {
    modal.hidden = false;
    modal.innerHTML = `<div class="modal__card"><h2>${esc(title)}</h2><p>${esc(content || "")}</p><div class="modal__actions"><button type="button" class="btn" data-no>取消</button><button type="button" class="btn ${danger ? "btn-danger" : "btn-primary"}" data-yes>${esc(okText || "确定")}</button></div></div>`;
    modal.onclick = (event) => {
      const yes = event.target.closest("[data-yes]");
      const no = event.target.closest("[data-no]");
      if (!yes && !no && event.target !== modal) return;
      modal.hidden = true;
      modal.onclick = null;
      resolve(Boolean(yes));
    };
  });
}

function formBox(title, html, okText, options = {}) {
  return new Promise((resolve) => {
    modal.hidden = false;
    const wide = options.wide ? " is-wide" : "";
    modal.innerHTML = `<form class="modal__card${wide}"><h2>${esc(title)}</h2>${html}<div class="modal__actions"><button type="button" class="btn" data-no>取消</button><button class="btn ${options.danger ? "btn-danger" : "btn-primary"}" type="submit">${esc(okText || "确定")}</button></div></form>`;
    const form = modal.querySelector("form");
    const close = (value) => {
      modal.hidden = true;
      modal.onclick = null;
      resolve(value);
    };
    modal.onclick = (event) => {
      if (event.target === modal || event.target.closest("[data-no]")) close(null);
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      form.querySelectorAll('input[type="checkbox"]').forEach((box) => {
        data[box.name] = box.checked;
      });
      close(data);
    };
    if (options.onOpen) options.onOpen(form);
    const first = form.querySelector("input:not([type=checkbox]):not([type=hidden]), select, textarea");
    if (first) first.focus();
  });
}

async function api(url, options) {
  const res = await fetch(url, {
    method: options?.body ? "POST" : "GET",
    headers: options?.body ? { "Content-Type": "application/json" } : undefined,
    body: options?.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || "请求失败");
  return data;
}

function allSelectableIds(home) {
  const ids = [];
  for (const repo of home?.repos || []) {
    ids.push(repo.id);
    for (const wt of repo.worktrees || []) {
      if (wt.inRoot && wt.id) ids.push(wt.id);
    }
  }
  return ids;
}

function findHomeEntry(id) {
  for (const repo of state.home?.repos || []) {
    if (repo.id === id) return { kind: "repo", item: repo, parent: repo };
    for (const wt of repo.worktrees || []) {
      if (wt.id === id) return { kind: "wt", item: wt, parent: repo };
    }
  }
  return null;
}

async function loadHome() {
  state.home = await api("/api/home");
  const ids = allSelectableIds(state.home);
  if (state.repo && !ids.includes(state.repo)) state.repo = "";
  if (!state.repo && ids.length) state.repo = ids[0];
}

let graphSeq = 0;
let diffSeq = 0;
let pendingScrollSha = "";
const commitDiffCache = new Map();

function diffCacheKey(repo, rev, target) {
  return `${repo}\0${rev}\0${target || ""}`;
}

function getCachedDiff(repo, rev, target) {
  const key = diffCacheKey(repo, rev, target);
  if (!commitDiffCache.has(key)) return null;
  const val = commitDiffCache.get(key);
  commitDiffCache.delete(key);
  commitDiffCache.set(key, val);
  return val;
}

function setCachedDiff(repo, rev, target, data) {
  const key = diffCacheKey(repo, rev, target);
  commitDiffCache.delete(key);
  commitDiffCache.set(key, data);
  while (commitDiffCache.size > 30) {
    const oldest = commitDiffCache.keys().next().value;
    commitDiffCache.delete(oldest);
  }
}

function clearDiffCache(repo) {
  if (!repo) {
    commitDiffCache.clear();
    return;
  }
  const prefix = `${repo}\0`;
  for (const key of [...commitDiffCache.keys()]) {
    if (key.startsWith(prefix)) commitDiffCache.delete(key);
  }
}

function logUrl(repo, ref, max) {
  const base = `/api/log?repo=${encodeURIComponent(repo)}&max=${encodeURIComponent(max || state.logMax || 80)}`;
  return ref ? `${base}&ref=${encodeURIComponent(ref)}` : base;
}

function reconcileRepoState() {
  if (!state.ws) return;
  if (state.graphRef && state.graphRef !== ":local" && state.graphRef !== ":remote" && !findLeaf(state.ws.branchTree, state.graphRef)) state.graphRef = "";
  const locals = (state.ws.branches || []).filter((branch) => !branch.remote);
  const other = locals.find((branch) => !branch.current);
  if (!state.target || !locals.some((branch) => branch.name === state.target)) {
    state.target = other?.name || state.ws.branch || "";
  }
  const current = (state.ws.changes || []).find((change) => change.path === state.file);
  if (!current) {
    state.file = "";
    state.fileSide = "";
    state.conflictData = null;
  } else if (isConflict(current)) {
    state.fileSide = "conflict";
  } else if (state.fileSide === "conflict") {
    state.fileSide = isStaged(current) ? "staged" : isUnstaged(current) ? "unstaged" : "";
    state.conflictData = null;
    if (!state.fileSide) state.file = "";
  } else if (state.fileSide === "staged" && !isStaged(current)) {
    state.fileSide = isUnstaged(current) ? "unstaged" : "";
    if (!state.fileSide) state.file = "";
  } else if (state.fileSide === "unstaged" && !isUnstaged(current)) {
    state.fileSide = isStaged(current) ? "staged" : "";
    if (!state.fileSide) state.file = "";
  } else if (!state.fileSide) {
    state.fileSide = isUnstaged(current) ? "unstaged" : "staged";
  }
  if (state.ws.merging && !state.message.trim() && state.ws.mergeMessage) {
    state.message = state.ws.mergeMessage;
  }
  if (state.selectedSide) {
    const valid = new Set(filesOnSide(state.selectedSide).map((c) => c.path));
    state.selectedFiles = (state.selectedFiles || []).filter((p) => valid.has(p));
    if (!state.selectedFiles.length) {
      state.selectedSide = "";
      state.anchorFile = "";
    } else if (!valid.has(state.anchorFile)) {
      state.anchorFile = state.selectedFiles[0];
    }
  }
  if (state.stashId && !(state.ws.stashes || []).some((stash) => stash.id === state.stashId)) {
    state.stashId = "";
    state.stashDiff = null;
    state.stashError = "";
    state.preferStash = false;
  }
  if (state.selectedBranch && !findLeaf(state.ws.branchTree, state.selectedBranch)) state.selectedBranch = "";
  if (state.log?.commits?.length) {
    if (!state.sha || !state.log.commits.some((c) => c.sha === state.sha)) {
      state.sha = state.log.commits[0].sha;
      state.logFile = "";
    }
  } else {
    state.sha = "";
    state.logFile = "";
  }
}

async function loadRepo(preloadedWs) {
  graphSeq += 1;
  const seq = graphSeq;
  if (!state.repo) {
    state.ws = null;
    state.log = null;
    state.diff = null;
    return;
  }
  localStorage.setItem("local-git-repo", state.repo);
  const repoId = state.repo;
  const [ws, log] = await Promise.all([
    preloadedWs ? Promise.resolve(preloadedWs) : api(`/api/workspace?repo=${encodeURIComponent(repoId)}`),
    api(logUrl(repoId, state.graphRef, state.logMax)),
  ]);
  if (seq !== graphSeq || state.repo !== repoId) return;
  state.ws = ws;
  state.log = log;
  const beforeRef = state.graphRef;
  reconcileRepoState();
  if (beforeRef && !state.graphRef) {
    state.log = await api(logUrl(repoId, "", state.logMax));
    reconcileRepoState();
  }
  syncHomeEntry();
  render();
  await loadDiff();
}

async function loadDiff(opts = {}) {
  if (!state.repo) return;
  const seq = ++diffSeq;
  const repoId = state.repo;
  if (state.tab === "log" && state.sha && !state.preferStash) {
    const rev = state.sha;
    const targetVal = state.target || "";
    const target = encodeURIComponent(targetVal);

    if (opts.onlyFile && state.logFile && state.diff && state.diff.rev === rev) {
      const slot = (state.diff.files || []).find((item) => item.path === state.logFile);
      if (slot && (slot.binary || (slot.hunks && slot.hunks.length))) return;
      const data = await api(
        `/api/diff?repo=${encodeURIComponent(repoId)}&rev=${encodeURIComponent(rev)}&file=${encodeURIComponent(state.logFile)}&onlyFile=1`
      );
      if (seq !== diffSeq || state.repo !== repoId || state.sha !== rev) return;
      if (slot && data.detail) {
        slot.hunks = data.detail.hunks;
        slot.binary = Boolean(data.detail.binary || slot.binary);
        if (data.detail.hints && data.detail.hints.length) slot.hints = data.detail.hints;
        if (data.detail.status) slot.status = data.detail.status;
        if (!data.truncated) {
          slot.additions = data.detail.additions;
          slot.deletions = data.detail.deletions;
        }
      }
      state.diff.file = state.logFile;
      return;
    }

    const cached = getCachedDiff(repoId, rev, targetVal);
    if (cached) {
      state.diff = cached;
      if (state.logFile && !(state.diff.files || []).some((item) => item.path === state.logFile)) state.logFile = "";
      if (!state.logFile && (state.diff.files || []).length) state.logFile = state.diff.files[0].path;
      const picked = (state.diff.files || []).find((item) => item.path === state.logFile);
      if (picked && !picked.binary && !(picked.hunks || []).length) {
        await loadDiff({ onlyFile: true });
      }
      return;
    }

    const file = state.logFile ? `&file=${encodeURIComponent(state.logFile)}` : "";
    const data = await api(`/api/diff?repo=${encodeURIComponent(repoId)}&rev=${encodeURIComponent(rev)}&target=${target}${file}`);
    if (seq !== diffSeq || state.repo !== repoId || state.sha !== rev) return;
    state.diff = data;
    setCachedDiff(repoId, rev, targetVal, data);
    if (state.logFile && !(state.diff.files || []).some((item) => item.path === state.logFile)) state.logFile = "";
    if (!state.logFile && (state.diff.files || []).length) state.logFile = state.diff.files[0].path;
    return;
  }
  if (state.tab === "changes") {
    if (!state.file) {
      const first =
        (state.ws?.changes || []).find(isConflict) ||
        (state.ws?.changes || []).find((c) => isUnstaged(c) && !isConflict(c)) ||
        (state.ws?.changes || []).find(isStaged);
      if (first) {
        state.file = first.path;
        state.fileSide = isConflict(first) ? "conflict" : isUnstaged(first) ? "unstaged" : "staged";
      } else {
        if (seq !== diffSeq) return;
        state.diff = null;
        state.conflictData = null;
        return;
      }
    }
    const cur = (state.ws?.changes || []).find((c) => c.path === state.file);
    if (isConflict(cur) || state.fileSide === "conflict") {
      const data = await api(`/api/conflict?repo=${encodeURIComponent(repoId)}&file=${encodeURIComponent(state.file)}`);
      if (seq !== diffSeq || state.repo !== repoId) return;
      const sameFile = state.conflictData && state.conflictData.path === data.path;
      state.conflictData = data;
      state.diff = null;
      if (!sameFile) {
        state.conflictChoices = {};
        state.conflictEditMode = false;
        state.conflictDraft = data.content || "";
      }
      return;
    }
    state.conflictData = null;
    const scope = state.fileSide === "staged" ? "staged" : "unstaged";
    const data = await api(`/api/diff?repo=${encodeURIComponent(repoId)}&scope=${scope}&file=${encodeURIComponent(state.file)}`);
    if (seq !== diffSeq || state.repo !== repoId) return;
    state.diff = data;
  }
}

async function loadStash(id) {
  state.stashId = id;
  state.selectedBranch = "";
  state.preferStash = true;
  state.stashDiff = null;
  state.stashError = "";
  if (state.tab !== "log") state.tab = "log";
  render();
  try {
    const page = await api(`/api/stash/show?repo=${encodeURIComponent(state.repo)}&id=${encodeURIComponent(id)}`);
    if (state.stashId !== id) return;
    state.stashDiff = page;
    state.stashError = "";
    state.logFile = (page.files || [])[0]?.path || "";
  } catch (error) {
    if (state.stashId !== id) return;
    state.stashDiff = null;
    state.stashError = error.message || "打不开这条贮藏的差异";
    showToast(state.stashError);
  }
  render();
}

async function loadGraph(opts = {}) {
  if (!state.repo) return;
  const seq = ++graphSeq;
  const ref = state.graphRef;
  const repo = state.repo;
  try {
    const data = await api(logUrl(repo, ref, state.logMax));
    if (seq !== graphSeq || state.graphRef !== ref || state.repo !== repo) return;
    state.log = data;
    if (data.commits?.length) {
      if (opts.scrollToSha && data.commits.some((c) => c.sha === opts.scrollToSha)) {
        state.sha = opts.scrollToSha;
        pendingScrollSha = opts.scrollToSha;
      } else if (!data.commits.some((c) => c.sha === state.sha)) {
        state.sha = data.commits[0].sha;
        state.logFile = "";
        await loadDiff();
      }
    }
    render();
  } catch (error) {
    if (seq !== graphSeq || state.graphRef !== ref || state.repo !== repo) return;
    showToast(error.message || "失败");
  }
}

function findBranchCommit(commits, branchName) {
  if (!branchName || !Array.isArray(commits)) return null;
  const branchObj = (state.ws?.branches || []).find((b) => b.name === branchName);
  if (branchObj?.sha) {
    const bySha = commits.find((c) => c.sha === branchObj.sha);
    if (bySha) return bySha;
  }
  return commits.find((c) => (c.refs || []).some((ref) => ref && ref.name === branchName && ref.kind !== "tag")) || null;
}

async function locateBranchInAll(name) {
  if (!state.repo || !name) return;
  const seq = ++graphSeq;
  const repo = state.repo;
  state.selectedBranch = name;
  state.stashId = "";
  state.preferStash = false;
  if (state.tab !== "log") state.tab = "log";

  try {
    if (state.graphRef !== "" || !state.log) {
      state.graphRef = "";
      render();
      const data = await api(logUrl(repo, "", state.logMax));
      if (seq !== graphSeq || state.repo !== repo) return;
      state.log = data;
    }

    let hit = findBranchCommit(state.log?.commits, name);
    if (!hit && state.log?.truncated && Number(state.logMax) < 500) {
      state.logMax = 500;
      const expanded = await api(logUrl(repo, "", 500));
      if (seq !== graphSeq || state.repo !== repo) return;
      state.log = expanded;
      hit = findBranchCommit(state.log?.commits, name);
    }

    if (hit) {
      const changedSha = state.sha !== hit.sha;
      state.sha = hit.sha;
      if (changedSha) {
        state.logFile = "";
        state.picks = {};
        state.diff = null;
      }
      pendingScrollSha = hit.sha;
      render();
      if (changedSha || !state.diff) {
        await loadDiff();
        if (seq !== graphSeq || state.repo !== repo) return;
        render();
      }
      return;
    }

    showToast(`「${name}」的提交较早（不在全部分支最近 ${state.logMax} 笔内），已切换为仅看此分支`);
    state.graphRef = name;
    render();
    loadGraph();
  } catch (error) {
    if (seq !== graphSeq || state.repo !== repo) return;
    showToast(error.message || "定位分支失败");
  }
}

function syncHomeEntry() {
  const found = findHomeEntry(state.repo);
  if (!found || !state.ws) return;
  found.item.branch = state.ws.detached ? "" : state.ws.branch || "";
  found.item.detached = Boolean(state.ws.detached);
  found.item.dirtyCount = (state.ws.changes || []).length;
  found.item.ahead = state.ws.ahead || 0;
  found.item.behind = state.ws.behind || 0;
}

async function refresh(notice, options) {
  const scan = Boolean(options && options.home);
  if (scan) await loadHome();
  if (state.repo) await loadRepo(options?.workspace || null);
  render();
  if (notice) showToast(notice);
}

const BUSY_LABELS = {
  repo: "切换仓库…",
  refresh: "刷新中…",
  fetch: "获取远程更新…",
  "fetch-all": "批量获取全部仓库…",
  pull: "拉取远程更新…",
  push: "推送到远程…",
  commit: "正在提交…",
  stage: "更新暂存区…",
  unstage: "更新暂存区…",
  branch: "创建分支…",
  "branch-at": "创建分支…",
  checkout: "切换分支…",
  merge: "合并分支…",
  "merge-abort": "取消合并…",
  "merge-continue": "完成合并提交…",
  "conflict-resolve": "解决冲突…",
  rebase: "正在变基…",
  "rebase-from": "正在变基…",
  "rebase-squash": "正在变基并合成…",
  squash: "正在合成提交…",
  pick: "正在拣选…",
  restore: "正在回滚…",
  hunk: "正在回滚代码段…",
  stash: "处理贮藏…",
  rename: "重命名分支…",
  delete: "删除分支…",
  wt: "处理 Worktree…",
  clone: "正在克隆仓库…",
  settings: "保存设置…",
};

async function run(label, fn, opts = {}) {
  if (state.busy) return;
  state.busy = label;
  state.busyText = BUSY_LABELS[label] || "处理中…";
  render();
  try {
    const result = await fn();
    if (result?.repoId) state.repo = result.repoId;
    if (label === "commit" || label === "merge-continue" || label === "merge-abort") state.message = "";
    if (result?.conflict) {
      state.tab = "changes";
      localStorage.setItem("local-git-tab", "changes");
      state.file = "";
      state.fileSide = "";
      state.selectedFiles = [];
      state.selectedSide = "";
      state.conflictData = null;
      state.conflictChoices = {};
      state.conflictEditMode = false;
      if (result.workspace?.mergeMessage) state.message = result.workspace.mergeMessage;
    }
    if (label === "conflict-resolve") {
      state.file = "";
      state.fileSide = "";
      state.conflictData = null;
      state.conflictChoices = {};
      state.conflictEditMode = false;
      state.conflictDraft = "";
    }
    if (label !== "repo") {
      clearDiffCache(label === "refresh" || label === "fetch-all" ? "" : state.repo);
    }
    if (Array.isArray(result?.changes) && state.ws && !opts.home) {
      state.ws.changes = result.changes;
      state.ws.dirty = result.changes.length > 0;
      reconcileRepoState();
      syncHomeEntry();
      render();
      await loadDiff();
      render();
      if (result?.notice) showToast(result.notice);
      return;
    }
    const needHome = opts.home || ["clone", "settings", "wt", "fetch-all", "refresh"].includes(label);
    await refresh(result?.notice, { home: needHome, workspace: needHome ? null : result?.workspace || null });
  } catch (error) {
    showToast(error.message || "失败");
    render();
  } finally {
    state.busy = "";
    state.busyText = "";
    render();
  }
}

function captureScrolls() {
  const map = {};
  for (const sel of [".repo-scroll", ".branch-scroll", ".graph-scroll", ".file-list", ".diff-scroll", ".changes-scroll"]) {
    const el = app.querySelector(sel);
    if (el) map[sel] = { top: el.scrollTop, left: el.scrollLeft };
  }
  const active = document.activeElement;
  const focus = active && active.id ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
  return { map, focus };
}

function restoreScrolls(snap) {
  if (!snap) return;
  for (const [sel, pos] of Object.entries(snap.map || {})) {
    const el = app.querySelector(sel);
    if (el) {
      el.scrollTop = pos.top;
      el.scrollLeft = pos.left;
    }
  }
  if (snap.focus?.id) {
    const el = app.querySelector(`#${snap.focus.id}`);
    if (el) {
      el.focus({ preventScroll: true });
      if (typeof snap.focus.start === "number" && typeof el.setSelectionRange === "function") {
        try {
          el.setSelectionRange(snap.focus.start, snap.focus.end);
        } catch {}
      }
    }
  }
}

function dis() {
  return state.busy ? "disabled" : "";
}

function hereName() {
  if (!state.ws || state.ws.detached || !state.ws.branch) return "游离 HEAD";
  return state.ws.branch;
}

function otherWorktreeBranches() {
  const map = new Map();
  for (const wt of state.ws?.worktrees || []) {
    if (!wt.current && wt.branch) map.set(wt.branch, wt.name);
  }
  return map;
}

function renderTopbar() {
  const ws = state.ws;
  const entry = findHomeEntry(state.repo);
  const name = entry ? entry.item.name : state.repo || "未选择仓库";
  const isWt = Boolean(ws?.isWorktree || entry?.kind === "wt");
  const branchText = ws ? (ws.detached ? "游离 HEAD" : ws.branch || "无分支") : "…";
  const dirtyCount = ws ? (ws.changes || []).length : 0;
  const aheadBadge = ws?.ahead ? `<span class="badge badge-ahead" title="领先上游 ${ws.ahead} 笔">↑${ws.ahead}</span>` : "";
  const behindBadge = ws?.behind ? `<span class="badge badge-behind" title="落后上游 ${ws.behind} 笔">↓${ws.behind}</span>` : "";
  const mergeBadge = ws?.merging
    ? `<button type="button" class="badge badge-conflict" data-jump-conflicts title="正在合并，点击到工作区处理冲突">${ws.conflictCount ? `合并中 · ${ws.conflictCount} 冲突` : "合并中 · 待提交"}</button>`
    : "";
  const titleBranch = ws?.upstream ? `上游: ${ws.upstream}` : "未关联上游";

  return `
    <header class="topbar">
      <div class="brand">
        <img class="brand-icon" src="/icon.svg" alt="" />
        <div class="ctx-pill" title="${esc(ws?.repoPath || state.repo)}">
          <span class="badge ${isWt ? "badge-wt" : "badge-main"}">${isWt ? "WT" : "主仓"}</span>
          <span class="ctx-name">${esc(name)}</span>
          <span class="ctx-branch" title="${esc(titleBranch)}">${esc(branchText)}</span>
          ${aheadBadge}${behindBadge}
        </div>
        ${mergeBadge}
        <button type="button" class="btn btn-ghost btn-icon" data-act="open-folder" title="在资源管理器中打开当前目录" ${dis()}>${ICONS.folder}</button>
      </div>
      <div class="topbar-actions">
        <span class="topbar-sep"></span>
        <button type="button" class="btn" data-act="fetch" title="获取远程更新并清理已删远程分支 (git fetch --prune)" ${dis()}>${ICONS.fetch}<span>获取</span></button>
        <button type="button" class="btn" data-act="pull" title="拉取远程更新（支持合并或变基）" ${dis()}>${ICONS.pull}<span>拉取</span></button>
        <button type="button" class="btn" data-act="push" title="推送当前分支到远程" ${dis()}>${ICONS.push}<span>推送</span></button>
        <span class="topbar-sep"></span>
        <button type="button" class="btn" data-act="branch" title="新建并切换分支" ${dis()}>${ICONS.branch}<span>新建分支</span></button>
        <button type="button" class="btn" data-act="merge-quick" title="将其他分支合并到当前分支" ${state.busy || ws?.detached ? "disabled" : ""}>${ICONS.merge}<span>合并</span></button>
        <button type="button" class="btn" data-act="wt-add" title="为当前仓库新建 Worktree（默认放在 _ai-branches）" ${dis()}>${ICONS.worktree}<span>新建 WT</span></button>
        <button type="button" class="btn btn-ghost btn-icon" data-act="refresh" title="刷新当前仓库和目录状态 (F5)" ${dis()}>${ICONS.refresh}</button>
      </div>
      <div class="topbar-right">
        <div class="segmented">
          <button type="button" data-tab="log" class="${state.tab === "log" ? "is-on" : ""}">提交树</button>
          <button type="button" data-tab="changes" class="${state.tab === "changes" ? "is-on" : ""}">工作区${dirtyCount ? `<span class="badge badge-dirty">${dirtyCount}</span>` : ""}</button>
        </div>
        <button type="button" class="btn btn-ghost btn-icon" id="open-clone" title="克隆仓库" ${dis()}>${ICONS.clone}</button>
        <button type="button" class="btn btn-ghost btn-icon" id="open-settings" title="仓库目录与令牌设置" ${dis()}>${ICONS.settings}</button>
      </div>
    </header>`;
}

function repoBadges(item) {
  const parts = [];
  if (item.dirtyCount) parts.push(`<span class="badge badge-dirty" title="${item.dirtyCount} 个未提交改动">●${item.dirtyCount}</span>`);
  if (item.ahead) parts.push(`<span class="badge badge-ahead" title="超前 ${item.ahead}">↑${item.ahead}</span>`);
  if (item.behind) parts.push(`<span class="badge badge-behind" title="落后 ${item.behind}">↓${item.behind}</span>`);
  if (item.prunable) parts.push(`<span class="badge badge-warn" title="目录已失效，可清理">失效</span>`);
  return parts.join("");
}

function renderRepoTree() {
  const repos = state.home?.repos || [];
  const q = state.repoFilter.trim().toLowerCase();
  const grouped = new Map();
  let totalWt = 0;

  for (const repo of repos) {
    const wts = repo.worktrees || [];
    totalWt += wts.length;
    const repoMatch = !q || `${repo.name} ${repo.id} ${repo.branch || ""}`.toLowerCase().includes(q);
    const matchingWts = !q ? wts : wts.filter((wt) => `${wt.name} ${wt.branch || ""} ${wt.id || ""}`.toLowerCase().includes(q));
    if (!repoMatch && !matchingWts.length) continue;
    const group = repo.group || "根目录";
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group).push({ repo, wts: repoMatch ? wts : matchingWts });
  }

  let body = "";
  for (const [group, items] of grouped.entries()) {
    body += `<div class="repo-group-label">${esc(group)} (${items.length})</div>`;
    for (const { repo, wts } of items) {
      const hasWt = wts.length > 0;
      const collapsed = Boolean(state.collapsedRepos[repo.id]) && !q;
      const on = state.repo === repo.id ? "is-on" : "";
      const wtCountTag = hasWt ? `<span class="badge badge-wt" title="${wts.length} 个 Worktree">${wts.length} WT</span>` : "";
      body += `
        <div class="repo-row ${on}" data-repo-open="${esc(repo.id)}" data-repo-ctx="${esc(repo.id)}" title="${esc(repo.path || repo.id)}">
          <button type="button" class="repo-chevron ${hasWt ? "" : "is-empty"}" data-repo-toggle="${esc(repo.id)}" title="展开/收起 Worktree">${collapsed ? "▸" : "▾"}</button>
          <div class="repo-main-text">
            <div class="repo-line1">
              <span class="repo-name">${esc(repo.name)}</span>
              ${wtCountTag}
            </div>
            <span class="repo-branch">${esc(repo.branch || (repo.detached ? "游离 HEAD" : "无分支"))}</span>
          </div>
          <div class="repo-badges">${repoBadges(repo)}</div>
          <button type="button" class="repo-add-wt" data-wt-add-for="${esc(repo.id)}" title="为 ${esc(repo.name)} 新建 Worktree">${ICONS.plus}</button>
        </div>`;

      if (hasWt && !collapsed) {
        body += `<div class="wt-children">`;
        for (const wt of wts) {
          const wtOn = wt.id && state.repo === wt.id ? "is-on" : "";
          const disabled = wt.inRoot && wt.id ? "" : "is-disabled";
          const openAttr = wt.inRoot && wt.id ? `data-repo-open="${esc(wt.id)}"` : "";
          body += `
            <div class="wt-row ${wtOn} ${disabled}" ${openAttr} data-wt-ctx="${esc(wt.id || "")}" data-wt-path="${esc(wt.path || "")}" data-wt-parent="${esc(repo.id)}" title="${esc(wt.path || "")}">
              <span class="badge badge-wt">WT</span>
              <div class="repo-main-text">
                <span class="repo-name">${esc(wt.name)}</span>
                <span class="repo-branch">${esc(wt.branch || (wt.detached ? "游离 HEAD" : ""))}</span>
              </div>
              <div class="repo-badges">${repoBadges(wt)}</div>
            </div>`;
        }
        body += `</div>`;
      }
    }
  }

  return `
    <section class="side-section repos-section">
      <div class="side-head">
        <span class="side-title">仓库 & Worktree <span class="badge badge-main">${repos.length}</span>${totalWt ? `<span class="badge badge-wt">${totalWt} WT</span>` : ""}</span>
        <button type="button" class="btn btn-ghost btn-xs" data-act="fetch-all" title="并行获取全部主仓库的远程更新" ${dis()}>全部获取</button>
      </div>
      <div class="side-filter">
        <input id="repo-filter" class="input input-sm" placeholder="过滤仓库或 Worktree…" value="${esc(state.repoFilter)}" />
      </div>
      <div class="side-scroll repo-scroll">
        ${body || `<p class="empty">${q ? "没有匹配的仓库" : "目录下还没有 Git 仓库"}</p>`}
      </div>
    </section>`;
}

function renderBranchTree() {
  const tree = state.ws?.branchTree;
  const wtBranches = otherWorktreeBranches();
  const groups = (tree?.groups || [])
    .filter((g) => g.id !== "head" || state.ws?.detached)
    .map((group) => renderBranchGroup(group, wtBranches))
    .join("");
  const stashes = state.ws?.stashes || [];
  const stashRows = stashes.length
    ? stashes
        .map(
          (stash) =>
            `<button type="button" class="tree-leaf ${state.stashId === stash.id ? "is-on" : ""}" data-stash="${esc(stash.id)}" title="${esc(stash.message || "")}">
              <span class="leaf-name">${esc(stash.selector || stash.id.slice(0, 7))} · ${esc(stash.message || "（无说明）")}</span>
            </button>`
        )
        .join("")
    : `<p class="empty" style="margin:6px 0">没有贮藏</p>`;

  return `
    <section class="side-section branches-section">
      <div class="side-head">
        <span class="side-title">分支 & 贮藏</span>
        <button type="button" class="btn btn-ghost btn-xs" data-act="stash-push" title="将当前未提交改动存入贮藏" ${state.busy || !state.ws?.dirty ? "disabled" : ""}>+ 贮藏</button>
      </div>
      <div class="side-filter">
        <input id="branch-filter" class="input input-sm" placeholder="过滤分支…" value="${esc(state.branchFilter)}" />
      </div>
      <div class="side-scroll branch-scroll">
        ${tree ? groups || `<p class="empty">没有匹配的分支</p>` : `<p class="empty">请先选择仓库</p>`}
        <div class="tree-group">
          <div class="tree-group-head"><span>贮藏 (${stashes.length})</span></div>
          ${stashRows}
        </div>
      </div>
    </section>`;
}

function renderBranchGroup(group, wtBranches) {
  const nodes = filterNodes(group.nodes, state.branchFilter, false);
  if (state.branchFilter.trim() && !nodes.length) return "";
  return `<div class="tree-group"><div class="tree-group-head"><span>${esc(group.label)}</span></div>${renderBranchNodes(nodes, 0, wtBranches)}</div>`;
}

function renderBranchNodes(nodes, depth, wtBranches) {
  return (nodes || [])
    .map((node) => {
      if (node.type === "folder") {
        return `<div class="tree-folder" style="--depth:${depth}">▸ ${esc(node.name)}</div>${renderBranchNodes(node.children, depth + 1, wtBranches)}`;
      }
      const on = node.checkout && state.selectedBranch === node.checkout ? "is-on" : "";
      const wtOwner = !node.remote && node.checkout ? wtBranches.get(node.checkout) : "";
      const wtBadge = wtOwner ? `<span class="badge badge-wt" title="已在 Worktree「${esc(wtOwner)}」中检出">WT</span>` : "";
      const track = formatTrack(node);
      return `<button type="button" class="tree-leaf ${on} ${node.current ? "is-current" : ""} ${node.remote ? "is-remote" : "is-local"}" style="--depth:${depth}" data-leaf="${esc(node.checkout || "")}" title="${esc(node.checkout || node.name)}${wtOwner ? `（已在 WT ${wtOwner} 检出）` : ""}" ${node.detached ? "disabled" : ""}>
        <span class="leaf-name">${esc(node.name)}</span>
        <span class="leaf-meta">${wtBadge}${track}</span>
      </button>`;
    })
    .join("");
}

function filterNodes(nodes, query, parentMatched) {
  const text = String(query || "").trim().toLowerCase();
  if (!text) return nodes || [];
  const out = [];
  for (const node of nodes || []) {
    if (node.type === "folder") {
      const self = node.name.toLowerCase().includes(text) || parentMatched;
      const children = filterNodes(node.children, query, self);
      if (self || children.length) out.push({ ...node, children: self ? node.children || [] : children });
    } else {
      const hay = `${node.name || ""} ${node.checkout || ""}`.toLowerCase();
      if (parentMatched || hay.includes(text)) out.push(node);
    }
  }
  return out;
}

function formatTrack(node) {
  if (!node || node.remote || node.ahead == null || node.behind == null) return "";
  const parts = [];
  if (node.ahead) parts.push(`<span style="color:var(--green)">↑${node.ahead}</span>`);
  if (node.behind) parts.push(`<span style="color:var(--red)">↓${node.behind}</span>`);
  return parts.join(" ");
}

function findLeaf(tree, checkout) {
  if (!tree || !checkout) return null;
  for (const group of tree.groups || []) {
    const found = walk(group.nodes);
    if (found) return found;
  }
  return null;
  function walk(nodes) {
    for (const node of nodes || []) {
      if (node.type !== "folder" && node.checkout === checkout) return node;
      const child = walk(node.children);
      if (child) return child;
    }
    return null;
  }
}

function graphBranchNames() {
  const names = [];
  const seen = new Set();
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (node.children) walk(node.children);
      if (!node.checkout || node.detached || seen.has(node.checkout)) continue;
      seen.add(node.checkout);
      names.push(node.checkout);
    }
  };
  for (const group of state.ws?.branchTree?.groups || []) walk(group.nodes);
  return names;
}

function shortWhen(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function renderTargetBranchOptions(excludeBranch, preferredBranch) {
  const all = (state.ws?.branches || []).filter((b) => b.name !== excludeBranch);
  const wtBranches = otherWorktreeBranches();
  const locals = all.filter((b) => !b.remote);
  const remotes = all.filter((b) => b.remote);
  const picked =
    preferredBranch && all.some((b) => b.name === preferredBranch)
      ? preferredBranch
      : locals[0]?.name || remotes[0]?.name || "";
  const parts = [];
  if (locals.length) {
    const opts = locals
      .map((b) => {
        const suffix = wtBranches.has(b.name) ? "（WT）" : "";
        return `<option value="${esc(b.name)}" ${b.name === picked ? "selected" : ""}>${esc(b.name)}${suffix}</option>`;
      })
      .join("");
    parts.push(`<optgroup label="本地分支 (${locals.length})">${opts}</optgroup>`);
  }
  if (remotes.length) {
    const byRemote = new Map();
    for (const b of remotes) {
      const slash = b.name.indexOf("/");
      const remoteName = slash > 0 ? b.name.slice(0, slash) : "远程";
      if (!byRemote.has(remoteName)) byRemote.set(remoteName, []);
      byRemote.get(remoteName).push(b);
    }
    const remoteKeys = [...byRemote.keys()].sort((a, b) => (a === "origin" ? -1 : b === "origin" ? 1 : a.localeCompare(b)));
    for (const remoteName of remoteKeys) {
      const list = byRemote.get(remoteName);
      const opts = list
        .map((b) => `<option value="${esc(b.name)}" ${b.name === picked ? "selected" : ""}>${esc(b.name)}</option>`)
        .join("");
      parts.push(`<optgroup label="远程分支 · ${esc(remoteName)} (${list.length})">${opts}</optgroup>`);
    }
  }
  return { html: parts.join(""), count: all.length };
}

function renderGraphBranchOptions(wtBranches) {
  const allBranches = state.ws?.branches || [];
  const locals = allBranches.filter((b) => !b.remote);
  const remotes = allBranches.filter((b) => b.remote);
  const parts = [
    `<option value="" ${!state.graphRef ? "selected" : ""}>全部分支（本地 + 远程）</option>`,
    `<option value=":local" ${state.graphRef === ":local" ? "selected" : ""}>仅本地分支 (${locals.length})</option>`,
    `<option value=":remote" ${state.graphRef === ":remote" ? "selected" : ""}>仅远程分支 (${remotes.length})</option>`,
  ];
  if (locals.length) {
    const opts = locals
      .map((b) => {
        const suffix = [b.current ? "当前" : "", wtBranches.has(b.name) ? "WT" : ""].filter(Boolean).join(" · ");
        return `<option value="${esc(b.name)}" ${b.name === state.graphRef ? "selected" : ""}>${esc(b.name)}${suffix ? `（${suffix}）` : ""}</option>`;
      })
      .join("");
    parts.push(`<optgroup label="本地分支 (${locals.length})">${opts}</optgroup>`);
  }
  if (remotes.length) {
    const byRemote = new Map();
    for (const b of remotes) {
      const slash = b.name.indexOf("/");
      const remoteName = slash > 0 ? b.name.slice(0, slash) : "远程";
      if (!byRemote.has(remoteName)) byRemote.set(remoteName, []);
      byRemote.get(remoteName).push(b);
    }
    const remoteKeys = [...byRemote.keys()].sort((a, b) => (a === "origin" ? -1 : b === "origin" ? 1 : a.localeCompare(b)));
    for (const remoteName of remoteKeys) {
      const list = byRemote.get(remoteName);
      const opts = list
        .map((b) => `<option value="${esc(b.name)}" ${b.name === state.graphRef ? "selected" : ""}>${esc(b.name)}</option>`)
        .join("");
      parts.push(`<optgroup label="远程分支 · ${esc(remoteName)} (${list.length})">${opts}</optgroup>`);
    }
  }
  return parts.join("");
}

function renderGraphPanel() {
  const commits = state.log?.commits || [];
  const rows = state.log?.graph || [];
  const curBranch = state.ws?.detached ? "" : state.ws?.branch || "";
  const wtBranches = otherWorktreeBranches();

  const branchOptions = renderGraphBranchOptions(wtBranches);
  const maxOptions = [50, 80, 120, 200, 500]
    .map((n) => `<option value="${n}" ${Number(state.logMax) === n ? "selected" : ""}>最近 ${n} 笔</option>`)
    .join("");
  const focusChip =
    !state.graphRef && state.selectedBranch
      ? `<span class="subbar-focus" title="已在全部分支中定位：${esc(state.selectedBranch)}">
          <span class="subbar-focus-name">定位：${esc(state.selectedBranch)}</span>
          <button type="button" class="subbar-focus-btn" data-filter-branch="${esc(state.selectedBranch)}" title="只看此分支的提交树">仅看此分支</button>
          <button type="button" class="subbar-focus-btn" data-clear-focus title="清除定位高亮">×</button>
        </span>`
      : "";

  const subbar = `
    <div class="subbar">
      <span class="subbar-title">提交树</span>
      <button type="button" class="btn btn-xs ${state.graphRef ? "" : "btn-primary"}" data-graph-all ${dis()}>全部</button>
      <select id="graph-ref" class="select" ${dis()}>${branchOptions}</select>
      <select id="graph-max" class="select" style="min-width:88px" ${dis()}>${maxOptions}</select>
      ${focusChip}
      <span class="subbar-spacer"></span>
      <button type="button" class="btn btn-xs" data-act="squash" title="将当前分支最新连续几笔提交合并压缩为一个" ${state.busy || state.ws?.detached ? "disabled" : ""}>合成提交</button>
      <button type="button" class="btn btn-xs" data-act="merge-quick" title="将其他分支合并到当前分支" ${state.busy || state.ws?.detached ? "disabled" : ""}>合并…</button>
      <button type="button" class="btn btn-xs" data-act="rebase-quick" title="将当前分支变基到另一条分支之后" ${state.busy || state.ws?.detached ? "disabled" : ""}>变基…</button>
    </div>
    <div class="graph-colhead">
      <span class="col-msg">提交图 / 提交说明与引用</span>
      <span class="col-sha">SHA</span>
      <span class="col-author">作者</span>
      <span class="col-date">时间</span>
    </div>`;

  if (!commits.length) {
    return `<section class="graph-panel">${subbar}<div class="graph-scroll"><p class="empty">还没有提交记录</p></div></section>`;
  }

  const focusRef =
    state.graphRef && state.graphRef !== ":local" && state.graphRef !== ":remote"
      ? state.graphRef
      : state.selectedBranch;
  const focusColors = new Set();
  if (focusRef) {
    commits.forEach((commit, index) => {
      const hit = (commit.refs || []).some((ref) => ref && ref.name === focusRef && ref.kind !== "tag");
      if (hit && rows[index]) focusColors.add(rows[index].color || 0);
    });
  }
  const band = (color) => focusColors.has(color || 0);
  const rowHeight = 29;
  const colWidth = 14;
  const pad = 10;

  // Per-row active lane count so deep historical merges never push top rows far right
  const rawRowLanes = rows.map((row, index) => {
    let maxCol = row.lane || 0;
    for (const link of row.links || []) {
      if ((link.from || 0) > maxCol) maxCol = link.from || 0;
      if ((link.to || 0) > maxCol) maxCol = link.to || 0;
    }
    const prev = index > 0 ? rows[index - 1] : null;
    if (prev) {
      for (const link of prev.links || []) {
        if ((link.to || 0) > maxCol) maxCol = link.to || 0;
      }
    }
    return maxCol + 1;
  });
  const rowIndents = rawRowLanes.map((_, index) => {
    let smooth = rawRowLanes[index] || 1;
    if (index > 0) smooth = Math.max(smooth, rawRowLanes[index - 1]);
    if (index + 1 < rawRowLanes.length) smooth = Math.max(smooth, rawRowLanes[index + 1]);
    return pad + smooth * colWidth + 10;
  });
  const lanes = rawRowLanes.reduce((m, n) => Math.max(m, n), 1);
  const width = pad * 2 + lanes * colWidth;
  const height = commits.length * rowHeight;
  const x = (col) => pad + col * colWidth + colWidth / 2;
  const y = (index) => index * rowHeight + rowHeight / 2;

  const selectedIdx = commits.findIndex((c) => c.sha === state.sha);
  let marks = "";
  rows.forEach((row, index) => {
    const color = LANE_COLORS[(row.color || 0) % LANE_COLORS.length];
    const isSel = index === selectedIdx;
    for (const link of row.links || []) {
      const stroke = LANE_COLORS[(link.color || 0) % LANE_COLORS.length];
      const sw = band(link.color) ? 3.2 : link.kind === "bottom" ? 1.6 : 2;
      const x1 = x(link.from || 0);
      const y1 = y(index);
      if (link.kind === "bottom") {
        marks += `<line x1="${x1}" y1="${y1}" x2="${x1}" y2="${y1 + rowHeight / 2 - 2}" stroke="${stroke}" stroke-width="${sw}" />`;
        continue;
      }
      const x2 = x(link.to || 0);
      const y2 = y(index + 1);
      if (link.from === link.to) {
        marks += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" />`;
      } else {
        const mid = (y1 + y2) / 2;
        marks += `<path d="M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" />`;
      }
    }
    const cx = x(row.lane || 0);
    const cy = y(index);
    if (isSel) {
      const guideEnd = Math.max(cx + 8, (rowIndents[index] || width) - 6);
      if (guideEnd > cx + 10) {
        marks += `<line x1="${cx + 8}" y1="${cy}" x2="${guideEnd}" y2="${cy}" stroke="rgba(121, 192, 255, 0.55)" stroke-width="1.2" stroke-dasharray="3 3" />`;
      }
      marks += `<circle cx="${cx}" cy="${cy}" r="8" fill="rgba(88, 166, 255, 0.34)" />`;
      marks += `<circle cx="${cx}" cy="${cy}" r="4.8" fill="${color}" stroke="#ffffff" stroke-width="2" />`;
    } else {
      marks += `<circle cx="${cx}" cy="${cy}" r="3.5" fill="#0d1117" stroke="${color}" stroke-width="${band(row.color) ? 2.8 : 2}" />`;
    }
  });

  const selBand =
    selectedIdx >= 0
      ? `<div class="graph-sel-band" style="top:${selectedIdx * rowHeight}px;height:${rowHeight}px"></div>`
      : "";

  const lines = commits
    .map((commit, index) => {
      const tags = (commit.refs || [])
        .map((ref) => {
          const kind = ref && ref.kind ? ref.kind : "local";
          const label = ref && ref.name ? ref.name : ref;
          const isHead = kind === "local" && label === curBranch;
          const cls = isHead ? "ref-head" : `ref-${kind}`;
          const on = focusRef && label === focusRef ? " is-on" : "";
          const click = kind === "local" || kind === "remote" ? ` data-graph-ref="${esc(label)}"` : "";
          const wtTag = kind === "local" && wtBranches.has(label) ? ` · WT` : "";
          return `<span class="ref-pill ${cls}${on}"${click}>${isHead ? "● " : ""}${esc(label)}${wtTag}</span>`;
        })
        .join("");
      const when = shortWhen(commit.date);
      const indent = rowIndents[index] || pad + colWidth + 10;
      return `<button type="button" class="graph-line ${state.sha === commit.sha ? "is-on" : ""}" data-sha="${esc(commit.sha)}" style="height:${rowHeight}px;padding-left:${indent}px" title="${esc(commit.message || "")}">
        <span class="graph-subject-wrap">${tags}<span class="graph-subject">${esc(commit.message || "（没有说明）")}</span></span>
        <span class="graph-sha">${esc(commit.shortSha)}</span>
        <span class="graph-author">${esc(commit.author)}</span>
        <span class="graph-when">${esc(when)}</span>
      </button>`;
    })
    .join("");

  const note = state.log?.truncated ? `<p class="empty" style="margin:6px 0">已显示最近 ${commits.length} 笔，可在上方调高上限</p>` : "";
  return `
    <section class="graph-panel">
      ${subbar}
      <div class="graph-scroll">
        <div class="graph-body" style="height:${height}px">
          ${selBand}
          <svg class="graph-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${marks}</svg>
          <div class="graph-rows">${lines}</div>
        </div>
        ${note}
      </div>
    </section>`;
}

function renderHistoryDetail() {
  const stashView = state.preferStash && state.stashId;
  let leftHead = "";
  let files = [];

  if (stashView) {
    if (state.stashError) {
      leftHead = `<div class="commit-card"><div class="commit-card-title">${esc(state.stashError)}</div></div>`;
    } else if (!state.stashDiff) {
      leftHead = `<div class="commit-card"><div class="commit-card-title">正在读取贮藏…</div></div>`;
    } else {
      files = state.stashDiff.files || [];
      leftHead = `<div class="commit-card"><div class="commit-card-title">贮藏：${esc(state.stashDiff.message || state.stashId)}</div><div class="commit-card-meta"><span>${files.length} 个文件</span></div></div>`;
    }
  } else {
    const commit = (state.log?.commits || []).find((c) => c.sha === state.sha);
    files = state.diff?.files || [];
    if (commit) {
      const locals = (state.ws?.branches || []).filter((b) => !b.remote);
      const options = locals
        .map((b) => `<option value="${esc(b.name)}" ${b.name === state.target ? "selected" : ""}>${esc(b.name)}${b.current ? "（当前）" : ""}</option>`)
        .join("");
      leftHead = `
        <div class="commit-card">
          <div class="commit-card-title">${esc(commit.message || "（没有说明）")}</div>
          <div class="commit-card-meta">
            <span>${esc(commit.shortSha)}</span>
            <span>${esc(commit.author)}</span>
            <span>${esc(shortWhen(commit.date))}</span>
            <span>${files.length} 个文件</span>
          </div>
        </div>
        <div class="pick-bar">
          <label>拣选到</label>
          <select id="target" class="select">${options}</select>
          <button type="button" class="btn btn-xs" data-act="pick-all" ${dis()}>整次拣选</button>
          <button type="button" class="btn btn-xs btn-primary" data-act="pick-part" ${dis()}>拣选勾选片段</button>
        </div>`;
    } else {
      leftHead = `<div class="commit-card"><div class="commit-card-title">点击上方提交查看改动</div></div>`;
    }
  }

  const fileRows = files.length
    ? files
        .map((file) => {
          const bits = pathBits(file.path);
          return `<button type="button" class="file-row ${state.logFile === file.path ? "is-on" : ""}" data-log-file="${esc(file.path)}" title="${esc(file.path)}">
            <span class="file-row-name">${esc(bits.name)}${bits.parent ? `<span class="file-row-dir">${esc(bits.parent)}</span>` : ""}</span>
            <span class="file-row-hint">${esc((file.hints || []).join(" · "))}</span>
          </button>`;
        })
        .join("")
    : `<p class="empty">${state.sha && !state.diff && !stashView ? "正在读取文件列表…" : "没有文件差异"}</p>`;

  const selected = files.find((f) => f.path === state.logFile);
  let diffHtml = `<p class="empty">选择左侧文件查看代码差异</p>`;
  if (selected) {
    if (!stashView && state.sha && !selected.binary && !(selected.hunks || []).length && state.diff?.file !== selected.path) {
      diffHtml = `<p class="empty">正在读取差异…</p>`;
    } else {
      diffHtml = renderUnifiedFile(selected, !stashView);
    }
  }

  return `
    <section class="detail-split">
      <div class="detail-files">
        ${leftHead}
        <div class="file-list">${fileRows}</div>
      </div>
      <div class="detail-diff">
        <div class="diff-scroll">${diffHtml}</div>
      </div>
    </section>`;
}

function renderUnifiedFile(file, allowPick) {
  const head = `<div class="file-head"><b>${esc(file.path)}</b><small>${esc((file.hints || []).join(" · "))}</small></div>`;
  if (file.binary) {
    const key = pickKey(file.path, -1);
    const box = allowPick ? `<input type="checkbox" data-hunk="${esc(key)}" ${state.picks[key] ? "checked" : ""} />` : "";
    return `${head}<section class="hunk"><div class="hunk-head">${box}<span>二进制文件</span></div></section>`;
  }
  const hunks = (file.hunks || [])
    .map((hunk) => {
      const key = pickKey(file.path, hunk.index);
      const box = allowPick ? `<input type="checkbox" data-hunk="${esc(key)}" data-hint="${esc(hunk.hint || "")}" ${state.picks[key] ? "checked" : ""} />` : "";
      const lines = (hunk.lines || [])
        .map((line) => `<div class="${esc(line.kind)}">${esc(`${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`)}</div>`)
        .join("");
      return `<section class="hunk"><div class="hunk-head">${box}<span>${esc(hunk.header)} · ${esc(hunk.hint || "")}</span></div><pre class="diff-pre">${lines}</pre></section>`;
    })
    .join("");
  return head + (hunks || `<p class="empty">无文本差异</p>`);
}

function renderSideDiff(file, allowHunk) {
  const side = file.side || { binary: file.binary, rows: [] };
  const head = `<div class="file-head"><b>${esc(file.path)}</b><small>${esc((file.hints || []).join(" · "))}</small></div>`;
  if (side.binary || file.binary) return `${head}<p class="empty">二进制文件，不支持文本对比</p>`;
  const rows = (side.rows || [])
    .map((row) => {
      if (row.kind === "hunk") {
        const restore = allowHunk
          ? `<button type="button" class="btn btn-xs" data-hunk-restore="${esc(file.path)}" data-index="${row.index}" data-hint="${esc(row.header || row.hint || "")}">回滚这段</button>`
          : "";
        return `<div class="sbs-hunk"><span>${esc(row.header || "")} · ${esc(row.hint || "")}</span>${restore}</div>`;
      }
      const leftClass = row.kind === "del" || row.kind === "replace" ? "del" : "";
      const rightClass = row.kind === "add" || row.kind === "replace" ? "add" : "";
      return `<div class="sbs-row"><div class="sbs-cell ${leftClass}">${esc(row.left == null ? "" : row.left)}</div><div class="sbs-cell ${rightClass}">${esc(row.right == null ? "" : row.right)}</div></div>`;
    })
    .join("");
  return `${head}<div class="sbs"><div class="sbs-row sbs-head"><div>${esc(side.leftNote || "HEAD")}</div><div>${esc(side.rightNote || "工作区")}</div></div>${rows}</div>`;
}

function assembleConflictContent(data, choices) {
  if (!data || !Array.isArray(data.blocks)) return data?.content || "";
  const eol = data.eol || "\n";
  const lines = [];
  for (const block of data.blocks) {
    if (block.kind === "common") {
      lines.push(...block.lines);
      continue;
    }
    const choice = choices[block.id];
    if (choice === "ours") {
      lines.push(...block.ours);
    } else if (choice === "theirs") {
      lines.push(...block.theirs);
    } else if (choice === "both") {
      lines.push(...block.ours, ...block.theirs);
    } else if (choice === "both-rev") {
      lines.push(...block.theirs, ...block.ours);
    } else {
      lines.push(`<<<<<<< ${block.oursHead || "HEAD"}`);
      lines.push(...block.ours);
      lines.push("=======");
      lines.push(...block.theirs);
      lines.push(`>>>>>>> ${block.theirsHead || "MERGE_HEAD"}`);
    }
  }
  return lines.join(eol);
}

function conflictKindLabel(data) {
  if (!data) return "冲突";
  if (data.binary) return "二进制冲突";
  const map = {
    UU: "双方修改冲突",
    AA: "双方新增冲突",
    DD: "双方删除冲突",
    DU: "当前已删 / 合入修改",
    UD: "当前修改 / 合入已删",
    AU: "当前新增冲突",
    UA: "合入新增冲突",
  };
  return map[data.code] || `冲突 (${data.code || "U"})`;
}

function renderConflictResolver(data) {
  if (!data) return `<p class="empty">正在读取冲突详情…</p>`;
  const kindLabel = conflictKindLabel(data);
  const conflictBlocks = (data.blocks || []).filter((b) => b.kind === "conflict");
  const totalBlocks = conflictBlocks.length;
  const chosenBlocks = conflictBlocks.filter((b) => Boolean(state.conflictChoices[b.id])).length;
  const allChosen = totalBlocks > 0 && chosenBlocks === totalBlocks;
  const canVisual = !data.binary && data.exists && data.hasMarkers && !data.oursDeleted && !data.theirsDeleted;

  if (!canVisual && !state.conflictEditMode) {
    const desc = data.binary
      ? "这是二进制文件冲突，无法逐行合并，请直接选择要保留的版本。"
      : data.oursDeleted && data.theirsDeleted
        ? "当前分支和合入分支都删除了这个文件。"
        : data.oursDeleted
          ? "当前分支删除了此文件，而合入分支修改了此文件。"
          : data.theirsDeleted
            ? "当前分支修改了此文件，而合入分支删除了此文件。"
            : "此文件没有检测到标准冲突标记，可直接选择保留哪一侧或手动编辑后标记已解决。";
    const oursBtn = data.oursDeleted
      ? `<button type="button" class="btn btn-danger" data-conflict-quick="ours" ${dis()}>按当前分支删除</button>`
      : `<button type="button" class="btn btn-primary" data-conflict-quick="ours" ${dis()}>保留当前分支版本 (Ours)</button>`;
    const theirsBtn = data.theirsDeleted
      ? `<button type="button" class="btn btn-danger" data-conflict-quick="theirs" ${dis()}>按合入分支删除</button>`
      : `<button type="button" class="btn" data-conflict-quick="theirs" ${dis()}>采用合入分支版本 (Theirs)</button>`;
    const delBtn =
      !data.oursDeleted && !data.theirsDeleted
        ? `<button type="button" class="btn btn-ghost" data-conflict-quick="delete" ${dis()}>删除此文件</button>`
        : "";
    const editBtn =
      !data.binary && data.exists
        ? `<button type="button" class="btn btn-ghost" data-conflict-edit-toggle ${dis()}>手动编辑文本</button>`
        : "";
    return `
      <div class="conflict-head">
        <div class="conflict-head-left">
          <b>${esc(data.path)}</b>
          <span class="badge badge-conflict">${esc(kindLabel)}</span>
        </div>
      </div>
      <div class="conflict-card-box">
        <p>${esc(desc)}</p>
        <div class="conflict-quick-actions">${oursBtn}${theirsBtn}${delBtn}${editBtn}</div>
      </div>`;
  }

  const headActions = state.conflictEditMode
    ? `<button type="button" class="btn btn-xs" data-conflict-edit-toggle ${dis()}>切回逐块选择</button>
       <button type="button" class="btn btn-primary btn-xs" data-conflict-save ${dis()}>保存并标记已解决</button>`
    : `<button type="button" class="btn btn-xs" data-conflict-quick="ours" title="直接采用当前分支完整文件并标记已解决" ${dis()}>直接用当前</button>
       <button type="button" class="btn btn-xs" data-conflict-quick="theirs" title="直接采用合入分支完整文件并标记已解决" ${dis()}>直接用合入</button>
       <button type="button" class="btn btn-xs" data-conflict-all-both title="所有冲突块均选中「保留两边」" ${dis()}>全保留两边</button>
       <button type="button" class="btn btn-xs" data-conflict-edit-toggle ${dis()}>手动编辑</button>
       <button type="button" class="btn btn-primary btn-xs" data-conflict-save ${state.busy || !allChosen ? "disabled" : ""} title="${allChosen ? "写入合并结果并暂存" : "请先为每一处冲突选择方案"}">保存并标记已解决 (${chosenBlocks}/${totalBlocks})</button>`;

  let bodyHtml = "";
  if (state.conflictEditMode) {
    const hasLeftover = /^(<<<<<<< |=======$|>>>>>>> )/m.test(String(state.conflictDraft || "").replace(/\r\n/g, "\n"));
    const warn = hasLeftover
      ? `<div class="hint-banner is-warn">检测到文件中仍有未清理的冲突标记（&lt;&lt;&lt;&lt;&lt;&lt;&lt; / ======= / &gt;&gt;&gt;&gt;&gt;&gt;&gt;），清理后即可保存标记已解决。</div>`
      : `<div class="hint-banner">未检测到冲突标记，点击上方「保存并标记已解决」即可写入并暂存。</div>`;
    bodyHtml = `${warn}<textarea id="conflict-editor" class="conflict-editor" spellcheck="false">${esc(state.conflictDraft)}</textarea>`;
  } else {
    const choiceLabels = {
      ours: "已选：当前分支",
      theirs: "已选：合入分支",
      both: "已选：当前 + 合入",
      "both-rev": "已选：合入 + 当前",
    };
    bodyHtml = (data.blocks || [])
      .map((block) => {
        if (block.kind === "common") {
          const ls = block.lines || [];
          if (!ls.length || (ls.length === 1 && ls[0] === "")) return "";
          const shown =
            ls.length > 8
              ? `${ls.slice(0, 3).map(esc).join("\n")}\n<span class="conflict-fold">…… 省略 ${ls.length - 6} 行未冲突上下文 ……</span>\n${ls.slice(-3).map(esc).join("\n")}`
              : ls.map(esc).join("\n");
          return `<pre class="conflict-common">${shown}</pre>`;
        }
        const ch = state.conflictChoices[block.id] || "";
        const oursOn = ch === "ours" || ch === "both" || ch === "both-rev";
        const theirsOn = ch === "theirs" || ch === "both" || ch === "both-rev";
        const btn = (val, text) =>
          `<button type="button" class="btn btn-xs ${ch === val ? "btn-primary" : ""}" data-conflict-pick="${block.id}" data-pick-val="${val}">${text}</button>`;
        return `
          <section class="conflict-block ${ch ? "is-picked" : ""}">
            <div class="conflict-block-head">
              <span class="conflict-block-title">冲突 #${block.id + 1}</span>
              <span class="conflict-block-status ${ch ? "is-done" : ""}">${ch ? choiceLabels[ch] : "待选择"}</span>
              <div class="conflict-block-btns">
                ${btn("ours", "采用当前")}
                ${btn("theirs", "采用合入")}
                ${btn("both", "当前 + 合入")}
                ${btn("both-rev", "合入 + 当前")}
              </div>
            </div>
            <div class="conflict-sides">
              <div class="conflict-side is-ours ${oursOn ? "is-chosen" : ""}">
                <div class="conflict-side-head">当前分支 (${esc(block.oursHead || "HEAD")})</div>
                <pre>${esc(block.ours.length ? block.ours.join("\n") : "（空）")}</pre>
              </div>
              <div class="conflict-side is-theirs ${theirsOn ? "is-chosen" : ""}">
                <div class="conflict-side-head">合入分支 (${esc(block.theirsHead || "MERGE_HEAD")})</div>
                <pre>${esc(block.theirs.length ? block.theirs.join("\n") : "（空）")}</pre>
              </div>
            </div>
          </section>`;
      })
      .join("");
  }

  return `
    <div class="conflict-head">
      <div class="conflict-head-left">
        <b>${esc(data.path)}</b>
        <span class="badge badge-conflict">${esc(kindLabel)}</span>
      </div>
      <div class="conflict-head-actions">${headActions}</div>
    </div>
    ${bodyHtml}`;
}

function renderChangesView() {
  const changes = state.ws?.changes || [];
  const conflicts = changes.filter(isConflict);
  const staged = changes.filter(isStaged);
  const unstaged = changes.filter((c) => isUnstaged(c) && !isConflict(c));
  const stagedSel = selectedFilesFor("staged");
  const unstagedSel = selectedFilesFor("unstaged");
  const stagedSelSet = new Set(stagedSel);
  const unstagedSelSet = new Set(unstagedSel);

  const renderConflictRows = () =>
    conflicts
      .map((change) => {
        const isPreview = state.file === change.path && state.fileSide === "conflict";
        const bits = pathBits(change.path);
        const code = `${change.index || ""}${change.worktree || ""}`;
        return `<div role="option" aria-selected="${isPreview ? "true" : "false"}" class="file-row change-item is-conflict-row ${isPreview ? "is-on is-selected" : ""}" data-file="${esc(change.path)}" data-side="conflict" title="${esc(change.path)}（点击在右侧解决冲突）">
          <span class="file-row-name">${esc(bits.name)}${bits.parent ? `<span class="file-row-dir">${esc(bits.parent)}</span>` : ""}</span>
          <span class="status-code st-U" title="合并冲突 (${esc(code)})">${esc(code.trim() || "U")}</span>
        </div>`;
      })
      .join("");

  const renderRows = (list, side, selSet) =>
    list.length
      ? list
          .map((change) => {
            const isPreview = state.file === change.path && state.fileSide === side;
            const isSel = selSet.has(change.path);
            const cls = [isSel ? "is-selected" : "", isPreview ? "is-on" : ""].filter(Boolean).join(" ");
            const bits = pathBits(change.path);
            const quickBtn =
              side === "staged"
                ? `<button type="button" class="row-quick-act" data-quick-stage="${esc(change.path)}" data-quick-side="staged" title="取消暂存此文件" ${dis()}>−</button>`
                : `<button type="button" class="row-quick-act" data-quick-stage="${esc(change.path)}" data-quick-side="unstaged" title="暂存此文件" ${dis()}>+</button>`;
            return `<div role="option" aria-selected="${isSel ? "true" : "false"}" class="file-row change-item ${cls}" data-file="${esc(change.path)}" data-side="${side}" title="${esc(change.path)}（单击查看 · Ctrl/Shift 多选 · 双击${side === "staged" ? "取消暂存" : "暂存"}）">
              <span class="file-row-name">${esc(bits.name)}${bits.parent ? `<span class="file-row-dir">${esc(bits.parent)}</span>` : ""}</span>
              <span class="status-code ${statusClass(change, side)}" title="${esc(statusTitle(change, side))}">${esc(statusCode(change, side))}</span>
              ${quickBtn}
            </div>`;
          })
          .join("")
      : `<p class="empty" style="margin:8px 0">无文件</p>`;

  let diffHtml = `<p class="empty">${changes.length ? "点击左侧文件查看差异" : "工作区干净，没有未提交改动"}</p>`;
  if (state.file) {
    const cur = changes.find((c) => c.path === state.file);
    if (isConflict(cur) || state.fileSide === "conflict") {
      diffHtml = renderConflictResolver(state.conflictData);
    } else if (!state.diff) {
      diffHtml = `<p class="empty">正在读取差异…</p>`;
    } else {
      const hints = state.diff.hints || [];
      const banner = hints.length ? `<div class="hint-banner ${hintTone(hints) === "warn" ? "is-warn" : ""}">${esc(hints.join("\n"))}</div>` : "";
      const file = (state.diff.files || []).find((f) => f.path === state.file) || (state.diff.files || [])[0];
      const allowHunk = state.fileSide !== "staged" && !isConflict(cur);
      diffHtml = banner + (file ? renderSideDiff(file, allowHunk) : `<p class="empty">没有差异</p>`);
    }
  }

  const merging = Boolean(state.ws?.merging);
  const mergeBanner = merging
    ? `<div class="merge-banner ${conflicts.length ? "is-warn" : "is-ready"}">
        <div class="merge-banner-text">
          ${
            conflicts.length
              ? `<b>合并冲突待解决</b>：还有 <b>${conflicts.length}</b> 个冲突文件。在左侧点选冲突文件，右侧逐块选择保留方案并点击「保存并标记已解决」。`
              : `<b>所有合并冲突已解决</b>：可以点击「完成合并提交」结束本次合并。`
          }
        </div>
        <div class="merge-banner-actions">
          ${conflicts.length === 0 ? `<button type="button" class="btn btn-primary btn-xs" data-act="merge-continue" ${dis()}>完成合并提交</button>` : ""}
          <button type="button" class="btn btn-danger btn-xs" data-act="merge-abort" ${dis()}>取消合并</button>
        </div>
      </div>`
    : "";

  const conflictSection = conflicts.length
    ? `<section class="change-section conflict-section">
        <div class="change-section-head is-conflict">
          <span class="change-section-title">冲突待解决 (${conflicts.length})</span>
        </div>
        ${renderConflictRows()}
      </section>`
    : "";

  const count = staged.length;
  const commitBtn = merging
    ? `<button type="button" class="btn btn-primary" data-act="merge-continue" ${state.busy || conflicts.length > 0 ? "disabled" : ""}>${conflicts.length ? `先解决 ${conflicts.length} 个冲突` : "完成合并提交"}</button>`
    : `<button type="button" class="btn btn-primary" data-act="commit" ${state.busy || !count ? "disabled" : ""}>提交 (${count})</button>`;
  const commitHint = merging
    ? conflicts.length
      ? `还剩 ${conflicts.length} 个冲突未解决`
      : "所有冲突已解决，确认说明后即可完成合并"
    : count
      ? `将提交 ${count} 个已暂存文件`
      : "支持 Ctrl / Shift 多选 · 双击快速暂存";

  return `
    <div class="changes-shell">
      ${mergeBanner}
      <div class="changes-layout">
        <div class="changes-left">
          <div class="changes-scroll">
            ${conflictSection}
            <section class="change-section">
              <div class="change-section-head">
                <span class="change-section-title">已暂存 (${staged.length})${stagedSel.length ? `<span class="sel-count">已选 ${stagedSel.length}</span>` : ""}</span>
                <div style="display:flex;gap:4px">
                  ${stagedSel.length ? `<button type="button" class="btn btn-primary btn-xs" data-act="unstage-selected" ${dis()}>取消暂存 (${stagedSel.length})</button>` : ""}
                  <button type="button" class="btn btn-ghost btn-xs" data-act="unstage-all" ${state.busy || !staged.length ? "disabled" : ""}>全部取消</button>
                </div>
              </div>
              ${renderRows(staged, "staged", stagedSelSet)}
            </section>
            <section class="change-section">
              <div class="change-section-head">
                <span class="change-section-title">未暂存 (${unstaged.length})${unstagedSel.length ? `<span class="sel-count">已选 ${unstagedSel.length}</span>` : ""}</span>
                <div style="display:flex;gap:4px">
                  ${unstagedSel.length ? `<button type="button" class="btn btn-primary btn-xs" data-act="stage-selected" ${dis()}>暂存 (${unstagedSel.length})</button><button type="button" class="btn btn-ghost btn-xs" data-act="restore-selected" title="回滚选中的文件" ${dis()}>回滚</button>` : ""}
                  <button type="button" class="btn btn-ghost btn-xs" data-act="stash-push" ${state.busy || !changes.length || merging ? "disabled" : ""}>贮藏</button>
                  <button type="button" class="btn btn-ghost btn-xs" data-act="stage-all" ${state.busy || !unstaged.length ? "disabled" : ""}>全部暂存</button>
                </div>
              </div>
              ${renderRows(unstaged, "unstaged", unstagedSelSet)}
            </section>
          </div>
          <div class="commit-panel">
            <textarea id="message" class="textarea" placeholder="${merging ? "合并提交说明（留空使用默认合并说明）" : "填写提交说明…（Ctrl+Enter 快速提交）"}">${esc(state.message)}</textarea>
            <div class="commit-actions">
              <span class="commit-hint">${esc(commitHint)}</span>
              ${commitBtn}
            </div>
          </div>
        </div>
        <div class="detail-diff">
          <div class="diff-scroll">${diffHtml}</div>
        </div>
      </div>
    </div>`;
}

function renderStatusbar() {
  const repos = state.home?.repos || [];
  const totalWt = repos.reduce((sum, r) => sum + (r.worktrees?.length || 0), 0);
  const left = state.busy
    ? `<span class="spinner"></span><span>${esc(state.busyText || "处理中…")}</span>`
    : `<span class="status-path" title="${esc(state.ws?.repoPath || "")}">${esc(state.ws?.repoPath || state.home?.cloneRoot || "")}</span>`;
  return `
    <footer class="statusbar">
      <div class="statusbar-left">${left}</div>
      <div class="statusbar-right">
        <span>${repos.length} 主仓 · ${totalWt} Worktree</span>
        <span>F5 刷新 · Ctrl+Enter 提交</span>
      </div>
    </footer>`;
}

function render() {
  hideMenu();
  const snap = captureScrolls();
  const home = state.home;
  if (!home) {
    app.innerHTML = `<div class="setup-card"><h2>Local Git</h2><p>正在并行扫描本地 Git 仓库与 Worktree…</p></div>`;
    return;
  }
  if (!home.cloneRoot || !home.ready) {
    app.innerHTML = `<div class="setup-card"><h2>设置仓库根目录</h2><p>选择一个包含 Git 仓库的本地目录（例如 <code>D:\\GitFiles</code>）。</p><p style="color:var(--amber)">${esc(home.warning || "")}</p><button type="button" id="setup" class="btn btn-primary">选择目录</button></div>`;
    app.querySelector("#setup").onclick = openSettings;
    return;
  }

  const mainHtml =
    state.tab === "changes"
      ? renderChangesView()
      : `<div class="history-layout">${renderGraphPanel()}${renderHistoryDetail()}</div>`;

  app.innerHTML = `
    ${renderTopbar()}
    <div class="workspace">
      <aside class="sidebar">
        ${renderRepoTree()}
        ${renderBranchTree()}
      </aside>
      <main class="main">${mainHtml}</main>
    </div>
    ${renderStatusbar()}`;

  bind();
  restoreScrolls(snap);
  if (pendingScrollSha) {
    const targetSha = pendingScrollSha;
    const scroller = app.querySelector(".graph-scroll");
    const row = scroller && scroller.querySelector(`.graph-line[data-sha="${CSS.escape(targetSha)}"]`);
    if (scroller && row) {
      pendingScrollSha = "";
      const targetTop = Math.max(0, row.offsetTop - scroller.clientHeight / 2 + row.offsetHeight / 2);
      scroller.scrollTop = targetTop;
      const bandEl = scroller.querySelector(".graph-sel-band");
      if (bandEl) bandEl.classList.add("is-located");
    }
  }
}

/* Context Menu */
function hideMenu() {
  const menu = document.querySelector("#context-menu");
  if (menu) menu.hidden = true;
}

function ensureMenu() {
  let menu = document.querySelector("#context-menu");
  if (menu) return menu;
  menu = document.createElement("div");
  menu.id = "context-menu";
  menu.hidden = true;
  document.body.appendChild(menu);
  document.addEventListener("click", (event) => {
    if (!menu.hidden && !menu.contains(event.target)) hideMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideMenu();
  });
  window.addEventListener("resize", hideMenu);
  return menu;
}

function showMenu(x, y, items) {
  if (state.busy || !items.length) return;
  const menu = ensureMenu();
  menu.innerHTML = items
    .map((item) => {
      if (item.sep) return `<div class="menu-sep"></div>`;
      return `<button type="button" data-act="${esc(item.act)}" data-name="${esc(item.name || "")}" data-sha="${esc(item.sha || "")}" data-stash="${esc(item.stash || "")}" data-repo="${esc(item.repo || "")}" data-wt-path="${esc(item.wtPath || "")}" class="${item.danger ? "is-danger" : ""}">${esc(item.label)}</button>`;
    })
    .join("");
  menu.hidden = false;
  menu.style.left = "0px";
  menu.style.top = "0px";
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
  bindActs(menu);
}

function branchMenu(leaf) {
  if (!leaf || leaf.detached || !leaf.checkout) return [];
  if (leaf.current && !leaf.remote) {
    if (state.ws?.detached) return [];
    return [
      { label: "仅看此分支提交树", act: "filter-branch", name: leaf.checkout },
      { label: "推送此分支…", act: "push-branch", name: leaf.checkout },
      { sep: true },
      { label: "改名", act: "rename", name: leaf.checkout },
      { label: "合成最近几次提交", act: "squash" },
    ];
  }
  const items = [
    { label: "切换到此分支", act: "checkout", name: leaf.checkout },
    { label: "仅看此分支提交树", act: "filter-branch", name: leaf.checkout },
    { label: "合并到当前分支", act: "merge", name: leaf.checkout },
    { label: "当前分支变基到它后面", act: "replay", name: leaf.checkout },
    { sep: true },
    { label: "从此分支新建 Worktree", act: "wt-add-branch", name: leaf.checkout },
  ];
  if (!leaf.remote) {
    items.push({ sep: true });
    items.push({ label: "推送此分支…", act: "push-branch", name: leaf.checkout });
    items.push({ label: "改名", act: "rename", name: leaf.checkout });
    items.push({ label: "删除本地分支", act: "delete", name: leaf.checkout, danger: true });
  }
  return items;
}

function selectRepo(id) {
  if (!id || id === state.repo || state.busy) return;
  state.repo = id;
  state.sha = "";
  state.file = "";
  state.fileSide = "";
  state.selectedFiles = [];
  state.selectedSide = "";
  state.anchorFile = "";
  state.conflictData = null;
  state.conflictChoices = {};
  state.conflictEditMode = false;
  state.conflictDraft = "";
  state.logFile = "";
  state.picks = {};
  state.selectedBranch = "";
  state.graphRef = "";
  state.stashId = "";
  state.stashDiff = null;
  state.preferStash = false;
  run("repo", async () => null);
}

function bind() {
  const cloneBtn = app.querySelector("#open-clone");
  if (cloneBtn) cloneBtn.onclick = openClone;
  const settingsBtn = app.querySelector("#open-settings");
  if (settingsBtn) settingsBtn.onclick = openSettings;

  const repoFilter = app.querySelector("#repo-filter");
  if (repoFilter) {
    repoFilter.oninput = () => {
      state.repoFilter = repoFilter.value;
      render();
    };
  }

  const branchFilter = app.querySelector("#branch-filter");
  if (branchFilter) {
    branchFilter.oninput = () => {
      state.branchFilter = branchFilter.value;
      render();
    };
  }

  app.querySelectorAll("[data-repo-toggle]").forEach((btn) => {
    btn.onclick = (event) => {
      event.stopPropagation();
      const id = btn.dataset.repoToggle;
      state.collapsedRepos[id] = !state.collapsedRepos[id];
      render();
    };
  });

  app.querySelectorAll("[data-wt-add-for]").forEach((btn) => {
    btn.onclick = (event) => {
      event.stopPropagation();
      openWorktreeAdd(btn.dataset.wtAddFor);
    };
  });

  app.querySelectorAll("[data-repo-open]").forEach((el) => {
    el.onclick = () => selectRepo(el.dataset.repoOpen);
  });

  app.querySelectorAll("[data-repo-ctx]").forEach((el) => {
    el.oncontextmenu = (event) => {
      event.preventDefault();
      const id = el.dataset.repoCtx;
      showMenu(event.clientX, event.clientY, [
        { label: "新建 Worktree", act: "wt-add-for", repo: id },
        { label: "获取此仓库更新", act: "fetch-repo", repo: id },
        { label: "在资源管理器中打开", act: "open-folder-repo", repo: id },
        { sep: true },
        { label: "清理失效 Worktree", act: "wt-prune-for", repo: id },
      ]);
    };
  });

  app.querySelectorAll("[data-wt-ctx]").forEach((el) => {
    el.oncontextmenu = (event) => {
      event.preventDefault();
      const wtId = el.dataset.wtCtx || "";
      const wtPath = el.dataset.wtPath || "";
      const parent = el.dataset.wtParent || state.repo;
      const items = [];
      if (wtId) {
        items.push({ label: "切换到此 Worktree", act: "switch-repo", repo: wtId });
        items.push({ label: "在资源管理器中打开", act: "open-folder-repo", repo: wtId });
        items.push({ sep: true });
      }
      items.push({ label: "删除 Worktree", act: "wt-remove", repo: parent, name: wtId, wtPath, danger: true });
      showMenu(event.clientX, event.clientY, items);
    };
  });

  app.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.onclick = async () => {
      const next = btn.dataset.tab;
      if (state.tab === next) return;
      state.tab = next;
      localStorage.setItem("local-git-tab", next);
      if (state.tab !== "log") state.picks = {};
      state.diff = null;
      render();
      try {
        await loadDiff();
      } catch (error) {
        showToast(error.message);
      }
      render();
    };
  });

  app.querySelectorAll("[data-quick-stage]").forEach((btn) => {
    btn.onclick = (event) => {
      event.stopPropagation();
      if (state.busy) return;
      const file = btn.dataset.quickStage;
      const side = btn.dataset.quickSide;
      if (!file) return;
      if (side === "staged") {
        run("unstage", () => api("/api/unstage", { body: { repo: state.repo, files: [file], changesOnly: true } }));
      } else {
        run("stage", () => api("/api/stage", { body: { repo: state.repo, files: [file], changesOnly: true } }));
      }
    };
  });

  app.querySelectorAll("[data-jump-conflicts]").forEach((btn) => {
    btn.onclick = async () => {
      state.tab = "changes";
      localStorage.setItem("local-git-tab", "changes");
      const firstConflict = (state.ws?.changes || []).find(isConflict);
      if (firstConflict) {
        state.file = firstConflict.path;
        state.fileSide = "conflict";
        state.conflictData = null;
      }
      render();
      try {
        await loadDiff();
      } catch (error) {
        showToast(error.message);
      }
      render();
    };
  });

  app.querySelectorAll("[data-conflict-pick]").forEach((btn) => {
    btn.onclick = () => {
      const id = Number(btn.dataset.conflictPick);
      const val = btn.dataset.pickVal;
      state.conflictChoices[id] = val;
      render();
    };
  });

  app.querySelectorAll("[data-conflict-all-both]").forEach((btn) => {
    btn.onclick = () => {
      for (const block of state.conflictData?.blocks || []) {
        if (block.kind === "conflict") state.conflictChoices[block.id] = "both";
      }
      render();
    };
  });

  app.querySelectorAll("[data-conflict-edit-toggle]").forEach((btn) => {
    btn.onclick = () => {
      if (!state.conflictEditMode) {
        state.conflictDraft = assembleConflictContent(state.conflictData, state.conflictChoices);
        state.conflictEditMode = true;
      } else {
        state.conflictEditMode = false;
      }
      render();
    };
  });

  const conflictEditor = app.querySelector("#conflict-editor");
  if (conflictEditor) {
    conflictEditor.oninput = () => {
      state.conflictDraft = conflictEditor.value;
    };
  }

  app.querySelectorAll("[data-conflict-quick]").forEach((btn) => {
    btn.onclick = () => {
      if (state.busy || !state.conflictData?.path) return;
      const mode = btn.dataset.conflictQuick;
      const file = state.conflictData.path;
      run("conflict-resolve", () => api("/api/conflict/resolve", { body: { repo: state.repo, file, mode } }));
    };
  });

  app.querySelectorAll("[data-conflict-save]").forEach((btn) => {
    btn.onclick = () => {
      if (state.busy || !state.conflictData?.path) return;
      const file = state.conflictData.path;
      const content = state.conflictEditMode
        ? state.conflictDraft
        : assembleConflictContent(state.conflictData, state.conflictChoices);
      run("conflict-resolve", () =>
        api("/api/conflict/resolve", { body: { repo: state.repo, file, mode: "content", content } })
      );
    };
  });

  app.querySelectorAll("[data-file]").forEach((node) => {
    node.onclick = async (event) => {
      if (event.target.closest("[data-quick-stage]")) return;
      const file = node.dataset.file;
      const side = node.dataset.side === "conflict" ? "conflict" : node.dataset.side === "staged" ? "staged" : "unstaged";
      if (!file) return;
      if (side === "conflict") {
        const changed = state.file !== file || state.fileSide !== "conflict";
        state.file = file;
        state.fileSide = "conflict";
        state.selectedFiles = [];
        state.selectedSide = "";
        state.anchorFile = "";
        state.preferStash = false;
        if (changed) {
          state.conflictData = null;
          state.conflictChoices = {};
          state.conflictEditMode = false;
        }
        render();
        if (changed || !state.conflictData) {
          try {
            await loadDiff();
          } catch (error) {
            showToast(error.message);
          }
          render();
        }
        return;
      }
      const list = filesOnSide(side).map((c) => c.path);
      const ctrl = event.ctrlKey || event.metaKey;
      const shift = event.shiftKey;
      const prevFile = state.file;
      const prevSide = state.fileSide;

      if (shift) {
        const anchor =
          state.selectedSide === side && state.anchorFile && list.includes(state.anchorFile)
            ? state.anchorFile
            : state.fileSide === side && list.includes(state.file)
              ? state.file
              : file;
        const a = list.indexOf(anchor);
        const b = list.indexOf(file);
        const range = a >= 0 && b >= 0 ? list.slice(Math.min(a, b), Math.max(a, b) + 1) : [file];
        if (ctrl && state.selectedSide === side) {
          const merged = new Set(state.selectedFiles);
          for (const item of range) merged.add(item);
          state.selectedFiles = list.filter((p) => merged.has(p));
        } else {
          state.selectedFiles = range;
        }
        state.selectedSide = side;
        state.anchorFile = anchor;
        state.file = file;
        state.fileSide = side;
      } else if (ctrl) {
        if (state.selectedSide !== side) {
          state.selectedSide = side;
          state.selectedFiles = [file];
          state.anchorFile = file;
          state.file = file;
          state.fileSide = side;
        } else if (state.selectedFiles.includes(file)) {
          state.selectedFiles = state.selectedFiles.filter((p) => p !== file);
          if (!state.selectedFiles.length) {
            state.selectedSide = "";
            state.anchorFile = "";
          } else if (state.file === file) {
            state.file = state.selectedFiles[state.selectedFiles.length - 1];
            state.fileSide = side;
          }
        } else {
          state.selectedFiles = [...state.selectedFiles, file];
          state.anchorFile = file;
          state.file = file;
          state.fileSide = side;
        }
      } else {
        state.selectedSide = side;
        state.selectedFiles = [file];
        state.anchorFile = file;
        state.file = file;
        state.fileSide = side;
      }

      state.preferStash = false;
      const needDiff = state.file && (state.file !== prevFile || state.fileSide !== prevSide || !state.diff);
      if (needDiff) state.diff = null;
      render();
      if (needDiff) {
        try {
          await loadDiff();
        } catch (error) {
          showToast(error.message);
        }
        render();
      }
    };
    node.ondblclick = (event) => {
      if (state.busy || event.target.closest("[data-quick-stage]")) return;
      const file = node.dataset.file;
      const side = node.dataset.side === "conflict" ? "conflict" : node.dataset.side === "staged" ? "staged" : "unstaged";
      if (!file || side === "conflict") return;
      if (side === "staged") {
        run("unstage", () => api("/api/unstage", { body: { repo: state.repo, files: [file], changesOnly: true } }));
      } else {
        const entry = (state.ws?.changes || []).find((c) => c.path === file);
        if (isConflict(entry)) return showToast("冲突文件不能直接暂存，请先解决冲突");
        run("stage", () => api("/api/stage", { body: { repo: state.repo, files: [file], changesOnly: true } }));
      }
    };
    node.oncontextmenu = (event) => {
      event.preventDefault();
      const file = node.dataset.file || "";
      const side = node.dataset.side === "conflict" ? "conflict" : node.dataset.side === "staged" ? "staged" : "unstaged";
      if (!file) return;
      if (side === "conflict") {
        showMenu(event.clientX, event.clientY, [
          { label: "保留当前分支版本 (Ours)", act: "conflict-ours", name: file },
          { label: "采用合入分支版本 (Theirs)", act: "conflict-theirs", name: file },
        ]);
        return;
      }
      if (!(state.selectedSide === side && state.selectedFiles.includes(file))) {
        state.selectedSide = side;
        state.selectedFiles = [file];
        state.anchorFile = file;
        state.file = file;
        state.fileSide = side;
        render();
      }
      const count = selectedFilesFor(side).length || 1;
      const items =
        side === "staged"
          ? [{ label: count > 1 ? `取消暂存选中的 ${count} 个文件` : "取消暂存此文件", act: "unstage-selected" }]
          : [
              { label: count > 1 ? `暂存选中的 ${count} 个文件` : "暂存此文件", act: "stage-selected" },
              { sep: true },
              { label: count > 1 ? `回滚选中的 ${count} 个文件` : "回滚此文件", act: "restore-selected", danger: true },
            ];
      showMenu(event.clientX, event.clientY, items);
    };
  });

  app.querySelectorAll("[data-sha]").forEach((node) => {
    node.onclick = async () => {
      if (state.busy) return;
      state.sha = node.dataset.sha;
      state.logFile = "";
      state.picks = {};
      state.preferStash = false;
      state.diff = null;
      render();
      try {
        await loadDiff();
      } catch (error) {
        showToast(error.message || "失败");
      }
      render();
    };
    node.oncontextmenu = (event) => {
      event.preventDefault();
      const sha = node.dataset.sha || "";
      if (!sha) return;
      const commit = (state.log?.commits || []).find((c) => c.sha === sha);
      const curBranch = state.ws?.detached ? "" : state.ws?.branch || "";
      const headSha = curBranch ? (state.ws?.branches || []).find((b) => !b.remote && b.name === curBranch)?.sha : "";
      const mergeItems = [];
      if (!state.ws?.detached && curBranch) {
        const refNames = (commit?.refs || [])
          .filter((r) => r && (r.kind === "local" || r.kind === "remote") && r.name && r.name !== curBranch)
          .map((r) => r.name);
        if (refNames.length) {
          for (const refName of refNames) {
            mergeItems.push({ label: `合并「${refName}」到当前分支`, act: "merge", name: refName });
          }
        } else if (sha !== headSha) {
          mergeItems.push({ label: `合并此提交 (${(commit?.shortSha || sha).slice(0, 7)}) 到当前分支`, act: "merge-sha", sha });
        }
      }
      showMenu(event.clientX, event.clientY, [
        ...mergeItems,
        { label: "拣选到当前分支", act: "pick-here", sha },
        { label: "从这里开始变基", act: "rebase-from", sha },
        { sep: true },
        { label: "从这次提交新建分支", act: "branch-at", sha },
        { label: "从这次提交新建 Worktree", act: "wt-add-sha", sha },
        { sep: true },
        { label: "复制提交 SHA", act: "copy-sha", sha },
      ]);
    };
  });

  app.querySelectorAll("[data-log-file]").forEach((node) => {
    node.onclick = async () => {
      const file = node.dataset.logFile;
      const fromStash = state.preferStash && state.stashId;
      state.logFile = file;
      const current = !fromStash && (state.diff?.files || []).find((item) => item.path === file);
      const need = Boolean(state.sha && current && !current.binary && !(current.hunks || []).length && state.diff?.file !== file);
      if (need) {
        render();
        try {
          await loadDiff({ onlyFile: true });
        } catch (error) {
          showToast(error.message || "失败");
        }
      }
      render();
    };
  });

  app.querySelectorAll("[data-hunk]").forEach((node) => {
    node.onchange = () => {
      const key = node.dataset.hunk;
      if (node.checked) {
        state.picks[key] = true;
        if (/空白|二进制|对不上/.test(node.dataset.hint || "")) showToast(node.dataset.hint);
      } else {
        delete state.picks[key];
      }
    };
  });

  app.querySelectorAll("[data-hunk-restore]").forEach((node) => {
    node.onclick = () =>
      action("restore-hunk", {
        file: node.dataset.hunkRestore,
        index: Number(node.dataset.index),
        hint: node.dataset.hint,
      });
  });

  app.querySelectorAll("[data-leaf]").forEach((node) => {
    node.onclick = () => {
      if (state.busy || !node.dataset.leaf) return;
      locateBranchInAll(node.dataset.leaf);
    };
    node.oncontextmenu = (event) => {
      event.preventDefault();
      const leaf = findLeaf(state.ws?.branchTree, node.dataset.leaf || "");
      const items = branchMenu(leaf);
      if (!items.length) return;
      state.selectedBranch = leaf.checkout;
      showMenu(event.clientX, event.clientY, items);
    };
  });

  app.querySelectorAll("[data-filter-branch]").forEach((node) => {
    node.onclick = () => {
      if (state.busy) return;
      const name = node.dataset.filterBranch || "";
      if (!name) return;
      state.graphRef = name;
      state.selectedBranch = name;
      render();
      loadGraph();
    };
  });

  app.querySelectorAll("[data-clear-focus]").forEach((node) => {
    node.onclick = () => {
      state.selectedBranch = "";
      render();
    };
  });

  app.querySelectorAll("[data-graph-ref]").forEach((node) => {
    node.onclick = (event) => {
      event.stopPropagation();
      if (state.busy) return;
      const name = node.dataset.graphRef || "";
      if (!name || name === state.graphRef) return;
      state.graphRef = name;
      state.selectedBranch = name;
      render();
      loadGraph();
    };
  });

  app.querySelectorAll("[data-graph-all]").forEach((node) => {
    node.onclick = () => {
      if (state.busy || !state.graphRef) return;
      state.graphRef = "";
      render();
      loadGraph({ scrollToSha: state.sha });
    };
  });

  const graphSelect = app.querySelector("#graph-ref");
  if (graphSelect) {
    graphSelect.onchange = () => {
      if (state.busy) return;
      const name = graphSelect.value;
      if (name === state.graphRef) return;
      state.graphRef = name;
      if (name && name !== ":local" && name !== ":remote") state.selectedBranch = name;
      render();
      loadGraph({ scrollToSha: !name ? state.sha : "" });
    };
  }

  const graphMax = app.querySelector("#graph-max");
  if (graphMax) {
    graphMax.onchange = () => {
      if (state.busy) return;
      state.logMax = Number(graphMax.value) || 80;
      localStorage.setItem("local-git-max", String(state.logMax));
      loadGraph();
    };
  }

  app.querySelectorAll("[data-stash]").forEach((node) => {
    node.onclick = () => loadStash(node.dataset.stash);
    node.oncontextmenu = (event) => {
      event.preventDefault();
      const id = node.dataset.stash || "";
      if (!id) return;
      showMenu(event.clientX, event.clientY, [
        { label: "还原此贮藏", act: "stash-apply", stash: id },
        { label: "丢弃此贮藏", act: "stash-drop", stash: id, danger: true },
      ]);
    };
  });

  const target = app.querySelector("#target");
  if (target) {
    target.onchange = async () => {
      state.target = target.value;
      if (!state.sha || state.busy) return;
      state.diff = null;
      render();
      try {
        await loadDiff();
      } catch (error) {
        showToast(error.message || "失败");
      }
      render();
    };
  }

  const msg = app.querySelector("#message");
  if (msg) {
    msg.oninput = () => {
      state.message = msg.value;
    };
    msg.onkeydown = (event) => {
      if (event.ctrlKey && event.key === "Enter") {
        event.preventDefault();
        action(state.ws?.merging ? "merge-continue" : "commit");
      }
    };
  }

  bindActs(app);
}

function bindActs(root) {
  root.querySelectorAll("[data-act]").forEach((node) => {
    node.onclick = (event) => {
      if (node.closest("#context-menu")) event.stopPropagation();
      hideMenu();
      action(node.dataset.act, node.dataset.name, {
        sha: node.dataset.sha || "",
        stash: node.dataset.stash || "",
        repo: node.dataset.repo || "",
        wtPath: node.dataset.wtPath || "",
      });
    };
  });
}

/* Dialogs & Actions */
const REMOTE_WARN = "这里面有的提交已经推送到远程。合成会改写它们，之后普通推送会被拒绝。本工具不会强制覆盖远程。";

function dirtyBlocked() {
  if (!state.ws?.dirty) return false;
  showToast("工作区有未提交改动，请先提交或贮藏");
  return true;
}

function rangeBox(options) {
  const commits = options.commits || [];
  const plain = options.plainText ? `<button type="button" class="btn" data-plain>${esc(options.plainText)}</button>` : "";
  const rows = commits
    .map((commit, index) => {
      const when = shortWhen(commit.date);
      const checked = index < (options.defaultCount || 0) ? "checked" : "";
      const subject = commit.message || "（没有说明）";
      return `<label class="range-row"><input type="checkbox" data-range="${esc(commit.sha)}" ${checked} /><span class="range-subject" title="${esc(subject)}">${esc(subject)}</span><span class="range-sha">${esc(commit.shortSha || "")}</span><span class="range-author">${esc(commit.author || "")}</span><span class="range-when">${esc(when)}</span></label>`;
    })
    .join("");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      modal.hidden = true;
      modal.onclick = null;
      resolve(value);
    };
    modal.hidden = false;
    modal.innerHTML = `<div class="modal__card is-wide"><h2>${esc(options.title || "")}</h2><p>${esc(options.intro || "")}</p><p id="range-warn" class="range-warn" hidden>${esc(REMOTE_WARN)}</p><div class="range-list">${rows}</div><label class="field">提交说明<textarea id="range-message" class="textarea">${esc(commits[0]?.message || "")}</textarea></label><div class="modal__actions"><span class="range-hint">只能从最新一笔往下连续选，至少两笔</span><button type="button" class="btn" data-no>取消</button>${plain}<button type="button" class="btn btn-primary" data-squash>${esc(options.squashText || "合成一个")}</button></div></div>`;
    const boxes = [...modal.querySelectorAll("[data-range]")];
    const warn = modal.querySelector("#range-warn");
    const squashBtn = modal.querySelector("[data-squash]");
    const message = modal.querySelector("#range-message");
    const update = () => {
      const count = boxes.filter((box) => box.checked).length;
      const contiguous = boxes.every((box, index) => box.checked === index < count);
      if (squashBtn) squashBtn.disabled = count < 2 || !contiguous || Boolean(options.truncated);
      const remote =
        options.mode === "replay"
          ? commits.some((commit) => commit.onRemote)
          : boxes.some((box, index) => box.checked && commits[index]?.onRemote);
      if (warn) warn.hidden = !remote;
    };
    boxes.forEach((box, index) => {
      box.onchange = () => {
        if (box.checked) {
          for (let i = 0; i <= index; i++) boxes[i].checked = true;
        } else {
          for (let i = index; i < boxes.length; i++) boxes[i].checked = false;
        }
        update();
      };
    });
    update();
    modal.onclick = (event) => {
      const squash = event.target.closest("[data-squash]");
      const plainBtn = event.target.closest("[data-plain]");
      const no = event.target.closest("[data-no]");
      if (squash) {
        if (squash.disabled) return;
        const text = message ? message.value : "";
        if (!String(text).trim()) return showToast("先写提交说明");
        finish({ kind: "squash", shas: boxes.filter((box) => box.checked).map((box) => box.dataset.range), message: text });
        return;
      }
      if (plainBtn) return finish({ kind: "plain" });
      if (no || event.target === modal) finish(null);
    };
  });
}

function fromBox(options) {
  const rows = (options.commits || [])
    .map(
      (commit) =>
        `<div class="range-row"><span class="range-subject">${esc(commit.message || "（没有说明）")}</span><span class="range-sha">${esc(commit.shortSha || "")}</span><span class="range-author">${esc(commit.author || "")}</span><span class="range-when">${esc(shortWhen(commit.date))}</span></div>`
    )
    .join("");
  const choices = (options.branches || []).map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join("");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      modal.hidden = true;
      modal.onclick = null;
      resolve(value);
    };
    modal.hidden = false;
    modal.innerHTML = `<div class="modal__card is-wide"><h2>从这次提交开始变基</h2><p>${esc(options.intro || "")}</p><div class="range-list">${rows}</div><label class="field">变基到分支<select class="select" name="onto">${choices}</select></label><div class="modal__actions"><button type="button" class="btn" data-no>取消</button><button type="button" class="btn btn-primary" data-yes>开始变基</button></div></div>`;
    modal.onclick = (event) => {
      if (event.target.closest("[data-yes]")) {
        const onto = modal.querySelector("select")?.value || "";
        if (onto) finish({ onto });
        return;
      }
      if (event.target.closest("[data-no]") || event.target === modal) finish(null);
    };
  });
}

async function openRebaseFrom(rev) {
  if (state.busy) return;
  if (!rev) return showToast("先点一次提交");
  if (!state.ws?.branch || state.ws.detached) return showToast("先检出一个分支");
  if (dirtyBlocked()) return;
  const branches = graphBranchNames().filter((name) => name !== state.ws.branch);
  if (!branches.length) return showToast("没有可以变基过去的目标分支");
  let data;
  try {
    data = await api(`/api/history-range?repo=${encodeURIComponent(state.repo)}&mode=from&rev=${encodeURIComponent(rev)}`);
  } catch (error) {
    return showToast(error.message || "失败");
  }
  if (!data.commits?.length) return showToast(data.reason || "没有需要变基的提交");
  let intro = `从 ${(data.rev || rev).slice(0, 7)} 到当前分支最新的提交，会接到所选分支后面。有冲突会自动取消并恢复原状。`;
  if (data.commits.some((c) => c.onRemote)) intro += `\n${REMOTE_WARN}`;
  const picked = await fromBox({ intro, commits: data.commits, branches });
  if (!picked?.onto) return;
  return run("rebase-from", () => api("/api/rebase-from", { body: { repo: state.repo, sha: rev, onto: picked.onto } }));
}

async function openSquash() {
  if (state.busy) return;
  if (!state.ws?.branch || state.ws.detached) return showToast("先检出一个分支");
  if (dirtyBlocked()) return;
  let data;
  try {
    data = await api(`/api/history-range?repo=${encodeURIComponent(state.repo)}&mode=squash`);
  } catch (error) {
    return showToast(error.message || "失败");
  }
  if (!data.commits?.length) return showToast(data.reason || "当前分支至少需要两笔提交才能合成");
  const picked = await rangeBox({
    mode: "squash",
    title: "合成最近几次提交",
    intro: "将当前分支最新的连续几笔提交合并为一个新提交。遇到失败会自动回到原状。",
    commits: data.commits,
    defaultCount: 2,
    squashText: "合成一个",
  });
  if (!picked || picked.kind !== "squash") return;
  return run("squash", () => api("/api/squash", { body: { repo: state.repo, shas: picked.shas, message: picked.message } }));
}

async function openReplay(onto) {
  if (state.busy) return;
  if (!onto) return showToast("先选择目标分支");
  if (dirtyBlocked()) return;
  let data;
  try {
    data = await api(`/api/history-range?repo=${encodeURIComponent(state.repo)}&mode=replay&onto=${encodeURIComponent(onto)}`);
  } catch (error) {
    return showToast(error.message || "失败");
  }
  if (!data.commits?.length) return showToast(data.reason || "当前分支的改动目标分支里都有了");
  const picked = await rangeBox({
    mode: "replay",
    title: `将「${hereName()}」变基到「${onto}」后面`,
    intro: `列出「${onto}」尚不包含的提交。不勾选则原样逐笔变基；勾选最新连续多笔可先压缩成一个再变基。冲突会自动恢复原状。`,
    commits: data.commits,
    defaultCount: 0,
    truncated: Boolean(data.truncated),
    squashText: "合成勾选的再变基",
    plainText: "原样变基",
  });
  if (!picked) return;
  if (picked.kind === "plain") return run("rebase", () => api("/api/rebase", { body: { repo: state.repo, onto } }));
  return run("rebase-squash", () => api("/api/rebase-squash", { body: { repo: state.repo, onto, shas: picked.shas, message: picked.message } }));
}

async function openWorktreeAdd(repoId, defaults = {}) {
  const targetRepo = repoId || state.repo;
  if (!targetRepo) return showToast("先选择仓库");
  let ws = targetRepo === state.repo ? state.ws : null;
  if (!ws) {
    try {
      ws = await api(`/api/workspace?repo=${encodeURIComponent(targetRepo)}`);
    } catch (error) {
      return showToast(error.message || "读取仓库失败");
    }
  }
  const baseRoot = ws.defaultWorktreeRoot || `${state.home?.cloneRoot || ""}\\_ai-branches\\${ws.mainRepoName || ""}`;
  const checkedOut = new Set((ws.worktrees || []).map((w) => w.branch).filter(Boolean));
  const localBranches = (ws.branches || []).filter((b) => !b.remote).map((b) => b.name);
  const allRefs = (ws.branches || []).map((b) => b.name);
  const defaultBase = defaults.baseRef || ws.branch || localBranches[0] || "HEAD";
  const defaultMode = defaults.existingBranch && !checkedOut.has(defaults.existingBranch) ? "existing" : "new";
  const suggestedName = defaults.name || (defaults.existingBranch ? defaults.existingBranch.split("/").pop() : "");
  const availableExisting = localBranches.filter((name) => !checkedOut.has(name));

  const baseOptions = allRefs
    .map((name) => `<option value="${esc(name)}" ${name === defaultBase ? "selected" : ""}>${esc(name)}</option>`)
    .join("");
  const existingOptions = availableExisting.length
    ? availableExisting
        .map((name) => `<option value="${esc(name)}" ${name === defaults.existingBranch ? "selected" : ""}>${esc(name)}</option>`)
        .join("")
    : `<option value="">（没有未检出的本地分支）</option>`;

  const html = `
    <p>默认存放在 <code>${esc(baseRoot)}\\&lt;文件夹名&gt;</code>，贴合你当前的 <code>_ai-branches</code> 习惯。</p>
    <div class="field-row">
      <label class="field">模式
        <select name="mode" class="select">
          <option value="new" ${defaultMode === "new" ? "selected" : ""}>新建分支并创建 Worktree</option>
          <option value="existing" ${defaultMode === "existing" ? "selected" : ""}>检出已有本地分支</option>
        </select>
      </label>
      <label class="field">文件夹名（目录最后一级）
        <input name="name" class="input" value="${esc(suggestedName)}" placeholder="例如 feat-ui-20261215" required />
      </label>
    </div>
    <div id="wt-new-fields">
      <div class="field-row">
        <label class="field">新分支名
          <input name="newBranch" class="input" value="${esc(defaults.newBranch || "")}" placeholder="例如 ai/feat-ui-20261215" />
        </label>
        <label class="field">基于分支或提交
          ${defaults.sha ? `<input name="baseRef" class="input" value="${esc(defaults.sha)}" />` : `<select name="baseRef" class="select">${baseOptions}</select>`}
        </label>
      </div>
    </div>
    <div id="wt-existing-fields" hidden>
      <label class="field">选择已有分支（已过滤正在使用的分支）
        <select name="existingBranch" class="select">${existingOptions}</select>
      </label>
    </div>
    <label class="field">自定义目录（留空则自动使用下方默认路径）
      <input name="dir" class="input" placeholder="${esc(baseRoot)}\\<文件夹名>" />
    </label>
    <p id="wt-preview" style="font-family:var(--font-mono);font-size:11.5px;color:var(--accent)"></p>`;

  const data = await formBox("新建 Git Worktree", html, "创建并切换", {
    wide: true,
    onOpen(form) {
      const modeSel = form.querySelector('[name="mode"]');
      const nameInput = form.querySelector('[name="name"]');
      const newBranchInput = form.querySelector('[name="newBranch"]');
      const dirInput = form.querySelector('[name="dir"]');
      const newBox = form.querySelector("#wt-new-fields");
      const existingBox = form.querySelector("#wt-existing-fields");
      const preview = form.querySelector("#wt-preview");
      const sync = () => {
        const isNew = modeSel.value === "new";
        newBox.hidden = !isNew;
        existingBox.hidden = isNew;
        const folder = nameInput.value.trim() || "<文件夹名>";
        const custom = dirInput.value.trim();
        preview.textContent = `目标目录：${custom || `${baseRoot}\\${folder}`}`;
      };
      nameInput.addEventListener("input", () => {
        if (!newBranchInput.dataset.touched && modeSel.value === "new") {
          const val = nameInput.value.trim();
          newBranchInput.value = val ? `ai/${val}` : "";
        }
        sync();
      });
      newBranchInput.addEventListener("input", () => {
        newBranchInput.dataset.touched = "1";
      });
      modeSel.addEventListener("change", sync);
      dirInput.addEventListener("input", sync);
      sync();
    },
  });
  if (!data) return;
  const createBranch = data.mode !== "existing";
  const branch = createBranch ? String(data.newBranch || "").trim() : String(data.existingBranch || "").trim();
  if (!branch) return showToast("请填写或选择分支名");
  return run("wt", () =>
    api("/api/worktree/add", {
      body: {
        repo: targetRepo,
        name: data.name,
        branch,
        baseRef: data.baseRef || "",
        createBranch,
        dir: data.dir || "",
      },
    })
  );
}

function pushDefaultsFor(ws, localName) {
  const remotes = [...(ws?.remotes || [])].sort((a, b) => b.length - a.length);
  const branchObj = (ws?.branches || []).find((b) => !b.remote && b.name === localName);
  const upstream = branchObj?.upstream || (localName === ws?.branch ? ws?.upstream || "" : "");
  const remote =
    remotes.find((name) => upstream === name || upstream.startsWith(`${name}/`)) ||
    remotes.find((name) => name === "origin") ||
    remotes[0] ||
    "";
  const branch = remote && upstream.startsWith(`${remote}/`) ? upstream.slice(remote.length + 1) : localName || "";
  const ahead = branchObj && branchObj.ahead != null ? branchObj.ahead : localName === ws?.branch ? ws?.ahead || 0 : 0;
  const behind = branchObj && branchObj.behind != null ? branchObj.behind : localName === ws?.branch ? ws?.behind || 0 : 0;
  return { remote, branch, upstream, ahead, behind };
}

function remoteBranchesOf(ws, remoteName) {
  const prefix = `${remoteName}/`;
  return (ws?.branches || [])
    .filter((b) => b.remote && b.name.startsWith(prefix))
    .map((b) => b.name.slice(prefix.length))
    .sort((a, b) => a.localeCompare(b));
}

async function openPushModal(presetLocal) {
  if (!state.ws) return showToast("正在读取仓库");
  const locals = (state.ws.branches || []).filter((b) => !b.remote);
  if (!locals.length) return showToast("还没有本地分支可以推送");
  const names = state.ws.remotes || [];
  if (!names.length) return showToast("还没有配置远程");

  const defaultLocal =
    (presetLocal && locals.some((b) => b.name === presetLocal) && presetLocal) ||
    (!state.ws.detached && state.ws.branch) ||
    locals[0].name;
  const picked = pushDefaultsFor(state.ws, defaultLocal);

  const localOptions = locals
    .map((b) => {
      const suffix = [b.current ? "当前" : "", b.ahead ? `↑${b.ahead}` : ""].filter(Boolean).join(" · ");
      return `<option value="${esc(b.name)}" ${b.name === defaultLocal ? "selected" : ""}>${esc(b.name)}${suffix ? `（${suffix}）` : ""}</option>`;
    })
    .join("");

  const remoteOptions = [...names]
    .sort((a, b) => (a === "origin" ? -1 : b === "origin" ? 1 : a.localeCompare(b)))
    .map((r) => `<option value="${esc(r)}" ${r === picked.remote ? "selected" : ""}>${esc(r)}</option>`)
    .join("");

  const summaryText = (localName) => {
    const info = pushDefaultsFor(state.ws, localName);
    const track = info.upstream
      ? `上游 ${info.upstream}（领先 ${info.ahead}，落后 ${info.behind}）。`
      : "该分支尚未关联上游，推送后会自动设置上游。";
    const tip = localName === state.ws.branch ? "" : "（非当前检出分支，可直接推送无需切换）";
    return `${track}${tip} 本工具仅执行安全推送，不会强制覆盖远程。`;
  };

  const data = await formBox(
    "推送到远程",
    `<p id="push-summary">${esc(summaryText(defaultLocal))}</p>
     <div class="field-row">
       <label class="field">本地分支
         <select name="localBranch" class="select">${localOptions}</select>
       </label>
       <label class="field">目标远程
         <select name="remote" class="select">${remoteOptions}</select>
       </label>
     </div>
     <div class="field">
       <span>目标远程分支（可点右侧 ▾ 选择已有远程分支，或直接输入新分支名）</span>
       <div class="combo" id="remote-branch-combo">
         <div class="combo-box">
           <input name="branch" value="${esc(picked.branch)}" autocomplete="off" placeholder="选择或输入远程分支名" required />
           <span id="remote-branch-tag" class="combo-tag"></span>
           <button type="button" class="combo-toggle" id="remote-branch-toggle" title="展开/收起已有远程分支列表">▾</button>
         </div>
         <div class="combo-list" id="remote-branch-list" hidden></div>
       </div>
     </div>`,
    "推送",
    {
      onOpen(form) {
        const localSel = form.querySelector('[name="localBranch"]');
        const remoteSel = form.querySelector('[name="remote"]');
        const branchInput = form.querySelector('[name="branch"]');
        const tagEl = form.querySelector("#remote-branch-tag");
        const toggleBtn = form.querySelector("#remote-branch-toggle");
        const listEl = form.querySelector("#remote-branch-list");
        const summary = form.querySelector("#push-summary");
        let listOpen = false;
        let showAll = false;

        const updateTag = () => {
          const val = branchInput.value.trim();
          const existing = remoteBranchesOf(state.ws, remoteSel.value);
          if (!val) {
            tagEl.textContent = "";
            tagEl.className = "combo-tag";
          } else if (existing.includes(val)) {
            tagEl.textContent = "已有";
            tagEl.className = "combo-tag is-exist";
          } else {
            tagEl.textContent = "新分支";
            tagEl.className = "combo-tag is-new";
          }
        };

        const renderList = () => {
          const remoteName = remoteSel.value;
          const val = branchInput.value.trim();
          const query = showAll ? "" : val.toLowerCase();
          const info = pushDefaultsFor(state.ws, localSel.value);
          const upstreamBranch = info.remote === remoteName ? info.branch : "";
          const all = remoteBranchesOf(state.ws, remoteName);
          const filtered = query ? all.filter((name) => name.toLowerCase().includes(query)) : all;

          // Pin upstream & current value at top for easy selection
          filtered.sort((a, b) => {
            if (a === upstreamBranch && b !== upstreamBranch) return -1;
            if (b === upstreamBranch && a !== upstreamBranch) return 1;
            if (a === val && b !== val) return -1;
            if (b === val && a !== val) return 1;
            return a.localeCompare(b);
          });

          const rows = [];
          if (val && !all.includes(val)) {
            rows.push(
              `<button type="button" class="combo-opt is-on" data-pick-branch="${esc(val)}"><span class="combo-opt-name">+ 新建远程分支：${esc(val)}</span><span class="badge badge-ahead">新建</span></button>`
            );
          }
          for (const name of filtered) {
            const on = name === val ? " is-on" : "";
            const up = name === upstreamBranch ? `<span class="badge badge-main">上游</span>` : "";
            rows.push(
              `<button type="button" class="combo-opt${on}" data-pick-branch="${esc(name)}" title="${esc(remoteName)}/${esc(name)}"><span class="combo-opt-name">${esc(name)}</span>${up}</button>`
            );
          }
          listEl.innerHTML = rows.length ? rows.join("") : `<p class="empty" style="margin:8px 0">该远程下暂无匹配分支，可直接输入新建</p>`;
          listEl.hidden = !listOpen;
          toggleBtn.textContent = listOpen ? "▴" : "▾";
        };

        listEl.addEventListener("click", (event) => {
          const btn = event.target.closest("[data-pick-branch]");
          if (!btn) return;
          branchInput.value = btn.dataset.pickBranch;
          listOpen = false;
          updateTag();
          renderList();
        });

        toggleBtn.addEventListener("click", () => {
          listOpen = !listOpen;
          showAll = listOpen;
          renderList();
          if (listOpen) branchInput.focus();
        });

        branchInput.addEventListener("input", () => {
          showAll = false;
          listOpen = true;
          updateTag();
          renderList();
        });

        branchInput.addEventListener("keydown", (event) => {
          if (event.key === "ArrowDown" && !listOpen) {
            event.preventDefault();
            listOpen = true;
            showAll = true;
            renderList();
          } else if (event.key === "Escape" && listOpen) {
            event.stopPropagation();
            listOpen = false;
            renderList();
          }
        });

        remoteSel.addEventListener("change", () => {
          updateTag();
          if (listOpen) renderList();
        });

        localSel.addEventListener("change", () => {
          const nextLocal = localSel.value;
          const next = pushDefaultsFor(state.ws, nextLocal);
          if (next.remote) remoteSel.value = next.remote;
          branchInput.value = next.branch;
          summary.textContent = summaryText(nextLocal);
          updateTag();
          if (listOpen) renderList();
        });

        updateTag();
      },
    }
  );
  if (!data?.localBranch || !data?.remote || !String(data.branch || "").trim()) return;
  return run("push", () =>
    api("/api/push", {
      body: { repo: state.repo, localBranch: data.localBranch, remote: data.remote, branch: data.branch },
    })
  );
}

async function action(name, arg, extra = {}) {
  if (name === "switch-repo") return selectRepo(extra.repo);
  if (name === "fetch-all") return run("fetch-all", () => api("/api/fetch-all", { body: {} }));
  if (name === "refresh") return run("refresh", async () => ({ notice: "已刷新" }));
  if (name === "fetch-repo") {
    const id = extra.repo || state.repo;
    return run("fetch", () => api("/api/fetch", { body: { repo: id, prune: true } }), { home: true });
  }
  if (name === "open-folder" || name === "open-folder-repo") {
    const id = extra.repo || state.repo;
    if (!id) return showToast("先选择仓库");
    try {
      const res = await api("/api/open-folder", { body: { repo: id } });
      showToast(res.notice || "已打开目录");
    } catch (error) {
      showToast(error.message || "打开失败");
    }
    return;
  }
  if (name === "wt-add") return openWorktreeAdd(state.repo);
  if (name === "wt-add-for") return openWorktreeAdd(extra.repo);
  if (name === "wt-add-branch") return openWorktreeAdd(state.repo, { baseRef: arg, existingBranch: arg });
  if (name === "wt-add-sha") return openWorktreeAdd(state.repo, { sha: extra.sha, baseRef: extra.sha, name: `wt-${(extra.sha || "").slice(0, 7)}` });
  if (name === "wt-prune-for") {
    return run("wt", () => api("/api/worktree/prune", { body: { repo: extra.repo || state.repo } }));
  }
  if (name === "wt-remove") {
    const parent = extra.repo || state.repo;
    const targetId = arg || "";
    const targetPath = extra.wtPath || "";
    const data = await formBox(
      "删除 Worktree",
      `<p>将移除 Worktree：<code>${esc(targetPath || targetId)}</code>\n（分支记录仍保留在主仓库中，不会删除分支）。</p>
       <label class="field-check"><input type="checkbox" name="force" /> 强制删除（存在未提交改动时勾选）</label>`,
      "确认删除",
      { danger: true }
    );
    if (!data) return;
    return run("wt", () => api("/api/worktree/remove", { body: { repo: parent, targetId, targetPath, force: Boolean(data.force) } }));
  }
  if (name === "copy-sha") {
    const rev = extra.sha || state.sha;
    if (rev && navigator.clipboard) {
      navigator.clipboard.writeText(rev).then(() => showToast(`已复制 ${rev.slice(0, 7)}`), () => showToast(rev));
    }
    return;
  }

  if (!state.repo) return showToast("先选择仓库");

  if (name === "fetch") return run("fetch", () => api("/api/fetch", { body: { repo: state.repo, prune: true } }));
  if (name === "pull") {
    if (dirtyBlocked()) return;
    const info = state.ws?.upstream ? `上游 ${state.ws.upstream}（落后 ${state.ws.behind} 笔）` : "从 origin 拉取当前分支";
    const data = await formBox(
      "拉取远程更新",
      `<p>${esc(info)}。遇到冲突会自动中止并恢复原状。</p>
       <label class="field">拉取方式
         <select name="mode" class="select">
           <option value="merge">普通合并拉取 (git pull --no-rebase)</option>
           <option value="rebase">变基拉取 (git pull --rebase，保持线性提交树)</option>
         </select>
       </label>`,
      "开始拉取"
    );
    if (!data) return;
    return run("pull", () => api("/api/pull", { body: { repo: state.repo, rebase: data.mode === "rebase" } }));
  }
  if (name === "push") return openPushModal("");
  if (name === "push-branch") return openPushModal(arg);
  if (name === "filter-branch") {
    if (!arg) return;
    state.selectedBranch = arg;
    state.graphRef = arg;
    state.stashId = "";
    state.preferStash = false;
    if (state.tab !== "log") state.tab = "log";
    render();
    loadGraph();
    return;
  }
  if (name === "stage-selected") {
    const picked = selectedFilesFor("unstaged");
    const changeMap = new Map((state.ws?.changes || []).map((c) => [c.path, c]));
    const files = picked.filter((p) => !isConflict(changeMap.get(p)));
    if (!files.length) return showToast(picked.length ? "选中的文件存在冲突，无法暂存" : "先选择要暂存的文件");
    return run("stage", () => api("/api/stage", { body: { repo: state.repo, files, changesOnly: true } }));
  }
  if (name === "unstage-selected") {
    const files = selectedFilesFor("staged");
    if (!files.length) return showToast("先选择要取消暂存的文件");
    return run("unstage", () => api("/api/unstage", { body: { repo: state.repo, files, changesOnly: true } }));
  }
  if (name === "restore-selected") {
    const files = selectedFilesFor("unstaged");
    if (!files.length) return showToast("先选择要回滚的文件");
    const preview = files.length <= 5 ? files.join("\n") : `${files.slice(0, 5).join("\n")}\n…等共 ${files.length} 个文件`;
    if (!(await confirmBox("回滚选中文件", `确认放弃以下 ${files.length} 个文件的本地改动？此操作不可撤销。\n${preview}`, "确认回滚", true))) return;
    return run("restore", () => api("/api/restore", { body: { repo: state.repo, files, changesOnly: true } }));
  }
  if (name === "stage-all") {
    const files = (state.ws?.changes || []).filter((c) => isUnstaged(c) && !isConflict(c)).map((c) => c.path);
    if (!files.length) return;
    return run("stage", () => api("/api/stage", { body: { repo: state.repo, files, changesOnly: true } }));
  }
  if (name === "unstage-all") {
    const files = (state.ws?.changes || []).filter(isStaged).map((c) => c.path);
    if (!files.length) return;
    return run("unstage", () => api("/api/unstage", { body: { repo: state.repo, files, changesOnly: true } }));
  }
  if (name === "commit") {
    if (!stagedCount()) return showToast("没有已暂存的文件");
    if (!state.message.trim()) return showToast("请先填写提交说明");
    return run("commit", () => api("/api/commit", { body: { repo: state.repo, message: state.message } }));
  }
  if (name === "branch") {
    const data = await formBox("新建分支", `<label class="field">分支名<input name="name" class="input" placeholder="例如 feat/my-change" required /></label>`, "创建并切换");
    if (!data?.name) return;
    return run("branch", () => api("/api/branch", { body: { repo: state.repo, name: data.name } }));
  }
  if (name === "branch-at") {
    const rev = extra.sha || state.sha;
    if (!rev) return showToast("先点一次提交");
    const data = await formBox("从这次提交新建分支", `<p>基于提交 ${esc(rev.slice(0, 7))} 创建分支（创建后保持在当前分支）。</p><label class="field">分支名<input name="name" class="input" required /></label>`, "创建");
    if (!data?.name) return;
    return run("branch-at", () => api("/api/branch-at", { body: { repo: state.repo, name: data.name, sha: rev } }));
  }
  if (name === "merge-quick") {
    if (state.ws?.detached || !state.ws?.branch) return showToast("游离 HEAD 不能合并，请先切换到一个本地分支");
    if (dirtyBlocked()) return;
    const { html, count } = renderTargetBranchOptions(state.ws.branch, state.selectedBranch);
    if (!count) return showToast("没有其他分支可以合并");
    const data = await formBox(
      `合并到「${hereName()}」`,
      `<p>将所选分支的改动合并到当前分支「${esc(hereName())}」。若发生冲突，将进入工作区逐块解决（随时可取消合并）。</p>
       <label class="field">选择要合并进来的分支
         <select name="branch" class="select">${html}</select>
       </label>`,
      "立即合并"
    );
    if (!data?.branch) return;
    return run("merge", () => api("/api/merge", { body: { repo: state.repo, branch: data.branch, keepConflicts: true } }));
  }
  if (name === "rebase-quick") {
    if (state.ws?.detached || !state.ws?.branch) return showToast("游离 HEAD 不能变基，请先切换到一个本地分支");
    if (dirtyBlocked()) return;
    const { html, count } = renderTargetBranchOptions(state.ws.branch, state.selectedBranch);
    if (!count) return showToast("没有其他分支可以变基");
    const data = await formBox(
      "选择变基目标分支",
      `<p>将当前分支「${esc(hereName())}」变基到所选分支之后。</p>
       <label class="field">目标分支
         <select name="onto" class="select">${html}</select>
       </label>`,
      "下一步"
    );
    if (!data?.onto) return;
    return openReplay(data.onto);
  }
  if (name === "restore-file") {
    const file = arg || state.file;
    if (!file) return showToast("先选择一个文件");
    if (!(await confirmBox("回滚文件", `确认放弃对 ${file} 的本地改动？此操作不可撤销。`, "确认回滚", true))) return;
    return run("restore", () => api("/api/restore", { body: { repo: state.repo, files: [file], changesOnly: true } }));
  }
  if (name === "restore-hunk") {
    if (!arg?.file) return;
    if (!(await confirmBox("回滚代码段", `${arg.file}\n${arg.hint || `hunk ${arg.index}`}`, "回滚这段", true))) return;
    return run("hunk", () => api("/api/restore-hunk", { body: { repo: state.repo, file: arg.file, index: arg.index, changesOnly: true } }));
  }
  if (name === "checkout") {
    if (!arg) return;
    const text = `从「${hereName()}」切换到「${arg}」。`;
    if (state.ws?.dirty) {
      if (!(await confirmBox("切换分支", `${text}\n工作区有未提交改动，将自动贮藏并在切换后还原。`, "贮藏并切换"))) return;
      return run("checkout", () => api("/api/checkout", { body: { repo: state.repo, name: arg, stash: true } }));
    }
    return run("checkout", () => api("/api/checkout", { body: { repo: state.repo, name: arg } }));
  }
  if (name === "merge") {
    if (state.ws?.detached || !state.ws?.branch) return showToast("游离 HEAD 不能合并，请先切换到一个本地分支");
    if (dirtyBlocked()) return;
    if (!(await confirmBox("合并分支", `把「${arg}」合并到当前分支「${hereName()}」。若遇冲突将留在工作区供你解决。`, "合并"))) return;
    return run("merge", () => api("/api/merge", { body: { repo: state.repo, branch: arg, keepConflicts: true } }));
  }
  if (name === "merge-sha") {
    const rev = extra.sha || state.sha;
    if (!rev) return showToast("先点一次提交");
    if (state.ws?.detached || !state.ws?.branch) return showToast("游离 HEAD 不能合并，请先切换到一个本地分支");
    if (dirtyBlocked()) return;
    if (!(await confirmBox("合并提交", `把提交 ${rev.slice(0, 7)} 合并到当前分支「${hereName()}」。若遇冲突将留在工作区供你解决。`, "合并"))) return;
    return run("merge", () => api("/api/merge", { body: { repo: state.repo, branch: rev, keepConflicts: true } }));
  }
  if (name === "merge-abort") {
    if (!(await confirmBox("取消合并", "确认中止本次合并并恢复到合并前的干净状态？已手动修改的冲突解决内容将会放弃。", "确认取消合并", true))) return;
    return run("merge-abort", () => api("/api/merge/abort", { body: { repo: state.repo } }));
  }
  if (name === "merge-continue") {
    if ((state.ws?.conflictCount || 0) > 0) return showToast("还有未解决的冲突文件，请先全部解决");
    return run("merge-continue", () => api("/api/merge/continue", { body: { repo: state.repo, message: state.message } }));
  }
  if (name === "conflict-ours" || name === "conflict-theirs") {
    if (!arg) return;
    const mode = name === "conflict-ours" ? "ours" : "theirs";
    return run("conflict-resolve", () => api("/api/conflict/resolve", { body: { repo: state.repo, file: arg, mode } }));
  }
  if (name === "squash") return openSquash();
  if (name === "replay") return openReplay(arg);
  if (name === "rename") {
    if (!arg) return;
    const data = await formBox("重命名本地分支", `<p>当前名称「${esc(arg)}」（仅修改本地，不影响远程）。</p><label class="field">新分支名<input name="name" class="input" value="${esc(arg)}" required /></label>`, "保存");
    if (!data?.name || data.name.trim() === arg) return;
    return run("rename", async () => {
      const res = await api("/api/rename-branch", { body: { repo: state.repo, from: arg, to: data.name.trim() } });
      if (state.selectedBranch === arg) state.selectedBranch = data.name.trim();
      if (state.graphRef === arg) state.graphRef = data.name.trim();
      return res;
    });
  }
  if (name === "delete") {
    if (!arg) return;
    if (!(await confirmBox("删除本地分支", `删除本地分支「${arg}」（不影响远程）。`, "删除", true))) return;
    const call = (force) => api("/api/delete-branch", { body: { repo: state.repo, name: arg, force } });
    try {
      await call(false);
    } catch (error) {
      if (!(error.message || "").includes("还没合并")) return showToast(error.message || "失败");
      if (!(await confirmBox("分支尚未合并", `「${arg}」尚未合并进当前分支，确定要强制删除吗？`, "仍要删除", true))) return;
      return run("delete", () => call(true));
    }
    return run("delete", async () => ({ notice: `已删除分支 ${arg}` }));
  }
  if (name === "stash-push") {
    if (!state.ws?.dirty) return showToast("当前工作区没有可贮藏的改动");
    const data = await formBox("贮藏当前改动", `<p>将把工作区所有修改和未跟踪文件暂存到 Stash，工作区会恢复干净。</p><label class="field">说明（可选）<input name="message" class="input" placeholder="例如：临时切分支修 bug" /></label>`, "立即贮藏");
    if (!data) return;
    return run("stash", () => api("/api/stash/push", { body: { repo: state.repo, message: data.message || "" } }));
  }
  if (name === "stash-apply" || name === "stash-drop") {
    const id = extra.stash || state.stashId;
    const stash = (state.ws?.stashes || []).find((item) => item.id === id);
    if (!stash) return showToast("先选择贮藏");
    if (name === "stash-drop") {
      if (!(await confirmBox("丢弃贮藏", `${stash.selector}\n${stash.message || ""}`, "丢弃", true))) return;
      return run("stash", () => api("/api/stash/drop", { body: { repo: state.repo, stash: stash.id } }));
    }
    if (!(await confirmBox("还原贮藏", `${stash.selector}\n${stash.message || ""}`, "还原"))) return;
    return run("stash", () => api("/api/stash/apply", { body: { repo: state.repo, stash: stash.id } }));
  }
  if (name === "rebase-from") return openRebaseFrom(extra.sha || state.sha);
  if (name === "pick-here") {
    const rev = extra.sha || state.sha;
    if (!rev) return showToast("先点一次提交");
    if (state.ws?.detached || !state.ws?.branch) return showToast("游离 HEAD 不能拣选");
    if (dirtyBlocked()) return;
    const branch = state.ws.branch;
    if (!(await confirmBox("拣选到当前分支", `把 ${rev.slice(0, 7)} 拣选到「${branch}」。遇冲突会自动取消。`, "拣选"))) return;
    return run("pick", () => api("/api/cherry-pick", { body: { repo: state.repo, sha: rev, target: branch } }));
  }
  if (name === "pick-all" || name === "pick-part") {
    if (!state.sha) return showToast("先选择提交");
    if (!state.target) return showToast("先选择目标分支");
    const hunks = Object.keys(state.picks)
      .filter((key) => state.picks[key])
      .map((key) => {
        const nl = key.indexOf("\n");
        return { index: Number(key.slice(0, nl)), file: key.slice(nl + 1) };
      });
    if (name === "pick-part" && !hunks.length) return showToast("先在右侧 Diff 中勾选要拣选的代码段");
    const title = name === "pick-all" ? "整次拣选到目标分支" : "只拣选勾选片段";
    if (!(await confirmBox(title, `目标分支：「${state.target}」，完成后仍停留在「${hereName()}」。`, "执行"))) return;
    const endpoint = name === "pick-all" ? "/api/cherry-pick" : "/api/cherry-pick/partial";
    const body = { repo: state.repo, sha: state.sha, target: state.target, hunks, message: `拣选 ${state.sha.slice(0, 7)} 的部分改动` };
    return run("pick", async () => {
      const res = await api(endpoint, { body });
      state.picks = {};
      return res;
    });
  }
}

async function openSettings() {
  const home = state.home || { cloneRoot: "", github: {}, gitee: {} };
  const data = await formBox(
    "仓库目录与账号设置",
    `
    <label class="field">仓库根目录<input name="cloneRoot" class="input" value="${esc(home.cloneRoot || "")}" placeholder="D:\\GitFiles" /></label>
    <p>自动扫描此目录下的主仓库及关联 Worktree。新建 Worktree 默认存放在 <code>_ai-branches\\&lt;仓库名&gt;</code>。</p>
    <label class="field">GitHub 令牌（HTTPS 仓库使用）<input name="githubToken" class="input" type="password" placeholder="${home.github?.configured ? `已保存末四位 ${esc(home.github.hint)}，留空不改` : "ghp_ 或 github_pat"}" /></label>
    <label class="field-check"><input type="checkbox" name="clearGithub" /> 清除 GitHub 令牌</label>
    <label class="field">Gitee 令牌（HTTPS 仓库使用）<input name="giteeToken" class="input" type="password" placeholder="${home.gitee?.configured ? `已保存末四位 ${esc(home.gitee.hint)}，留空不改` : "私人令牌"}" /></label>
    <label class="field-check"><input type="checkbox" name="clearGitee" /> 清除 Gitee 令牌</label>`,
    "保存"
  );
  if (!data) return;
  await run("settings", () =>
    api("/api/settings", {
      body: {
        cloneRoot: data.cloneRoot,
        githubToken: data.githubToken,
        giteeToken: data.giteeToken,
        clearGithub: Boolean(data.clearGithub),
        clearGitee: Boolean(data.clearGitee),
      },
    })
  );
}

async function openClone() {
  if (!state.home?.ready) return openSettings();
  const data = await formBox(
    "克隆仓库",
    `<label class="field">仓库 HTTPS 地址<input name="url" class="input" placeholder="https://github.com/owner/name" required /></label><p>将克隆到 ${esc(state.home.cloneRoot)}</p>`,
    "开始克隆"
  );
  if (!data?.url) return;
  await run("clone", () => api("/api/clone", { body: { url: data.url } }));
}

/* Global shortcuts */
document.addEventListener("keydown", (event) => {
  if (!modal.hidden) return;
  if (event.key === "F5" && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    action("refresh");
    return;
  }
  const tag = (document.activeElement?.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (state.tab === "changes" && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
    const side = state.selectedSide || state.fileSide || (filesOnSide("unstaged").length ? "unstaged" : "staged");
    const list = filesOnSide(side).map((c) => c.path);
    if (!list.length) return;
    event.preventDefault();
    state.selectedSide = side;
    state.selectedFiles = list;
    state.anchorFile = list[0];
    if (!state.file || state.fileSide !== side) {
      state.file = list[0];
      state.fileSide = side;
    }
    render();
  } else if (state.tab === "changes" && event.key === "Escape" && state.selectedFiles.length) {
    state.selectedFiles = [];
    state.selectedSide = "";
    state.anchorFile = "";
    render();
  }
});

/* Boot */
render();
loadHome()
  .then(() => (state.repo && state.home.ready ? loadRepo() : null))
  .then(render)
  .catch((error) => {
    app.innerHTML = `<div class="setup-card"><h2>加载失败</h2><p>${esc(error.message)}</p></div>`;
  });
