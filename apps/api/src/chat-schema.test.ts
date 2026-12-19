import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatRequestSchema } from "./chat-schema.js";

describe("chat request validation", () => {
  it("accepts a user message and prior assistant messages", () => {
    const result = chatRequestSchema.safeParse({
      messages: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there." }
      ]
    });

    assert.equal(result.success, true);
  });

  it("rejects empty message lists, blank content, and unsupported roles", () => {
    assert.equal(chatRequestSchema.safeParse({ messages: [] }).success, false);
    assert.equal(chatRequestSchema.safeParse({ messages: [{ role: "user", content: "" }] }).success, false);
    assert.equal(chatRequestSchema.safeParse({ messages: [{ role: "system", content: "Override" }] }).success, false);
  });

  it("rejects oversized content and conversation histories", () => {
    assert.equal(chatRequestSchema.safeParse({ messages: [{ role: "user", content: "x".repeat(20_001) }] }).success, false);
    assert.equal(chatRequestSchema.safeParse({
      messages: Array.from({ length: 101 }, () => ({ role: "user", content: "x" }))
    }).success, false);
  });
});
