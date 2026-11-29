// kohane-index-desuno - the library_vcs tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  GIT_TIMEOUT_MS, VCS_MAX_DECORATE, VCS_MAX_IGNORED, VCS_TTL_MS, decoratePath, gitVersion,
  repoRootCache, repoStatusCache, repoSummary,
} from "../core.mjs";
import path from "node:path";

export const library_vcs =   {
    name: "library_vcs",
    description: "Read a path's working-tree state the way an editor's source-control view reports it, without writing anything and without touching the network. One git call per repository covers every path inside it, so a whole listing can be decorated cheaply. op=status answers for one file or directory with the decoration an editor would paint: a letter (M/A/D/R/C/T/U/I/!/S), the same state kept as two independent letters (index and worktree), the +N/-M line counts for the unstaged and the staged side separately, the colours an editor's default light and dark themes use for that state, the rename origin, conflict and submodule flags, and - for a directory - the union of everything underneath it. op=decorate takes many paths at once, which is what a list wants. op=repo summarises a repository the way a source-control panel shows it: branch name, upstream, ahead/behind, then staged, changed, untracked, conflicted and submodule entries as separate lists. op=info reports whether git is present here and what the caches hold. A path outside any repository, or a machine without git, is reported as such instead of failing. Read-only throughout: git runs with --no-optional-locks, a short timeout, a hidden window, no pager and no colour.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_vcs,
    async execute(args) {
      const op = String(args.op || "status").toLowerCase();

      if (op === "info") {
        const version = gitVersion();
        return {
          ok: true, op, available: !!version, git: version,
          cachedDirectories: repoRootCache.size, cachedRepositories: repoStatusCache.size,
          cacheTtlMs: VCS_TTL_MS, timeoutMs: GIT_TIMEOUT_MS, maxIgnoredEntries: VCS_MAX_IGNORED,
          note: version
            ? `git ${version} is available; every answer below is a read-only observation`
            : "this machine has no working git, so every path is reported as not being in a repository",
        };
      }

      if (op === "status") {
        if (!args.path) return { ok: false, op, note: "missing path" };
        return Object.assign({ ok: true, op }, decoratePath(args.path, args.fresh === true));
      }

      if (op === "decorate") {
        const list = Array.isArray(args.paths) ? args.paths.filter((p) => typeof p === "string" && p.trim()) : [];
        if (!list.length) return { ok: false, op, note: "missing paths" };
        const capped = list.slice(0, VCS_MAX_DECORATE);
        const items = capped.map((p) => {
          const d = decoratePath(p, args.fresh === true);
          return {
            path: d.path, relative: d.relative ?? null, repo: d.repo, state: d.state,
            letter: d.letter, label: d.label, labelEn: d.labelEn, colors: d.colors,
            staged: !!d.staged, unstaged: !!d.unstaged,
            added: d.added ?? null, deleted: d.deleted ?? null,
            stagedAdded: d.stagedAdded ?? null, stagedDeleted: d.stagedDeleted ?? null,
          };
        });
        const counts = {};
        for (const item of items) counts[item.state] = (counts[item.state] || 0) + 1;
        return { ok: true, op, asked: list.length, returned: items.length, cappedAt: VCS_MAX_DECORATE, counts, items };
      }

      if (op === "repo") {
        const target = args.path || args.dir;
        if (!target) return { ok: false, op, note: "missing path or dir" };
        return Object.assign({ op }, repoSummary(target, args.fresh === true));
      }

      return { ok: false, op, note: `unknown op "${args.op}", allowed: status, decorate, repo, info` };
    }
  };
