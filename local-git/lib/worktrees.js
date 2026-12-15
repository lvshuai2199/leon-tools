"use strict";

const fs = require("fs");
const path = require("path");
const { isInside } = require("./paths");

function normPath(value) {
  const resolved = path.resolve(String(value || ""));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function realOrResolved(value) {
  const resolved = path.resolve(String(value || ""));
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function parseWorktreeList(text) {
  const blocks = String(text || "")
    .replace(/\r\n/g, "\n")
    .split(/\n\n+/)
    .map((block) => block.trim())
    .filter(Boolean);
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const entry = {
      path: "",
      head: "",
      branch: "",
      detached: false,
      bare: false,
      locked: false,
      lockReason: "",
      prunable: false,
      pruneReason: "",
      isMain: i === 0,
    };
    for (const line of blocks[i].split("\n")) {
      if (line.startsWith("worktree ")) {
        entry.path = path.resolve(line.slice("worktree ".length).trim());
      } else if (line.startsWith("HEAD ")) {
        entry.head = line.slice("HEAD ".length).trim();
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length).trim();
        entry.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      } else if (line === "detached") {
        entry.detached = true;
      } else if (line === "bare") {
        entry.bare = true;
      } else if (line === "locked" || line.startsWith("locked ")) {
        entry.locked = true;
        entry.lockReason = line.slice("locked".length).trim();
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        entry.prunable = true;
        entry.pruneReason = line.slice("prunable".length).trim();
      }
    }
    if (entry.path) out.push(entry);
  }
  return out;
}

function worktreeFolderName(raw) {
  const text = String(raw || "").trim();
  if (!text || text.length > 120) throw new Error("Worktree 文件夹名不对");
  if (text === "." || text === ".." || /[\\/:*?"<>|\0]/.test(text) || text.endsWith(".")) {
    throw new Error("Worktree 文件夹名不能包含路径或特殊字符");
  }
  return text;
}

function defaultWorktreeBase(root, mainRepoName) {
  const safeRepo = worktreeFolderName(mainRepoName);
  return path.join(path.resolve(root), "_ai-branches", safeRepo);
}

function resolveWorktreeDest(root, mainRepoName, name, customDir) {
  const baseRoot = path.resolve(root);
  const realBase = realOrResolved(baseRoot);
  let dest;
  const custom = String(customDir || "").trim();
  if (custom) {
    if (custom.includes("\0")) throw new Error("目标路径不对");
    dest = path.isAbsolute(custom) ? path.resolve(custom) : path.resolve(baseRoot, custom);
  } else {
    dest = path.join(defaultWorktreeBase(baseRoot, mainRepoName), worktreeFolderName(name));
  }
  if (!isInside(baseRoot, dest) && !isInside(realBase, dest)) {
    throw new Error("Worktree 目录必须在仓库根目录内");
  }
  if (normPath(dest) === normPath(baseRoot)) {
    throw new Error("Worktree 目录不能是仓库根目录本身");
  }
  return dest;
}

module.exports = {
  normPath,
  realOrResolved,
  parseWorktreeList,
  worktreeFolderName,
  defaultWorktreeBase,
  resolveWorktreeDest,
};
