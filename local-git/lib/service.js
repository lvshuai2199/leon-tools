"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const git = require("./git");
const { cloneRoot, isInside, parseRemote, repoId, resolveRepo, toPosix } = require("./paths");
const { defaultWorktreeBase, normPath, realOrResolved, resolveWorktreeDest } = require("./worktrees");

async function mapLimit(items, limit, fn) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  let cursor = 0;
  async function worker() {
    while (cursor < list.length) {
      const idx = cursor++;
      results[idx] = await fn(list[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(limit, list.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function createService(rootDir, store) {
  let chain = Promise.resolve();

  function enqueue(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  function config() {
    return store.read();
  }

  function rootOrThrow() {
    const cfg = config();
    if (!cfg.cloneRoot) throw new Error("先填写仓库目录");
    const root = cloneRoot(cfg.cloneRoot);
    fs.mkdirSync(root, { recursive: true });
    return root;
  }

  function isWorktreeDotGit(dir) {
    try {
      return fs.statSync(path.join(dir, ".git")).isFile();
    } catch {
      return false;
    }
  }

  function openRepo(id) {
    const root = rootOrThrow();
    const repo = resolveRepo(root, id);
    if (!fs.existsSync(path.join(repo, ".git"))) throw new Error("不是 Git 仓库");
    const realBase = fs.realpathSync(root);
    const real = fs.realpathSync(repo);
    if (!isInside(realBase, real)) throw new Error("仓库不在这个目录里");
    return { id: repoId(id), dir: real, root: realBase };
  }

  function repoIdForPath(realBase, targetPath) {
    const real = realOrResolved(targetPath);
    if (!isInside(realBase, real)) return "";
    const rel = toPosix(path.relative(realBase, real));
    return rel ? rel : ".";
  }

  function enrichWorkspace(realBase, dir, ws) {
    if (!ws || typeof ws !== "object") return ws;
    const rawList = Array.isArray(ws.worktrees) ? ws.worktrees : [];
    const mapped = rawList.map((wt) => {
      const id = repoIdForPath(realBase, wt.path);
      return {
        ...wt,
        id,
        inRoot: Boolean(id),
        name: wt.name || path.basename(wt.path),
      };
    });
    const main = mapped.find((wt) => wt.isMain) || mapped[0] || null;
    const current = mapped.find((wt) => wt.current) || null;
    const mainRepoName = main ? main.name : path.basename(dir);
    return {
      ...ws,
      repoPath: dir,
      isWorktree: Boolean(current ? !current.isMain : isWorktreeDotGit(dir)),
      mainRepoId: main ? main.id : ws.id,
      mainRepoName,
      defaultWorktreeRoot: defaultWorktreeBase(realBase, mainRepoName),
      worktrees: mapped,
    };
  }

  function enrichResult(realBase, dir, result) {
    if (result && result.workspace) {
      result.workspace = enrichWorkspace(realBase, dir, result.workspace);
    }
    return result;
  }

  function listRepos(root) {
    const realBase = fs.realpathSync(root);
    if (fs.existsSync(path.join(realBase, ".git"))) {
      return [{ id: ".", name: path.basename(realBase), dir: realBase, isWorktree: isWorktreeDotGit(realBase) }];
    }
    const out = [];
    walk(root, 3, root, realBase, out);
    return out;
  }

  function walk(dir, depth, base, realBase, out) {
    if (depth < 0) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name === ".git" || ent.name === "node_modules") continue;
      const full = path.join(dir, ent.name);
      const dotGit = path.join(full, ".git");
      if (fs.existsSync(dotGit)) {
        let real = full;
        let isWt = false;
        try {
          real = fs.realpathSync(full);
          if (!isInside(realBase, real)) continue;
          isWt = fs.statSync(dotGit).isFile();
        } catch {
          continue;
        }
        out.push({ id: toPosix(path.relative(base, full)), name: ent.name, dir: real, isWorktree: isWt });
        continue;
      }
      if (depth > 0) walk(full, depth - 1, base, realBase, out);
    }
  }

  function groupOf(id) {
    const text = String(id || "");
    const slash = text.indexOf("/");
    return slash === -1 ? "" : text.slice(0, slash);
  }

  async function home() {
    const cfg = config();
    const body = {
      cloneRoot: cfg.cloneRoot,
      ready: false,
      warning: "",
      github: { configured: Boolean(cfg.githubToken), hint: store.hint(cfg.githubToken) },
      gitee: { configured: Boolean(cfg.giteeToken), hint: store.hint(cfg.giteeToken) },
      repos: [],
    };
    if (!cfg.cloneRoot) return body;
    try {
      const root = rootOrThrow();
      const realBase = fs.realpathSync(root);
      body.ready = true;
      const found = listRepos(root);

      const described = await mapLimit(found, 8, async (item) => {
        const [info, worktrees] = await Promise.all([
          git.describe(item.dir),
          item.isWorktree ? Promise.resolve([]) : git.listWorktrees(item.dir),
        ]);
        return { item, info, worktrees };
      });

      const infoByPath = new Map();
      for (const row of described) {
        infoByPath.set(normPath(row.item.dir), row);
      }

      const claimedWorktreePaths = new Set();
      const mainRows = [];
      for (const row of described) {
        if (row.item.isWorktree) continue;
        const linked = (row.worktrees || []).filter((wt) => !wt.isMain);
        const enrichedWorktrees = await mapLimit(linked, 4, async (wt) => {
          const key = normPath(wt.path);
          const id = repoIdForPath(realBase, wt.path);
          if (id) claimedWorktreePaths.add(key);
          const cached = infoByPath.get(key);
          const wtInfo = cached ? cached.info : fs.existsSync(wt.path) ? await git.describe(wt.path) : null;
          return {
            id,
            inRoot: Boolean(id),
            name: wt.name || path.basename(wt.path),
            path: wt.path,
            head: wt.head,
            branch: wt.branch || (wtInfo ? wtInfo.branch : ""),
            detached: wt.detached,
            locked: wt.locked,
            prunable: wt.prunable,
            dirtyCount: wtInfo ? wtInfo.dirtyCount || 0 : 0,
            ahead: wtInfo ? wtInfo.ahead || 0 : 0,
            behind: wtInfo ? wtInfo.behind || 0 : 0,
          };
        });
        enrichedWorktrees.sort((a, b) => a.name.localeCompare(b.name));
        mainRows.push({
          id: row.item.id,
          name: row.item.name,
          group: groupOf(row.item.id),
          path: row.item.dir,
          branch: row.info.branch,
          remote: row.info.remote,
          upstream: row.info.upstream || "",
          ahead: row.info.ahead || 0,
          behind: row.info.behind || 0,
          dirtyCount: row.info.dirtyCount || 0,
          detached: Boolean(row.info.detached),
          isWorktree: false,
          worktrees: enrichedWorktrees,
        });
      }

      // Include orphan worktrees whose main repo isn't inside cloneRoot
      for (const row of described) {
        if (!row.item.isWorktree) continue;
        if (claimedWorktreePaths.has(normPath(row.item.dir))) continue;
        mainRows.push({
          id: row.item.id,
          name: row.item.name,
          group: groupOf(row.item.id),
          path: row.item.dir,
          branch: row.info.branch,
          remote: row.info.remote,
          upstream: row.info.upstream || "",
          ahead: row.info.ahead || 0,
          behind: row.info.behind || 0,
          dirtyCount: row.info.dirtyCount || 0,
          detached: Boolean(row.info.detached),
          isWorktree: true,
          worktrees: [],
        });
      }

      mainRows.sort((a, b) => a.id.localeCompare(b.id));
      body.repos = mainRows;
    } catch (error) {
      body.warning = error.message || "仓库目录不可用";
    }
    return body;
  }

  function saveSettings(patch) {
    const saved = store.save(patch || {});
    if (saved.cloneRoot) fs.mkdirSync(cloneRoot(saved.cloneRoot), { recursive: true });
    return home();
  }

  function act(id, fn) {
    return enqueue(async () => {
      const repo = openRepo(id);
      const result = await fn(repo.dir, repo.id, config(), repo.root);
      return enrichResult(repo.root, repo.dir, result);
    });
  }

  async function read(id, fn) {
    const repo = openRepo(id);
    return fn(repo.dir, repo.id, config(), repo.root);
  }

  return {
    home: () => home(),
    saveSettings: (patch) => enqueue(() => saveSettings(patch)),
    clone(url) {
      return enqueue(async () => {
        const remote = parseRemote(url);
        const root = rootOrThrow();
        const folder = await git.cloneRepo(root, remote, config());
        const id = folder;
        const opened = openRepo(id);
        const ws = enrichWorkspace(opened.root, opened.dir, await git.workspace(opened.dir, id));
        return { notice: `已克隆到 ${opened.dir}`, workspace: ws, repoId: id };
      });
    },
    workspace: (id) =>
      read(id, async (dir, rid, _cfg, realBase) => enrichWorkspace(realBase, dir, await git.workspace(dir, rid))),
    log: (id, max, ref) => read(id, (dir) => git.log(dir, max, ref)),
    diff: (id, rev, target, scope, file, onlyFile) =>
      read(id, (dir) =>
        git.diffPage(dir, rev, target, { scope: scope || "", file: file || "", onlyFile: Boolean(onlyFile) })
      ),
    commit: (id, text) => act(id, (dir, rid) => git.commitFiles(dir, rid, text)),
    stage: (id, files, options) => act(id, (dir, rid) => git.stageFiles(dir, rid, files, options || {})),
    unstage: (id, files, options) => act(id, (dir, rid) => git.unstageFiles(dir, rid, files, options || {})),
    fetch: (id, options) => act(id, (dir, rid, cfg) => git.fetch(dir, rid, cfg, options || {})),
    fetchAll() {
      return enqueue(async () => {
        const cfg = config();
        const data = await home();
        if (!data.ready) throw new Error(data.warning || "仓库目录不可用");
        const targets = (data.repos || []).filter((r) => !r.isWorktree);
        const results = await mapLimit(targets, 4, async (repo) => {
          try {
            await git.fetch(repo.path, repo.id, cfg, { prune: true });
            return { id: repo.id, name: repo.name, ok: true };
          } catch (error) {
            return { id: repo.id, name: repo.name, ok: false, error: error.message || "失败" };
          }
        });
        const okCount = results.filter((r) => r.ok).length;
        const failCount = results.length - okCount;
        const notice = failCount
          ? `批量获取完成：${okCount} 个成功，${failCount} 个失败`
          : `已获取全部 ${okCount} 个仓库的远程更新`;
        return { notice, ok: okCount, failed: failCount, results };
      });
    },
    pull: (id, options) => act(id, (dir, rid, cfg) => git.pull(dir, rid, cfg, options || {})),
    push: (id, remote, branch, localBranch) =>
      act(id, (dir, rid, cfg) => git.push(dir, rid, cfg, { remote, branch, localBranch })),
    branch: (id, name) => act(id, (dir, rid) => git.createBranch(dir, rid, name)),
    branchAt: (id, name, rev) => act(id, (dir, rid) => git.createBranchAt(dir, rid, name, rev)),
    checkout: (id, name, stash) => act(id, (dir, rid) => git.checkout(dir, rid, name, { stash: stash === true })),
    deleteBranch: (id, name, force) => act(id, (dir, rid) => git.deleteBranch(dir, rid, name, { force: force === true })),
    renameBranch: (id, from, to) => act(id, (dir, rid) => git.renameBranch(dir, rid, from, to)),
    merge: (id, branch, options) => act(id, (dir, rid) => git.merge(dir, rid, branch, options || {})),
    mergeAbort: (id) => act(id, (dir, rid) => git.mergeAbort(dir, rid)),
    mergeContinue: (id, text) => act(id, (dir, rid) => git.mergeContinue(dir, rid, text)),
    conflict: (id, file) => read(id, (dir) => git.conflictDetail(dir, file)),
    resolveConflict: (id, file, options) => act(id, (dir, rid) => git.resolveConflict(dir, rid, file, options || {})),
    rebase: (id, onto) => act(id, (dir, rid) => git.rebase(dir, rid, onto)),
    rebaseFrom: (id, rev, onto) => act(id, (dir, rid) => git.rebaseFrom(dir, rid, rev, onto)),
    historyRange: (id, mode, onto, rev) => read(id, (dir) => git.historyRange(dir, mode, onto, rev)),
    squash: (id, shas, text) => act(id, (dir, rid) => git.squashTip(dir, rid, shas, text)),
    rebaseSquash: (id, onto, shas, text) => act(id, (dir, rid) => git.rebaseSquash(dir, rid, onto, shas, text)),
    cherryPick: (id, rev, target) => act(id, (dir, rid) => git.cherryPick(dir, rid, rev, target)),
    cherryPickPartial: (id, rev, target, picks, text) =>
      act(id, (dir, rid) => git.cherryPickPartial(dir, rid, rev, target, picks, text)),
    restore: (id, files, options) => act(id, (dir, rid) => git.restoreFiles(dir, rid, files, options || {})),
    restoreHunk: (id, file, index, options) => act(id, (dir, rid) => git.restoreHunk(dir, rid, file, index, options || {})),
    stashCreate: (id, note) => act(id, (dir, rid) => git.createStash(dir, rid, note)),
    stashApply: (id, stash) => act(id, (dir, rid) => git.applyStashAction(dir, rid, stash)),
    stashDrop: (id, stash) => act(id, (dir, rid) => git.dropStash(dir, rid, stash)),
    stashShow: (id, stash) => read(id, (dir) => git.showStash(dir, stash)),
    worktreeAdd(id, body) {
      return enqueue(async () => {
        const repo = openRepo(id);
        const list = await git.listWorktrees(repo.dir);
        const main = list.find((wt) => wt.isMain) || { path: repo.dir, name: path.basename(repo.dir) };
        const dest = resolveWorktreeDest(repo.root, main.name, body.name, body.dir);
        await git.addWorktree(main.path, dest, {
          branch: body.branch,
          baseRef: body.baseRef || "",
          createBranch: body.createBranch !== false,
        });
        const newId = repoIdForPath(repo.root, dest);
        const opened = openRepo(newId);
        const ws = enrichWorkspace(opened.root, opened.dir, await git.workspace(opened.dir, newId));
        return { notice: `已创建 Worktree：${path.basename(dest)}`, repoId: newId, workspace: ws };
      });
    },
    worktreeRemove(id, body) {
      return enqueue(async () => {
        const repo = openRepo(id);
        const list = await git.listWorktrees(repo.dir);
        const main = list.find((wt) => wt.isMain) || { path: repo.dir, name: path.basename(repo.dir) };
        const targetId = String(body.targetId || "").trim();
        const targetPath = targetId ? resolveRepo(repo.root, targetId) : String(body.targetPath || "").trim();
        if (!targetPath) throw new Error("先选择要删除的 Worktree");
        const removed = await git.removeWorktree(main.path, targetPath, { force: body.force === true });
        const removedCurrent = normPath(removed.path) === normPath(repo.dir);
        const nextId = removedCurrent ? repoIdForPath(repo.root, main.path) : repo.id;
        const nextDir = removedCurrent ? main.path : repo.dir;
        const ws = enrichWorkspace(repo.root, nextDir, await git.workspace(nextDir, nextId));
        return { notice: `已删除 Worktree：${removed.name}`, repoId: nextId, workspace: ws };
      });
    },
    worktreePrune(id) {
      return act(id, async (dir, rid) => {
        await git.pruneWorktrees(dir);
        return { notice: "已清理失效的 Worktree 记录", workspace: await git.workspace(dir, rid) };
      });
    },
    openFolder(id) {
      return read(id, async (dir) => {
        if (process.platform === "win32") {
          spawn("explorer.exe", [dir], { windowsHide: true, detached: true, stdio: "ignore" }).unref();
        }
        return { notice: `已打开目录 ${dir}`, path: dir };
      });
    },
  };
}

module.exports = { createService };
