import { isPlainObject, resolveRefs } from "../ref-resolver.mjs";

const GEMINI_PARAMETERS_STRIPPED = new Set([
  "$schema",
  "$id",
  "$comment",
  "$defs",
  "definitions",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "patternProperties",
  "propertyNames",
  "default",
  "title",
  "examples",
  "pattern",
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

const GEMINI_JSON_SCHEMA_META_STRIP = new Set(["$schema", "$id", "$comment"]);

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

/**
 * Infer a JSON Schema primitive type string from a literal JS value.
 * @param {unknown} value
 * @returns {string | null}
 */
function inferPrimitiveType(value) {
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") {
    return Number.isInteger(value) ? "integer" : "number";
  }
  return null;
}

/**
 * Check if a schema node is strictly `{ type: "null" }`.
 * @param {unknown} node
 * @returns {boolean}
 */
function isNullBranch(node) {
  return isPlainObject(node) && node.type === "null";
}

/**
 * Transform a schema node for Gemini `functionDeclarations.parameters` strict subset.
 *
 * @param {Record<string, unknown>} rootSchema
 * @param {Array<{ code: string, severity: "warning", path: string, message: string, target: "gemini" }>} warnings
 * @param {Array<{ code: string, severity: "error", path: string, message: string, target: "gemini" }>} errors
 * @param {{ uppercaseTypes: boolean }} config
 * @returns {Record<string, unknown>}
 */
function transformParametersMode(rootSchema, warnings, errors, config) {
  const formatType = (t) => (config.uppercaseTypes ? String(t).toUpperCase() : t);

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

    let source = node;

    // Flatten/merge allOf
    if (Array.isArray(node.allOf)) {
      if (node.allOf.length === 1 && isPlainObject(node.allOf[0])) {
        const { allOf, ...rest } = node;
        source = { ...allOf[0], ...rest };
        warnings.push({
          code: "GEMINI_ALLOF_FLATTENED",
          severity: "warning",
          path,
          message: "Flattened single-element 'allOf' for Gemini parameters schema.",
          target: "gemini"
        });
      } else {
        const mergedProps = {};
        const mergedRequired = new Set();
        let allObjects = node.allOf.length > 0;
        for (const branch of node.allOf) {
          if (!isPlainObject(branch) || (branch.type !== "object" && !isPlainObject(branch.properties))) {
            allObjects = false;
            break;
          }
          if (isPlainObject(branch.properties)) {
            Object.assign(mergedProps, branch.properties);
          }
          if (Array.isArray(branch.required)) {
            for (const reqKey of branch.required) mergedRequired.add(reqKey);
          }
        }
        const { allOf, ...rest } = node;
        if (allObjects) {
          const baseProps = isPlainObject(rest.properties) ? rest.properties : {};
          const baseReq = Array.isArray(rest.required) ? rest.required : [];
          for (const reqKey of baseReq) mergedRequired.add(reqKey);
          source = {
            ...rest,
            type: rest.type ?? "object",
            properties: { ...mergedProps, ...baseProps },
            required: [...mergedRequired]
          };
          warnings.push({
            code: "GEMINI_ALLOF_MERGED",
            severity: "warning",
            path,
            message: "Merged object 'allOf' branches for Gemini parameters schema.",
            target: "gemini"
          });
        } else {
          source = rest;
          warnings.push({
            code: "GEMINI_UNSUPPORTED_KEYWORD",
            severity: "warning",
            path: `${path}.allOf`,
            message: "Keyword 'allOf' is not supported in Gemini parameters schema and was stripped.",
            target: "gemini"
          });
        }
      }
    }

    // Handle oneOf / anyOf collapsing nullable union: [T, { type: "null" }] -> { ...T, nullable: true }
    if (Array.isArray(source.oneOf) || Array.isArray(source.anyOf)) {
      const unionKey = Array.isArray(source.oneOf) ? "oneOf" : "anyOf";
      const rawBranches = /** @type {unknown[]} */ (source[unionKey]);
      if (unionKey === "oneOf") {
        warnings.push({
          code: "GEMINI_ONEOF_CONVERTED",
          severity: "warning",
          path: `${path}.oneOf`,
          message: "Converted 'oneOf' for Gemini parameters schema (which only supports 'anyOf' / 'nullable').",
          target: "gemini"
        });
      }

      const nonNullBranches = rawBranches.filter((b) => !isNullBranch(b));
      const hadNull = nonNullBranches.length !== rawBranches.length;

      // Collapse single non-null branch + null branch into nullable: true
      if (hadNull && nonNullBranches.length === 1 && isPlainObject(nonNullBranches[0])) {
        const { oneOf: _o, anyOf: _a, ...parentRest } = source;
        const merged = {
          ...nonNullBranches[0],
          ...parentRest,
          nullable: true
        };
        return walk(merged, path, isRoot);
      }

      // Collapse all remaining branches into anyOf (+ nullable if null was present)
      const { oneOf: _o, anyOf: _a, ...parentRest } = source;
      const base = walk(parentRest, path, false);
      if (nonNullBranches.length > 0) {
        base.anyOf = nonNullBranches.map((b, idx) => walk(b, `${path}.anyOf[${idx}]`, false));
      }
      if (hadNull) {
        base.nullable = true;
      }
      if (isRoot && base.type !== formatType("object")) {
        errors.push({
          code: "GEMINI_ROOT_NOT_OBJECT",
          severity: "error",
          path: "$",
          message: "Gemini functionDeclarations.parameters requires a root 'object' schema.",
          target: "gemini"
        });
      }
      return base;
    }

    const out = {};
    let inferredNullable = source.nullable === true;

    for (const [key, value] of Object.entries(source)) {
      if (GEMINI_PARAMETERS_STRIPPED.has(key)) {
        warnings.push({
          code: "GEMINI_UNSUPPORTED_KEYWORD",
          severity: "warning",
          path: `${path}.${key}`,
          message: `Keyword '${key}' is not supported in Gemini parameters mode and was stripped.`,
          target: "gemini"
        });
        continue;
      }

      if (key === "const") {
        warnings.push({
          code: "GEMINI_CONST_CONVERTED",
          severity: "warning",
          path: `${path}.const`,
          message: "Converted 'const' to single-value 'enum' for Gemini parameters mode.",
          target: "gemini"
        });
        if (value === null) {
          inferredNullable = true;
        } else {
          const inferred = inferPrimitiveType(value);
          if (inferred && !source.type) {
            out.type = formatType(inferred);
          }
          if (inferred) {
            out.enum = [value];
          } else {
            warnings.push({
              code: "GEMINI_CONST_NON_PRIMITIVE",
              severity: "warning",
              path: `${path}.const`,
              message: "Non-primitive 'const' value cannot be represented in Gemini parameters 'enum'.",
              target: "gemini"
            });
          }
        }
        continue;
      }

      if (key === "type") {
        if (Array.isArray(value)) {
          const nonNullTypes = value.filter((t) => t !== "null");
          if (nonNullTypes.length !== value.length) {
            inferredNullable = true;
          }
          if (nonNullTypes.length === 1) {
            out.type = formatType(nonNullTypes[0]);
          } else if (nonNullTypes.length > 1) {
            out.anyOf = nonNullTypes.map((t) => ({ type: formatType(t) }));
          } else {
            inferredNullable = true;
          }
        } else if (value === "null") {
          inferredNullable = true;
        } else if (typeof value === "string") {
          out.type = formatType(value);
        }
        continue;
      }

      if (key === "enum") {
        if (!Array.isArray(value)) continue;
        if (value.length === 0) {
          errors.push({
            code: "GEMINI_EMPTY_ENUM",
            severity: "error",
            path: `${path}.enum`,
            message: "Empty 'enum' array is invalid in Gemini parameters schema.",
            target: "gemini"
          });
          continue;
        }
        const filtered = value.filter((v) => v !== null);
        if (filtered.length !== value.length) {
          inferredNullable = true;
        }
        if (filtered.length > 0) {
          out.enum = structuredClone(filtered);
          if (!source.type && !out.type) {
            const firstType = inferPrimitiveType(filtered[0]);
            if (firstType && filtered.every((v) => inferPrimitiveType(v) === firstType)) {
              out.type = formatType(firstType);
            }
          }
        }
        continue;
      }

      if (key === "format") {
        if (typeof value === "string" && !GEMINI_PARAMETERS_SUPPORTED_FORMATS.has(value)) {
          warnings.push({
            code: "GEMINI_UNSUPPORTED_FORMAT",
            severity: "warning",
            path: `${path}.format`,
            message: `Format '${value}' is not supported in Gemini parameters mode and was stripped.`,
            target: "gemini"
          });
          continue;
        }
        out.format = value;
        continue;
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
          warnings.push({
            code: "GEMINI_TUPLE_ITEMS_UNSUPPORTED",
            severity: "warning",
            path: `${path}.items`,
            message: "Tuple 'items' converted to 'anyOf' for Gemini parameters mode.",
            target: "gemini"
          });
          out.items = {
            anyOf: value.map((el, idx) => walk(el, `${path}.items[${idx}]`, false))
          };
        } else if (isPlainObject(value)) {
          out.items = walk(value, `${path}.items`, false);
        }
        continue;
      }

      if (key === "nullable") {
        if (value === true) inferredNullable = true;
        continue;
      }

      out[key] = structuredClone(value);
    }

    if (inferredNullable) {
      out.nullable = true;
    }

    // Ensure type: "object" when properties exist
    if (isPlainObject(out.properties) && !out.type) {
      out.type = formatType("object");
    }

    if (isRoot) {
      const expectedRootType = formatType("object");
      if (out.type !== expectedRootType) {
        errors.push({
          code: "GEMINI_ROOT_NOT_OBJECT",
          severity: "error",
          path: "$",
          message: `Gemini functionDeclarations.parameters requires root type "${expectedRootType}" (found ${JSON.stringify(out.type ?? "none")}).`,
          target: "gemini"
        });
      }
    }

    return out;
  }

  return walk(rootSchema, "$", true);
}

/**
 * Transform a schema node for Gemini `functionDeclarations.parametersJsonSchema`.
 * Preserves modern JSON Schema while inlining `$ref` and warning/stripping unsupported meta keywords.
 *
 * @param {Record<string, unknown>} rootSchema
 * @param {Array<{ code: string, severity: "warning", path: string, message: string, target: "gemini-json-schema" }>} warnings
 * @param {Array<{ code: string, severity: "error", path: string, message: string, target: "gemini-json-schema" }>} errors
 * @param {{ stripUnsupported?: boolean }} config
 * @returns {Record<string, unknown>}
 */
function transformParametersJsonSchemaMode(rootSchema, warnings, errors, config) {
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

      if (GEMINI_JSON_SCHEMA_META_STRIP.has(key)) {
        warnings.push({
          code: "GEMINI_JSON_SCHEMA_STRIPPED_META",
          severity: "warning",
          path: `${path}.${key}`,
          message: `Stripped meta keyword '${key}' for inline Gemini parametersJsonSchema compatibility.`,
          target: "gemini-json-schema"
        });
        continue;
      }

      if (GEMINI_JSON_SCHEMA_WARN_KEYWORDS.has(key)) {
        warnings.push({
          code: "GEMINI_JSON_SCHEMA_UNSUPPORTED_KEYWORD",
          severity: "warning",
          path: `${path}.${key}`,
          message: `Keyword '${key}' has limited support in Gemini parametersJsonSchema${config.stripUnsupported ? " and was stripped" : ""}.`,
          target: "gemini-json-schema"
        });
        if (config.stripUnsupported) {
          continue;
        }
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
        if (Array.isArray(value)) {
          out[key] = value.map((branch, idx) => walk(branch, `${path}.${key}[${idx}]`, false));
        }
        continue;
      }

      if (key === "additionalProperties" && isPlainObject(value)) {
        out.additionalProperties = walk(value, `${path}.additionalProperties`, false);
        continue;
      }

      if (key === "enum" && Array.isArray(value) && value.length === 0) {
        errors.push({
          code: "GEMINI_JSON_SCHEMA_EMPTY_ENUM",
          severity: "error",
          path: `${path}.enum`,
          message: "Empty 'enum' array is invalid.",
          target: "gemini-json-schema"
        });
      }

      out[key] = structuredClone(value);
    }

    if (isRoot) {
      if (out.type !== "object" && !(Array.isArray(out.type) && out.type.includes("object"))) {
        if (isPlainObject(out.properties) && out.type === undefined) {
          out.type = "object";
        } else {
          errors.push({
            code: "GEMINI_JSON_SCHEMA_ROOT_NOT_OBJECT",
            severity: "error",
            path: "$",
            message: `Gemini parametersJsonSchema expects root type "object" (found ${JSON.stringify(out.type ?? "none")}).`,
            target: "gemini-json-schema"
          });
        }
      }
    }

    return out;
  }

  return walk(rootSchema, "$", true);
}

/**
 * Transform a JSON Schema for Google Gemini function calling.
 * Supports:
 * - `mode: "parameters"` (default): strict Gemini `functionDeclarations.parameters` subset
 * - `mode: "parametersJsonSchema"`: modern JSON Schema with `$ref` inlining and meta stripping
 *
 * @param {unknown} inputSchema
 * @param {{
 *   mode?: "parameters" | "parametersJsonSchema",
 *   uppercaseTypes?: boolean,
 *   stripUnsupported?: boolean,
 *   resolveLocalRefs?: boolean
 * }} [opts]
 * @returns {{
 *   schema: Record<string, unknown>,
 *   warnings: Array<{ code: string, severity: "warning", path: string, message: string, target: "gemini" | "gemini-json-schema" }>,
 *   errors: Array<{ code: string, severity: "error", path: string, message: string, target: "gemini" | "gemini-json-schema" }>
 * }}
 */
export function toGeminiSchema(inputSchema, opts = {}) {
  const {
    mode = "parameters",
    uppercaseTypes = false,
    stripUnsupported = false,
    resolveLocalRefs = true
  } = opts;

  if (mode !== "parameters" && mode !== "parametersJsonSchema") {
    throw new RangeError(
      `Invalid Gemini mode "${mode}". Expected "parameters" or "parametersJsonSchema".`
    );
  }

  const target = mode === "parameters" ? "gemini" : "gemini-json-schema";
  const warnings = [];
  const errors = [];

  if (!isPlainObject(inputSchema)) {
    errors.push({
      code: "GEMINI_SCHEMA_INVALID",
      severity: "error",
      path: "$",
      message: "Expected input schema to be a JSON object.",
      target
    });
    return { schema: {}, warnings, errors };
  }

  let working = inputSchema;
  if (resolveLocalRefs) {
    const resolved = resolveRefs(inputSchema, { stripDefs: true });
    working = resolved.schema;
    for (const w of resolved.warnings) {
      warnings.push({ ...w, target });
    }
    for (const e of resolved.errors) {
      errors.push({ ...e, target });
    }
  } else {
    working = structuredClone(inputSchema);
  }

  const transformed =
    mode === "parameters"
      ? transformParametersMode(working, warnings, errors, { uppercaseTypes })
      : transformParametersJsonSchemaMode(working, warnings, errors, { stripUnsupported });

  return {
    schema: transformed,
    warnings,
    errors
  };
}
