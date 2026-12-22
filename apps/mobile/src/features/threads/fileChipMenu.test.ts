import { describe, expect, it } from "vite-plus/test";

import { fileChipMenu, resolveFileChipTarget } from "./fileChipMenu";

describe("resolveFileChipTarget", () => {
  it("resolves a workspace-relative link to both paths", () => {
    expect(resolveFileChipTarget("src/app.ts:12", "/repo")).toEqual({
      fullPath: "/repo/src/app.ts",
      relativePath: "src/app.ts",
    });
  });
});

describe("file chip downloads", () => {
  const libraryKind = (mimeType: string) => (mimeType === "video/mp4" ? "video" : null);
  const actions = (href: string, canReadFiles?: boolean) =>
    fileChipMenu(resolveFileChipTarget(href, "/repo")!, undefined, libraryKind, false, canReadFiles)
      .actions;

  it("offers a host download for any linked file, and the library only for media", () => {
    expect(actions("/tmp/maria-counter/maria-counter-final.mp4")).toEqual(
      expect.arrayContaining([
        { id: "save-to-library", title: "Save video" },
        { id: "save", title: "Share" },
      ]),
    );

    const build = actions("/Volumes/builds/App.ipa");
    expect(build).toContainEqual({ id: "save", title: "Save or share" });
    expect(build.map((action) => action.id)).not.toContain("save-to-library");
  });

  it("offers no download to a session that cannot read host files", () => {
    const ids = actions("/tmp/maria-counter/maria-counter-final.mp4", false).map(
      (action) => action.id,
    );
    expect(ids).not.toContain("save");
    expect(ids).not.toContain("save-to-library");
  });
});
