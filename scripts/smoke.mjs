import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOST = "127.0.0.1";
const PORT = 4317;
const ORIGIN = `http://${HOST}:${PORT}`;
const server = spawn(process.execPath, [path.join(ROOT, "scripts/serve.mjs")], {
  cwd: ROOT,
  env: { ...process.env, HOST, PORT: String(PORT) },
  stdio: "ignore",
});
let browser;
const failures = [];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function clickAdminFeature(page, category, feature) {
  const categoryButton = page.locator(".ux-l1 .ux-c").filter({ hasText: category });
  await categoryButton.click();
  const featureButton = page.locator(".ux-l2 .ux-s").filter({ hasText: feature }).first();
  await featureButton.click();
}

async function auditCardLogos(page, selector, label, requireRealImage = true) {
  await page.locator(selector + " .card img").evaluateAll(images => {
    images.forEach(image => { image.loading = "eager"; });
  });
  await page.waitForFunction(sel => {
    const cards = [...document.querySelectorAll(sel + " .card")];
    return cards.length > 0 && cards.every(card => {
      const image = card.querySelector("img");
      return image ? image.complete && image.naturalWidth > 0 : !!card.querySelector(".initials");
    });
  }, selector, { timeout: 20000 });
  const summary = await page.locator(selector + " .card").evaluateAll(cards => cards.map(card => {
    const image = card.querySelector("img");
    const source = image?.getAttribute("src") || "";
    let candidates = [];
    try { candidates = JSON.parse(image?.getAttribute("data-logo-sources") || "[]"); } catch {}
    const name = card.dataset.name || card.querySelector("h3,.cap")?.textContent?.trim() || "unknown";
    return {
      name,
      loaded: !!image && image.complete && image.naturalWidth > 0,
      local: source.startsWith("./assets/logos/") || source.startsWith("./nxsha_icon.png"),
      hasLocalCandidate: candidates.some(url => url.startsWith("./assets/logos/") || url.startsWith("./nxsha_icon.png")),
      synthetic: /smoke test listing/i.test(name),
      width: image ? image.naturalWidth : 0,
      source: source || null,
      fallback: !image && !!card.querySelector(".initials")
    };
  }));
  const missingImages = summary.filter(item => !item.loaded ||
    (requireRealImage && !item.synthetic && (!item.hasLocalCandidate || !item.local)));
  assert.ok(summary.length > 0, label + ": expected catalog cards to render");
  if (requireRealImage) {
    assert.deepEqual(missingImages, [], label + ": curated local logo/thumbnail assets should decode instead of falling back to initials or a remote favicon: " + JSON.stringify(missingImages));
  }
  return { count: summary.length, loaded: summary.filter(x => x.loaded).length, fallbacks: summary.filter(x => !x.loaded).map(x => x.name) };
}

async function waitForServer() {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(ORIGIN);
      if (response.ok) return;
    } catch {}
    await pause(200);
  }
  throw new Error("Local server did not become ready.");
}

try {
  await waitForServer();
  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const mockToken = "a".repeat(64);
  const mockListingId = "11111111-1111-4111-8111-111111111111";
  const movieAvailabilityCalls = [];
  const mockState = {
    settings: {
      schemaVersion: 1, site: {}, appearance: {},
      sections: {
        sites: { visible: true, title: "Movie Websites" },
        apps: { visible: true, title: "Movie Apps" },
        music: { visible: true, title: "Music Apps" },
        recs: { visible: true, title: "Recommendations" },
        order: ["sites", "apps", "music", "recs"]
      },
      content: { overrides: {}, hidden: [], order: {} }
    },
    listings: [{
      id: mockListingId, section: "sites", category: "General", name: "Smoke test listing",
      url: "https://example.com/", url_key: "example.com/", description: "Mock listing for browser tests",
      published: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), position: 0, ads: 1
    }],
    activity: [],
    settingsUpdatedAt: "2026-01-01T00:00:00.000Z",
    calls: []
  };
  await context.route("https://husydmiujigyonlxbuuj.supabase.co/**", async (route) => {
    const req = route.request();
    const reqUrl = new URL(req.url());
    const requestHeaders = req.headers();
    const origin = requestHeaders.origin || ORIGIN;
    const cors = {
      "access-control-allow-origin": origin,
      "access-control-allow-headers": "content-type, x-admin-token, apikey, authorization",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-max-age": "600",
      "vary": "Origin",
      "content-type": "application/json",
    };
    const reply = (body, status = 200) => route.fulfill({
      status, headers: cors, body: JSON.stringify(body)
    });
    if (req.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: cors, body: "" });
      return;
    }
    if (reqUrl.pathname.startsWith("/rest/v1/site_settings")) {
      if (req.method() === "GET") {
        await reply([{ id: "global", settings: mockState.settings, updated_at: mockState.settingsUpdatedAt || "2026-01-01T00:00:00.000Z" }]);
        return;
      }
      const body = req.postDataJSON() || {};
      mockState.settings = body.settings || mockState.settings;
      mockState.settingsUpdatedAt = body.updated_at || new Date().toISOString();
      await reply([{ id: "global", settings: mockState.settings, updated_at: mockState.settingsUpdatedAt }]);
      return;
    }
    if (reqUrl.pathname.startsWith("/rest/v1/listings")) {
      const params = reqUrl.searchParams;
      const idFilter = (params.get("id") || "").replace(/^eq\./, "");
      if (req.method() === "GET") {
        let rows = mockState.listings.slice();
        if ((params.get("published") || "") === "eq.true") rows = rows.filter((x) => x.published);
        if (idFilter) rows = rows.filter((x) => x.id === idFilter);
        await reply(rows);
        return;
      }
      if (req.method() === "POST") {
        const body = req.postDataJSON() || {};
        const row = { ...body, id: body.id || crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        mockState.listings.push(row);
        await reply([row]);
        return;
      }
      if (req.method() === "PATCH") {
        const body = req.postDataJSON() || {};
        const rows = mockState.listings.filter((x) => !idFilter || x.id === idFilter);
        rows.forEach((x) => Object.assign(x, body, { updated_at: new Date().toISOString() }));
        await reply(rows);
        return;
      }
      if (req.method() === "DELETE") {
        const rows = mockState.listings.filter((x) => !idFilter || x.id === idFilter);
        mockState.listings = mockState.listings.filter((x) => idFilter && x.id !== idFilter);
        await reply(rows);
        return;
      }
    }
    if (reqUrl.pathname === "/functions/v1/admin-login") {
      const body = req.postDataJSON();
      if (body.pin !== "smoke-pin") { await reply({ error: "Wrong PIN." }, 401); return; }
      await reply({ ok: true, token: mockToken, expiresAt: Date.now() + 8 * 60 * 60 * 1000, ttl: 8 * 60 * 60 });
      return;
    }
    if (reqUrl.pathname === "/functions/v1/movie-availability") {
      const body = req.postDataJSON();
      movieAvailabilityCalls.push(body);
      if (body.selectedId) {
        await reply({
          found: true, mediaType: body.selectedType || "movie",
          movie: { id: Number(body.selectedId), title: "Dune", year: "2021", overview: "Test synopsis.", poster: null },
          region: body.region || "BD", options: [],
          watchLink: "https://www.justwatch.com/bd/search?q=Dune",
          message: "No verified streaming provider data was returned for this region.",
          source: "TMDB/JustWatch", verifiedAvailability: false
        });
      } else {
        await reply({
          found: false, query: body.title,
          candidates: [{ id: 438631, mediaType: "movie", title: "Dune", year: "2021", poster: null, overview: "Test synopsis." }],
          message: "Several titles are close to your search. Select the correct title and year.",
          region: body.region || "BD", source: "TMDB"
        });
      }
      return;
    }
    if (reqUrl.pathname === "/functions/v1/admin-detect") {
      const body = req.postDataJSON();
      mockState.calls.push(body);
      if (requestHeaders["x-admin-token"] !== mockToken) { await reply({ error: "Admin session expired." }, 401); return; }
      if (body.mode === "title-lookup") {
        await reply({
          detected: {
            url: "https://www.imdb.com/title/tt1234567/", name: "Example Film", year: 2024,
            genres: ["Drama"], imdb_id: "tt1234567", imdb_rating: 8.1,
            poster_url: "https://image.tmdb.org/t/p/w500/test.jpg", description: "Verified test synopsis."
          },
          verified: { imdb: true, logo: false, download: false },
          notes: ["Mock verified metadata for automated UI testing."]
        });
        return;
      }
      if (["sites", "apps", "music", "gaming", "tv"].includes(body.section)) {
        await reply({
          detected: {
            url: body.url, official_url: body.url, name: "TV Smoke App",
            description: "Verified smoke-test TV application.", logo_url: "https://example.com/tv-logo.png",
            download_url: body.downloadUrl, platform: "Android", version: "1.0"
          },
          verified: { imdb: false, logo: true, download: true },
          notes: ["Mock official-source image and package verification."]
        });
        return;
      }
      if (body.url) {
        await reply({ detected: { url: body.url, name: "Detected by OpenAI", description: "Mock OpenAI extraction." }, verified: { imdb: false, logo: false, download: false }, notes: [] });
        return;
      }
      await reply({ error: "Unknown mock detection action." }, 400);
      return;
    }
    if (reqUrl.pathname === "/functions/v1/admin-listings") {
      const body = req.postDataJSON();
      mockState.calls.push(body);
      if (body.action !== "logout" && requestHeaders["x-admin-token"] !== mockToken) {
        await reply({ error: "Admin session expired." }, 401);
        return;
      }
      if (body.action === "overview") {
        await reply({
          counts: { all: mockState.listings.length, published: mockState.listings.filter((x) => x.published).length, hidden: mockState.listings.filter((x) => !x.published).length, sites: 1, apps: 0, music: 0, movie: 0, series: 0 },
          activity: mockState.activity, settings: mockState.settings, settingsUpdatedAt: null
        });
        return;
      }
      if (body.action === "list") { await reply({ listings: mockState.listings }); return; }
      if (body.action === "settings-get") { await reply({ settings: mockState.settings, updatedAt: null }); return; }
      if (body.action === "settings-save") { mockState.settings = body.settings; await reply({ ok: true, settings: mockState.settings }); return; }
      if (body.action === "activity-list") { await reply({ activity: mockState.activity }); return; }
      if (body.action === "bulk") {
        const ids = body.ids || [];
        if (body.operation === "delete") mockState.listings = mockState.listings.filter((x) => !ids.includes(x.id));
        if (body.operation === "hide" || body.operation === "publish") mockState.listings.forEach((x) => { if (ids.includes(x.id)) x.published = body.operation === "publish"; });
        if (body.operation === "move") mockState.listings.forEach((x) => { if (ids.includes(x.id)) { x.section = body.section; x.category = body.category; } });
        await reply({ ok: true, affected: ids.length });
        return;
      }
      if (body.action === "delete") { mockState.listings = mockState.listings.filter((x) => x.id !== body.id); await reply({ ok: true }); return; }
      if (body.action === "create" || body.action === "update") {
        const row = {
          id: body.id || "33333333-3333-4333-8333-333333333333",
          ...body.listing,
          download_verified: body.requireVerifiedDownload === true,
          published: true,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };
        mockState.listings = mockState.listings.filter(x => x.id !== row.id);
        mockState.listings.unshift(row);
        await reply({ listing: row });
        return;
      }
      if (body.action === "pin-change") { await reply({ ok: true, reLoginRequired: true }); return; }
      if (body.action === "logout") { await reply({ ok: true }); return; }
      if (body.action === "import") { await reply({ ok: true, added: 0, skipped: 0, errors: [] }); return; }
      await reply({ error: "Unknown mock action." }, 400);
      return;
    }
    if (reqUrl.pathname === "/functions/v1/admin-agent") {
      const body = req.postDataJSON() || {};
      mockState.agentCalls = mockState.agentCalls || [];
      mockState.agentCalls.push(body);
      if (requestHeaders["x-admin-token"] !== mockToken) {
        await reply({ error: "Admin session expired." }, 401);
        return;
      }
      if (body.action === "status") {
        await reply({
          github: { configured: true, connected: true, canPush: true, repo: "mahimahfud-ui/StreamCloud", branch: "main" },
          ai: { configured: ["Gemini"], enabled: ["Gemini"], paidFallback: false },
          supabase: { database: true, managementApiConfigured: true, projectRef: "husydmiujigyonlxbuuj" }
        });
        return;
      }
      if (body.action === "history") { await reply({ threadId: body.threadId || null, messages: [], proposal: null }); return; }
      if (body.action === "chat") { await reply({ threadId: body.threadId || "22222222-2222-4222-8222-222222222222", reply: "Mock StreamCloud AI response." }); return; }
      if (body.action === "plan") {
        await reply({
          threadId: "22222222-2222-4222-8222-222222222222",
          reply: "Prepared an app listing action for review.",
          proposal: {
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", summary: "Add smoke-test app", risk: "low", status: "pending",
            proposalType: "listing_action",
            actionPayload: { action: "create", section: "apps", summary: "Add smoke-test app", fields: { section: "apps", category: "General", name: "AI smoke app", url: "https://example.com/ai-smoke", url_key: "example.com/ai-smoke", published: true } },
            files: [], deploymentStatus: []
          }
        });
        return;
      }
      if (body.action === "apply") {
        const row = { id: "22222222-2222-4222-8222-222222222223", section: "apps", category: "General", name: "AI smoke app", url: "https://example.com/ai-smoke", url_key: "example.com/ai-smoke", published: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ads: 1 };
        mockState.listings.push(row);
        await reply({ ok: true, reply: "Catalogue change completed: CREATE · AI smoke app · Movie Apps.", action: "create", listingId: row.id, proposalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
        return;
      }
      if (body.action === "reject") { await reply({ ok: true }); return; }
      await reply({ error: "Unknown mock AI-agent action." }, 400);
      return;
    }
    await reply({ error: "Unexpected mocked Supabase endpoint." }, 404);
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => { if (failures.length < 12) failures.push("Uncaught page error: " + (error.stack || error.message)); });
  page.on("response", (response) => {
    try {
      if (new URL(response.url()).origin === ORIGIN && response.status() >= 400) {
        failures.push(`Local HTTP ${response.status()}: ${response.url()}`);
      }
    } catch {}
  });
  page.on("requestfailed", (request) => {
    try {
      if (new URL(request.url()).origin === ORIGIN) failures.push("Failed local request: " + request.url());
    } catch {}
  });

  await page.goto(ORIGIN, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#sitesView .card", { timeout: 15000 });
  assert.ok(await page.locator("#sitesView .card").count() > 0, "Website catalog should render");
  const firstWebsiteCard = page.locator("#sitesView .card").first();
  assert.equal(await firstWebsiteCard.evaluate(el => el.tagName), "A", "Movie Website cards should be native links");
  assert.equal(await firstWebsiteCard.getAttribute("target"), "_blank", "Movie Website cards should open in a new tab");
  assert.match(await firstWebsiteCard.getAttribute("href") || "", /^https:\/\//, "Movie Website cards should have a valid HTTPS destination");
  assert.equal(await page.locator("#sitesView .card[title]").count(), 0, "Website cards must not show native hover tooltips with website names");
  const desktopCategorySpacing = await page.locator(".mode-wrap").evaluate(el => ({
    topMargin: parseFloat(getComputedStyle(el).marginTop),
    bottomMargin: parseFloat(getComputedStyle(el).marginBottom),
    gap: parseFloat(getComputedStyle(el).rowGap),
  }));
  assert.ok(desktopCategorySpacing.topMargin <= -70 && desktopCategorySpacing.bottomMargin <= 8 && desktopCategorySpacing.gap <= 6,
    `Desktop category switcher has excess vertical spacing: ${JSON.stringify(desktopCategorySpacing)}`);

  const imageAudit = {};
  imageAudit.desktopWebsites = await auditCardLogos(page, "#sitesView", "Desktop Movie Websites");
  await page.locator('.mode[data-mode="apps"]').click();
  imageAudit.desktopMovieApps = await auditCardLogos(page, "#appsView", "Desktop Movie Apps");
  await page.locator('.mode[data-mode="music"]').click();
  imageAudit.desktopMusicApps = await auditCardLogos(page, "#musicView", "Desktop Music Apps");
  await page.locator('.mode[data-mode="gaming"]').click();
  imageAudit.desktopGaming = await auditCardLogos(page, "#gamingView", "Desktop Gaming Websites", false);
  await page.locator('.mode[data-mode="sites"]').click();
  assert.ok(imageAudit.desktopWebsites.loaded > 0 && imageAudit.desktopMovieApps.loaded > 0 &&
    imageAudit.desktopMusicApps.loaded > 0,
    "Catalog logo assets should load across all core categories: " + JSON.stringify(imageAudit));


  // Scrolling should throttle cinematic effects while the user is moving, then restore them.
  const scrollMove = await page.evaluate(() => {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const current = window.scrollY;
    const next = current < max ? Math.min(max, current + 260) : Math.max(0, current - 260);
    window.scrollTo(0, next);
    return { max, current, next };
  });
  assert.ok(scrollMove.max > 0 && scrollMove.next !== scrollMove.current,
    "The page should move to a different scroll position during the scroll smoke test");
  await page.waitForFunction(() => document.documentElement.classList.contains("is-scrolling"), null, { timeout: 5000 });
  await page.waitForFunction(() => !document.documentElement.classList.contains("is-scrolling"), null, { timeout: 3000 });
  await page.evaluate(() => window.scrollTo(0, 0));

  // Movie search should extract a release year, offer disambiguation, and send the chosen TMDB ID back.
  await page.locator("#q").fill("Dune (2021)");
  await page.locator("#q").press("Enter");
  await page.waitForFunction(() =>
    document.querySelector(".sc-mf-backdrop")?.classList.contains("open") &&
    !!document.querySelector(".sc-mf-candidate")
  );
  assert.equal(movieAvailabilityCalls[0]?.title, "Dune", "Movie title parser should strip a parenthesized year");
  assert.equal(movieAvailabilityCalls[0]?.year, 2021, "Movie title parser should pass the release year");
  await page.locator(".sc-mf-candidate").click();
  await page.waitForFunction(() =>
    document.querySelector(".sc-mf-result .sc-mf-movie-title")?.textContent?.includes("Dune")
  );
  assert.equal(movieAvailabilityCalls[1]?.selectedId, 438631, "Candidate selection should pass the selected title ID");
  assert.equal(movieAvailabilityCalls[1]?.selectedType, "movie", "Candidate selection should preserve the media type");
  await page.locator(".sc-mf-close").click();
  await page.locator("#q").fill("");

  // The admin shortcut should open a PIN gate without changing or blocking the main UI.
  assert.ok(await page.locator("#adminIcon").isVisible(), "Admin icon should render beside the social link");
  await page.locator("#adminIcon").click();
  await page.locator('input[aria-label="Admin PIN"]').waitFor({ timeout: 5000 });
  assert.ok(await page.locator('input[aria-label="Admin PIN"]').isVisible(), "Admin icon should open the PIN gate");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector(".scx-ov")?.hidden === true);
  await page.waitForFunction(() => !document.body.classList.contains("ux-page"));

  // The page module injects and wires the Music Apps tab after the original page scripts.
  await page.locator('.mode[data-mode="music"]').waitFor({ timeout: 15000 });
  await page.locator('.mode[data-mode="apps"]').click();
  await page.waitForFunction(() => {
    const el = document.querySelector(".mode[data-mode='apps']");
    return !!el && el.classList.contains("active");
  });
  assert.ok(await page.locator("#appsView .card").count() > 0, "Movie apps should render");
  assert.equal(await page.locator("#appsView").evaluate(el => el.classList.contains("active")), true,
    "Movie Apps view should be the only active app category");
  assert.equal(await page.locator("#musicView").evaluate(el => el.classList.contains("active")), false,
    "Music Apps view must stay hidden while Movie Apps is selected");
  assert.equal(await page.locator(".view.active").count(), 1,
    "Only one catalogue view should be active at a time");
  assert.ok(await page.locator("#appsView .app-card[data-category='movie']").count() > 0,
    "Movie Apps view should contain movie-category cards only");
  assert.equal(await page.locator("#appsView .app-card[data-category='music']").count(), 0,
    "Music cards must never render in Movie Apps");

  await page.locator('.mode[data-mode="music"]').click();
  await page.waitForFunction(() =>
    window.STREAMCLOUD_ACTIVE_CATEGORY === "music" &&
    document.getElementById("musicView")?.classList.contains("active") &&
    !document.getElementById("appsView")?.classList.contains("active")
  );
  assert.equal(await page.locator("#appsView").evaluate(el => el.classList.contains("active")), false,
    "Movie Apps view must be hidden while Music Apps is selected");
  assert.equal(await page.locator("#musicView").evaluate(el => el.classList.contains("active")), true,
    "Music Apps must have its own active view");
  assert.equal(await page.locator(".view.active").count(), 1,
    "Only the selected Music Apps view should be active");
  assert.ok(await page.locator("#musicView .app-card[data-category='music']").count() > 0,
    "Music Apps view should contain music-category cards");
  assert.equal(await page.locator("#musicView .app-card[data-category='movie']").count(), 0,
    "Movie cards must never render in Music Apps");

  await page.locator('.mode[data-mode="gaming"]').waitFor({ timeout: 8000 });
  await page.locator('.mode[data-mode="gaming"]').click();
  await page.waitForFunction(() => document.querySelector('.mode[data-mode="gaming"]')?.classList.contains("active"));
  assert.equal(await page.locator("#gamingView .card").count(), 1, "Gaming Websites should show the GTA browser-game listing");
  assert.equal(await page.locator("#gamingView .card").first().evaluate(el => el.tagName), "DIV", "Gaming cards should remain detail-modal cards, not external site links");
  await page.locator("#gamingView .card").click();
  await page.waitForFunction(() => document.getElementById("detailModal")?.classList.contains("open"));
  assert.equal(await page.locator("#detailTitle").textContent(), "GTA V Browser Game", "Gaming listing should open its details");
  assert.match(await page.locator("#detailDescription").textContent(), /not an official Rockstar Games service/i, "Gaming listing should show its third-party warning");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.getElementById("detailModal")?.classList.contains("open"));

  const categoryOrder = await page.locator(".mode-switch .mode").evaluateAll(nodes => nodes.map(node => node.dataset.mode));
  assert.equal(categoryOrder.indexOf("tv"), categoryOrder.indexOf("gaming") + 1,
    "TV Apps tab must appear immediately to the right of Gaming Websites");
  await page.locator('.mode[data-mode="tv"]').click();
  await page.waitForFunction(() =>
    window.STREAMCLOUD_ACTIVE_CATEGORY === "tv" &&
    document.getElementById("tvView")?.classList.contains("active") &&
    !document.getElementById("gamingView")?.classList.contains("active")
  );
  assert.equal(await page.locator(".view.active").count(), 1,
    "TV Apps selection should display exactly one catalogue view");
  assert.equal(await page.locator("#tvView .card").count(), 3,
    "TV Apps should render NetMirror, Cricfy TV, and SmartTube");
  const desktopTvText = (await page.locator("#tvView .card").allTextContents()).join(" ");
  for (const name of ["NetMirror", "Cricfy TV", "SmartTube"]) {
    assert.ok(desktopTvText.includes(name), "TV Apps should show " + name);
  }
  assert.equal(await page.locator("#empty").evaluate(el => getComputedStyle(el).display), "none",
    "TV Apps empty state should be hidden when listings exist");

  await page.locator('.mode[data-mode="sites"]').click();
  await page.locator("#q").fill("SmartTube");
  await page.waitForFunction(() => document.getElementById("acList")?.classList.contains("open"));
  assert.ok((await page.locator("#acList").innerText()).includes("TV app"),
    "Autocomplete should include TV Apps listings");
  await page.locator("#acList li[role='option']").first().click();
  await page.waitForFunction(() => window.STREAMCLOUD_ACTIVE_CATEGORY === "tv");
  await page.locator("#q").fill("");

  await page.locator('.mode[data-mode="sites"]').click();
  const search = page.locator("#q");
  await search.fill("Movy");
  await page.waitForFunction(() => document.getElementById("acList")?.classList.contains("open"));
  assert.ok(await page.locator("#acList li[role='option']").count() > 0, "Search autocomplete should return a result");
  await page.locator("#acList li[role='option']").first().click();

  await page.locator("#recsGrid .t-card").first().waitFor({ timeout: 15000 });
  await page.locator('.t-tab[data-type="series"]').click();
  assert.ok(await page.locator("#recsGrid .t-card").count() > 0, "Web-series recommendations should render");
  await page.locator("#recsGrid .t-card").first().click();
  await page.waitForFunction(() => document.getElementById("titleModal")?.classList.contains("open"));
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.getElementById("titleModal")?.classList.contains("open"));

  // Verify the watchlist can add and remove an item without leaving test data behind.
  console.log("Watchlist visibility diagnostic:", await page.evaluate(() => { const b=document.querySelector(".wl-open"), p=b?.parentElement, t=document.querySelector(".catalog-toolbar"); return {button:!!b,buttonDisplay:b&&getComputedStyle(b).display,buttonVisibility:b&&getComputedStyle(b).visibility,buttonRect:b&&b.getBoundingClientRect().toJSON(),parent:p&&{className:p.className,display:getComputedStyle(p).display,rect:p.getBoundingClientRect().toJSON()},toolbar:t&&{display:getComputedStyle(t).display,rect:t.getBoundingClientRect().toJSON()},bodyClass:document.body.className}; }));
  await page.locator(".wl-open").click();
  await page.locator('#wlForm input[name="title"]').fill("StreamCloud automated smoke test");
  await page.locator("#wlSubmit").click();
  assert.ok(await page.locator("#wlList").getByText("StreamCloud automated smoke test").count() > 0, "Watchlist should add an item");
  await page.locator("#wlList li").filter({ hasText: "StreamCloud automated smoke test" }).locator('[data-act="del"]').click();
  await page.locator("#wlList li").filter({ hasText: "StreamCloud automated smoke test" }).locator('[data-act="del"]').click();
  assert.equal(await page.locator("#wlList").getByText("StreamCloud automated smoke test").count(), 0, "Watchlist should delete the test item");
  await page.locator("#wlModal .wl-x").click();
  await page.waitForFunction(() => document.getElementById("wlModal")?.classList.contains("open") !== true);

  // Exercise the simplified StreamCloud admin workspaces using a mocked backend.
  await page.locator("#adminIcon").click();
  await page.locator('input[aria-label="Admin PIN"]').fill("smoke-pin");
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.getByRole("button", { name: "Find verified metadata" }).waitFor({ timeout: 8000 });
  await page.locator(".ux-l1 .ux-c").first().waitFor({ timeout: 5000 });
  assert.ok(await page.locator(".ux-l1 .ux-c").count() >= 4, "Admin should expose the four simplified workspaces");
  assert.ok(await page.locator(".ux-l1 .ux-c").filter({ hasText: "Movies & Series" }).count() === 1, "Movie/series lookup should have a dedicated workspace");
  assert.ok(await page.locator(".ux-l1 .ux-c").filter({ hasText: "All Cards" }).count() === 1, "All Cards should be a dedicated workspace");
  assert.ok(await page.locator(".ux-l1 .ux-c").filter({ hasText: "StreamCloud AI" }).count() === 1, "AI chatbot should be a dedicated workspace");
  assert.doesNotMatch(await page.locator(".scx-ov").innerText(), /Gemini|GroqCloud|OpenAI GPT|Anthropic|DeepSeek|OpenRouter|Cloudflare Workers AI/i, "Admin UI should not expose AI-provider branding");
  assert.equal(await page.locator(".ux-themebtn").isVisible().catch(() => false), false, "The admin workspace should keep its StreamCloud dark styling without a theme toggle");

  await clickAdminFeature(page, "Movies & Series", "Movies & Series");
  await page.getByLabel("Movie / web-series title").fill("Example Film");
  await page.locator('.scx-grid input[type="number"]').fill("2024");
  await page.getByRole("button", { name: "Find verified metadata" }).click();
  await page.getByText("Verified test synopsis.").waitFor({ timeout: 8000 });
  assert.ok(mockState.calls.some((x) => x.mode === "title-lookup" && x.title === "Example Film"), "Movies & Series should use the server-side verified metadata lookup");
  assert.ok(mockState.calls.some((x) => x.mode === "title-lookup" && x.aiProvider === "auto"), "Movie/series lookup should keep provider routing server-side");
  await page.getByRole("button", { name: "Use this title in Add item" }).click();
  assert.ok(await page.locator("input.scx-in").evaluateAll((els) => els.some((el) => el.value === "Example Film")), "Verified movie metadata should transfer to the add form for review");
  assert.equal(await page.locator('select[aria-label*="provider" i]').count(), 0, "Title lookup should not expose provider selectors");
  
  await clickAdminFeature(page, "All Cards", "All Cards");
  await page.getByText("Edit and arrange cards").waitFor({ timeout: 8000 });

  // Verify Add Cards: choose a category, inspect AI metadata and verified assets,
  // explicitly confirm, persist to the DB mock and route the item into that category.
  await page.getByRole("tab", { name: "Add Cards", exact: true }).click();
  await page.locator('select[aria-label="Add card category"]').selectOption("tv");
  await page.getByLabel("Official website / app-store page (needed for automatic logo detection)").fill("https://example.com/tv-player");
  await page.getByLabel("Direct APK / XAPK download URL").fill("https://example.com/tv-player.apk");
  await page.getByRole("button", { name: "AI Detect & Preview" }).click();
  await page.getByText("Official logo verified").waitFor({ timeout: 8000 });
  await page.getByText("Direct package verified").waitFor({ timeout: 8000 });
  assert.ok(mockState.calls.some((x) => x.section === "tv" && x.downloadUrl === "https://example.com/tv-player.apk"),
    "AI detection should send the selected TV Apps category and direct package URL");
  await page.getByLabel("Card name").fill("TV Smoke App");
  // Simulate editing the package URL after AI detection. Confirm must re-check
  // this latest review value, including CDN URLs without a .apk filename suffix.
  const latestPackageUrl = "https://cdn.example.com/download?id=tv-player";
  await page.getByLabel("Direct APK / XAPK URL").fill(latestPackageUrl);
  await page.getByRole("button", { name: "Confirm & Publish Card" }).click();
  await page.getByText("Card published in TV Apps.", { exact: false }).waitFor({ timeout: 8000 });
  assert.ok(mockState.calls.some((x) => x.section === "tv" && x.downloadUrl === latestPackageUrl),
    "Confirm should re-run server verification with the latest package URL entered in the review field");
  const addCardCall = mockState.calls.find((x) => x.action === "create" && x.listing?.name === "TV Smoke App");
  assert.ok(addCardCall && addCardCall.requireVerifiedLogo === true && addCardCall.requireVerifiedDownload === true,
    "Publishing an app should require server-side logo and package verification");
  assert.ok(mockState.listings.some((x) => x.name === "TV Smoke App" && x.section === "tv" && x.download_verified),
    "Confirmed Add Cards should persist a verified TV App row");
  await page.locator('#tvView .app-card[data-name="tv smoke app"]').waitFor({ state: "attached", timeout: 8000 });
  await page.getByRole("tab", { name: "Manage Cards", exact: true }).click();

  await page.locator('select[aria-label="Card category"]').selectOption("sites");
  await page.locator('select[aria-label="Select card"] option').filter({ hasText: "Smoke test listing" }).waitFor({ state: "attached", timeout: 8000 });
  await page.locator('select[aria-label="Select card"]').selectOption({ label: "Smoke test listing" });
  const descField = page.locator('textarea.scx-in').first();
  await descField.fill("Updated by All Cards smoke test");
  await page.getByRole("button", { name: "Save card changes", exact: true }).click();
  await page.getByText("Saved to the database. Changes apply to visitors after the page refreshes.").waitFor({ timeout: 8000 });
  const siteKey = "db:" + mockListingId;
  assert.equal(mockState.settings.content.overrides[siteKey].description, "Updated by All Cards smoke test", "All Cards should persist catalog card edits through Supabase site settings");
  let smokeCard = page.locator(".scx-order-row").filter({ hasText: "Smoke test listing" });
  await smokeCard.getByRole("button", { name: "Hide", exact: true }).click();
  await page.getByText("Saved to the database. Changes apply to visitors after the page refreshes.").waitFor({ timeout: 8000 });
  assert.ok(mockState.settings.content.hidden.includes(siteKey), "All Cards should be able to hide a card");
  smokeCard = page.locator(".scx-order-row").filter({ hasText: "Smoke test listing" });
  page.once("dialog", (dialog) => dialog.accept());
  await smokeCard.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByText("Card removed from the public catalog.", { exact: true }).waitFor({ timeout: 8000 });
  assert.ok(mockState.settings.content.deleted.includes(siteKey), "All Cards should be able to remove a card from the public catalog");

  await clickAdminFeature(page, "StreamCloud AI", "StreamCloud AI");
  await page.locator(".sc-agent-compose textarea").waitFor({ timeout: 8000 });
  await page.getByRole("button", { name: "Refresh status" }).click();
  await page.getByText("AI ready").waitFor({ timeout: 8000 });
  const task = "Add an app called AI smoke app in Movie Apps with URL https://example.com/ai-smoke";
  await page.locator(".sc-agent-compose textarea").fill(task);
  await page.getByRole("button", { name: "Plan changes" }).click();
  await page.getByText("CATALOG ACTION", { exact: false }).waitFor({ timeout: 8000 });
  assert.ok(mockState.agentCalls.some((x) => x.action === "plan" && x.message === task), "AI should prepare a reviewable catalogue action");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Apply changes", exact: true }).click();
  await page.getByText(/Catalogue change completed: CREATE/, { timeout: 8000 }).waitFor();
  assert.ok(mockState.agentCalls.some((x) => x.action === "apply"), "Catalogue write actions must require the Apply confirmation");
  assert.ok(mockState.listings.some((x) => x.name === "AI smoke app"), "The AI Apply action should update the mocked catalogue");

  await page.locator(".ux-l1 .ux-c").filter({ hasText: "Log out" }).click();
  await page.waitForFunction(() => document.querySelector(".scx-ov")?.hidden === true, { timeout: 8000 });
  assert.equal(await page.evaluate(() => sessionStorage.getItem("streamcloud-admin-session")), null, "Leaving the admin panel should immediately clear the local admin session");
  assert.ok(mockState.calls.some((x) => x.action === "logout"), "Admin exit should request server-side session revocation");

  await context.close();

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  mobile.on("pageerror", (error) => { if (failures.length < 12) failures.push("Mobile uncaught page error: " + (error.stack || error.message)); });
  await mobile.goto(ORIGIN, { waitUntil: "domcontentloaded" });
  await mobile.waitForSelector("#sitesView .card", { timeout: 15000 });
  const mobileCategorySpacing = await mobile.locator(".mode-wrap").evaluate(el => ({
    topMargin: parseFloat(getComputedStyle(el).marginTop),
    bottomMargin: parseFloat(getComputedStyle(el).marginBottom),
    gap: parseFloat(getComputedStyle(el).rowGap),
  }));
  assert.ok(mobileCategorySpacing.topMargin <= -55 && mobileCategorySpacing.bottomMargin <= 8 && mobileCategorySpacing.gap <= 6,
    `Mobile category switcher has excess vertical spacing: ${JSON.stringify(mobileCategorySpacing)}`);
  await auditCardLogos(mobile, "#sitesView", "Mobile Movie Websites");
  await mobile.evaluate(() => window.scrollTo({ top: 260, behavior: "instant" }));
  await mobile.waitForFunction(() => document.documentElement.classList.contains("is-scrolling"), null, { timeout: 2000 });
  await mobile.waitForFunction(() => !document.documentElement.classList.contains("is-scrolling"), null, { timeout: 3000 });
  const dimensions = await mobile.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
  }));
  assert.ok(dimensions.content <= dimensions.viewport + 1, `Mobile layout overflows horizontally: ${JSON.stringify(dimensions)}`);
  const websiteCardSizes = await mobile.evaluate(() => {
    const cards = [...document.querySelectorAll("#sitesView .track > .card")];
    const heights = cards.map(card => card.getBoundingClientRect().height);
    const widths = cards.map(card => card.getBoundingClientRect().width);
    return {
      count: cards.length,
      minHeight: Math.min(...heights),
      maxHeight: Math.max(...heights),
      minWidth: Math.min(...widths),
      imageCards: cards.filter(card => {
        const image = card.querySelector("img");
        return image && image.getBoundingClientRect().height > 60;
      }).length,
    };
  });
  assert.ok(websiteCardSizes.count > 0 && websiteCardSizes.minWidth >= 120,
    `Mobile website cards are too small: ${JSON.stringify(websiteCardSizes)}`);
  assert.ok(websiteCardSizes.minHeight >= 160,
    `Mobile website cards collapsed instead of showing their full image and details: ${JSON.stringify(websiteCardSizes)}`);
  assert.ok(websiteCardSizes.maxHeight - websiteCardSizes.minHeight <= 3,
    `Mobile website cards should have consistent heights: ${JSON.stringify(websiteCardSizes)}`);
  await mobile.locator('.mode[data-mode="apps"]').click();
  await mobile.waitForSelector("#appsView .app-card", { timeout: 15000 });
  await mobile.waitForFunction(() =>
    document.getElementById("appsView")?.classList.contains("active") &&
    !document.getElementById("musicView")?.classList.contains("active")
  );
  assert.equal(await mobile.locator(".view.active").count(), 1,
    "Mobile Movie Apps selection should display exactly one category view");
  assert.equal(await mobile.locator("#appsView .app-card[data-category='music']").count(), 0,
    "Mobile Movie Apps must not contain Music Apps cards");
  const appCardSizes = await mobile.evaluate(() => {
    const cards = [...document.querySelectorAll("#appsView .track > .app-card")];
    const heights = cards.map(card => card.getBoundingClientRect().height);
    const widths = cards.map(card => card.getBoundingClientRect().width);
    return { count: cards.length, minHeight: Math.min(...heights), maxHeight: Math.max(...heights), minWidth: Math.min(...widths) };
  });
  assert.ok(appCardSizes.count > 0 && appCardSizes.minWidth >= 120,
    `Mobile app cards are too small: ${JSON.stringify(appCardSizes)}`);
  assert.ok(appCardSizes.maxHeight - appCardSizes.minHeight <= 3,
    `Mobile app cards should have consistent heights: ${JSON.stringify(appCardSizes)}`);
  await auditCardLogos(mobile, "#appsView", "Mobile Movie Apps");
  const mobileAppDownloads = await mobile.evaluate(() =>
    [...document.querySelectorAll("#appsView .track > .app-card")].map(card => {
      const button = card.querySelector(".movie-card-actions .download-link");
      const style = button ? getComputedStyle(button) : null;
      const cardRect = card.getBoundingClientRect();
      const buttonRect = button ? button.getBoundingClientRect() : null;
      return {
        name: card.dataset.name,
        visible: !!button && !!style && style.display !== "none" &&
          style.visibility !== "hidden" && Number(style.opacity) > 0 &&
          button.getClientRects().length > 0,
        insideCard: !!buttonRect && buttonRect.top >= cardRect.top - 1 &&
          buttonRect.bottom <= cardRect.bottom + 1,
        width: buttonRect ? buttonRect.width : 0
      };
    })
  );
  assert.ok(mobileAppDownloads.length > 0 &&
    mobileAppDownloads.every(item => item.visible && item.insideCard && item.width >= 90),
    `Every mobile Movie App card should show its Download action inside the card: ${JSON.stringify(mobileAppDownloads)}`);
  await mobile.locator('.mode[data-mode="music"]').click();
  await mobile.waitForFunction(() =>
    document.getElementById("musicView")?.classList.contains("active") &&
    !document.getElementById("appsView")?.classList.contains("active")
  );
  assert.equal(await mobile.locator(".view.active").count(), 1,
    "Mobile Music Apps selection should display exactly one category view");
  assert.equal(await mobile.locator("#musicView .app-card[data-category='movie']").count(), 0,
    "Mobile Music Apps must not contain Movie Apps cards");
  await auditCardLogos(mobile, "#musicView", "Mobile Music Apps");
  const youtify = mobile.locator('#musicView .app-card[data-name="youtify"] .download-link');
  await youtify.waitFor({ state: "visible" });
  assert.match(await youtify.innerText(), /Download XAPK/i, "Youtify should identify its package as XAPK instead of APK");
  assert.equal(await youtify.getAttribute("data-direct-download"), "true", "Youtify's direct file link should be marked explicitly");
  await mobile.locator('.mode[data-mode="gaming"]').click();
  await mobile.waitForFunction(() => document.getElementById("gamingView")?.classList.contains("active"));
  await mobile.locator('.mode[data-mode="tv"]').click();
  await mobile.waitForFunction(() =>
    document.getElementById("tvView")?.classList.contains("active") &&
    !document.getElementById("gamingView")?.classList.contains("active")
  );
  assert.equal(await mobile.locator(".view.active").count(), 1,
    "Mobile TV Apps selection should display exactly one category view");
  assert.equal(await mobile.locator("#tvView .card").count(), 3,
    "Mobile TV Apps should render all three TV app cards");
  const mobileTvText = (await mobile.locator("#tvView .card").allTextContents()).join(" ");
  for (const name of ["NetMirror", "Cricfy TV", "SmartTube"]) {
    assert.ok(mobileTvText.includes(name), "Mobile TV Apps should show " + name);
  }
  await mobile.setViewportSize({ width: 320, height: 720 });
  const narrowLayout = await mobile.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
    searchRight: document.getElementById("search").getBoundingClientRect().right,
    tabRight: Math.max(...[...document.querySelectorAll(".category-panel .mode")].map(el => el.getBoundingClientRect().right))
  }));
  assert.ok(narrowLayout.content <= narrowLayout.viewport + 1,
    "320px mobile layout must not overflow horizontally: " + JSON.stringify(narrowLayout));
  assert.ok(narrowLayout.searchRight <= narrowLayout.viewport + 1 && narrowLayout.tabRight <= narrowLayout.viewport + 1,
    "Search and category tabs must fit inside a 320px viewport: " + JSON.stringify(narrowLayout));
  await mobile.close();

  if (failures.length) throw new Error(failures.join("\n"));
  console.log("StreamCloud browser smoke test passed: catalog tabs, autocomplete, movie search year parsing and ambiguity selection, recommendations/modal, watchlist CRUD, AI Studio title lookup, site controls, mobile width, and local requests.");
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
}
