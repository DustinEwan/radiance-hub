# radiance-hub submission relay

Cloudflare Worker that lets anyone submit a benchmark record **without GitHub
access** — no PAT, no collaborator invite, no repo access. The worker holds one
narrow token and commits to `data/` on the submitter's behalf.

## Why

The hub is a static site whose database is `data/*.json` in a GitHub repo.
Direct submission (`bb-submit.js` without `--via`, or the site's token flow)
needs repo **write** access — i.e. a collaborator invite per person, and that
access is repo-wide. The relay flips the model: one community-held token in the
worker, zero access for submitters.

## Deploy

From this directory (needs a Cloudflare account; free tier is plenty):

```sh
npx wrangler login          # or set CLOUDFLARE_API_TOKEN
npx wrangler deploy
npx wrangler secret put GITHUB_TOKEN
```

`wrangler deploy` prints the worker URL, e.g.
`https://radiance-hub-relay.<your-subdomain>.workers.dev`.

## The token (keep it narrow)

Create a **fine-grained PAT** scoped as small as possible:

- https://github.com/settings/personal-access-tokens/new
- **Resource owner**: the account that will own the commits (yours, or a
  dedicated bot account if you want commit attribution off your personal name —
  for a repo you don't own, GitHub asks you to approve the bot's access once)
- **Repository access**: *Only select repositories* → `radiance-hub`
- **Permissions**: Contents → **Read and write** (nothing else)
- Expiry: as short as you're comfortable re-creating it

Paste it as the `GITHUB_TOKEN` secret. Blast radius if leaked: one repo's
`data/` + site files, one click to revoke. Submitter attribution lives in the
record's `user` field; the commit identity is cosmetic.

Upgrade path if you outgrow a static PAT: a GitHub App (installation tokens,
~1 h expiry, no long-lived secret) behind the same endpoint.

## Use

**CLI** (no token needed):

```sh
node bb-submit.js results.json --yaml radiance.yaml \
  --via https://radiance-hub-relay.<subdomain>.workers.dev \
  --user <your-github-login> --ram 128 --version 2.6.0 --gpu "…" --cards 2 \
  --notes "hf: <url>"
```

Or set `RBB_WORKER_URL` once and drop `--via`.

**Site**: open the hub with `?worker=<url>` (or paste the relay URL into the
Relay field) — the Submit button then posts through the relay; the GitHub token
field becomes optional.

**Raw**: `POST <worker-url>/submit` with the record JSON (schema v2 — same
shape the site/CLI produce). Returns `{ ok, url, file }`.

## Limits & knobs (`wrangler.toml` `[vars]`)

| var | default | what |
|---|---|---|
| `REPO` | `DustinEwan/radiance-hub` | target repo |
| `BRANCH` | `main` | target branch |
| `DATA_DIR` | `data` | record directory |
| `MAX_BYTES` | `2000000` | record size cap (413) |
| `RATE_PER_HOUR` | `10` | per-IP, best-effort per isolate (429) |

Rate limiting is a spam deterrent, not a guarantee (in-memory, per isolate).
For hard limits, add a Cloudflare rate-limiting rule in front. Record *content*
is trusted user input, same as direct commits — moderation is deleting the
`data/*.json` file.