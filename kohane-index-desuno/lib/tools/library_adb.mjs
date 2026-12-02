// kohane-index-desuno - the library_adb tool, extracted from lib/core.mjs.
//
// A tool file imports core.mjs back, so the two modules form a cycle. It is safe only
// because nothing at THIS file's top level reads anything from core: the entry object is
// literals plus a schema from ./tool-schemas.mjs, and every core name is used inside an
// execute body, which runs long after both modules have finished initialising. Keep it
// that way - a top-level expression over a core name would throw before core is ready.

import { TOOL_INPUT_SCHEMAS } from "../tool-schemas.mjs";
import {
  ADB_ACTIONS, appendLog, commitRecord, ensureLibrary, loadIndex, makeId,
  payloadDir, runAdb,
} from "../core.mjs";
import path from "node:path";

export const library_adb =   {
    name: "library_adb",
    description:
      "Manage an Android device over ADB (Android Debug Bridge) with legitimate developer operations only. Actions: devices, restart-server, reboot, reboot-recovery, reboot-bootloader, shell, info-system, info-cpu, info-memory, device-details, bugreport, install, uninstall, list-packages, logcat, push, pull, launch, screenshot, screenrecord, root-check, remote-connect. Requires USB debugging enabled on the device. Use on your own test device only.",
    inputSchema: TOOL_INPUT_SCHEMAS.library_adb,
    async execute(args) {
      const action = args.action;
      const cfg = ADB_ACTIONS[action];
      if (!cfg) {
        throw new Error(`library_adb: unknown action "${action}", allowed: ${Object.keys(ADB_ACTIONS).join(", ")}`);
      }
      for (const k of cfg.need || []) {
        if (!args[k]) throw new Error(`library_adb: action "${action}" requires "${k}"`);
      }
      // One phone can answer to two serials at once - a USB connection and a wireless one report the
      // same handset - and adb then refuses every device-scoped command with "more than one
      // device/emulator", which is a sentence about adb rather than about this tool. So a caller that
      // names no device gets one picked for it when the answer is unambiguous, and an explicit refusal
      // that lists the serials when it is not. `devices` and the server-restart pair are exempt: the
      // first is the command that lists them, and the second is not device-scoped at all.
      let device = args.device || "";
      let picked = null;
      if (!device && !cfg.restart && action !== "devices") {
        const listed = await runAdb(["devices", "-l"]);
        const rows = String(listed.out || "")
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith("List of devices") && /^\S+\s+device\b/.test(l));
        const shapes = rows.map((row) => ({
          serial: row.split(/\s+/)[0],
          model: (/\bmodel:(\S+)/.exec(row) || [])[1] || "",
        }));
        const models = [...new Set(shapes.map((s) => s.model || s.serial))];
        if (shapes.length === 1) {
          device = shapes[0].serial;
          picked = { serial: device, why: "it is the only device attached" };
        } else if (shapes.length > 1 && models.length === 1) {
          device = shapes[0].serial;
          picked = { serial: device, why: `both rows report ${models[0]}, so they are one device on two transports` };
        } else if (shapes.length > 1) {
          return {
            ok: false,
            action,
            code: -2,
            out: "",
            err: `more than one device and none named: ${shapes.map((s) => s.serial + (s.model ? ` (${s.model})` : "")).join(", ")}`,
            note: "pass device=<serial> to choose one",
            recorded: false,
          };
        }
      }
      let result;
      if (cfg.restart) {
        // kill-server / start-server are global (no -s).
        const k = await runAdb(["kill-server"]);
        const s = await runAdb(["start-server"]);
        result = { ok: s.ok || k.ok, code: s.code || k.code, out: (k.out + "\n" + s.out).trim(), err: (k.err + "\n" + s.err).trim() };
      } else if (cfg.details) {
        // Two Android versions, because a handset can carry two: ro.build.* describes the system
        // partition and ro.vendor.build.* the vendor one, and they commonly differ by a whole release
        // on this class of device (the fingerprint line still names the vendor baseline). Reporting
        // only the first invites a reader to take it for the machine's one version.
        const props = [
          "ro.product.model", "ro.product.brand", "ro.product.manufacturer", "ro.product.device",
          "ro.build.version.release", "ro.build.version.sdk",
          "ro.vendor.build.version.release", "ro.vendor.build.version.sdk",
        ];
        let out = "";
        let ok = false;
        for (const p of props) {
          const r = await runAdb(["shell", "getprop", p], { device });
          if (r.ok) { ok = true; out += `${p}=${r.out.trim()}\n`; }
        }
        result = { ok, code: ok ? 0 : -1, out, err: ok ? "" : "no device property returned" };
      } else if (cfg.screenshot || cfg.screenrecord) {
        const isShot = !!cfg.screenshot;
        ensureLibrary();
        const remote = `/sdcard/kohane-index-${isShot ? "shot" : "rec"}-${Date.now()}.${isShot ? "png" : "mp4"}`;
        const secs = Math.min(Math.max(args.seconds || 10, 1), 180);
        const capArgs = isShot
          ? ["shell", "screencap", "-p", remote]
          : ["shell", "screenrecord", "--time-limit", String(secs), remote];
        const cap = await runAdb(capArgs, { device, timeoutMs: isShot ? 30000 : (secs + 10) * 1000 });
        if (!cap.ok) {
          result = cap;
        } else {
          const local = args.local || path.join(payloadDir(), `${isShot ? "shot" : "rec"}-${Date.now()}.${isShot ? "png" : "mp4"}`);
          const pull = await runAdb(["pull", remote, local], { device });
          await runAdb(["shell", "rm", remote], { device });
          result = { ok: pull.ok, code: pull.code, out: pull.out, err: pull.err, local };
        }
      } else {
        result = await runAdb(cfg.args(args), { device, timeoutMs: cfg.timeoutMs });
      }
      let recorded = false;
      if (args.record) {
        const index = loadIndex();
        const obj = {
          id: makeId("work_record", "adb", action),
          type: "work_record",
          name: `adb:${action}`,
          source: "adb",
          path: device || String(result.out || "").split("\n")[0].slice(0, 300),
          description: `adb ${action}${device ? " on " + device : ""}`,
          tags: ["adb", "android"],
          summary: String(result.out || result.err || "").slice(0, 2000),
          createdAt: new Date().toISOString(),
        };
        commitRecord(index, obj, "confirm", "adb operation record");
        recorded = true;
      }
      appendLog({ op: "adb", type: null, name: null, source: "adb", disposition: null, detail: `action=${action} device=${device || "(auto)"} ok=${result.ok}` });
      return { ok: result.ok, action, code: result.code, out: result.out, err: result.err, ...(result.local ? { local: result.local } : {}), ...(picked ? { picked } : {}), recorded };
    },
  };
