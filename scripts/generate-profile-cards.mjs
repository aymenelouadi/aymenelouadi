import fs from "node:fs";
import path from "node:path";

const USERNAME = process.env.GITHUB_USERNAME || "aymenelouadi";
const OUTPUT_DIR = path.resolve(process.cwd(), "assets");

const QUERY = `
query($login: String!) {
  user(login: $login) {
    name
    login
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false) {
      totalCount
      nodes {
        name
        stargazerCount
        forkCount
        languages(first: 6, orderBy: { field: SIZE, direction: DESC }) {
          edges {
            size
            node {
              name
            }
          }
        }
      }
    }
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      totalIssueContributions
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays {
            contributionCount
            date
          }
        }
      }
    }
  }
}
`;

const THEMES = {
  dark: {
    bg: "#0d1117",
    surface: "#11141c",
    raised: "#1a1e28",
    border: "rgba(238, 240, 245, 0.10)",
    grid: "rgba(238, 240, 245, 0.06)",
    textPrimary: "#eef0f5",
    textSecondary: "#a3a9b8",
    textMuted: "#8b94a8",
    accent: "#22c55e",
    accentSoft: "rgba(34, 197, 94, 0.16)",
    barStops: ["#22c55e", "#64748b", "#475569", "#334155"],
  },
  light: {
    bg: "#f5f7fa",
    surface: "#ffffff",
    raised: "#eceff4",
    border: "rgba(17, 24, 39, 0.10)",
    grid: "rgba(17, 24, 39, 0.07)",
    textPrimary: "#111827",
    textSecondary: "#4b5565",
    textMuted: "#5c667a",
    accent: "#15803d",
    accentSoft: "rgba(21, 128, 61, 0.14)",
    barStops: ["#15803d", "#475569", "#94a3b8", "#cbd5e1"],
  },
};

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatNumber(n) {
  return Number(n || 0).toLocaleString("en-US");
}

async function fetchProfileData() {
  const inputFile = process.env.PROFILE_JSON_PATH;
  if (inputFile && fs.existsSync(inputFile)) {
    const raw = fs.readFileSync(inputFile);
    // Support UTF-8 or UTF-16LE piped from PowerShell
    const text =
      raw[0] === 0xff && raw[1] === 0xfe
        ? raw.toString("utf16le")
        : raw.toString("utf8");
    const parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    return parsed.data.user;
  }

  const token = process.env.PROFILE_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error(
      "Missing GITHUB_TOKEN or PROFILE_TOKEN (or set PROFILE_JSON_PATH)."
    );
  }

  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": `${USERNAME}-profile-card-generator`,
    },
    body: JSON.stringify({ query: QUERY, variables: { login: USERNAME } }),
  });

  if (!res.ok) {
    throw new Error(`GitHub GraphQL failed: ${res.status} ${await res.text()}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data.user;
}

function summarize(user) {
  const repos = user.repositories.nodes || [];
  const totalRepos = user.repositories.totalCount || repos.length;
  const totalStars = repos.reduce((sum, r) => sum + (r.stargazerCount || 0), 0);
  const totalForks = repos.reduce((sum, r) => sum + (r.forkCount || 0), 0);

  const langBytes = new Map();
  for (const repo of repos) {
    for (const edge of repo.languages?.edges || []) {
      const name = edge.node?.name;
      if (!name) continue;
      langBytes.set(name, (langBytes.get(name) || 0) + (edge.size || 0));
    }
  }

  const totalBytes = [...langBytes.values()].reduce((a, b) => a + b, 0) || 1;
  const sortedLangs = [...langBytes.entries()].sort((a, b) => b[1] - a[1]);
  const topThree = sortedLangs.slice(0, 3).map(([name, bytes]) => ({
    name,
    pct: (bytes * 100) / totalBytes,
  }));
  const otherPct = Math.max(
    0,
    100 - topThree.reduce((sum, item) => sum + item.pct, 0)
  );
  const languages = [
    ...topThree,
    ...(otherPct >= 0.1 ? [{ name: "Other", pct: otherPct }] : []),
  ];

  const weeks = user.contributionsCollection.contributionCalendar.weeks || [];
  const weeklyTotals = weeks.slice(-26).map((w) => ({
    date: w.contributionDays[0]?.date || "",
    count: w.contributionDays.reduce((s, d) => s + (d.contributionCount || 0), 0),
  }));

  const allDays = weeks.flatMap((w) => w.contributionDays || []);
  let longestStreak = 0;
  let running = 0;
  for (const day of allDays) {
    if (day.contributionCount > 0) {
      running += 1;
      if (running > longestStreak) longestStreak = running;
    } else {
      running = 0;
    }
  }

  const lastUpdated = new Date().toISOString().slice(0, 10);

  return {
    totalRepos,
    totalStars,
    totalForks,
    totalContributions:
      user.contributionsCollection.contributionCalendar.totalContributions || 0,
    longestStreak,
    languages,
    weeklyTotals,
    lastUpdated,
  };
}

function buildOverviewSvg(stats, mode) {
  const t = THEMES[mode];
  const width = 840;
  const height = 288;
  const pad = 24;

  // Weekly bars geometry (left main area)
  const chartX = pad;
  const chartY = 148;
  const chartW = 472;
  const chartH = 84;
  const bars = stats.weeklyTotals;
  const maxBar = Math.max(1, ...bars.map((b) => b.count));
  const peakIndex = bars.reduce(
    (best, cur, idx, arr) => (cur.count > arr[best].count ? idx : best),
    0
  );
  const slotW = chartW / Math.max(1, bars.length);
  const barW = Math.max(6, Math.floor(slotW - 6));

  const barsSvg = bars
    .map((b, i) => {
      const h = b.count === 0 ? 4 : Math.max(8, Math.round((b.count / maxBar) * chartH));
      const x = Math.round(chartX + i * slotW + (slotW - barW) / 2);
      const y = chartY + chartH - h;
      const isHighlight = i === peakIndex || i === bars.length - 1;
      const fill = isHighlight
        ? t.accent
        : b.count === 0
          ? t.grid
          : t.textMuted;
      const opacity = isHighlight ? "1" : b.count === 0 ? "1" : "0.45";
      return `<rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="3" fill="${fill}" opacity="${opacity}" />`;
    })
    .join("\n    ");

  // Stacked language bar (right column)
  const rightX = 536;
  const rightW = width - rightX - pad;
  let cursorX = rightX;
  const langSegments = stats.languages
    .map((lang, idx) => {
      const segW =
        idx === stats.languages.length - 1
          ? rightX + rightW - cursorX
          : Math.max(4, Math.round((lang.pct / 100) * rightW));
      const x = cursorX;
      cursorX += segW;
      const color = t.barStops[idx] || t.barStops[t.barStops.length - 1];
      return `<rect x="${x}" y="148" width="${Math.max(0, segW - 2)}" height="10" rx="2" fill="${color}" />`;
    })
    .join("\n    ");

  const langRows = stats.languages
    .map((lang, idx) => {
      const y = 184 + idx * 24;
      const color = t.barStops[idx] || t.barStops[t.barStops.length - 1];
      return `
    <circle cx="${rightX + 5}" cy="${y - 4}" r="4" fill="${color}" />
    <text x="${rightX + 18}" y="${y}" font-size="13" fill="${t.textPrimary}" font-family="ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">${escapeXml(lang.name)}</text>
    <text x="${rightX + rightW}" y="${y}" text-anchor="end" font-size="12" fill="${t.textSecondary}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace">${lang.pct.toFixed(1)}%</text>`;
    })
    .join("");

  const kpis = [
    { label: "Contributions (12m)", value: formatNumber(stats.totalContributions) },
    { label: "Stars earned", value: formatNumber(stats.totalStars) },
    { label: "Owned repos", value: formatNumber(stats.totalRepos) },
    { label: "Longest streak", value: `${stats.longestStreak}d` },
  ];

  const kpiSvg = kpis
    .map((k, idx) => {
      const x = pad + idx * 124;
      return `
    <text x="${x}" y="68" font-size="24" font-weight="600" fill="${t.textPrimary}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace">${escapeXml(k.value)}</text>
    <text x="${x}" y="88" font-size="12" fill="${t.textMuted}" font-family="ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">${escapeXml(k.label)}</text>`;
    })
    .join("");

  const firstWeek = bars[0]?.date?.slice(0, 7) || "";
  const lastWeek = bars[bars.length - 1]?.date?.slice(0, 7) || "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="GitHub activity and language summary for ${escapeXml(USERNAME)}">
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="12" fill="${t.surface}" stroke="${t.border}" />

  <!-- Top header row -->
  <circle cx="${pad + 5}" cy="28" r="4" fill="${t.accent}" />
  <text x="${pad + 18}" y="32" font-size="13" font-weight="500" fill="${t.textPrimary}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace">@${escapeXml(USERNAME)} · activity &amp; languages</text>
  <text x="${width - pad}" y="32" text-anchor="end" font-size="12" fill="${t.textMuted}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace">updated ${escapeXml(stats.lastUpdated)}</text>

  <!-- KPI strip -->
  ${kpiSvg}

  <!-- Subtle divider -->
  <line x1="${pad}" y1="108" x2="${width - pad}" y2="108" stroke="${t.grid}" />

  <!-- Left: 26-week contribution cadence -->
  <text x="${chartX}" y="132" font-size="12" fill="${t.textSecondary}" font-family="ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">Weekly contribution cadence (26 weeks)</text>
  <line x1="${chartX}" y1="${chartY + chartH}" x2="${chartX + chartW}" y2="${chartY + chartH}" stroke="${t.grid}" />
  ${barsSvg}
  <text x="${chartX}" y="256" font-size="11" fill="${t.textMuted}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace">${escapeXml(firstWeek)}</text>
  <text x="${chartX + chartW}" y="256" text-anchor="end" font-size="11" fill="${t.textMuted}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace">${escapeXml(lastWeek)} · peak ${maxBar}/wk</text>

  <!-- Vertical separator -->
  <line x1="516" y1="120" x2="516" y2="260" stroke="${t.grid}" />

  <!-- Right: Language share -->
  <text x="${rightX}" y="132" font-size="12" fill="${t.textSecondary}" font-family="ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">Codebase composition</text>
  ${langSegments}
  ${langRows}
</svg>
`;
}

async function main() {
  const user = await fetchProfileData();
  const stats = summarize(user);

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(OUTPUT_DIR, "overview-dark.svg"),
    buildOverviewSvg(stats, "dark"),
    "utf8"
  );
  fs.writeFileSync(
    path.join(OUTPUT_DIR, "overview-light.svg"),
    buildOverviewSvg(stats, "light"),
    "utf8"
  );

  console.log(
    `Generated overview-dark.svg and overview-light.svg for ${USERNAME} (${stats.totalStars} stars, ${stats.totalContributions} contributions).`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
