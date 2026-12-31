---
name: Bug report
about: Report a schema compatibility, transform, CLI, or stdio probe bug
title: "[Bug]: "
labels: ["bug"]
assignees: []
---

## Summary

A clear and concise description of what went wrong.

## Provider / Command

- Target provider (`openai`, `gemini`, `gemini-json-schema`, `anthropic`, or `ref-resolver`/`stdio-probe`):
- Node.js version (`node --version`):
- OS (Linux / macOS / Windows):
- `mcp-schema-compat` version:

## Minimal Reproducing Schema or Command

```json
{
  "type": "object",
  "properties": {}
}
```

## Expected Behavior

What you expected the linter/transformer/CLI to produce.

## Actual Behavior

What actually happened (include exact error output or diagnostics).
