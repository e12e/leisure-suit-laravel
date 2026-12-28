#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const FEATURES_DIR = path.join(ROOT, "tests", "features");
const DIST_ENTRY = path.join(ROOT, "dist", "js-entry.js");

const engine = await import(pathToFileURL(DIST_ENTRY).href);
const { computeBacklinks } = await import(
  pathToFileURL(path.join(ROOT, "adapters", "browser", "web", "modes", "markdown.js")).href
);

function parseFeatureFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);
  let featureName = path.basename(filePath);
  const scenarios = [];
  let current = null;
  let docMode = false;
  let docLines = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (docMode) {
      if (trimmed === '"""') {
        if (current && current.steps.length > 0) {
          current.steps[current.steps.length - 1].docString = docLines.join("\n");
        }
        docMode = false;
        docLines = [];
      } else {
        docLines.push(line.replace(/^ {6}/, ""));
      }
      continue;
    }

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    if (trimmed === '"""') {
      docMode = true;
      docLines = [];
      continue;
    }
    if (trimmed.startsWith("Feature:")) {
      featureName = trimmed.slice("Feature:".length).trim();
      continue;
    }
    if (trimmed.startsWith("Scenario:")) {
      current = {
        name: trimmed.slice("Scenario:".length).trim(),
        steps: [],
      };
      scenarios.push(current);
      continue;
    }
    const stepMatch = trimmed.match(/^(Given|When|Then|And|But)\s+(.+)$/);
    if (stepMatch && current) {
      current.steps.push({
        keyword: stepMatch[1],
        text: stepMatch[2],
        docString: null,
        line: i + 1,
      });
    }
  }
  return { featureName, scenarios };
}

function unquote(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return s;
}

function splitQuotedCommands(str) {
  const parts = [];
  const re = /"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    parts.push(m[1].replace(/\\"/g, '"'));
  }
  return parts;
}

async function runScenario(featureFile, scenario) {
  const ctx = {
    state: null,
    lastRes: null,
    lastText: "",
  };

  for (const step of scenario.steps) {
    const t = step.text;
    let m;

    if ((m = t.match(/^the world "([^"]+)" is loaded(?: at "([^"]+)")?$/)) ||
        (m = t.match(/^the "([^"]+)" world is started$/))) {
      ctx.state = engine.initWorld(m[1]);
      ctx.lastRes = { ok: true, status: 200, messages: [], scene: engine.getScene(ctx.state) };
      ctx.lastText = "";
      if (m[2]) {
        assert.equal(ctx.lastRes.scene.room.route, m[2]);
      }
    } else if (/^a compiled custom world:$/.test(t)) {
      assert.ok(step.docString, `Missing docstring for step line ${step.line}`);
      ctx.state = engine.initCustomWorld(step.docString, "custom");
      ctx.lastRes = { ok: true, status: 200, messages: [], scene: engine.getScene(ctx.state) };
      ctx.lastText = "";
    } else if ((m = t.match(/^the player is not authenticated$/))) {
      assert.equal(Boolean(engine.getScene(ctx.state)?.flags?.authenticated), false);
    } else if ((m = t.match(/^the player authenticates with "((?:[^"\\]|\\.)*)"$/)) ||
               (m = t.match(/^the player runs "((?:[^"\\]|\\.)*)"$/))) {
      const cmd = m[1].replace(/\\"/g, '"');
      ctx.lastRes = engine.runCommand(ctx.state, cmd);
      if (ctx.lastRes.state) {
        ctx.state = ctx.lastRes.state;
      }
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^the player travels to "([^"]+)"$/))) {
      ctx.lastRes = engine.runAction(ctx.state, "travel", m[1], null, {});
      if (ctx.lastRes.state) {
        ctx.state = ctx.lastRes.state;
      }
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^(?:the pioneer|the detective|the player) (?:attempts|follows|completes) (.+)$/))) {
      const cmds = splitQuotedCommands(m[1]);
      assert.ok(cmds.length > 0, `No quoted commands in: ${t}`);
      for (const cmd of cmds) {
        ctx.lastRes = engine.runCommand(ctx.state, cmd);
        if (ctx.lastRes.state) {
          ctx.state = ctx.lastRes.state;
        }
        ctx.lastText = (ctx.lastRes.messages || []).join("\n");
      }
    } else if ((m = t.match(/^talking to "([^"]+)" (?:mentions|confirms capture in) "([^"]+)"$/))) {
      ctx.lastRes = engine.runAction(ctx.state, "talk", m[1], null, {});
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
      assert.ok(
        ctx.lastText.includes(m[2]),
        `Expected talk output to include "${m[2]}", got: ${ctx.lastText}`,
      );
    } else if ((m = t.match(/^the response status is (\d+)$/))) {
      assert.equal(ctx.lastRes?.status, Number(m[1]), `Messages: ${ctx.lastText}`);
    } else if ((m = t.match(/^the current route is "([^"]+)"$/))) {
      const curRoute = engine.getScene(ctx.state)?.room?.route;
      assert.equal(curRoute, m[1]);
    } else if ((m = t.match(/^the transcript message contains "([^"]+)"$/))) {
      assert.ok(
        ctx.lastText.includes(m[1]),
        `Expected transcript to contain "${m[1]}", got: ${ctx.lastText}`,
      );
    } else if ((m = t.match(/^the transcript message does not contain "([^"]+)"$/))) {
      assert.equal(
        ctx.lastText.includes(m[1]),
        false,
        `Expected transcript NOT to contain "${m[1]}", got: ${ctx.lastText}`,
      );
    } else if ((m = t.match(/^the structured scene includes relation "([^"]+)"$/))) {
      const scene = engine.getScene(ctx.state);
      const pairs = scene?.relations?.[m[1]];
      assert.ok(Array.isArray(pairs) && pairs.length > 0, `Expected non-empty relation "${m[1]}"`);
    } else if ((m = t.match(/^the author creates a WikiPage titled "([^"]+)" with slug "([^"]+)" and body "((?:[^"\\]|\\.)*)"$/))) {
      ctx.lastRes = engine.runAction(ctx.state, "create", "wikipage", null, {
        title: m[1],
        slug: m[2],
        body: m[3].replace(/\\"/g, '"'),
        published: true,
      });
      if (ctx.lastRes.state) ctx.state = ctx.lastRes.state;
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^the author creates a WikiPage with duplicate slug "([^"]+)"$/))) {
      ctx.lastRes = engine.runAction(ctx.state, "create", "wikipage", null, {
        title: "Duplicate Guide",
        slug: m[1],
        body: "Duplicate test body.",
        published: true,
      });
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^the guest attempts to update "([^"]+)" with body "([^"]+)"$/))) {
      ctx.lastRes = engine.runAction(ctx.state, "update", m[1], null, { body: m[2] });
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^the author updates "([^"]+)" with body "([^"]+)"$/))) {
      ctx.lastRes = engine.runAction(ctx.state, "update", m[1], null, { body: m[2] });
      if (ctx.lastRes.state) ctx.state = ctx.lastRes.state;
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^the error message mentions "([^"]+)"$/)) ||
               (m = t.match(/^the last message contains "([^"]+)"$/))) {
      assert.ok(
        ctx.lastText.toLowerCase().includes(m[1].toLowerCase()),
        `Expected error message to mention "${m[1]}", got: ${ctx.lastText}`,
      );
    } else if ((m = t.match(/^content items include "([^"]+)" and "([^"]+)"$/))) {
      const contentNames = (engine.getScene(ctx.state)?.allThings || [])
        .filter((item) => item.isContent === true)
        .map((item) => item.name);
      assert.ok(contentNames.includes(m[1]), `Missing content item ${m[1]}`);
      assert.ok(contentNames.includes(m[2]), `Missing content item ${m[2]}`);
    } else if ((m = t.match(/^stage fixtures exclude "([^"]+)" and "([^"]+)" and "([^"]+)" from content items$/))) {
      const contentNames = (engine.getScene(ctx.state)?.allThings || [])
        .filter((item) => item.isContent === true)
        .map((item) => item.name);
      for (const fixtureName of [m[1], m[2], m[3]]) {
        assert.equal(contentNames.includes(fixtureName), false, `Fixture ${fixtureName} leaked into content`);
      }
    } else if ((m = t.match(/^I run command "((?:[^"\\]|\\.)*)"$/))) {
      const cmd = m[1].replace(/\\"/g, '"');
      ctx.lastRes = engine.runCommand(ctx.state, cmd);
      if (ctx.lastRes.state) ctx.state = ctx.lastRes.state;
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^the player creates a Supply item "([^"]+)"$/))) {
      ctx.lastRes = engine.runAction(ctx.state, "create", "supply", null, {
        item: m[1],
        category: "Food",
        quantity: 50,
        cost: 12,
      });
      if (ctx.lastRes.state) ctx.state = ctx.lastRes.state;
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^I update "([^"]+)" with slug "([^"]+)" and body "((?:[^"\\]|\\.)*)"$/))) {
      ctx.lastRes = engine.runAction(ctx.state, "update", m[1], null, {
        slug: m[2],
        body: m[3].replace(/\\n/g, "\n").replace(/\\"/g, '"'),
      });
      if (ctx.lastRes.state) ctx.state = ctx.lastRes.state;
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^I update "([^"]+)" with body "((?:[^"\\]|\\.)*)"$/))) {
      ctx.lastRes = engine.runAction(ctx.state, "update", m[1], null, {
        body: m[2].replace(/\\n/g, "\n").replace(/\\"/g, '"'),
      });
      if (ctx.lastRes.state) ctx.state = ctx.lastRes.state;
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^I create a "([^"]+)" named "([^"]+)" with slug "([^"]+)" and body "((?:[^"\\]|\\.)*)"$/))) {
      ctx.lastRes = engine.runAction(ctx.state, "create", m[1], null, {
        name: m[2],
        title: m[2],
        slug: m[3],
        body: m[4].replace(/\\n/g, "\n").replace(/\\"/g, '"'),
        published: true,
      });
      if (ctx.lastRes.state) ctx.state = ctx.lastRes.state;
      ctx.lastText = (ctx.lastRes.messages || []).join("\n");
    } else if ((m = t.match(/^the last response status is (\d+)$/))) {
      assert.equal(ctx.lastRes?.status, Number(m[1]), `Messages: ${ctx.lastText}`);
    } else if ((m = t.match(/^"([^"]+)" has (\d+) recorded revision$/))) {
      const revs = engine.getScene(ctx.state)?.revisions?.[m[1]] || [];
      assert.equal(revs.length, Number(m[2]));
    } else if ((m = t.match(/^backlinks to "([^"]+)" include "([^"]+)"$/))) {
      const bl = computeBacklinks(engine.getScene(ctx.state)?.allThings || []);
      const hits = bl.get(m[1]) || [];
      assert.ok(hits.some((h) => h.id === m[2]), `Expected backlink from ${m[2]} to ${m[1]}`);
    } else {
      throw new Error(`Unhandled Gherkin step (${path.basename(featureFile)}:${step.line}): ${t}`);
    }
  }
}

const requested = process.argv.slice(2);
const files =
  requested.length > 0
    ? requested.map((f) => path.resolve(ROOT, f))
    : fs
        .readdirSync(FEATURES_DIR)
        .filter((f) => f.endsWith(".feature"))
        .sort()
        .map((f) => path.join(FEATURES_DIR, f));

let passed = 0;
for (const file of files) {
  const { featureName, scenarios } = parseFeatureFile(file);
  for (const sc of scenarios) {
    await runScenario(file, sc);
    passed += 1;
    console.log(`[ok] ${featureName} :: ${sc.name}`);
  }
}

console.log(`gherkin: ${passed} scenario(s) passed`);
