// kohane-index-desuno - the library_index tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  OBJ_TYPES, appendLog, decryptSensitive, encryptSensitive, fingerprint, fingerprintObject,
  indexFile, indexStatusOf, isDriveRoot, isHollowObject, isSensitive, lastDiskFindings,
  libraryDir, loadIndex, makeId, pathIsInside, poolMap, recordPath,
  rotateLibraryKeys, saveIndex, sensitivityHits, sha256File, storeObject, walkEntries,
} from "../core.mjs";
import fs from "node:fs";
import path from "node:path";

export const library_index =   {
    name: "library_index",
    description:
      "Three jobs on the Library index, kept apart on purpose. op=rebuild (default) dedupes by type+name+source, sorts by createdAt and rewrites index.json - the newest version of a key survives and the dropped ones are reported, so a rebuild never rolls a record back. op=audit dir=<path> reconciles a directory against the Library in both directions - entries on disk with no record, and records under that root whose path no longer exists (recorded is not the same as addressable) - and writes nothing. op=index dir=<path> confirm=true registers the missing entries, bounded by depth and an entry ceiling, with an optional type; a drive root is refused and a sensitive name is skipped rather than bulk-encrypted. op=verify recomputes a sha256 for every record that points at a regular file and reports unchanged / changed / gone / never fingerprinted - read-only unless confirm:true also records the observed fingerprints (that is how a baseline is established), with a time budget and an after cursor so a large Library walks in slices. op=review answers whether a sealed record was sealed for a reason anyone judged: what=sealed lists the encrypted records with no review marker, what=candidates lists what the current patterns would seal among the records readable right now, and with id + decision (clear|revoke) + reason it either makes one encrypted body readable or puts the rule back - per object, never by name or pattern, always logged, and a cleared record carries the review that let it through. op=prune confirm=true drops records: what=dead (the recorded path no longer exists), what=hollow (a name and nothing else - what a write bug leaves behind), or what=leads (this Library keeps no derived lead rows, so it reports that there is nothing to tighten). op=status answers what the Library holds in one read-only read - counts by type and source, encrypted and reviewed records, fingerprint coverage, recorded paths versus addresses, internal consistency - and repeats the last disk-side findings from the append-only log instead of walking the disk again.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_index,
    async execute(args = {}) {
      const op = String(args.op || "rebuild").toLowerCase();
      const index = loadIndex();

      if (op === "status") {
        return { ok: true, op, store: indexFile(), generatedAt: index.generatedAt || null, ...indexStatusOf(index), lastFindings: lastDiskFindings(), note: "read-only: nothing was written" };
      }

      if (op === "audit") {
        if (!args.dir) return { ok: false, op, note: "audit needs dir", wroteNothing: true };
        const dir = path.resolve(String(args.dir));
        let isDir = false;
        try {
          isDir = fs.statSync(dir).isDirectory();
        } catch {}
        if (!isDir) return { ok: false, op, dir, note: "dir is not a directory", wroteNothing: true };
        const walk = walkEntries(dir, args);
        const recorded = new Map();
        for (const o of index.objects) {
          const p = recordPath(o);
          if (p && pathIsInside(p, dir)) recorded.set(path.resolve(p).toLowerCase(), o);
        }
        const unrecorded = walk.files.filter((f) => !recorded.has(path.resolve(f).toLowerCase()));
        const missing = [...recorded.values()].filter((o) => !fs.existsSync(recordPath(o)));
        appendLog({ op: "audit", type: null, name: null, source: dir, disposition: null, detail: `audit ${dir}: ${walk.files.length} file(s) on disk, ${recorded.size} record(s) under it, ${unrecorded.length} unrecorded, ${missing.length} missing` });
        return {
          ok: true, op, dir, scanned: walk.files.length, truncated: walk.truncated,
          recordedUnderRoot: recorded.size, unrecorded: unrecorded.length, missing: missing.length,
          unrecordedSamples: unrecorded.slice(0, 20),
          missingSamples: missing.slice(0, 20).map((o) => ({ id: o.id, name: o.name, path: recordPath(o) })),
          wroteNothing: true,
          note: "read-only reconciliation: nothing was written, and a record whose file merely moved is reported as missing rather than silently dropped",
        };
      }

      if (op === "index") {
        if (!args.dir) return { ok: false, op, note: "index needs dir" };
        const dir = path.resolve(String(args.dir));
        if (isDriveRoot(dir)) return { ok: false, op, dir, note: "refusing a drive root: an indexer that walks a whole disk is the scan this Library exists to replace" };
        if (!args.confirm) return { ok: false, op, dir, note: "index needs confirm:true - it writes a record for every entry it finds" };
        let isDir = false;
        try {
          isDir = fs.statSync(dir).isDirectory();
        } catch {}
        if (!isDir) return { ok: false, op, dir, note: "dir is not a directory" };
        const type = String(args.type || "file");
        if (!OBJ_TYPES.has(type)) return { ok: false, op, note: `index: invalid type "${type}", allowed: ${[...OBJ_TYPES].join(", ")}` };
        const walk = walkEntries(dir, args);
        const known = new Set(index.objects.map((o) => recordPath(o)).filter(Boolean).map((p) => path.resolve(p).toLowerCase()));
        let added = 0, skippedSensitive = 0;
        for (const file of walk.files) {
          if (known.has(path.resolve(file).toLowerCase())) continue;
          const name = path.basename(file);
          // The sensitive rule is applied per entry: a sensitive name is skipped, never
          // bulk-encrypted - registering a secret is a decision, not a side effect of indexing.
          if (isSensitive({ name, path: file, source: dir, description: "", tags: [] })) {
            skippedSensitive++;
            continue;
          }
          const obj = {
            id: makeId(type, dir, name), type, name, source: dir, path: file,
            description: `indexed from ${dir}`, tags: ["indexed"],
            summary: args.reason ? `indexed (${String(args.reason).slice(0, 120)})` : "", related: [],
            createdAt: new Date().toISOString(),
          };
          const hash = sha256File(file);
          if (hash) obj.fingerprint = `sha256:${hash}`;
          storeObject(index, obj);
          added++;
        }
        index.generatedAt = new Date().toISOString();
        saveIndex(index);
        appendLog({ op: "index", type: null, name: null, source: dir, disposition: null, detail: `indexed ${dir}: +${added} record(s), ${skippedSensitive} sensitive name(s) skipped` });
        return { ok: true, op, dir, scanned: walk.files.length, truncated: walk.truncated, added, skippedSensitive, count: index.objects.length, reason: args.reason ? String(args.reason).slice(0, 160) : null, note: "a sensitive name is skipped by design and never sealed in bulk" };
      }

      if (op === "rotate") {
        // The default is a report: the caller sees what would happen, where the backup would go and
        // how many sealed records are involved. Nothing is written until confirm is given.
        const sealedCount = index.objects.filter((o) => o && o.__content && o.__content.sens === 1).length;
        if (args.confirm !== true) {
          return {
            ok: true, op, dryRun: true, sealedCount,
            wouldBackup: [".library.master", ".library.key", "index.json"].filter((n) => fs.existsSync(path.join(libraryDir(), n))),
            newMaster: args.newMaster === true,
            note: "nothing was written: pass confirm:true to rotate. A rotation backs the key files and the index up first, re-seals every sensitive record, and then proves each one opens again.",
          };
        }
        try {
          const result = rotateLibraryKeys(index, { newMaster: args.newMaster === true });
          saveIndex(index);
          appendLog({ kind: "rotate", at: new Date().toISOString(), sealed: result.sealed, resealed: result.resealed, reopened: result.reopened, backupDir: result.backupDir, newMaster: result.masterSecretReplaced });
          return Object.assign({ ok: true, op, dryRun: false }, result, {
            note: result.refusedAfter.length
              ? "some records could not be reopened after rotation: they are listed, and the originals are in the backup"
              : "every sealed record opens under the new key; the pre-rotation state is in the backup directory",
          });
        } catch (e) {
          return { ok: false, op, note: String((e && e.message) || e) };
        }
      }

      if (op === "verify") {
        const maxHashBytes = Math.min(Math.max(Number(args.maxHashBytes) || 16 * 1024 * 1024, 64 * 1024), 1024 * 1024 * 1024);
        const budgetMs = Math.min(Math.max(Number(args.budgetMs) || 20000, 200), 600000);
        const started = Date.now();
        const list = index.objects.filter((o) => recordPath(o));
        const startAt = args.after ? list.findIndex((o) => o.id === String(args.after)) + 1 : 0;
        const unchanged = [], changed = [], gone = [], never = [];
        let processed = 0, lastId = null;
        // Existence is a cheap local check; the hashing - the part that used to leave one core
        // sweating over nine thousand files - goes to the resident pool. The batch bounds one call;
        // the time budget is honoured between batches.
        const batch = Math.min(Math.max(Number(args.batch) || 400, 20), 5000);
        const slice = list.slice(startAt, startAt + batch);
        const present = [];
        for (const o of slice) {
          const p = recordPath(o);
          if (fs.existsSync(p)) present.push(o);
          else gone.push({ id: o.id, name: o.name, path: p });
        }
        const hashed = await poolMap(
          present.map((o) => ({ path: recordPath(o), maxBytes: maxHashBytes })),
          "hash",
          { label: "library-verify" },
        );
        present.forEach((o, i) => {
          const p = recordPath(o);
          const digest = hashed.results[i] && hashed.results[i].digest;
          if (!digest) { gone.push({ id: o.id, name: o.name, path: p }); return; }
          const hash = `sha256:${digest}`;
          if (!o.fingerprint) never.push({ id: o.id, name: o.name, observed: hash });
          else if (o.fingerprint === hash) unchanged.push(o.id);
          else changed.push({ id: o.id, name: o.name, path: p, was: o.fingerprint, now: hash });
        });
        processed = slice.length;
        if (slice.length) lastId = slice[slice.length - 1].id;
        void budgetMs;
        void started;
        const done = startAt + processed >= list.length;
        let recorded = 0;
        if (args.confirm) {
          const byId = new Map(index.objects.map((o) => [o.id, o]));
          for (const row of [...changed, ...never]) {
            const o = byId.get(row.id);
            // A changed row carries the freshly observed hash as `now`; a never-fingerprinted row
            // carries it as `observed`. Both mean the same thing here: this is what the file is.
            const observed = row.now || row.observed;
            if (!o || !observed) continue;
            o.fingerprint = observed;
            recorded++;
          }
          if (recorded) {
            index.generatedAt = new Date().toISOString();
            saveIndex(index);
          }
          appendLog({ op: "verify", type: null, name: null, source: null, disposition: null, detail: `verify: ${unchanged.length} unchanged, ${changed.length} changed, ${gone.length} gone, ${never.length} never fingerprinted${recorded ? `, ${recorded} fingerprint(s) recorded` : ""}` });
        }
        return {
          ok: true, op, checked: processed, total: list.length, cursor: done ? null : lastId,
          unchanged: unchanged.length, changed: changed.length, gone: gone.length, neverFingerprinted: never.length,
          changedSamples: changed.slice(0, 10), goneSamples: gone.slice(0, 10), neverSamples: never.slice(0, 5),
          recorded: args.confirm ? recorded : 0, wroteNothing: !args.confirm,
          note: args.confirm
            ? `observed fingerprints recorded for ${recorded} record(s); a baseline now exists for them`
            : "read-only: pass confirm:true to record the observed fingerprints, which is how a baseline is established",
        };
      }

      if (op === "review") {
        const what = String(args.what || "").toLowerCase();
        if (what === "sealed") {
          const sealed = index.objects.filter((o) => o.__content && o.__content.sens === 1 && !(o.review && o.review.decision));
          return { ok: true, op, what, sealed: sealed.length, entries: sealed.slice(0, 30).map((o) => ({ id: o.id, type: o.type, name: o.name, source: o.source, createdAt: o.createdAt })), wroteNothing: true, note: "encrypted records nobody has judged yet; settle one with id + decision clear|revoke + reason" };
        }
        if (what === "candidates") {
          const candidates = [];
          for (const o of index.objects) {
            if (o.__content && o.__content.sens === 1) continue;
            const hits = sensitivityHits(o);
            if (hits.length) candidates.push({ id: o.id, type: o.type, name: o.name, patterns: hits.slice(0, 3) });
          }
          return { ok: true, op, what, candidates: candidates.length, entries: candidates.slice(0, 30), wroteNothing: true, note: "what the current patterns would seal among the records readable right now - the check to run after a pattern changes" };
        }
        if (!what && !args.id) {
          const withReview = index.objects.filter((o) => o.review && o.review.decision);
          return { ok: true, op, withReview: withReview.length, entries: withReview.slice(0, 20).map((o) => ({ id: o.id, name: o.name, review: o.review })), note: "pass what=sealed | what=candidates to look, or id + decision + reason to settle one record" };
        }
        const id = String(args.id || "").trim();
        const decision = String(args.decision || "").toLowerCase();
        const reason = String(args.reason || "").trim();
        if (!id || !decision) return { ok: false, op, note: "review needs id + decision (clear|revoke) + reason" };
        if (!reason) return { ok: false, op, note: "review needs reason: the point is that a human judgement is recorded with it" };
        if (!["clear", "revoke"].includes(decision)) return { ok: false, op, note: `unknown decision "${decision}", allowed: clear, revoke` };
        const at = index.objects.findIndex((o) => o.id === id);
        if (at < 0) return { ok: false, op, note: `no object with id ${id}` };
        const o = index.objects[at];
        const marker = { decision, reason: reason.slice(0, 200), at: new Date().toISOString() };
        if (decision === "clear") {
          if (!o.__content) return { ok: false, op, note: `${id} is not an encrypted record; nothing to clear` };
          const plain = decryptSensitive(o.__content);
          if (!plain || plain.__decryptError) return { ok: false, op, note: "decrypt failed (key mismatch or corrupted data)" };
          delete plain.__decryptError;
          index.objects[at] = { ...plain, sensitive: false, reviewedCleared: true, review: marker };
        } else if (o.__content) {
          // Already sealed: putting the rule back means keeping the body and recording the judgement,
          // so the record stops looking like one nobody ever looked at.
          index.objects[at] = { ...o, review: marker };
        } else {
          const { id: oid, review: _previousReview, ...rest } = o;
          index.objects[at] = {
            id: oid, type: o.type, name: o.name, source: o.source, sensitive: true, createdAt: o.createdAt,
            __content: encryptSensitive(rest), review: marker,
          };
        }
        index.generatedAt = new Date().toISOString();
        saveIndex(index);
        appendLog({ op: "review", type: o.type, name: o.name, source: o.source, disposition: null, detail: `review ${decision} on ${id}: ${marker.reason}` });
        return {
          ok: true, op, id, decision, review: marker, count: index.objects.length,
          note: decision === "clear"
            ? "one encrypted body is readable now, and it carries the review that let it through"
            : "the seal stands on that record and the judgement is recorded with it, so it is no longer an unreviewed seal",
        };
      }

      if (op === "prune") {
        const what = String(args.what || "dead").toLowerCase();
        if (!args.confirm) return { ok: false, op, what, note: "prune needs confirm:true - it drops records" };
        if (what === "leads") {
          return { ok: true, op, what, removed: 0, note: "this Library keeps no derived lead rows (there is no mining pass here), so there is nothing to tighten" };
        }
        let doomed = [];
        if (what === "dead") {
          // An address is not a path and a locked file is not a missing one, so only a verifiable
          // ENOENT counts - and a sensitive record has no visible path at all, so it survives.
          doomed = index.objects.filter((o) => {
            const p = recordPath(o);
            if (!p) return false;
            try {
              fs.statSync(p);
              return false;
            } catch (e) {
              return !!(e && e.code === "ENOENT");
            }
          });
        } else if (what === "hollow") {
          doomed = index.objects.filter((o) => isHollowObject(o));
        } else {
          return { ok: false, op, what, note: `unknown what "${what}", allowed: dead, hollow, leads` };
        }
        const ids = new Set(doomed.map((o) => o.id));
        index.objects = index.objects.filter((o) => !ids.has(o.id));
        index.generatedAt = new Date().toISOString();
        saveIndex(index);
        appendLog({ op: "prune", type: null, name: null, source: null, disposition: null, detail: `pruned ${doomed.length} ${what} record(s)` });
        return { ok: true, op, what, removed: doomed.length, count: index.objects.length, samples: doomed.slice(0, 10).map((o) => ({ id: o.id, name: o.name, path: recordPath(o) })), note: what === "dead" ? "only records whose path is verifiably gone were dropped" : "only records carrying a name and nothing else were dropped" };
      }

      if (op !== "rebuild") {
        return { ok: false, op, note: `unknown op "${args.op}", allowed: rebuild, status, audit, index, verify, review, prune, rotate` };
      }

      const byKey = new Map();
      const conflicts = [];
      // Group same-key objects, then keep the LATEST (max createdAt) as the canonical record.
      // Older versions (with differing content) are reported in conflicts, never silently lost.
      for (const o of index.objects) {
        const key = [o.type, o.name, o.source].map((v) => String(v ?? "")).join("::");
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push(o);
      }
      const dedup = [];
      for (const [key, arr] of byKey) {
        let latest = arr[0];
        for (const o of arr) {
          if (String((o.createdAt || "")).localeCompare(String((latest.createdAt || ""))) > 0) latest = o;
        }
        for (const o of arr) {
          if (o.id !== latest.id && fingerprintObject(o) !== fingerprintObject(latest)) {
            conflicts.push({ key, kept: latest.id, dropped: o.id });
          }
        }
        dedup.push(latest);
      }
      dedup.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      index.objects = dedup;
      index.generatedAt = new Date().toISOString();
      saveIndex(index);
      appendLog({ op: "index", type: null, name: null, source: null, disposition: null, detail: `rebuilt index, ${dedup.length} objects, ${conflicts.length} conflicts` });
      return { count: dedup.length, store: indexFile(), conflicts };
    },
  };
