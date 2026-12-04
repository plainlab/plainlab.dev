import { join } from "node:path";
import { defineDemo } from "@plaintake/scenario";

/**
 * CBAM: the free threshold calculator, then the CBAM Records vault and its free 45 days, in about 80 seconds.
 *
 * Recorded against `demos/stage.mjs`: the static site (where the calculator lives) on
 * http://localhost:8812, the app on http://localhost:8811. The stage rewrites the site's links to
 * https://app.plainlab.dev so "Start the vault free" opens the local app; nothing reaches the live one.
 * Day 1 of the vault is 4 Jan 2027 (CBAM_TEST_TODAY, localhost only); the `day-46` step moves it to
 * 18 Feb 2027 by POSTing to the stage's `/__demo/day/46`, which restarts wrangler on the same
 * database inside a narrated step, so the video never sits silent and frozen.
 *
 * All data is the calculator's own "Try fake sample data" (every row says "fake sample").
 * assets/cbam-imports.csv is that sample exported with the calculator's "Export CSV" button: the
 * browser in a recording can't keep a download, so the vault uploads the same file from disk.
 * Billing is not configured locally, so the plan shows "The plan isn't available to buy yet" and
 * nothing is charged or faked.
 *
 * Subtitles are captions; the voice reads them through `pronunciations` (checked against
 * PlainTake's phonemizer, see demos/README.md). The narration says nothing about liability or
 * registration dates; it reads only what the app shows, and says "general information, not tax
 * advice" like every screen does.
 */

const ASSETS = join(import.meta.dirname, "assets");
let base = "http://localhost:8811";

export default defineDemo({
  schema: "agent-demo.scenario/v1",
  id: "cbam",
  title: "UK CBAM threshold check, from free calculator to CBAM Records",
  language: "en",
  viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light",
  reducedMotion: "reduce",

  pronunciations: {
    CBAM: "C BAM",
    HMRC: "H M R C",
    CSV: "C S V",
    PlainLab: "Plain Lab",
    Records: "reckerds",
    "50,000": "fifty thousand pounds",
    "42,600": "forty two thousand six hundred pounds",
    "19": "nineteen pounds",
    "1 March 2028": "the first of March, twenty twenty eight",
    "12-month": "twelve month",
  },

  intro: {
    lines: ["CBAM Records", "For UK importers"],
    narration: "The UK CBAM threshold, checked and kept on file.",
    durationMs: 2_500,
  },

  camera: { maxZoom: 1.35, minDwellMs: 900 },

  // From day 46, recording a check is a 402 from the API, which Chromium logs as a failed resource.
  allowedConsoleErrors: [
    "Failed to load resource: the server responded with a status of 402 (Payment Required)",
  ],

  async warmup({ page, demo, baseURL }) {
    base = baseURL;
    const site = baseURL.replace(/:8811\b/, ":8812");
    await page.goto(`${site}/cbam/calculator/`, { waitUntil: "load" });
    await demo.waitFor({
      id: "calculator-ready",
      title: "The calculator is up",
      timeoutMs: 30_000,
      until: () => page.getByRole("button", { name: "Try fake sample data" }).waitFor({ state: "visible", timeout: 0 }),
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
  },

  async run({ page, demo }) {
    const nav = (name: string) => page.locator("header nav a, nav a").filter({ hasText: name }).first();

    await demo.chapter("The free calculator");

    const sample = page.getByRole("button", { name: "Try fake sample data" });
    await demo.step({
      id: "calc-sample",
      title: "Load fake sample imports",
      subtitle: "The free CBAM calculator needs no account. Load fake sample imports.",
      holdMs: 600,
      target: sample,
      action: "click",
      run: async () => {
        await sample.click();
        await page.locator("#rows-status").filter({ hasText: "Added 10 fake sample imports" }).waitFor();
      },
    });

    const germany = page.getByText("Why: goods originate in the EU (Germany)").first();
    await demo.step({
      id: "calc-not-counting",
      title: "Imports that don't count say why",
      subtitle: "Rows that don't count say why, from HMRC's rules.",
      holdMs: 800,
      target: germany,
      action: "point",
      run: () => germany.evaluate((el) => el.scrollIntoView({ block: "center" })),
    });

    await demo.step({
      id: "calc-result",
      title: "The 12-month check",
      subtitle: "The 12-month check, as of 1 March 2028: £42,600, below £50,000.",
      holdMs: 1_200,
      target: page.locator("#result-card"),
      action: "point",
      run: () => page.locator("#result-card").evaluate((el) => el.scrollIntoView({ block: "center" })),
    });

    const record = page.locator("#record-btn");
    await demo.step({
      id: "calc-record",
      title: "Record the check, export the CSV",
      subtitle: "Record the check, and export a CSV.",
      holdMs: 600,
      target: record,
      action: "click",
      run: async () => {
        // Export first: its status message is up by the imports list, so recording last leaves the
        // result, the record and the vault offer on screen.
        const download = page.waitForEvent("download");
        await page.locator("#export-btn").evaluate((el: HTMLElement) => el.click());
        const file = await download;
        if (!file.suggestedFilename().endsWith(".csv")) throw new Error(`export gave ${file.suggestedFilename()}`);
        await record.scrollIntoViewIfNeeded();
        await record.click();
        await page.locator("#record-status").filter({ hasText: "Recorded:" }).waitFor();
        await page.locator("#vault").waitFor({ state: "visible" });
        await page.locator("#records-region").evaluate((el) => el.scrollIntoView({ block: "start" }));
      },
    });

    await demo.chapter("CBAM Records");

    const start = page.locator("#vault-start");
    await demo.step({
      id: "vault-start",
      title: "Start the vault free",
      subtitle: "To keep it on file, start the vault free.",
      holdMs: 600,
      target: start,
      action: "click",
      run: async () => {
        await start.scrollIntoViewIfNeeded();
        await start.click();
        await page.waitForURL(/localhost:8811\/cbam\/#\/signup/);
        await page.locator("#auth-form #email").waitFor({ state: "visible" });
      },
    });

    await demo.step({
      id: "signup",
      title: "Create an account",
      subtitle: "Sign up. No card needed.",
      holdMs: 600,
      target: page.locator("#auth-form #email"),
      action: "type",
      run: async () => {
        await page.locator("#email").fill("dana@harbourfixings.example.com");
        await page.locator("#password").fill("demo password 2027");
        await page.locator("#auth-form button[type=submit]").click();
        await page.waitForFunction(() => location.hash === "#/log");
        await page.locator("#plan-note").waitFor({ state: "visible" });
      },
    });

    await demo.step({
      id: "free-days",
      title: "45 free days",
      subtitle: "45 free days, with every feature unlocked.",
      holdMs: 800,
      target: page.locator("#plan-note"),
      action: "point",
      run: () => page.locator("#plan-note").filter({ hasText: "45 days left" }).waitFor(),
    });

    const upload = page.locator('#main a[href="#/import"]').first();
    await demo.step({
      id: "upload",
      title: "Upload the calculator's CSV",
      subtitle: "Upload the calculator's CSV, and check the rows.",
      holdMs: 600,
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
      subtitle: "Add all ten to the log.",
      holdMs: 600,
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
      title: "The same monthly check",
      subtitle: "The same rules as the calculator. General information, not tax advice.",
      holdMs: 1_000,
      target: check,
      action: "point",
      run: async () => {
        await page.locator("#asof").fill("2028-03-01");
        await page.locator("#asof-form button[type=submit]").click();
        await page.getByText("Monthly check for 1 March 2028").first().waitFor();
      },
    });

    const recordVault = page.getByRole("button", { name: "Record this check" });
    await demo.step({
      id: "vault-record",
      title: "Record this check",
      subtitle: "Record this check. It can't be changed later.",
      holdMs: 800,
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
      subtitle: "Saved checks keeps each one, with its rows.",
      holdMs: 1_000,
      target: nav("Saved checks"),
      action: "click",
      run: async () => {
        await nav("Saved checks").click();
        await page.getByText("1 saved check").first().waitFor();
      },
    });

    await demo.chapter("After 45 days");

    await demo.step({
      id: "day-46",
      title: "Day 46",
      subtitle: "On day 46, the free days are over.",
      holdMs: 800,
      target: nav("Import log"),
      action: "click",
      run: async () => {
        const r = await fetch(`${base}/__demo/day/46`, { method: "POST" });
        if (!r.ok) throw new Error(`could not move to day 46: ${r.status} ${await r.text()}`);
        await nav("Import log").click();
        await page.locator("#plan-note").filter({ hasText: "free days ended" }).waitFor();
      },
    });

    await demo.step({
      id: "paywall",
      title: "A new check asks for the plan",
      subtitle: "Recording a new check now asks for the £19 a month plan.",
      holdMs: 600,
      target: recordVault,
      action: "click",
      run: async () => {
        await recordVault.click();
        await page.locator("#pw-h").waitFor();
      },
    });

    // A separate step so the camera moves from the button down here to the plan card at the top.
    await demo.step({
      id: "not-on-sale",
      title: "Not available to buy yet",
      subtitle: "The plan isn't available to buy yet, so nothing is charged.",
      holdMs: 800,
      target: page.locator("#pay-slot"),
      action: "point",
      run: () => page.locator("#plans-off").waitFor(),
    });

    const exportLog = page.getByRole("link", { name: "Download the log (.csv)" });
    await demo.step({
      id: "export",
      title: "Still readable and exportable",
      subtitle: "Your log and saved checks stay readable and exportable.",
      holdMs: 800,
      target: exportLog,
      action: "click",
      run: async () => {
        await exportLog.scrollIntoViewIfNeeded();
        const download = page.waitForEvent("download");
        await exportLog.click();
        const file = await download;
        if (!file.suggestedFilename().endsWith(".csv")) throw new Error(`export gave ${file.suggestedFilename()}`);
      },
    });

    const del = page.getByRole("button", { name: "Delete the 17 Nov 2027 import" });
    await demo.step({
      id: "delete",
      title: "Deleting rows still works",
      subtitle: "And deleting a row still works.",
      holdMs: 1_000,
      target: del,
      action: "click",
      run: async () => {
        await del.click();
        await page.locator('button[id^="del-"]').click();
        await page.getByText("Import deleted.").first().waitFor();
        await page.getByText("9 imports in your log").first().evaluate((el) => el.scrollIntoView({ block: "center" }));
      },
    });
  },
});
