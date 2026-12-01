#!/usr/bin/env node
/**
 * Rebuilds the auto-managed project index in the profile README.
 *
 * Source of truth for ordering and blurbs: .github/readme.config.json
 * Data: public repositories and follower count for config.username.
 *
 * Works in GitHub Actions (GITHUB_TOKEN) and locally (falls back to
 * "gh auth token"). Writes README.md only when the generated block changed.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const README_PATH = path.join(ROOT, "README.md");
const CONFIG_PATH = path.join(ROOT, ".github", "readme.config.json");
const START = "<!-- AUTO-PROJECTS:START -->";
const END = "<!-- AUTO-PROJECTS:END -->";
const TICK = "\x60";

function fail(message) {
  console.error("update-readme: " + message);
  process.exit(1);
}

function getToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  } catch {
    fail("no GitHub token. Set GITHUB_TOKEN/GH_TOKEN or run 'gh auth login'.");
  }
}

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
const username = config.username;
if (!username) fail("config.username is required in .github/readme.config.json");

const headers = {
  Accept: "application/vnd.github+json",
  Authorization: "Bearer " + getToken(),
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": username + "-profile-readme",
};

async function api(url) {
  const response = await fetch(url, { headers });
  if (!response.ok) {
    const body = await response.text();
    fail("GitHub API " + response.status + " for " + url + "\n" + body.slice(0, 400));
  }
  return response.json();
}

async function getPublicRepos() {
  const collected = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await api(
      "https://api.github.com/users/" + encodeURIComponent(username) +
      "/repos?per_page=100&page=" + page + "&type=owner&sort=pushed&direction=desc"
    );
    collected.push(...batch);
    if (batch.length < 100) break;
  }
  return collected.filter(
    (repo) => !repo.private && !repo.fork && repo.name.toLowerCase() !== username.toLowerCase()
  );
}

function escapeCell(value) {
  return String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function link(repo) {
  return "[" + escapeCell(repo.name) + "](" + repo.html_url + ")";
}

function projectCell(entry, repo) {
  const title = entry.title || repo.name;
  const stars = repo.stargazers_count > 0 ? " ⭐ " + repo.stargazers_count : "";
  return "**[" + escapeCell(title) + "](" + repo.html_url + ")**" + stars;
}

function stackFor(entry, repo) {
  const labels = entry.stack && entry.stack.length > 0
    ? entry.stack
    : repo.language
      ? [repo.language]
      : [];
  if (labels.length === 0) return "—";
  return labels.map((label) => TICK + label + TICK).join(" ");
}

const repos = await getPublicRepos();

const byName = new Map();
for (const repo of repos) byName.set(repo.name.toLowerCase(), repo);

const practice = config.practice || {};
const practiceLanguages = (practice.languages || ["C++"]).map((item) => item.toLowerCase());
const practiceGroups = practice.groups || [];
const practiceNames = new Set();
for (const group of practiceGroups) {
  for (const name of group.repos || []) practiceNames.add(name.toLowerCase());
}

const rows = [];
const used = new Set();

for (const entry of config.featured || []) {
  const repo = byName.get(String(entry.repo).toLowerCase());
  if (!repo) continue;
  rows.push({ entry, repo });
  used.add(repo.name.toLowerCase());
}

const recentLimit = Number.isInteger(config.recentLimit) ? config.recentLimit : 3;
const recent = repos
  .filter((repo) => !used.has(repo.name.toLowerCase()))
  .filter((repo) => !practiceNames.has(repo.name.toLowerCase()))
  .filter((repo) => repo.description && repo.description.trim())
  .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
  .slice(0, recentLimit);

for (const repo of recent) {
  rows.push({ entry: { repo: repo.name }, repo });
  used.add(repo.name.toLowerCase());
}

const lines = [];
lines.push("### 🚀 Selected work", "");

if (rows.length > 0) {
  lines.push("| Project | What it does | Stack |", "|:---|:---|:---|");
  for (const row of rows) {
    const description = escapeCell(row.entry.description || row.repo.description || "—");
    lines.push("| " + projectCell(row.entry, row.repo) + " | " + description + " | " + stackFor(row.entry, row.repo) + " |");
  }
  lines.push("");
} else {
  lines.push("_Public projects will appear here automatically._", "");
}

const practiceRepos = repos.filter(
  (repo) =>
    !used.has(repo.name.toLowerCase()) &&
    (practiceNames.has(repo.name.toLowerCase()) ||
      practiceLanguages.includes((repo.language || "").toLowerCase()))
);
const practiceSet = new Set(practiceRepos.map((repo) => repo.name.toLowerCase()));

const more = repos.filter(
  (repo) =>
    !used.has(repo.name.toLowerCase()) &&
    !practiceSet.has(repo.name.toLowerCase()) &&
    repo.description &&
    repo.description.trim()
);
if (more.length > 0) {
  lines.push("**More:** " + more.map(link).join(" · "), "");
}

if (practiceRepos.length > 0) {
  lines.push("<details>");
  let summary = "<summary><b>🧱 " + escapeCell(practice.title || "Practice archive") + "</b>";
  if (practice.summary) summary += " — " + escapeCell(practice.summary);
  summary += "</summary>";
  lines.push(summary, "");

  const grouped = new Set();
  for (const group of practiceGroups) {
    const members = [];
    for (const name of group.repos || []) {
      const repo = byName.get(String(name).toLowerCase());
      if (repo && practiceSet.has(repo.name.toLowerCase())) {
        members.push(repo);
        grouped.add(repo.name.toLowerCase());
      }
    }
    if (members.length > 0) {
      lines.push("- **" + escapeCell(group.label) + ":** " + members.map(link).join(" · "));
    }
  }

  const extras = practiceRepos.filter((repo) => !grouped.has(repo.name.toLowerCase()));
  if (extras.length > 0) {
    lines.push("- **" + escapeCell(practice.extraLabel || "More practice") + ":** " + extras.map(link).join(" · "));
  }

  lines.push("", "</details>", "");
}

const other = repos.filter(
  (repo) =>
    !used.has(repo.name.toLowerCase()) &&
    !practiceSet.has(repo.name.toLowerCase()) &&
    !(repo.description && repo.description.trim())
);
if (other.length > 0) {
  lines.push("<details>");
  lines.push("<summary><b>🧪 Other projects</b> — " + other.length + " " + (other.length === 1 ? "project" : "projects") + "</summary>", "");
  for (const repo of other) lines.push("- " + link(repo));
  lines.push("", "</details>", "");
}

const repoCount = repos.length;
const totalStars = repos.reduce((sum, repo) => sum + (repo.stargazers_count || 0), 0);
const practiceLabel = practiceRepos.length > 0
  ? " · 🧱 **" + practiceRepos.length + "** practice " + (practiceRepos.length === 1 ? "build" : "builds")
  : "";
lines.push(
  "<sub>📦 **" + repoCount + "** public " + (repoCount === 1 ? "project" : "projects") +
  practiceLabel +
  " · ⭐ **" + totalStars + "** " + (totalStars === 1 ? "star" : "stars") +
  " · [all repositories](https://github.com/" + username + "?tab=repositories) · index refreshed automatically from the GitHub API</sub>"
);

const readme = fs.readFileSync(README_PATH, "utf8");
const start = readme.indexOf(START);
const end = readme.indexOf(END);
if (start === -1 || end === -1 || end < start) {
  fail("README.md is missing the " + START + " / " + END + " markers.");
}

const newline = readme.includes("\r\n") ? "\r\n" : "\n";
const note = "<!-- Generated by scripts/update-readme.mjs from .github/readme.config.json. -->";
const next = readme.slice(0, start) + START + newline + note + newline + lines.join(newline) + newline + END + readme.slice(end + END.length);

if (next === readme) {
  console.log("README.md is already up to date (" + repoCount + " public projects).");
} else {
  fs.writeFileSync(README_PATH, next);
  console.log("Updated README.md (" + repoCount + " public projects).");
}
