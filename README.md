# AGENTSmd

给 AI 编程助手用的精简中文协作规范：代码与自动检查优先于长篇散文，复制进项目就能用。

## 设计原则

- **可执行检查优先**：路由同步、链接有效、上下文篇幅上限、占位符、历史演变词、AI 套话、中文 UI 标点与提交格式均由脚本与 CI 拦截，不靠提示词复述。
- **最小上下文成本**：根指南只保留自动化抓不到的核心工程判断（查证再改、未知与零值分离、不掩盖报错、安全边界、UI 默认克制与代码优先演进）。
- **只写现状**：文档不保留版本沿革或已删内容，约束失效即删。

## 快速开始

### 接入项目

在目标项目或本仓库执行，把 `TARGET` 换成你的项目路径：

```bash
TARGET=~/code/my-project
cp AGENTS.md CLAUDE.md "$TARGET/"
cp templates/PROJECT_CONTEXT.md "$TARGET/"
```

如需把校验脚本一并带入下游项目，可复制 `scripts/check.mjs` 与 `scripts/check-commit-msg.mjs`，或直接在本仓库对目标目录运行校验。已有 `AGENTS.md` 或 `CLAUDE.md` 时，把 [接入提示词](prompts/ADOPT.md) 发给 AI 合并，保留项目原有事实与约定。

### 工具支持

- 原生读取 `AGENTS.md` 的工具（如 Codex）：无需额外配置。
- Claude Code：读取 `CLAUDE.md`，通过 `@AGENTS.md` 引用正文；不要复制多份正文。

## 文件说明

| 文件 | 作用 |
|---|---|
| [AGENTS.md](AGENTS.md) | 精简核心规则，每次任务读取 |
| [CLAUDE.md](CLAUDE.md) | Claude Code 入口，仅含 `@AGENTS.md` |
| [templates/PROJECT_CONTEXT.md](templates/PROJECT_CONTEXT.md) | 项目事实模板：术语、目录、命令、约定、关键约束、改动路由、经验 |
| [prompts/ADOPT.md](prompts/ADOPT.md) | 一次性接入项目的提示词 |
| [scripts/check.mjs](scripts/check.mjs) | 仓库与下游项目的结构、预算、链接与文案卫生检查 |
| [scripts/check-commit-msg.mjs](scripts/check-commit-msg.mjs) | 提交信息格式与文档同步行校验 |
| [scripts/check.test.mjs](scripts/check.test.mjs) | 检查脚本的单元测试（`node --test`） |

## 常用检查命令

```bash
# 检查本仓库规范与单元测试
npm run check
npm test

# 检查已接入的下游项目（包含中文 UI 源码标点/套话扫描）
node scripts/check.mjs --target ~/code/my-project --ui-dir src

# 校验提交信息（结合暂存区检查代码与文档同步）
git commit -m "..." # 或在 commit-msg hook 中调用：
node scripts/check-commit-msg.mjs --staged .git/COMMIT_EDITMSG
```

## 让规范跟着项目演进

1. 遇到新坑或新约定，先评估能否直接写成类型检查、linter、回归测试或 `scripts/check.mjs` 规则。
2. 自动化无法覆盖的规则，先记入 `PROJECT_CONTEXT.md` 的「已知问题与经验」；再次出现时升级为「关键约束」（做法加后果）；原因失效时直接删除。
3. 需要整理文档时，对 AI 说：

```text
对照代码核实 PROJECT_CONTEXT.md：能转成测试或 lint 的规则迁入代码，过期约束删除，最后跑通 node scripts/check.mjs。
```
