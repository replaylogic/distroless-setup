/* Docker-backed checks that local secrets never reach a runtime image.
 *
 * The Node (plain) and Python stacks copy the application directory into the runtime image,
 * so .dockerignore and the build stage are all that keep env files and keys out. Each test
 * plants synthetic placeholders (no real credentials or keys), builds the generated
 * Dockerfile, and inspects the FINAL image: a path is present only if `docker cp` can read
 * it from a created (never started) container.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const H = require("./helpers");

const available = H.dockerAvailable();
const skip = available ? false : "no Linux Docker daemon reachable";

const DUMMY_KEY = "DUMMY TEST KEY, NOT A SECRET\n";
const DUMMY_ENV = "DUMMY_SECRET=not-a-secret\n";
const PLANTED = {
  ".env": DUMMY_ENV, ".env.local": DUMMY_ENV, ".env.production": DUMMY_ENV, ".env.staging": DUMMY_ENV,
  ".env.production.local": DUMMY_ENV, "config/.env.production": DUMMY_ENV,
  "server.key": DUMMY_KEY, "certs/nested.key": DUMMY_KEY,
  ".distroless-backup/20260101-000000/Dockerfile": "# placeholder backup\n",
};

function plant(dir, files) {
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
}

/**
 * Which of `paths` (relative to /app) exist in the image, read without starting it. Only
 * Docker's "could not find the file" answer counts as absent; any other `docker cp` failure
 * (daemon, container, permissions) fails the test instead of passing as "excluded".
 */
function presentInImage(tag, paths) {
  const id = H.dockerMust("docker create", "create", tag).trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "dls-cp-"));
  try {
    return paths.filter((p, i) => {
      const r = H.docker("cp", `${id}:/app/${p}`, path.join(out, String(i)));
      if (r.status === 0) return true;
      assert.match(`${r.stdout}\n${r.stderr}`, /Could not find the file|No such container:path/i,
        `docker cp ${p} failed for a reason other than a missing file (exit ${r.status}):\n${r.stdout}\n${r.stderr}`);
      return false;
    });
  } finally {
    H.docker("rm", "-f", id);
    H.cleanupDir(out);
  }
}

const SECRETS = Object.keys(PLANTED);

test("node (plain, whole app copied): env files and keys are not in the runtime image", { skip, timeout: 1800000 }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dls-it-secrets-node-"));
  const tag = "distroless-setup-it/secrets-node:test";
  t.after(() => { H.removeImage(tag); H.cleanupDir(dir); });

  plant(dir, {
    "package.json": JSON.stringify({ name: "secrets-node", version: "1.0.0", main: "server.js", scripts: { start: "node server.js" } }),
    "package-lock.json": JSON.stringify({ name: "secrets-node", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "secrets-node", version: "1.0.0" } } }),
    "server.js": "require('http').createServer((q, s) => s.end('ok')).listen(process.env.PORT || 3000);\n",
    "lib/util.js": "module.exports = 1;\n", "config/app.json": "{}\n", ".env.example": "DUMMY_SECRET=\n",
    ...PLANTED,
  });
  H.runCli("node", dir);
  assert.match(H.readGenerated(dir, "Dockerfile"), /^COPY --from=build --chown=65532:0 \/app \/app$/m, "this test needs the whole-app layout");
  H.buildImage(dir, tag);

  assert.deepEqual(presentInImage(tag, SECRETS), [], "secrets reached the runtime image");
  assert.deepEqual(presentInImage(tag, ["server.js", "lib/util.js", "config/app.json", "package.json", ".env.example"]),
    ["server.js", "lib/util.js", "config/app.json", "package.json", ".env.example"], "application files must stay");
});

test("python: env files and keys at any depth are not in the runtime image", { skip, timeout: 1800000 }, (t) => {
  const dir = H.copyFixture("python-fastapi-uvicorn");
  const tag = "distroless-setup-it/secrets-python:test";
  t.after(() => { H.removeImage(tag); H.cleanupDir(dir); });

  plant(dir, { ".env.example": "DUMMY_SECRET=\n", "config/settings.json": "{}\n", ...PLANTED });
  H.runCli("python", dir);
  H.buildImage(dir, tag);

  assert.deepEqual(presentInImage(tag, SECRETS), [], "secrets reached the runtime image");
  assert.deepEqual(presentInImage(tag, ["main.py", "config/settings.json", ".env.example"]),
    ["main.py", "config/settings.json", ".env.example"], "application files must stay");
});
