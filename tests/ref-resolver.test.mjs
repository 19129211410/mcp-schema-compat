import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveRefs, resolveJsonPointer } from "../src/ref-resolver.mjs";

describe("resolveJsonPointer", () => {
  it("resolves nested $defs and RFC 6901 escaped tokens (~0 and ~1)", () => {
    const doc = {
      $defs: {
        "a/b~c": { type: "string" }
      }
    };
    const res = resolveJsonPointer(doc, "#/$defs/a~1b~0c");
    assert.equal(res.found, true);
    assert.deepEqual(res.value, { type: "string" });
  });

  it("returns found: false for missing or non-local pointers", () => {
    assert.deepEqual(resolveJsonPointer({ $defs: {} }, "#/$defs/Missing"), {
      found: false,
      value: undefined
    });
    assert.deepEqual(resolveJsonPointer({}, "https://example.com/schema.json"), {
      found: false,
      value: undefined
    });
  });
});

describe("resolveRefs", () => {
  it("inlines #/$defs and #/definitions without mutating input", () => {
    const input = {
      type: "object",
      $defs: {
        Tag: { type: "string", description: "Tag label" }
      },
      definitions: {
        Metadata: {
          type: "object",
          properties: {
            primaryTag: { $ref: "#/$defs/Tag" }
          }
        }
      },
      properties: {
        meta: {
          $ref: "#/definitions/Metadata",
          description: "Overridden description"
        }
      }
    };

    const snapshot = structuredClone(input);
    const res = resolveRefs(input);

    assert.deepEqual(input, snapshot, "input must not be mutated");
    assert.equal(res.errors.length, 0);
    assert.equal(res.warnings.length, 0);
    assert.equal(res.resolvedCount, 2);
    assert.equal(res.schema.$defs, undefined);
    assert.equal(res.schema.definitions, undefined);
    assert.deepEqual(res.schema.properties.meta, {
      type: "object",
      description: "Overridden description",
      properties: {
        primaryTag: { type: "string", description: "Tag label" }
      }
    });
  });

  it("breaks direct and mutual cycles safely with REF_CYCLE warnings", () => {
    const recursive = {
      type: "object",
      $defs: {
        NodeA: {
          type: "object",
          properties: {
            b: { $ref: "#/$defs/NodeB" }
          }
        },
        NodeB: {
          type: "object",
          properties: {
            a: { $ref: "#/$defs/NodeA", description: "Backlink" }
          }
        }
      },
      properties: {
        start: { $ref: "#/$defs/NodeA" }
      }
    };

    const res = resolveRefs(recursive);
    assert.equal(res.errors.length, 0);
    assert.equal(res.cycles.length, 1);
    assert.equal(res.cycles[0], "#/$defs/NodeA");
    assert.equal(res.warnings.length, 1);
    assert.equal(res.warnings[0].code, "REF_CYCLE");
    assert.deepEqual(res.schema.properties.start.properties.b.properties.a, {
      description: "Backlink"
    });
  });

  it("reports errors for broken local refs and external refs", () => {
    const schema = {
      type: "object",
      properties: {
        broken: { $ref: "#/$defs/DoesNotExist" },
        external: { $ref: "https://example.com/other.json" }
      }
    };

    const res = resolveRefs(schema);
    const codes = res.errors.map((e) => e.code).sort();
    assert.deepEqual(codes, ["REF_EXTERNAL_UNSUPPORTED", "REF_NOT_FOUND"]);
  });
});
