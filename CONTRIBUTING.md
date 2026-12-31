# Contributing to `mcp-schema-compat`

Thank you for your interest in contributing! This project aims to stay **zero-dependency**, fast, predictable, and faithful to real provider JSON Schema behavior.

## Development Prerequisites

- Node.js `>=20` (tested in CI on Node 20, 22, and 24)
- No `npm install` required — there are zero runtime or dev dependencies.

## Running Tests

```bash
node --test
```

Run CLI smoke tests against the included fixtures:

```bash
node ./bin/mcp-schema-compat.mjs lint ./tests/fixtures/sample-tools.json --fail-on none
node ./bin/mcp-schema-compat.mjs transform ./tests/fixtures/sample-tools.json --target openai
node ./bin/mcp-schema-compat.mjs lint --stdio "node ./tests/fixtures/mock-mcp-server.mjs" --fail-on none
```

## Guidelines

1. **Keep it zero-dependency**: Use Node.js standard library modules (`node:*`) only.
2. **Preserve immutability**: Schema resolvers and transformers must never mutate caller-provided objects.
3. **Maintain the round-trip invariant**: Transforming a valid schema for target `X` should produce a schema that passes `lintToolSchemas(..., { targets: [X] })` with zero errors (except inherently unfixable inputs such as external `$ref` or non-object roots).
4. **Update TypeScript definitions**: Any public export or option added under `src/` must be mirrored in `types/index.d.ts`.
5. **Add focused tests**: Cover both happy paths and provider edge cases in `tests/` using `node:test` and `node:assert/strict`.

## Pull Request Process

1. Fork the repository and create a topic branch from `main`.
2. Ensure `node --test` passes cleanly on your machine.
3. Describe the provider behavior or bug your PR addresses, linking official provider documentation or a minimal reproducer when applicable.
