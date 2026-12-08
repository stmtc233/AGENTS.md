#!/usr/bin/env node
/**
 * Mechanically enforces commit message conventions:
 * - Conventional header: <type>(<scope>): <summary> (scope optional)
 * - Summary <= 35 chars, no trailing period
 * - Optional body separated by a blank line, 1-8 '- ' bullet lines
 * - Optional doc-sync verification when governance/context docs are in changedFiles
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HEADER_RE =
  /^(feat|fix|refactor|perf|docs|test|build|chore)(\([a-z0-9._/-]+\))?: (.+)$/;

export function validateCommitMessage(rawMessage, options = {}) {
  const errors = [];
  const text = rawMessage
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("#"))
    .join("\n")
    .trim();

  if (!text) {
    return { ok: false, errors: ["Commit message is empty."] };
  }

  const lines = text.split(/\r?\n/);
  const header = lines[0];
  const match = header.match(HEADER_RE);
  if (!match) {
    errors.push(
      "Header must match 'type(scope): summary' with type in feat|fix|refactor|perf|docs|test|build|chore."
    );
  } else {
    const summary = match[3].trim();
    const chars = Array.from(summary).length;
    if (chars > 35) {
      errors.push(`Header summary too long (${chars} chars > 35): '${summary}'`);
    }
    if (/[。.]$/.test(summary)) {
      errors.push("Header summary must not end with a period.");
    }
  }

  let bodyLines = [];
  if (lines.length > 1) {
    if (lines[1].trim() !== "") {
      errors.push("Blank line required between header and commit body.");
    }
    bodyLines = lines
      .slice(2)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^(Co-authored-by|Signed-off-by):/i.test(l));

    if (bodyLines.length > 8) {
      errors.push(`Commit body has too many bullets (${bodyLines.length} > 8).`);
    }
    for (let i = 0; i < bodyLines.length; i++) {
      if (!bodyLines[i].startsWith("- ")) {
        errors.push(`Body line ${i + 1} must start with '- '.`);
      }
    }
  }

  // Enforce doc-sync acknowledgement when code and PROJECT_CONTEXT.md/AGENTS.md change together
  const changedFiles = options.changedFiles || [];
  const docTargets = changedFiles.filter(
    (f) => f === "PROJECT_CONTEXT.md" || f === "AGENTS.md" || f.startsWith("docs/agents/")
  );
  const codeChanged = changedFiles.some(
    (f) => !f.endsWith(".md") && f !== "CLAUDE.md"
  );
  if (docTargets.length > 0 && codeChanged) {
    const bodyText = bodyLines.join("\n");
    const hasSyncLine = docTargets.some(
      (doc) =>
        bodyText.includes(`同步更新`) && bodyText.includes(path.basename(doc))
    );
    if (!hasSyncLine) {
      errors.push(
        `Commit updates both code and ${docTargets.join(", ")}; include '- 同步更新 <filename>' in body.`
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const args = process.argv.slice(2);
  let msgArg = null;
  let useStaged = false;
  let changedFiles = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--staged") {
      useStaged = true;
    } else if (a === "--changed" && args[i + 1]) {
      changedFiles = args[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (!msgArg) {
      msgArg = a;
    }
  }

  if (useStaged) {
    const out = execFileSync("git", ["diff", "--cached", "--name-only"], {
      encoding: "utf8",
    });
    changedFiles = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  const input =
    !msgArg || msgArg === "--stdin" || msgArg === "-"
      ? fs.readFileSync(0, "utf8")
      : fs.readFileSync(msgArg, "utf8");

  const res = validateCommitMessage(input, { changedFiles });
  for (const err of res.errors) console.error(`ERROR: ${err}`);
  if (res.ok) console.log("OK: commit message valid.");
  process.exit(res.ok ? 0 : 1);
}
