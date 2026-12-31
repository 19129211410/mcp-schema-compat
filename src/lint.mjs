import { isPlainObject, resolveRefs } from "./ref-resolver.mjs";
import { toOpenAIStrict } from "./targets/openai.mjs";
import { toGeminiSchema } from "./targets/gemini.mjs";
import { toAnthropicSchema } from "./targets/anthropic.mjs";

export const ALL_TARGETS = Object.freeze([
  "openai",
  "gemini",
  "gemini-json-schema",
  "anthropic"
]);

const OPENAI_FORBIDDEN_KEYWORDS = new Set([
  "$schema",
  "$id",
  "$comment",
  "default",
  "examples",
  "readOnly",
  "writeOnly",
  "deprecated",
  "minProperties",
  "maxProperties",
  "uniqueItems",
  "patternProperties",
  "propertyNames",
  "unevaluatedProperties",
  "unevaluatedItems",
  "dependentRequired",
  "dependentSchemas",
  "not",
  "if",
  "then",
  "else",
  "prefixItems",
  "allOf"
]);

const OPENAI_CONSTRAINT_KEYWORDS = new Set([
  "format",
  "pattern",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems"
]);

const GEMINI_PARAMETERS_FORBIDDEN_KEYWORDS = new Set([
  "$schema",
  "$id",
  "$comment",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "patternProperties",
  "propertyNames",
  "default",
  "title",
  "examples",
  "pattern",
  "const",
  "oneOf",
  "allOf",
  "readOnly",
  "writeOnly",
  "deprecated",
  "contentMediaType",
  "contentEncoding",
  "uniqueItems",
  "multipleOf",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "not",
  "if",
  "then",
  "else",
  "dependentRequired",
  "dependentSchemas",
  "prefixItems",
  "contains"
]);

const GEMINI_PARAMETERS_SUPPORTED_FORMATS = new Set([
  "date-time",
  "enum",
  "float",
  "double",
  "int32",
  "int64"
]);

const GEMINI_JSON_SCHEMA_FORBIDDEN_META = new Set(["$schema", "$id", "$comment"]);

const GEMINI_JSON_SCHEMA_WARN_KEYWORDS = new Set([
  "patternProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "not",
  "if",
  "then",
  "else",
  "dependentSchemas",
  "examples"
]);

const ANTHROPIC_WARN_KEYWORDS = new Set([
  "patternProperties",
  "not",
  "if",
  "then",
  "else",
  "dependentSchemas"
]);

/**
 * Validate requested target list.
 * @param {string[] | undefined} targets
 * @returns {string[]}
 */
export function validateTargets(targets) {
  if (targets === undefined) return [...ALL_TARGETS];
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new RangeError(
      `Invalid targets option. Expected non-empty array of: ${ALL_TARGETS.join(", ")}.`
    );
  }
  const seen = new Set();
  const normalized = [];
  for (const raw of targets) {
    const t = String(raw).trim();
    if (!ALL_TARGETS.includes(t)) {
      throw new RangeError(
        `Unknown target "${t}". Valid targets are: ${ALL_TARGETS.join(", ")}.`
      );
    }
    if (!seen.has(t)) {
      seen.add(t);
      normalized.push(t);
    }
  }
  return normalized;
}

/**
 * Normalize `{ tools: [...] }`, `{ result: { tools: [...] } }`, or `[...]` into a tool list.
 *
 * @param {unknown} input
 * @returns {{ tools: Array<Record<string, unknown>>, containerKind: "tools-object" | "jsonrpc-result" | "array" }}
 */
export function normalizeToolsInput(input) {
  if (Array.isArray(input)) {
    return { tools: input, containerKind: "array" };
  }
  if (isPlainObject(input)) {
    if (Array.isArray(input.tools)) {
      return { tools: input.tools, containerKind: "tools-object" };
    }
    if (isPlainObject(input.result) && Array.isArray(input.result.tools)) {
      return { tools: input.result.tools, containerKind: "jsonrpc-result" };
    }
  }
  throw new TypeError(
    'Expected MCP tools input to be `{ tools: [...] }`, `{ result: { tools: [...] } }`, or an array of tool objects.'
  );
}

/**
 * Extract the tool input schema object and its key name from a tool definition.
 * @param {Record<string, unknown>} tool
 * @returns {{ key: string, schema: unknown }}
 */
function extractToolSchema(tool) {
  if (Object.prototype.hasOwnProperty.call(tool, "inputSchema")) {
    return { key: "inputSchema", schema: tool.inputSchema };
  }
  if (Object.prototype.hasOwnProperty.call(tool, "input_schema")) {
    return { key: "input_schema", schema: tool.input_schema };
  }
  if (Object.prototype.hasOwnProperty.call(tool, "parameters")) {
    return { key: "parameters", schema: tool.parameters };
  }
  return { key: "inputSchema", schema: undefined };
}

/**
 * Walk a schema tree invoking visitor(node, path, isRoot).
 * @param {unknown} root
 * @param {(node: Record<string, unknown>, path: string, isRoot: boolean) => void} visitor
 */
function walkSchema(root, visitor) {
  function visit(node, path, isRoot) {
    if (!isPlainObject(node)) return;
    visitor(node, path, isRoot);

    if (isPlainObject(node.properties)) {
      for (const [k, v] of Object.entries(node.properties)) {
        visit(v, `${path}.properties.${k}`, false);
      }
    }
    if (isPlainObject(node.additionalProperties)) {
      visit(node.additionalProperties, `${path}.additionalProperties`, false);
    }
    if (isPlainObject(node.patternProperties)) {
      for (const [k, v] of Object.entries(node.patternProperties)) {
        visit(v, `${path}.patternProperties.${k}`, false);
      }
    }
    if (isPlainObject(node.items)) {
      visit(node.items, `${path}.items`, false);
    } else if (Array.isArray(node.items)) {
      node.items.forEach((el, idx) => visit(el, `${path}.items[${idx}]`, false));
    }
    for (const combinator of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
      if (Array.isArray(node[combinator])) {
        node[combinator].forEach((branch, idx) =>
          visit(branch, `${path}.${combinator}[${idx}]`, false)
        );
      }
    }
  }

  visit(root, "$", true);
}

/**
 * Detect presence of `$ref`, `$defs`, or `definitions` in raw schema.
 * @param {Record<string, unknown>} rawSchema
 * @returns {{ hasRef: boolean, refPaths: string[], hasDefs: boolean }}
 */
function detectRawRefs(rawSchema) {
  const refPaths = [];
  let hasDefs = false;

  walkSchema(rawSchema, (node, path) => {
    if (typeof node.$ref === "string") {
      refPaths.push(path);
    }
    if (isPlainObject(node.$defs) || isPlainObject(node.definitions)) {
      hasDefs = true;
    }
  });

  return { hasRef: refPaths.length > 0, refPaths, hasDefs };
}

/**
 * Check if a node is an object schema.
 * @param {Record<string, unknown>} node
 * @returns {boolean}
 */
function isObjectLike(node) {
  return (
    node.type === "object" ||
    (Array.isArray(node.type) && node.type.includes("object")) ||
    isPlainObject(node.properties)
  );
}

/**
 * Lint a resolved schema against a specific provider target.
 *
 * @param {Record<string, unknown>} rawSchema
 * @param {string} target
 * @param {string} toolName
 * @returns {{ errors: Array<object>, warnings: Array<object> }}
 */
function lintForTarget(rawSchema, target, toolName) {
  const errors = [];
  const warnings = [];

  const pushDiag = (severity, code, path, message) => {
    const diag = { code, severity, path, message, target, tool: toolName };
    if (severity === "error") errors.push(diag);
    else warnings.push(diag);
  };

  const refInfo = detectRawRefs(rawSchema);
  const resolved = resolveRefs(rawSchema, { stripDefs: true });

  for (const e of resolved.errors) {
    pushDiag("error", e.code, e.path, e.message);
  }
  for (const w of resolved.warnings) {
    pushDiag("warning", w.code, w.path, w.message);
  }

  const schema = resolved.schema;

  if (target === "openai") {
    if (refInfo.hasRef || refInfo.hasDefs) {
      pushDiag(
        "warning",
        "OPENAI_REF_NEEDS_INLINE",
        refInfo.refPaths[0] ?? "$",
        "Local $ref/$defs found; inlining via `toOpenAIStrict` ensures consistent strict-mode compatibility."
      );
    }

    walkSchema(schema, (node, path, isRoot) => {
      if (isRoot) {
        const isRootObj =
          node.type === "object" || (Array.isArray(node.type) && node.type.includes("object"));
        if (!isRootObj) {
          pushDiag(
            "error",
            "OPENAI_ROOT_NOT_OBJECT",
            "$",
            `OpenAI strict mode requires root type "object" (found ${JSON.stringify(node.type ?? "none")}).`
          );
        }
        if (Array.isArray(node.anyOf) || Array.isArray(node.oneOf) || Array.isArray(node.allOf)) {
          pushDiag(
            "error",
            "OPENAI_ROOT_COMBINATOR",
            "$",
            "OpenAI strict mode forbids top-level anyOf/oneOf/allOf on tool parameters."
          );
        }
      }

      if (Array.isArray(node.oneOf)) {
        pushDiag(
          "error",
          "OPENAI_ONEOF_UNSUPPORTED",
          `${path}.oneOf`,
          "OpenAI strict mode does not support 'oneOf'; convert to 'anyOf'."
        );
      }

      for (const key of Object.keys(node)) {
        if (OPENAI_FORBIDDEN_KEYWORDS.has(key)) {
          pushDiag(
            "error",
            "OPENAI_UNSUPPORTED_KEYWORD",
            `${path}.${key}`,
            `Keyword '${key}' is not supported in OpenAI strict mode.`
          );
        } else if (OPENAI_CONSTRAINT_KEYWORDS.has(key)) {
          pushDiag(
            "warning",
            "OPENAI_CONSTRAINT_WARNING",
            `${path}.${key}`,
            `Constraint keyword '${key}' has limited or model-dependent support in OpenAI strict mode.`
          );
        }
      }

      if (Array.isArray(node.enum) && node.enum.length === 0) {
        pushDiag("error", "OPENAI_EMPTY_ENUM", `${path}.enum`, "Empty 'enum' array is invalid.");
      }

      if (Array.isArray(node.items)) {
        pushDiag(
          "error",
          "OPENAI_TUPLE_ITEMS_UNSUPPORTED",
          `${path}.items`,
          "Tuple-style array 'items' is not supported in OpenAI strict mode."
        );
      }

      if (isObjectLike(node)) {
        if (node.additionalProperties !== false) {
          pushDiag(
            "error",
            "OPENAI_MISSING_ADDITIONAL_PROPERTIES",
            path,
            'OpenAI strict mode requires `"additionalProperties": false` on every object schema.'
          );
        }
        if (isPlainObject(node.properties)) {
          const reqSet = new Set(Array.isArray(node.required) ? node.required : []);
          for (const propName of Object.keys(node.properties)) {
            if (!reqSet.has(propName)) {
              pushDiag(
                "error",
                "OPENAI_OPTIONAL_PROPERTY_NOT_REQUIRED",
                `${path}.properties.${propName}`,
                `Property '${propName}' must be listed in 'required' (and made nullable if optional) for OpenAI strict mode.`
              );
            }
          }
        }
      }
    });
  } else if (target === "gemini") {
    if (refInfo.hasRef || refInfo.hasDefs) {
      pushDiag(
        "error",
        "GEMINI_REF_UNSUPPORTED",
        refInfo.refPaths[0] ?? "$",
        "Gemini functionDeclarations.parameters does not support $ref/$defs/definitions; inline refs first."
      );
    }

    walkSchema(schema, (node, path, isRoot) => {
      if (isRoot) {
        const rootType = typeof node.type === "string" ? node.type.toLowerCase() : node.type;
        if (rootType !== "object") {
          pushDiag(
            "error",
            "GEMINI_ROOT_NOT_OBJECT",
            "$",
            `Gemini functionDeclarations.parameters requires root type "object" (found ${JSON.stringify(node.type ?? "none")}).`
          );
        }
      }

      if (Array.isArray(node.type)) {
        pushDiag(
          "error",
          "GEMINI_UNION_TYPE_ARRAY",
          `${path}.type`,
          `Gemini parameters does not support union type array ${JSON.stringify(node.type)}; use 'nullable: true' or 'anyOf'.`
        );
      } else if (node.type === "null") {
        pushDiag(
          "error",
          "GEMINI_NULL_TYPE_UNSUPPORTED",
          `${path}.type`,
          'Gemini parameters does not support `type: "null"`; use `nullable: true`.'
        );
      }

      for (const key of Object.keys(node)) {
        if (GEMINI_PARAMETERS_FORBIDDEN_KEYWORDS.has(key)) {
          pushDiag(
            "error",
            "GEMINI_UNSUPPORTED_KEYWORD",
            `${path}.${key}`,
            `Keyword '${key}' is rejected by Gemini functionDeclarations.parameters.`
          );
        }
      }

      if (
        typeof node.format === "string" &&
        !GEMINI_PARAMETERS_SUPPORTED_FORMATS.has(node.format)
      ) {
        pushDiag(
          "error",
          "GEMINI_UNSUPPORTED_FORMAT",
          `${path}.format`,
          `Format '${node.format}' is not supported by Gemini parameters (supported: ${[...GEMINI_PARAMETERS_SUPPORTED_FORMATS].join(", ")}).`
        );
      }

      if (Array.isArray(node.enum)) {
        if (node.enum.length === 0) {
          pushDiag("error", "GEMINI_EMPTY_ENUM", `${path}.enum`, "Empty 'enum' array is invalid.");
        } else if (node.enum.includes(null)) {
          pushDiag(
            "warning",
            "GEMINI_NULL_IN_ENUM",
            `${path}.enum`,
            "'enum' contains null; prefer `nullable: true` without null in Gemini parameters."
          );
        }
      }

      if (Array.isArray(node.items)) {
        pushDiag(
          "error",
          "GEMINI_TUPLE_ITEMS_UNSUPPORTED",
          `${path}.items`,
          "Tuple-style array 'items' is not supported by Gemini parameters."
        );
      }
    });
  } else if (target === "gemini-json-schema") {
    if (refInfo.hasRef || refInfo.hasDefs) {
      pushDiag(
        "warning",
        "GEMINI_JSON_SCHEMA_REF_PRESENT",
        refInfo.refPaths[0] ?? "$",
        "Local $ref/$defs found; inlining improves portability across Gemini parametersJsonSchema clients."
      );
    }

    walkSchema(schema, (node, path, isRoot) => {
      if (isRoot) {
        const isRootObj =
          node.type === "object" || (Array.isArray(node.type) && node.type.includes("object"));
        if (!isRootObj) {
          pushDiag(
            "error",
            "GEMINI_JSON_SCHEMA_ROOT_NOT_OBJECT",
            "$",
            `Gemini parametersJsonSchema expects root type "object" (found ${JSON.stringify(node.type ?? "none")}).`
          );
        }
      }

      for (const key of Object.keys(node)) {
        if (GEMINI_JSON_SCHEMA_FORBIDDEN_META.has(key)) {
          pushDiag(
            "error",
            "GEMINI_JSON_SCHEMA_STRIPPED_META",
            `${path}.${key}`,
            `Meta keyword '${key}' should be stripped for inline Gemini parametersJsonSchema.`
          );
        } else if (GEMINI_JSON_SCHEMA_WARN_KEYWORDS.has(key)) {
          pushDiag(
            "warning",
            "GEMINI_JSON_SCHEMA_UNSUPPORTED_KEYWORD",
            `${path}.${key}`,
            `Keyword '${key}' has limited support in Gemini parametersJsonSchema.`
          );
        }
      }

      if (Array.isArray(node.enum) && node.enum.length === 0) {
        pushDiag(
          "error",
          "GEMINI_JSON_SCHEMA_EMPTY_ENUM",
          `${path}.enum`,
          "Empty 'enum' array is invalid."
        );
      }
    });
  } else if (target === "anthropic") {
    if (refInfo.hasRef || refInfo.hasDefs) {
      pushDiag(
        "warning",
        "ANTHROPIC_REF_PRESENT",
        refInfo.refPaths[0] ?? "$",
        "Local $ref/$defs found; inlining improves Anthropic tool input_schema portability."
      );
    }

    walkSchema(schema, (node, path, isRoot) => {
      if (isRoot) {
        if (node.type !== "object") {
          pushDiag(
            "error",
            "ANTHROPIC_ROOT_NOT_OBJECT",
            "$",
            `Anthropic tool input_schema requires top-level type "object" (found ${JSON.stringify(node.type ?? "none")}).`
          );
        }
        for (const comb of ["oneOf", "anyOf", "allOf"]) {
          if (Array.isArray(node[comb])) {
            pushDiag(
              "error",
              "ANTHROPIC_ROOT_COMBINATOR",
              `$.${comb}`,
              `Anthropic tool input_schema does not support top-level '${comb}'.`
            );
          }
        }
      }

      if (Object.prototype.hasOwnProperty.call(node, "$schema")) {
        pushDiag(
          "error",
          "ANTHROPIC_STRIPPED_META",
          `${path}.$schema`,
          "Strip '$schema' from Anthropic tool input_schema."
        );
      }
      if (Object.prototype.hasOwnProperty.call(node, "$id")) {
        pushDiag(
          "error",
          "ANTHROPIC_STRIPPED_META",
          `${path}.$id`,
          "Strip '$id' from Anthropic tool input_schema."
        );
      }

      for (const key of Object.keys(node)) {
        if (ANTHROPIC_WARN_KEYWORDS.has(key)) {
          pushDiag(
            "warning",
            "ANTHROPIC_UNSUPPORTED_KEYWORD",
            `${path}.${key}`,
            `Keyword '${key}' has limited support in Anthropic tool schemas.`
          );
        }
      }

      if (Array.isArray(node.enum) && node.enum.length === 0) {
        pushDiag("error", "ANTHROPIC_EMPTY_ENUM", `${path}.enum`, "Empty 'enum' array is invalid.");
      }

      if (Object.prototype.hasOwnProperty.call(node, "required")) {
        if (!Array.isArray(node.required) || !node.required.every((r) => typeof r === "string")) {
          pushDiag(
            "error",
            "ANTHROPIC_REQUIRED_NOT_ARRAY",
            `${path}.required`,
            "'required' must be an array of property name strings."
          );
        } else if (isPlainObject(node.properties)) {
          for (const reqKey of node.required) {
            if (!Object.prototype.hasOwnProperty.call(node.properties, reqKey)) {
              pushDiag(
                "warning",
                "ANTHROPIC_REQUIRED_UNKNOWN_PROPERTY",
                `${path}.required`,
                `Required property '${reqKey}' is not declared in 'properties'.`
              );
            }
          }
        }
      }

      if (
        (node.type === "array" || (Array.isArray(node.type) && node.type.includes("array"))) &&
        node.items === undefined
      ) {
        pushDiag(
          "warning",
          "ANTHROPIC_ARRAY_MISSING_ITEMS",
          path,
          "Array schema is missing 'items' definition."
        );
      }
    });
  }

  return { errors, warnings };
}

/**
 * Compute status string from error/warning counts.
 * @param {number} errorCount
 * @param {number} warningCount
 * @returns {"pass" | "warn" | "fail"}
 */
function computeStatus(errorCount, warningCount) {
  if (errorCount > 0) return "fail";
  if (warningCount > 0) return "warn";
  return "pass";
}

/**
 * Lint a single MCP tool definition across the requested targets.
 *
 * @param {Record<string, unknown>} tool
 * @param {{ targets?: string[] }} [opts]
 */
export function lintToolSchema(tool, opts = {}) {
  const targets = validateTargets(opts.targets);
  const toolName =
    isPlainObject(tool) && typeof tool.name === "string" && tool.name.trim() !== ""
      ? tool.name
      : "<unnamed>";

  const byTarget = {};
  const allErrors = [];
  const allWarnings = [];

  if (!isPlainObject(tool)) {
    const err = {
      code: "TOOL_INVALID",
      severity: "error",
      path: "$",
      message: "Tool entry must be a JSON object.",
      tool: toolName
    };
    for (const target of targets) {
      const targetErr = { ...err, target };
      byTarget[target] = { status: "fail", errors: [targetErr], warnings: [] };
      allErrors.push(targetErr);
    }
    return {
      name: toolName,
      errors: allErrors,
      warnings: allWarnings,
      byTarget
    };
  }

  const { schema } = extractToolSchema(tool);
  const missingName = typeof tool.name !== "string" || tool.name.trim() === "";

  if (!isPlainObject(schema)) {
    for (const target of targets) {
      const errs = [];
      if (missingName) {
        errs.push({
          code: "TOOL_MISSING_NAME",
          severity: "error",
          path: "$",
          message: "Tool is missing a non-empty string 'name'.",
          target,
          tool: toolName
        });
      }
      errs.push({
        code: "SCHEMA_MISSING",
        severity: "error",
        path: "$",
        message: "Tool is missing a JSON object 'inputSchema' (or 'input_schema'/'parameters').",
        target,
        tool: toolName
      });
      byTarget[target] = { status: "fail", errors: errs, warnings: [] };
      allErrors.push(...errs);
    }
    return {
      name: toolName,
      description: typeof tool.description === "string" ? tool.description : undefined,
      errors: allErrors,
      warnings: allWarnings,
      byTarget
    };
  }

  for (const target of targets) {
    const res = lintForTarget(schema, target, toolName);
    if (missingName) {
      res.errors.unshift({
        code: "TOOL_MISSING_NAME",
        severity: "error",
        path: "$",
        message: "Tool is missing a non-empty string 'name'.",
        target,
        tool: toolName
      });
    }
    const status = computeStatus(res.errors.length, res.warnings.length);
    byTarget[target] = {
      status,
      errors: res.errors,
      warnings: res.warnings
    };
    allErrors.push(...res.errors);
    allWarnings.push(...res.warnings);
  }

  return {
    name: toolName,
    description: typeof tool.description === "string" ? tool.description : undefined,
    errors: allErrors,
    warnings: allWarnings,
    byTarget
  };
}

/**
 * Lint a collection of MCP tools (`{ tools: [...] }`, `{ result: { tools: [...] } }`, or `[...]`)
 * across provider targets and produce per-tool diagnostics and a provider compatibility matrix.
 *
 * @param {unknown} input
 * @param {{ targets?: string[] }} [opts]
 */
export function lintToolSchemas(input, opts = {}) {
  const targets = validateTargets(opts.targets);
  const { tools } = normalizeToolsInput(input);

  const toolReports = tools.map((tool) => lintToolSchema(tool, { targets }));
  const errors = [];
  const warnings = [];
  const providerMatrix = [];

  const byTargetSummary = {};
  for (const target of targets) {
    byTargetSummary[target] = {
      compatible: 0,
      incompatible: 0,
      errors: 0,
      warnings: 0,
      status: "pass"
    };
  }

  for (const report of toolReports) {
    errors.push(...report.errors);
    warnings.push(...report.warnings);

    const providers = {};
    for (const target of targets) {
      const tRes = report.byTarget[target];
      providers[target] = {
        status: tRes.status,
        errors: tRes.errors.length,
        warnings: tRes.warnings.length
      };
      byTargetSummary[target].errors += tRes.errors.length;
      byTargetSummary[target].warnings += tRes.warnings.length;
      if (tRes.errors.length === 0) {
        byTargetSummary[target].compatible += 1;
      } else {
        byTargetSummary[target].incompatible += 1;
      }
    }

    providerMatrix.push({
      tool: report.name,
      providers
    });
  }

  for (const target of targets) {
    const s = byTargetSummary[target];
    s.status = computeStatus(s.errors, s.warnings);
  }

  const totalErrors = errors.length;
  const totalWarnings = warnings.length;

  return {
    targets,
    toolCount: toolReports.length,
    summary: {
      totalTools: toolReports.length,
      totalErrors,
      totalWarnings,
      byTarget: byTargetSummary,
      status: computeStatus(totalErrors, totalWarnings)
    },
    providerMatrix,
    tools: toolReports,
    errors,
    warnings
  };
}

/**
 * Transform a single schema for a named target.
 *
 * @param {unknown} schema
 * @param {"openai" | "gemini" | "gemini-json-schema" | "anthropic"} target
 * @param {Record<string, unknown>} [opts]
 */
export function transformSchema(schema, target, opts = {}) {
  switch (target) {
    case "openai":
      return toOpenAIStrict(schema, opts);
    case "gemini":
      return toGeminiSchema(schema, { ...opts, mode: "parameters" });
    case "gemini-json-schema":
      return toGeminiSchema(schema, { ...opts, mode: "parametersJsonSchema" });
    case "anthropic":
      return toAnthropicSchema(schema, opts);
    default:
      throw new RangeError(
        `Unknown target "${target}". Valid targets are: ${ALL_TARGETS.join(", ")}.`
      );
  }
}

/**
 * Transform an MCP tools payload (`{ tools: [...] }`, `{ result: { tools: [...] } }`, `[...]`)
 * OR a raw JSON Schema object for a target provider. Preserves input container shape.
 *
 * @param {unknown} input
 * @param {{ target: "openai" | "gemini" | "gemini-json-schema" | "anthropic", targetOptions?: Record<string, unknown> }} opts
 */
export function transformTools(input, opts) {
  if (!isPlainObject(opts) || typeof opts.target !== "string") {
    throw new RangeError("`opts.target` is required.");
  }
  const { target, targetOptions = {} } = opts;
  validateTargets([target]);

  // Support raw standalone JSON Schema object when not an MCP tools container
  const isToolsContainer =
    Array.isArray(input) ||
    (isPlainObject(input) &&
      (Array.isArray(input.tools) ||
        (isPlainObject(input.result) && Array.isArray(input.result.tools))));

  if (!isToolsContainer && isPlainObject(input)) {
    const res = transformSchema(input, target, targetOptions);
    return {
      output: res.schema,
      warnings: res.warnings,
      errors: res.errors
    };
  }

  const { tools, containerKind } = normalizeToolsInput(input);
  const warnings = [];
  const errors = [];

  const transformedTools = tools.map((tool) => {
    if (!isPlainObject(tool)) {
      errors.push({
        code: "TOOL_INVALID",
        severity: "error",
        path: "$",
        message: "Tool entry must be a JSON object.",
        target,
        tool: "<unnamed>"
      });
      return tool;
    }

    const toolName = typeof tool.name === "string" ? tool.name : "<unnamed>";
    const { key, schema } = extractToolSchema(tool);
    if (!isPlainObject(schema)) {
      errors.push({
        code: "SCHEMA_MISSING",
        severity: "error",
        path: "$",
        message: `Tool '${toolName}' is missing a valid JSON Schema object.`,
        target,
        tool: toolName
      });
      return structuredClone(tool);
    }

    const res = transformSchema(schema, target, targetOptions);
    for (const w of res.warnings) warnings.push({ ...w, tool: toolName });
    for (const e of res.errors) errors.push({ ...e, tool: toolName });

    return {
      ...structuredClone(tool),
      [key]: res.schema
    };
  });

  let output;
  if (containerKind === "array") {
    output = transformedTools;
  } else if (containerKind === "jsonrpc-result") {
    output = {
      ...structuredClone(/** @type {Record<string, unknown>} */ (input)),
      result: {
        ...structuredClone(/** @type {Record<string, unknown>} */ (input.result)),
        tools: transformedTools
      }
    };
  } else {
    output = {
      ...structuredClone(/** @type {Record<string, unknown>} */ (input)),
      tools: transformedTools
    };
  }

  return {
    output,
    warnings,
    errors
  };
}
