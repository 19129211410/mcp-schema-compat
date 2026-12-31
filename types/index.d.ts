export declare const VERSION: string;

export type TargetName = "openai" | "gemini" | "gemini-json-schema" | "anthropic";

export type DiagnosticSeverity = "error" | "warning";

export type CompatibilityStatus = "pass" | "warn" | "fail";

export type JsonSchema = Record<string, unknown>;

export interface Diagnostic {
  code: string;
  severity: DiagnosticSeverity;
  path: string;
  message: string;
  target?: TargetName;
  tool?: string;
}

export interface ResolveRefsOptions {
  /** Remove root `$defs` and `definitions` after inlining. Defaults to `true`. */
  stripDefs?: boolean;
  /** Maximum schema recursion depth. Defaults to `64`. */
  maxDepth?: number;
  /** Optional root schema document to resolve pointers against. */
  rootSchema?: JsonSchema;
}

export interface ResolveRefsResult {
  schema: JsonSchema;
  warnings: Diagnostic[];
  errors: Diagnostic[];
  resolvedCount: number;
  cycles: string[];
}

export interface OpenAIStrictOptions {
  /** Strip unsupported OpenAI strict keywords (`default`, `examples`, `$schema`, etc.). Defaults to `true`. */
  stripUnsupported?: boolean;
  /** Strip constraint keywords (`format`, `pattern`, `minLength`, etc.) instead of keeping with warnings. Defaults to `false`. */
  stripConstraints?: boolean;
  /** Resolve local `$ref` pointers before transforming. Defaults to `true`. */
  resolveLocalRefs?: boolean;
}

export type GeminiSchemaMode = "parameters" | "parametersJsonSchema";

export interface GeminiSchemaOptions {
  /** Target Gemini field schema mode. Defaults to `"parameters"`. */
  mode?: GeminiSchemaMode;
  /** Emit uppercase Gemini protobuf types (`OBJECT`, `STRING`, etc.) in `parameters` mode. Defaults to `false`. */
  uppercaseTypes?: boolean;
  /** In `parametersJsonSchema` mode, strip warned keywords rather than preserving them. Defaults to `false`. */
  stripUnsupported?: boolean;
  /** Resolve local `$ref` pointers before transforming. Defaults to `true`. */
  resolveLocalRefs?: boolean;
}

export interface AnthropicSchemaOptions {
  /** Resolve local `$ref` pointers before transforming. Defaults to `true`. */
  resolveLocalRefs?: boolean;
}

export interface TransformResult {
  schema: JsonSchema;
  warnings: Diagnostic[];
  errors: Diagnostic[];
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: JsonSchema;
  input_schema?: JsonSchema;
  parameters?: JsonSchema;
  [key: string]: unknown;
}

export type ToolsInput =
  | McpToolDefinition[]
  | { tools: McpToolDefinition[]; [key: string]: unknown }
  | { result: { tools: McpToolDefinition[]; [key: string]: unknown }; [key: string]: unknown };

export interface NormalizedToolsInput {
  tools: McpToolDefinition[];
  containerKind: "tools-object" | "jsonrpc-result" | "array";
}

export interface LintOptions {
  /** Provider targets to evaluate. Defaults to all 4 targets. */
  targets?: TargetName[];
}

export interface TargetToolResult {
  status: CompatibilityStatus;
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

export interface ToolLintReport {
  name: string;
  description?: string;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  byTarget: Record<string, TargetToolResult>;
}

export interface ProviderMatrixCell {
  status: CompatibilityStatus;
  errors: number;
  warnings: number;
}

export interface ProviderMatrixRow {
  tool: string;
  providers: Record<string, ProviderMatrixCell>;
}

export interface TargetSummary {
  compatible: number;
  incompatible: number;
  errors: number;
  warnings: number;
  status: CompatibilityStatus;
}

export interface LintSummary {
  totalTools: number;
  totalErrors: number;
  totalWarnings: number;
  byTarget: Record<string, TargetSummary>;
  status: CompatibilityStatus;
}

export interface LintReport {
  targets: TargetName[];
  toolCount: number;
  summary: LintSummary;
  providerMatrix: ProviderMatrixRow[];
  tools: ToolLintReport[];
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

export interface TransformToolsOptions {
  target: TargetName;
  targetOptions?: OpenAIStrictOptions | GeminiSchemaOptions | AnthropicSchemaOptions;
}

export interface TransformToolsResult<T = unknown> {
  output: T;
  warnings: Diagnostic[];
  errors: Diagnostic[];
}

export interface ProbeStdioOptions {
  /** Timeout in milliseconds for the full initialize + tools/list probe. Defaults to `15000`. */
  timeoutMs?: number;
  /** Working directory for the spawned MCP server. */
  cwd?: string;
  /** Extra environment variables merged into `process.env`. */
  env?: Record<string, string | undefined>;
  /** MCP protocol version sent in `initialize`. Defaults to `"2024-11-05"`. */
  protocolVersion?: string;
  /** Client info sent in `initialize`. */
  clientInfo?: { name: string; version: string };
  /** Run command through the OS shell. Defaults to `false`. */
  shell?: boolean;
}

export interface ProbeStdioResult {
  tools: McpToolDefinition[];
  serverInfo: Record<string, unknown> | null;
  protocolVersion: string | null;
  capabilities: Record<string, unknown> | null;
}

export declare const ALL_TARGETS: readonly TargetName[];

export declare function isPlainObject(value: unknown): value is Record<string, unknown>;

export declare function resolveJsonPointer(
  root: JsonSchema,
  pointer: string
): { found: boolean; value: unknown };

export declare function resolveRefs(
  schema: JsonSchema,
  opts?: ResolveRefsOptions
): ResolveRefsResult;

export declare function toOpenAIStrict(
  inputSchema: JsonSchema,
  opts?: OpenAIStrictOptions
): TransformResult;

export declare function toGeminiSchema(
  inputSchema: JsonSchema,
  opts?: GeminiSchemaOptions
): TransformResult;

export declare function toAnthropicSchema(
  inputSchema: JsonSchema,
  opts?: AnthropicSchemaOptions
): TransformResult;

export declare function validateTargets(targets?: string[]): TargetName[];

export declare function normalizeToolsInput(input: ToolsInput): NormalizedToolsInput;

export declare function lintToolSchema(
  tool: McpToolDefinition,
  opts?: LintOptions
): ToolLintReport;

export declare function lintToolSchemas(
  input: ToolsInput,
  opts?: LintOptions
): LintReport;

export declare function transformSchema(
  schema: JsonSchema,
  target: TargetName,
  opts?: OpenAIStrictOptions | GeminiSchemaOptions | AnthropicSchemaOptions
): TransformResult;

export declare function transformTools<T = unknown>(
  input: ToolsInput | JsonSchema,
  opts: TransformToolsOptions
): TransformToolsResult<T>;

export declare function parseCommand(command: string | string[]): {
  cmd: string;
  args: string[];
};

export declare function probeStdioMcp(
  command: string | string[],
  opts?: ProbeStdioOptions
): Promise<ProbeStdioResult>;

export declare function formatLintText(report: LintReport): string;
export declare function formatLintJson(report: LintReport): string;
export declare function formatLintMarkdown(report: LintReport): string;
