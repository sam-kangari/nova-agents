import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { engineHome, Projects } from "../src/core/projects.ts";
import { script, temporary, workspace } from "../testing/workspace.ts";

test("keeps the newest twenty projects and marks missing folders", (t) => {
  const { root } = temporary(t);
  const data = join(root, "app data");
  const projects = new Projects(data);
  assert.deepEqual(projects.list(), []);
  const folders = Array.from({ length: 23 }, (_, i) => join(root, `p${i}`));
  for (const folder of folders) {
    mkdirSync(folder);
    projects.add(folder);
  }
  projects.add(`${folders[5]}/`);
  let list = new Projects(data).list();
  assert.equal(list.length, 20);
  assert.deepEqual(list.slice(0, 3).map((p) => p.name), ["p5", "p22", "p21"]);
  assert.equal(list.filter((p) => p.path === folders[5]).length, 1);

  rmSync(folders[22], { recursive: true });
  assert.equal(projects.list()[1].missing, true);
  assert.equal(projects.list()[0].missing, false);
  projects.remove(folders[22]);
  assert.equal(projects.list().length, 19);
  assert.deepEqual(readdirSync(data), ["projects.json"]);
});

test("a damaged list starts over", (t) => {
  const { root } = temporary(t);
  const projects = new Projects(root);
  for (const text of ["{", "null", '{"projects":5}', '{"projects":[null,{"path":1}]}']) {
    writeFileSync(join(root, "projects.json"), text);
    assert.deepEqual(projects.list(), []);
  }
  projects.add(root);
  assert.equal(JSON.parse(readFileSync(join(root, "projects.json"), "utf8")).projects[0].path, root);
});

test("tells the three project states apart without running anything", (t) => {
  const ws = workspace(t);
  const projects = new Projects(join(ws.root, "data"));
  assert.equal(projects.inspect(ws.project), "ready");
  assert.equal(engineHome(ws.project), ws.home);
  assert.equal(projects.inspect(ws.root), "notInstalled");
  assert.equal(projects.inspect(join(ws.root, "nowhere")), "notInstalled");

  rmSync(join(ws.home, "bin/team"));
  assert.equal(projects.inspect(ws.project), "oldEngine");
  script(join(ws.home, "bin/team"), ":");
  // Without --if-status, a change could overwrite one that was not seen.
  script(join(ws.home, "bin/orch"), '# command("team", command("snapshot",');
  assert.equal(projects.inspect(ws.project), "oldEngine");
  script(join(ws.home, "bin/orch"), '# command("team", command("snapshot", "--if-status"');
  assert.equal(projects.inspect(ws.project), "ready");
  const ran = join(ws.root, "ran");
  script(join(ws.home, "bin/orch"), `touch '${ran}'\n# command("team", only`);
  assert.equal(projects.inspect(ws.project), "oldEngine");
  assert.equal(existsSync(ran), false);
  assert.equal(existsSync(join(ws.home, "state")), false);
});
