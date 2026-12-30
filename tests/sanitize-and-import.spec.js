const { test, expect } = require("@playwright/test");

function baseExport(overrides = {}) {
  const cfg = {
    teams: 12,
    slot: 3,
    scoring: "ppr",
    qb: 1,
    rb: 2,
    wr: 2,
    te: 1,
    flex: 1,
    k: 1,
    dst: 1,
    bn: 6,
    names: ["Alpha", "Bravo"],
    ...(overrides.cfg || {}),
  };
  return {
    cfg,
    players: overrides.players || [
      { id: 1, name: "Ja'Marr Chase", pos: "WR", team: "CIN", tier: 1, adp: 1 },
      { id: 2, name: "Bijan Robinson", pos: "RB", team: "ATL", tier: 1, adp: 2 },
    ],
    picks: overrides.picks || [],
    viewTeam: overrides.viewTeam ?? 3,
    started: overrides.started ?? true,
    savedAt: overrides.savedAt ?? Date.now(),
  };
}

async function bootStarted(page) {
  await page.goto("/");
  await page.locator("#setupSave").click();
  await expect(page.locator("#setupModal")).toBeHidden();
}

test.describe("sanitizeState", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("keeps sanitizeState and rejects incomplete payloads", async ({ page }) => {
    const result = await page.evaluate(() => ({
      hasSanitizer: typeof sanitizeState === "function",
      missing: sanitizeState(null),
      noCfg: sanitizeState({ players: [] }),
      noPlayers: sanitizeState({ cfg: { teams: 12 } }),
    }));
    expect(result.hasSanitizer).toBe(true);
    expect(result.missing).toBeNull();
    expect(result.noCfg).toBeNull();
    expect(result.noPlayers).toBeNull();
  });

  test("clamps league size, slot, and lineup so a huge save cannot freeze the board", async ({ page }) => {
    const cleaned = await page.evaluate((raw) => sanitizeState(raw), baseExport({
      cfg: {
        teams: 100000,
        slot: 999,
        scoring: "ppr",
        qb: 99,
        rb: 99,
        wr: 99,
        te: 99,
        flex: 99,
        k: 9,
        dst: 9,
        bn: 99,
        names: Array.from({ length: 50 }, (_, i) => "TeamNameThatIsWayTooLongForTheCap" + i),
      },
      picks: Array.from({ length: 5000 }, (_, i) => i + 1),
      players: Array.from({ length: 2500 }, (_, i) => ({
        id: i + 1,
        name: "Player " + i,
        pos: i % 2 ? "WR" : "RB",
        team: "FA",
        adp: i + 1,
        tier: 1,
      })),
    }));

    expect(cleaned.cfg.teams).toBe(16);
    expect(cleaned.cfg.slot).toBe(16);
    expect(cleaned.cfg.qb).toBe(3);
    expect(cleaned.cfg.rb).toBe(4);
    expect(cleaned.cfg.wr).toBe(4);
    expect(cleaned.cfg.te).toBe(2);
    expect(cleaned.cfg.flex).toBe(3);
    expect(cleaned.cfg.k).toBe(1);
    expect(cleaned.cfg.dst).toBe(1);
    expect(cleaned.cfg.bn).toBe(10);
    expect(cleaned.cfg.names).toHaveLength(16);
    expect(cleaned.cfg.names[0].length).toBeLessThanOrEqual(40);
    expect(cleaned.players).toHaveLength(2000);
    expect(cleaned.picks.length).toBeLessThanOrEqual(16 * (3 + 4 + 4 + 2 + 3 + 1 + 1 + 10));
  });

  test("resets out-of-range scoring and drops unknown positions", async ({ page }) => {
    const cleaned = await page.evaluate((raw) => sanitizeState(raw), baseExport({
      cfg: { scoring: "javascript:alert(1)", teams: 2, slot: 0 },
      players: [
        { id: 1, name: "Keep", pos: "QB", team: "BUF", adp: 1 },
        { id: 2, name: "<img src=x onerror=alert(1)>", pos: "XX", team: "FA", adp: 2 },
        { id: 3, name: "Also keep", pos: "DST", team: "DEN", adp: 3 },
      ],
    }));
    expect(cleaned.cfg.scoring).toBe("ppr");
    expect(cleaned.cfg.teams).toBe(4);
    expect(cleaned.cfg.slot).toBe(1);
    expect(cleaned.players.map((p) => p.pos)).toEqual(["QB", "DST"]);
    expect(cleaned.players[0].name).toBe("Keep");
  });

  test("coerces names to strings so markup cannot survive as HTML", async ({ page }) => {
    const cleaned = await page.evaluate((raw) => sanitizeState(raw), baseExport({
      players: [
        { id: 1, name: "<img src=x onerror=window.__xss=1>", pos: "WR", team: "<script>", adp: 1 },
      ],
      cfg: { names: ["<img src=x onerror=window.__xss=1>"] },
    }));
    expect(typeof cleaned.players[0].name).toBe("string");
    expect(cleaned.players[0].name).toContain("<img");
    expect(cleaned.cfg.names[0]).toContain("<img");
  });
});

test.describe("import and render", () => {
  test("loading a malicious export does not run script and clamps settings", async ({ page }) => {
    await bootStarted(page);
    await page.evaluate(() => { window.__xss = 0; });

    const payload = baseExport({
      cfg: {
        teams: 50000,
        slot: 40000,
        names: ['<img src=x onerror="window.__xss=1">'],
      },
      players: [
        {
          id: 1,
          name: '<img src=x onerror="window.__xss=1">',
          pos: "WR",
          team: '"><script>window.__xss=1</script>',
          adp: 1,
          tier: 1,
        },
        { id: 2, name: "Safe Player", pos: "RB", team: "ATL", adp: 2, tier: 1 },
      ],
    });

    await page.locator("#loadFile").setInputFiles({
      name: "evil.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(payload)),
    });
    await expect(page.locator("#toast")).toContainText("Draft loaded");

    const state = await page.evaluate(() => ({
      xss: window.__xss,
      teams: S.cfg.teams,
      slot: S.cfg.slot,
      html: document.body.innerHTML,
      text: document.body.innerText,
    }));
    expect(state.xss).toBe(0);
    expect(state.teams).toBe(16);
    expect(state.slot).toBe(16);
    expect(state.html).not.toContain("<img src=x");
    expect(state.text).toContain("<img src=x");

    await page.locator("#btnBoard").click();
    const cells = await page.locator("#board td").count();
    expect(cells).toBe(16 * (1 + 2 + 2 + 1 + 1 + 1 + 1 + 6));
  });

  test("CSV import still replaces the player pool", async ({ page }) => {
    await bootStarted(page);
    await page.locator("#btnImport").click();
    const rows = ["Player,Pos,Team,RK"];
    for (let i = 1; i <= 24; i++) rows.push(`Import Player ${i},WR,FA,${i}`);
    await page.locator("#csvText").fill(rows.join("\n"));
    await page.locator("#importGo").click();
    await expect(page.locator("#toast")).toContainText("Imported 24 players");
    await expect(page.locator("#playersTable")).toContainText("Import Player 1");
  });
});

test.describe("accessibility", () => {
  test("every form label is tied to a control and search has a name", async ({ page }) => {
    await page.goto("/");
    const unlabeled = await page.evaluate(() => {
      const labels = [...document.querySelectorAll("label")];
      return labels
        .filter((lab) => {
          if (lab.htmlFor) return !document.getElementById(lab.htmlFor);
          return !lab.querySelector("input,select,textarea");
        })
        .map((lab) => lab.textContent.trim());
    });
    expect(unlabeled).toEqual([]);

    const requiredIds = [
      "cfgTeams", "cfgSlot", "cfgScoring", "cfgQB", "cfgRB", "cfgWR", "cfgTE",
      "cfgFLEX", "cfgK", "cfgDST", "cfgBN", "addName", "addPos", "addTeam", "addAdp",
      "search", "csvFile", "csvText", "loadFile",
    ];
    for (const id of requiredIds) {
      const name = await page.locator("#" + id).evaluate((el) => {
        if (el.labels && el.labels.length) return el.labels[0].textContent.trim();
        return el.getAttribute("aria-label") || "";
      });
      expect(name, id + " should have an accessible name").not.toEqual("");
    }
  });

  test("keyboard focus is visible on inputs", async ({ page }) => {
    await bootStarted(page);
    await page.locator("#search").click();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator("#search")).toBeFocused();
    const outline = await page.locator("#search").evaluate((el) => {
      const s = getComputedStyle(el);
      return { style: s.outlineStyle, width: s.outlineWidth, visible: el.matches(":focus-visible") };
    });
    expect(outline.visible).toBe(true);
    expect(outline.style).not.toBe("none");
    expect(parseFloat(outline.width)).toBeGreaterThan(0);
  });

  test("modals are native dialogs with a single page h1", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("dialog#setupModal")).toHaveAttribute("open", "");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog#setupModal")).toHaveAttribute("open", "");
    await page.locator("#setupSave").click();
    await page.locator("#btnBoard").click();
    await expect(page.locator("dialog#boardModal")).toHaveAttribute("open", "");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog#boardModal")).not.toHaveAttribute("open", "");
  });
});
