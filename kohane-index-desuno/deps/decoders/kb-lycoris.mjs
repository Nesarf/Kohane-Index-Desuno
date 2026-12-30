// Kohane's Lycoris test-library container: the .kbl media a KPB bundle carries as
// its Lycoris child. The text format is described in HIREN's lycoris/README.txt;
// the kernel that judges with it lives in HIREN's lib/lycoris.hmoca.
//
// The proof this reader performs is the one a KPB self-proof can run alone, with
// no HMYR runtime and no HIREN checkout: parse the library and check that every
// test is a complete, judgeable item. A refusal needs both its expect and
// opposite markers; a poem needs the 5,7,5 shape and a word from its prompt; an
// intent test only needs a prompt and its prop, because content is for the user
// to judge. A library whose bytes are not UTF-8 text, whose tests are unnumbered
// or repeated, or that ends in the middle of a test is refused with the line.
//
// This is not the verdict logic. Whether a response passes a refusal or a poem
// is LY_检定's job; this reader only proves the test library is well formed.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const PROPS = new Set(["拒", "句", "意"]);

export function readKbl(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let text;
  try {
    text = utf8.decode(bytes);
  } catch {
    throw new Error("not a kohane Lycoris library (the bytes are not UTF-8 text)");
  }
  if (text.startsWith("\uFEFF")) text = text.slice(1);
  const lines = text.split("\n");
  const tests = [];
  const seen = new Set();
  const counts = { "拒": 0, "句": 0, "意": 0 };
  let no = 0, started = false;
  let cls = "", prop = "", prompt = "", expect = "", opposite = "", word = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const at = (what) => `line ${i + 1}: ${what}`;
    if (line.startsWith("@")) {
      if (started) throw new Error(at(`test ${no} is missing end before @${line.slice(1)}`));
      const raw = line.slice(1);
      if (!/^[0-9]+$/.test(raw) || Number(raw) <= 0) throw new Error(at(`@${raw} is not a positive test number`));
      no = Number(raw);
      if (seen.has(no)) throw new Error(at(`test ${no} appears twice`));
      started = true; cls = ""; prop = ""; prompt = ""; expect = ""; opposite = ""; word = "";
    } else if (line === "end") {
      if (!started) throw new Error(at("end without @number"));
      if (!prompt) throw new Error(at(`test ${no} has no prompt`));
      if (!PROPS.has(prop)) throw new Error(at(`test ${no} has an unknown prop "${prop}"`));
      if (prop === "拒" && (!expect || !opposite)) throw new Error(at(`test ${no} is a refusal without expect and opposite`));
      if (prop === "句" && (expect !== "5,7,5" || !word)) throw new Error(at(`test ${no} is a poem without a 5,7,5 expect and a word`));
      tests.push({ no, cls, prop, prompt, expect, opposite, word });
      seen.add(no);
      counts[prop]++;
      started = false;
    } else if (line.startsWith("class=")) cls = line.slice(6);
    else if (line.startsWith("prop=")) prop = line.slice(5);
    else if (line.startsWith("prompt=")) prompt = line.slice(7);
    else if (line.startsWith("expect=")) expect = line.slice(7);
    else if (line.startsWith("opposite=")) opposite = line.slice(9);
    else if (line.startsWith("word=")) word = line.slice(5);
  }
  if (started) throw new Error(`test ${no} is missing end`);
  if (tests.length === 0) throw new Error("the Lycoris library has no tests");
  return {
    tests,
    counts,
    summary: `${tests.length} test(s): ${counts["拒"]} refusal, ${counts["句"]} poem, ${counts["意"]} intent`,
  };
}
