import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveHostTarCommand } from "./sandbox-managed-runtime.js";
import { captureDirectorySnapshot, mergeDirectoryWithBaseline } from "./workspace-restore-merge.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 3 })),
  );
});

describe("resolveHostTarCommand", () => {
  it("prefers Windows System32 bsdtar on win32 when present so MSYS GNU tar does not misparse drive letters", () => {
    const resolved = resolveHostTarCommand(
      "win32",
      { SystemRoot: "C:\\Windows" },
      (candidate) => candidate === "C:\\Windows\\System32\\tar.exe",
    );
    expect(resolved).toBe("C:\\Windows\\System32\\tar.exe");
  });

  it("falls back to tar on win32 when System32 tar.exe is absent", () => {
    const resolved = resolveHostTarCommand("win32", { SystemRoot: "C:\\Windows" }, () => false);
    expect(resolved).toBe("tar");
  });

  it("uses tar on non-Windows platforms", () => {
    const resolved = resolveHostTarCommand("linux", { SystemRoot: "C:\\Windows" }, () => true);
    expect(resolved).toBe("tar");
  });
});

describe("mergeDirectoryWithBaseline Windows fsync compatibility", () => {
  it("merges a newly created sandbox file into the host directory without EPERM on fsync", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-merge-win32-"));
    tempDirs.push(root);
    const targetDir = path.join(root, "target");
    const incomingDir = path.join(root, "incoming");
    await fs.mkdir(targetDir, { recursive: true });
    await fs.mkdir(incomingDir, { recursive: true });
    await fs.writeFile(path.join(targetDir, "existing.txt"), "base", "utf8");
    await fs.writeFile(path.join(incomingDir, "existing.txt"), "base", "utf8");
    const baseline = await captureDirectorySnapshot(targetDir);
    await fs.writeFile(path.join(incomingDir, "from-sandbox.txt"), "synced", "utf8");

    const prevPaperclipHome = process.env.PAPERCLIP_HOME;
    process.env.PAPERCLIP_HOME = path.join(root, "paperclip-home");
    try {
      await mergeDirectoryWithBaseline({
        targetDir,
        sourceDir: incomingDir,
        baseline,
        checkRepositories: false,
      });
    } finally {
      if (prevPaperclipHome === undefined) delete process.env.PAPERCLIP_HOME;
      else process.env.PAPERCLIP_HOME = prevPaperclipHome;
    }

    await expect(fs.readFile(path.join(targetDir, "from-sandbox.txt"), "utf8")).resolves.toBe("synced");
  }, 15_000);
});
