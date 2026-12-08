# radiance-hub agent skill

Install + use instructions for the **radiance-bench** agent skill: detect a running
Radiance server, resolve its active YAML config and the model's Hugging Face page,
collect the leaderboard's system stats, benchmark with BetterBench **in total silence**,
and commit the result to the [radiance-hub](https://github.com/DustinEwan/radiance-hub)
leaderboard.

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
- `gh` CLI, authenticated (`gh auth status`) — `bb-submit.js` takes the token from
  `gh auth token` automatically
- node ≥ 18
- The radiance-hub repo cloned somewhere (it contains `bb-submit.js`):
  `git clone https://github.com/DustinEwan/radiance-hub`

---

## The skill (SKILL.md)

````markdown
---
name: radiance-bench
description: Benchmark a running Radiance server with BetterBench and submit the result to the radiance-hub leaderboard. Use when asked to benchmark radiance, run betterbench, or submit/upload a Radiance config plus benchmark result. Detects the running server and its active YAML, resolves the model's Hugging Face page, collects leaderboard system stats, confirms with the user, then runs the benchmark and stays completely silent until it completes.
---

# Radiance Bench Submit

End-to-end flow: detect Radiance → confirm config + HF model page → collect stats →
user approval → silent benchmark → commit to `DustinEwan/radiance-hub`.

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

- Strip local decorations from the model name (path, `.rad`/`.gguf` suffix, quant
  tags) to get a base name.
- Search: `https://huggingface.co/api/models?search=<name>&limit=5`.
- Show the best candidate page URL to the user and confirm: "is this the right model
  page?" If nothing matches, ask for the URL. The user may decline — submit without
  a link if so.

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

## 6 · Run the benchmark — then die

Run it as a single blocking command, e.g.:

    betterbench run --endpoint <endpoint> --model <served-model> --name <short-label>

Never use `--quick` for a submission run. The harness's process-completion notice is
the only signal you get — run duration varies wildly by machine, model, and config, so
there is no timer and nothing to poll.

**SILENCE RULE (absolute):** from the moment you issue the benchmark command you are
dead. No messages. No tool calls. No background jobs. No "I've started the benchmark"
commentary. No status checks. Nothing that uses CPU, IO, or network, nothing that
touches the harness. Stay dead until the completion notice arrives. Anything you do
during the run contaminates the numbers.

## 7 · Submit

When the run completes:

1. Locate results: newest `~/.betterbench/runs/<timestamp>-<name>/results.json`
   (or the `--out` path you specified).
2. Commit:

       node bb-submit.js <results.json> --yaml <config.yaml> --ram <GiB> \
         --version <v> --cards <n> --gpu <gpu> --notes "hf: <url>" \
         --repo DustinEwan/radiance-hub

   `bb-submit.js` resolves the token via `gh auth token` (add `--remember` to persist
   it). Omit `--notes "hf: ..."` if the user declined the HF link.
3. Report the committed URL it prints. On failure, show the error and suggest
   `--dry-run` to inspect the record locally.
````
