# Documentation site

This directory is a standalone static site. It uses plain HTML, CSS, and
optional JavaScript, with no build step, runtime dependencies, or external
fonts. All local URLs are relative so it works at a GitHub Pages project path
such as `/cogitate/`, as well as at a domain root. `.nojekyll` disables Jekyll
processing.

## Preview locally

From the repository root:

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory docs
```

Open http://127.0.0.1:8000. Stop the server with Ctrl-C.

## Deploy with GitHub Pages

1. Commit and push the `docs` directory to `main`.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**.
4. Select branch **main**, folder **/docs**, and click **Save**.
5. Wait for the Pages deployment to complete. GitHub shows the published URL
   in the Pages settings.

The site URL for this repository is https://kshehadeh.github.io/cogitate/.
Pages serves `main` → `/docs`; future pushes to `main` update the site
automatically. For a fork or a new repository, enable Pages using the steps
above before expecting a published site.

## Maintain

- `index.html`: introduction, quick start, and a reference for every header.
- `style.css`: responsive layout and print styling.
- `script.js`: optional current-section highlighting and copy buttons.
- `examples/`: downloadable documents; the informational document uses its
  neighboring source file for anchor checks.

Keep the reference aligned with `../SPEC.md` and usage with `../README.md`.
The format version (`0.2`) is distinct from the CLI release (`0.3.0`).
All content, links, and downloads remain available without JavaScript.

Check the downloadable examples from the repository root:

```sh
bun src/cli.ts lint docs/examples/*.cog.md --strict
bun run check
```
