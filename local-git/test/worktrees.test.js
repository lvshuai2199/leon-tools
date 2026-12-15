"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { parseWorktreeList, resolveWorktreeDest } = require("../lib/worktrees");
const { createStore } = require("../lib/store");
const { createService } = require("../lib/service");
const git = require("../lib/git");

function initRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const run = (args) => execFileSync("git", args, { cwd: dir, windowsHide: true, stdio: "pipe" });
  run(["init", "-b", "main"]);
  run(["config", "user.name", "Test"]);
  run(["config", "user.email", "t@example.com"]);
  run(["config", "commit.gpgsign", "false"]);
  fs.writeFileSync(path.join(dir, "a.txt"), "hello\n");
  run(["add", "."]);
  run(["commit", "-m", "init"]);
}

test("parseWorktreeList 解析主仓、关联 worktree、游离与锁定状态", () => {
  const sample = [
    "worktree D:/GitFiles/elite/WeldingTools",
    "HEAD 1111111111111111111111111111111111111111",
    "branch refs/heads/dev-2.0",
    "",
    "worktree D:/GitFiles/_ai-branches/WeldingTools/page-style",
    "HEAD 2222222222222222222222222222222222222222",
    "branch refs/heads/ai/page-style",
    "locked busy",
    "",
    "worktree D:/GitFiles/_ai-branches/WeldingTools/temp-detached",
    "HEAD 3333333333333333333333333333333333333333",
    "detached",
    "prunable gitdir file points to non-existent location",
  ].join("\n");
  const list = parseWorktreeList(sample);
  assert.equal(list.length, 3);
  assert.equal(list[0].isMain, true);
  assert.equal(list[0].branch, "dev-2.0");
  assert.equal(list[1].isMain, false);
  assert.equal(list[1].branch, "ai/page-style");
  assert.equal(list[1].locked, true);
  assert.equal(list[1].lockReason, "busy");
  assert.equal(list[2].detached, true);
  assert.equal(list[2].prunable, true);
});

test("resolveWorktreeDest 默认落在 _ai-branches/<repo>/<name> 且拦截越界路径", () => {
  const root = path.join(os.tmpdir(), "wt-root-test");
  const dest = resolveWorktreeDest(root, "WeldingTools", "feat-a");
  assert.equal(dest, path.join(path.resolve(root), "_ai-branches", "WeldingTools", "feat-a"));
  assert.throws(() => resolveWorktreeDest(root, "WeldingTools", "../escape"), /不能包含路径/);
  assert.throws(() => resolveWorktreeDest(root, "WeldingTools", "ok", "../outside"), /必须在仓库根目录内/);
});

test("Worktree 创建、嵌套归组与删除（含从当前 Worktree 删除切回主仓）", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "local-git-wt-"));
  const root = path.join(base, "GitFiles");
  const mainRepo = path.join(root, "elite", "WeldingTools");
  initRepo(mainRepo);

  const storeDir = path.join(base, "cfg");
  fs.mkdirSync(storeDir);
  const store = createStore(storeDir);
  store.save({ cloneRoot: root });
  const service = createService(storeDir, store);

  // Create worktree under default _ai-branches/WeldingTools/wt-1
  const added = await service.worktreeAdd("elite/WeldingTools", {
    name: "wt-1",
    branch: "ai/wt-1",
    baseRef: "main",
    createBranch: true,
  });
  assert.equal(added.repoId, "_ai-branches/WeldingTools/wt-1");
  assert.equal(added.workspace.branch, "ai/wt-1");
  assert.equal(added.workspace.isWorktree, true);
  assert.equal(added.workspace.mainRepoId, "elite/WeldingTools");

  // Make worktree dirty and verify home() nests it under WeldingTools without duplicating top-level repos
  fs.writeFileSync(path.join(root, "_ai-branches", "WeldingTools", "wt-1", "dirty.txt"), "x\n");
  const home = await service.home();
  assert.equal(home.repos.length, 1);
  assert.equal(home.repos[0].id, "elite/WeldingTools");
  assert.equal(home.repos[0].worktrees.length, 1);
  assert.equal(home.repos[0].worktrees[0].id, "_ai-branches/WeldingTools/wt-1");
  assert.equal(home.repos[0].worktrees[0].branch, "ai/wt-1");
  assert.equal(home.repos[0].worktrees[0].dirtyCount, 1);

  // Stash inside the worktree via createStash
  const stashed = await service.stashCreate("_ai-branches/WeldingTools/wt-1", "wip");
  assert.equal(stashed.workspace.dirty, false);
  assert.equal(stashed.workspace.stashes.length, 1);

  // Remove worktree while viewing the worktree itself -> switches cleanly back to main repo
  const removed = await service.worktreeRemove("_ai-branches/WeldingTools/wt-1", {
    targetId: "_ai-branches/WeldingTools/wt-1",
    force: false,
  });
  assert.equal(removed.repoId, "elite/WeldingTools");
  assert.equal(removed.workspace.isWorktree, false);

  const after = await service.home();
  assert.equal(after.repos[0].worktrees.length, 0);
});

test("pull 支持 --rebase 选项并保持线性历史", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "local-git-pull-rb-"));
  const bare = path.join(base, "origin.git");
  const a = path.join(base, "a");
  const b = path.join(base, "b");
  execFileSync("git", ["init", "--bare", "-b", "main", bare], { windowsHide: true, stdio: "pipe" });
  initRepo(a);
  execFileSync("git", ["remote", "add", "origin", bare], { cwd: a, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["push", "-u", "origin", "main"], { cwd: a, windowsHide: true, stdio: "pipe" });

  execFileSync("git", ["clone", bare, b], { windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: b, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: b, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: b, windowsHide: true, stdio: "pipe" });

  // Commit in a and push
  fs.writeFileSync(path.join(a, "remote.txt"), "from-a\n");
  execFileSync("git", ["add", "."], { cwd: a, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "remote commit"], { cwd: a, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["push"], { cwd: a, windowsHide: true, stdio: "pipe" });

  // Commit different file in b, then pull with rebase: true
  fs.writeFileSync(path.join(b, "local.txt"), "from-b\n");
  execFileSync("git", ["add", "."], { cwd: b, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "local commit"], { cwd: b, windowsHide: true, stdio: "pipe" });

  const res = await git.pull(b, "b", {}, { rebase: true });
  assert.match(res.notice, /变基拉取/);
  const parents = execFileSync("git", ["rev-list", "--parents", "-n", "1", "HEAD"], { cwd: b, encoding: "utf8" }).trim().split(/\s+/);
  // Linear history: HEAD has only 1 parent (no merge commit)
  assert.equal(parents.length, 2);
});

test("push 支持指定任意本地分支推送，无需先切换分支", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "local-git-push-local-"));
  const bare = path.join(base, "origin.git");
  const repo = path.join(base, "repo");
  execFileSync("git", ["init", "--bare", "-b", "main", bare], { windowsHide: true, stdio: "pipe" });
  initRepo(repo);
  execFileSync("git", ["remote", "add", "origin", bare], { cwd: repo, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repo, windowsHide: true, stdio: "pipe" });

  // Create feature branch with a commit, then switch back to main
  execFileSync("git", ["switch", "-c", "feat/x"], { cwd: repo, windowsHide: true, stdio: "pipe" });
  fs.writeFileSync(path.join(repo, "x.txt"), "feature x\n");
  execFileSync("git", ["add", "."], { cwd: repo, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "feat x"], { cwd: repo, windowsHide: true, stdio: "pipe" });
  const featSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  execFileSync("git", ["switch", "main"], { cwd: repo, windowsHide: true, stdio: "pipe" });

  // While on main, push local branch feat/x to origin/feat/x-pub
  const res = await git.push(repo, "repo", {}, { localBranch: "feat/x", remote: "origin", branch: "feat/x-pub" });
  assert.match(res.notice, /feat\/x.*origin\/feat\/x-pub/);
  assert.equal(res.workspace.branch, "main");
  const remoteSha = execFileSync("git", ["rev-parse", "refs/heads/feat/x-pub"], { cwd: bare, encoding: "utf8" }).trim();
  assert.equal(remoteSha, featSha);
  const featEntry = res.workspace.branches.find((b) => !b.remote && b.name === "feat/x");
  assert.equal(featEntry.upstream, "origin/feat/x-pub");

  // Unknown local branch should fail cleanly
  await assert.rejects(
    git.push(repo, "repo", {}, { localBranch: "no-such-branch", remote: "origin", branch: "no-such-branch" }),
    /没有本地分支/
  );
});

test("changesOnly 暂存/取消暂存与 onlyFile 单文件差异快速路径", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "local-git-fastpath-"));
  const repo = path.join(base, "repo");
  initRepo(repo);
  fs.writeFileSync(path.join(repo, "b.txt"), "one\n");
  fs.writeFileSync(path.join(repo, "c.txt"), "two\n");
  execFileSync("git", ["add", "."], { cwd: repo, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "add b and c"], { cwd: repo, windowsHide: true, stdio: "pipe" });
  const rev = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

  // Fast single-file commit diff
  const single = await git.diffPage(repo, rev, "main", { file: "c.txt", onlyFile: true });
  assert.equal(single.file, "c.txt");
  assert.ok(single.detail && single.detail.hunks.length > 0);

  // Fast changesOnly stage / unstage
  fs.writeFileSync(path.join(repo, "b.txt"), "one\nmod\n");
  const staged = await git.stageFiles(repo, "repo", ["b.txt"], { changesOnly: true });
  assert.equal(staged.workspace, undefined);
  assert.equal(staged.changes.find((c) => c.path === "b.txt").index, "M");
  const unstaged = await git.unstageFiles(repo, "repo", ["b.txt"], { changesOnly: true });
  assert.equal(unstaged.changes.find((c) => c.path === "b.txt").worktree, "M");
});

test("log 支持 :local 与 :remote 筛选且 branches 返回分支 tip sha", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "local-git-log-scope-"));
  const bare = path.join(base, "origin.git");
  const repoA = path.join(base, "repoA");
  const repoB = path.join(base, "repoB");
  execFileSync("git", ["init", "--bare", "-b", "main", bare], { windowsHide: true, stdio: "pipe" });
  initRepo(repoA);
  execFileSync("git", ["remote", "add", "origin", bare], { cwd: repoA, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoA, windowsHide: true, stdio: "pipe" });

  // Clone repoB and push a remote-only branch
  execFileSync("git", ["clone", bare, repoB], { windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoB, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoB, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["switch", "-c", "remote-only"], { cwd: repoB, windowsHide: true, stdio: "pipe" });
  fs.writeFileSync(path.join(repoB, "r.txt"), "remote\n");
  execFileSync("git", ["add", "."], { cwd: repoB, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "remote commit"], { cwd: repoB, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["push", "-u", "origin", "remote-only"], { cwd: repoB, windowsHide: true, stdio: "pipe" });

  // In repoA, create a local-only commit and fetch remote-only
  fs.writeFileSync(path.join(repoA, "l.txt"), "local\n");
  execFileSync("git", ["add", "."], { cwd: repoA, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "local commit"], { cwd: repoA, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["fetch", "origin"], { cwd: repoA, windowsHide: true, stdio: "pipe" });

  const ws = await git.workspace(repoA, "repoA");
  const mainB = ws.branches.find((b) => !b.remote && b.name === "main");
  const remB = ws.branches.find((b) => b.remote && b.name === "origin/remote-only");
  assert.match(mainB.sha, /^[0-9a-f]{40}$/);
  assert.match(remB.sha, /^[0-9a-f]{40}$/);

  const onlyLocal = await git.log(repoA, 50, ":local");
  assert.ok(onlyLocal.commits.some((c) => c.message === "local commit"));
  assert.ok(!onlyLocal.commits.some((c) => c.message === "remote commit"));

  const onlyRemote = await git.log(repoA, 50, ":remote");
  assert.ok(onlyRemote.commits.some((c) => c.message === "remote commit"));
  assert.ok(!onlyRemote.commits.some((c) => c.message === "local commit"));
});

test("merge keepConflicts 保留冲突并支持逐块解析、解决、完成与取消", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "local-git-merge-resolve-"));
  const repo = path.join(base, "repo");
  initRepo(repo);
  fs.writeFileSync(path.join(repo, "app.txt"), "top\nline\nbottom\n");
  execFileSync("git", ["add", "."], { cwd: repo, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "base"], { cwd: repo, windowsHide: true, stdio: "pipe" });

  execFileSync("git", ["switch", "-c", "feat"], { cwd: repo, windowsHide: true, stdio: "pipe" });
  fs.writeFileSync(path.join(repo, "app.txt"), "top\nfeat-change\nbottom\n");
  execFileSync("git", ["add", "."], { cwd: repo, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "feat edit"], { cwd: repo, windowsHide: true, stdio: "pipe" });

  execFileSync("git", ["switch", "main"], { cwd: repo, windowsHide: true, stdio: "pipe" });
  fs.writeFileSync(path.join(repo, "app.txt"), "top\nmain-change\nbottom\n");
  execFileSync("git", ["add", "."], { cwd: repo, windowsHide: true, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "main edit"], { cwd: repo, windowsHide: true, stdio: "pipe" });

  // 1. Merge with keepConflicts -> stays in merging state
  const m1 = await git.merge(repo, "repo", "feat", { keepConflicts: true });
  assert.equal(m1.conflict, true);
  assert.equal(m1.workspace.merging, true);
  assert.equal(m1.workspace.conflictCount, 1);

  // 2. Parse conflict blocks
  const detail = await git.conflictDetail(repo, "app.txt");
  assert.equal(detail.hasMarkers, true);
  const cBlocks = detail.blocks.filter((b) => b.kind === "conflict");
  assert.equal(cBlocks.length, 1);
  assert.deepEqual(cBlocks[0].ours, ["main-change"]);
  assert.deepEqual(cBlocks[0].theirs, ["feat-change"]);

  // 3. Reject leftover markers
  await assert.rejects(
    git.resolveConflict(repo, "repo", "app.txt", { mode: "content", content: "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> feat\n" }),
    /冲突标记/
  );

  // 4. Abort works cleanly
  const aborted = await git.mergeAbort(repo, "repo");
  assert.equal(aborted.workspace.merging, false);
  assert.equal(fs.readFileSync(path.join(repo, "app.txt"), "utf8").replace(/\r\n/g, "\n"), "top\nmain-change\nbottom\n");

  // 5. Merge again, resolve with custom merged content, then complete merge commit
  const m2 = await git.merge(repo, "repo", "feat", { keepConflicts: true });
  assert.equal(m2.conflict, true);
  const resolved = await git.resolveConflict(repo, "repo", "app.txt", {
    mode: "content",
    content: "top\nmain-change\nfeat-change\nbottom\n",
  });
  assert.equal(resolved.workspace.conflictCount, 0);
  const done = await git.mergeContinue(repo, "repo", "Merge feat with both changes");
  assert.equal(done.workspace.merging, false);
  assert.equal(fs.readFileSync(path.join(repo, "app.txt"), "utf8").replace(/\r\n/g, "\n"), "top\nmain-change\nfeat-change\nbottom\n");
  const parents = execFileSync("git", ["rev-list", "--parents", "-n", "1", "HEAD"], { cwd: repo, encoding: "utf8" }).trim().split(/\s+/);
  assert.equal(parents.length, 3); // HEAD + 2 merge parents
});
