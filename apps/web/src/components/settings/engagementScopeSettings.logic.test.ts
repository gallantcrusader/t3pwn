import { describe, expect, it } from "vite-plus/test";
import { reapplyScopeEdits } from "./engagementScopeSettings.logic";

describe("reapplyScopeEdits", () => {
  it("applies the draft's target changes while preserving unrelated targets and notes", () => {
    expect(
      reapplyScopeEdits(
        { allowedTargets: ["old.example.com", "keep.example.com"], notes: "Original notes" },
        { targets: "keep.example.com\nadded.example.com", notes: "Original notes" },
        {
          allowedTargets: ["old.example.com", "new.example.com", "keep.example.com"],
          notes: "Updated notes",
        },
      ),
    ).toEqual({
      targets: "new.example.com\nkeep.example.com\nadded.example.com",
      notes: "Updated notes",
    });
  });
});
