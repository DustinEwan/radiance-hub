# radiance-bench-site

A single static `index.html` (no build, no backend) for sharing **Radiance configs +
BetterBench results** so others can find and compare them. Hosted on GitHub Pages.

The "database" is a **Git repo**: every submission is one JSON file committed under
`data/`. The page reads them back through the public GitHub API and renders a
sortable, filterable table.

## Why a personal access token (and not OAuth login)

A static page **cannot** do GitHub OAuth or the device flow. GitHub's token-minting
endpoints (`github.com/login/oauth/access_token`, `github.com/login/device/code`)
send **no CORS headers**, so browser JavaScript is blocked from calling them — there
is no way for a Pages-only site to obtain a token for you.

So instead: **you paste your own token once**, and the page commits *as you* directly
to `api.github.com` (which *does* allow browser CORS with a Bearer token). The token
is trusted-user material, kept in your browser, and only ever sent to `api.github.com`.

- By default the token lives in **`sessionStorage`** (gone when the tab closes).
- Tick **"remember on this device"** to keep it in **`localStorage`** instead.
- Your GitHub username is cached for convenience; the token never is.

If you'd rather not hand out tokens at all, the alternative is a tiny **Cloudflare
Worker relay** that holds the commit logic server-side and lets the page post without a
PAT. Not built here — say the word and it's a 40-line worker.

## How it works

- **Submit** — fill the form, pick your `results.json` (from `betterbench run`; it lives
  in `~/.betterbench/runs/<timestamp>-<model>/`) and optionally your Radiance YAML. The
  page computes, client-side, the **same aggregates `betterbench report` prints**
  (per-category decode / TTFT / update percentiles, tok/update, ±IQR, CV, the weighted
  combined decode t/s, plus the full concurrency and prefill sweeps), embeds them and
  your YAML in a JSON record, and **commits it** to `data/<ts>-<user>.json` via the
  Contents API. No token? Use **Download JSON** and attach the file to a PR/issue instead.
- **Browse** — the page lists `data/*.json` through `git/trees?recursive=1`, fetches each
  record (cached in the browser), and renders a **sortable table**. Filter by model,
  quant, Radiance version, cards (TP), system RAM, GPU, free text, and min decode/prefill
  t/s. Click a row for the full breakdown + YAML; tick **cmp** on 2–3 rows to compare
  side by side.

## Setup (once)

1. Create a GitHub repo (e.g. `radiance-bench`), make it **public** (or public-read),
   and push this directory.
2. Edit `CFG.repo` at the top of the `<script>` in `index.html` to `owner/name`
   — or test any time with `?repo=owner/name` (and `?branch=…`) in the URL.
3. Repo **Settings → Pages → Deploy from a branch → `main` / `(root)`**.
4. Open `https://owner.github.io/radiance-bench/`.

The first submission creates `data/` automatically. You can pre-create it with a
`.gitkeep` if you like.

## CLI submission

`bb-submit.js` does the same job as the site from a terminal — gather a BetterBench run
plus (optionally) a Radiance YAML and commit the record into the data repo.
Zero dependencies, node ≥ 18.

```sh
# latest run + config → commit to owner/repo
RBB_REPO=owner/name ./bb-submit.js --yaml ~/radiance-flashnext/radiance.yaml --version 0.4.2

# explicit file, preview only (no token/repo needed)
./bb-submit.js ~/.betterbench/runs/20261122-091114-localcoder/results.json --dry-run

# what runs exist locally?
./bb-submit.js --list-runs
```

- **Token** resolution order: `--token` → `GITHUB_TOKEN`/`GH_TOKEN` →
  `~/.config/radiance-bench/token` (saved with `--remember`, mode 0600) →
  `gh auth token` → interactive prompt.
- **Identity**: resolved from the token via `/user`; override with `--user`.
- **Fields**: `--model --quant --version --cards --ram --gpu --notes`; model/quant/cards
  autofill from `--yaml`. The raw `rocm_smi` product string is ugly — `--gpu "2× R9700"`
  keeps the leaderboard tidy.
- **`--dry-run`** writes the record JSON (`--out`, default `record.json`) without needing
  a token or repo.
- Metric logic is a verbatim copy of `index.html` — CLI and site records are
  byte-identical for identical input. If you change `summarize`/`extractConfig` there,
  mirror it here.

## Make a token

The page's **How to make one** link opens GitHub's token form **pre-filled** for this
repo — GitHub supports URL-parameter templates for both token types, and the page builds
the URL from `CFG.repo`:

- **Fine-grained** — for a repo you or your org own: token name, description, resource
  owner (`target_name`), 90-day expiry and **Contents: write** are preset. You only pick
  *Only select repositories* → the data repo, then **Generate token**. (Repo selection
  itself has no URL parameter — that one click is manual.)
- **Classic** — for a repo owned by someone else (you're a collaborator): **`public_repo`**
  is pre-checked. Use `repo` instead if the data repo is private.

Manual equivalents:
<https://github.com/settings/personal-access-tokens/new?contents=write&expires_in=90> ·
<https://github.com/settings/tokens/new?scopes=public_repo>

Paste the token into the page's token box. It is stored only in your browser (see above).

## Record schema (`v: 2`)

Each `data/*.json` record:

```jsonc
{
  "v": 2,
  "user": "octocat", "model": "…", "quant": "IQ4R-V4", "radVersion": "0.3.1",
  "cards": 2, "ramGiB": 128, "gpu": "…", "gpuVendor": "AMD", "host": "…",
  "notes": "…", "bb": "0.4.2", "ts": "2026-…",
  "cfg": { "placement": "all_vram", "kvDtype": "i8", "maxModelLen": 200000,
           "maxNumSeqs": 8, "tpWire": "wht6", "hostPoolMiB": …, "ngramPlacement": "ram",
           "hostMib": 40960 },
  "cats": { "<category>": { "n", "ttft50", "ttft99", "upd50", "upd99", "tokupd",
                            "dec50", "decIQR", "decCV" } },
  "combined": { "dec50", "ttft50", "upd99", "tokupd", "pp50", "ppDepth" },
  "conc":  [ { "level", "ok", "req", "agg", "ttft50", "ttft99", "dec" } ],
  "pre":   [ { "depth", "pp1", "pp50", "pp99", "ttft50", "promptMed", "n" } ],
  "yaml": "… radiance YAML text …"
}
```

`combined.pp50` is the median prefill t/s at the **smallest tested depth**
(`combined.ppDepth`); the full per-depth sweep is in `pre`. Bump `v` if you change the
shape.

## Notes / limits

- **Rate limits** — with a token you get 5000 req/h (plenty). Without one, listing still
  works for a *public* repo via `raw.githubusercontent.com` (60 req/h per IP); the page
  caches records in the browser.
- **Trust model** — there is no auth. Anyone with the repo's write access (or a valid
  token) can commit. Records are trusted user input; don't treat them as verified.
- **Moderation** — deleting a submission = deleting its `data/*.json` file (a commit).
  Anyone can edit their own via the GitHub web UI.
- **Fidelity** — `summarize()` reproduces `betterbench report` numbers exactly:
  interpolated percentiles, sample-std CV, tok/update = Σcompletion_tokens ÷
  Σ(update_gaps+1), combined = weighted average over the weighted categories
  (code .3, reasoning .2, prose .15, json .15, file_edit .1, summarization .1).
