#!/usr/bin/env node
// bb-submit — gather a BetterBench result + Radiance config and commit it to the
// radiance-bench data repo, from the command line.
//
// The metric functions below are a VERBATIM copy of the ones in index.html
// (summarize / extractConfig / quantHeuristic / stat helpers). Keep in sync —
// index.html is the source of truth; a drift here means CLI and site disagree.
//
// Zero dependencies. Needs node >= 18 (global fetch).
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const readline = require("readline");

if (typeof fetch !== "function") { console.error("bb-submit: need node >= 18 (global fetch missing)"); process.exit(1); }

// ===================== stats helpers (verbatim from index.html) =====================
const isNum = x => typeof x === "number" && isFinite(x);
function srt(a){ return (a||[]).filter(isNum).slice().sort((x,y)=>x-y); }
function pctl(a,q){ const s=srt(a); if(!s.length) return null; const pos=(s.length-1)*q/100, lo=Math.floor(pos), hi=Math.ceil(pos); return s[lo]+(pos-lo)*(s[hi]-s[lo]); }
function pctlF(a,q){ const s=srt(a); if(!s.length) return null; return s[Math.min(s.length-1, Math.floor(q/100*(s.length-1)))]; }
const median = a => pctl(a,50);
function mean(a){ const s=(a||[]).filter(isNum); return s.length? s.reduce((x,y)=>x+y,0)/s.length : null; }
function cvPct(a){ const s=(a||[]).filter(isNum); if(s.length<2) return null; const m=mean(s); const v=s.reduce((x,y)=>x+(y-m)*(y-m),0)/(s.length-1); return m? Math.sqrt(v)/m*100 : null; }
const WEIGHTS = { code:.3, reasoning:.2, prose:.15, json:.15, file_edit:.1, summarization:.1 };

// ===================== summarize (verbatim from index.html) =====================
function summarize(j){
  const env = j.env || {};
  const gpuArr = (env.gpu && env.gpu.rocm_smi_productname) || [];
  const gpu = gpuArr.length ? gpuArr.join(", ") : "";
  const gpuVendor = (env.gpu && env.gpu.vendor) || "";
  const cats = {};
  let wsum=0, wdec=0, wttft=0, wupd=0, wtok=0;
  for(const c in (j.single_stream||{})){
    const smp=(j.single_stream[c]||[]).filter(s=>s.ok);
    if(!smp.length) continue;
    const ttft=smp.map(s=>s.ttft_ms);
    const gaps=smp.flatMap(s=>s.update_gaps_ms||[]);
    const dec=smp.map(s=>s.decode_tps);
    const totTok=smp.reduce((x,s)=>x+(s.completion_tokens||0),0);
    const totUpd=smp.reduce((x,s)=>x+((s.update_gaps_ms?s.update_gaps_ms.length:0)+1),0);
    const d75=pctl(dec,75), d25=pctl(dec,25);
    cats[c]={ n:smp.length, ttft50:median(ttft), ttft99:pctl(ttft,99),
      upd50:median(gaps), upd99:pctl(gaps,99), tokupd: totUpd? totTok/totUpd : null,
      dec50:median(dec), decIQR:(d75!=null&&d25!=null)? d75-d25 : null, decCV:cvPct(dec) };
    const w=WEIGHTS[c]||0;
    if(w){ wsum+=w; const o=cats[c];
      if(isNum(o.dec50))wdec+=w*o.dec50; if(isNum(o.ttft50))wttft+=w*o.ttft50;
      if(isNum(o.upd99))wupd+=w*o.upd99; if(isNum(o.tokupd))wtok+=w*o.tokupd; }
  }
  const pre=(j.prefill||[]).map(p=>({ depth:p.target_depth, pp1:pctlF(p.pp_tps,1), pp50:median(p.pp_tps),
    pp99:pctl(p.pp_tps,99), ttft50:median(p.ttft_ms), promptMed:median(p.prompt_tokens), n:(p.pp_tps||[]).length }));
  let pp50=null, ppDepth=null;
  if(pre.length){ const mn=pre.reduce((m,p)=>(p.depth!=null&&(m==null||p.depth<m.depth))?p:m,null); if(mn){ pp50=mn.pp50; ppDepth=mn.depth; } }
  const conc=(j.concurrency||[]).map(a=>({ level:a.level, ok:a.ok, req:a.requests, agg:a.aggregate_tps,
    ttft50:median(a.ttft_ms), ttft99:pctl(a.ttft_ms,99), dec:median(a.decode_tps) }));
  const combined={ dec50: wsum? wdec/wsum : null, ttft50: wsum? wttft/wsum : null,
    upd99: wsum? wupd/wsum : null, tokupd: wsum? wtok/wsum : null, pp50, ppDepth };
  return {
    gpu, gpuVendor, host:env.host||null, bb:j.betterbench_version||null,
    ts:env.timestamp||null, notes:(env.notes&&Object.keys(env.notes).length)?JSON.stringify(env.notes):"",
    cats, combined, conc, pre,
  };
}

// ===================== radiance YAML mini-parser (verbatim from index.html) =====================
function quantHeuristic(p){
  const m = String(p||"").match(/(iq[0-9][a-z0-9_-]*|f16|f32|bf16|q[0-9][a-z0-9_-]*)/i);
  return m ? m[0].toUpperCase() : null;
}
function extractConfig(text){
  if(!text) return {};
  const g = re => { const m = String(text).match(re); return m ? m[1].trim() : null; };
  const modelPath = g(/^\s*model:\s*(.+)$/m);
  let model=null;
  if(modelPath){ model = modelPath.split("/").pop().replace(/\.(rad|gguf|safetensors)$/i,""); }
  const tp = parseInt(g(/^\s*tp:\s*(\d+)/m),10);
  return {
    modelPath, model,
    quant: quantHeuristic(modelPath),
    cards: isNum(tp)? tp : null,
    placement: g(/^\s*placement:\s*(\S+)/m),
    kvDtype: g(/^\s*kv-cache-dtype:\s*(\S+)/m),
    maxModelLen: parseInt(g(/^\s*max-model-len:\s*(\d+)/m),10)||null,
    maxNumSeqs: parseInt(g(/^\s*max-num-seqs:\s*(\d+)/m),10)||null,
    tpWire: g(/^\s*tp-wire:\s*(\S+)/m),
    hostPoolMiB: parseInt(g(/^\s*host-pool-mib:\s*(\d+)/m),10)||null,
    ngramPlacement: g(/^\s*ngram-placement:\s*(\S+)/m),
    hostMib: parseInt(g(/^\s*host-mib:\s*(\d+)/m),10)||null,
  };
}

// ===================== CLI =====================
const HELP = `bb-submit — commit a BetterBench + Radiance result to the radiance-bench data repo

Usage:
  bb-submit [results.json] [options]
  bb-submit                      uses the latest ~/.betterbench/runs/*/results.json

Options:
  --yaml <path>        Radiance YAML config (autofills model/quant/cards/...)
  --repo <owner/name>  data repo (or env RBB_REPO); default DustinEwan/radiance-hub;
                       required with --direct unless --dry-run
  --branch <name>      target branch (default: main)
  --data-dir <dir>     data directory in the repo (default: data)
  --model <name>       override model name (else from --yaml)
  --quant <name>       override quant (else from --yaml)
  --version <v>        Radiance version
  --cards <n>          card count (else from yaml tp:)
  --ram <GiB>          host RAM
  --gpu <name>         GPU (else from results env)
  --notes <text>       freeform notes
  --user <login>       GitHub login (else resolved from token via /user)
  --token <pat>        GitHub token (else GITHUB_TOKEN/GH_TOKEN, saved file,
                       'gh auth token', or interactive prompt)
  --remember           save resolved token to ~/.config/radiance-bench/token (0600)
  --pr                 (default) submit as a fork PR — auto-merges (squash) when the
                       validate-record check passes. Needs only your own gh auth;
                       NO repo write access / collaborator invite required
  --direct             commit straight to the repo instead — needs repo write access
  --dry-run            build the record and write it to --out, don't commit
  --out <path>         dry-run output file (default: record.json)
  --list-runs          list local betterbench runs and exit
  -h, --help           this help
`;

const TOKEN_FILE = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "radiance-bench", "token");

function die(msg){ console.error("bb-submit: " + msg); process.exit(1); }

function parseArgs(argv){
  const opt = {}, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") { console.log(HELP); process.exit(0); }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) { opt[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const k = a.slice(2), next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) { opt[k] = next; i++; }
      else opt[k] = true;
    } else pos.push(a);
  }
  return { opt, pos };
}

function runsRoot(){ return path.join(os.homedir(), ".betterbench", "runs"); }

function listRuns(){
  let dirs;
  try { dirs = fs.readdirSync(runsRoot()); } catch (_) { return console.log("no runs dir at " + runsRoot()); }
  dirs.sort();
  let any = false;
  for (const d of dirs) {
    const f = path.join(runsRoot(), d, "results.json");
    if (fs.existsSync(f)) { console.log(f); any = true; }
  }
  if (!any) console.log("no results.json found under " + runsRoot());
}

function latestRun(){
  let dirs;
  try { dirs = fs.readdirSync(runsRoot()).filter(d => { try { return fs.statSync(path.join(runsRoot(), d)).isDirectory(); } catch (_) { return false; } }); }
  catch (_) { return null; }
  dirs.sort(); // timestamp-prefixed dir names sort lexicographically = chronologically
  for (let i = dirs.length - 1; i >= 0; i--) {
    const f = path.join(runsRoot(), dirs[i], "results.json");
    if (fs.existsSync(f)) return f;
  }
  return null;
}

function promptToken(){
  return new Promise(res => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question("GitHub token (echoed to terminal; pre-filled link: https://github.com/settings/tokens/new?scopes=public_repo): ", t => { rl.close(); res((t || "").trim() || null); });
  });
}

async function resolveToken(opt){
  if (opt.token && opt.token !== true) return String(opt.token).trim();
  for (const k of ["GITHUB_TOKEN", "GH_TOKEN"]) if (process.env[k] && process.env[k].trim()) return process.env[k].trim();
  try { if (fs.existsSync(TOKEN_FILE)) { const t = fs.readFileSync(TOKEN_FILE, "utf8").trim(); if (t) return t; } } catch (_) {}
  try {
    const r = spawnSync("gh", ["auth", "token"], { encoding: "utf8" });
    if (r.status === 0 && (r.stdout || "").trim()) return r.stdout.trim();
  } catch (_) {}
  if (process.stdin.isTTY) return promptToken();
  return null;
}

async function ghFetch(token, p, opts = {}){
  const headers = { "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(opts.headers || {}) };
  if (token) headers["Authorization"] = "Bearer " + token;
  const res = await fetch("https://api.github.com" + p, { ...opts, headers });
  if (!res.ok) {
    let e = null; try { e = await res.json(); } catch (_) {}
    die("GitHub API " + (opts.method || "GET") + " " + p + " failed: " + ((e && e.message) || ("HTTP " + res.status)));
  }
  if (res.status === 204) return null;
  return res.json();
}

async function gql(token, query, variables){
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j || j.errors) throw new Error(((j && j.errors && j.errors[0] && j.errors[0].message) || ("HTTP " + res.status)));
  return j.data;
}

const fmt = (x, d = 1) => isNum(x) ? (+x).toFixed(d) : "—";

function printPreview(rec, rpath){
  console.log("\n== " + (rec.model || "?") + (rec.quant ? " (" + rec.quant + ")" : "") + " — by " + rec.user + " ==");
  console.log("source    : " + rpath);
  console.log("decode    : " + fmt(rec.combined.dec50) + " t/s (weighted)   TTFT p50: " + fmt(rec.combined.ttft50, 0) + " ms   upd p99: " + fmt(rec.combined.upd99, 0) + " ms");
  console.log("tok/upd   : " + fmt(rec.combined.tokupd) + "   prefill p50: " + fmt(rec.combined.pp50, 0) + " t/s @depth " + (rec.combined.ppDepth == null ? "—" : rec.combined.ppDepth));
  console.log("hardware  : " + (rec.gpu || "?") + (rec.cards ? " x" + rec.cards : "") + (rec.ramGiB ? " + " + rec.ramGiB + " GiB RAM" : ""));
  for (const c in rec.cats) {
    const o = rec.cats[c];
    console.log("  " + c.padEnd(14) + " dec " + fmt(o.dec50) + " t/s   ttft " + fmt(o.ttft50, 0) + " ms   n=" + o.n);
  }
}

async function main(){
  const { opt, pos } = parseArgs(process.argv.slice(2));
  if (opt["list-runs"]) return listRuns();

  // --- gather ---
  let rpath = pos[0] || (typeof opt.results === "string" ? opt.results : null) || latestRun();
  if (!rpath || !fs.existsSync(rpath)) die("no results.json — pass one as argument, or run 'betterbench run' first (see --list-runs)");
  let json;
  try { json = JSON.parse(fs.readFileSync(rpath, "utf8")); } catch (e) { die("cannot parse " + rpath + ": " + e.message); }
  if (!json.single_stream) die(rpath + " does not look like a BetterBench results.json (no single_stream)");

  let yamlText = null, cfg = {};
  if (typeof opt.yaml === "string") {
    if (!fs.existsSync(opt.yaml)) die("yaml not found: " + opt.yaml);
    yamlText = fs.readFileSync(opt.yaml, "utf8");
    cfg = extractConfig(yamlText);
  }
  const summary = summarize(json);

  // --- auth / identity ---
  const token = await resolveToken(opt);
  let user = typeof opt.user === "string" ? opt.user : null;
  if (token && !user) { try { const u = await ghFetch(token, "/user"); user = u.login; } catch (_) { user = null; } }
  user = user || "anon";
  if (!token && !opt["dry-run"]) console.error("bb-submit: warning — no token; cannot submit (use --dry-run, gh auth login, or GITHUB_TOKEN)");
  if (opt.remember && token) {
    try { fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true }); fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600 }); console.error("token saved to " + TOKEN_FILE); }
    catch (e) { console.error("bb-submit: could not save token: " + e.message); }
  }

  // --- record (schema mirrors the site's buildRecord, v:2) ---
  const rec = {
    v: 2,
    user,
    model: (typeof opt.model === "string" ? opt.model : null) || cfg.model || "",
    quant: (typeof opt.quant === "string" ? opt.quant : null) || cfg.quant || "",
    radVersion: (typeof opt.version === "string" ? opt.version : null) || "",
    cards: parseInt(opt.cards, 10) || cfg.cards || null,
    ramGiB: parseFloat(opt.ram) || null,
    gpu: (typeof opt.gpu === "string" ? opt.gpu : null) || summary.gpu || "",
    gpuVendor: summary.gpuVendor || null,
    host: summary.host,
    notes: (typeof opt.notes === "string" ? opt.notes : null) || "",
    bb: summary.bb, ts: summary.ts,
    cfg: { placement: cfg.placement, kvDtype: cfg.kvDtype, maxModelLen: cfg.maxModelLen, maxNumSeqs: cfg.maxNumSeqs,
      tpWire: cfg.tpWire, hostPoolMiB: cfg.hostPoolMiB, ngramPlacement: cfg.ngramPlacement, hostMib: cfg.hostMib },
    cats: summary.cats, combined: summary.combined, conc: summary.conc, pre: summary.pre,
    yaml: yamlText || null,
  };

  printPreview(rec, rpath);

  if (opt["dry-run"]) {
    const out = typeof opt.out === "string" ? opt.out : "record.json";
    fs.writeFileSync(out, JSON.stringify(rec, null, 1));
    console.log("\ndry-run: record written to " + path.resolve(out));
    return;
  }

  // --- submit: fork PR (default, auto-merge) or --direct commit (needs repo write) ---
  const repo = (typeof opt.repo === "string" ? opt.repo : null) || process.env.RBB_REPO || (opt.direct ? "" : "DustinEwan/radiance-hub");
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) die("--repo owner/name (or env RBB_REPO) is required — or use --dry-run");
  if (!token) die("no GitHub token: set GITHUB_TOKEN/GH_TOKEN, use --token, or 'gh auth login'");
  const branch = (typeof opt.branch === "string" ? opt.branch : null) || "main";
  const dataDir = (typeof opt["data-dir"] === "string" ? opt["data-dir"] : null) || "data";
  const stamp = Date.now();
  const userSan = user.replace(/[^a-zA-Z0-9_-]/g, "");
  const fname = dataDir + "/" + stamp + "-" + userSan + ".json";
  const title = "bb: " + user + " " + (rec.model || "model") + " (" + (rec.quant || "?") + ")";
  const recB64 = Buffer.from(JSON.stringify(rec, null, 1), "utf8").toString("base64");

  if (!opt.direct) {
    // fork → branch → push record → PR → arm auto-merge. Uses only the
    // submitter's own account (fork + PR on a public repo) — no repo write.
    const [upOwner, upName] = repo.split("/");
    const me = await ghFetch(token, "/user");
    const forkFull = me.login + "/" + upName;
    const probeFork = async () => {
      try { const r = await fetch("https://api.github.com/repos/" + forkFull, { headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" } }); return r.ok; }
      catch (_) { return false; }
    };
    let forkOk = await probeFork();
    if (!forkOk) {
      console.error("forking " + repo + " → " + forkFull + " …");
      await ghFetch(token, "/repos/" + repo + "/forks", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      for (let i = 0; i < 30 && !forkOk; i++) { // forking is async; poll up to 30s
        await new Promise(r => setTimeout(r, 1000));
        forkOk = await probeFork();
      }
      if (!forkOk) die("fork " + forkFull + " not ready after 30s — fork it manually, then re-run");
    }
    const mainRef = await ghFetch(token, "/repos/" + repo + "/git/refs/heads/" + branch);
    const prBranch = "bb/" + stamp + "-" + userSan;
    await ghFetch(token, "/repos/" + forkFull + "/git/refs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ref: "refs/heads/" + prBranch, sha: mainRef.object.sha }) });
    await ghFetch(token, "/repos/" + forkFull + "/contents/" + fname, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: title, content: recB64, branch: prBranch }) });
    const prBody = "Benchmark submission via `bb-submit`.\n\nRecord: `" + fname + "` — "
      + fmt(rec.combined.dec50) + " t/s decode (weighted), " + fmt(rec.combined.ttft50, 0) + " ms TTFT p50.\n\n"
      + "Merges automatically (squash) when the `validate-record` check passes.";
    const pr = await ghFetch(token, "/repos/" + repo + "/pulls", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, head: me.login + ":" + prBranch, base: branch, body: prBody }) });
    try {
      const q = await gql(token, "query($o:String!,$n:String!,$i:Int!){repository(owner:$o,name:$n){pullRequest(number:$i){id}}}", { o: upOwner, n: upName, i: pr.number });
      await gql(token, "mutation($id:ID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:SQUASH}){clientMutationId}}", { id: q.repository.pullRequest.id });
      console.log("\nPR opened ✓  " + pr.html_url + "\nauto-merge armed (squash) — merges when validate-record passes");
    } catch (e) {
      console.log("\nPR opened ✓  " + pr.html_url + "\nnote: could not arm auto-merge (" + e.message + ") — click Enable auto-merge on the PR");
    }
    return;
  }

  // direct commit (needs repo write access)
  const body = JSON.stringify({ message: title, content: recB64, branch });
  const res = await ghFetch(token, "/repos/" + repo + "/contents/" + fname, { method: "PUT", headers: { "Content-Type": "application/json" }, body });
  const url = (res && res.content && res.content.html_url) || ("https://github.com/" + repo + "/blob/" + branch + "/" + fname);
  console.log("\ncommitted ✓  " + url);
}

main().catch(e => { console.error("bb-submit: " + (e && e.message ? e.message : e)); process.exit(1); });
