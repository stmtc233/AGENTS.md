import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runChecks } from "./check.mjs";
import { validateCommitMessage } from "./check-commit-msg.mjs";

function makeFixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-check-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

const VALID_TOPIC = `# 示例专题

适用：测试夹具。

- 明确做法和后果。

## 本项目补充

<!-- 本项目补充 -->
`;

test("passes on valid minimal repo with zero topic docs", () => {
  const dir = makeFixture({
    "AGENTS.md": "# 指南\n\n- 保持最小改动。\n",
    "CLAUDE.md": "@AGENTS.md\n",
    "templates/PROJECT_CONTEXT.md": "# 项目上下文\n\n- 待确认\n",
  });
  const res = runChecks({ target: dir, mode: "repo" });
  assert.equal(res.ok, true, res.errors.join("\n"));
});

test("detects orphan topic doc not in routing table", () => {
  const dir = makeFixture({
    "AGENTS.md": "# 指南\n",
    "templates/PROJECT_CONTEXT.md": "# 项目上下文\n",
    "docs/agents/orphan.md": VALID_TOPIC,
  });
  const res = runChecks({ target: dir, mode: "repo" });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("Orphan topic doc")));
});

test("detects broken relative markdown link", () => {
  const dir = makeFixture({
    "AGENTS.md": "# 指南\n\n- [缺失](docs/agents/missing.md)\n",
    "templates/PROJECT_CONTEXT.md": "# 项目上下文\n",
  });
  const res = runChecks({ target: dir, mode: "repo" });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("Broken relative link")));
});

test("detects CLAUDE.md duplication in repo mode", () => {
  const dir = makeFixture({
    "AGENTS.md": "# 指南\n",
    "CLAUDE.md": "@AGENTS.md\n# extra duplicated rules\n",
    "templates/PROJECT_CONTEXT.md": "# 项目上下文\n",
  });
  const res = runChecks({ target: dir, mode: "repo" });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("CLAUDE.md")));
});

test("detects personal paths, historical phrasing, and AI slop", () => {
  const dir = makeFixture({
    "AGENTS.md": "# 指南\n\n- [示例](docs/agents/sample.md)\n",
    "templates/PROJECT_CONTEXT.md": "# 项目上下文\n",
    "docs/agents/sample.md":
      "# 示例\n\n适用：测试。\n\n- 原先这里有无缝赋能的逻辑。\n- 路径 /Users/alice/code\n\n## 本项目补充\n",
  });
  const res = runChecks({ target: dir, mode: "repo" });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("原先")));
  assert.ok(res.errors.some((e) => e.includes("无缝")));
  assert.ok(res.errors.some((e) => e.includes("Personal/absolute")));
});

test("ignores quoted forbidden words, 等待确认, 新旧版本, and fenced code blocks", () => {
  const dir = makeFixture({
    "AGENTS.md": "# 指南\n\n- [示例](docs/agents/sample.md)\n",
    "templates/PROJECT_CONTEXT.md": "# 项目上下文\n",
    "docs/agents/sample.md":
      "# 示例\n\n适用：测试。\n\n- 不要写「原先」或 `无缝`。\n- 处理中、等待确认和已完成分开写；对比新旧版本并兼容旧版本。\n\n```text\n改前：原先的写法\n```\n\n## 本项目补充\n",
  });
  const res = runChecks({ target: dir, mode: "repo" });
  assert.equal(res.ok, true, res.errors.join("\n"));
});

test("downstream project mode accepts routes from PROJECT_CONTEXT.md", () => {
  const dir = makeFixture({
    "AGENTS.md": "# 指南\n",
    "PROJECT_CONTEXT.md": "# 项目上下文\n\n- [专题](docs/agents/custom.md)\n",
    "docs/agents/custom.md": VALID_TOPIC,
  });
  const res = runChecks({ target: dir, mode: "project" });
  assert.equal(res.ok, true, res.errors.join("\n"));
});

test("uiDir scan catches curly quotes, ASCII ellipsis, and AI slop in Chinese UI code", () => {
  const dir = makeFixture({
    "AGENTS.md": "# 指南\n",
    "PROJECT_CONTEXT.md": "# 项目上下文\n",
    "src/view.js": 'export const msg = "请点击“刷新”重试，加载中...";\n',
  });
  const bad = runChecks({ target: dir, mode: "project", uiDir: "src" });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("curly quotes")));
  assert.ok(bad.errors.some((e) => e.includes("ASCII '...'")));

  const dirOk = makeFixture({
    "AGENTS.md": "# 指南\n",
    "PROJECT_CONTEXT.md": "# 项目上下文\n",
    "src/view.js": 'export const msg = "请点击「刷新」重试，加载中…";\n',
  });
  const good = runChecks({ target: dirOk, mode: "project", uiDir: "src" });
  assert.equal(good.ok, true, good.errors.join("\n"));
});

test("commit message linter validates format and doc-sync enforcement", () => {
  const good = validateCommitMessage(
    "fix(sync): 避免乱序刷新覆盖新状态\n\n- 原因：先发出的请求后返回\n- 校验请求序号后再更新状态\n- 同步更新 PROJECT_CONTEXT.md",
    { changedFiles: ["src/sync.js", "PROJECT_CONTEXT.md"] }
  );
  assert.equal(good.ok, true, good.errors.join("\n"));

  const missingDocSync = validateCommitMessage(
    "fix(security): 加固工具鉴权与原子写入\n\n- 默认关闭 AI 工具",
    { changedFiles: ["src/aiTool.js", "PROJECT_CONTEXT.md"] }
  );
  assert.equal(missingDocSync.ok, false);
  assert.ok(missingDocSync.errors.some((e) => e.includes("同步更新")));

  const badHeader = validateCommitMessage("updated stuff.");
  assert.equal(badHeader.ok, false);

  const badPeriod = validateCommitMessage("feat(ui): 新增开关。");
  assert.equal(badPeriod.ok, false);
  assert.ok(badPeriod.errors.some((e) => e.includes("period")));

  const badBody = validateCommitMessage("feat(ui): 新增开关\n没有空行");
  assert.equal(badBody.ok, false);
});
