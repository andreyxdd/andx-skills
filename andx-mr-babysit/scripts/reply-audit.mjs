#!/usr/bin/env node
// Postcondition: every reviewer note has a reply from the MR author.
//   node reply-audit.mjs DISCUSSIONS.json --author <mr-author-login> [--waiting id,id]
// File: [{"id":"...","resolved":false,"notes":[{"author":"login"}, ...]}, ...] in note order,
// system notes dropped, top-level comments included (normalize gh/glab output to this shape).
// Unanswered = not resolved, opened by someone else, last note not by the MR author.
// --waiting lists ids parked for a human decision. Exit 1 and list the rest.
import fs from "node:fs";

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? (argv[i + 1] ?? "") : "";
};
const author = opt("--author").toLowerCase();
if (!author) {
  console.log("reply-audit: FAIL --author is required");
  process.exit(1);
}
const waiting = new Set(opt("--waiting").split(",").map((s) => s.trim()).filter(Boolean));
const by = (n) => String(n?.author ?? "").toLowerCase();
const bad = JSON.parse(fs.readFileSync(argv[0], "utf8"))
  .filter((d) => !d.resolved && d.notes?.length && by(d.notes[0]) !== author && by(d.notes.at(-1)) !== author)
  .map((d) => d.id)
  .filter((id) => !waiting.has(id));
if (bad.length) {
  console.log(`reply-audit: FAIL reviewer notes without a reply: ${bad.join(", ")}`);
  process.exit(1);
}
console.log("reply-audit: PASS");
