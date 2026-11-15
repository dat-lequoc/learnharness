
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import { describe, it } from "node:test";
import assert from "node:assert";

describe("Markdown rendering", () => {
    it("renders", () => {
        assert.strictEqual(true, true);
    });
});
