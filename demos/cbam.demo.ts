import { join } from "node:path";
import { defineDemo } from "@plaintake/scenario";

/**
 * CBAM Records, v2: the problem and its cost, the job end to end, the free 45 days and the
 * paywall, then the price against that cost. About 85 seconds.
 *
 * Recorded against the local build served by `demos/stage.mjs` (http://localhost:8811), with
 * fresh local D1s, the localhost-only fake Google picker (FAKE_GOOGLE=1) and the localhost-only
 * test dates: day 1 of the vault is 4 Jan 2027 (CBAM_TEST_TODAY), and the `day-46` step moves it
 * to 18 Feb 2027 by POSTing to the stage's `/__demo/day/46`, which restarts wrangler on the same
 * databases.
 *
 * Pinned clock: nothing on screen shows the real date. The browser clock is fixed to the test day
 * (`page.clock.setFixedTime`), and the one server value that still uses the real clock, a saved
 * check's `saved_at`, is rewritten to the test day in the API responses the page receives
 * (`page.route`, this recording only; the app and its database are not changed).
 *
 * The opening and closing slides are static pages in demos/slides, served by the stage. Every
 * number on them is from research/wtp/cbam.md, section 4, re-checked against its source on
 * 4 December 2026, and each carries its source line. The narration never says "you are liable",
 * never gives a fine for missing the monthly check (the £500 is for not keeping records), and
 * quotes no broker prices or hours saved.
 *
 * Everything else on screen is invented: Sam Taylor (the fake Google account) and the imports,
 * which are the calculator's "fake sample" rows (assets/cbam-imports.csv, every row says so).
 * Billing is not configured locally, so the plan isn't on sale and nothing is charged or faked.
 *
 * Subtitles are written as captions; the voice reads them through `pronunciations` below (see
 * demos/README.md for how each one was checked).
 */

const ASSETS = join(import.meta.dirname, "assets");
let base = "http://localhost:8811";

/** The test days, as the browser sees them. Day 1 matches CBAM_TEST_TODAY in demos/stage.mjs. */
const DAY_1 = "2027-01-04";
const DAY_46 = "2027-02-18";
const at = (day: string, time: string) => new Date(`${day}T${time}:00Z`);

export default defineDemo({
  schema: "agent-demo.scenario/v1",
  id: "cbam-v2",
  title: "CBAM Records: what the UK CBAM check asks of importers, and what the vault costs",
  language: "en",
  viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light",
  reducedMotion: "reduce",

  pronunciations: {
    "app.plainlab.dev": "app dot plain lab dot dev",
    "1 January 2027": "the first of January, twenty twenty seven",
    "1 March 2028": "the first of March, twenty twenty eight",
    PlainLab: "Plain Lab",
    CBAM: "C BAM",
    HMRC: "H M R C",
    CSV: "C S V",
    Records: "reckerds",
    Oremly: "Orrem-lee",
    Dubrink: "Doo-brink",
    "1,990": "one thousand, nine hundred and ninety pounds",
    "50,000": "fifty thousand pounds",
    "149": "a hundred and forty-nine pounds",
    "500": "five hundred pounds",
    "19": "nineteen pounds",
    "80": "eighty percent",
  },

  speech: { speed: 1.2 },

  camera: { maxZoom: 1.2, margin: 0.6, minDwellMs: 1_000 },

  // From day 46, recording a check is a 402 from the API, which Chromium logs as a failed resource.
  allowedConsoleErrors: [
    "Failed to load resource: the server responded with a status of 402 (Payment Required)",
  ],

  async warmup({ page, demo, baseURL }) {
    base = baseURL;
    await page.clock.setFixedTime(at(DAY_1, "09:30"));
    // A saved check's time comes from the server's real clock; show it on the test day instead.
    await page.route("**/cbam/api/**", async (route) => {
      const response = await route.fetch();
      if (!(response.headers()["content-type"] ?? "").includes("application/json")) return route.fulfill({ response });
      const body = (await response.text()).replace(/"saved_at":"\d{4}-\d\d-\d\dT[^"]*"/g, `"saved_at":"${DAY_1}T09:42:00.000Z"`);
      return route.fulfill({ response, body });
    });
    await page.goto(`${baseURL}/__demo/slides/cbam-problem.html`, { waitUntil: "load" });
    await demo.waitFor({
      id: "slide-ready",
      title: "The problem slide is up",
      timeoutMs: 30_000,
      until: () => page.locator("#n3").waitFor({ state: "visible", timeout: 0 }),
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
  },

  async run({ page, demo }) {
    const nav = (name: string) => page.locator(".app-tabs a").filter({ hasText: name }).first();
    // Slide steps declare no target: the camera stays on the whole 1920x1080 slide (a zoom crops
    // the side cards), and the card being read is lit by the URL hash instead.
    const highlight = (id: string) => page.evaluate((h) => { location.hash = h; }, id);

    await demo.chapter("The problem");

    await demo.step({
      id: "cost-check",
      title: "£50,000 in 12 months, checked every month",
      subtitle: "From 1 January 2027, importers check on the 1st of every month: £50,000 of CBAM goods in 12 months?",
      holdMs: 400,
      run: () => highlight("n1"),
    });

    await demo.step({
      id: "cost-records",
      title: "£500 fixed penalty for not keeping records",
      subtitle: "Not keeping CBAM records can mean a £500 fixed penalty.",
      holdMs: 400,
      run: () => highlight("n2"),
    });

    await demo.step({
      id: "cost-most-below",
      title: "Over 80% fall below the threshold",
      subtitle: "HMRC estimates over 80% of otherwise affected importers fall below the threshold.",
      holdMs: 600,
      run: () => highlight("n3"),
    });

    await demo.step({
      id: "launcher",
      title: "PlainLab sign-in",
      subtitle: "Start at app.plainlab.dev.",
      holdMs: 300,
      run: async () => {
        await page.goto(`${base}/`, { waitUntil: "load" });
        await page.locator("#google").waitFor({ state: "visible" });
      },
    });

    await demo.step({
      id: "google",
      title: "Continue with Google",
      subtitle: "Sign in once with Google, for every PlainLab tool.",
      holdMs: 300,
      target: page.locator("#google"),
      action: "click",
      run: async () => {
        await page.locator("#google").click();
        await page.getByRole("button", { name: /^Sam Taylor/ }).waitFor();
      },
    });

    const sam = page.getByRole("button", { name: /^Sam Taylor/ });
    await demo.step({
      id: "pick-account",
      title: "Pick the Google account",
      subtitle: "A stand-in picker, on this test build.",
      holdMs: 300,
      target: sam,
      action: "click",
      run: async () => {
        await sam.click();
        await page.locator('[data-app="cbam"] button[data-start]').waitFor({ state: "visible" });
      },
    });

    const start = page.locator('[data-app="cbam"] button[data-start]');
    await demo.step({
      id: "start",
      title: "Start free",
      subtitle: "Start free: 45 days, everything unlocked.",
      holdMs: 300,
      target: start,
      action: "click",
      run: async () => {
        await start.click();
        await page.waitForFunction(() => location.pathname.startsWith("/cbam") && location.hash === "#/log");
        await page.locator("#plan-note").filter({ hasText: "45 days left" }).waitFor();
      },
    });

    const upload = page.locator('#main a[href="#/import"]').first();
    await demo.step({
      id: "upload",
      title: "Upload the imports CSV",
      subtitle: "Upload your imports as a CSV.",
      holdMs: 300,
      target: upload,
      action: "click",
      run: async () => {
        await upload.click();
        await page.locator("#csv-file").waitFor({ state: "attached" });
        await page.locator("#csv-file").setInputFiles(join(ASSETS, "cbam-imports.csv"));
        await page.locator("#upload-form button[type=submit]").click();
        await page.getByText("10 rows can be added").first().waitFor();
      },
    });

    const add = page.getByRole("button", { name: "Add 10 rows to the log" });
    await demo.step({
      id: "add-rows",
      title: "Add the rows",
      subtitle: "Add the ten rows to the log.",
      holdMs: 300,
      target: add,
      action: "click",
      run: async () => {
        await add.click();
        await page.getByText("Added 10 rows.").first().waitFor();
      },
    });

    const check = page.locator("#res-h").locator("xpath=..");
    await demo.step({
      id: "vault-check",
      title: "The monthly check",
      subtitle: "The monthly check, as of 1 March 2028. General information, not tax advice.",
      holdMs: 600,
      target: check,
      action: "point",
      run: async () => {
        await page.locator("#asof").fill("2028-03-01");
        await page.locator("#asof-form button[type=submit]").click();
        await page.getByText(/Monthly check (on|for) 1 March 2028/).first().waitFor();
      },
    });

    const recordVault = page.getByRole("button", { name: "Record this check" });
    await demo.step({
      id: "vault-record",
      title: "Record this check",
      subtitle: "Record it; a saved check can't be changed.",
      holdMs: 400,
      target: recordVault,
      action: "click",
      run: async () => {
        await recordVault.click();
        await page.getByText("Check recorded:").first().waitFor();
      },
    });

    await demo.step({
      id: "saved-checks",
      title: "Saved checks",
      subtitle: "Saved checks keeps each one, with its rows and the time.",
      holdMs: 1_000,
      // The whole page, so the camera zooms out and the saved check's row is never cropped.
      target: page.locator("#main"),
      action: "point",
      run: async () => {
        await nav("Saved checks").click();
        await page.getByText("1 saved check").first().waitFor();
      },
    });

    await demo.step({
      id: "day-46",
      title: "Day 46",
      subtitle: "On day 46, the free days end.",
      holdMs: 400,
      target: nav("Import log"),
      action: "click",
      run: async () => {
        const r = await fetch(`${base}/__demo/day/46`, { method: "POST" });
        if (!r.ok) throw new Error(`could not move to day 46: ${r.status} ${await r.text()}`);
        await page.clock.setFixedTime(at(DAY_46, "09:30"));
        await nav("Import log").click();
        await page.locator("#plan-note").filter({ hasText: "free days ended" }).waitFor();
      },
    });

    await demo.step({
      id: "paywall",
      title: "A new check asks for the plan",
      subtitle: "A new check now asks for the £19 a month plan.",
      holdMs: 300,
      target: recordVault,
      action: "click",
      run: async () => {
        await recordVault.click();
        await page.locator("#pw-h").waitFor();
      },
    });

    await demo.step({
      id: "not-on-sale",
      title: "Not available to buy yet",
      subtitle: "Plans aren't on sale yet; nothing is charged.",
      holdMs: 400,
      target: page.locator("#pay-slot"),
      action: "point",
      run: () => page.locator("#plans-off").waitFor(),
    });

    await demo.step({
      id: "price-ours",
      title: "£19 a month",
      subtitle: "CBAM Records is £19 a month.",
      // Pointing at the whole page first zooms the camera out, so the slide is never cropped.
      target: page.locator("body"),
      action: "point",
      holdMs: 400,
      run: async () => {
        await page.goto(`${base}/__demo/slides/cbam-price.html#n1`, { waitUntil: "load" });
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
      },
    });

    await demo.step({
      id: "price-theirs",
      title: "Oremly £149 a month, Dubrink Starter £1,990 a year",
      subtitle: "Oremly's full platform is £149 a month; Dubrink Starter, £1,990 a year.",
      holdMs: 600,
      run: () => highlight("n2"),
    });

    await demo.step({
      id: "price-caveat",
      title: "Price only, and the arithmetic is ours",
      subtitle: "Those do much more. This tool only checks the threshold and keeps records. Arithmetic is ours.",
      holdMs: 600,
      run: () => highlight("none"),
    });

    await demo.step({
      id: "price-recall",
      title: "Against the cost of not keeping records",
      subtitle: "Against a £500 fixed penalty for not keeping CBAM records.",
      holdMs: 800,
      run: () => page.waitForTimeout(150),
    });
  },
});
