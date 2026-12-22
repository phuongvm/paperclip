import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

import {
  createHermesGatewayServerAdapter,
  createHermesLocalServerAdapter,
  createServerAdapter,
  hermesGatewayType,
} from "./index.js";
import { createServerAdapter as createGatewayServerAdapterFromSubpath } from "./gateway/index.js";
import { agentConfigurationDoc } from "./index.js";
import { DEFAULT_TIMEOUT_SEC } from "./shared/constants.js";

test("agent configuration doc states the enforced timeoutSec default", () => {
  // The doc table once stated 300 while the code enforced an 1800 floor, and
  // runs configured from the doc died at the wall. Keep them in lockstep.
  const row = agentConfigurationDoc
    .split("\n")
    .find((line) => line.includes("timeoutSec") && line.includes("Execution timeout"));
  expect(row).toBeDefined();
  expect(row).toContain(`| ${DEFAULT_TIMEOUT_SEC} |`);
});

test("root package export exposes Paperclip external adapter entrypoint", () => {
  const adapter = createServerAdapter();

  expect(adapter.type).toBe("hermes_local");
  expect(typeof adapter.execute).toBe("function");
  expect(typeof adapter.testEnvironment).toBe("function");
  expect(typeof adapter.sessionCodec?.deserialize).toBe("function");
  expect(adapter.sessionManagement?.nativeContextManagement).toBe("confirmed");
  expect(adapter.supportsLocalAgentJwt).toBe(true);
  expect(adapter.supportsInstructionsBundle).toBe(true);
  expect(adapter.instructionsPathKey).toBe("instructionsFilePath");
  expect(adapter.getRuntimeCommandSpec?.({ command: "hermes-dev" })).toMatchObject({
    command: "hermes-dev",
    detectCommand: "hermes-dev",
    installCommand: null,
  });
  expect(typeof adapter.detectModel).toBe("function");
  expect(typeof adapter.getConfigSchema).toBe("function");
});

test("root package export keeps explicit local and gateway adapter factories", () => {
  const localAdapter = createHermesLocalServerAdapter();
  const gatewayAdapter = createHermesGatewayServerAdapter();

  expect(localAdapter.type).toBe("hermes_local");
  expect(gatewayAdapter.type).toBe("hermes_gateway");
  expect(hermesGatewayType).toBe("hermes_gateway");
  expect(gatewayAdapter.supportsLocalAgentJwt).toBe(false);
  expect(gatewayAdapter.supportsInstructionsBundle).toBe(false);
});

test("gateway subpath export exposes the Hermes Gateway adapter entrypoint", () => {
  const adapter = createGatewayServerAdapterFromSubpath();

  expect(adapter.type).toBe("hermes_gateway");
  expect(typeof adapter.execute).toBe("function");
  expect(typeof adapter.testEnvironment).toBe("function");
  expect(typeof adapter.sessionCodec?.deserialize).toBe("function");
  expect(adapter.sessionManagement?.nativeContextManagement).toBe("confirmed");
  expect(typeof adapter.getConfigSchema).toBe("function");
});

test("Hermes adapter exposes bundled Paperclip task bridge skill", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-hermes-task-bridge-"));
  try {
    const adapter = createServerAdapter();
    const snapshot = await adapter.listSkills?.({
      adapterType: "hermes_local",
      agentId: "11111111-1111-4111-8111-111111111111",
      companyId: "22222222-2222-4222-8222-222222222222",
      config: {
        env: { HERMES_HOME: home },
      },
    });

    expect(snapshot?.entries.some((entry) => entry.runtimeName === "paperclip-task-bridge")).toBe(true);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("Hermes reports a missing assignment with its pinned version and reason", async () => {
  const snapshot = await createServerAdapter().listSkills?.({
    adapterType: "hermes_local", agentId: "agent", companyId: "company",
    config: {
      paperclipRuntimeSkills: [{
        key: "docs", runtimeName: "docs", source: "", versionId: "v1",
        sourceStatus: "missing", missingDetail: "Version unavailable",
      }],
      paperclipSkillSync: { desiredSkills: ["docs"] },
    },
  });
  expect(snapshot?.entries.find((entry) => entry.key === "docs")).toMatchObject({
    state: "missing", desired: true, versionId: "v1", sourcePath: null, detail: "Version unavailable",
  });
});

test("Hermes keeps the operational Paperclip skill linked after an empty replacement", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-hermes-core-skill-"));
  try {
    const source = path.join(home, "runtime-skills", "paperclip");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "SKILL.md"), "# Paperclip\n", "utf8");
    const adapter = createServerAdapter();
    const snapshot = await adapter.syncSkills?.({
      adapterType: "hermes_local",
      agentId: "11111111-1111-4111-8111-111111111111",
      companyId: "22222222-2222-4222-8222-222222222222",
      config: {
        env: { HOME: home },
        paperclipRuntimeSkills: [{
          key: "paperclipai/paperclip/paperclip",
          runtimeName: "paperclip",
          source,
        }],
        paperclipSkillSync: { desiredSkills: [] },
      },
    }, []);

    expect(snapshot?.desiredSkills).toContain("paperclipai/paperclip/paperclip");
    expect((await fs.lstat(path.join(home, ".hermes", "skills", "paperclip"))).isSymbolicLink()).toBe(true);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("Hermes rejects a conflicting operational skill target", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-hermes-core-conflict-"));
  try {
    const source = path.join(home, "runtime-skills", "paperclip");
    const target = path.join(home, ".hermes", "skills", "paperclip");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "SKILL.md"), "# Paperclip\n", "utf8");
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(path.join(target, "SKILL.md"), "# Conflicting skill\n", "utf8");
    const adapter = createServerAdapter();

    await expect(adapter.syncSkills?.({
      adapterType: "hermes_local",
      agentId: "11111111-1111-4111-8111-111111111111",
      companyId: "22222222-2222-4222-8222-222222222222",
      config: {
        env: { HOME: home },
        paperclipRuntimeSkills: [{
          key: "paperclipai/paperclip/paperclip",
          runtimeName: "paperclip",
          source,
        }],
      },
    }, [])).rejects.toThrow("occupied by another installation");
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("Hermes rejects a live symlink owned by another operational skill", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-hermes-core-link-conflict-"));
  try {
    const source = path.join(home, "runtime-skills", "paperclip");
    const conflictingSource = path.join(home, "external-skills", "paperclip");
    const target = path.join(home, ".hermes", "skills", "paperclip");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "SKILL.md"), "# Paperclip\n", "utf8");
    await fs.mkdir(conflictingSource, { recursive: true });
    await fs.writeFile(path.join(conflictingSource, "SKILL.md"), "# External skill\n", "utf8");
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      await fs.symlink(conflictingSource, target, "dir");
    } catch (error) {
      if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") {
        throw error;
      }
      await fs.symlink(path.resolve(conflictingSource), target, "junction");
    }
    const adapter = createServerAdapter();

    await expect(adapter.syncSkills?.({
      adapterType: "hermes_local",
      agentId: "11111111-1111-4111-8111-111111111111",
      companyId: "22222222-2222-4222-8222-222222222222",
      config: {
        env: { HOME: home },
        paperclipRuntimeSkills: [{
          key: "paperclipai/paperclip/paperclip",
          runtimeName: "paperclip",
          source,
        }],
      },
    }, [])).rejects.toThrow("occupied by another installation");
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("Hermes syncSkills honors process.env.HERMES_HOME when config.env is unset", async () => {
  const prevHermesHome = process.env.HERMES_HOME;
  const customHermesHome = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-hermes-env-home-"));
  const runtimeDir = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-hermes-runtime-src-"));
  try {
    process.env.HERMES_HOME = customHermesHome;
    const source = path.join(runtimeDir, "paperclip");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "SKILL.md"), "# Paperclip\n", "utf8");
    const adapter = createServerAdapter();

    const snapshot = await adapter.syncSkills?.({
      adapterType: "hermes_local",
      agentId: "11111111-1111-4111-8111-111111111111",
      companyId: "22222222-2222-4222-8222-222222222222",
      config: {
        paperclipRuntimeSkills: [{
          key: "paperclipai/paperclip/paperclip",
          runtimeName: "paperclip",
          source,
        }],
      },
    }, []);

    expect(snapshot?.desiredSkills).toContain("paperclipai/paperclip/paperclip");
    expect((await fs.lstat(path.join(customHermesHome, "skills", "paperclip"))).isSymbolicLink()).toBe(true);
  } finally {
    if (prevHermesHome === undefined) {
      delete process.env.HERMES_HOME;
    } else {
      process.env.HERMES_HOME = prevHermesHome;
    }
    await fs.rm(customHermesHome, { recursive: true, force: true });
    await fs.rm(runtimeDir, { recursive: true, force: true });
  }
});

test("Hermes syncSkills skips and unlinks quarantined Paperclip companion skills", async () => {
  const prevManifest = process.env.HERMES_SKILL_QUARANTINE_MANIFEST;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-hermes-quarantine-"));
  try {
    const srcRoot = path.join(home, "runtime-skills");
    const coreSrc = path.join(srcRoot, "paperclip");
    const complainSrc = path.join(srcRoot, "complain");
    const boardSrc = path.join(srcRoot, "paperclip-board");
    for (const dir of [coreSrc, complainSrc, boardSrc]) {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "SKILL.md"), `# ${path.basename(dir)}\n`, "utf8");
    }

    const manifestPath = path.join(home, "quarantine_manifest.json");
    await fs.writeFile(
      manifestPath,
      JSON.stringify({
        entries: [
          {
            source_path: path.join(home, ".hermes", "skills", "complain", "SKILL.md"),
            quarantine_path: "O:/quarantine/paperclip-companions/complain/SKILL.md",
          },
          {
            source_path: path.join(home, ".hermes", "skills", "paperclip-board", "SKILL.md"),
            quarantine_path: "O:/quarantine/paperclip-companions/paperclip-board/SKILL.md",
          },
        ],
      }),
      "utf8",
    );
    process.env.HERMES_SKILL_QUARANTINE_MANIFEST = manifestPath;

    // Pre-create an existing Paperclip-owned link for paperclip-board to verify reconcile removes it.
    const existingBoardTarget = path.join(home, ".hermes", "skills", "paperclip-board");
    await fs.mkdir(path.dirname(existingBoardTarget), { recursive: true });
    try {
      await fs.symlink(boardSrc, existingBoardTarget, "dir");
    } catch (error) {
      if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      await fs.symlink(path.resolve(boardSrc), existingBoardTarget, "junction");
    }

    const adapter = createServerAdapter();
    const snapshot = await adapter.syncSkills?.({
      adapterType: "hermes_local",
      agentId: "11111111-1111-4111-8111-111111111111",
      companyId: "22222222-2222-4222-8222-222222222222",
      config: {
        env: { HOME: home },
        paperclipRuntimeSkills: [
          { key: "paperclipai/paperclip/paperclip", runtimeName: "paperclip", source: coreSrc },
          { key: "paperclipai/paperclip/complain", runtimeName: "complain", source: complainSrc },
          { key: "paperclipai/paperclip/paperclip-board", runtimeName: "paperclip-board", source: boardSrc },
        ],
        paperclipSkillSync: { desiredSkills: ["paperclipai/paperclip/paperclip-board"] },
      },
    }, ["paperclipai/paperclip/paperclip-board"]);

    expect(snapshot?.desiredSkills).toEqual(["paperclipai/paperclip/paperclip"]);
    expect((await fs.lstat(path.join(home, ".hermes", "skills", "paperclip"))).isSymbolicLink()).toBe(true);
    await expect(fs.lstat(path.join(home, ".hermes", "skills", "complain"))).rejects.toThrow();
    await expect(fs.lstat(path.join(home, ".hermes", "skills", "paperclip-board"))).rejects.toThrow();
  } finally {
    if (prevManifest === undefined) delete process.env.HERMES_SKILL_QUARANTINE_MANIFEST;
    else process.env.HERMES_SKILL_QUARANTINE_MANIFEST = prevManifest;
    await fs.rm(home, { recursive: true, force: true });
  }
});
