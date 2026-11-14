// Pack stories/stories.json -> out/sb{0..N-1} + out/sb_idx.json for the badge.
// Each story file is plain ASCII text: "TITLE\nBODY" (keeps Espruino fonts happy).
// Usage: node tools/pack.js [stories.json] [outdir]
//        node tools/pack.js --selftest   (packs 3 built-in samples to out-selftest/)
"use strict";
const fs = require("fs");
const path = require("path");

const BUDGET_BYTES = 900 * 1024; // badge flash available to Storage
const TITLE_MAX = 44;            // chars, fits 2 red title lines at 34px
const BODY_MIN = 300, BODY_MAX = 1600; // chars (~60-300 words)

const SELFTEST_STORIES = [
  { title: "Test: The Night Bus to San Jose",
    body: "Sample story one. " + "She rode the last bus south and studied under the dome light. ".repeat(12),
    source: "selftest" },
  { title: "Test: Dumplings and Debugging",
    body: "Sample story two. " + "He sold dumplings by day and learned to code at night. ".repeat(12),
    source: "selftest" },
  { title: "Test: The Library Card",
    body: "Sample story three. " + "The library card was free, and so was the future it opened. ".repeat(12),
    source: "selftest" },
];

function toAscii(s) {
  return String(s)
    .replace(/[“”„]/g, '"').replace(/[‘’‚]/g, "'")
    .replace(/[—–]/g, "-").replace(/…/g, "...")
    .replace(/ /g, " ").replace(/\t/g, " ")
    .replace(/[^\x09\x0A\x20-\x7E]/g, "?");
}

function clean(s) {
  return toAscii(s).replace(/\s+\n/g, "\n").replace(/\n\s+/g, "\n")
    .replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function pack(stories, outdir, selftest) {
  const errors = [], warnings = [];
  const cleanStories = stories.map((st, i) => {
    const title = clean(st.title || "");
    const body = clean(st.body || "");
    if (!title) errors.push(`story ${i}: empty title`);
    if (title.length > TITLE_MAX)
      errors.push(`story ${i} "${title.slice(0, 30)}...": title ${title.length} chars > ${TITLE_MAX}`);
    if (!selftest && body.length < BODY_MIN)
      warnings.push(`story ${i}: body ${body.length} chars < ${BODY_MIN} (a bit short)`);
    if (body.length > BODY_MAX)
      errors.push(`story ${i}: body ${body.length} chars > ${BODY_MAX}`);
    return { title, body, source: st.source || "" };
  });

  fs.mkdirSync(outdir, { recursive: true });
  let total = 0;
  const fileBytes = {};
  cleanStories.forEach((st, i) => {
    const data = st.title + "\n" + st.body + "\n";
    const buf = Buffer.from(data, "ascii");
    fs.writeFileSync(path.join(outdir, "sb" + i), buf);
    fileBytes["sb" + i] = buf.length;
    total += buf.length;
  });
  const idx = { count: cleanStories.length, titles: cleanStories.map(s => s.title) };
  const idxBuf = Buffer.from(JSON.stringify(idx), "ascii");
  fs.writeFileSync(path.join(outdir, "sb_idx.json"), idxBuf);
  total += idxBuf.length;
  const stateBuf = Buffer.from(JSON.stringify({ s: -1, p: 0 }), "ascii"); // fresh: first press opens story 1
  fs.writeFileSync(path.join(outdir, "sb_state.json"), stateBuf);
  total += stateBuf.length;

  // Attribution file (stays on the laptop, not uploaded).
  const src = cleanStories.map((s, i) =>
    `${String(i + 1).padStart(3)}. ${s.title}\n     ${s.source || "(no source recorded)"}`).join("\n");
  fs.writeFileSync(path.join(outdir, "SOURCES.txt"), src + "\n");

  return { errors, warnings, total, count: cleanStories.length, fileBytes };
}

function main() {
  const args = process.argv.slice(2);
  const selftest = args.includes("--selftest");
  const root = path.join(__dirname, "..");
  let stories, outdir;
  if (selftest) {
    stories = SELFTEST_STORIES;
    outdir = path.join(root, "out-selftest");
  } else {
    const inFile = args[0] || path.join(root, "stories", "stories.json");
    outdir = args[1] || path.join(root, "out");
    stories = JSON.parse(fs.readFileSync(inFile, "utf8"));
  }
  if (!Array.isArray(stories)) throw new Error("stories JSON must be an array");
  const r = pack(stories, outdir, selftest);
  console.log(`stories: ${r.count}  total storage: ${r.total} bytes (${(100 * r.total / BUDGET_BYTES).toFixed(1)}% of ~900KB)`);
  r.warnings.forEach(w => console.log("WARN: " + w));
  if (r.errors.length) {
    r.errors.forEach(e => console.log("ERROR: " + e));
    process.exit(1);
  }
  if (!selftest && r.count !== 100)
    console.log(`NOTE: expected 100 stories, got ${r.count} (the reader handles any count).`);
  console.log("OK -> " + outdir);
}

if (require.main === module) main();
module.exports = { pack, toAscii, clean };
