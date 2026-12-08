#!/usr/bin/env node
/**
 * Executable validator for AGENTS.md repositories and downstream projects.
 * Enforces routing-table sync, link integrity, entry-shim invariants,
 * context-window line/byte budgets, leak hygiene, prose hygiene, and optional UI copy lints.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HISTORICAL_RULES = [
  { label: "原先", re: /原先/ },
  { label: "以前", re: /以前/ },
  { label: "旧版", re: /(?<!新)旧版(?!本)/ },
  { label: "曾经", re: /曾经/ },
  { label: "改为", re: /改为/ },
  { label: "现已", re: /现已/ },
];
const PLACEHOLDER_RE = /(?<!等)待确认/;
const AI_SLOP_PHRASES = [
  "无缝",
  "赋能",
  "一站式",
  "极致",
  "全方位",
  "总而言之",
  "值得注意的是",
  "希望对你有帮助",
];
const PERSONAL_PATH_RE = /(?:^|[\s`"'(])(?:\/Users\/|\/home\/|[A-Za-z]:\\)/;
const SECRET_LITERAL_RE =
  /(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/;
const LEAKED_PROJECT_NAMES = ["SyncTrack"];
const UI_CURLY_QUOTE_RE = /[\u4e00-\u9fff][^\n]*[“”][^\n]*/;
const UI_ASCII_ELLIPSIS_RE = /[\u4e00-\u9fff]\.\.\./;

function stripNonProse(text) {
  const lines = text.split(/\r?\n/);
  const kept = [];
  let inFence = false;
  let fenceChar = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      kept.push("");
      continue;
    }
    if (inFence) {
      kept.push("");
      continue;
    }
    const cleaned = line
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/`[^`]*`/g, "")
      .replace(/「[^」]*」/g, "");
    kept.push(cleaned);
  }
  return kept;
}

function stripCodeBlocksOnly(text) {
  const lines = text.split(/\r?\n/);
  const kept = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      kept.push("");
      continue;
    }
    kept.push(inFence ? "" : line);
  }
  return kept;
}

function listFilesByExt(dir, rootDir, exts) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === ".git" ||
      entry.name === "node_modules" ||
      entry.name.startsWith(".")
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesByExt(full, rootDir, exts));
    } else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(path.relative(rootDir, full).replace(/\\/g, "/"));
    }
  }
  return results.sort();
}

function extractRelativeLinks(markdownText) {
  const links = [];
  const lines = stripCodeBlocksOnly(markdownText);
  const re = /(?<!!)\[[^\]]*\]\(([^)]+)\)/g;
  for (let i = 0; i < lines.length; i++) {
    let m;
    while ((m = re.exec(lines[i])) !== null) {
      const raw = m[1].trim().split(/\s+/)[0];
      if (
        !raw ||
        raw.startsWith("#") ||
        /^(https?:|mailto:|tel:|data:|conversation:)/i.test(raw)
      ) {
        continue;
      }
      const noHash = raw.split("#")[0].split("?")[0];
      if (noHash) {
        links.push({ target: noHash, line: i + 1 });
      }
    }
  }
  return links;
}

/**
 * Checks Chinese UI source files for recurring copy/typography defects
 * identified in ablation (curly quotes around CJK text, ASCII '...', AI-slop words).
 */
function checkUiSourceCopy(rootDir, uiRelDir, errors) {
  const uiAbs = path.resolve(rootDir, uiRelDir);
  if (!fs.existsSync(uiAbs)) {
    errors.push(`UI scan directory does not exist: ${uiRelDir}`);
    return;
  }
  const files = listFilesByExt(uiAbs, rootDir, [
    ".js",
    ".mjs",
    ".ts",
    ".tsx",
    ".jsx",
    ".vue",
    ".svelte",
    ".html",
  ]);
  for (const rel of files) {
    const lines = fs.readFileSync(path.join(rootDir, rel), "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (UI_CURLY_QUOTE_RE.test(line)) {
        errors.push(
          `${rel}:${i + 1}: Chinese UI text uses curly quotes instead of 「」.`
        );
      }
      if (UI_ASCII_ELLIPSIS_RE.test(line)) {
        errors.push(
          `${rel}:${i + 1}: Chinese UI text uses ASCII '...' instead of '…'.`
        );
      }
      for (const slop of AI_SLOP_PHRASES) {
        if (line.includes(slop)) {
          errors.push(`${rel}:${i + 1}: AI-slop phrase '${slop}' in UI source.`);
        }
      }
    }
  }
}

export function runChecks(options = {}) {
  const rootDir = path.resolve(options.target || process.cwd());
  const isTemplateRepo =
    options.mode === "repo" ||
    (options.mode !== "project" &&
      fs.existsSync(path.join(rootDir, "templates", "PROJECT_CONTEXT.md")) &&
      !fs.existsSync(path.join(rootDir, "PROJECT_CONTEXT.md")));

  const maxRootLines = options.maxRootLines ?? 60;
  const maxRootBytes = options.maxRootBytes ?? 2500;
  const maxCombinedLines = options.maxCombinedLines ?? 220;
  const maxTopicLines = options.maxTopicLines ?? 200;

  const errors = [];
  const warnings = [];

  const agentsPath = path.join(rootDir, "AGENTS.md");
  if (!fs.existsSync(agentsPath)) {
    errors.push("Missing AGENTS.md at repository root.");
    return { ok: false, errors, warnings, stats: {} };
  }

  const agentsBuf = fs.readFileSync(agentsPath);
  const agentsText = agentsBuf.toString("utf8");
  const agentsLines = agentsText.split(/\r?\n/).length;

  if (agentsLines > maxRootLines) {
    errors.push(
      `AGENTS.md exceeds line budget: ${agentsLines} lines > ${maxRootLines}.`
    );
  }
  if (isTemplateRepo && agentsBuf.length > maxRootBytes) {
    errors.push(
      `AGENTS.md exceeds byte budget: ${agentsBuf.length} bytes > ${maxRootBytes}.`
    );
  }

  // CLAUDE.md shim invariant
  const claudePath = path.join(rootDir, "CLAUDE.md");
  if (fs.existsSync(claudePath)) {
    const claudeText = fs.readFileSync(claudePath, "utf8").trim();
    if (!claudeText.includes("@AGENTS.md")) {
      errors.push("CLAUDE.md must reference @AGENTS.md instead of duplicating rules.");
    }
    if (isTemplateRepo && claudeText !== "@AGENTS.md") {
      errors.push(
        `CLAUDE.md in template repo must be strictly "@AGENTS.md" (found ${claudeText.length} chars).`
      );
    }
  }

  // Combined root + PROJECT_CONTEXT budget & constraint density in downstream project mode
  const projectContextPath = path.join(rootDir, "PROJECT_CONTEXT.md");
  let projectContextText = "";
  if (!isTemplateRepo && fs.existsSync(projectContextPath)) {
    projectContextText = fs.readFileSync(projectContextPath, "utf8");
    const pcLines = projectContextText.split(/\r?\n/).length;
    if (agentsLines + pcLines > maxCombinedLines) {
      errors.push(
        `AGENTS.md (${agentsLines}) + PROJECT_CONTEXT.md (${pcLines}) exceeds combined budget (${maxCombinedLines} lines).`
      );
    }
  }

  // Topic docs & routing sync (0 docs is valid; if docs/agents/*.md exist, enforce 1-to-1 sync)
  const docsAgentsDir = path.join(rootDir, "docs", "agents");
  const topicFiles = fs.existsSync(docsAgentsDir)
    ? fs
        .readdirSync(docsAgentsDir)
        .filter((f) => f.endsWith(".md"))
        .sort()
    : [];

  const agentsLinks = extractRelativeLinks(agentsText).map((l) =>
    path.posix.normalize(l.target)
  );
  const pcLinks = projectContextText
    ? extractRelativeLinks(projectContextText).map((l) =>
        path.posix.normalize(l.target)
      )
    : [];
  const routedTopics = new Set(
    [...agentsLinks, ...pcLinks].filter((p) => p.startsWith("docs/agents/"))
  );

  for (const topic of topicFiles) {
    const rel = `docs/agents/${topic}`;
    if (!routedTopics.has(rel)) {
      errors.push(
        `Orphan topic doc not registered in AGENTS.md${projectContextText ? " or PROJECT_CONTEXT.md" : ""}: ${rel}`
      );
    }
    const full = path.join(docsAgentsDir, topic);
    const content = fs.readFileSync(full, "utf8");
    const lineCount = content.split(/\r?\n/).length;
    if (lineCount > maxTopicLines) {
      errors.push(
        `${rel} exceeds topic line budget: ${lineCount} lines > ${maxTopicLines}.`
      );
    }
    if (!/^#\s+\S/m.test(content)) {
      errors.push(`${rel} is missing a top-level '# Title' heading.`);
    }
    if (!/^适用：/m.test(content)) {
      errors.push(`${rel} is missing an '适用：' applicability line.`);
    }
    if (!/^##\s+本项目补充/m.test(content)) {
      errors.push(`${rel} is missing a '## 本项目补充' section.`);
    }
  }

  for (const routed of routedTopics) {
    if (!fs.existsSync(path.join(rootDir, routed))) {
      errors.push(`Routing table references missing file: ${routed}`);
    }
  }

  const mdFiles = listFilesByExt(rootDir, rootDir, [".md"]);
  const governanceSet = new Set(
    mdFiles.filter(
      (f) =>
        f === "AGENTS.md" ||
        f === "CLAUDE.md" ||
        f === "README.md" ||
        f === "PROJECT_CONTEXT.md" ||
        f.startsWith("docs/agents/") ||
        f.startsWith("prompts/") ||
        f.startsWith("templates/")
    )
  );

  for (const rel of mdFiles) {
    const abs = path.join(rootDir, rel);
    const raw = fs.readFileSync(abs, "utf8");

    for (const link of extractRelativeLinks(raw)) {
      const resolved = path.resolve(path.dirname(abs), link.target);
      if (!fs.existsSync(resolved)) {
        errors.push(`${rel}:${link.line}: Broken relative link '${link.target}'.`);
      }
    }

    if (!governanceSet.has(rel)) continue;

    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (PERSONAL_PATH_RE.test(line)) {
        errors.push(`${rel}:${i + 1}: Personal/absolute machine path leaked.`);
      }
      if (SECRET_LITERAL_RE.test(line)) {
        errors.push(`${rel}:${i + 1}: Potential secret/token literal detected.`);
      }
      if (isTemplateRepo) {
        for (const leaked of LEAKED_PROJECT_NAMES) {
          if (line.includes(leaked)) {
            errors.push(`${rel}:${i + 1}: Project-specific name '${leaked}' leaked into generic guide.`);
          }
        }
        if (
          rel !== "templates/PROJECT_CONTEXT.md" &&
          rel !== "prompts/ADOPT.md" &&
          PLACEHOLDER_RE.test(line)
        ) {
          errors.push(`${rel}:${i + 1}: Leftover placeholder '待确认'.`);
        }
      }
    }

    if (rel === "AGENTS.md" || rel === "PROJECT_CONTEXT.md" || rel.startsWith("docs/agents/")) {
      const proseLines = stripNonProse(raw);
      for (let i = 0; i < proseLines.length; i++) {
        const line = proseLines[i];
        if (!line) continue;
        for (const rule of HISTORICAL_RULES) {
          if (rule.re.test(line)) {
            errors.push(
              `${rel}:${i + 1}: Historical/evolution phrasing '${rule.label}' violates present-state rule.`
            );
          }
        }
        for (const slop of AI_SLOP_PHRASES) {
          if (line.includes(slop)) {
            errors.push(
              `${rel}:${i + 1}: AI-slop phrase '${slop}' detected.`
            );
          }
        }
      }
    }
  }

  if (options.uiDir) {
    checkUiSourceCopy(rootDir, options.uiDir, errors);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      mode: isTemplateRepo ? "repo" : "project",
      agentsLines,
      agentsBytes: agentsBuf.length,
      topicCount: topicFiles.length,
      checkedMarkdownFiles: mdFiles.length,
    },
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--target" && argv[i + 1]) opts.target = argv[++i];
    else if (arg === "--mode" && argv[i + 1]) opts.mode = argv[++i];
    else if (arg === "--ui-dir" && argv[i + 1]) opts.uiDir = argv[++i];
    else if (arg === "--max-root-lines" && argv[i + 1])
      opts.maxRootLines = Number(argv[++i]);
    else if (arg === "--max-root-bytes" && argv[i + 1])
      opts.maxRootBytes = Number(argv[++i]);
    else if (arg === "--max-topic-lines" && argv[i + 1])
      opts.maxTopicLines = Number(argv[++i]);
    else if (arg === "--json") opts.json = true;
  }
  return opts;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const opts = parseArgs(process.argv.slice(2));
  const res = runChecks(opts);
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `[check] mode=${res.stats.mode ?? "?"} agents=${res.stats.agentsBytes ?? 0}B/${res.stats.agentsLines ?? 0}L topics=${res.stats.topicCount ?? 0} md_files=${res.stats.checkedMarkdownFiles ?? 0}`
    );
    for (const w of res.warnings) console.warn(`WARN: ${w}`);
    for (const e of res.errors) console.error(`ERROR: ${e}`);
    if (res.ok) console.log("OK: all checks passed.");
  }
  process.exit(res.ok ? 0 : 1);
}
