/**
 * Cycle-safe local JSON Pointer `$ref` inliner (`#/$defs/...`, `#/definitions/...`, `#/...`).
 * Never mutates the input schema.
 */

const SUBSCHEMA_MAP_KEYS = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions"
]);

const SUBSCHEMA_ARRAY_KEYS = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);

const SUBSCHEMA_OBJECT_KEYS = new Set([
  "items",
  "additionalProperties",
  "not",
  "if",
  "then",
  "else",
  "propertyNames",
  "contains",
  "unevaluatedProperties",
  "unevaluatedItems"
]);

/**
 * Check whether a value is a plain JSON object (not null, not an array).
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Unescape a single RFC 6901 JSON Pointer reference token.
 * @param {string} token
 * @returns {string}
 */
function decodePointerToken(token) {
  let decoded = token;
  try {
    decoded = decodeURIComponent(token);
  } catch {
    // Keep raw token if percent-encoding is malformed.
  }
  return decoded.replace(/~1/g, "/").replace(/~0/g, "~");
}

/**
 * Resolve a local JSON Pointer (`#` or `#/path/to/def`) against `root`.
 * Returns `{ found: true, value }` or `{ found: false, value: undefined }`.
 *
 * @param {Record<string, unknown>} root
 * @param {string} pointer
 * @returns {{ found: boolean, value: unknown }}
 */
export function resolveJsonPointer(root, pointer) {
  if (typeof pointer !== "string" || !pointer.startsWith("#")) {
    return { found: false, value: undefined };
  }
  if (pointer === "#" || pointer === "#/") {
    return { found: true, value: root };
  }
  if (!pointer.startsWith("#/")) {
    return { found: false, value: undefined };
  }

  const tokens = pointer.slice(2).split("/").map(decodePointerToken);
  let current = root;
  for (const token of tokens) {
    if (Array.isArray(current)) {
      const idx = Number(token);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        return { found: false, value: undefined };
      }
      current = current[idx];
    } else if (isPlainObject(current) && Object.prototype.hasOwnProperty.call(current, token)) {
      current = current[token];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: current };
}

/**
 * Inline all local `#/$defs/...` and `#/definitions/...` (and general local `#/...`) `$ref`s.
 * Detects and breaks cycles safely with structured warnings.
 *
 * @param {unknown} schema
 * @param {{ stripDefs?: boolean, maxDepth?: number, rootSchema?: Record<string, unknown> }} [opts]
 * @returns {{
 *   schema: Record<string, unknown>,
 *   warnings: Array<{ code: string, severity: "warning", path: string, message: string }>,
 *   errors: Array<{ code: string, severity: "error", path: string, message: string }>,
 *   resolvedCount: number,
 *   cycles: string[]
 * }}
 */
export function resolveRefs(schema, opts = {}) {
  const { stripDefs = true, maxDepth = 64, rootSchema } = opts;
  const warnings = [];
  const errors = [];
  const cycles = [];
  let resolvedCount = 0;

  if (!isPlainObject(schema)) {
    errors.push({
      code: "SCHEMA_INVALID",
      severity: "error",
      path: "$",
      message: "Expected schema to be a JSON object."
    });
    return { schema: {}, warnings, errors, resolvedCount, cycles };
  }

  const root = isPlainObject(rootSchema) ? rootSchema : schema;

  /**
   * @param {unknown} node
   * @param {string} path
   * @param {string[]} refStack
   * @param {number} depth
   * @returns {unknown}
   */
  function walk(node, path, refStack, depth) {
    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, `${path}[${idx}]`, refStack, depth + 1));
    }
    if (!isPlainObject(node)) {
      return node;
    }

    if (depth > maxDepth) {
      warnings.push({
        code: "REF_MAX_DEPTH",
        severity: "warning",
        path,
        message: `Exceeded maximum schema nesting depth (${maxDepth}); truncating subtree.`
      });
      return {};
    }

    if (typeof node.$ref === "string") {
      const ref = node.$ref;

      // Preserve any sibling keywords alongside $ref (JSON Schema 2019-09 / 2020-12).
      const siblings = {};
      for (const [k, v] of Object.entries(node)) {
        if (k === "$ref") continue;
        siblings[k] = walk(v, `${path}.${k}`, refStack, depth + 1);
      }

      if (!ref.startsWith("#")) {
        errors.push({
          code: "REF_EXTERNAL_UNSUPPORTED",
          severity: "error",
          path,
          message: `External $ref "${ref}" cannot be inlined locally.`
        });
        return { $ref: ref, ...siblings };
      }

      if (refStack.includes(ref)) {
        const cycleChain = [...refStack.slice(refStack.indexOf(ref)), ref].join(" -> ");
        cycles.push(ref);
        warnings.push({
          code: "REF_CYCLE",
          severity: "warning",
          path,
          message: `Detected cyclic $ref (${cycleChain}); replaced recursive reference with fallback schema.`
        });
        return Object.keys(siblings).length > 0 ? { ...siblings } : {};
      }

      const lookup = resolveJsonPointer(root, ref);
      if (!lookup.found || !isPlainObject(lookup.value)) {
        errors.push({
          code: "REF_NOT_FOUND",
          severity: "error",
          path,
          message: `Local $ref "${ref}" could not be resolved in schema.`
        });
        return { $ref: ref, ...siblings };
      }

      resolvedCount += 1;
      const resolved = walk(lookup.value, path, [...refStack, ref], depth + 1);
      if (isPlainObject(resolved)) {
        return { ...resolved, ...siblings };
      }
      return resolved;
    }

    const out = {};
    for (const [key, value] of Object.entries(node)) {
      if (stripDefs && path === "$" && (key === "$defs" || key === "definitions")) {
        continue;
      }

      if (SUBSCHEMA_MAP_KEYS.has(key) && isPlainObject(value)) {
        const mapped = {};
        for (const [propKey, propSchema] of Object.entries(value)) {
          mapped[propKey] = walk(propSchema, `${path}.${key}.${propKey}`, refStack, depth + 1);
        }
        out[key] = mapped;
      } else if (SUBSCHEMA_ARRAY_KEYS.has(key) && Array.isArray(value)) {
        out[key] = value.map((branch, idx) =>
          walk(branch, `${path}.${key}[${idx}]`, refStack, depth + 1)
        );
      } else if (SUBSCHEMA_OBJECT_KEYS.has(key)) {
        if (Array.isArray(value)) {
          out[key] = value.map((item, idx) =>
            walk(item, `${path}.${key}[${idx}]`, refStack, depth + 1)
          );
        } else if (isPlainObject(value)) {
          out[key] = walk(value, `${path}.${key}`, refStack, depth + 1);
        } else {
          out[key] = value;
        }
      } else {
        out[key] = structuredClone(value);
      }
    }

    return out;
  }

  const resolvedSchema = /** @type {Record<string, unknown>} */ (walk(schema, "$", [], 0));
  return {
    schema: resolvedSchema,
    warnings,
    errors,
    resolvedCount,
    cycles
  };
}
