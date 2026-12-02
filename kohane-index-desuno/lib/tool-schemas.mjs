// kohane-index-desuno - the model-facing tool input schemas.
//
// One JSON Schema per tool, expressed as an MCP JSON Schema (object + properties + required),
// shared by every entry point so DSH, MCP and the CLI describe the same tools the same way.
//
// This table was the first block extracted from lib/core.mjs. It is pure literals: it imports
// nothing and every tool reads it once, when its entry object is constructed. core.mjs still
// re-exports it, so `TOOL_INPUT_SCHEMAS` remains part of the module's public surface.
export const TOOL_INPUT_SCHEMAS = {
  library_record: {
    type: "object",
    properties: {
      type: { type: "string", description: "Object type: tool|plugin|env|file|product|knowledge|persona|image|document|table|audio|work_record|log|workspace|reference|other" },
      name: { type: "string", description: "Object name, e.g. 'game-drive.ps1' / 'llm_toolkit_api' / 'daily report'" },
      source: { type: "string", description: "Source workspace/directory, e.g. 'D:\\projects\\demo' or '/home/user/projects/demo'" },
      path: { type: "string", description: "Absolute path of the object (tool/file/directory); for env/port, an address" },
      description: { type: "string", description: "One-line purpose/description" },
      tags: { type: "array", items: { type: "string" }, description: "Tags such as workspace/tool/python/sdk/game/vtuber/summary (used for retrieval filtering)" },
      summary: { type: "string", description: "Extra structured summary (may be multiline)" },
      links: { type: "array", items: { type: "string" }, description: "Cross-object links: object ids or 'type:name:source' keys to associate; stored as the object's related list" },
    },
    required: ["type", "name", "source"],
  },
  library_index: {
    type: "object",
    properties: {
      op: { type: "string", description: "rebuild (default) | status | audit | index | verify | review | prune | rotate" },
      dir: { type: "string", description: "audit/index: directory to reconcile or register; a drive root is refused by index" },
      depth: { type: "number", description: "audit/index: how many levels below dir to walk; default 2, max 6" },
      maxFiles: { type: "number", description: "audit/index: entry ceiling; default 200, max 2000" },
      includeDirs: { type: "boolean", description: "index: also register directories (as workspace records); default false" },
      type: { type: "string", description: "index: force one object type; default file" },
      what: { type: "string", description: "review: sealed | candidates | (omit to list reviewed records); prune: dead | hollow | leads (default dead)" },
      id: { type: "string", description: "review: the object to act on" },
      decision: { type: "string", description: "review: clear (make one encrypted body readable) | revoke (put the rule back)" },
      reason: { type: "string", description: "review/index: what the judgement was for; required by review and recorded in the append-only log" },
      after: { type: "string", description: "verify: cursor - the id of the last object checked; the next call continues after it" },
      maxHashBytes: { type: "number", description: "verify: up to this size a file is hashed whole, above it by size plus head and tail; default 16 MiB" },
      budgetMs: { type: "number", description: "verify: time budget for this slice; default 20000, max 600000" },
      confirm: { type: "boolean", description: "index/verify/prune: required by index and prune; for verify it records the observed fingerprints" },
    },
    additionalProperties: false,
    required: [],
  },
  library_query: {
    type: "object",
    properties: {
      query: { type: "string", description: "Free-text keyword, e.g. 'ffmpeg' / 'game automation' / 'vtuber daily'" },
      type: { type: "string", description: "Filter by type: tool|plugin|env|file|product|knowledge|persona|image|document|table|audio|work_record|log|workspace|reference|other" },
      tags: { type: "array", items: { type: "string" }, description: "Filter by tags, e.g. ['game'] or ['python','sdk']" },
      limit: { type: "number", description: "Max results, default 20, max 100" },
      cursor: { type: "string", description: "Pagination cursor: pass the previous nextCursor to continue (stream/batch)" },
      pageSize: { type: "number", description: "Page size with cursor: return this many per page (defaults to limit)" },
    },
    required: [],
  },
  library_detect: {
      "type": "object",
      "properties": {
          "op": {
              "type": "string",
              "description": "scan (default) | list | add | remove | propose"
          },
          "force": {
              "type": "boolean",
              "description": "scan: re-register even if already present; default skips already-registered items"
          },
          "cross": {
              "type": "boolean",
              "description": "scan: cross-check scanned items against known objects; list items not yet in the Library"
          },
          "type": {
              "type": "string",
              "description": "add: tool | env"
          },
          "name": {
              "type": "string",
              "description": "add/remove: candidate name"
          },
          "path": {
              "type": "string",
              "description": "add: absolute path (or a URL for a service env)"
          },
          "alts": {
              "type": "array",
              "items": {
                  "type": "string"
              },
              "description": "add: alternative paths across platforms (optional)"
          },
          "desc": {
              "type": "string",
              "description": "add: what the tool/env is for"
          },
          "dir": {
              "type": "string",
              "description": "propose: directory to look for executables/scripts"
          },
          "maxFiles": {
              "type": "number",
              "description": "propose: max files to inspect; default 500"
          },
          "confirm": {
              "type": "boolean",
              "description": "add: proceed despite a collision with a built-in candidate"
          }
      },
      "additionalProperties": false
  },
  library_vcs: {
    type: "object",
    properties: {
      op: { type: "string", description: "status (default) | decorate | repo | info" },
      path: { type: "string", description: "status/repo: the file or directory to ask about" },
      dir: { type: "string", description: "repo: a directory inside the repository (same as path)" },
      paths: { type: "array", items: { type: "string" }, description: "decorate: the paths to decorate in one call" },
      fresh: { type: "boolean", description: "bypass the per-repository cache (default false; the cache lives 2 seconds)" },
    },
    required: ["op"],
    additionalProperties: false,
  },

  library_audio: {
    type: "object",
    properties: {
      op: { type: "string", description: "peaks (default) | capabilities | export | pcm | play | score | sweep | info | synth | kbs | kbw | kbm | mix | kba | kbb | kbi | ztdw | lmkit" },
      path: { type: "string", description: "peaks: one audio file to measure (WAV or AIFF, PCM); kbs/kbw/kbm: one .kbs score, .kbw envelope or .kbm mix to read; score: a .mid file, or a .m/.m2/.pmd/.m26/.s98 PC-98 music file rendered through the borrowed OPNA emulation; lm4: one LM4 drumkit list" },
      dir: { type: "string", description: "sweep: a directory to walk for audio files; lm4: a LM4 content directory to scan into kits and sample totals" },
      buckets: { type: "number", description: "how many min/max buckets to return; default 512, max 20000" },
      threads: { type: "number", description: "sweep/mix: how many cores to use; defaults to the machine, and KOHANE_THREADS overrides it" },
      compare: { type: "boolean", description: "sweep: also run the same work on one core and report the speed-up" },
      maxFiles: { type: "number", description: "sweep: cap on files inspected; default 500, max 5000" },
      notes: { type: "array", description: "synth: note events [{t, dur, pitch, vel?, wave?}], t/dur in seconds, pitch as a MIDI key; kbs: the note list to write into the .kbs score" },
      wave: { type: "string", description: "synth: default oscillator for the score: sine | square | saw | triangle (default square); kbs: the score's default oscillator" },
      adsr: { type: "object", description: "synth/kbs: envelope {a, d, s, r} - attack/decay/release in seconds, sustain as a level 0..1" },
      filter: { type: "object", description: "synth: a per-voice state-variable filter - {type: lowpass | highpass | bandpass, cutoff in Hz, q?, env?: {amount, a, d, s, r}}; env.amount is the cutoff multiple at full envelope, so 9 opens a 400 Hz resting cutoff to 4 kHz" },
      pitchEnv: { type: "object", description: "synth: a linear ramp on the note's own frequency - {amount, time}; the note's pitch is the frequency at the attack and amount is where the ramp ends, so -0.75 falls two octaves in time seconds" },
      table: { type: "string", description: "synth: name of an entry in tables, used as the voice in place of the oscillator" },
      tables: { type: "object", description: "synth: wavetable set - {name: {frameSize, layers, frames: [{morph, layers}]}}; a note may carry morph (position across the frames) and layer (harmonic layer, chosen so the note does not alias when left out)" },
      tablesFile: { type: "string", description: "synth: a JSON file holding {name: wav path} or {name: {wav, frameSize}}, read back through readTable - the alternative to tables inline, since a built-in recipe is code rather than data" },
      sampleRate: { type: "number", description: "synth: output sample rate; default 44100; kbs: the sample rate the score records; kbw: the source's sample rate" },
      seconds: { type: "number", description: "score: how many seconds of a PC-98 music file to render through the OPNA emulation (default 30)" },
      title: { type: "string", description: "kbs: the score title; also used for the companion .kbv view" },
      bpm: { type: "number", description: "kbs: tempo in beats per minute" },
      key: { type: "string", description: "kbs: the key or scale name, e.g. 'D double-harmonic minor'" },
      parts: { type: "array", description: "kbs: part names for the score's voices" },
      source: { type: "string", description: "kbw: a WAV/FLAC file whose min/max buckets become the envelope written to --out; kba/kbb: the WAV/AIFF or .sf2 source; kbi: one .fxp or .ffp preset to convert" },
      bucketSize: { type: "number", description: "kbw: samples per min/max bucket when writing an envelope; default 512" },
      channelCount: { type: "number", description: "kbw: channel count recorded in the envelope; default 1" },
      layout: { type: "object", description: "kbs: when out is given, also write a companion .kbv view - {lanes, octaveLines, palette}" },
      instruments: { type: "object", description: "kbs: one entry per part saying how it sounds - {name} for an instrument name with no parameters, or {wave, adsr, gain, pan}. The synth takes one envelope per score, so a part's envelope lives here rather than on its notes" },
      arrangement: { type: "boolean", description: "kbs: render the whole arrangement instead of replaying one part - each lane plays with the wave and envelope its instrument declares, then the lanes are summed at their own gain and pan; the report carries every lane's own peak, which is what a build's recorded stem peaks can be checked against" },
      score: { type: "string", description: "mix: the .kbs score to render through the mix; notes route to the track whose name equals their part, notes without a part go to the first track" },
      mix: { type: "string", description: "mix: the .kbm mix document whose gain/pan/bus routing is applied" },
      tracks: { type: "array", description: "kbm: the track list to write - [{name, gain, pan, route, effects?, sampler?}], where sampler is {kit} naming an LM4 drumkit list for the mixer to play instead of synthesising" },
      buses: { type: "array", description: "kbm: the bus list to write - [{name, gain, effects?}]" },
      master: { type: "object", description: "kbm: the master strip - {gain, effects?}" },
      tier: { type: "string", description: "kba/kbb: the storage tier - adpcm (default) | lossless | raw; the tier is the volume knob" },
      targetRate: { type: "number", description: "kbb: sample rate the converted samples are downsampled toward (default 22050); sources at least twice the target take the honest 2:1 low-pass decimation" },
      ext: { type: "string", description: "kbi: the preset extension to walk in batch mode (default .fxp; .ffp for the plain four-char-id shape)" },
      index: { type: "number", description: "ztdw: the flat sample-directory index to extract from the merge file" },
      sample: { type: "string", description: "ztdw: extract the sample whose recorded name matches, instead of an index" },
      out: { type: "string", description: "synth: optional destination; given, the PCM is written as WAV or FLAC there (format follows the extension or the format key); kbs: the .kbs score destination; kbw: the .kbw envelope destination; mix: the mixed WAV/FLAC destination" },
      format: { type: "string", description: "synth: wav | flac, used when out is given and the extension says nothing" },
      dryRun: { type: "boolean", description: "synth: report without writing when out is given" },
    },
    required: ["op"],
    additionalProperties: false,
  },

  library_flp: {
      "type": "object",
      "properties": {
          "op": {
              "type": "string",
              "enum": ["summary", "verify", "events", "rewrite", "notes", "score", "notes-write", "playlist-write"],
              "description": "summary (default) | verify | events | rewrite | notes | score | notes-write | playlist-write"
          },
          "path": {
              "type": "string",
              "description": "Absolute path of the FL Studio project (.flp, or any FLhd container)"
          },
          "out": {
              "type": "string",
              "description": "Destination path for op=verify, op=rewrite, op=notes-write or op=playlist-write"
          },
          "limit": {
              "type": "number",
              "description": "Max records listed in op=events, or max notes per pattern in op=notes; default 40"
          },
          "pattern": {
              "type": "number",
              "description": "op=notes, op=score or op=notes-write: which pattern, by its index in the stream (0-based); omit for every pattern"
          },
          "bpm": {
              "type": "number",
              "description": "op=score: tempo to use when the project carries none this reader can find (FL 10 writes it elsewhere); defaults to event 156"
          },
          "title": {
              "type": "string",
              "description": "op=score: title for the score; defaults to the project's file name"
          },
          "notes": {
              "type": "array",
              "description": "op=notes-write: the notes to write, each {tick, channel, length, note, velocity} - the fields decodeFlpNotes reports",
              "items": {
                  "type": "object",
                  "properties": {
                      "tick": { "type": "number" },
                      "channel": { "type": "number" },
                      "length": { "type": "number" },
                      "note": { "type": "number" },
                      "velocity": { "type": "number" }
                  },
                  "required": ["tick", "channel", "note"],
                  "additionalProperties": false
              }
          },
          "keep": {
              "type": "string",
              "enum": ["replace", "append"],
              "description": "op=notes-write: replace the pattern's notes (default) or append to them"
          },
          "entries": {
              "type": "array",
              "description": "op=playlist-write: the records to rewrite, each {index, position} - index is the record number inside event 233 (0-based), position is the u32 written at its offset 0",
              "items": {
                  "type": "object",
                  "properties": {
                      "index": { "type": "number" },
                      "position": { "type": "number" }
                  },
                  "required": ["index", "position"],
                  "additionalProperties": false
              }
          }
      },
      "additionalProperties": false
  },
  library_sniff: {
      "type": "object",
      "properties": {
          "path": {
              "type": "string",
              "description": "Absolute path of one file to identify"
          },
          "dir": {
              "type": "string",
              "description": "Directory to sweep for mismatches (alternative to path)"
          },
          "maxFiles": {
              "type": "number",
              "description": "Max files inspected in dir mode; default 500"
          },
          "deep": {
              "type": "boolean",
              "description": "Recurse into subdirectories in dir mode; default true"
          }
      },
      "additionalProperties": false
  },
  library_format: {
      "type": "object",
      "properties": {
          "op": {
              "type": "string",
              "description": "kbo | kb | list | scan | learn | add | remove | analyzer-add | analyzer-remove | draft | deps | report | deliver | unseal | kpb-install | kpb-list | kpb-verify | kpb-remove | kpb-build"
          },
          "dir": {
              "type": "string",
              "description": "scan/report: directory to inspect"
          },
          "maxFiles": {
              "type": "number",
              "description": "scan/report: max files to inspect; default 1000 (scan) / 1500 (report)"
          },
          "out": {
              "type": "string",
              "description": "draft/report: output path; defaults to $DSH_HOME/library/reports[/drafts]/<kind>-<timestamp>.zip|json"
          },
          "draft": {
              "type": "string",
              "description": "report: draft id or path to build the archive from (only the items you select)"
          },
          "include": {
              "type": "array",
              "items": {
                  "type": "string"
              },
              "description": "report: item ids from the draft to include (e.g. [\"f1\",\"f3\"]); \"all\" or includeAll:true for every item"
          },
          "includeAll": {
              "type": "boolean",
              "description": "report: include every item of the draft"
          },
          "pathDetail": {
              "type": "string",
              "description": "draft/report: user-level path detail - none (default, no paths at all) | dirs (sanitised directory names) | full (sanitised paths)"
          },
          "depth": {
              "type": "number",
              "description": "draft/report: directory depth kept in dirs mode; default 3"
          },
          "excludeDir": {
              "type": "array",
              "items": {
                  "type": "string"
              },
              "description": "draft/report: literal strings to replace with <excluded> in any path"
          },
          "deps": {
              "type": "boolean",
              "description": "report: collect format->format relationships; default true"
          },
          "names": {
              "type": "boolean",
              "description": "deps/report: include imported DLL names (treated as user-level, sealable); default false"
          },
          "seal": {
              "type": "string",
              "description": "report: passphrase to seal the user-level fields (paths, DLL names) with AES-256-GCM - you keep the passphrase and can reopen it locally with op=unseal"
          },
          "passphrase": {
              "type": "string",
              "description": "unseal: the passphrase used when sealing"
          },
          "file": {
              "type": "string",
              "description": "deliver: the report archive to show (defaults to the newest one); unseal: the archive containing a sealed layer"
          },
          "ui": {
              "type": "boolean",
              "description": "report: after writing the archive, show it in the platform's own dialog so the user decides (mail / save / open / delete); never an automatic send"
          },
          "headless": {
              "type": "boolean",
              "description": "report/deliver: skip the dialog and return manual delivery instructions instead (servers, SSH, no GUI)"
          },
          "autoCloseMs": {
              "type": "number",
              "description": "report/deliver: close the dialog automatically after N ms (0 = wait for the user)"
          },
          "selfTest": {
              "type": "boolean",
              "description": "deliver: open the dialog and close it after ~1.5 s to verify that the window works on this host"
          },
          "keepLocal": {
              "type": "boolean",
              "description": "draft: also keep the RAW unredacted context locally as an encrypted Library object (open with library_decrypt)"
          },
          "ext": {
              "type": "string",
              "description": "learn/add/remove: file extension without the dot"
          },
          "paths": {
              "type": "array",
              "items": {
                  "type": "string"
              },
              "description": "learn: sample file paths of that type (2+ recommended; headers are intersected)"
          },
          "bytes": {
              "type": "number",
              "description": "learn: how many leading bytes of the intersected prefix to store; default 8 (drops version/build fields), min 2 max 16"
          },
          "format": {
              "type": "string",
              "description": "learn/add: format name to register (defaults to the extension)"
          },
          "type": {
              "type": "string",
              "description": "learn/add: family - document|image|audio|video|archive|executable|database|font|model"
          },
          "sig": {
              "type": "string",
              "description": "add: magic bytes as hex, e.g. \"50 4f 43 50\""
          },
          "textExtension": {
              "type": "string",
              "description": "add: register a plain-text extension instead (e.g. myext)"
          },
          "nameRule": {
              "type": "string",
              "description": "add: regex matched against name/path, defining a local artifact role"
          },
          "role": {
              "type": "string",
              "description": "add: role name used with nameRule"
          },
          "expect": {
              "type": "string",
              "description": "add: expected family for nameRule (enables mismatch checks on it)"
          },
          "note": {
              "type": "string",
              "description": "learn/add: short human note"
          },
          "confirm": {
              "type": "boolean",
              "description": "learn/add: proceed despite a built-in conflict or an unusually short signature"
          },
          "name": {
              "type": "string",
              "description": "analyzer-add/analyzer-remove: analyzer name (re-registering the same name replaces it)"
          },
          "exe": {
              "type": "string",
              "description": "analyzer-add: external command to invoke (absolute path, or a bare name resolved on PATH)"
          },
          "exts": {
              "type": "array",
              "items": {
                  "type": "string"
              },
              "description": "analyzer-add: file extensions this analyzer claims, e.g. [\"foo\",\"bar\"] (without dots)"
          },
          "matchName": {
              "type": "string",
              "description": "analyzer-add: regex matched against the file name - an alternative or addition to exts"
          },
          "args": {
              "type": "array",
              "items": {
                  "type": "string"
              },
              "description": "analyzer-add: argv template; every {path} is replaced with the target path"
          },
          "parse": {
              "type": "string",
              "description": "analyzer-add: json (stdout parsed into fields.data) | text (raw stdout into fields.text); default json"
          },
          "timeoutMs": {
              "type": "number",
              "description": "analyzer-add: command timeout in ms; default 30000 (clamped 1000-300000)"
          },
          "kind": {
              "type": "string",
              "description": "analyzer-add: the kind analyze_object reports for it; defaults to the analyzer name"
          }
      },
      "additionalProperties": false,
      "required": [
          "op"
      ]
  },

  library_decrypt: {
    type: "object",
    properties: {
      id: { type: "string", description: "Object id to decrypt (the id of a sensitive item from library_query)" },
    },
    required: ["id"],
  },
  library_export: {
    type: "object",
    properties: {
      format: { type: "string", description: "json | ndjson; default json" },
      path: { type: "string", description: "Absolute export target path; defaults to the library directory" },
    },
    required: [],
  },
  library_encoding: { type: "object", properties: {}, required: [] },
  library_adb: {
    type: "object",
    properties: {
      action: { type: "string", description: "Operation: devices|restart-server|reboot|reboot-recovery|reboot-bootloader|shell|info-system|info-cpu|info-memory|device-details|bugreport|install|uninstall|list-packages|logcat|push|pull|launch|screenshot|screenrecord|root-check|remote-connect" },
      device: { type: "string", description: "Device serial (from 'devices'); omit for single device" },
      command: { type: "string", description: "Shell command to run on device (action=shell)" },
      package: { type: "string", description: "Package name (action=install/uninstall/launch)" },
      apk: { type: "string", description: "Local APK path (action=install)" },
      local: { type: "string", description: "Local file/folder path (action=push/pull; also screenshot/screenrecord output)" },
      remote: { type: "string", description: "Device path (action=push/pull)" },
      target: { type: "string", description: "ip:port to connect (action=remote-connect)" },
      lines: { type: "number", description: "Logcat line count (default 100)" },
      seconds: { type: "number", description: "Screenrecord duration seconds (default 10, max 180)" },
      record: { type: "boolean", description: "When true, record this operation into the Library as a work_record" },
    },
    required: ["action"],
  },
  library_plugin: {
    type: "object",
    properties: {
      op: { type: "string", description: "list | show | roles | unlinked | numbered | scan | discover | learn | add | remove | rename | brand | provenance | export | export-links | import-links" },
      dir: { type: "string", description: "scan/learn: native plugin database directory; auto-detected when omitted" },
      roots: { type: "array", items: { type: "string" }, description: "discover/learn: plugin folders to inspect; defaults to the platform's VST3/CLAP/VST2 locations plus KOHANE_PLUGIN_ROOTS" },
      binaries: { type: "boolean", description: "learn: also walk the machine's plugin folders; default true" },
      target: { description: "show/remove/rename/provenance: an entry id or Kohane name; rename also accepts an array to rename several at once", oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
      passphrase: { type: "string", description: "export-links/import-links: seal or open the link file with this passphrase" },
      capability: { type: "string", description: "add: the functional word of the new capability (e.g. \"Maximizer\")" },
      function: { type: "string", description: "add/rename: the functional word that follows the brand (Filter -> \"Kohane Bassline Filter\"); a batch rename may contain {n}, replaced by the target's position" },
      name: { type: "string", description: "rename: an explicit replacement name that wins over brand + function" },
      role: { type: "string", description: "add: one of the role taxonomy values (see op=roles)" },
      brand: { type: "string", description: "brand: the family name; omit to read the current one (default \"Kohane Bassline\")" },
      query: { type: "string", description: "list: keyword filter over the Kohane name, functional word and role" },
      limit: { type: "number", description: "list: max entries returned; default 100 (max 400)" },
      maxFiles: { type: "number", description: "scan/discover/learn: max files inspected; default 600 (max 5000)" },
      path: { type: "string", description: "export: output path; defaults to $DSH_HOME/library/plugins.<format>" },
      format: { type: "string", description: "export: json | ndjson | md; default json" },
      note: { type: "string", description: "add/rename: a short note kept with the entry" },
      confirm: { type: "boolean", description: "rename/add: proceed despite a name collision" },
      detail: { type: "boolean", description: "scan/discover/learn: also report the local locations that were inspected (omitted by default, so no location detail leaves the tool)" },
    },
    additionalProperties: false,
    required: ["op"],
  },
  library_sessions: {
    type: "object",
    properties: {
      op: { type: "string", description: "list (default) | read | tail | search | record | status" },
      target: { type: "string", description: "read/tail/record: a session file or directory, a ZIP archive, \"<zip>#<member>\", or a fragment of a session id" },
      dir: { type: "string", description: "list/search: directory to walk; default $DSH_HOME/sessions" },
      query: { type: "string", description: "search: the phrase to look for (case-insensitive)" },
      content: { type: "boolean", description: "read/record: include the message text, not only the structure; default false for read, true for record" },
      maxFiles: { type: "number", description: "list/search: how many sessions to look at; default 200 (list) / 40 (search), max 4000" },
      maxRecords: { type: "number", description: "read/tail: record ceiling; default 2000 (read) / 200 (tail), max 200000" },
      maxChars: { type: "number", description: "read/record: character ceiling for returned or recorded text; default 20000 (read) / 4000 (record), max 400000" },
      maxHits: { type: "number", description: "search: how many matches to return; default 40, max 500" },
      frames: { type: "number", description: "tail: how many trailing frames to decode; default 40, max 2000" },
      titles: { type: "boolean", description: "list: also read each session's title from its first records; default true" },
      type: { type: "string", description: "record: object type for the recorded session; default log" },
    },
    additionalProperties: false,
    required: ["op"],
  },
};
