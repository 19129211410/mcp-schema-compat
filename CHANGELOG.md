# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-31

### Added

- **Local `$ref` resolver (`src/ref-resolver.mjs`)**: Cycle-safe local `#/$defs/...` and `#/definitions/...` inliner with RFC 6901 pointer unescaping, sibling keyword merging, and structured `REF_CYCLE` warnings.
- **OpenAI `strict: true` transformer (`src/targets/openai.mjs`)**: Recursive `additionalProperties: false`, all properties promoted to `required`, optional properties converted to nullable unions (`type: [..., "null"]` or `anyOf` + `null`), `oneOf` -> `anyOf` conversion, and structured warnings for unsupported strict keywords and constraints.
- **Google Gemini transformer (`src/targets/gemini.mjs`)**: Dual-mode support for `mode: "parameters"` (strips unsupported keywords, converts `const` -> `enum`, converts nullable unions to `nullable: true`) and `mode: "parametersJsonSchema"` (inlines `$ref` while preserving modern JSON Schema).
- **Anthropic transformer (`src/targets/anthropic.mjs`)**: Enforces top-level `type: "object"`, resolves local `$ref`, strips `$schema`, and flags common Anthropic tool-schema issues.
- **Cross-provider linter (`src/lint.mjs`)**: `lintToolSchemas` accepting `{ tools: [...] }`, `{ result: { tools: [...] } }`, or `[...]` with per-tool diagnostics and a `providerMatrix`.
- **Stdio MCP probe (`src/stdio-probe.mjs`)**: `probeStdioMcp` performing JSON-RPC 2.0 `initialize` -> `notifications/initialized` -> paginated `tools/list` over newline-delimited JSON with reliable Windows and POSIX child cleanup.
- **CLI (`bin/mcp-schema-compat.mjs`)**: `lint` (file or `--stdio`), `transform`, `--targets`, `--format text|json|markdown`, `--step-summary`, `--fail-on error|warning|none`, `--help`, and `--version`.
- **Composite GitHub Action (`action.yml`)**: Runs `mcp-schema-compat lint` in CI, exports `status`, `error-count`, and `warning-count` outputs, and writes a Markdown provider compatibility matrix to `$GITHUB_STEP_SUMMARY`.
- **TypeScript declarations (`types/index.d.ts`)**: Complete handcrafted type definitions for all public APIs.
