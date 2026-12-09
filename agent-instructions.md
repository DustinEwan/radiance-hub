# radiance-hub agent skill

Install + use instructions for the **radiance-bench** agent skill: detect a running
Radiance server, resolve its active YAML config and the model's Hugging Face page,
collect the leaderboard's system stats, confirm with the user, then **hand the
BetterBench benchmark off to the user** — it runs in the user's own terminal, outside
the agent harness, so the agent is never in the loop during the run. When the user
returns, the agent verifies the result and commits it to the
[radiance-hub](https://github.com/DustinEwan/radiance-hub) leaderboard.

**To install:** hand this file to your coding agent, or tell it:

> Read https://dustinewan.github.io/radiance-hub/agent-instructions.md and install the
> skill it contains into your skills directory.

Or install manually — copy the SKILL.md below into your harness's skill location:

| Harness | Where |
|---|---|
| Claude Code | `.claude/skills/radiance-bench/SKILL.md` (project) or `~/.claude/skills/radiance-bench/SKILL.md` |
| pi | `~/.pi/agent/skills/radiance-bench/SKILL.md` (see pi docs for discovery paths) |
| Cursor / Codex / other | wherever your harness loads agent skills from |
| no skill system | append the skill to your agent's rules file (`AGENTS.md` / `CLAUDE.md`) |

## Prerequisites (on the benchmark machine)

- A running Radiance server (docker container or bare process)
- `betterbench` on `PATH`
- **`gh` CLI, authenticated (`gh auth status`)** — `bb-submit.js --pr` takes the token
  from `gh auth token` automatically. With `--pr` the submitter needs NO repo write
  access: bb-submit forks, pushes the record, and opens a PR that auto-merges when the
  `validate-record` check passes. (Direct commits still work with repo write access.)
- node ≥ 18
- The radiance-hub repo cloned somewhere (it contains `bb-submit.js`):
  `git clone https://github.com/DustinEwan/radiance-hub`
- A terminal the user can run commands in — the benchmark itself is run there, outside
  the agent harness

---

## The skill (SKILL.md)

````markdown
---
name: radiance-bench
description: Benchmark a running Radiance server with BetterBench and submit the result to the radiance-hub leaderboard. Use when asked to benchmark radiance, run betterbench, or submit/upload a Radiance config plus benchmark result. Detects the running server and its active YAML, resolves the model's Hugging Face page, collects leaderboard system stats, confirms with the user, then generates a ready-to-run benchmark script the user runs outside the harness; on return it verifies the result and submits it to radiance-hub.
---

# Radiance Bench Submit

End-to-end flow: detect Radiance → confirm config + HF model page → collect stats →
user approval → **hand off the benchmark** (the user runs it) → verify + commit to
`DustinEwan/radiance-hub`.

**Never run the benchmark yourself.** The agent generates a ready-to-run script, the
user runs it in their own terminal, and the agent verifies + submits afterwards.
Running the benchmark inside the harness risks harness activity mid-run that
contaminates the numbers, and most harnesses cannot stay truly idle while a long
command runs. The handoff makes interference impossible: during the benchmark the
agent is running nothing at all.

## 1 · Find the running server and its active config

- `docker ps` for containers named `radiance*`, or processes matching
  `radiance --config <path>`.
- The `--config` path from the command line is container-side (e.g.
  `/etc/radiance/radiance.yaml`). Find the host-side file with
  `docker inspect <container>` → `Mounts` → the bind-mount `Source` for that path.
- No server running: scan candidates (`~/radiance-*/radiance.yaml` and similar) and
  ask the user which config is the active one. Never guess.

## 2 · Read the config

Parse the YAML for `model`, `tp` (cards), `placement`, `kv-cache-dtype`,
`max-model-len`, `max-num-seqs`. The `model` value identifies what is served.
Note the endpoint the server listens on (container port mapping or config host/port,
e.g. `http://host:PORT/v1`).

## 3 · Resolve the model's Hugging Face page

Link the **quant's** page, not the base model's — the hub records the quant that was
benchmarked. There is usually no ambiguity:

- The config names the quant: the model filename decorations
  (`qwen4-35b-a3b-iq4r-v4-df2.rad`) and usually a container/reference in a header
  comment (`davetha/Qwen4-35B-A3B-Radiance-IQ4R-V4-DFlash2`). Prefer an explicit
  reference from the config.
- Otherwise derive it: strip the path and the `.rad`/`.gguf` suffix, keep the quant
  decorations, and search `https://huggingface.co/api/models?search=<name>&limit=5`
  with the quant name. Fall back to the base name only if nothing matches.
- Prefer an exact case-insensitive match. If no quant page exists, fall back to the
  base model page and say so explicitly.
- The user may decline the link — submit without one if so.

## 4 · Collect leaderboard system stats

The hub records what `results.json` does not carry:

- host RAM → GiB from `/proc/meminfo` `MemTotal` → `--ram`
- Radiance version → `radiance --version`, the container image tag, or `git describe`
  in the radiance checkout; ask the user if unavailable → `--version`
- cards → yaml `tp` → `--cards`
- GPU → `rocm-smi` / `nvidia-smi` product name if not already clear → `--gpu`

## 5 · Confirm before running

Show the summary: model, quant, HF page (or none), endpoint, cards, RAM, version, key
config values. Then ask: **"Ready to run betterbench?"** Proceed only on an explicit
yes.

## 6 · Hand off the benchmark — generate the script, end your turn

Generate a self-contained run script with all confirmed values baked in (no runtime
argument parsing). Write it to `/tmp/radiance-bench-<label>.sh`:

    #!/usr/bin/env bash
    # radiance-bench run — generated by the radiance-bench skill.
    # Run this OUTSIDE the agent harness:  bash <this file>
    set -euo pipefail

    ENDPOINT="<endpoint>"              # e.g. http://localhost:8080/v1
    MODEL="<served-model-id>"          # e.g. localcoder
    LABEL="<short-label>"              # e.g. r9700x2-iq4r-v4-df2
    OUT="/tmp/radiance-bench-<label>-results.json"
    YAML="<host-path-to-radiance.yaml>"
    RAM=<gib>                          # integer, from /proc/meminfo
    VERSION="<radiance-version>"
    CARDS=<tp>
    GPU="<gpu-product-name>"
    REPO="DustinEwan/radiance-hub"
    BB_SUBMIT="<absolute-path-to-clone>/bb-submit.js"
    HF_URL="<hf-url>"                  # omit the --notes line if user declined

    command -v betterbench >/dev/null || { echo "betterbench not on PATH" >&2; exit 1; }
    command -v node >/dev/null || { echo "node >= 18 required" >&2; exit 1; }
    [ -f "$BB_SUBMIT" ] || { echo "bb-submit.js not found at $BB_SUBMIT" >&2; exit 1; }
    [ -f "$YAML" ] || { echo "yaml not found at $YAML" >&2; exit 1; }

    echo "== betterbench run =="
    betterbench run --endpoint "$ENDPOINT" --model "$MODEL" --name "$LABEL" --out "$OUT"

    echo "== submit =="
    node "$BB_SUBMIT" "$OUT" --yaml "$YAML" --pr --ram "$RAM" --version "$VERSION" \
      --cards "$CARDS" --gpu "$GPU" --notes "hf: $HF_URL" --repo "$REPO"

    echo "== done =="

Then:

1. `chmod +x` the script.
2. Tell the user, in plain terms:

       Run this in a terminal on the radiance host (outside the agent):

           bash /tmp/radiance-bench-<label>.sh

       It runs the benchmark, submits to the hub (fork PR, auto-merge), and prints
       the PR URL.
       Tell me when it's done — or paste the output.

3. **End your turn.** Do not run betterbench, do not background it, do not poll,
   do not tail logs, do not send status messages. The harness sits idle while the
   user's terminal does the work — that is the point.

Script notes:

- Never `--quick` — submission runs use the default pass count.
- `--out` pins `results.json` to a known path; betterbench writes the HTML report
  beside it.
- Omit the `--notes` line entirely if the user declined the HF link.
- `set -euo pipefail`: if the benchmark fails, nothing is submitted; the results stay
  local for a retry.
- **`--pr`** is the default submission path: forks the repo, opens a PR, arms auto-merge;
  merges when the `validate-record` check passes. No repo write access needed.
  First-time contributors: a maintainer approves the workflow run once.

## 7 · On return — verify and report

When the user says it's done (or pastes the script output):

1. Verify the results file exists at the script's `--out` path. Sanity-check with
   `betterbench report <results.json>` — the model and endpoint should match the
   confirmed config.
2. If the script printed a PR URL (or committed URL) → confirm it and report it.
3. If the results exist but submission failed or was skipped → submit yourself now
   (the benchmark is over; running tools is safe again), with the same values:

       node <clone>/bb-submit.js <results.json> --yaml <config.yaml> --pr \
         --ram <GiB> --version <v> --cards <n> --gpu <gpu> --notes "hf: <url>"

   `--pr` forks, pushes, and opens an auto-merging PR (token via `gh auth token`;
   no repo write access needed). Report the PR URL it prints. On failure show the
   error and suggest `--dry-run` to inspect the record locally.
4. If the user ran the script on a different machine → ask them to paste the script
   output or copy `results.json` back here; submit from whichever machine has the
   token and the clone.
````