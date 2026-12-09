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

Or skip tokens entirely: **the CLI submits a PR by default** — `bb-submit.js` forks
the repo, pushes your record, and opens a PR that **auto-merges** when the
`validate-record` check passes. No repo write access, no collaborator invite, no
shared secret — GitHub itself does the merging. (`--direct` commits straight to the
repo if you have write access.)

## How it works

- **Submit** — fill the form, pick your `results.json` (from `betterbench run`; it lives
  in `~/.betterbench/runs/<timestamp>-<model>/`) and optionally your Radiance YAML. The
  page computes, client-side, the **same aggregates `betterbench report` prints**
  (per-category decode / TTFT / update percentiles, tok/update, ±IQR, CV, the weighted
  combined decode t/s, plus the full concurrency and prefill sweeps), embeds them and
  your YAML in a JSON record, and **commits it** to `data/<ts>-<user>.json` via the
  Contents API. The CLI instead opens a PR by default (`bb-submit.js`): it forks,
  pushes, and auto-merges once the `validate-record` check passes. No token at all?
  Use **Download JSON** and attach the file to a PR/issue instead.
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

# default: fork PR — auto-merges when the validate-record check passes; no repo access needed
./bb-submit.js results.json --yaml radiance.yaml

# explicit file, preview only (no token/repo needed)
./bb-submit.js ~/.betterbench/runs/20261122-091114-localcoder/results.json --dry-run

# what runs exist locally?
./bb-submit.js --list-runs
```

- **PR flow (default)**: fork → push record → open PR → arm auto-merge. Merges (squash)
  when the `validate-record` check passes. Needs only your own `gh auth` — no repo write
  access. First-timers: a maintainer approves the workflow run once.
- **`--direct`**: commit straight to the repo — needs repo write access. Maintainers only.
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

## Agent skill

[`agent-instructions.md`](agent-instructions.md) (also linked in the page header)
installs the **radiance-bench** agent skill for any harness: detect a running Radiance
server, resolve its active config + Hugging Face model page, collect the system stats
the hub records, and confirm with the user. The agent then **hands the benchmark off**
— it generates a ready-to-run script (`betterbench run` + `bb-submit.js`, all values
baked in) that the user runs in their own terminal, outside the harness — and on
return verifies the result and reports the committed URL. The agent never runs the
benchmark itself, so nothing can interfere with the run.

## Make a token

The page's **Make a token** link is pre-filled: open it, click **Generate token**, copy,
paste. That's the whole flow — classic `public_repo` scope, works whether you own the
repo or are a collaborator on it.

<https://github.com/settings/tokens/new?scopes=public_repo&description=radiance-hub+submit+token>

The token is stored only in your browser (LocalStorage; optional "remember" checkbox).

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
- **Trust model** — there is no auth. Records are trusted user input; don't treat them
  as verified. The `validate-record` check gates formatting (one `data/*.json`, schema
  v2, sane size) — not truth. Moderation = close the PR, or delete the record file.
- **Moderation** — deleting a submission = deleting its `data/*.json` file (a commit).
  Anyone can edit their own via the GitHub web UI.
- **Fidelity** — `summarize()` reproduces `betterbench report` numbers exactly:
  interpolated percentiles, sample-std CV, tok/update = Σcompletion_tokens ÷
  Σ(update_gaps+1), combined = weighted average over the weighted categories
  (code .3, reasoning .2, prose .15, json .15, file_edit .1, summarization .1).
