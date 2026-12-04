import { join } from "node:path";
import { defineDemo } from "@plaintake/scenario";

/**
 * RRA Register Tracker: a letting agent's first fortnight, in about 80 seconds.
 *
 * Recorded against the local build served by `demos/stage.mjs` (http://localhost:8811), with a
 * fresh local D1 and the localhost-only test dates: day 1 of the trial is 18 Mar 2027, and the
 * `day-15` step moves the app to 1 Apr 2027 by POSTing to the stage's `/__demo/day/15`, which
 * restarts wrangler on the same database. That restart takes about a second, so it runs inside a
 * narrated step: the voice covers it and the video never sits silent and frozen.
 *
 * Everything on screen is invented: the agency, the four landlords, example.com emails, 07700
 * 900xxx phones and "Sample Street"-style addresses (assets/rra-portfolio.csv). Billing is not
 * configured locally, so the paywall shows "Plans aren't available to buy yet" and nothing is
 * charged or faked.
 *
 * Subtitles are written as captions; the voice reads them through `pronunciations` below. Each
 * mapping was checked against PlainTake's phonemizer (see demos/README.md): a bare "RRA" ends in
 * the article "uh", "CSV" is dropped, and "£5.34" comes out as "five point three four".
 */

const ASSETS = join(import.meta.dirname, "assets");
let base = "http://localhost:8811";

export default defineDemo({
  schema: "agent-demo.scenario/v1",
  id: "rra-tracker",
  title: "RRA Register Tracker: from spreadsheet to register",
  language: "en",
  viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light",
  reducedMotion: "reduce",

  pronunciations: {
    RRA: "R R ay",
    CSV: "C S V",
    "GOV.UK": "guv dot U K",
    PlainLab: "Plain Lab",
    "5.34": "five pounds thirty four",
  },

  intro: {
    lines: ["RRA Register Tracker", "For letting agents"],
    narration: "Every property and every register deadline, in one place.",
    durationMs: 2_500,
  },

  camera: { maxZoom: 1.35, minDwellMs: 900 },

  // The paywall is a 402 from the add-property API, which Chromium logs as a failed resource.
  allowedConsoleErrors: [
    "Failed to load resource: the server responded with a status of 402 (Payment Required)",
  ],

  async warmup({ page, demo, baseURL }) {
    base = baseURL;
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
    await page.goto(`${baseURL}/rra/signup`, { waitUntil: "load" });
    await demo.waitFor({
      id: "signup-ready",
      title: "The sign-up form is up",
      timeoutMs: 30_000,
      until: () => page.locator("#agency").waitFor({ state: "visible", timeout: 0 }),
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
  },

  async run({ page, demo }) {
    const nav = (name: string) => page.locator("nav a, .tabs a").filter({ hasText: name }).first();

    await demo.chapter("Sign up and import");

    await demo.step({
      id: "signup",
      title: "Create the agency account",
      subtitle: "Sign up with your agency name and email. No card needed.",
      holdMs: 800,
      target: page.locator("#agency"),
      action: "type",
      run: async () => {
        await page.locator("#agency").fill("Northgate Lettings");
        await page.locator("#email").fill("sam@northgate.example.com");
        await page.locator("#password").fill("demo password 2027");
        await page.locator("#terms").check();
        await page.locator("#signup button[type=submit]").click();
        await page.waitForURL(/\/rra\/board/);
        await page.locator("#plan-note").waitFor({ state: "visible" });
        // Off camera: the email chaser messages quote, so the copied message has no "[agency email]" gap.
        const saved = await page.evaluate(() =>
          (window as any).RRA.api("/account", { method: "PATCH", body: { agency_name: "Northgate Lettings", chaser_email: "lettings@northgate.example.com" } }),
        );
        if (saved.status !== 200) throw new Error(`could not set the chaser email: ${saved.status}`);
      },
    });

    await demo.step({
      id: "import-upload",
      title: "Upload the portfolio CSV",
      subtitle: "Import your portfolio from a CSV: twenty properties across four landlords.",
      holdMs: 800,
      target: nav("Import"),
      action: "click",
      run: async () => {
        await nav("Import").click();
        await page.locator("#file").waitFor({ state: "attached" });
        await page.locator("#file").setInputFiles(join(ASSETS, "rra-portfolio.csv"));
        await page.locator("#up button[type=submit]").click();
        await page.getByRole("heading", { name: "Check before importing" }).waitFor();
      },
    });

    await demo.step({
      id: "import-confirm",
      title: "Check the rows, then import",
      subtitle: "Check the rows, then import.",
      holdMs: 800,
      target: page.locator("#go"),
      action: "click",
      run: async () => {
        await page.locator("#go").click();
        await page.getByText(/Imported 20 properties/).first().waitFor();
      },
    });

    await demo.chapter("The board");

    await demo.step({
      id: "board",
      title: "Windows and days left",
      subtitle: "The board shows each registration window, and the days left.",
      holdMs: 1_000,
      target: nav("Board"),
      action: "click",
      run: async () => {
        await nav("Board").click();
        await page.locator("#count").waitFor();
        await page.getByText("Showing 20 of 20 properties").waitFor();
      },
    });

    await demo.step({
      id: "trial-note",
      title: "Fourteen-day trial",
      subtitle: "For the first fourteen days, everything is unlocked.",
      holdMs: 800,
      target: page.locator("#plan-note"),
      action: "point",
      run: () => page.waitForTimeout(150),
    });

    await demo.chapter("Mark a property registered");

    const first = page.getByRole("link", { name: "12 Sample Street, Birmingham" }).first();
    await demo.step({
      id: "open-property",
      title: "Open a property",
      subtitle: "Harriet Vale has registered 12 Sample Street.",
      holdMs: 600,
      target: first,
      action: "click",
      run: async () => {
        await first.click();
        await page.locator("#status").waitFor();
      },
    });

    await demo.step({
      id: "mark-registered",
      title: "Property registered on 15 Dec 2026",
      subtitle: "Mark it registered on 15 December. The 28-day clock starts.",
      holdMs: 1_000,
      target: page.locator("label[for=st-property_registered]"),
      action: "click",
      run: async () => {
        await page.locator("#st-property_registered").check();
        await page.locator("#reg-on").fill("2026-12-15");
        await page.locator("#pnum").fill("P-1234-5678");
        await page.locator("#status button[type=submit]").click();
        await page.getByText(/28-day clock started/).first().waitFor();
      },
    });

    await demo.step({
      id: "fee",
      title: "Fee estimate, cited to GOV.UK",
      subtitle: "The fee estimate: £5.34, from GOV.UK's formula, with the source linked.",
      holdMs: 1_200,
      target: page.locator("#fee-out"),
      action: "point",
      run: async () => {
        await page.locator("#fee-out").filter({ hasText: "£5.34" }).waitFor();
        await page.locator("#fee-out").scrollIntoViewIfNeeded();
      },
    });

    await demo.chapter("Chase and fees");

    await demo.step({
      id: "chase",
      title: "Chase list",
      subtitle: "The chase list puts the most urgent landlords first.",
      holdMs: 800,
      target: nav("Chase list"),
      action: "click",
      run: async () => {
        await nav("Chase list").click();
        await page.locator(".chase-item, ul.chase li").first().waitFor();
      },
    });

    const copy = page.locator(".copy").first();
    await demo.step({
      id: "copy-chaser",
      title: "Copy a chaser message",
      subtitle: "Copy a chaser message, and paste it into your own email.",
      holdMs: 1_000,
      target: copy,
      action: "click",
      run: async () => {
        await page.getByText("Preview and edit message").first().click();
        await copy.click();
        await page.locator(".copied").filter({ hasText: "Copied" }).first().waitFor();
      },
    });

    await demo.step({
      id: "fees",
      title: "Fee estimates",
      subtitle: "The fees page adds up the estimates, and shows the working.",
      holdMs: 1_000,
      target: nav("Fees"),
      action: "click",
      run: async () => {
        await nav("Fees").click();
        await page.locator("#fee-total").waitFor();
        const how = page.locator("details.how");
        await how.locator("summary").click();
        await how.scrollIntoViewIfNeeded();
      },
    });

    await demo.chapter("After the trial");

    await demo.step({
      id: "day-15",
      title: "Two weeks later",
      subtitle: "Two weeks later, the trial is over. The free plan keeps five active properties.",
      holdMs: 1_000,
      target: nav("Board"),
      action: "click",
      run: async () => {
        const r = await fetch(`${base}/__demo/day/15`, { method: "POST" });
        if (!r.ok) throw new Error(`could not move to day 15: ${r.status} ${await r.text()}`);
        await nav("Board").click();
        await page.locator("#plan-note").filter({ hasText: "free plan" }).waitFor();
      },
    });

    await demo.step({
      id: "free-note",
      title: "Free plan note",
      subtitle: "All twenty stay editable and exportable.",
      holdMs: 900,
      target: page.locator("#plan-note"),
      action: "point",
      run: () => page.waitForTimeout(150),
    });

    const add = page.getByRole("link", { name: "Add property" }).first();
    await demo.step({
      id: "paywall",
      title: "Adding one more asks for a plan",
      subtitle: "Adding another asks you to choose a plan.",
      holdMs: 600,
      target: add,
      action: "click",
      run: async () => {
        await add.click();
        await page.locator("#details").waitFor();
        await page.locator("#address").fill("5 Example Row, Leeds");
        await page.locator("#postcode").fill("LS2 7XV");
        await page.locator("#council").fill("Leeds City Council");
        await page.locator("#council").dispatchEvent("change");
        await page.locator("#landlord").selectOption({ label: "Priya Lomax (priya.lomax@example.com)" });
        await page.locator("#let-let").check();
        await page.locator("#details button[type=submit]").click();
        await page.locator("#pw-h").waitFor();
        await page.getByText("Plans aren't available to buy yet").first().waitFor();
      },
    });

    // A separate step so the camera moves from the Add button (top right) to the plan cards.
    await demo.step({
      id: "not-on-sale",
      title: "Plans aren't on sale yet",
      subtitle: "Plans aren't on sale yet, so nothing is charged.",
      holdMs: 800,
      target: page.locator("section.paywall"),
      action: "point",
      run: () => page.waitForTimeout(150),
    });

    const luton = page.getByRole("link", { name: "31 Example Avenue, Luton" }).first();
    await demo.step({
      id: "still-editable",
      title: "Existing properties stay editable",
      subtitle: "Your existing properties stay fully editable.",
      holdMs: 800,
      target: nav("Board"),
      action: "click",
      run: async () => {
        await nav("Board").click();
        await luton.click();
        await page.locator("#status").waitFor();
        await page.locator("#st-landlord_registered").check();
        await page.locator("#status button[type=submit]").click();
        await page.getByText("Status saved.").first().waitFor();
      },
    });

    const back = page.getByRole("link", { name: /All properties/ }).first();
    await demo.step({
      id: "export",
      title: "Export CSV",
      subtitle: "And you can export everything to CSV at any time.",
      holdMs: 1_200,
      target: back,
      action: "click",
      run: async () => {
        await back.click();
        await page.locator("#export").waitFor();
        const download = page.waitForEvent("download");
        await page.locator("#export").click();
        const file = await download;
        if (!file.suggestedFilename().endsWith(".csv")) throw new Error(`export gave ${file.suggestedFilename()}`);
      },
    });
  },
});
