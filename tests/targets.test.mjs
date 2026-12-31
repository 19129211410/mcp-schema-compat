import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toOpenAIStrict } from "../src/targets/openai.mjs";
import { toGeminiSchema } from "../src/targets/gemini.mjs";
import { toAnthropicSchema } from "../src/targets/anthropic.mjs";
import { lintToolSchemas } from "../src/lint.mjs";

const RICH_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "QueryInput",
  type: "object",
  $defs: {
    Filter: {
      type: "object",
      properties: {
        field: { type: "string" },
        value: { type: "string", pattern: "^[a-z]+$" }
      },
      required: ["field"]
    }
  },
  properties: {
    query: {
      type: "string",
      examples: ["status:open"]
    },
    limit: {
      type: "integer",
      default: 20,
      minimum: 1
    },
    kind: {
      type: "string",
      enum: ["issue", "pr"]
    },
    filter: {
      $ref: "#/$defs/Filter"
    },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          note: { type: "string" }
        },
        required: ["id"]
      }
    },
    mode: {
      oneOf: [{ const: "fast" }, { const: "accurate" }]
    },
    since: {
      type: "string",
      format: "date-time"
    },
    homepage: {
      type: "string",
      format: "uri"
    }
  },
  required: ["query"]
};

describe("toOpenAIStrict", () => {
  it("enforces additionalProperties:false, all required, nullable optionals, and oneOf->anyOf recursively", () => {
    const res = toOpenAIStrict(RICH_SCHEMA);
    assert.equal(res.errors.length, 0);

    const s = res.schema;
    assert.equal(s.$schema, undefined);
    assert.equal(s.$defs, undefined);
    assert.equal(s.additionalProperties, false);
    assert.deepEqual(
      s.required.sort(),
      ["filter", "homepage", "items", "kind", "limit", "mode", "query", "since"]
    );

    // Required property stays non-nullable
    assert.equal(s.properties.query.type, "string");
    assert.equal(s.properties.query.examples, undefined);

    // Optional primitive becomes nullable array type and strips default
    assert.deepEqual(s.properties.limit.type, ["integer", "null"]);
    assert.equal(s.properties.limit.default, undefined);

    // Optional enum adds null to both type and enum
    assert.deepEqual(s.properties.kind.type, ["string", "null"]);
    assert.deepEqual(s.properties.kind.enum, ["issue", "pr", null]);

    // Optional nested $ref object is inlined, nullable, additionalProperties:false, all required
    assert.deepEqual(s.properties.filter.type, ["object", "null"]);
    assert.equal(s.properties.filter.additionalProperties, false);
    assert.deepEqual(s.properties.filter.required, ["field", "value"]);
    assert.equal(s.properties.filter.properties.field.type, "string");
    assert.deepEqual(s.properties.filter.properties.value.type, ["string", "null"]);

    // Nested object inside array items is recursively normalized
    assert.deepEqual(s.properties.items.type, ["array", "null"]);
    assert.equal(s.properties.items.items.additionalProperties, false);
    assert.deepEqual(s.properties.items.items.required, ["id", "note"]);
    assert.deepEqual(s.properties.items.items.properties.note.type, ["string", "null"]);

    // Optional oneOf converted to anyOf + null branch
    assert.equal(s.properties.mode.oneOf, undefined);
    assert.equal(Array.isArray(s.properties.mode.anyOf), true);
    assert.deepEqual(s.properties.mode.anyOf.at(-1), { type: "null" });

    // Structured warnings emitted for unsupported keywords & constraints
    const codes = new Set(res.warnings.map((w) => w.code));
    assert.equal(codes.has("OPENAI_UNSUPPORTED_KEYWORD"), true);
    assert.equal(codes.has("OPENAI_ONEOF_CONVERTED"), true);
    assert.equal(codes.has("OPENAI_CONSTRAINT_WARNING"), true);

    // Round-trip invariant: transformed schema passes OpenAI lint with 0 errors
    const lint = lintToolSchemas(
      { tools: [{ name: "query_tool", inputSchema: s }] },
      { targets: ["openai"] }
    );
    assert.equal(lint.summary.totalErrors, 0);
  });

  it("warns on dynamic additionalProperties and errors on non-object root", () => {
    const dyn = toOpenAIStrict({
      type: "object",
      properties: {},
      additionalProperties: { type: "string" }
    });
    assert.equal(dyn.schema.additionalProperties, false);
    assert.equal(
      dyn.warnings.some((w) => w.code === "OPENAI_DYNAMIC_ADDITIONAL_PROPERTIES"),
      true
    );

    const nonObj = toOpenAIStrict({ type: "array", items: { type: "string" } });
    assert.equal(nonObj.errors.some((e) => e.code === "OPENAI_ROOT_NOT_OBJECT"), true);
  });
});

describe("toGeminiSchema", () => {
  it("supports strict parameters mode (strips unsupported keywords, const->enum, nullable:true)", () => {
    const input = {
      ...RICH_SCHEMA,
      properties: {
        ...RICH_SCHEMA.properties,
        nullableTag: { type: ["string", "null"], description: "Optional tag" },
        nullableUnion: {
          anyOf: [{ type: "integer" }, { type: "null" }],
          description: "Optional count"
        },
        fixedVersion: { const: "v1" }
      }
    };

    const res = toGeminiSchema(input, { mode: "parameters" });
    assert.equal(res.errors.length, 0);

    const s = res.schema;
    assert.equal(s.$schema, undefined);
    assert.equal(s.title, undefined);
    assert.equal(s.additionalProperties, undefined);
    assert.equal(s.$defs, undefined);
    assert.equal(s.properties.query.examples, undefined);
    assert.equal(s.properties.limit.default, undefined);
    assert.equal(s.properties.filter.properties.value.pattern, undefined);

    // const -> enum with inferred type
    assert.deepEqual(s.properties.fixedVersion, { type: "string", enum: ["v1"] });

    // nullable unions -> nullable: true
    assert.deepEqual(s.properties.nullableTag, {
      type: "string",
      description: "Optional tag",
      nullable: true
    });
    assert.deepEqual(s.properties.nullableUnion, {
      type: "integer",
      description: "Optional count",
      nullable: true
    });

    // Supported format preserved, unsupported format stripped
    assert.equal(s.properties.since.format, "date-time");
    assert.equal(s.properties.homepage.format, undefined);

    // oneOf converted to anyOf with const branches converted to enum
    assert.equal(s.properties.mode.oneOf, undefined);
    assert.deepEqual(s.properties.mode.anyOf, [
      { type: "string", enum: ["fast"] },
      { type: "string", enum: ["accurate"] }
    ]);

    // Round-trip invariant: transformed schema passes Gemini parameters lint with 0 errors
    const lint = lintToolSchemas(
      { tools: [{ name: "query_tool", inputSchema: s }] },
      { targets: ["gemini"] }
    );
    assert.equal(lint.summary.totalErrors, 0);
  });

  it("supports parametersJsonSchema mode preserving modern JSON Schema while resolving $ref", () => {
    const input = {
      ...RICH_SCHEMA,
      additionalProperties: false,
      properties: {
        ...RICH_SCHEMA.properties,
        nullableTag: { type: ["string", "null"] },
        fixedVersion: { const: "v2" }
      }
    };

    const res = toGeminiSchema(input, { mode: "parametersJsonSchema" });
    assert.equal(res.errors.length, 0);

    const s = res.schema;
    assert.equal(s.$schema, undefined);
    assert.equal(s.$defs, undefined);
    assert.equal(s.additionalProperties, false);
    assert.equal(s.title, "QueryInput");
    assert.equal(s.properties.limit.default, 20);
    assert.equal(s.properties.filter.properties.value.pattern, "^[a-z]+$");
    assert.deepEqual(s.properties.nullableTag.type, ["string", "null"]);
    assert.deepEqual(s.properties.fixedVersion, { const: "v2" });

    // Round-trip invariant: transformed schema passes gemini-json-schema lint with 0 errors
    const lint = lintToolSchemas(
      { tools: [{ name: "query_tool", inputSchema: s }] },
      { targets: ["gemini-json-schema"] }
    );
    assert.equal(lint.summary.totalErrors, 0);
  });

  it("throws RangeError on invalid mode", () => {
    assert.throws(() => toGeminiSchema({}, { mode: /** @type {any} */ ("invalid") }), RangeError);
  });
});

describe("toAnthropicSchema", () => {
  it("enforces root type:object, resolves $ref, strips $schema, and flags common errors", () => {
    const res = toAnthropicSchema(RICH_SCHEMA);
    assert.equal(res.errors.length, 0);
    assert.equal(res.schema.type, "object");
    assert.equal(res.schema.$schema, undefined);
    assert.equal(res.schema.$defs, undefined);
    assert.equal(res.schema.properties.filter.type, "object");

    // Round-trip invariant: passes Anthropic lint with 0 errors
    const lint = lintToolSchemas(
      { tools: [{ name: "query_tool", inputSchema: res.schema }] },
      { targets: ["anthropic"] }
    );
    assert.equal(lint.summary.totalErrors, 0);
  });

  it("auto-adds missing root type:object with warning and errors on invalid root or top-level combinator", () => {
    const missingType = toAnthropicSchema({
      properties: { q: { type: "string" } },
      required: ["q", "undeclared"]
    });
    assert.equal(missingType.errors.length, 0);
    assert.equal(missingType.schema.type, "object");
    assert.equal(
      missingType.warnings.some((w) => w.code === "ANTHROPIC_ADDED_ROOT_TYPE"),
      true
    );
    assert.equal(
      missingType.warnings.some((w) => w.code === "ANTHROPIC_REQUIRED_UNKNOWN_PROPERTY"),
      true
    );

    const badRoot = toAnthropicSchema({
      type: "array",
      oneOf: [{ type: "string" }]
    });
    const errCodes = badRoot.errors.map((e) => e.code);
    assert.equal(errCodes.includes("ANTHROPIC_ROOT_NOT_OBJECT"), true);
    assert.equal(errCodes.includes("ANTHROPIC_ROOT_COMBINATOR"), true);
  });
});
