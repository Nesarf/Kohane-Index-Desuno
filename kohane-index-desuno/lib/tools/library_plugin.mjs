// kohane-index-desuno - the library_plugin tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  KOHANE_CAPABILITIES, KOHANE_PLUGIN_FLAGSHIP, KOHANE_PLUGIN_ROLES, PLUGIN_FUNCTION_VOCAB, appendLog, classifyPluginRole,
  derivedKohaneName, distinctPlugins, envelope, extractFunctionWord, findPluginDatabase, kohaneNameTaken,
  libraryDir, loadPluginPack, normalizePluginPack, pluginKey, pluginPackFile, pluginSlug,
  resolveKohanePlugins, roleFunctionWord, savePluginPack, scanPluginDatabase, scanPluginInstallations, sealWithPassphrase,
  unsealWithPassphrase,
} from "../core.mjs";
import fs from "node:fs";
import path from "node:path";

export const library_plugin =   {
    name: "library_plugin",
    description: "Kohane's own plugin directory: every plugin capability kohane adopts is named inside one family - the uniform brand \"Kohane Bassline\" plus a functional word for what it does - so kohane depends on no third-party plugin or host at runtime, and no third-party product name appears in any result. op=list shows the directory (capability slots plus what this machine links to them), op=show one entry, op=roles the taxonomy, op=scan reads a native plugin database (state files, headers only), op=discover walks the machine's plugin folders (VST3/CLAP/VST2 binaries, headers and version strings only - nothing is loaded, registered or executed), op=learn folds both into this installation's local adoption pack at $DSH_HOME/library/plugins.local.json, op=add/remove/rename/brand personalise the directory, op=export writes it out and op=provenance shows - only when explicitly asked - which local plugin provides one capability, for cross-checking. Scanning never modifies what it scans and this tool performs no network I/O.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_plugin,
    async execute(args) {
      const op = String(args.op || "").toLowerCase();
      const packFile = pluginPackFile();
      const pack = loadPluginPack();
      const brief = (e) => ({
        id: e.id,
        name: e.name,
        function: e.function,
        role: e.role,
        origin: e.renamed ? `${e.origin}+personalised` : e.origin,
        linked: e.linked || 0,
      });
      const words = (arr) => arr.map((p) => p.word || roleFunctionWord(p.role));

      if (op === "roles") {
        return { ok: true, op, brand: pack.brand, roles: KOHANE_PLUGIN_ROLES, flagship: KOHANE_PLUGIN_FLAGSHIP, vocabulary: PLUGIN_FUNCTION_VOCAB.length, note: "role = what a capability does; the functional word in a name is derived from it" };
      }

      if (op === "list") {
        const all = resolveKohanePlugins(pack);
        let list = all;
        if (args.role) list = list.filter((e) => e.role === String(args.role));
        const q = String(args.query || "").trim().toLowerCase();
        if (q) list = list.filter((e) => [e.name, e.function, e.role, e.note].join(" ").toLowerCase().includes(q));
        const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 400);
        const byRole = {};
        for (const e of all) byRole[e.role] = (byRole[e.role] || 0) + 1;
        return {
          ok: true, op, file: packFile, brand: pack.brand,
          total: all.length, matched: list.length, linked: all.filter((e) => e.linked).length, byRole,
          entries: list.slice(0, limit).map(brief),
          preview: list.slice(0, limit).map((e) => `${e.name.padEnd(38)} ${e.role.padEnd(20)} ${e.linked ? `x${e.linked}` : "-"}`).join("\n"),
          note: "one family, one functional word per capability; run op=provenance for the local cross-check of a single entry",
        };
      }

      if (op === "show") {
        const key = String(args.target || "").trim().toLowerCase();
        if (!key) return { ok: false, op, note: "show needs target (id or Kohane name)" };
        const entries = resolveKohanePlugins(pack);
        const k = pluginKey(key);
        const hit = entries.find((e) => e.id === key || e.name.toLowerCase() === key)
          || entries.find((e) => pluginKey(e.name) === k)
          || entries.find((e) => `${e.name} ${e.function} ${e.role}`.toLowerCase().includes(key));
        if (!hit) return { ok: false, op, note: `no entry matches "${key}"` };
        return { ok: true, op, file: packFile, entry: brief(hit), roleMeaning: KOHANE_PLUGIN_ROLES[hit.role] || "", note: hit.note || "" };
      }

      // Two readiness reports over the directory: what this machine provides nothing for, and
       // which capabilities still carry a numbered fallback name instead of a chosen word.
      if (op === "unlinked" || op === "numbered") {
        const all = resolveKohanePlugins(pack);
        const byRole = {};
        for (const e of all) byRole[e.role] = (byRole[e.role] || 0) + 1;
        if (op === "unlinked") {
          const rows = all.filter((e) => !e.linked);
          return {
            ok: true, op, file: packFile, brand: pack.brand, total: all.length, unlinked: rows.length,
            byRole,
            entries: rows.map(brief),
            preview: rows.slice(0, 30).map((e) => `${e.name.padEnd(38)} ${e.role}`).join("\n"),
            note: "capabilities with no local link yet: run op=discover/learn to link this machine, or op=add / op=rename to shape the directory by hand",
          };
        }
        const numbered = all.filter((e) => /\s\d+$/.test(e.name));
        return {
          ok: true, op, file: packFile, brand: pack.brand, total: all.length, numbered: numbered.length,
          byRole,
          entries: numbered.map(brief),
          preview: numbered.slice(0, 30).map((e) => `${e.name.padEnd(38)} ${e.role}`).join("\n"),
          note: "numbered fallbacks come from the generic vocabulary; give one a chosen word with op=rename (target=<id or name>, function=\"<word>\")",
        };
      }

      if (op === "scan" || op === "discover" || op === "learn") {
        // Two discovery sources under one op family: an installation's own plugin database (state
        // files) and its plugin folders (VST3/CLAP/VST2 binaries). Both are read-only.
        const wantBinaries = op === "discover" || (op === "learn" && args.binaries !== false);
        const wantStates = op === "scan" || op === "learn";
        const doScan = op !== "discover";
        // A binary-only pass has no business looking at a state-file database.
        const dir = args.dir || (op === "discover" ? null : findPluginDatabase());
        const s = doScan && dir ? scanPluginDatabase(dir, Math.min(Math.max(Number(args.maxFiles) || 600, 1), 5000)) : null;
        const b = wantBinaries ? scanPluginInstallations({ maxFiles: args.maxFiles, roots: Array.isArray(args.roots) ? args.roots : null }) : null;
        if (op === "scan" && !dir) {
          return { ok: false, op, note: "no native plugin database found; pass dir or set KOHANE_FL_DIR (nothing was scanned)" };
        }
        if (op === "discover" && (!b || !b.roots.length)) {
          return { ok: false, op, note: "no plugin folder found; set KOHANE_PLUGIN_ROOTS to the folders to inspect (nothing was scanned)" };
        }

        const observed = [];
        if (s) for (const p of distinctPlugins(s.plugins)) {
          observed.push({
            ...p,
            kind: p.kind || "native-state",
            word: extractFunctionWord(p.localName),
            role: classifyPluginRole(p.localName, p.localCategory || ""),
          });
        }
        if (b) for (const p of b.plugins) observed.push(p);

        const known = new Map((pack.entries || []).map((e) => [pluginKey(e.localName), e]));
        const linked = [], fresh = [];
        for (const p of observed) (known.has(pluginKey(p.localName)) ? linked : fresh).push(p);

        if (op === "scan" || op === "discover") {
          const matched = words(observed.filter((p) => KOHANE_CAPABILITIES.some(([fn]) => pluginKey(fn) === pluginKey(p.word))));
          return {
            ok: true, op,
            source: [dir ? "native-plugin-database" : null, b && b.roots.length ? "plugin-folders" : null].filter(Boolean).join(" + "),
            ...(args.detail ? { dir: dir || null, roots: b ? b.roots : [] } : { dirs: [dir, ...(b ? b.roots : [])].filter(Boolean).length }),
            scanned: (s ? s.scanned : 0) + (b ? b.scanned : 0),
            states: s ? s.states : 0,
            plugins: observed.length,
            byKind: observed.reduce((a, p) => ((a[p.kind] = (a[p.kind] || 0) + 1), a), {}),
            arch: [...new Set(observed.map((p) => p.arch).filter(Boolean))],
            abi: [...new Set(observed.flatMap((p) => p.abi || []))],
            alreadyLinked: linked.length,
            newCapabilities: fresh.length,
            capabilityWords: [...new Set(matched)].sort().slice(0, 40),
            unmatchedWords: [...new Set(fresh.filter((p) => !p.word).map((p) => roleFunctionWord(p.role)))].sort(),
            truncated: (s ? s.truncated : false) || (b ? b.truncated : false),
            note: `read-only: ${observed.length} plugin(s) described by capability only; nothing was loaded, registered, executed or written - run op=learn to link them (pass detail:true to list the inspected locations)`,
          };
        }

        // learn: link observations to capabilities in the local pack (provenance stays local).
        const next = normalizePluginPack(pack);
        const byKey = new Map(next.entries.map((e) => [pluginKey(e.localName), e]));
        let added = 0, refreshed = 0;
        for (const p of observed) {
          const key = pluginKey(p.localName);
          if (!key) continue;
          const word = p.word || "";
          let e = byKey.get(key);
          if (!e) {
            e = {
              localName: p.localName, capability: word, name: "",
              role: p.role || classifyPluginRole(p.localName, p.localCategory || p.category || ""),
              kind: p.kind || "plugin", localCategory: p.localCategory || "", localVersion: p.version || null,
              localFile: p.file || "", origin: "discovered",
              note: word ? "" : "no functional word found in its name; give it one with op=rename",
              updatedAt: null,
            };
            next.entries.push(e);
            byKey.set(key, e);
            added++;
          } else {
            if (p.version) e.localVersion = p.version;
            if (p.file) e.localFile = p.file;
            if (p.localCategory && !e.localCategory) e.localCategory = p.localCategory;
            if (!e.capability) e.capability = word;
            refreshed++;
          }
        }
        const saved = savePluginPack(next);
        const after = resolveKohanePlugins(saved);
        appendLog({ op: "plugin-learn", type: "plugin", name: null, source: "local", disposition: null, detail: `linked ${added} new / ${refreshed} refreshed observation(s) across ${after.length} capabilities` });
        return {
          ok: true, op, file: packFile,
          ...(args.detail ? { dir: dir || null } : { dirs: 1 }),
          observed: observed.length, added, refreshed,
          total: after.length, linked: after.filter((e) => e.linked).length,
          generic: after.filter((e) => e.origin === "discovered" && !e.function).map((e) => e.name),
          byRole: after.reduce((acc, e) => ((acc[e.role] = (acc[e.role] || 0) + 1), acc), {}),
          note: "links are local bookkeeping: names stay kohane's own, and the local side is shown only by op=provenance",
        };
      }

      if (op === "add") {
        const word = String(args.capability || args.function || args.name || "").trim();
        if (!word) return { ok: false, op, note: "add needs capability (the functional word, e.g. \"Maximizer\")" };
        const role = String(args.role || "").trim() || classifyPluginRole(word, "");
        if (!KOHANE_PLUGIN_ROLES[role]) {
          return { ok: false, op, note: `unknown role "${role}"; allowed: ${Object.keys(KOHANE_PLUGIN_ROLES).join(", ")}` };
        }
        const next = normalizePluginPack(pack);
        const localName = `manual:${pluginSlug(word)}`;
        if (next.entries.some((e) => pluginKey(e.localName) === pluginKey(localName))) {
          return { ok: false, op, note: `capability "${word}" is already in the directory` };
        }
        next.entries.push({ localName, capability: word, name: "", role, kind: "capability", localCategory: "", localVersion: null, localFile: "", origin: "manual", note: String(args.note || "").slice(0, 200), updatedAt: null });
        const want = derivedKohaneName({ capability: word, role }, next.brand);
        if (!args.confirm && kohaneNameTaken(resolveKohanePlugins(next), want, localName)) {
          return { ok: false, op, note: `"${want}" is already taken; choose another functional word or pass confirm:true` };
        }
        const saved = savePluginPack(next);
        const now = resolveKohanePlugins(saved).find((e) => pluginKey(e.function) === pluginKey(word));
        appendLog({ op: "plugin-add", type: "plugin", name: now.name, source: "local", disposition: null, detail: `capability "${word}" added to the directory` });
        return { ok: true, op, file: packFile, entry: brief(now), note: `"${now.name}" is now part of the directory` };
      }

      if (op === "rename") {
        const targets = (Array.isArray(args.target) ? args.target : Array.isArray(args.targets) ? args.targets : [args.target])
          .map((t) => String(t || "").trim())
          .filter(Boolean);
        if (!targets.length) return { ok: false, op, note: "rename needs target (id or Kohane name); pass an array to rename several at once" };
        const fn = String(args.function || "").trim();
        const explicit = String(args.name || "").trim();
        if (!fn && !explicit) return { ok: false, op, note: "rename needs function (a functional word) and/or name (a full replacement name)" };
        if (explicit && targets.length > 1) {
          return { ok: false, op, note: "an explicit name can only be applied to one target; use function with {n} for a batch (e.g. \"Meter {n}\")" };
        }
        if (targets.length > 1 && fn && !fn.includes("{n}") && !args.confirm) {
          return { ok: false, op, note: `renaming ${targets.length} entries to one word would collide; put {n} in function (e.g. "Meter {n}") or pass confirm:true` };
        }
        let current = pack;
        const applied = [];
        const refused = [];
        for (let i = 0; i < targets.length; i++) {
          const key = targets[i];
          const resolved = resolveKohanePlugins(current);
          const k = pluginKey(key);
          const hit = resolved.find((e) => e.id === key.toLowerCase() || e.name.toLowerCase() === key.toLowerCase())
            || resolved.find((e) => pluginKey(e.name) === k)
            || resolved.find((e) => pluginKey(e.function) === k);
          if (!hit) {
            refused.push({ target: key, reason: "no entry matches" });
            continue;
          }
          const next = normalizePluginPack(current);
          const anchor = hit.sourceKey ? next.entries.find((x) => pluginKey(x.localName) === hit.sourceKey) : null;
          const e = anchor || (() => {
            const fresh = { localName: `manual:${pluginSlug(hit.function || hit.name)}`, capability: hit.function, name: "", role: hit.role, kind: "capability", localCategory: "", localVersion: null, localFile: "", origin: "manual", note: "", updatedAt: null };
            next.entries.push(fresh);
            return fresh;
          })();
          // {n} numbers a batch in the order the targets were given: that is what turns a pile of
          // numbered fallbacks into chosen words without hand-editing each one.
          const word = fn ? fn.replace(/\{n\}/g, String(i + 1)) : "";
          if (word) e.capability = word.slice(0, 40);
          if (explicit) e.name = explicit.slice(0, 80);
          if (args.note) e.note = String(args.note).slice(0, 200);
          e.updatedAt = new Date().toISOString();
          const want = derivedKohaneName({ ...e, function: e.capability }, next.brand);
          if (!args.confirm && kohaneNameTaken(resolved, want, e.localName)) {
            refused.push({ target: key, reason: `"${want}" is already taken` });
            continue;
          }
          current = next;
          applied.push({ from: hit.name, to: want });
        }
        if (!applied.length) {
          return { ok: false, op, note: `nothing renamed (${refused.map((r) => r.target + ": " + r.reason).join("; ")})` };
        }
        const saved = savePluginPack(current);
        const after = resolveKohanePlugins(saved);
        const last = applied[applied.length - 1].to;
        appendLog({ op: "plugin-rename", type: "plugin", name: last, source: "local", disposition: null, detail: `${applied.length} capability(ies) renamed, last: ${last}` });
        return {
          ok: true, op, file: packFile, renamed: applied.length, applied, refused,
          entry: applied.length === 1 ? brief(after.find((e) => e.name === last) || after[0]) : undefined,
          note: applied.length === 1 ? `renamed "${applied[0].from}" -> "${applied[0].to}"` : `renamed ${applied.length} entries; ${refused.length} refused`,
        };
      }

      if (op === "export-links" || op === "import-links") {
        // The local link table is what makes the directory true for THIS machine. Carrying it to
        // another one is a deliberate act: export writes plain JSON or a sealed envelope, and import
        // merges by observed name without overwriting an existing link unless asked.
        const file = args.path ? String(args.path) : path.join(libraryDir(), "links.json");
        if (op === "export-links") {
          const payload = {
            version: 1, brand: pack.brand, generatedAt: new Date().toISOString(),
            links: (pack.entries || []).map((e) => ({
              localName: e.localName, capability: e.capability, name: e.name, role: e.role, kind: e.kind,
              localCategory: e.localCategory, localVersion: e.localVersion, localFile: e.localFile,
              origin: e.origin, note: e.note,
            })),
          };
          const body = args.passphrase
            ? JSON.stringify(sealWithPassphrase(String(args.passphrase), payload))
            : JSON.stringify(payload, null, 2);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, body, "utf8");
          appendLog({ op: "plugin-export-links", type: "plugin", name: path.basename(file), source: "local", disposition: null, detail: `exported ${payload.links.length} link(s)${args.passphrase ? " (sealed)" : ""}` });
          return { ok: true, op, file, links: payload.links.length, sealed: !!args.passphrase, bytes: Buffer.byteLength(body), note: args.passphrase ? "sealed with the passphrase you supplied; the same passphrase opens it on the other machine" : "plain JSON: every local observation is in it, so treat the file accordingly" };
        }
        if (!fs.existsSync(file)) return { ok: false, op, note: `no link file at ${file}` };
        let raw;
        try {
          raw = JSON.parse(fs.readFileSync(file, "utf8"));
        } catch (e) {
          return { ok: false, op, note: `unreadable link file: ${String(e && e.message || e)}` };
        }
        if (raw && raw.v === 1 && raw.ct) {
          if (!args.passphrase) return { ok: false, op, note: "that link file is sealed; pass passphrase" };
          const opened = unsealWithPassphrase(String(args.passphrase), raw);
          if (!opened || opened.__unsealError) return { ok: false, op, note: "unseal failed (wrong passphrase or corrupted file)" };
          raw = opened;
        }
        const links = Array.isArray(raw && raw.links) ? raw.links : [];
        if (!links.length) return { ok: false, op, file, note: "that file carries no links" };
        const next = normalizePluginPack(pack);
        const byKey = new Map(next.entries.map((e) => [pluginKey(e.localName), e]));
        let added = 0, updated = 0, skipped = 0;
        for (const l of links) {
          const localName = String((l && l.localName) || "").trim();
          if (!localName) continue;
          const key = pluginKey(localName);
          const row = {
            localName, capability: String(l.capability || "").slice(0, 40), name: String(l.name || "").slice(0, 80),
            role: KOHANE_PLUGIN_ROLES[l.role] ? l.role : "", kind: String(l.kind || "plugin").slice(0, 24),
            localCategory: String(l.localCategory || "").slice(0, 80), localVersion: l.localVersion ? String(l.localVersion).slice(0, 40) : null,
            localFile: String(l.localFile || "").slice(0, 260), origin: "discovered",
            note: String(l.note || "").slice(0, 200), updatedAt: new Date().toISOString(),
          };
          const hit = byKey.get(key);
          if (hit && !args.confirm) {
            skipped++;
            continue;
          }
          if (hit) {
            Object.assign(hit, row);
            updated++;
            continue;
          }
          next.entries.push(row);
          byKey.set(key, row);
          added++;
        }
        const saved = savePluginPack(next);
        appendLog({ op: "plugin-import-links", type: "plugin", name: path.basename(file), source: "local", disposition: null, detail: `imported links: +${added}, ~${updated}, skipped ${skipped}` });
        return { ok: true, op, file, added, updated, skipped, total: resolveKohanePlugins(saved).length, note: skipped ? `${skipped} existing link(s) left alone; pass confirm:true to overwrite them` : "links merged" };
      }

      if (op === "brand") {
        const entries = resolveKohanePlugins(pack);
        const brand = String(args.brand || "").trim();
        if (!brand) {
          return { ok: true, op, file: packFile, brand: pack.brand, sample: entries.slice(0, 6).map((e) => e.name), note: "no brand given: this is the current family name" };
        }
        const next = normalizePluginPack(pack);
        next.brand = brand.slice(0, 60);
        next.entries = next.entries.map((e) => ({ ...e }));
        const saved = savePluginPack(next);
        const after = resolveKohanePlugins(saved);
        // A renamed entry stores the name the brand was applied to, so a brand change would not
        // reach the numbered ones; re-derive the plain ones from their capability word.
        appendLog({ op: "plugin-brand", type: "plugin", name: saved.brand, source: "local", disposition: null, detail: `capability family renamed to ${saved.brand}` });
        return {
          ok: true, op, file: packFile, brand: saved.brand, total: after.length,
          personalised: after.filter((e) => e.renamed).length,
          sample: after.slice(0, 6).map((e) => e.name),
          note: `every capability that was not personalised by hand now reads "${saved.brand} <functional word>"`,
        };
      }

      if (op === "provenance") {
        // The only path that shows third-party names: local cross-check of ONE entry, on request.
        const key = String(args.target || "").trim();
        if (!key) return { ok: false, op, note: "provenance needs target (id or Kohane name); it shows the local cross-check for one entry only" };
        const k = pluginKey(key);
        const entries = resolveKohanePlugins(pack);
        const hit = entries.find((e) => e.id === key.toLowerCase() || e.name.toLowerCase() === key.toLowerCase()) || entries.find((e) => pluginKey(e.name) === k || pluginKey(e.function) === k);
        if (!hit) return { ok: false, op, note: `no entry matches "${key}"` };
        const rows = hit.sourceKey
          ? (pack.entries || []).filter((e) => pluginKey(e.localName) === hit.sourceKey)
          : [];
        return {
          ok: true, op, entry: { id: hit.id, name: hit.name, function: hit.function, role: hit.role },
          localCount: rows.length,
          local: rows.map((e) => ({ name: e.localName, kind: e.kind, category: e.localCategory || null, version: e.localVersion || null, file: e.localFile || null })),
          note: "local cross-check data, kept on this machine only; it is deliberately absent from the directory, its exports and every other result",
        };
      }

      if (op === "remove") {
        const key = String(args.target || "").trim();
        if (!key) return { ok: false, op, note: "remove needs target" };
        const k = pluginKey(key);
        const resolved = resolveKohanePlugins(pack);
        const hit = resolved.find((e) => e.id === key.toLowerCase() || e.name.toLowerCase() === key.toLowerCase())
          || resolved.find((e) => pluginKey(e.name) === k || pluginKey(e.function) === k);
        if (!hit) return { ok: false, op, note: `no entry matches "${key}"` };
        const next = normalizePluginPack(pack);
        const before = next.entries.length;
        // A curated capability with no local link has nothing to drop: the directory is code, the
        // links are data.
        next.entries = next.entries.filter((e) => pluginKey(e.localName) !== pluginKey(`manual:${pluginSlug(hit.function)}`) && pluginKey(e.capability || "") !== pluginKey(hit.function));
        if (next.entries.length === before) {
          return { ok: false, op, note: `"${hit.name}" is a curated capability with no local link; it cannot be removed (use op=rename to re-purpose it)` };
        }
        const saved = savePluginPack(next);
        appendLog({ op: "plugin-remove", type: "plugin", name: hit.name, source: "local", disposition: null, detail: `dropped ${before - next.entries.length} local link(s)` });
        return { ok: true, op, file: packFile, removed: before - next.entries.length, total: resolveKohanePlugins(saved).length, note: `dropped ${before - next.entries.length} local link(s); the capability directory is unaffected` };
      }

      if (op === "export") {
        const entries = resolveKohanePlugins(pack);
        const fmt = ["json", "ndjson", "md"].includes(String(args.format || "").toLowerCase()) ? String(args.format).toLowerCase() : "json";
        const out = args.path || path.join(libraryDir(), `plugins.${fmt}`);
        const row = (e) => ({ id: e.id, name: e.name, function: e.function, role: e.role, origin: e.origin, linked: e.linked || 0 });
        let body;
        if (fmt === "ndjson") {
          body = entries.map((e) => JSON.stringify(row(e))).join("\n") + "\n";
        } else if (fmt === "md") {
          body = [
            `# ${pack.brand} capability directory`,
            "",
            `Family brand: \`${pack.brand}\` - ${entries.length} capabilities. A capability is named for what it does; the local plugin that provides it is deliberately not part of this file.`,
            "",
            "| Kohane capability | role | functional word | origin | local links |",
            "|---|---|---|---|---|",
            ...entries.map((e) => `| ${e.name} | ${e.role} | ${e.function} | ${e.origin} | ${e.linked || 0} |`),
            "",
          ].join("\n");
        } else {
          body = JSON.stringify({ version: 2, brand: pack.brand, flagship: KOHANE_PLUGIN_FLAGSHIP, generatedAt: new Date().toISOString(), entries: entries.map(row) }, null, 2) + "\n";
        }
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, body, "utf8");
        appendLog({ op: "plugin-export", type: "plugin", name: path.basename(out), source: "local", disposition: null, detail: `exported ${entries.length} capabilities as ${fmt}` });
        return { ok: true, op, file: out, format: fmt, total: entries.length, bytes: Buffer.byteLength(body), note: "written locally; capability names only - the local side stays in the pack" };
      }

      return { ok: false, op, note: `unknown op "${args.op}", allowed: list, show, roles, unlinked, numbered, scan, discover, learn, add, remove, rename, brand, provenance, export, export-links, import-links` };
    }
  };
