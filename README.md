# radiance-bench-site

Static site (one `index.html`, no build) for sharing Radiance configs + BetterBench
results. Hosted on GitHub Pages; the "database" is this repo's **GitHub issues** —
one issue per submission, trusted users, no auth, no tokens, no backend.

How it works:

- **Submit** — fill the form, pick `results.json` (from `betterbench run`; it lives in
  `~/.betterbench/runs/<timestamp>-<model>/`). The page computes the same summary
  aggregates as `betterbench report` (per-category decode/TTFT/update percentiles,
  combined weighted decode t/s, concurrency + prefill tables) client-side, embeds them
  plus your Radiance YAML in a JSON block, and opens a pre-filled GitHub issue. You
  review and post it. Username is remembered in LocalStorage.
- **Browse** — the page reads issues via the public GitHub API (no key needed for a
  public repo; 60 req/h per IP, cached 5 min in the browser). Sortable table, click a
  row for the full breakdown + YAML, checkbox up to 3 rows to compare side by side.
- The full 700 KB `results.json` doesn't fit in an issue body (64 KB limit), so issues
  store the summary. Want the raw file too? Drag-drop it onto the issue you just
  opened as an attachment.

## Setup (once)

1. Create a GitHub repo (e.g. `radiance-bench`), push this directory.
2. Edit `CFG.repo` at the top of the `<script>` in `index.html` to `owner/name`
   (or test any time with `?repo=owner/name` in the URL).
3. Create a label named `bb-result` in the repo (any color). Submissions get tagged
   with it; the list view filters on it.
4. Repo **Settings → Pages → Deploy from a branch → main / (root)**.
5. Open `https://owner.github.io/radiance-bench/`.

## Notes / limits

- Unauthenticated GitHub API: 60 requests/hour per IP. Fine for casual use; the page
  caches results 5 minutes. If you ever hit the wall, add a read-only classic token
  (no scopes) and pass `?token=*** — or move to a real backend.
- Deleting/closing issues = moderation. Anyone can edit their own issue via GitHub.
- Record schema is `v: 1` inside the issue's ```json fence — bump `v` if you change it.