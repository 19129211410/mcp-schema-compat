import { isPlainObject, resolveRefs } from "../ref-resolver.mjs";

const ANTHROPIC_META_STRIP = new Set(["$schema", "$id"]);

const ANTHROPIC_WARN_KEYWORDS = new Set([
  "patternProperties",
  "not",
  "if",
  "then",
  "else",
  "dependentSchemas"
]);

/**
 * Transform and validate a JSON Schema for Anthropic Claude tool use (`input_schema`).
 * Enforces top-level `type: "object"`, resolves local `$ref`, strips `$schema`,
 * and flags common Anthropic tool-schema errors and portability caveats.
 *
 * @param {unknown} inputSchema
 * @param {{ resolveLocalRefs?: boolean }} [opts]
 * @returns {{
 *   schema: Record<string, unknown>,
 *   warnings: Array<{ code: string, severity: "warning", path: string, message: string, target: "anthropic" }>,
 *   errors: Array<{ code: string, severity: "error", path: string, message: string, target: "anthropic" }>
 * }}
 */
export function toAnthropicSchema(inputSchema, opts = {}) {
  const { resolveLocalRefs = true } = opts;
  const warnings = [];
  const errors = [];

  if (!isPlainObject(inputSchema)) {
    errors.push({
      code: "ANTHROPIC_SCHEMA_INVALID",
      severity: "error",
      path: "$",
      message: "Expected input schema to be a JSON object.",
      target: "anthropic"
    });
    return { schema: {}, warnings, errors };
  }

  let working = inputSchema;
  if (resolveLocalRefs) {
    const resolved = resolveRefs(inputSchema, { stripDefs: true });
    working = resolved.schema;
    for (const w of resolved.warnings) {
      warnings.push({ ...w, target: "anthropic" });
    }
    for (const e of resolved.errors) {
      errors.push({ ...e, target: "anthropic" });
    }
  } else {
    working = structuredClone(inputSchema);
  }

  /**
   * @param {unknown} node
   * @param {string} path
   * @param {boolean} isRoot
   * @returns {Record<string, unknown>}
   */
  function walk(node, path, isRoot) {
    if (!isPlainObject(node)) {
      return {};
    }

    const out = {};

    for (const [key, value] of Object.entries(node)) {
      if (key === "$defs" || key === "definitions") {
        continue;
      }

      if (ANTHROPIC_META_STRIP.has(key)) {
        warnings.push({
          code: "ANTHROPIC_STRIPPED_META",
          severity: "warning",
          path: `${path}.${key}`,
          message: `Stripped '${key}' for Anthropic tool input_schema compatibility.`,
          target: "anthropic"
        });
        continue;
      }

      if (ANTHROPIC_WARN_KEYWORDS.has(key)) {
        warnings.push({
          code: "ANTHROPIC_UNSUPPORTED_KEYWORD",
          severity: "warning",
          path: `${path}.${key}`,
          message: `Keyword '${key}' has limited support in Anthropic tool schemas.`,
          target: "anthropic"
        });
      }

      if (key === "properties" && isPlainObject(value)) {
        const nextProps = {};
        for (const [propName, propSchema] of Object.entries(value)) {
          nextProps[propName] = walk(propSchema, `${path}.properties.${propName}`, false);
        }
        out.properties = nextProps;
        continue;
      }

      if (key === "items") {
        if (Array.isArray(value)) {
          out.items = value.map((el, idx) => walk(el, `${path}.items[${idx}]`, false));
        } else if (isPlainObject(value)) {
          out.items = walk(value, `${path}.items`, false);
        } else {
          out.items = value;
        }
        continue;
      }

      if (key === "anyOf" || key === "oneOf" || key === "allOf" || key === "prefixItems") {
        if (isRoot && (key === "oneOf" || key === "anyOf" || key === "allOf")) {
          errors.push({
            code: "ANTHROPIC_ROOT_COMBINATOR",
            severity: "error",
            path: `${path}.${key}`,
            message: `Anthropic tool input_schema does not support top-level '${key}'.`,
            target: "anthropic"
          });
        }
        if (Array.isArray(value)) {
          out[key] = value.map((branch, idx) => walk(branch, `${path}.${key}[${idx}]`, false));
        }
        continue;
      }

      if (key === "additionalProperties" && isPlainObject(value)) {
        out.additionalProperties = walk(value, `${path}.additionalProperties`, false);
        continue;
      }

      if (key === "enum") {
        if (Array.isArray(value) && value.length === 0) {
          errors.push({
            code: "ANTHROPIC_EMPTY_ENUM",
            severity: "error",
            path: `${path}.enum`,
            message: "Empty 'enum' array is invalid in Anthropic tool schemas.",
            target: "anthropic"
          });
        }
        out.enum = structuredClone(value);
        continue;
      }

      out[key] = structuredClone(value);
    }

    // Validate required array integrity
    if (Object.prototype.hasOwnProperty.call(out, "required")) {
      if (!Array.isArray(out.required) || !out.required.every((r) => typeof r === "string")) {
        errors.push({
          code: "ANTHROPIC_REQUIRED_NOT_ARRAY",
          severity: "error",
          path: `${path}.required`,
          message: "'required' must be an array of property name strings.",
          target: "anthropic"
        });
      } else if (isPlainObject(out.properties)) {
        for (const reqKey of out.required) {
          if (!Object.prototype.hasOwnProperty.call(out.properties, reqKey)) {
            warnings.push({
              code: "ANTHROPIC_REQUIRED_UNKNOWN_PROPERTY",
              severity: "warning",
              path: `${path}.required`,
              message: `Required property '${reqKey}' is not declared in 'properties'.`,
              target: "anthropic"
            });
          }
        }
      }
    }

    // Array without items warning
    if (
      (out.type === "array" || (Array.isArray(out.type) && out.type.includes("array"))) &&
      out.items === undefined
    ) {
      warnings.push({
        code: "ANTHROPIC_ARRAY_MISSING_ITEMS",
        severity: "warning",
        path,
        message: "Array schema is missing 'items' definition.",
        target: "anthropic"
      });
    }

    // Root object enforcement
    if (isRoot) {
      if (out.type === undefined) {
        out.type = "object";
        warnings.push({
          code: "ANTHROPIC_ADDED_ROOT_TYPE",
          severity: "warning",
          path: "$",
          message: "Added missing root 'type: \"object\"' required by Anthropic tool input_schema.",
          target: "anthropic"
        });
      } else if (out.type !== "object") {
        errors.push({
          code: "ANTHROPIC_ROOT_NOT_OBJECT",
          severity: "error",
          path: "$",
          message: `Anthropic tool input_schema requires top-level type "object" (found ${JSON.stringify(out.type)}).`,
          target: "anthropic"
        });
      }

      if (out.type === "object" && !isPlainObject(out.properties)) {
        out.properties = {};
      }
    }

    return out;
  }

  const transformed = walk(working, "$", true);
  return {
    schema: transformed,
    warnings,
    errors
  };
}
