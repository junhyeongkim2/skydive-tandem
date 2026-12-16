import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { codexCommand, markAsModule, stableNode } from "../src/setup.js";

const dir = () => realpathSync(mkdtempSync(join(tmpdir(), "skt-setup-")));

test("a Homebrew Cellar node is registered through its stable symlink", () => {
  const root = dir();
  const cellar = join(root, "Cellar", "node", "23.9.0", "bin");
  const bin = join(root, "bin");
  mkdirSync(cellar, { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(cellar, "node"), "");
  symlinkSync(join(cellar, "node"), join(bin, "node"));
  assert.equal(stableNode(join(cellar, "node"), `${cellar}:${bin}`), join(bin, "node"));
  // No stable link to the same binary: keep the real path rather than another node.
  assert.equal(stableNode(join(cellar, "node"), cellar), join(cellar, "node"));
});

test("a node outside Homebrew keeps its path", () => {
  const root = dir();
  writeFileSync(join(root, "node"), "");
  assert.equal(stableNode(join(root, "node"), "/usr/bin"), join(root, "node"));
});

test("Codex is found inside the ChatGPT app when it is not on PATH", () => {
  const root = dir();
  const bundled = join(root, "codex");
  writeFileSync(bundled, "#!/bin/sh\n");
  chmodSync(bundled, 0o755);
  const path = process.env.PATH;
  process.env.PATH = root + "-empty";
  try {
    assert.equal(codexCommand(bundled), bundled);
    assert.equal(codexCommand(join(root, "missing")), null);
  } finally {
    process.env.PATH = path;
  }
});

test("setup keeps a package.json that is already there", () => {
  const file = join(dir(), "package.json");
  markAsModule(file);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).type, "module");
  writeFileSync(file, '{"name":"mine","type":"module"}');
  markAsModule(file);
  assert.equal(readFileSync(file, "utf8"), '{"name":"mine","type":"module"}');
  writeFileSync(file, '{"name":"mine"}');
  markAsModule(file);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { name: "mine", type: "module" });
});
