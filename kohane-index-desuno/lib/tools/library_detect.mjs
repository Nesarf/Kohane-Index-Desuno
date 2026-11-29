// kohane-index-desuno - the library_detect tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  DETECT_CANDIDATES, allCandidates, appendLog, builtinCandidateConflicts, candidatesFile, loadIndex,
  loadLocalCandidates, makeId, normalizeCandidatePack, proposeCandidates, resolveCandidatePath, saveIndex,
  saveLocalCandidates,
} from "../core.mjs";
import fs from "node:fs";
import path from "node:path";

export const library_detect =   {
    name: "library_detect",
    description: "Scan machine tools/environments/toolchains and register the ones that exist into the Library (bootstraps the index on install/init; never installs anything). Scans the built-in list plus this machine's local candidate pack, so a private toolchain or service recorded once is recognised on every later scan. op=list shows both lists; op=add/remove manage the local pack (built-ins always win, collisions are refused unless confirm:true); op=propose dir=<directory> only *proposes* executables found there for you to decide about. Proposing records nothing and no candidate is ever executed - a path is only recorded and checked for existence.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_detect,
    async execute(args) {
      // An operation this tool does not implement must be refused before any work happens.
      const detectOps = ["scan", "list", "add", "remove", "propose"];
      if (args.op !== undefined && !detectOps.includes(String(args.op).toLowerCase())) {
        return { ok: false, op: String(args.op), note: `unknown op "${args.op}", allowed: scan, list, add, remove, propose` };
      }

      const op = String(args.op || "scan").toLowerCase();
      const file = candidatesFile();
      const pack = loadLocalCandidates();

      if (op === "list") {
        const list = allCandidates();
        return {
          ok: true, op, file, builtin: DETECT_CANDIDATES.length, local: pack.candidates.length,
          candidates: list.map((c) => ({ type: c.type, name: c.name, path: c.path, desc: c.desc, origin: c.origin, shadowed: !!c.shadowed })),
          note: fs.existsSync(file)
            ? `local candidate pack loaded; ${list.filter((c) => c.shadowed).length} local entr(ies) shadowed by built-ins`
            : "no local candidate pack yet (op=add or op=propose create one)",
        };
      }

      if (op === "add") {
        const type = args.type === "env" ? "env" : args.type === "tool" ? "tool" : null;
        if (!type) return { ok: false, op, file, note: 'add needs type: "tool" or "env"' };
        const name = String(args.name || "").trim();
        const p = String(args.path || "").trim();
        if (!name || !p) return { ok: false, op, file, note: "add needs name and path" };
        const conflicts = builtinCandidateConflicts({ type, name });
        if (conflicts.length && !args.confirm) {
          return { ok: false, op, file, conflicts, note: `refused: ${name} is already a built-in candidate - pass confirm:true only if you really want a local duplicate (the built-in still wins during scans)` };
        }
        const next = normalizeCandidatePack(pack);
        next.candidates = next.candidates.filter((c) => !(c.type === type && c.name.toLowerCase() === name.toLowerCase()));
        next.candidates.push({
          type, name, path: p,
          alts: (Array.isArray(args.alts) ? args.alts : []).map(String),
          desc: String(args.desc || "").slice(0, 300),
          createdAt: new Date().toISOString(),
        });
        saveLocalCandidates(next);
        appendLog({ op: "candidate-add", type, name, source: "local", disposition: null, detail: `local candidate recorded (exists now: ${fs.existsSync(p)})` });
        return {
          ok: true, op, file, builtin: DETECT_CANDIDATES.length, local: next.candidates.length, conflicts,
          note: `recorded ${type} ${name}${fs.existsSync(p) ? "" : " (path does not exist yet - scans will skip it until it does)"}`,
        };
      }

      if (op === "remove") {
        const name = String(args.name || "").trim().toLowerCase();
        if (!name) return { ok: false, op, file, note: "remove needs name" };
        const next = normalizeCandidatePack(pack);
        const before = next.candidates.length;
        next.candidates = next.candidates.filter((c) => c.name.toLowerCase() !== name);
        saveLocalCandidates(next);
        return { ok: true, op, file, builtin: DETECT_CANDIDATES.length, local: next.candidates.length, removed: before - next.candidates.length, note: `removed ${before - next.candidates.length} local candidate(s)` };
      }

      if (op === "propose") {
        if (!args.dir) return { ok: false, op, note: "propose needs dir", proposals: [] };
        const proposals = proposeCandidates(args.dir, args.maxFiles || 500).map((g) => ({
          ext: g.ext, count: g.count, dirs: g.dirs,
          samples: g.samples,
          suggested: g.samples.slice(0, 3).map((s) => ({ type: "tool", name: path.basename(s).replace(/\.[^.]+$/, ""), path: s, desc: `found in ${path.dirname(s)}` })),
        }));
        return {
          ok: true, op, file, builtin: DETECT_CANDIDATES.length, local: pack.candidates.length, proposals,
          note: `${proposals.length} executable/script group(s) proposed; nothing was recorded - use op=add for the ones you want`,
        };
      }

      const index = loadIndex();
      const force = !!args.force;
      const results = [];
      const conflicts = [];
      let registered = 0;
      for (const c of allCandidates()) {
        if (c.shadowed) {
          conflicts.push(`${c.type} ${c.name} (local entry shadowed by the built-in of the same name)`);
          continue;
        }
        const resolved = resolveCandidatePath(c);
        const exists = !!resolved;
        results.push({ type: c.type, name: c.name, desc: c.desc, origin: c.origin, path: resolved || c.path, exists });
        if (!exists) continue;
        // Skip if already registered (unless force).
        const dup = index.objects.find((o) => o.type === c.type && o.name === c.name && o.source === "detect");
        if (dup && !force) continue;
        const obj = {
          id: dup ? dup.id : makeId(c.type, "detect", c.name),
          type: c.type,
          name: c.name,
          source: "detect",
          path: resolved,
          description: c.desc,
          tags: ["tool", "env"].includes(c.type) ? [c.type, "detect", c.origin === "local" ? "local" : "builtin"] : ["detect"],
          summary: "",
          createdAt: new Date().toISOString(),
        };
        // Replace old same-key object (force re-scan) or append.
        if (dup) index.objects[index.objects.indexOf(dup)] = obj;
        else index.objects.push(obj);
        registered++;
      }
      index.generatedAt = new Date().toISOString();
      saveIndex(index);
      appendLog({ op: "detect", type: null, name: null, source: "detect", disposition: null, detail: `scan complete, ${registered} existing items to register` });
      // Cross-check against known objects: scanned but not-yet-registered items, to remind the static map.
      const cross = [];
      if (args.cross) {
        const knownKeys = new Set(index.objects.filter((o) => o.source === "detect").map((o) => `${o.type}::${o.name}`));
        for (const c of allCandidates()) {
          if (c.shadowed) continue;
          const resolved = resolveCandidatePath(c);
          if (resolved && !knownKeys.has(`${c.type}::${c.name}`)) {
            cross.push({ type: c.type, name: c.name, path: resolved, origin: c.origin, note: "scanned but not yet registered in Library (consider adding to workspace-map manually)" });
          }
        }
      }
      const found = results.filter((r) => r.exists).length;
      return {
        ok: true, op: "scan", file, builtin: DETECT_CANDIDATES.length, local: pack.candidates.length,
        found, registered, results, cross, conflicts,
        note: `${found} candidate(s) exist (${DETECT_CANDIDATES.length} built-in + ${pack.candidates.length} local), ${registered} to register${conflicts.length ? `, ${conflicts.length} shadowed by built-ins` : ""}`,
      };
    }
  };
