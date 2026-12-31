# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.1.x` | Yes       |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report vulnerabilities privately via GitHub Security Advisories at:
`https://github.com/19129211410/mcp-schema-compat/security/advisories/new`

Include:

- A clear description of the issue and affected files or CLI flags
- Minimal reproduction steps or a sample JSON Schema / stdio command
- Potential impact (for example: process spawning, ReDoS, infinite recursion, or GitHub Actions input injection)

We aim to acknowledge reports within 72 hours and provide a fix or mitigation plan as quickly as possible.

## Security Design Notes

- **Zero runtime dependencies**: `mcp-schema-compat` uses only Node.js built-in modules, eliminating third-party supply-chain risk.
- **No shell execution by default**: `probeStdioMcp` parses commands into an executable + argument list and spawns directly with `shell: false` unless explicitly opted in.
- **Cycle-safe schema traversal**: Local `$ref` inlining tracks active pointer stacks and enforces a maximum recursion depth to prevent denial-of-service on cyclic schemas.
- **Safe GitHub Action inputs**: `action.yml` passes all inputs through environment variables rather than interpolating `${{ inputs.* }}` inside shell scripts.
