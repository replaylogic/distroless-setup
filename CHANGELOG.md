# Changelog

## 0.4.1

A security maintenance release. It raises the minimum Go version for the generated static
server, keeps local `.env`, key and `.npmrc` files out of Node.js and Python runtime images
(not every kind of credential file: see the limits below), and makes
the generated build instructions refresh floating base images. Upgrading the CLI does not
change files you already generated, images you already built or anything already deployed:
see [Upgrading](#upgrading-from-040-and-earlier).

### Security

- **Go toolchain floor for the static server (Angular, React, static web).** The generated
  `server/go.mod` now says `go 1.27.4` (was `go 1.24`). The official `golang` images set
  `GOTOOLCHAIN=local`, so compiling with an older Go, typically a stale locally cached
  `golang:1-alpine` or an image pinned to an older release, now fails with
  `go.mod requires go >= 1.27.4` instead of linking a standard library with known
  vulnerabilities. Go 1.27.4 includes the fixes for:
  - [GO-2026-6809](https://pkg.go.dev/vuln/GO-2026-6809) /
    [CVE-2026-111943](https://www.cve.org/CVERecord?id=CVE-2026-111943), `crypto/x509`
    distrust of compromised intermediates (fixed in 1.27.3). The server links
    `crypto/x509` through `net/http` but serves plain HTTP and its health check only calls
    `http://127.0.0.1`, so certificate verification is not reached at runtime.
  - [GO-2026-6609](https://pkg.go.dev/vuln/GO-2026-6609) / CVE-2026-78667, CPU exhaustion
    from Range headers with many ranges in `http.ServeContent` (fixed in 1.27.2). The server
    serves every file through `ServeContent`, so this one **was reachable** in images whose
    server was compiled with Go 1.27.0 or 1.27.1.
  - [GO-2026-6859](https://pkg.go.dev/vuln/GO-2026-6859) and the other `net/http`,
    `crypto/tls` and `net/textproto` fixes in 1.27.2 to 1.27.4. Those concern HTTP/2, TLS,
    `MaxBytesReader`, multipart forms or CONNECT tunnels, none of which the server uses.
- **Intentional compatibility restriction:** older Go release branches no longer satisfy the
  minimum, even when patched within their own branch. `golang:1.26-alpine` (Go 1.26.11)
  now fails the build. Use `golang:1-alpine` (the default) or a 1.27.4+ image. A builder
  image that sets `GOTOOLCHAIN=auto` instead of `local` downloads Go 1.27.4 during the build
  rather than failing, which needs network access to the Go toolchain proxy.
- The `Go builder image` prompt states the real minimum (`Go 1.27.4+`, was `Go 1.24+`; Go 1.24
  has been end-of-life since February 2026). The default is still `golang:1-alpine`.
- **`.env` files no longer reach plain Node.js runtime images.** A plain Node image copies the
  whole app directory into the runtime stage. The recommended `.dockerignore` excludes `.env`,
  `.env.local` and `.env.*.local` at the repository root only, so other env files
  (`.env.production`, `.env.staging`) and nested ones (`config/.env.local`) were copied into the
  runtime image. They now stay available to the build and are deleted in the build stage before
  the runtime stage copies the app. The report lists every file the cleanup affects, judged
  against your existing `.dockerignore` plus the recommended entries.
  - **Limit:** this keeps the files out of the *final runtime image* only. A file copied into
    the build context is still in earlier build-stage layers, the local build cache and any
    exported build stage, and a value a build step compiles into its output stays there. For
    credentials the build itself needs, use a
    [BuildKit secret mount](https://docs.docker.com/build/building/secrets/) instead of a file
    in the build context; it keeps the value out of layers and cache, though not out of
    anything the build writes it into.
  - **Runtime values:** injecting environment variables (`docker run -e` / `--env-file`,
    Kubernetes `env`/`envFrom`) does not create a file. If the app loads the file itself
    (`node --env-file=.env.production`, `process.loadEnvFile(".env.production")`), it fails
    when the file is missing even with the variables set. Either change the app to read
    `process.env` without requiring the file, or mount the file read-only at the path it
    expects (a bind mount or a Kubernetes Secret volume).
- **Next.js:** `.env` handling is unchanged, because `next build` reads these files, and the
  report now says exactly what ships. Next.js copies root `.env`/`.env.production` files into its
  standalone output and loads them at runtime. Env files under `public/` are copied into the
  image as public assets in both standalone and `next start` mode; Next.js 15.5 refused to
  serve dot-files there in testing, but never put credentials under `public/`. `next start`
  images do not contain root env files. Values used during the build can still be embedded in
  `.next` or client JavaScript (`NEXT_PUBLIC_*`).
- **Private keys at any depth** are kept out of Node.js and Python build contexts with
  `**/*.key`. Docker anchors `.dockerignore` patterns at the context root, so `*.key` does
  not match `certs/server.key`.
- **`.npmrc` no longer reaches Node.js or Python runtime images.** `.npmrc` can hold npm
  registry tokens. Node.js images whose runtime stage copies the application directory, or a
  directory such as `public/`, could carry the project `.npmrc` (root or nested) into the
  runtime image, as could every Python image.
  - Every Node.js image (plain, Next.js standalone and `next start`) now deletes `.npmrc`
    files outside `node_modules` in the build stage, after the install and build. The root
    `.npmrc` is still copied in before the install, so private-registry authentication and
    project npm settings keep working. This step touches only `.npmrc`: Next.js `.env`
    behaviour is unchanged.
  - The Python `.dockerignore` excludes `.npmrc` at any depth (`**/.npmrc`).
  - Same limit as for `.env` files: a token in `.npmrc` stays in the build-stage layer it was
    copied into, the build cache and any exported build stage. Pass registry tokens as a
    [BuildKit secret mount](https://docs.docker.com/build/building/secrets/)
    (`RUN --mount=type=secret,id=npmrc,target=/app/.npmrc npm ci`) instead; the report
    shows how.
  - Angular, React and static web images copy only the build output, so the project `.npmrc`
    never reached them. Anything you put under `public/` is copied into the build output and
    published by design, in every stack.
- **Not covered:** other credential files in directories the runtime image copies, for
  example `*.pem` files (the Node.js `.dockerignore` excludes them at the repository root
  only; the Python one does not exclude them) or cloud credential files. Exclude them in
  your own `.dockerignore`.
- **Python `.dockerignore` matches `.env` files at any depth** (`**/.env`, `**/.env.*`,
  `!**/.env.example`). It previously excluded root-level ones only. The report lists the env
  files found: supply their values as environment variables, and mount a file read-only if
  the app opens it directly (`load_dotenv()` skips a missing file; code that requires it
  does not).
- The report and summary print `docker build --pull ...`. Without `--pull`, Docker reuses
  whatever copy of a floating tag (`golang:1-alpine`, `node:24-trixie-slim`,
  `gcr.io/distroless/...:nonroot`) is cached locally and never picks up patched images.

### Fixed

- The Python Dockerfile comment and the "Before we start" panel said the runtime has "no
  pip". The distroless image has no system package manager and no shell, but the copied
  virtualenv keeps its own `pip` (not on `PATH`). The text now says so.

### Upgrading from 0.4.0 and earlier

Upgrading the CLI does not patch Dockerfiles you already generated, images you already built
or anything already deployed. For each project:

1. **Update the generated files.** Neither a new CLI version nor `docker build --pull` changes
   the Dockerfile and `.dockerignore` already in your repository.
   - **Node.js and Python: required** to get the env-file, key and `.npmrc` protections,
     unless your own Dockerfile and `.dockerignore` already do the equivalent.
   - **Static stacks: recommended.** `--pull` alone already moves an unpinned
     `golang:1-alpine` build to Go 1.27.4; the `go.mod` floor additionally stops a stale or
     older compiler.

   Review your customisations and any earlier `.distroless-backup/` contents first. Then
   either re-run `npx distroless-setup@0.4.1` in the project, or make the equivalent changes
   by hand:
   - static stacks: set the `go` line of `server/go.mod` to `go 1.27.4`;
   - Node.js and Python: add `**/*.key` to `.dockerignore`; for Python also `**/.env`,
     `**/.env.*`, `!**/.env.example` and `**/.npmrc`;
   - every Node.js image: add, after the install and build steps,
     `RUN find . -type f -name '.npmrc' ! -path './node_modules/*' -print -delete`. Do not add
     `.npmrc` to the Node.js `.dockerignore` if the install needs it;
   - plain Node.js images also: after the build step,
     `RUN find . -type f -name '.env*' ! -name '.env.example' ! -name '.env.sample' ! -name '.env.template' ! -path './node_modules/*' -print -delete`.

   Re-running regenerates the Dockerfile, `.dockerignore` and, for static stacks,
   `server/`, and overwrites your edits. Every replaced file is copied to
   `.distroless-backup/<timestamp>/` first.
2. **Review the changes** (`git diff`, or diff against `.distroless-backup/<timestamp>/`),
   re-apply any customisations, and read the report's *Environment variables* section: if the
   app loads an env file that is no longer in the image, inject the values or mount the file
   (see the runtime note above).
3. **Build with `docker build --pull`.** `--pull` only gives you a patched compiler or base
   image if the image *reference* in your Dockerfile resolves to a patched version. The
   default `golang:1-alpine` does. A Dockerfile pinned to an older Go (for example
   `golang:1.27.1-alpine`, `golang:1.26-alpine` or an old `@sha256:` digest) stays on that
   version: change the reference to Go 1.27.4 or newer (with the `go.mod` floor in place,
   the build fails until you do).
4. **Verify the compiled server** (static stacks). The project already has a `server/`
   directory, so extract the binary to a temporary location:

   ```bash
   tmp=$(mktemp -d) && id=$(docker create <image>) \
     && docker cp "$id:/app/server" "$tmp/server-bin" && docker rm "$id" >/dev/null \
     && docker run --rm -i golang:1-alpine sh -c "cat > /tmp/s && go version /tmp/s" < "$tmp/server-bin"; rm -rf "$tmp"
   ```

   Expect `go1.27.4` or newer. With Go installed locally, `go version "$tmp/server-bin"`
   works too. The binary is streamed over stdin, so no bind mount is needed.
5. **Redeploy** the rebuilt image (Node.js and Python too: the protections only apply to
   images built after step 1).

**If an earlier image contained a key, `.env` or `.npmrc` file.** Excluding the file and
rebuilding does not revoke anything already exposed. Check old images (for example
`docker create`, then `docker cp <id>:/app/.npmrc -`), rotate any credential or key that was
baked in (revoke and reissue npm or private-registry tokens found in an `.npmrc`), and delete
the affected images and tags from your registries, build caches and CI caches.

### Tests

- Unit tests pin the `go.mod` floor, the `--pull` build command, Docker's root-anchored
  `.dockerignore` matching, and, for Node.js and Python, the exclusion of root and nested
  keys, `.env` files and `.distroless-backup/` while application files and `.env.example`
  are kept. Report tests cover nested `.env.local` files, an existing recursive
  `.dockerignore` rule, the runtime env-file guidance, and the Next.js standalone,
  `next start` and `public/` cases; they also check that Next.js Dockerfiles never get the
  env-file cleanup, that every Node.js Dockerfile removes `.npmrc` after the install (which
  still receives it), and that Python excludes `.npmrc` at any depth.
- New Docker integration tests (`test/integration/secrets.test.js`) build a plain Node.js
  image, a Next.js standalone image and a Python image with planted placeholder env, key and
  `.npmrc` files, and check the final image: none of them is present and the application
  files are. The Node.js build records a harmless `.npmrc` setting to show the file was used
  during the build; the Next.js image keeps its `.env.production` as before. Only Docker's
  "could not find the file" answer counts as absent; any other `docker cp` error fails the
  test.

## 0.4.0

A feature release: static Vite apps that don't use React now get the same hardened static
runtime as Angular and React, instead of a Node.js runtime they don't need. Node.js builds
these apps; it does not run them. Only static Vite builds are supported, not every
Vite-based framework. The React, Angular, Node.js and Python stacks behave as in 0.3.0.

### Static web (Vite) stack (`npx distroless-setup web`)

- **Fixed:** a Vite app without React (for example vanilla JS/TS) was detected as a Node.js
  service because it has a `package.json`, and got a `distroless/nodejs` image built around
  whatever `main` or `start` pointed at. The React stack only claimed apps with a React
  dependency, so nothing else recognised a static Vite build.
- New `web` stack for Vite apps without React whose production build is static files. It
  reuses the React stack's static path as is: Node build stage, the shared Go static server,
  `gcr.io/distroless/static-debian13:nonroot`, `VITE_*` build-time analysis, `build.outDir`
  / `root` / `base` from the Vite config, hardened `.dockerignore`, read-only root.
- **Node.js during the build, not at runtime.** Node.js runs `vite build` in the build
  stage only. The runtime image has no Node.js, no `node_modules` and no shell.
- **Detection needs several signals:** a `vite` dependency, a `vite.config.*` or a `vite
  build` build script (followed through one `npm run`), and `index.html` at the Vite root.
  Library builds (`build.lib`) are not claimed.
- **Apps that need Node.js at runtime stay on the `node` stack.** Server evidence keeps
  `node` first: Express/Fastify/Koa/Hono/NestJS, `build.ssr` or `vite build --ssr`, a Vite
  meta-framework such as SvelteKit or Nuxt, a `start` script that runs a file with Node, or
  a `main` file. Running `web` on such a project explains why and stops under `--yes`.
- A `start` script counts as server evidence even with flags before the entry file
  (`node --env-file=.env server.js`). `node --version` and `vite preview` do not count.
- A `package.json` `main` counts only if the file exists, so the stale `index.js` that
  `npm init` leaves behind no longer forces Node. Electron's `main` (a desktop main
  process) never counts.
- React apps built with Vite stay on the `react` stack. Angular detection and the Node
  stack's own detection are unchanged.

### Documentation

- README, CLI help and the banner list the `web` stack, with its detection rules, runtime
  table entry, validation-matrix row and limitations.
- Added beginner-friendly, step-by-step walkthrough guides for the Angular, React, Node.js
  and Python stacks (`docs/guides/angular.md`, `react.md`, `node.md`, `python.md`), each
  following a real fixture project from `npx distroless-setup <stack>` through
  build/run/verify. Linked from the root README's new "Step-by-step guides" section and
  from a `docs/guides/README.md` index.
- Added 20 real terminal screenshots (5 per stack) under `docs/assets/guides/<stack>/`,
  embedded in the matching guide, generated from the CLI's actual output — never
  hand-captured — by `docs/recordings/render-screenshots.mjs` (Node + a local headless
  Chrome/Edge, no extra install). `docs/recordings/*.tape` (VHS scripts) are also included
  as an animated-recording alternative for contributors with VHS installed.
- Added optional Buy Me a Coffee funding links (`.github/FUNDING.yml` and a small README
  section near the bottom, not in the header).

### Tests

- New `vite-static` integration fixture: TypeScript + Vite 8, no React, run through the CLI
  with no stack named. Detection must pick `web`, a real `vite build` runs inside
  `docker build`, and the container is checked for no `node`/`npx` in the runtime image,
  `--build-arg` values inlined into the bundle, SPA fallback, uid/gid, health,
  `--read-only` with no writable mounts and a clean SIGTERM exit.
- Unit and generation tests for detection between `web`, `react` and `node`, the required
  Vite signals, server evidence (including flagged start commands and missing `main`
  files), Vite config `outDir`/`root`, and refusing server evidence under `--yes`.

### Other

- CI skips the unit matrix and the Docker suite for documentation-only changes. Anything
  else, including a change to CI itself, still runs everything.

## 0.3.0

A feature release: static and client-rendered React applications, on the same hardened
static runtime the Angular stack already uses. SSR React frameworks are not supported.

### React stack (`npx distroless-setup react`)

- New `react` stack for apps whose production build is a folder with `index.html` and
  static assets. The image is a Node build stage, the Go static server, and
  `gcr.io/distroless/static-debian13:nonroot`: no Node.js, no `node_modules`, no shell,
  UID `65532` / GID `0`, read-only root, `/healthz`, graceful SIGTERM.
- **React + Vite** is the primary path. It is detected from a `vite` dependency, a
  `vite.config.*` file or a `vite build` script. `build.outDir`, `root` and `base` are read
  from the config's syntax tree without running it. If a value isn't a literal, the tool
  asks.
- **React Router framework, SPA mode:** `ssr: false` in `react-router.config.*` is served
  from `build/client`. If `ssr` is true, missing (React Router defaults to SSR) or dynamic,
  the tool explains why and aborts unless you confirm the client output is a complete
  static build.
- **Create React App:** a compatibility path for existing apps (`build/`). CRA is
  deprecated upstream and is documented as such.
- **Other React builders:** a generic path. It runs the `build` script and asks for the
  output directory, defaulting to `dist` or to the folder an existing nginx Dockerfile
  copied. It is never labelled as Vite.
- **Detection:** the stack needs React evidence. Vite alone isn't enough, and neither is a
  `react` dependency without a build and an `index.html`. Next.js stays with the Node stack
  and Angular workspaces stay with Angular. Remix and Gatsby are not claimed. React next to
  Express, Fastify, Koa, Hono or NestJS defers to Node. The Node stack's own detection is
  unchanged.
- **Client build-time variables:** the stack finds `import.meta.env.VITE_*` (dot, bracket
  and destructuring forms, plus `%VITE_*%` in `index.html`) and `process.env.REACT_APP_*`.
  The report states they are compiled into public JavaScript, so setting them on a running
  container does nothing. The Dockerfile declares an `ARG` for each one so
  `--build-arg` works. Names that look like credentials are the first action item. Vite
  built-ins (`MODE`, `BASE_URL`, `PROD`, `DEV`, `SSR`) are excluded.
- **Build context:** the `.dockerignore` uses Angular's hardening (`.env`, `.env.*`,
  `!.env.example`, `*.pem`) plus `*.key`. `.env` files the bundler would have read are
  listed in the report with the `--build-arg` alternative.
- **Base paths:** Vite `base`, CRA `homepage` and React Router `basename` are reported,
  never rewritten. The report says the ingress must strip the prefix.
- **Existing nginx setups:** `add_header` security headers are carried over, the `listen`
  / `EXPOSE` port is reused if it isn't privileged, and `try_files ... /index.html` is
  recognised. `proxy_pass` aborts under `--yes`. Other directives (auth, rewrites, TLS,
  `return`, `sub_filter`, rate limits) and `envsubst`/`sed` entrypoints are listed in the
  report. The nginx files are removed by default only when nothing like that was found.

### Shared static-SPA runtime

- The Go server, its generated config, the Dockerfile server and runtime stages, nginx
  analysis, and the header, port and server-directory questions moved from the Angular
  stack to `src/stacks/shared/static-spa/`. For the Angular fixture, every generated file
  and prompt is identical to 0.2.0 except the server's `main.go` (see below) and the
  version stamp.

### Fixed: year-long caching of unversioned assets

- The static server sent `Cache-Control: public, max-age=31536000, immutable` for every
  file with a static-asset extension, whether or not its name was content-hashed. For
  example, `favicon.ico` and `logo.svg` could be pinned in browsers for a year. Now only
  content-hashed names are immutable: Vite/Rollup/Rolldown and esbuild (Angular)
  `name-HASH.ext`, and webpack/CRA `name.HASH[.chunk].ext`. Other assets get `no-cache`
  and are revalidated. Missing assets are still a 404, never the SPA fallback. Angular
  images pick up the fix when the tool is re-run.

### Tests

- New `react-vite` integration fixture: React 19 + Vite 8 + TypeScript with
  `react-router` client routes, a real `vite build` inside `docker build`, and a lockfile.
  The container is checked for the build arg compiled into `index.html` and the bundle, a
  runtime env var having no effect, `.env.local` not reaching the build, deep routes,
  immutable hashed JS/CSS, a revalidated `favicon.svg`, a 404 for a missing hashed bundle,
  gzip, HEAD/405, security headers, uid/gid, forbidden binaries, health, `--read-only`
  and a clean SIGTERM exit.
- Go behaviour tests for the shared server (`test/static-server/`). They run in the
  integration suite with a local Go toolchain or the `golang` image, and cover the hashed
  name heuristic against Vite, Angular and CRA names, the cache policy, SPA fallback,
  404s, HEAD, 405, gzip, headers, path traversal and runtime config.
- Unit and generation tests (the real CLI with `--yes`, no Docker) for detection
  competition, React Router `ssr` parsing, Vite config parsing, client variable analysis,
  base paths, Create React App, generic builders, nginx migration and refusing Next.js.

## 0.2.0

A trust-and-reliability release. No new stacks, frameworks or capabilities: the point is
that the existing claims are now demonstrated rather than asserted.

### Container integration tests

- Added a Docker-backed integration suite (`npm run test:integration`). For each fixture it
  runs the real CLI, builds the generated Dockerfile with `docker build`, starts the image,
  and probes the running container **over a published port from outside**.
- Every covered image is checked for: a successful build; a reachable HTTP endpoint on the
  published port; the application process reporting uid `65532` / gid `0`; `sh`, `bash`,
  `npm`, `pip`, `curl` and `wget` all being unrunnable as an entrypoint; Docker reporting
  the container `healthy` via the generated `HEALTHCHECK`; and the container still working
  under `--read-only` with only the writable mounts the report documents.
- Fixtures: Angular SPA (Go static server + runtime config), Express/TypeScript on npm,
  the same service on pnpm, Next.js standalone, FastAPI + uvicorn, FastAPI + Gunicorn with
  the Uvicorn worker, Flask + Gunicorn, and Django + uv. Fixtures are driven by `--yes` and
  shaped so the detected default *is* the path under test, rather than scripting prompt
  answers.
- Django + uv proves the two build steps no other fixture reaches: a real
  `uv sync --frozen` install and `manage.py collectstatic --noinput` during `docker build`,
  then WhiteNoise serving the hashed asset that produced out of a read-only image.
- pnpm proves the alternative package-manager path: Corepack, `pnpm install
  --frozen-lockfile`, `pnpm prune --prod`, and pnpm's symlinked `node_modules` surviving
  the copy into the distroless stage.
- Angular coverage proves the differentiating behaviour end to end: SPA fallback, `/healthz`,
  immutable caching for hashed assets, 404 (not fallback) for a missing hashed asset,
  pre-compressed gzip, nginx headers carried over, and a config value changed by an
  environment variable on the *same image* with no rebuild.
- Also covered without Docker: `--dry-run` leaves every source file untouched and writes
  only the report; applying a plan backs up what it overwrites; re-running produces an
  identical Dockerfile and never reuses a previous run's backup directory.
- `npm test` still runs only the fast unit tests. CI runs the Docker suite once, on one
  Linux runner, instead of across the whole Node/OS matrix.

### Python / Uvicorn

- Gunicorn + Uvicorn now generates `-k uvicorn_worker.UvicornWorker` from the standalone
  `uvicorn-worker` package. Uvicorn deprecated the bundled `uvicorn.workers` module in 0.30
  and will remove it; generated images no longer depend on it.
- The required dependency for that server choice is now `uvicorn-worker`. A missing one is
  reported, optionally installed in the image, and always accompanied by an action item to
  pin it in your own dependency file.
- A project that already has `gunicorn` + `uvicorn-worker` but does not list `uvicorn`
  itself now defaults to the Gunicorn worker option instead of plain uvicorn.
- Source files that still reference `uvicorn.workers` are flagged in the report.

### Fixed

- **Two runs in the same second shared a backup directory**, so the second run copied over
  the first run's backups and the files as they were before *any* run were lost. Backup
  directories are now made unique (`<timestamp>`, `<timestamp>-2`, …).

### Filesystem safety

- `Plan` now refuses any write or removal that resolves outside the selected repository,
  whether through `..` in an answer or through a symlink (including a symlinked parent
  directory). Checked when the action is planned, so it fails before anything is written.
- `Plan.apply()` re-validates every path before touching the first file, and a failure
  part-way through now reports which files were already changed and where their backups
  are, instead of surfacing a bare `fs` error.

### Supply chain

- All GitHub Actions are pinned to full commit SHAs with the release tag in a trailing
  comment. Added a minimal Dependabot config for the `github-actions` ecosystem and a
  maintainer guide for updating pins by hand.
- The publish workflow moved to npm **trusted publishing** (OIDC): no `NODE_AUTH_TOKEN`,
  no long-lived npm token. It pins `npm@^11.5.1` (the minimum for trusted publishing, above
  what `actions/setup-node` ships), keeps `id-token: write`, keeps provenance, keeps the
  tag ↔ `package.json` version check, and now builds and tests before publishing.
  `RELEASING.md` documents the npm-side configuration that only the package owner can do.
- The publish workflow sets `package-manager-cache: false`, so a release resolves its
  dependencies from the registry rather than from a cache another workflow run populated.
  It also pins `actions/setup-node` to the v7 line deliberately: up to v6 the action
  exported a placeholder `NODE_AUTH_TOKEN` even with no token configured, which made npm
  skip the OIDC exchange and fail to publish (actions/setup-node#1440).
- The Angular `.dockerignore` recommendation now includes `.env`, `.env.*`,
  `!.env.example` and `*.pem`. The Angular build stage does `COPY . .`, so local secrets
  could previously reach a build-stage layer.
- `CHANGELOG.md` is included in the published package; the packed contents are otherwise
  unchanged (`dist/`, `README.md`, `LICENSE`).

### Documentation

- The headline no longer claims "a fraction of the CVEs". It describes what a distroless
  runtime actually gives you and says plainly that your own dependencies come along
  unchanged.
- Added a support and validation matrix separating what is implemented, what is unit
  tested, and what is proven by a container integration test — including why NestJS,
  Fastify, Koa and Hono are out, and spelling out that one proven Django + uv or pnpm
  fixture does not make every Django or pnpm configuration proven.
- `CONTRIBUTING.md` documents the test layout, the fixture convention and how to update
  pinned action SHAs.

### Other

- A unit test now fails if any version-bearing file drifts from `package.json`:
  `src/core/report.ts`'s `VERSION` (stamped into every generated file), both version fields
  in `package-lock.json`, and the `CHANGELOG.md` section heading.
- `package-lock.json` was still reporting `0.1.0`; regenerated with
  `npm install --package-lock-only`.

## 0.1.0

First public release.

- `angular`: Go static server on `distroless/static-debian13`; nginx header import and `proxy_pass` detection; optional runtime `config.json` with env-var overrides; generated Angular config service, provider wiring and AST-based rewriting of `environment` reads.
- `node`: Express, NestJS, Next.js (standalone or `next start`), Fastify, Koa, Hono and plain Node/TypeScript on `distroless/nodejs{22,24,26}-debian13`; npm, Yarn and pnpm.
- `python`: FastAPI, Flask, Django, Starlette and scripts on `distroless/python3-debian13`; pip, uv, Poetry and Pipenv; uvicorn, gunicorn, hypercorn, granian and waitress.
- Plan preview, diffs before code edits, backups, `--dry-run`, `--yes`, and a `DISTROLESS-MIGRATION.md` report.
