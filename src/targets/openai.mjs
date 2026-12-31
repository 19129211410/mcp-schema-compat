import { isPlainObject, resolveRefs } from "../ref-resolver.mjs";

const STRIPPED_KEYWORDS = new Set([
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
  "else"
]);

const CONSTRAINT_WARNING_KEYWORDS = new Set([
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

const OPENAI_SUPPORTED_FORMATS = new Set([
  "date-time",
  "time",
  "date",
  "duration",
  "email",
  "hostname",
  "ipv4",
  "ipv6",
  "uuid"
]);

/**
 * Make a schema accept `null` for OpenAI strict mode optional properties.
 * Prefers `type: [..., "null"]` when `type` is present, or `anyOf` + `{ type: "null" }`.
 *
 * @param {Record<string, unknown>} schema
 * @returns {Record<string, unknown>}
 */
function makeNullable(schema) {
  if (!isPlainObject(schema)) return schema;

  // Already nullable via type array
  if (Array.isArray(schema.type)) {
    const types = schema.type.includes("null") ? [...schema.type] : [...schema.type, "null"];
    const next = { ...schema, type: types };
    if (Array.isArray(next.enum) && !next.enum.includes(null)) {
      next.enum = [...next.enum, null];
    }
    return next;
  }

  // Already explicitly null
  if (schema.type === "null") {
    return schema;
  }

  // Already nullable via anyOf
  if (Array.isArray(schema.anyOf)) {
    const hasNull = schema.anyOf.some((branch) => isPlainObject(branch) && branch.type === "null");
    if (hasNull) return schema;
    return {
      ...schema,
      anyOf: [...schema.anyOf, { type: "null" }]
    };
  }

  // Const value -> anyOf [const, null]
  if (Object.prototype.hasOwnProperty.call(schema, "const")) {
    if (schema.const === null) return schema;
    const { description, ...rest } = schema;
    const result = {
      anyOf: [rest, { type: "null" }]
    };
    if (description !== undefined) {
      result.description = description;
    }
    return result;
  }

  // Single primitive/object/array type -> type: [T, "null"]
  if (typeof schema.type === "string") {
    const next = { ...schema, type: [schema.type, "null"] };
    if (Array.isArray(next.enum) && !next.enum.includes(null)) {
      next.enum = [...next.enum, null];
    }
    return next;
  }

  // Enum without explicit type
  if (Array.isArray(schema.enum)) {
    const nextEnum = schema.enum.includes(null) ? [...schema.enum] : [...schema.enum, null];
    return { ...schema, enum: nextEnum };
  }

  // Untyped schema (e.g., cyclic fallback `{}`): keep as-is without inventing types
  return schema;
}

/**
 * Check if a schema node represents an object schema.
 * @param {Record<string, unknown>} node
 * @returns {boolean}
 */
function isObjectSchema(node) {
  if (node.type === "object") return true;
  if (Array.isArray(node.type) && node.type.includes("object")) return true;
  if (isPlainObject(node.properties)) return true;
  return false;
}

/**
 * Transform a JSON Schema into OpenAI Function Calling / Structured Outputs `strict: true` format.
 *
 * @param {unknown} inputSchema
 * @param {{
 *   stripUnsupported?: boolean,
 *   stripConstraints?: boolean,
 *   resolveLocalRefs?: boolean
 * }} [opts]
 * @returns {{
 *   schema: Record<string, unknown>,
 *   warnings: Array<{ code: string, severity: "warning", path: string, message: string, target: "openai" }>,
 *   errors: Array<{ code: string, severity: "error", path: string, message: string, target: "openai" }>
 * }}
 */
export function toOpenAIStrict(inputSchema, opts = {}) {
  const { stripUnsupported = true, stripConstraints = false, resolveLocalRefs = true } = opts;
  const warnings = [];
  const errors = [];

  if (!isPlainObject(inputSchema)) {
    errors.push({
      code: "OPENAI_SCHEMA_INVALID",
      severity: "error",
      path: "$",
      message: "Expected input schema to be a JSON object.",
      target: "openai"
    });
    return { schema: {}, warnings, errors };
  }

  let working = inputSchema;
  if (resolveLocalRefs) {
    const resolved = resolveRefs(inputSchema, { stripDefs: true });
    working = resolved.schema;
    for (const w of resolved.warnings) {
      warnings.push({ ...w, target: "openai" });
    }
    for (const e of resolved.errors) {
      errors.push({ ...e, target: "openai" });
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
  function transformNode(node, path, isRoot) {
    if (!isPlainObject(node)) {
      return {};
    }

    const out = {};

    // Handle allOf first by flattening single-branch or merging object branches
    let source = node;
    if (Array.isArray(node.allOf)) {
      if (node.allOf.length === 1 && isPlainObject(node.allOf[0])) {
        const { allOf, ...rest } = node;
        source = { ...allOf[0], ...rest };
        warnings.push({
          code: "OPENAI_ALLOF_FLATTENED",
          severity: "warning",
          path,
          message: "Flattened single-element allOf for OpenAI strict mode.",
          target: "openai"
        });
      } else {
        const mergedProps = {};
        const mergedRequired = new Set();
        let allObjects = node.allOf.length > 0;
        for (const branch of node.allOf) {
          if (!isPlainObject(branch) || !isObjectSchema(branch)) {
            allObjects = false;
            break;
          }
          if (isPlainObject(branch.properties)) {
            Object.assign(mergedProps, branch.properties);
          }
          if (Array.isArray(branch.required)) {
            for (const reqKey of branch.required) {
              mergedRequired.add(reqKey);
            }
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
            code: "OPENAI_ALLOF_MERGED",
            severity: "warning",
            path,
            message: "Merged object allOf branches into a single object schema for OpenAI strict mode.",
            target: "openai"
          });
        } else {
          source = rest;
          warnings.push({
            code: "OPENAI_UNSUPPORTED_KEYWORD",
            severity: "warning",
            path,
            message: "Keyword 'allOf' with non-object branches is not supported in OpenAI strict mode and was stripped.",
            target: "openai"
          });
        }
      }
    }

    for (const [key, value] of Object.entries(source)) {
      if (key === "$defs" || key === "definitions") {
        continue;
      }

      if (STRIPPED_KEYWORDS.has(key)) {
        warnings.push({
          code: "OPENAI_UNSUPPORTED_KEYWORD",
          severity: "warning",
          path: `${path}.${key}`,
          message: `Keyword '${key}' is not supported in OpenAI strict mode${stripUnsupported ? " and was stripped" : ""}.`,
          target: "openai"
        });
        if (!stripUnsupported) {
          out[key] = structuredClone(value);
        }
        continue;
      }

      if (CONSTRAINT_WARNING_KEYWORDS.has(key)) {
        const isUnsupportedFormat =
          key === "format" &&
          typeof value === "string" &&
          !OPENAI_SUPPORTED_FORMATS.has(value);
        warnings.push({
          code: "OPENAI_CONSTRAINT_WARNING",
          severity: "warning",
          path: `${path}.${key}`,
          message: isUnsupportedFormat
            ? `Format '${value}' is not in OpenAI strict mode's supported format list${stripConstraints ? " and was stripped" : ""}.`
            : `Constraint keyword '${key}' has limited or model-dependent support in OpenAI strict mode${stripConstraints ? " and was stripped" : ""}.`,
          target: "openai"
        });
        if (!stripConstraints) {
          out[key] = structuredClone(value);
        }
        continue;
      }

      if (key === "oneOf") {
        if (Array.isArray(value)) {
          warnings.push({
            code: "OPENAI_ONEOF_CONVERTED",
            severity: "warning",
            path: `${path}.oneOf`,
            message: "Converted 'oneOf' to 'anyOf' because OpenAI strict mode does not support 'oneOf'.",
            target: "openai"
          });
          const converted = value.map((branch, idx) =>
            transformNode(branch, `${path}.anyOf[${idx}]`, false)
          );
          out.anyOf = Array.isArray(out.anyOf) ? [...out.anyOf, ...converted] : converted;
        }
        continue;
      }

      if (key === "anyOf") {
        if (Array.isArray(value)) {
          const converted = value.map((branch, idx) =>
            transformNode(branch, `${path}.anyOf[${idx}]`, false)
          );
          out.anyOf = Array.isArray(out.anyOf) ? [...out.anyOf, ...converted] : converted;
        }
        continue;
      }

      if (key === "properties" || key === "required" || key === "additionalProperties") {
        // Handled explicitly in object normalization below
        continue;
      }

      if (key === "items") {
        if (Array.isArray(value)) {
          warnings.push({
            code: "OPENAI_TUPLE_ITEMS_UNSUPPORTED",
            severity: "warning",
            path: `${path}.items`,
            message: "Tuple array 'items' was converted to an 'anyOf' item schema for OpenAI strict mode.",
            target: "openai"
          });
          out.items = {
            anyOf: value.map((el, idx) => transformNode(el, `${path}.items[${idx}]`, false))
          };
        } else if (isPlainObject(value)) {
          out.items = transformNode(value, `${path}.items`, false);
        } else {
          out.items = value;
        }
        continue;
      }

      if (key === "prefixItems") {
        warnings.push({
          code: "OPENAI_UNSUPPORTED_KEYWORD",
          severity: "warning",
          path: `${path}.prefixItems`,
          message: "Keyword 'prefixItems' is not supported in OpenAI strict mode and was stripped.",
          target: "openai"
        });
        continue;
      }

      if (key === "enum") {
        if (Array.isArray(value) && value.length === 0) {
          errors.push({
            code: "OPENAI_EMPTY_ENUM",
            severity: "error",
            path: `${path}.enum`,
            message: "Empty 'enum' array is invalid in OpenAI strict mode.",
            target: "openai"
          });
        }
        out.enum = structuredClone(value);
        continue;
      }

      out[key] = structuredClone(value);
    }

    // Normalize object schemas recursively
    if (isObjectSchema(source)) {
      if (out.type === undefined) {
        out.type = "object";
      }

      const origProps = isPlainObject(source.properties) ? source.properties : {};
      const origRequired = new Set(Array.isArray(source.required) ? source.required : []);
      const nextProps = {};
      const nextRequired = [];

      for (const [propName, propSchema] of Object.entries(origProps)) {
        let transformedProp = transformNode(propSchema, `${path}.properties.${propName}`, false);
        if (!origRequired.has(propName)) {
          transformedProp = makeNullable(transformedProp);
        }
        nextProps[propName] = transformedProp;
        nextRequired.push(propName);
      }

      out.properties = nextProps;
      out.required = nextRequired;

      if (
        source.additionalProperties === true ||
        isPlainObject(source.additionalProperties)
      ) {
        warnings.push({
          code: "OPENAI_DYNAMIC_ADDITIONAL_PROPERTIES",
          severity: "warning",
          path: `${path}.additionalProperties`,
          message: "Dynamic 'additionalProperties' is not supported in OpenAI strict mode; forced to false.",
          target: "openai"
        });
      }
      out.additionalProperties = false;
    }

    // Validate root requirements
    if (isRoot) {
      const rootType = out.type;
      const isRootObj =
        rootType === "object" || (Array.isArray(rootType) && rootType.includes("object"));
      if (!isRootObj) {
        errors.push({
          code: "OPENAI_ROOT_NOT_OBJECT",
          severity: "error",
          path: "$",
          message: `OpenAI strict tool schemas require root type "object" (found ${JSON.stringify(rootType ?? "none")}).`,
          target: "openai"
        });
      }
      if (Array.isArray(out.anyOf)) {
        errors.push({
          code: "OPENAI_ROOT_COMBINATOR",
          severity: "error",
          path: "$",
          message: "OpenAI strict tool schemas do not allow top-level 'anyOf'/'oneOf'.",
          target: "openai"
        });
      }
    }

    return out;
  }

  const transformed = transformNode(working, "$", true);
  return {
    schema: transformed,
    warnings,
    errors
  };
}
