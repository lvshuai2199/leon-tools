"use strict";

const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const diff = require("./diff");
const { layout } = require("./graph");
const { branchTree, decorateRefs, isRemoteHead, parseTrack } = require("./branches");
const { branchName, filePath, isInside, message, providerOf, sha, stashRef, toPosix } = require("./paths");
const { normPath, parseWorktreeList, realOrResolved } = require("./worktrees");

const ASKPASS = path.join(__dirname, "..", "askpass.cmd");

function scrub(text, token) {
  let value = String(text || "");
  if (token) value = value.split(token).join("***");
  value = value.replace(/https?:\/\/[^/\s@]+@/gi, (match) => match.slice(0, match.indexOf("://") + 3));
  const lines = value.trim().split(/\r?\n/).filter(Boolean);
  return lines.slice(-8).join("\n");
}

function git(cwd, args, opts = {}) {
  const token = opts.token || "";
  const user = opts.provider === "gitee" ? "oauth2" : "x-access-token";
  const command = [
    "-c",
    "core.quotepath=false",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "i18n.logOutputEncoding=utf-8",
    ...args,
  ];
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      command,
      {
        cwd,
        windowsHide: true,
        timeout: opts.timeout || 30000,
        maxBuffer: opts.maxBuffer || 20 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "Never",
          GIT_ASKPASS: ASKPASS,
          SSH_ASKPASS: ASKPASS,
          LOCAL_GIT_ASK_USER: token ? user : "",
          LOCAL_GIT_ASK_TOKEN: token,
        },
      },
      (err, stdout, stderr) => {
        if (err && err.code === "ENOENT") {
          reject(new Error("这台电脑没有 git 命令"));
          return;
        }
        if (err && (err.code === "ETIMEDOUT" || err.killed)) {
          reject(new Error("git 超时"));
          return;
        }
        const code = err && typeof err.code === "number" ? err.code : err ? -1 : 0;
        const ok = !err || (opts.okCodes || [0]).includes(code);
        if (!ok) {
          const detail = scrub(`${stderr || ""}\n${stdout || ""}`, token);
          reject(new Error(detail || "git 失败"));
          return;
        }
        resolve({ stdout: stdout || "", stderr: stderr || "", code: err ? code : 0 });
      }
    );
  });
}

function resolveGitDirs(repo) {
  try {
    const dotGit = path.join(repo, ".git");
    const stat = fs.statSync(dotGit);
    let gitDir = dotGit;
    let isLinked = false;
    if (stat.isFile()) {
      const content = fs.readFileSync(dotGit, "utf8");
      const m = /^gitdir:\s*(.+)$/im.exec(content);
      if (!m) return null;
      gitDir = path.resolve(repo, m[1].trim());
      isLinked = true;
    }
    let commonDir = gitDir;
    const commonFile = path.join(gitDir, "commondir");
    if (fs.existsSync(commonFile)) {
      const rel = fs.readFileSync(commonFile, "utf8").trim();
      if (rel) commonDir = path.resolve(gitDir, rel);
    }
    return { gitDir, commonDir, isLinked };
  } catch {
    return null;
  }
}

function readConfigRemotes(repo) {
  const dirs = resolveGitDirs(repo);
  if (!dirs) return null;
  const cfgPath = path.join(dirs.commonDir, "config");
  let text = "";
  try {
    text = fs.readFileSync(cfgPath, "utf8");
  } catch {
    return null;
  }
  if (/^\s*\[include/im.test(text)) return null;
  const remotes = new Map();
  let currentRemote = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      const m = /^\[remote\s+"(.+)"\]$/i.exec(line);
      if (m) {
        currentRemote = m[1].replace(/\\(.)/g, "$1");
        if (!remotes.has(currentRemote)) remotes.set(currentRemote, "");
      } else {
        currentRemote = "";
      }
      continue;
    }
    if (currentRemote) {
      const u = /^url\s*=\s*(.+)$/i.exec(line);
      if (u && !remotes.get(currentRemote)) remotes.set(currentRemote, u[1].trim());
    }
  }
  return remotes;
}

function mightHaveStashes(repo) {
  const dirs = resolveGitDirs(repo);
  if (!dirs) return true;
  if (fs.existsSync(path.join(dirs.commonDir, "reftable"))) return true;
  if (fs.existsSync(path.join(dirs.commonDir, "refs", "stash"))) return true;
  if (fs.existsSync(path.join(dirs.commonDir, "logs", "refs", "stash"))) return true;
  try {
    const packed = fs.readFileSync(path.join(dirs.commonDir, "packed-refs"), "utf8");
    if (packed.includes("refs/stash")) return true;
  } catch {}
  return false;
}

function mightHaveLinkedWorktrees(repo) {
  const dirs = resolveGitDirs(repo);
  if (!dirs) return true;
  if (dirs.isLinked) return true;
  try {
    const wtDir = path.join(dirs.commonDir, "worktrees");
    if (!fs.existsSync(wtDir)) return false;
    return fs.readdirSync(wtDir).length > 0;
  } catch {
    return true;
  }
}

function authFor(remoteUrl, tokens) {
  const provider = providerOf(remoteUrl);
  if (provider === "github") return { provider, token: tokens.githubToken || "" };
  if (provider === "gitee") return { provider, token: tokens.giteeToken || "" };
  return { provider, token: "" };
}

async function remoteUrl(repo, remoteName = "origin") {
  const map = readConfigRemotes(repo);
  if (map) return map.get(remoteName) || "";
  try {
    return (await git(repo, ["config", "--get", `remote.${remoteName}.url`])).stdout.trim();
  } catch {
    return "";
  }
}

async function originUrl(repo) {
  return remoteUrl(repo, "origin");
}

async function currentBranch(repo) {
  const name = (await git(repo, ["branch", "--show-current"])).stdout.trim();
  return name;
}

async function assertClean(repo) {
  const text = (await git(repo, ["status", "--porcelain"])).stdout.trim();
  if (text) throw new Error("工作区有未提交改动，请先提交");
}

async function assertBranch(repo) {
  const name = await currentBranch(repo);
  if (!name) throw new Error("先检出一个分支");
  return name;
}

function parseStatus(text) {
  const changes = [];
  const seen = new Set();
  for (const raw of String(text || "").split(/\r?\n/)) {
    if (!raw.trim() || raw.length < 4) continue;
    const index = raw[0];
    const worktree = raw[1];
    let file = raw.slice(3);
    if (file.includes(" -> ")) file = file.split(" -> ").pop();
    if (file.startsWith('"') && file.endsWith('"')) {
      try {
        file = JSON.parse(file);
      } catch {
        file = file.slice(1, -1);
      }
    }
    file = toPosix(file);
    if (!file || seen.has(file)) continue;
    seen.add(file);
    changes.push({ path: file, index, worktree });
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return changes;
}

function isConflict(change) {
  if (!change) return false;
  const x = change.index || "";
  const y = change.worktree || "";
  return x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D");
}

function isStaged(change) {
  return Boolean(change) && !isConflict(change) && "MADRC".includes(change.index);
}

function isUnstaged(change) {
  if (!change) return false;
  if (isConflict(change)) return true;
  return change.worktree === "?" || "MADRC".includes(change.worktree);
}

async function readStatus(repo) {
  const text = (await git(repo, ["status", "--porcelain=v1", "-uall"])).stdout;
  return parseStatus(text);
}

function parseStatusZ(text) {
  const parts = String(text || "").split("\0");
  const entries = [];
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec || rec.length < 4) continue;
    const code = rec.slice(0, 2);
    const first = toPosix(rec.slice(3));
    // git status -z 的重命名和复制是 XY 新路径\0旧路径\0
    const renamed = code[0] === "R" || code[0] === "C" || code[1] === "R" || code[1] === "C";
    if (renamed) {
      const orig = toPosix(parts[i + 1] || "");
      i += 1;
      entries.push({ code, path: first, orig, untracked: false });
      continue;
    }
    entries.push({ code, path: first, orig: "", untracked: code === "??" });
  }
  return entries;
}

async function statusEntries(repo) {
  const text = (await git(repo, ["status", "--porcelain=v1", "-z", "-uall"])).stdout;
  return parseStatusZ(text);
}

function insideRepo(repo, rel) {
  const abs = path.resolve(repo, ...String(rel).split("/"));
  if (!isInside(path.resolve(repo), abs)) throw new Error("文件路径不对");
  return abs;
}

function removeWorktreeFile(repo, rel) {
  const abs = insideRepo(repo, rel);
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return;
  }
  if (st.isDirectory()) throw new Error("只能回滚文件");
  fs.unlinkSync(abs);
}

async function branches(repo, current) {
  let text = "";
  try {
    text = (
      await git(repo, [
        "for-each-ref",
        "--format=%(refname)%00%(upstream:short)%00%(upstream:track)%00%(HEAD)%00%(objectname)",
        "refs/heads",
        "refs/remotes",
      ])
    ).stdout;
  } catch {
    text = (
      await git(repo, ["for-each-ref", "--format=%(refname)%00%00%00%(HEAD)%00%(objectname)", "refs/heads", "refs/remotes"])
    ).stdout;
  }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [ref, upstream, track, head, objectname] = line.split("\0");
    if (!ref) continue;
    const commitSha = (objectname || "").trim();
    if (ref.startsWith("refs/heads/")) {
      const name = ref.slice("refs/heads/".length);
      const counts = parseTrack(upstream, track);
      out.push({
        name,
        remote: false,
        current: head === "*" || Boolean(current && name === current),
        upstream: upstream || "",
        ahead: counts.ahead,
        behind: counts.behind,
        sha: commitSha,
      });
    } else if (ref.startsWith("refs/remotes/")) {
      const name = ref.slice("refs/remotes/".length);
      if (isRemoteHead(name)) continue;
      out.push({ name, remote: true, current: false, upstream: "", ahead: null, behind: null, sha: commitSha });
    }
  }
  out.sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    if (a.remote !== b.remote) return a.remote ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
  return out;
}

async function readStatusWithBranch(repo) {
  const text = (await git(repo, ["status", "--porcelain=v1", "-b", "-uall"])).stdout;
  const lines = text.split(/\r?\n/);
  const headLine = lines[0] && lines[0].startsWith("## ") ? lines[0] : "";
  const header = headLine
    ? parseStatusHeader(headLine)
    : { branch: "", upstream: "", ahead: 0, behind: 0, detached: true };
  const changes = parseStatus(headLine ? lines.slice(1).join("\n") : text);
  return { ...header, changes };
}

function readMergeState(repo) {
  const { gitDir } = resolveGitDirs(repo);
  const mergeHeadPath = path.join(gitDir, "MERGE_HEAD");
  if (!fs.existsSync(mergeHeadPath)) return { merging: false, mergeMessage: "" };
  let mergeMessage = "";
  try {
    mergeMessage = fs.readFileSync(path.join(gitDir, "MERGE_MSG"), "utf8").trim();
  } catch {}
  return { merging: true, mergeMessage };
}

async function workspace(repo, id) {
  const [statusInfo, branchList, remotes, stashes, worktrees] = await Promise.all([
    readStatusWithBranch(repo),
    branches(repo, ""),
    listRemotes(repo),
    listStashes(repo),
    listWorktrees(repo),
  ]);
  const mergeState = readMergeState(repo);
  const branch = statusInfo.detached ? "" : statusInfo.branch;
  const detached = statusInfo.detached || !branch;
  if (!detached && branch) {
    for (const item of branchList) {
      if (!item.remote && item.name === branch) item.current = true;
    }
  }
  const activeBranchObj = !detached ? branchList.find((b) => !b.remote && b.name === branch) : null;
  const upstream = statusInfo.upstream || (activeBranchObj ? activeBranchObj.upstream : "");
  const ahead = statusInfo.upstream ? statusInfo.ahead : activeBranchObj?.ahead || 0;
  const behind = statusInfo.upstream ? statusInfo.behind : activeBranchObj?.behind || 0;
  const normalizedWorktrees = worktrees.map((wt) =>
    wt.isMain && !wt.branch && !wt.detached && wt.current ? { ...wt, branch, detached } : wt
  );
  const conflictCount = statusInfo.changes.filter(isConflict).length;
  return {
    id,
    branch,
    detached,
    upstream,
    ahead,
    behind,
    dirty: statusInfo.changes.length > 0,
    merging: mergeState.merging,
    mergeMessage: mergeState.mergeMessage,
    conflictCount,
    changes: statusInfo.changes,
    branches: branchList,
    branchTree: branchTree(branchList, { detached, current: branch }),
    remotes,
    stashes,
    worktrees: normalizedWorktrees,
  };
}

function logArgs(ref, limit) {
  const name = String(ref || "").trim();
  let scope = ["--all"];
  if (name === ":local") scope = ["--branches", "HEAD"];
  else if (name === ":remote") scope = ["--remotes"];
  else if (name) scope = [name];
  return [
    "log",
    ...scope,
    "--topo-order",
    "-n",
    String(Number(limit) + 1),
    "--pretty=format:%H%x1f%h%x1f%an%x1f%aI%x1f%D%x1f%P%x1f%s%x1e",
  ];
}

async function log(repo, max = 50, ref = "") {
  const limit = Math.min(Math.max(Number(max) || 50, 1), 500);
  const name = String(ref || "").trim();
  let checked = "";
  if (name === ":local" || name === ":remote") {
    checked = name;
  } else if (name) {
    checked = branchName(name);
    if (isRemoteHead(checked)) throw new Error("分支名不对");
  }
  const remotes = await listRemotes(repo);
  let text = "";
  try {
    text = (await git(repo, logArgs(checked, limit))).stdout;
  } catch (error) {
    if (!checked || checked === ":local" || checked === ":remote") return { commits: [], graph: [], truncated: false };
    const detail = scrub(error.message);
    if (/unknown revision|ambiguous argument|bad revision/i.test(detail)) throw new Error("没有这条分支");
    throw new Error(detail || "git 失败");
  }
  const records = [];
  for (const raw of text.split("\x1e")) {
    const record = raw.trim();
    if (!record) continue;
    const [full, shortSha, author, date, refs, parents, subject] = record.split("\x1f");
    if (!full) continue;
    records.push({
      sha: full.trim(),
      shortSha: (shortSha || full).trim().slice(0, 7),
      message: subject || "",
      author: author || "",
      date: (date || "").trim(),
      refs: decorateRefs(refs, remotes),
      parents: String(parents || "")
        .split(/\s+/)
        .map((item) => item.trim())
        .filter(Boolean),
    });
  }
  const truncated = records.length > limit;
  const commits = records.slice(0, limit);
  return {
    commits,
    truncated,
    graph: layout(commits.map((commit) => ({ sha: commit.sha, parents: commit.parents }))),
  };
}

function untrackedPatch(repo, rel) {
  const abs = path.join(repo, ...rel.split("/"));
  let buf;
  try {
    buf = fs.readFileSync(abs);
  } catch {
    return "";
  }
  if (buf.includes(0) || buf.length > 200000) {
    return `diff --git a/${rel} b/${rel}\nnew file mode 100644\nBinary files /dev/null and b/${rel} differ\n`;
  }
  const lines = buf.toString("utf8").replace(/\r\n/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const body = lines.map((line) => `+${line}`).join("\n");
  return `diff --git a/${rel} b/${rel}\nnew file mode 100644\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${lines.length} @@\n${body}\n`;
}

async function appendUntracked(repo, patch) {
  const extra = (await git(repo, ["ls-files", "--others", "--exclude-standard", "-z"])).stdout;
  let out = patch || "";
  for (const rel of extra.split("\0")) {
    if (!rel) continue;
    out += untrackedPatch(repo, toPosix(rel));
  }
  return out;
}

async function worktreePatch(repo) {
  const tracked = (await git(repo, ["diff", "--no-color", "HEAD"], { okCodes: [0, 1] })).stdout;
  return appendUntracked(repo, tracked);
}

async function unstagedPatch(repo) {
  const tracked = (await git(repo, ["diff", "--no-color"], { okCodes: [0, 1] })).stdout;
  return appendUntracked(repo, tracked);
}

function applySideNotes(file, scope) {
  if (!file || !file.side || file.side.binary) return;
  if (scope === "unstaged") {
    file.side.leftNote = file.status === "A" ? "暂存区没有" : "暂存区";
    file.side.rightNote = file.status === "D" ? "工作区已删除" : "工作区";
  } else if (scope === "staged") {
    file.side.leftNote = file.status === "A" ? "HEAD 没有" : "HEAD";
    file.side.rightNote = file.status === "D" ? "暂存区已删除" : "暂存区";
  }
}

async function scopedDiff(repo, scope, rel) {
  const fileRel = filePath(rel);
  const changes = await readStatus(repo);
  const entry = changes.find((item) => item.path === fileRel);
  if (!entry) throw new Error(`这个文件没有改动：${fileRel}`);
  let patch = "";
  if (scope === "unstaged") {
    if (!isUnstaged(entry)) throw new Error(`这个文件没有未暂存的改动：${fileRel}`);
    if (entry.worktree === "?" || entry.index === "?") patch = untrackedPatch(repo, fileRel);
    else patch = (await git(repo, ["diff", "--no-color", "--", fileRel], { okCodes: [0, 1] })).stdout;
  } else {
    if (!isStaged(entry)) throw new Error(`这个文件没有已暂存的改动：${fileRel}`);
    patch = (await git(repo, ["diff", "--cached", "--no-color", "--", fileRel], { okCodes: [0, 1] })).stdout;
  }
  let truncated = false;
  if (patch.length > 500000) {
    patch = patch.slice(0, 500000);
    truncated = true;
  }
  const capped = diff.capFiles(diff.parse(patch), truncated);
  const matched = capped.files.filter((file) => file.path === fileRel);
  const shown = matched.length ? matched : capped.files.slice(0, 1);
  for (const file of shown) {
    file.side = diff.sideBySide(file);
    applySideNotes(file, scope);
  }
  return {
    rev: "",
    scope,
    file: fileRel,
    hints: diff.summarize(shown, { truncated: capped.truncated }),
    files: shown,
  };
}

async function commitPatch(repo, rev) {
  const id = sha(rev);
  try {
    return (await git(repo, ["show", "-m", "--first-parent", "--format=", "--no-color", id], { okCodes: [0, 1] })).stdout;
  } catch {
    return (await git(repo, ["show", "--format=", "--no-color", "--root", id], { okCodes: [0, 1] })).stdout;
  }
}

async function parentCount(repo, rev) {
  try {
    const text = (await git(repo, ["rev-list", "--parents", "-n", "1", sha(rev)])).stdout.trim();
    const parts = text.split(/\s+/);
    return Math.max(0, parts.length - 1);
  } catch {
    return 0;
  }
}

async function contains(repo, rev, target) {
  if (!target) return false;
  try {
    await git(repo, ["merge-base", "--is-ancestor", sha(rev), target]);
    return true;
  } catch {
    return false;
  }
}

function unquoteGit(raw) {
  let text = String(raw || "").trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      text = JSON.parse(text);
    } catch {
      text = text.slice(1, -1);
    }
  }
  return text.replace(/\\/g, "/");
}

function numstatPath(raw) {
  const text = unquoteGit(raw);
  const brace = /^(.*)\{(.*?) => (.*?)\}(.*)$/.exec(text);
  if (brace) return `${brace[1]}${brace[3]}${brace[4]}`.replace(/\/{2,}/g, "/");
  const arrow = text.lastIndexOf(" => ");
  if (arrow !== -1) return text.slice(arrow + 4);
  return text;
}

function statusHints(status, binary) {
  if (binary) return ["二进制文件，只能整文件拣选"];
  if (status === "A") return ["新文件"];
  if (status === "D") return ["删除文件"];
  if (status === "R") return ["重命名"];
  if (status === "C") return ["复制"];
  return [];
}

function parseShowList(text) {
  const files = [];
  const stats = new Map();
  for (const line of String(text || "").replace(/\r\n/g, "\n").split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length >= 3 && /^(?:\d+|-)$/.test(parts[0]) && /^(?:\d+|-)$/.test(parts[1])) {
      const rel = numstatPath(parts.slice(2).join("\t"));
      if (!rel) continue;
      stats.set(rel, {
        additions: parts[0] === "-" ? 0 : Number(parts[0]),
        deletions: parts[1] === "-" ? 0 : Number(parts[1]),
        binary: parts[0] === "-" && parts[1] === "-",
      });
      continue;
    }
    if (parts.length < 2 || !/^[ACDMRTUXB]/.test(parts[0])) continue;
    const status = parts[0][0];
    const rel = unquoteGit((status === "R" || status === "C") && parts.length >= 3 ? parts[2] : parts[1]);
    if (!rel || files.some((file) => file.path === rel)) continue;
    files.push({
      path: rel,
      status,
      binary: false,
      additions: 0,
      deletions: 0,
      hunks: [],
      hints: [],
    });
  }
  return { files, stats };
}

function applyNumstat(files, stats) {
  for (const file of files) {
    const stat = stats.get(file.path);
    if (stat) {
      file.additions = stat.additions;
      file.deletions = stat.deletions;
      file.binary = stat.binary;
    }
    file.hints = statusHints(file.status, file.binary);
  }
}

async function showFormat(repo, rev, before, after = []) {
  const id = sha(rev);
  try {
    return (await git(repo, ["show", "-m", "--first-parent", ...before, "--format=", "--no-color", id, ...after], { okCodes: [0, 1] })).stdout;
  } catch {
    return (await git(repo, ["show", ...before, "--format=", "--no-color", "--root", id, ...after], { okCodes: [0, 1] })).stdout;
  }
}

async function showCommitFile(repo, shown, wanted) {
  let patch = await showFormat(repo, shown, [], ["--", wanted]);
  let truncated = false;
  if (patch.length > 500000) {
    patch = patch.slice(0, 500000);
    truncated = true;
  }
  const capped = diff.capFiles(diff.parse(patch), truncated);
  const detail = capped.files.find((file) => file.path === wanted) || capped.files[0] || null;
  return { detail, truncated: capped.truncated };
}

async function diffPage(repo, rev, target, extra) {
  const scope = extra && extra.scope;
  if (scope === "unstaged" || scope === "staged") return scopedDiff(repo, scope, extra.file || "");
  if (!rev) {
    const dirty = (await git(repo, ["status", "--porcelain"])).stdout.trim().length > 0;
    let patch = await worktreePatch(repo);
    let truncated = false;
    if (patch.length > 500000) {
      patch = patch.slice(0, 500000);
      truncated = true;
    }
    const capped = diff.capFiles(diff.parse(patch), truncated);
    for (const file of capped.files) file.side = diff.sideBySide(file);
    return {
      rev: "",
      hints: diff.summarize(capped.files, { dirty, truncated: capped.truncated }),
      files: capped.files,
    };
  }
  const checkedRev = sha(rev);
  const shown = /^[0-9a-f]{40}$/i.test(checkedRev)
    ? checkedRev
    : (await git(repo, ["rev-parse", checkedRev])).stdout.trim();
  let requestedFile = "";
  if (extra && extra.file) {
    try {
      requestedFile = filePath(extra.file);
    } catch {
      requestedFile = "";
    }
  }
  if (extra && extra.onlyFile && requestedFile) {
    const { detail, truncated } = await showCommitFile(repo, shown, requestedFile);
    return { rev: shown, file: requestedFile, detail, truncated };
  }
  const [listedText, statText, parents, onTarget, prefetched] = await Promise.all([
    showFormat(repo, shown, ["--name-status", "--numstat"]),
    showFormat(repo, shown, ["--numstat"]),
    parentCount(repo, shown),
    contains(repo, shown, target),
    requestedFile ? showCommitFile(repo, shown, requestedFile) : Promise.resolve(null),
  ]);
  const listed = parseShowList(listedText);
  const stats = parseShowList(statText).stats;
  for (const [key, value] of listed.stats) stats.set(key, value);
  const files = listed.files;
  applyNumstat(files, stats);
  let wanted = requestedFile;
  if (wanted && !files.some((file) => file.path === wanted)) wanted = "";
  if (!wanted && files.length) wanted = files[0].path;
  let truncated = false;
  if (wanted) {
    const loaded = wanted === requestedFile && prefetched ? prefetched : await showCommitFile(repo, shown, wanted);
    truncated = loaded.truncated;
    const detail = loaded.detail;
    const slot = files.find((file) => file.path === wanted);
    if (slot && detail) {
      slot.hunks = detail.hunks;
      slot.binary = Boolean(detail.binary || slot.binary);
      if (detail.hints && detail.hints.length) slot.hints = detail.hints;
      if (detail.status) slot.status = detail.status;
      if (!truncated) {
        slot.additions = detail.additions;
        slot.deletions = detail.deletions;
      }
    }
  }
  return {
    rev: shown,
    file: wanted,
    hints: diff.summarize(files, { parents, onTarget, truncated }),
    files,
  };
}

async function withAuth(repo, tokens, fn, remoteName = "origin") {
  const url = await remoteUrl(repo, remoteName);
  const auth = authFor(url, tokens);
  return fn(auth);
}

async function commitFiles(repo, id, text) {
  await assertBranch(repo);
  const changes = await readStatus(repo);
  if (!changes.some(isStaged)) throw new Error("没有已暂存的文件");
  await git(repo, ["commit", "-m", message(text)]);
  const head = (await git(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();
  return done(repo, id, `已提交 ${head}`);
}

async function chosenPaths(repo, files, mode) {
  if (!files || !files.length) throw new Error(mode === "stage" ? "先选择要暂存的文件" : "先选择要取消暂存的文件");
  const changes = await readStatus(repo);
  const paths = [];
  for (const file of files) {
    const rel = filePath(file);
    const entry = changes.find((item) => item.path === rel);
    if (!entry) throw new Error(`这个文件没有改动：${rel}`);
    if (isConflict(entry)) throw new Error(mode === "stage" ? `冲突文件不能暂存：${rel}` : `冲突文件不能取消暂存：${rel}`);
    if (mode === "unstage" && !isStaged(entry)) throw new Error(`这个文件不在暂存区：${rel}`);
    paths.push(rel);
  }
  return paths;
}

async function stageFiles(repo, id, files, options = {}) {
  const paths = await chosenPaths(repo, files, "stage");
  await git(repo, ["add", "--", ...paths]);
  const notice = paths.length > 1 ? `已暂存 ${paths.length} 个文件` : `已暂存 ${paths[0]}`;
  if (options.changesOnly) return { notice, changes: await readStatus(repo) };
  return done(repo, id, notice);
}

async function unstageFiles(repo, id, files, options = {}) {
  const paths = await chosenPaths(repo, files, "unstage");
  await git(repo, ["restore", "--staged", "--", ...paths]);
  const notice = paths.length > 1 ? `已取消暂存 ${paths.length} 个文件` : `已取消暂存 ${paths[0]}`;
  if (options.changesOnly) return { notice, changes: await readStatus(repo) };
  return done(repo, id, notice);
}

async function fetch(repo, id, tokens, options = {}) {
  const all = options.all === true;
  const prune = options.prune !== false;
  if (!all) await requireOrigin(repo);
  const args = ["fetch"];
  if (prune) args.push("--prune");
  args.push(all ? "--all" : "origin");
  await withAuth(repo, tokens, (auth) => git(repo, args, { ...auth, timeout: 90000 }));
  return done(repo, id, all ? "已获取全部远程更新" : "已获取远程更新");
}

async function pull(repo, id, tokens, options = {}) {
  await assertClean(repo);
  const branch = await assertBranch(repo);
  await requireOrigin(repo);
  const useRebase = options.rebase === true;
  try {
    await withAuth(repo, tokens, (auth) =>
      git(
        repo,
        useRebase ? ["pull", "--rebase", "origin", branch] : ["pull", "--no-rebase", "--no-edit", "origin", branch],
        { ...auth, timeout: 120000 }
      )
    );
  } catch (error) {
    await git(repo, [useRebase ? "rebase" : "merge", "--abort"]).catch(() => {});
    throw new Error(conflictText(useRebase ? "变基拉取" : "拉取", error.message));
  }
  return done(repo, id, useRebase ? "已变基拉取" : "已拉取");
}

async function push(repo, id, tokens, target = {}) {
  const explicitLocal = String(target.localBranch || "").trim();
  let sourceBranch = "";
  let refspec = "";
  if (explicitLocal) {
    sourceBranch = branchName(explicitLocal);
    if (!(await refExists(repo, `refs/heads/${sourceBranch}`))) {
      throw new Error(`没有本地分支：${sourceBranch}`);
    }
  } else {
    sourceBranch = await assertBranch(repo);
  }
  const remotes = await listRemotes(repo);
  const remoteName = String(target.remote || "origin").trim();
  if (!remoteName || remoteName.startsWith("-") || !remotes.includes(remoteName)) {
    throw new Error(remoteName === "origin" ? "还没有 origin 远程" : "没有这个远程");
  }
  const dest = branchName(target.branch || sourceBranch);
  refspec = explicitLocal ? `refs/heads/${sourceBranch}:refs/heads/${dest}` : `HEAD:refs/heads/${dest}`;
  try {
    await withAuth(
      repo,
      tokens,
      (auth) => git(repo, ["push", "-u", remoteName, refspec], { ...auth, timeout: 120000 }),
      remoteName
    );
  } catch (error) {
    throw new Error(scrub(error.message, tokens.githubToken || tokens.giteeToken) || "推送被拒绝");
  }
  const label = explicitLocal ? `已推送 ${sourceBranch} 到 ${remoteName}/${dest}` : `已推送到 ${remoteName}/${dest}`;
  return done(repo, id, label);
}

async function createBranch(repo, id, name) {
  const branch = branchName(name);
  await git(repo, ["switch", "-c", branch]);
  return done(repo, id, `已创建并检出 ${branch}`);
}

async function createBranchAt(repo, id, name, rev) {
  const branch = branchName(name);
  const commit = sha(rev);
  const head = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const current = await currentBranch(repo);
  try {
    await git(repo, ["rev-parse", "--verify", `${commit}^{commit}`]);
  } catch {
    throw new Error("没有这次提交");
  }
  try {
    await git(repo, ["branch", branch, commit]);
  } catch (error) {
    if (/already exists/i.test(error.message)) throw new Error("已经有这个分支");
    throw error;
  }
  const after = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const afterBranch = await currentBranch(repo);
  if (after !== head || afterBranch !== current) {
    await git(repo, ["switch", "--detach", head]).catch(() => {});
    if (current) await git(repo, ["switch", current]).catch(() => {});
    throw new Error("新建分支失败，已回到当前分支");
  }
  return done(repo, id, `已在这次提交上新建 ${branch}，当前分支没变`);
}

async function checkout(repo, id, name, options = {}) {
  const dirty = (await git(repo, ["status", "--porcelain"])).stdout.trim().length > 0;
  if (!dirty) {
    const landed = await switchTo(repo, name);
    return done(repo, id, `已检出 ${landed}`);
  }
  if (!options.stash) throw new Error("工作区有未提交改动，请先提交");
  const from = await currentBranch(repo);
  const fromSha = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const entry = await pushStash(repo, from || "游离 HEAD");
  let landed;
  try {
    landed = await switchTo(repo, name);
  } catch (error) {
    try {
      await returnTo(repo, from, fromSha);
      await applyStash(repo, entry);
    } catch {
      await cleanConflict(repo).catch(() => {});
    }
    throw error;
  }
  const applied = await applyStash(repo, entry);
  if (applied.conflict) return done(repo, id, "已切到目标分支，贮藏还原冲突已取消，贮藏还在，工作区是干净的");
  return done(repo, id, `已检出 ${landed}`);
}

async function deleteBranch(repo, id, name, options = {}) {
  const branch = branchName(name);
  if (await isRemoteBranch(repo, branch)) throw new Error("这里只删除本地分支");
  const current = await currentBranch(repo);
  if (branch === current) throw new Error("不能删除当前分支");
  const flag = options.force === true ? "-D" : "-d";
  try {
    await git(repo, ["branch", flag, branch]);
  } catch (error) {
    if (/not fully merged/i.test(error.message)) throw new Error("分支还没合并，不能删除");
    throw error;
  }
  return done(repo, id, `已删除 ${branch}`);
}

async function renameBranch(repo, id, from, to) {
  const oldName = branchName(from);
  const newName = branchName(to);
  if (oldName === newName) throw new Error("名字没有变");
  if (await isRemoteBranch(repo, oldName)) throw new Error("这里只改本地分支的名字");
  const current = await currentBranch(repo);
  const head = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  try {
    if (oldName === current) await git(repo, ["branch", "-m", newName]);
    else await git(repo, ["branch", "-m", oldName, newName]);
  } catch (error) {
    if (/already exists/i.test(error.message)) throw new Error("已经有这个分支");
    throw error;
  }
  const headNow = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  if (headNow !== head) throw new Error("改名失败，提交没有动");
  return done(repo, id, `已把 ${oldName} 改成 ${newName}`);
}

function parseConflictBlocks(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const blocks = [];
  let common = [];
  let i = 0;
  let id = 0;
  let hasMarkers = false;

  const flushCommon = () => {
    if (common.length) {
      blocks.push({ kind: "common", lines: common });
      common = [];
    }
  };

  while (i < lines.length) {
    if (lines[i].startsWith("<<<<<<<")) {
      const oursHead = lines[i].slice(7).trim();
      const ours = [];
      const theirs = [];
      let mode = "ours";
      let j = i + 1;
      let closed = false;
      let theirsHead = "";
      while (j < lines.length) {
        const line = lines[j];
        if (line.startsWith("|||||||") && mode === "ours") {
          mode = "base";
        } else if (line.startsWith("=======") && (mode === "ours" || mode === "base")) {
          mode = "theirs";
        } else if (line.startsWith(">>>>>>>") && mode === "theirs") {
          theirsHead = line.slice(7).trim();
          closed = true;
          break;
        } else if (mode === "ours") {
          ours.push(line);
        } else if (mode === "theirs") {
          theirs.push(line);
        }
        j += 1;
      }
      if (closed) {
        hasMarkers = true;
        flushCommon();
        blocks.push({ kind: "conflict", id: id++, oursHead, theirsHead, ours, theirs });
        i = j + 1;
        continue;
      }
    }
    common.push(lines[i]);
    i += 1;
  }
  flushCommon();
  return { eol, hasMarkers, blocks };
}

async function conflictDetail(repo, rel) {
  const fileRel = filePath(rel);
  const changes = await readStatus(repo);
  const entry = changes.find((item) => item.path === fileRel);
  if (!entry || !isConflict(entry)) throw new Error(`这个文件当前没有冲突：${fileRel}`);
  const code = `${entry.index}${entry.worktree}`;
  const oursDeleted = code === "DU" || code === "DD";
  const theirsDeleted = code === "UD" || code === "DD";
  const abs = insideRepo(repo, fileRel);
  let buf = null;
  try {
    buf = fs.readFileSync(abs);
  } catch {
    buf = null;
  }
  const binary = Boolean(buf && buf.includes(0));
  const text = !buf || binary ? "" : buf.toString("utf8");
  const parsed = !buf || binary ? { eol: "\n", hasMarkers: false, blocks: [] } : parseConflictBlocks(text);
  return {
    path: fileRel,
    code,
    oursDeleted,
    theirsDeleted,
    exists: Boolean(buf),
    binary,
    content: text,
    eol: parsed.eol,
    hasMarkers: parsed.hasMarkers,
    blocks: parsed.blocks,
  };
}

async function resolveConflict(repo, id, rel, options = {}) {
  const fileRel = filePath(rel);
  const changes = await readStatus(repo);
  const entry = changes.find((item) => item.path === fileRel);
  if (!entry || !isConflict(entry)) throw new Error(`这个文件当前没有冲突：${fileRel}`);
  const code = `${entry.index}${entry.worktree}`;
  const mode = String(options.mode || "").trim();

  if (mode === "ours") {
    if (code === "DU" || code === "DD") {
      await git(repo, ["rm", "-f", "--", fileRel]);
    } else {
      await git(repo, ["checkout", "--ours", "--", fileRel]);
      await git(repo, ["add", "--", fileRel]);
    }
    return done(repo, id, `已保留当前分支版本：${fileRel}`);
  }
  if (mode === "theirs") {
    if (code === "UD" || code === "DD") {
      await git(repo, ["rm", "-f", "--", fileRel]);
    } else {
      await git(repo, ["checkout", "--theirs", "--", fileRel]);
      await git(repo, ["add", "--", fileRel]);
    }
    return done(repo, id, `已采用合入分支版本：${fileRel}`);
  }
  if (mode === "delete") {
    await git(repo, ["rm", "-f", "--", fileRel]);
    return done(repo, id, `已删除冲突文件：${fileRel}`);
  }
  if (mode === "content") {
    const text = String(options.content ?? "");
    const hasLeftover = /^(<<<<<<< |=======$|>>>>>>> )/m.test(text.replace(/\r\n/g, "\n"));
    if (hasLeftover && !options.allowMarkers) {
      throw new Error("文件中仍有未处理的冲突标记（<<<<<<< / ======= / >>>>>>>）");
    }
    const abs = insideRepo(repo, fileRel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text, "utf8");
    await git(repo, ["add", "--", fileRel]);
    return done(repo, id, `已解决冲突并暂存：${fileRel}`);
  }
  throw new Error("未知的冲突解决方式");
}

async function mergeAbort(repo, id) {
  if (!readMergeState(repo).merging) throw new Error("当前没有进行中的合并");
  await git(repo, ["merge", "--abort"]).catch(() => git(repo, ["reset", "--merge"]));
  return done(repo, id, "已取消合并并恢复原状");
}

async function mergeContinue(repo, id, rawMessage) {
  const mergeState = readMergeState(repo);
  if (!mergeState.merging) throw new Error("当前没有进行中的合并");
  const changes = await readStatus(repo);
  const left = changes.filter(isConflict);
  if (left.length) throw new Error(`还有 ${left.length} 个冲突文件未解决，请先解决全部冲突`);
  const text = String(rawMessage || "").trim() || mergeState.mergeMessage || "Merge branch";
  await git(repo, ["commit", "-m", message(text)]);
  return done(repo, id, "已完成合并提交");
}

async function merge(repo, id, branch, options = {}) {
  const name = branchName(branch);
  await assertClean(repo);
  const current = await assertBranch(repo);
  if (name === current) throw new Error("不能合并当前分支");
  try {
    await git(repo, ["merge", "--no-edit", name]);
  } catch (error) {
    if (options.keepConflicts && readMergeState(repo).merging) {
      const ws = await workspace(repo, id);
      const count = ws.conflictCount || 0;
      if (count > 0) {
        return {
          conflict: true,
          notice: `合并产生 ${count} 个冲突文件，请在工作区逐个解决后完成合并`,
          workspace: ws,
        };
      }
    }
    await git(repo, ["merge", "--abort"]).catch(() => git(repo, ["reset", "--hard", "HEAD"]));
    throw new Error(conflictText("合并", error.message));
  }
  return done(repo, id, `已合并 ${name}`);
}

async function rebase(repo, id, onto) {
  const name = branchName(onto);
  await assertClean(repo);
  const current = await assertBranch(repo);
  if (name === current) throw new Error("不能变基到当前分支");
  try {
    await git(repo, ["rebase", name]);
  } catch (error) {
    await git(repo, ["rebase", "--abort"]).catch(() => git(repo, ["reset", "--hard", "HEAD"]));
    throw new Error(conflictText("变基", error.message));
  }
  return done(repo, id, `已变基到 ${name}`);
}

async function cherryPick(repo, id, rev, target) {
  const commit = sha(rev);
  await assertClean(repo);
  const current = await assertBranch(repo);
  const landed = !target || target === current ? current : await switchTo(repo, target);
  try {
    await git(repo, ["cherry-pick", commit]);
  } catch (error) {
    await git(repo, ["cherry-pick", "--abort"]).catch(() => git(repo, ["reset", "--hard", "HEAD"]));
    if (landed !== current) await git(repo, ["switch", current]).catch(() => {});
    throw new Error(conflictText("拣选", error.message));
  }
  if (landed !== current) await git(repo, ["switch", current]);
  const shortSha = commit.slice(0, 7);
  const notice = landed === current ? `已拣选 ${shortSha}` : `已拣选 ${shortSha} 到 ${landed}，当前仍在 ${current}`;
  return done(repo, id, notice);
}

async function cherryPickPartial(repo, id, rev, target, picks, text) {
  const commit = sha(rev);
  const selectedPicks = (picks || [])
    .filter((pick) => pick && pick.file)
    .map((pick) => ({ file: filePath(pick.file), index: Number(pick.index) }));
  if (!selectedPicks.length) throw new Error("先勾选要拣选的片段");
  await assertClean(repo);
  const current = await assertBranch(repo);
  const patch = diff.select(await commitPatch(repo, commit), selectedPicks);
  if (!patch.trim()) throw new Error("没有可拣选的片段");
  const landed = !target || target === current ? current : await switchTo(repo, target);
  const file = path.join(os.tmpdir(), `local-git-${process.pid}-${Date.now()}.patch`);
  try {
    fs.writeFileSync(file, patch);
    await git(repo, ["apply", "--index", "--whitespace=nowarn", file]);
    const msg = text && String(text).trim() ? message(text) : `拣选 ${commit.slice(0, 7)} 的部分改动`;
    await git(repo, ["commit", "-m", msg]);
  } catch (error) {
    await git(repo, ["reset", "--hard", "HEAD"]).catch(() => {});
    await git(repo, ["clean", "-fd"]).catch(() => {});
    if (landed !== current) await git(repo, ["switch", current]).catch(() => {});
    throw error.message && /nothing to commit|无文件要提交|nothing added/.test(error.message)
      ? new Error("这些片段在目标分支上没有产生改动")
      : error;
  } finally {
    fs.rmSync(file, { force: true });
  }
  if (landed !== current) await git(repo, ["switch", current]);
  let notice = `已把 ${selectedPicks.length} 个片段拣选到 ${landed}`;
  if (landed !== current) notice += `，当前仍在 ${current}`;
  return done(repo, id, notice);
}

async function listRemotes(repo) {
  const map = readConfigRemotes(repo);
  if (map) {
    return [...map.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
  }
  try {
    const text = (await git(repo, ["remote"])).stdout;
    return text
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
  } catch {
    return [];
  }
}

async function refExists(repo, ref) {
  try {
    await git(repo, ["show-ref", "--verify", "--quiet", ref]);
    return true;
  } catch {
    return false;
  }
}

async function isRemoteBranch(repo, branch) {
  const remote = (await listRemotes(repo)).find((item) => branch.startsWith(`${item}/`));
  if (!remote) return false;
  return refExists(repo, `refs/remotes/${branch}`);
}

async function switchTo(repo, name) {
  const branch = branchName(name);
  const remote = (await listRemotes(repo)).find((item) => branch.startsWith(`${item}/`));
  if (remote && (await refExists(repo, `refs/remotes/${branch}`))) {
    const localName = branchName(branch.slice(remote.length + 1));
    if (await refExists(repo, `refs/heads/${localName}`)) await git(repo, ["switch", localName]);
    else await git(repo, ["switch", "--track", branch]);
    return localName;
  }
  await git(repo, ["switch", branch]);
  return branch;
}

async function listStashes(repo) {
  if (!mightHaveStashes(repo)) return [];
  let text = "";
  try {
    text = (await git(repo, ["stash", "list", "--format=%gd%x1f%H%x1f%s"])).stdout;
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const bits = line.split("\x1f");
    const selector = bits[0] || "";
    const id = bits[1] || "";
    const messageText = bits.slice(2).join("\x1f");
    if (!/^stash@\{\d{1,6}\}$/.test(selector)) continue;
    if (!/^[0-9a-f]{7,40}$/i.test(id)) continue;
    out.push({ id, selector, message: messageText || "" });
  }
  return out;
}

async function resolveStash(repo, raw) {
  const id = stashRef(raw);
  const list = await listStashes(repo);
  const found = list.filter((item) => item.id === id || item.selector === id || (id.length >= 7 && item.id.startsWith(id)));
  if (found.length !== 1) throw new Error("没有这条贮藏");
  if (!/^stash@\{\d{1,6}\}$/.test(found[0].selector)) throw new Error("贮藏编号不对");
  return found[0];
}

async function pushStash(repo, label) {
  const before = new Set((await listStashes(repo)).map((item) => item.id));
  await git(repo, ["stash", "push", "-u", "-m", `从 ${label} 检出前`]);
  const created = (await listStashes(repo)).find((item) => !before.has(item.id));
  if (!created) throw new Error("贮藏失败，没有切换");
  return created;
}

async function cleanConflict(repo) {
  await git(repo, ["reset", "--hard", "HEAD"]).catch(() => {});
  let left = (await git(repo, ["status", "--porcelain"])).stdout.trim();
  if (left) {
    await git(repo, ["clean", "-fd"]).catch(() => {});
    left = (await git(repo, ["status", "--porcelain"])).stdout.trim();
  }
  if (left) throw new Error("贮藏还原冲突已取消，但工作区仍不干净");
}

async function applyStash(repo, entry) {
  const current = await resolveStash(repo, entry.id);
  try {
    await git(repo, ["stash", "apply", current.selector]);
  } catch {
    await cleanConflict(repo);
    return { conflict: true };
  }
  const text = (await git(repo, ["status", "--porcelain"])).stdout;
  const conflicted = text.split(/\r?\n/).some((line) => line.length >= 2 && (line[0] === "U" || line[1] === "U"));
  if (conflicted) {
    await cleanConflict(repo);
    return { conflict: true };
  }
  const again = await resolveStash(repo, entry.id);
  await git(repo, ["stash", "drop", again.selector]);
  return { conflict: false };
}

async function returnTo(repo, from, fromSha) {
  try {
    const now = await currentBranch(repo);
    const nowSha = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
    if (from) {
      if (now !== from) await git(repo, ["switch", from]);
    } else if (nowSha !== fromSha) await git(repo, ["switch", "--detach", fromSha]);
  } catch {
    await git(repo, ["merge", "--abort"]).catch(() => {});
    await git(repo, ["rebase", "--abort"]).catch(() => {});
    await git(repo, ["cherry-pick", "--abort"]).catch(() => {});
    await git(repo, ["reset", "--hard", fromSha]).catch(() => {});
    if (from) await git(repo, ["switch", from]).catch(() => {});
    await git(repo, ["clean", "-fd"]).catch(() => {});
    const left = (await git(repo, ["status", "--porcelain"])).stdout.trim();
    if (left) throw new Error("切回原分支失败");
  }
}

async function createStash(repo, id, note) {
  const changes = await readStatus(repo);
  if (!changes.length) throw new Error("工作区是干净的，没有可贮藏的改动");
  const text = String(note || "").replace(/\r?\n/g, " ").trim();
  const label = text ? text.slice(0, 120) : `手动贮藏 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
  await git(repo, ["stash", "push", "-u", "-m", label]);
  return done(repo, id, "已贮藏当前改动");
}

async function applyStashAction(repo, id, raw) {
  await assertClean(repo);
  const entry = await resolveStash(repo, raw);
  const applied = await applyStash(repo, entry);
  if (applied.conflict) return done(repo, id, "贮藏还原冲突已取消，贮藏还在，工作区是干净的");
  return done(repo, id, "已还原贮藏");
}

async function dropStash(repo, id, raw) {
  const entry = await resolveStash(repo, raw);
  await git(repo, ["stash", "drop", entry.selector]);
  return done(repo, id, "已丢弃贮藏");
}

async function showStash(repo, raw) {
  const entry = await resolveStash(repo, raw);
  let patch = "";
  try {
    patch = (await git(repo, ["stash", "show", "-p", "--no-color", entry.selector], { okCodes: [0, 1] })).stdout;
  } catch {
    throw new Error("打不开这条贮藏的差异");
  }
  const capped = diff.capFiles(diff.parse(patch), false);
  for (const file of capped.files) file.side = diff.sideBySide(file);
  return {
    id: entry.id,
    message: entry.message,
    hints: diff.summarize(capped.files),
    files: capped.files,
  };
}

async function restoreOne(repo, entry) {
  if (entry.untracked) {
    removeWorktreeFile(repo, entry.path);
    return;
  }
  if (entry.orig) {
    await git(repo, ["restore", "--source=HEAD", "--worktree", "--staged", "--", entry.orig]);
    try {
      await git(repo, ["restore", "--source=HEAD", "--worktree", "--staged", "--", entry.path]);
    } catch {
      removeWorktreeFile(repo, entry.path);
    }
    return;
  }
  try {
    await git(repo, ["restore", "--source=HEAD", "--worktree", "--staged", "--", entry.path]);
  } catch (error) {
    if (entry.code.includes("A")) {
      await git(repo, ["reset", "-q", "HEAD", "--", entry.path]).catch(() => {});
      removeWorktreeFile(repo, entry.path);
      return;
    }
    throw error;
  }
}

async function restoreFiles(repo, id, files, options = {}) {
  if (!files || !files.length) throw new Error("先选择要回滚的文件");
  const entries = await statusEntries(repo);
  const picked = [];
  const seen = new Set();
  for (const file of files) {
    const rel = filePath(file);
    const entry = entries.find((item) => item.path === rel || item.orig === rel);
    if (!entry) throw new Error(`这个文件没有改动：${rel}`);
    const key = `${entry.orig}\0${entry.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(entry);
  }
  for (const entry of picked) await restoreOne(repo, entry);
  const notice = picked.length > 1 ? `已回滚 ${picked.length} 个文件` : `已回滚 ${picked[0].path}`;
  if (options.changesOnly) return { notice, changes: await readStatus(repo) };
  return done(repo, id, notice);
}

async function applyReversePatch(repo, rel, patchText) {
  const abs = insideRepo(repo, filePath(rel));
  let existed = false;
  let before = null;
  try {
    const st = fs.lstatSync(abs);
    if (!st.isDirectory()) {
      existed = true;
      before = fs.readFileSync(abs);
    }
  } catch {
    existed = false;
  }
  const file = path.join(os.tmpdir(), `local-git-hunk-${process.pid}-${Date.now()}.patch`);
  try {
    fs.writeFileSync(file, patchText);
    await git(repo, ["apply", "-R", "--whitespace=nowarn", file]);
  } catch {
    try {
      if (existed) fs.writeFileSync(abs, before);
      else removeWorktreeFile(repo, rel);
      for (const rej of [abs + ".rej", path.join(repo, path.basename(abs) + ".rej")]) {
        if (fs.existsSync(rej)) fs.unlinkSync(rej);
      }
    } catch {
      /* 还原字节失败时仍把 apply 的错误抛出去 */
    }
    throw new Error("这段回滚失败，文件已还原");
  } finally {
    fs.rmSync(file, { force: true });
  }
}

async function restoreHunk(repo, id, file, index, options = {}) {
  const rel = filePath(file);
  const hunk = Number(index);
  if (!Number.isInteger(hunk) || hunk < 0) throw new Error("没有这段差异");
  const entries = await statusEntries(repo);
  if (!entries.some((entry) => entry.path === rel || entry.orig === rel)) throw new Error(`这个文件没有改动：${rel}`);
  const patchText = diff.select(await unstagedPatch(repo), [{ file: rel, index: hunk }]);
  if (!patchText.trim()) throw new Error("没有这段差异");
  await applyReversePatch(repo, rel, patchText);
  const notice = `已回滚 ${rel} 的一个 hunk`;
  if (options.changesOnly) return { notice, changes: await readStatus(repo) };
  return done(repo, id, notice);
}

async function requireOrigin(repo) {
  if (!(await originUrl(repo))) throw new Error("还没有 origin 远程");
}

async function done(repo, id, notice) {
  return { notice, workspace: await workspace(repo, id) };
}

function conflictText(action, detail) {
  if (/conflict/i.test(detail || "")) return `${action}冲突，已取消`;
  return detail || `${action}没有完成，已取消`;
}

const RANGE_FORMAT = "--pretty=format:%H%x1f%h%x1f%an%x1f%aI%x1f%P%x1f%s%x1e";
const CONTINUOUS = "只能从最新一笔往下连续选，中间不能空";
const SQUASH_REASON = "当前分支上至少要有两笔自己的提交才能合成";
const REPLAY_REASON = "没有可以接过去的提交。当前分支的改动目标里都有了。";
function parseRangeText(text) {
  const records = [];
  for (const raw of String(text || "").split("\x1e")) {
    const record = raw.trim();
    if (!record) continue;
    const parts = record.split("\x1f");
    const full = (parts[0] || "").trim();
    if (!/^[0-9a-f]{7,40}$/i.test(full)) continue;
    const parents = String(parts[4] || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    records.push({
      sha: full,
      shortSha: (parts[1] || full).trim().slice(0, 7),
      author: (parts[2] || "").trim(),
      date: (parts[3] || "").trim(),
      parents,
      parentCount: parents.length,
      message: parts.slice(5).join("\x1f"),
    });
  }
  return records;
}

function publicCommit(record) {
  return {
    sha: record.sha,
    shortSha: record.shortSha,
    message: record.message,
    author: record.author,
    date: record.date,
    parentCount: record.parentCount,
    onRemote: Boolean(record.onRemote),
  };
}

async function upstreamShort(repo) {
  try {
    const name = (await git(repo, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim();
    if (!name || name === "@{upstream}") return "";
    return name;
  } catch {
    return "";
  }
}

async function localBranchNames(repo) {
  const text = (await git(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])).stdout;
  return text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

async function markOnRemote(repo, commits) {
  if (!commits.length) return;
  let upstream = "";
  try {
    upstream = (await git(repo, ["rev-parse", "--verify", "@{upstream}"])).stdout.trim();
  } catch {
    upstream = "";
  }
  if (!upstream) {
    for (const commit of commits) commit.onRemote = false;
    return;
  }
  for (const commit of commits) commit.onRemote = await contains(repo, commit.sha, "@{upstream}");
}

async function describeCommits(repo, shas) {
  if (!shas.length) return [];
  const text = (await git(repo, ["log", "--no-walk", RANGE_FORMAT, ...shas])).stdout;
  const bySha = new Map(parseRangeText(text).map((record) => [record.sha, record]));
  return shas.map((id) => bySha.get(id)).filter(Boolean);
}

async function squashCandidates(repo) {
  const branch = await assertBranch(repo);
  const upstream = await upstreamShort(repo);
  const excluded = (await localBranchNames(repo)).filter((name) => name !== branch && name !== upstream);
  const args = ["log", "--first-parent", "-n", "31", RANGE_FORMAT, "HEAD"];
  if (excluded.length) args.push("--not", ...excluded);
  let records = [];
  try {
    records = parseRangeText((await git(repo, args)).stdout);
  } catch {
    records = [];
  }
  const kept = [];
  for (const record of records) {
    if (record.parentCount < 1) break;
    if (kept.length >= 30) break;
    kept.push(record);
  }
  const own = records.filter((record) => record.parentCount >= 1);
  return { commits: kept, truncated: own.length > 30 };
}

async function historyRange(repo, mode, onto, rev) {
  const kind = String(mode || "").trim();
  if (kind === "squash") {
    const found = await squashCandidates(repo);
    await markOnRemote(repo, found.commits);
    if (found.commits.length < 2) {
      return { mode: "squash", onto: "", commits: [], reason: SQUASH_REASON, truncated: false, hasMerges: false };
    }
    return {
      mode: "squash",
      onto: "",
      commits: found.commits.map(publicCommit),
      reason: "",
      truncated: found.truncated,
      hasMerges: false,
    };
  }
  if (kind === "replay") return replayRange(repo, onto);
  if (kind === "from") return fromRange(repo, rev);
  throw new Error("范围不对");
}

async function replayRange(repo, onto) {
  const name = branchName(onto);
  const current = await assertBranch(repo);
  if (name === current) throw new Error("不能变基到当前分支");
  let oldestFirst = [];
  let mergeText = "";
  try {
    oldestFirst = (await git(repo, ["rev-list", "--reverse", "--no-merges", `${name}..HEAD`])).stdout
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
    mergeText = (await git(repo, ["rev-list", "--merges", `${name}..HEAD`])).stdout.trim();
  } catch {
    throw new Error("没有这个分支");
  }
  const hasMerges = Boolean(mergeText);
  if (!oldestFirst.length) {
    return { mode: "replay", onto: name, commits: [], reason: REPLAY_REASON, truncated: false, hasMerges };
  }
  const truncated = oldestFirst.length > 30;
  const newestFirst = oldestFirst.slice().reverse().slice(0, 30);
  const commits = await describeCommits(repo, newestFirst);
  await markOnRemote(repo, commits);
  return { mode: "replay", onto: name, commits: commits.map(publicCommit), reason: "", truncated, hasMerges };
}

async function fromRange(repo, rev) {
  await assertBranch(repo);
  const commit = sha(rev);
  let full = "";
  try {
    full = (await git(repo, ["rev-parse", "--verify", `${commit}^{commit}`])).stdout.trim();
  } catch {
    throw new Error("没有这次提交");
  }
  const chain = (await git(repo, ["rev-list", "--first-parent", "HEAD"])).stdout
    .split(/\r?\n/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (!chain.includes(full.toLowerCase())) {
    return { mode: "from", rev: full, commits: [], reason: "这次提交不在当前分支上", truncated: false, hasMerges: false, root: false };
  }
  let parent = "";
  try {
    parent = (await git(repo, ["rev-parse", "--verify", `${full}^`])).stdout.trim();
  } catch {
    parent = "";
  }
  const spec = parent ? `${parent}..HEAD` : "HEAD";
  const oldestFirst = (await git(repo, ["rev-list", "--reverse", spec])).stdout
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
  const mergeText = (await git(repo, ["rev-list", "--merges", spec])).stdout.trim();
  const truncated = oldestFirst.length > 30;
  const newestFirst = oldestFirst.slice().reverse().slice(0, 30);
  const commits = await describeCommits(repo, newestFirst);
  await markOnRemote(repo, commits);
  return {
    mode: "from",
    rev: full,
    commits: commits.map(publicCommit),
    reason: oldestFirst.length ? "" : "没有需要变基的提交",
    truncated,
    hasMerges: Boolean(mergeText),
    root: !parent,
  };
}

async function rebaseFrom(repo, id, rev, onto) {
  const name = branchName(onto);
  await assertClean(repo);
  const branch = await assertBranch(repo);
  if (name === branch) throw new Error("不能变基到当前分支");
  const preview = await fromRange(repo, rev);
  if (preview.reason) throw new Error(preview.reason);
  const oldHead = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const heads = await localHeadMap(repo);
  let parent = "";
  try {
    parent = (await git(repo, ["rev-parse", "--verify", `${preview.rev}^`])).stdout.trim();
  } catch {
    parent = "";
  }
  const args = parent ? ["rebase", "--onto", name, parent] : ["rebase", "--onto", name, "--root"];
  try {
    await git(repo, args);
  } catch (error) {
    const ok = await restoreHard(repo, oldHead, branch, heads);
    if (!ok) throw new Error("从这里变基没有完成，已回到操作前");
    if (/up to date/i.test(error.message || "")) throw new Error("这些提交目标里都有了");
    if (/conflict/i.test(error.message || "")) throw new Error("变基冲突，已取消");
    throw new Error("从这里变基没有完成，已取消");
  }
  const headNow = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const branchNow = await currentBranch(repo);
  const headsNow = await localHeadMap(repo);
  const porcelain = (await git(repo, ["status", "--porcelain"])).stdout.trim();
  if (branchNow !== branch || porcelain || !otherHeadsSame(heads, headsNow, branch) || headsNow.get(`refs/heads/${branch}`) !== headNow || (await progressLeft(repo))) {
    await restoreHard(repo, oldHead, branch, heads);
    throw new Error("从这里变基没有完成，已回到操作前");
  }
  if (headNow === oldHead) throw new Error("这些提交目标里都有了");
  return done(repo, id, `已从 ${preview.rev.slice(0, 7)} 开始变基到 ${name}`);
}

async function localHeadMap(repo) {
  const text = (await git(repo, ["for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads"])).stdout;
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [ref, id] = line.split("\0");
    if (ref && id) map.set(ref, id.trim());
  }
  return map;
}

function otherHeadsSame(before, after, branch) {
  const ref = `refs/heads/${branch}`;
  if (!after.has(ref)) return false;
  const keys = new Set([...before.keys(), ...after.keys()]);
  for (const key of keys) {
    if (key === ref) continue;
    if (before.get(key) !== after.get(key)) return false;
  }
  return true;
}

async function findGitDir(repo) {
  try {
    const text = (await git(repo, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
    if (text) return text;
  } catch {
    /* 普通仓库用 .git */
  }
  return path.join(repo, ".git");
}

async function progressLeft(repo) {
  const dir = await findGitDir(repo);
  return ["CHERRY_PICK_HEAD", "MERGE_HEAD", "REBASE_HEAD", "rebase-merge", "rebase-apply", "sequencer"].some((name) =>
    fs.existsSync(path.join(dir, name))
  );
}

async function clearOps(repo) {
  await git(repo, ["cherry-pick", "--abort"]).catch(() => {});
  await git(repo, ["rebase", "--abort"]).catch(() => {});
  await git(repo, ["merge", "--abort"]).catch(() => {});
  await git(repo, ["cherry-pick", "--quit"]).catch(() => {});
  const dir = await findGitDir(repo);
  for (const name of ["CHERRY_PICK_HEAD", "MERGE_HEAD", "REBASE_HEAD", "rebase-merge", "rebase-apply", "sequencer"]) {
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
}

async function restoredOk(repo, oldHead, branch, heads) {
  const headNow = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const branchNow = await currentBranch(repo);
  const porcelain = (await git(repo, ["status", "--porcelain"])).stdout.trim();
  const headsNow = await localHeadMap(repo);
  return (
    headNow === oldHead &&
    branchNow === branch &&
    !porcelain &&
    headsNow.get(`refs/heads/${branch}`) === oldHead &&
    otherHeadsSame(heads, headsNow, branch) &&
    !(await progressLeft(repo))
  );
}

async function restoreHard(repo, oldHead, branch, heads) {
  await clearOps(repo);
  const now = await currentBranch(repo);
  if (now !== branch) await git(repo, ["switch", branch]).catch(() => {});
  await git(repo, ["reset", "--hard", oldHead]).catch(() => {});
  await git(repo, ["clean", "-fd"]).catch(() => {});
  if (await restoredOk(repo, oldHead, branch, heads)) return true;
  await clearOps(repo);
  if ((await currentBranch(repo)) !== branch) await git(repo, ["switch", branch]).catch(() => {});
  await git(repo, ["reset", "--hard", oldHead]).catch(() => {});
  await git(repo, ["clean", "-fd"]).catch(() => {});
  return restoredOk(repo, oldHead, branch, heads);
}

async function resolveWanted(repo, shas) {
  if (!Array.isArray(shas) || shas.length < 2) throw new Error(CONTINUOUS);
  const out = [];
  for (const item of shas) {
    let text = "";
    try {
      text = sha(item);
      out.push((await git(repo, ["rev-parse", "--verify", `${text}^{commit}`])).stdout.trim());
    } catch {
      throw new Error(CONTINUOUS);
    }
  }
  return out;
}

function matchesPrefix(chain, wanted) {
  if (wanted.length > chain.length) return false;
  for (let i = 0; i < wanted.length; i++) {
    if (chain[i].toLowerCase() !== wanted[i].toLowerCase()) return false;
  }
  return true;
}

async function squashTip(repo, id, shas, text) {
  await assertClean(repo);
  const branch = await assertBranch(repo);
  const msg = message(text);
  const wanted = await resolveWanted(repo, shas);
  const found = await squashCandidates(repo);
  const chain = found.commits.map((commit) => commit.sha);
  if (!matchesPrefix(chain, wanted)) throw new Error(CONTINUOUS);
  const selected = found.commits.slice(0, wanted.length);
  if (selected.some((commit) => commit.parentCount > 1)) throw new Error("这里面有合并提交，不能合成");
  const oldest = selected[selected.length - 1];
  if (!oldest || oldest.parentCount < 1 || !oldest.parents[0]) throw new Error(CONTINUOUS);
  const oldHead = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const heads = await localHeadMap(repo);
  const parent = oldest.parents[0];
  try {
    await git(repo, ["reset", "--soft", parent]);
    await git(repo, ["commit", "-m", msg]);
  } catch (error) {
    const ok = await restoreHard(repo, oldHead, branch, heads);
    if (!ok) throw new Error("合成失败，已回到操作前");
    if (/nothing to commit|无文件要提交|nothing added/.test(error.message || "")) throw new Error("合成失败，已回到操作前");
    throw new Error("合成失败，已回到操作前");
  }
  const headNow = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const branchNow = await currentBranch(repo);
  const headsNow = await localHeadMap(repo);
  const porcelain = (await git(repo, ["status", "--porcelain"])).stdout.trim();
  if (headNow === oldHead || branchNow !== branch || porcelain || !otherHeadsSame(heads, headsNow, branch) || headsNow.get(`refs/heads/${branch}`) !== headNow) {
    await restoreHard(repo, oldHead, branch, heads);
    throw new Error("合成失败，已回到操作前");
  }
  return done(repo, id, `已把 ${wanted.length} 笔合成一个`);
}

async function rebaseSquash(repo, id, onto, shas, text) {
  const name = branchName(onto);
  await assertClean(repo);
  const branch = await assertBranch(repo);
  if (name === branch) throw new Error("不能变基到当前分支");
  const msg = message(text);
  const wanted = await resolveWanted(repo, shas);
  let oldestFirst = [];
  try {
    oldestFirst = (await git(repo, ["rev-list", "--reverse", "--no-merges", `${name}..HEAD`])).stdout
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
  } catch {
    throw new Error("没有这个分支");
  }
  const newestFirst = oldestFirst.slice().reverse();
  if (!matchesPrefix(newestFirst, wanted)) throw new Error(CONTINUOUS);
  const prefix = oldestFirst.slice(0, oldestFirst.length - wanted.length);
  const suffix = oldestFirst.slice(oldestFirst.length - wanted.length);
  const oldHead = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const heads = await localHeadMap(repo);
  const fail = async (error) => {
    const ok = await restoreHard(repo, oldHead, branch, heads);
    if (!ok) throw new Error("接到后面没有完成，已取消");
    throw error;
  };
  try {
    await git(repo, ["reset", "--hard", name]);
    for (const commit of prefix) await git(repo, ["cherry-pick", commit]);
    for (const commit of suffix) {
      await git(repo, ["cherry-pick", "--no-commit", commit]);
      await git(repo, ["cherry-pick", "--quit"]).catch(() => {});
    }
    await git(repo, ["commit", "-m", msg]);
    await git(repo, ["cherry-pick", "--quit"]).catch(() => {});
  } catch (error) {
    const empty = /nothing to commit|无文件要提交|nothing added/.test(error.message || "");
    await fail(new Error(empty ? "接到目标上没有新的改动" : "接到后面没有完成，已取消"));
  }
  const headNow = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const branchNow = await currentBranch(repo);
  const headsNow = await localHeadMap(repo);
  const porcelain = (await git(repo, ["status", "--porcelain"])).stdout.trim();
  if (
    branchNow !== branch ||
    porcelain ||
    (await progressLeft(repo)) ||
    !otherHeadsSame(heads, headsNow, branch) ||
    headsNow.get(`refs/heads/${branch}`) !== headNow
  ) {
    await fail(new Error("接到后面没有完成，已取消"));
  }
  return done(repo, id, `已接到 ${name} 后面，并把 ${wanted.length} 笔合成一个`);
}

async function cloneRepo(parent, remote, tokens) {
  let folder = remote.name;
  let dest = path.join(parent, folder);
  if (fs.existsSync(dest)) {
    folder = `${remote.owner}-${remote.name}`;
    dest = path.join(parent, folder);
    if (fs.existsSync(dest)) throw new Error("这个目录里已经有同名仓库");
  }
  const auth = authFor(remote.url, tokens);
  await git(parent, ["clone", remote.url, folder], { ...auth, timeout: 180000 });
  return folder;
}

async function listWorktrees(repo) {
  if (!mightHaveLinkedWorktrees(repo)) {
    const real = realOrResolved(repo);
    return [
      {
        path: real,
        head: "",
        branch: "",
        detached: false,
        bare: false,
        locked: false,
        lockReason: "",
        prunable: false,
        pruneReason: "",
        isMain: true,
        name: path.basename(real),
        current: true,
      },
    ];
  }
  try {
    const out = (await git(repo, ["worktree", "list", "--porcelain"])).stdout;
    const here = normPath(realOrResolved(repo));
    return parseWorktreeList(out).map((item) => {
      const real = realOrResolved(item.path);
      return {
        ...item,
        path: real,
        name: path.basename(real),
        current: normPath(real) === here,
      };
    });
  } catch {
    return [];
  }
}

async function addWorktree(repo, destDir, options = {}) {
  const createBranch = options.createBranch === true;
  const branch = branchName(options.branch);
  if (fs.existsSync(destDir)) throw new Error("这个 Worktree 目录已经存在");
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  const args = ["worktree", "add"];
  if (createBranch) {
    args.push("-b", branch, destDir);
    const base = String(options.baseRef || "").trim();
    if (base) {
      if (/^[0-9a-f]{7,40}$/i.test(base)) args.push(sha(base));
      else args.push(branchName(base));
    }
  } else {
    args.push(destDir, branch);
  }
  await git(repo, args, { timeout: 90000 });
  return destDir;
}

async function removeWorktree(repo, targetDir, options = {}) {
  const target = normPath(realOrResolved(targetDir));
  const list = await listWorktrees(repo);
  const found = list.find((item) => normPath(item.path) === target);
  if (!found) throw new Error("找不到这个 Worktree");
  if (found.isMain) throw new Error("主仓库不能作为 Worktree 删除");
  const args = ["worktree", "remove"];
  if (options.force === true) args.push("--force");
  args.push(found.path);
  await git(repo, args, { timeout: 60000 });
  return found;
}

async function pruneWorktrees(repo) {
  await git(repo, ["worktree", "prune"]);
}

function parseStatusHeader(line) {
  const text = String(line || "").replace(/^##\s*/, "").trim();
  if (!text || text.startsWith("HEAD (no branch)")) {
    return { branch: "", upstream: "", ahead: 0, behind: 0, detached: true };
  }
  const unborn = /^No commits yet on\s+(.+)$/i.exec(text) || /^Initial commit on\s+(.+)$/i.exec(text);
  if (unborn) {
    return { branch: unborn[1].trim(), upstream: "", ahead: 0, behind: 0, detached: false };
  }
  let headPart = text;
  let trackPart = "";
  const bracket = /^(.*?)\s+\[([^\]]+)\]$/.exec(text);
  if (bracket) {
    headPart = bracket[1];
    trackPart = bracket[2];
  }
  const dots = headPart.indexOf("...");
  const branch = dots === -1 ? headPart.trim() : headPart.slice(0, dots).trim();
  const upstream = dots === -1 ? "" : headPart.slice(dots + 3).trim();
  const aheadMatch = /ahead\s+(\d+)/i.exec(trackPart);
  const behindMatch = /behind\s+(\d+)/i.exec(trackPart);
  return {
    branch,
    upstream,
    ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
    behind: behindMatch ? Number(behindMatch[1]) : 0,
    detached: false,
  };
}

async function describe(repo) {
  let branch = "";
  let remote = "";
  let upstream = "";
  let ahead = 0;
  let behind = 0;
  let dirtyCount = 0;
  let detached = false;
  try {
    const [statusRes, url] = await Promise.all([
      git(repo, ["status", "--porcelain=v1", "-b"], { timeout: 15000 }),
      originUrl(repo),
    ]);
    remote = providerOf(url);
    const lines = statusRes.stdout.split(/\r?\n/).filter((line) => line.length > 0);
    if (lines.length && lines[0].startsWith("## ")) {
      const info = parseStatusHeader(lines[0]);
      branch = info.branch;
      upstream = info.upstream;
      ahead = info.ahead;
      behind = info.behind;
      detached = info.detached;
      dirtyCount = lines.length - 1;
    } else {
      dirtyCount = lines.length;
    }
    if (!branch) {
      const head = (await git(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();
      branch = head;
    }
  } catch {
    branch = "";
  }
  return { branch, remote, upstream, ahead, behind, dirtyCount, detached };
}

module.exports = {
  git,
  parseStatus,
  parseStatusZ,
  isStaged,
  isUnstaged,
  workspace,
  log,
  logArgs,
  diffPage,
  commitFiles,
  stageFiles,
  unstageFiles,
  fetch,
  pull,
  push,
  createBranch,
  createBranchAt,
  checkout,
  deleteBranch,
  renameBranch,
  merge,
  mergeAbort,
  mergeContinue,
  conflictDetail,
  resolveConflict,
  parseConflictBlocks,
  rebase,
  rebaseFrom,
  historyRange,
  squashTip,
  rebaseSquash,
  cherryPick,
  cherryPickPartial,
  restoreFiles,
  restoreHunk,
  applyReversePatch,
  createStash,
  applyStashAction,
  dropStash,
  showStash,
  listWorktrees,
  addWorktree,
  removeWorktree,
  pruneWorktrees,
  cloneRepo,
  describe,
  originUrl,
};
