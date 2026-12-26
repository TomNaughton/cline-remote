# Step 01 — Monorepo scaffold

Maps to master plan §5 step 1 · Depends on: nothing · Unblocks: every later step.

## Goal

Create the npm-workspaces monorepo skeleton, shared TypeScript/Vitest/Biome configuration, ignore files and placeholder packages so that `npm install`, `npm run typecheck`, `npm test` and `npm run lint` succeed on empty-but-typed packages.

## Prerequisites

- Node ≥ 22 (local: v24.12.0), npm ≥ 10 (local: 11.6.2). No Bun, no pnpm.
- Working directory `C:\Users\tomna\Documents\Projects\Cline-Remote` (currently only `implementation_plan.md` and `plans/`).

## Commands

```powershell
git init -b main
# create files below, then:
npm install
npm run typecheck
npm run lint
npm test
git add -A ; git commit -m "chore: scaffold cline-remote monorepo"
```

## Files to create

### Root

| File | Purpose |
|---|---|
| `package.json` | private root, `type: module`, `workspaces: ["packages/*","apps/*"]`, `engines.node >= 22`, scripts below |
| `tsconfig.base.json` | strict compiler options shared by all packages |
| `vitest.config.ts` | single root Vitest project for all `*.test.ts` under `packages/`, `apps/server/`, `apps/web/`, `scripts/`; alias `@cline-remote/protocol` → `packages/protocol/src/index.ts` |
| `biome.json` | Biome 2 lint/format (tabs, double quotes, `noExplicitAny: error` — same style as Cline) |
| `.gitignore` | `node_modules/`, `dist/`, `data/`, `.env`, `*.tsbuildinfo`, `coverage/` |
| `.dockerignore` | `node_modules`, `**/dist`, `.git`, `data`, `plans`, `*.md` except `README.md` |
| `.env.example` | documented env vars (mirrors the config table in step 03) |

**`package.json` scripts** (exact):

```json
{
  "scripts": {
    "build": "npm run build -w @cline-remote/protocol && npm run build -w @cline-remote/server && npm run build -w cline-remote-agent && npm run build -w @cline-remote/web",
    "build:protocol": "npm run build -w @cline-remote/protocol",
    "typecheck": "npm run typecheck --workspaces --if-present",
    "test": "vitest run --passWithNoTests",
    "test:watch": "vitest",
    "lint": "biome check .",
    "format": "biome format --write .",
    "dev:server": "npm run build:protocol && tsx watch apps/server/src/index.ts",
    "dev:web": "npm run dev -w @cline-remote/web",
    "dev:agent": "npm run build:protocol && tsx scripts/fake-agent.ts",
    "agent": "node packages/agent/dist/cli.js",
    "smoke": "npm run build:protocol && tsx scripts/smoke.ts"
  }
}
```

**Resolution rule (applies to all later steps):** packages import each other by package name (`@cline-remote/protocol`, `cline-remote-agent`). `protocol`'s `exports` point at `dist/`, so typecheck/test/dev scripts build it first (hence `build:protocol` in `dev:*`/`smoke`); Vitest resolves `@cline-remote/protocol` straight to `src` via the alias so unit tests never need a build. `apps/web` gets the types via a path alias in its own `tsconfig.json` and Vite `resolve.alias`.

**`tsconfig.base.json`** (key options):

```jsonc
{
  "compilerOptions": {
    "target": "ES2023", "lib": ["ES2023"],
    "module": "NodeNext", "moduleResolution": "NodeNext",
    "strict": true, "noUncheckedIndexedAccess": true,
    "declaration": true, "declarationMap": true, "sourceMap": true,
    "esModuleInterop": true, "skipLibCheck": true, "forceConsistentCasingInFileNames": true,
    "isolatedModules": true, "verbatimModuleSyntax": true,
    "paths": { "@cline-remote/protocol": ["./packages/protocol/src/index.ts"] }
  }
}
```

**`vitest.config.ts`** (key options):

```ts
export default defineConfig({
  resolve: { alias: { "@cline-remote/protocol": fileURLToPath(new URL("./packages/protocol/src/index.ts", import.meta.url)) } },
  test: {
    environment: "node",
    include: ["packages/*/src/**/*.test.ts", "apps/server/{src,test}/**/*.test.ts", "apps/web/src/**/*.test.ts", "scripts/**/*.test.ts"],
    testTimeout: 15_000,
  },
});
```

### Package skeletons

| Path | Name | Notes |
|---|---|---|
| `packages/protocol/package.json` | `@cline-remote/protocol` | `type: module`, `exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } }`, scripts `build` / `typecheck` / `test`; dep `zod ^4` |
| `packages/agent/package.json` | `cline-remote-agent` | `bin: { "cline-remote-agent": "dist/cli.js" }`, `engines.node >= 22`, `files: ["dist"]`, deps `@cline/core ^0.2.3`, `ws ^8`, `zod ^4`, `@cline-remote/protocol *` |
| `apps/server/package.json` | `@cline-remote/server` | deps `fastify ^5`, `@fastify/websocket ^11`, `@fastify/static ^8`, `@fastify/cookie ^11`, `ws ^8`, `@cline-remote/protocol *`; scripts `build`, `typecheck`, `start: node dist/index.js` |
| `apps/web/package.json` | `@cline-remote/web` | `private`; scripts `dev: vite`, `build: vite build`, `typecheck: tsc --noEmit` (React/Vite deps added in step 08) |

Each TS package gets a `tsconfig.json` extending `../../tsconfig.base.json` with `rootDir: src`, `outDir: dist`. Stub sources so typecheck passes:

- `packages/protocol/src/index.ts` → `export const PROTOCOL_VERSION = "1";`
- `apps/server/src/index.ts` → `export {};` (replaced in step 03)
- `packages/agent/src/cli.ts` → `#!/usr/bin/env node` + `export {};` (replaced in step 07)
- `apps/web/index.html` + `src/main.tsx` placeholder (replaced in step 08)
- `scripts/.gitkeep` (real scripts arrive in steps 04/05)

## Verification / definition of done

- `npm install` succeeds; `node_modules/@cline-remote/protocol` is a workspace symlink.
- `npm run typecheck` exits 0 for all four workspaces.
- `npm run lint` exits 0.
- `npm test` runs Vitest, finds no tests, exits 0 (`--passWithNoTests`).
- `npm run build:protocol` produces `packages/protocol/dist/index.js` + `index.d.ts`.
- `git log --oneline` shows the scaffold commit.

## Edge cases / notes

- Windows/OneDrive path: no symlink or admin issues expected with npm workspaces; avoid pnpm-only features.
- `verbatimModuleSyntax` requires `import type` for type-only imports in all later code.
- `node:sqlite` emits an ExperimentalWarning; add `NODE_OPTIONS=--disable-warning=ExperimentalWarning` to dev scripts that touch the DB (step 03 onward) and to the Docker image (step 10).

