# Fantasy Football Command Center

Your fantasy football dashboard as a standalone website: player stats, trends, start/sit, trade grader, matchups, and a DraftKings betting tab with a parlay builder.

```
public/                     ← the website (this is what gets hosted)
  index.html                ← the app
  data.js                   ← player stats, projections, injuries (auto-updated)
  bet_data.js               ← DraftKings lines, props, futures (auto-updated)
scripts/refresh.mjs         ← rebuilds data.js + bet_data.js from public APIs
.github/workflows/refresh-data.yml  ← runs the refresh every 3 hours
netlify.toml                ← tells Netlify to publish the public/ folder
```

## Option A: Auto-updating site (recommended, ~10 minutes, free)

GitHub stores the site and refreshes the data every 3 hours. Netlify redeploys every time the data changes.

1. **Create a GitHub repo.** Go to github.com → **New repository** → name it (e.g. `fantasy-dashboard`) → Create.
2. **Upload the files.** On the new repo page, click **uploading an existing file** and drag in **everything inside this folder**, including the hidden `.github` folder. On a Mac, press `Cmd+Shift+.` in Finder to see hidden folders. Commit.
   - If the `.github` folder won't drag in: in the repo, click **Add file → Create new file**, name it `.github/workflows/refresh-data.yml`, and paste in the contents of that file.
3. **Let the workflow save data.** In the repo go to **Settings → Actions → General → Workflow permissions**, choose **Read and write permissions** → Save.
4. **Run it once.** Go to the **Actions** tab → **Refresh dashboard data** → **Run workflow**. It takes about a minute. You'll see a "Refresh dashboard data" commit when it's done.
5. **Connect Netlify.** At app.netlify.com: **Add new site → Import an existing project → GitHub** → pick the repo. Netlify reads `netlify.toml` automatically (publish directory `public`, no build command) → **Deploy**.
6. Optional: **Domain management** lets you rename the site or add a custom domain (e.g. a subdomain of a domain you already own).

From then on, the data refreshes every 3 hours with no action from you. To refresh right now, use **Actions → Run workflow**.

> GitHub pauses scheduled workflows in repos with no activity for 60 days, e.g. in the offseason when no data changes. If that happens, open the Actions tab and click **Enable workflow**.

## Option B: Quick static upload (no auto-refresh)

Drag just the `public` folder onto **app.netlify.com → Add new site → Deploy manually**. It goes live instantly, but the data stays frozen at the last snapshot. To update it, run `npm run refresh` on your computer (needs Node 18+) and drag the `public` folder in again.

## Run it on your computer

```bash
npm run refresh   # pull fresh data into public/
npm run serve     # open the printed localhost link
```

## Good to know

- **Data sources:** Sleeper's public API (stats, projections, rosters, injuries) and ESPN's public odds feed for DraftKings prices. These are unofficial, read-only endpoints. They're fine for a personal site, but they can change without notice. If a refresh fails, the site keeps the last good data and the error shows up in the Actions log.
- **Saved stuff is per browser:** rosters, teams and trades are saved in each visitor's own browser (localStorage). Nothing is stored on a server, and nothing is shared between visitors.
- **Betting tab:** for entertainment, 21+. Game moneylines, spreads, totals and futures use DraftKings' actual prices. Player-prop and team-total lines are DraftKings' real lines, but those prices aren't in the feed, so they're estimated (marked "est"). Always confirm in the DraftKings app. Gambling problem? Call or text 1-800-GAMBLER.
- **If you share the site publicly**, read the betting disclaimer first and decide whether you want that tab public.
