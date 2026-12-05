# Cogitate documentation app

The documentation is a Next.js App Router app with React components for copy
buttons and current-section navigation. It preserves the original documentation,
responsive design, and downloadable examples. Next.js pre-renders it as a static
export; no server, database, environment secrets, or external fonts are needed.

The production domain is https://cogitate.iwonderdesigns.com/.

## Run locally

From this directory:

```sh
bun install --frozen-lockfile
bun run dev
```

Open http://localhost:3000. Bun runs the Next.js CLI, so a separate local Node
installation is not needed.

## Validate and preview production output

```sh
bun run check
python3 -m http.server 8000 --bind 127.0.0.1 --directory out
```

The check runs TypeScript, a production build, and static-output tests. From the
repository root, also run:

```sh
bun src/cli.ts lint docs/public/examples/*.cog.md --strict
bun run check
```

## Vercel

- Team display name: **kshehadeh** (team slug: **iwonderdesigns**).
- Project: **cogitate-docs**.
- Git repository: **kshehadeh/cogitate**.
- Root directory: **docs**.
- Framework: **Next.js**.
- Install command: `bun install --frozen-lockfile`.
- Build command: `bun run build`.
- Output directory: leave the framework default; Next.js handles static export.
- Production branch: **main**.
- Custom domain: **cogitate.iwonderdesigns.com**.

Connect the repository when creating the project. Future pushes to `main`
produce production deployments; other branches produce previews.
The root CLI package and its dependencies remain separate from this app.

The subdomain's DNS is managed outside Vercel. Add the CNAME shown in the
project's domain settings at the authoritative DNS provider. Vercel issues
HTTPS certificates after the domain resolves correctly.

## GitHub Pages compatibility

`.github/workflows/docs.yml` builds this same app with
`NEXT_PUBLIC_BASE_PATH=/cogitate` and publishes `docs/out` to GitHub Pages.
Pages must use **GitHub Actions**, not **Deploy from a branch**.
This keeps https://kshehadeh.github.io/cogitate/ available without maintaining
a second copy of the content. Vercel builds use an empty base path.

For a fork, change the Pages base path to match its repository name.

## Maintain

- `app/page.tsx`: documentation content and all 13 header reference sections.
- `app/layout.tsx`: metadata, canonical URL, and root layout.
- `app/globals.css`: responsive and print styles.
- `components/`: small client-side enhancements with lifecycle cleanup.
- `public/examples/`: downloadable documents and their source text.
- `tests/`: checks against the production static export.

Keep the reference aligned with `../SPEC.md` and usage with `../README.md`.
The format version (`0.2`) is distinct from the CLI release (`0.3.0`).
Content, anchor navigation, and downloads remain available without JavaScript.
