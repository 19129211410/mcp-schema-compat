# mcp-schema-compat

[English](./README.md) | 简体中文

面向 **Model Context Protocol (MCP) `tools/list` JSON Schema** 的零依赖 Node.js ESM 工具库、CLI 与 GitHub Action，用于检查并转换各主流模型提供商的工具参数 Schema 兼容性，覆盖 **OpenAI `strict: true`**、**Google Gemini（`parameters` 与 `parametersJsonSchema`）** 以及 **Anthropic Claude tool use**。

## 为什么需要它？

MCP Server 返回的工具定义通常由 Zod、Pydantic 或 TypeBox 生成，本身是合法的 JSON Schema；但各大模型提供商在注册工具时，都会直接拒绝各自不支持的语法子集：

| Schema 特性 | 标准 MCP JSON Schema | OpenAI `strict: true` | Gemini `parameters` | Gemini `parametersJsonSchema` | Anthropic `input_schema` |
| --- | --- | --- | --- | --- | --- |
| 本地 `$ref` / `$defs` | 允许 | 建议内联展开 | **拒绝（`400`）** | 建议内联展开 | 建议内联展开 |
| 可选属性 | 不写入 `required` | **拒绝**，除非列入 `required` 且允许 `null` | 允许 | 允许 | 允许 |
| `additionalProperties` | 可选 / 可省略 | 每层对象**必须为 `false`** | **拒绝（`400`）** | 允许 | 允许 |
| `$schema` / `default` / `examples` | 常见 | 严格模式下**拒绝** | **拒绝（`400`）** | 需移除 `$schema` | 需移除 `$schema` |
| `oneOf` | 常见 | **拒绝**（需改为 `anyOf`） | **拒绝**（需改为 `anyOf`） | 允许 | 允许（不能放在根层级） |
| `const` | 常见 | 允许 | **拒绝**（需改为 `enum`） | 允许 | 允许 |
| `type: ["string", "null"]` | 常见 | 可选字段必需 | **拒绝**（需改为 `nullable: true`） | 允许 | 允许 |
| 非 `object` 根 Schema | 语法合法 | **拒绝** | **拒绝** | **拒绝** | **拒绝** |

`mcp-schema-compat` 既可以直接读取导出的 `tools/list` JSON 文件，也可以启动本地 stdio MCP Server 实时探测，在 CI 中提前暴露跨平台不兼容问题，并提供零依赖、确定性的目标转换函数。

## 快速开始

需要 **Node.js >= 20**，零运行时依赖。

```bash
npm install mcp-schema-compat
```

通过 `npx` 直接执行：

```bash
# 检查已导出的 MCP tools/list JSON 文件
npx mcp-schema-compat lint ./tests/fixtures/sample-tools.json

# 启动本地 stdio MCP Server 并执行握手探测（initialize -> notifications/initialized -> tools/list）
npx mcp-schema-compat lint --stdio "node ./tests/fixtures/mock-mcp-server.mjs"

# 按目标提供商转换 Schema（向 stdout 输出合法 JSON）
npx mcp-schema-compat transform ./tests/fixtures/sample-tools.json --target openai
npx mcp-schema-compat transform ./tests/fixtures/sample-tools.json --target gemini
npx mcp-schema-compat transform ./tests/fixtures/sample-tools.json --target gemini-json-schema
npx mcp-schema-compat transform ./tests/fixtures/sample-tools.json --target anthropic
```

也可以在仓库目录中不经安装直接用 `node` 运行：

```bash
node ./bin/mcp-schema-compat.mjs lint ./tests/fixtures/sample-tools.json
node ./bin/mcp-schema-compat.mjs lint --stdio "node ./tests/fixtures/mock-mcp-server.mjs"
node ./bin/mcp-schema-compat.mjs transform ./tests/fixtures/sample-tools.json --target openai
```

## 诊断输出示例

运行 `lint` 检查仓库自带的 `tests/fixtures/sample-tools.json` 时，会输出按提供商汇总的兼容矩阵和逐条定位信息：

```text
MCP Schema Compatibility Report — 3 tool(s), 28 error(s), 14 warning(s)

Tool           OpenAI strict  Gemini parameters  Gemini JSON Schema  Anthropic
-------------  -------------  -----------------  ------------------  ------------
search_issues  FAIL (11e/4w)  FAIL (10e/0w)      FAIL (1e/2w)        FAIL (1e/1w)
ping_service   PASS           FAIL (1e/0w)       PASS                PASS
inspect_tree   FAIL (1e/2w)   FAIL (3e/1w)       WARN (2w)           WARN (2w)

Diagnostics:
  search_issues
    [ERROR] (openai) OPENAI_MISSING_ADDITIONAL_PROPERTIES at $: OpenAI strict mode requires `"additionalProperties": false` on every object schema.
    [ERROR] (openai) OPENAI_OPTIONAL_PROPERTY_NOT_REQUIRED at $.properties.state: Property 'state' must be listed in 'required' (and made nullable if optional) for OpenAI strict mode.
    [ERROR] (gemini) GEMINI_REF_UNSUPPORTED at $.properties.dateRange: Gemini functionDeclarations.parameters does not support $ref/$defs/definitions; inline refs first.
    [ERROR] (anthropic) ANTHROPIC_STRIPPED_META at $.$schema: Strip '$schema' from Anthropic tool input_schema.
```

## CLI 参考

```text
mcp-schema-compat lint <file.json> [options]
mcp-schema-compat lint --stdio "<command>" [options]
mcp-schema-compat transform <file.json> --target <target> [options]
```

**`lint` 选项：**

- `--targets <csv>` — 指定检查目标，逗号分隔，可选 `openai,gemini,gemini-json-schema,anthropic`（默认全部 4 个）
- `--format <text|json|markdown>` — 输出格式（默认 `text`）
- `--step-summary` — 当环境变量 `$GITHUB_STEP_SUMMARY` 存在时，将 Markdown 兼容矩阵追加写入其中
- `--fail-on <error|warning|none>` — 控制返回非零退出码的阈值（默认 `error`）
- `--timeout <ms>` — `--stdio` 探测超时时间，单位毫秒（默认 `15000`）

**`transform` 选项：**

- `--target <openai|gemini|gemini-json-schema|anthropic>` — 目标提供商（必填）
- `--out <file.json>` — 将转换后的 JSON 写入指定文件，而非输出到 stdout
- `--report-warnings` — 将结构化改写告警打印到 stderr，保持 stdout 为纯净 JSON

**退出码：**

- `0` — 检查通过（或 `--fail-on none`），或转换无错误
- `1` — 触发 `--fail-on` 阈值，或转换存在不可自动修复的错误
- `2` — 参数错误、文件读取/JSON 解析失败或 stdio 探测异常

## 编程 API（ESM + TypeScript）

```js
import {
  lintToolSchemas,
  toOpenAIStrict,
  toGeminiSchema,
  toAnthropicSchema,
  resolveRefs,
  probeStdioMcp
} from "mcp-schema-compat";

// 1. 探测本地 stdio MCP Server 并获取工具列表（自动处理 nextCursor 分页）
const { tools } = await probeStdioMcp("node ./my-mcp-server.mjs", { timeoutMs: 10000 });

// 2. 跨提供商批量检查
const report = lintToolSchemas({ tools });
console.log(report.summary.byTarget);

// 3. 针对单个提供商转换工具的 inputSchema
const raw = tools[0].inputSchema;
const openai = toOpenAIStrict(raw);
const geminiParams = toGeminiSchema(raw, { mode: "parameters" });
const geminiJson = toGeminiSchema(raw, { mode: "parametersJsonSchema" });
const anthropic = toAnthropicSchema(raw);

// 4. 安全内联本地 #/$defs 与 #/definitions 引用（自动检测循环引用）
const inlined = resolveRefs(raw);
```

完整 TypeScript 类型声明内置于 [`types/index.d.ts`](./types/index.d.ts)。

## GitHub Action

在 Pull Request 中自动运行跨提供商 MCP Schema 检查，并将兼容矩阵写入 `$GITHUB_STEP_SUMMARY`：

```yaml
name: MCP Schema Compat

on:
  pull_request:

permissions:
  contents: read

jobs:
  schema-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Lint MCP tools via stdio probe
        id: compat
        uses: 19129211410/mcp-schema-compat@v0.1.0
        with:
          stdio-command: "node ./dist/mcp-server.js"
          targets: "openai,gemini,gemini-json-schema,anthropic"
          fail-on: "error"
          write-summary: "true"
```

如果仓库内已保存工具快照文件，可改用 `input-file: "./tools.json"`（与 `stdio-command` 二选一）。其他可选输入包括 `timeout-ms`（默认 `"15000"`）和 `node-version`（默认 `"20"`）。

**Outputs：** `status`（`pass` | `warn` | `fail`）、`error-count`、`warning-count`。

## 已知边界与注意事项

- **外部 `$ref` 不会发起网络请求**：仅支持本地 JSON Pointer（`#/$defs/...`、`#/definitions/...`、`#/...`）；遇到外部 URI `$ref` 会报告 `REF_EXTERNAL_UNSUPPORTED` 错误。
- **循环引用安全截断**：递归 `$ref`（如树形节点）不会导致死循环，`resolveRefs` 会输出 `REF_CYCLE` 告警并将递归节点替换为兜底 Schema。
- **有损转换均附带告警**：例如 OpenAI 严格模式下动态 `additionalProperties` 会强制收紧为 `false`（`OPENAI_DYNAMIC_ADDITIONAL_PROPERTIES`），`format`/`pattern` 等约束会输出提示告警（`OPENAI_CONSTRAINT_WARNING`）；Gemini `parameters` 模式下不支持的关键字会被剥离并逐条记录在 `warnings` 中。

## 本地开发

```bash
node --test
```

## 安全与许可证

- 安全漏洞上报请参阅 [`SECURITY.md`](./SECURITY.md)
- 许可证：[MIT](./LICENSE)
