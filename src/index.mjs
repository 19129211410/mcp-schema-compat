export const VERSION = "0.1.0";

export { resolveRefs, resolveJsonPointer, isPlainObject } from "./ref-resolver.mjs";
export { toOpenAIStrict } from "./targets/openai.mjs";
export { toGeminiSchema } from "./targets/gemini.mjs";
export { toAnthropicSchema } from "./targets/anthropic.mjs";
export {
  ALL_TARGETS,
  validateTargets,
  normalizeToolsInput,
  lintToolSchema,
  lintToolSchemas,
  transformSchema,
  transformTools
} from "./lint.mjs";
export { probeStdioMcp, parseCommand } from "./stdio-probe.mjs";
export { formatLintText, formatLintJson, formatLintMarkdown } from "./format.mjs";
