import { describe, expect, it } from "vitest";
import {
  buildEntryKey,
  KEY_TEMPLATE_PRESETS,
  validateTemplate,
} from "./entry-key";
import { HttpError } from "@/lib/security/errors";

describe("buildEntryKey", () => {
  it("builds keys for every preset", () => {
    const results = KEY_TEMPLATE_PRESETS.map((preset) =>
      buildEntryKey(preset, "261000")
    );
    expect(results).toEqual(["261000", "Player_261000", "User_261000"]);
  });

  it("builds keys for custom templates", () => {
    expect(buildEntryKey("Profile_{userId}_v2", "261000")).toBe(
      "Profile_261000_v2"
    );
  });

  it("replaces every occurrence of the placeholder", () => {
    expect(buildEntryKey("{userId}_{userId}", "9")).toBe("9_9");
  });

  it("leaves templates without a placeholder unchanged", () => {
    expect(buildEntryKey("static-key", "261")).toBe("static-key");
  });
});

describe("validateTemplate", () => {
  it("accepts presets and trims whitespace", () => {
    for (const preset of KEY_TEMPLATE_PRESETS) {
      expect(validateTemplate(` ${preset} `)).toBe(preset);
    }
  });

  it("rejects templates missing the placeholder", () => {
    expect(() => validateTemplate("Player_261")).toThrow(HttpError);
  });

  it("rejects templates over 100 characters", () => {
    expect(() => validateTemplate(`${"x".repeat(101)}{userId}`)).toThrow(
      HttpError
    );
  });
});
