import { defineDemo } from "@plaintake/scenario";

/**
 * PlainLab Short-lets, v2: the problem and its cost, a Highland host's licence and certificate
 * dates end to end, the free plan and the paywall, then the price against that cost. About 85 s.
 *
 * Recorded against the local build served by `demos/stage.mjs` (http://localhost:8811), with
 * fresh local D1s, the localhost-only fake Google picker (FAKE_GOOGLE=1) and the localhost-only
 * test dates: day 1 of the trial is 4 Jan 2027, and the `day-15` step moves the app to
 * 18 Jan 2027 by POSTing to the stage's `/__demo/day/15`, which restarts wrangler on the same
 * databases.
 *
 * The opening and closing slides are static pages in demos/slides. Every number on them is from
 * research/wtp/short-lets.md, section 4, re-checked against its source on 4 December 2026, with
 * its source line under it. A card is highlighted by changing the URL hash (`:target`).
 *
 * Everything typed is invented: Sam Taylor (the fake Google account), "Glen View Cottage" at
 * 12 Sample Street, the licence number and every date. The cottage was "Loch View" in v1; the
 * voice cannot say "loch" the Scottish way (every respelling tried came out as "lock"), so the
 * name changed rather than mispronounce it. The Highland Council card is the app's own quote of
 * the council's public page. Billing is not configured locally, so the paywall says plans aren't
 * on sale and nothing is charged or faked.
 */

let base = "http://localhost:8811";

export default defineDemo({
  schema: "agent-demo.scenario/v1",
  id: "short-lets-v2",
  title: "Short-lets: what a licence costs, and what the reminders cost",
  language: "en",
  viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light",
  reducedMotion: "reduce",

  pronunciations: {
    "app.plainlab.dev": "app dot plain lab dot dev",
    YourCompliance: "Your Compliance",
    PlainLab: "Plain Lab",
    EPC: "E P C",
    "2,500": "two thousand five hundred pounds",
    "1,053": "one thousand and fifty-three pounds",
    "29.95": "twenty nine ninety five",
    "5.99": "five ninety nine",
    "653": "six hundred fifty-three pounds",
    "9": "nine pounds",
  },

  speech: { speed: 1.2 },

  camera: { maxZoom: 1.2, margin: 0.6, minDwellMs: 1_000 },

  // The paywall is a 402 from the add-property API, which Chromium logs as a failed resource.
  allowedConsoleErrors: [
    "Failed to load resource: the server responded with a status of 402 (Payment Required)",
  ],

  async warmup({ page, demo, baseURL }) {
    base = baseURL;
    await page.goto(`${baseURL}/__demo/slides/short-lets-problem.html`, { waitUntil: "load" });
    await demo.waitFor({
      id: "slide-ready",
      title: "The problem slide is up",
      timeoutMs: 30_000,
      until: () => page.locator("#n2").waitFor({ state: "visible", timeout: 0 }),
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
  },

  async run({ page, demo }) {
    const nav = (name: string) => page.locator("nav a").filter({ hasText: name }).first();
    const addButton = page.locator('#main a.btn[href="#/add"]').first();
    // Slide steps declare no target: the camera stays on the whole 1920x1080 slide (a zoom crops
    // the side cards), and the card being read is lit by the URL hash instead.
    const highlight = (id: string) => page.evaluate((h) => { location.hash = h; }, id);

    await demo.chapter("The problem");

    await demo.step({
      id: "cost-fine",
      title: "Up to £2,500 and a one-year ban",
      subtitle: "In Scotland, letting without a licence risks a fine of up to £2,500, and a one-year ban.",
      holdMs: 400,
      run: () => highlight("n1"),
    });

    await demo.step({
      id: "cost-fee",
      title: "£653, or £1,053 for three years",
      subtitle: "In Edinburgh, a licence is £653 for one year, or £1,053 for a three-year renewal.",
      holdMs: 600,
      run: () => highlight("n2"),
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
        await page.locator('[data-app="short-lets"] button[data-start]').waitFor({ state: "visible" });
      },
    });

    const start = page.locator('[data-app="short-lets"] button[data-start]');
    await demo.step({
      id: "start",
      title: "Start free",
      subtitle: "Start free, with everything unlocked.",
      holdMs: 300,
      target: start,
      action: "click",
      run: async () => {
        await start.click();
        await page.waitForFunction(() => location.pathname.startsWith("/short-lets") && location.hash === "#/dashboard");
        await addButton.waitFor();
      },
    });

    await demo.step({
      id: "add-property",
      title: "A cottage in the Highlands",
      subtitle: "Add a cottage near Inverness, under Highland Council.",
      holdMs: 500,
      target: addButton,
      action: "click",
      run: async () => {
        await addButton.click();
        await page.locator("#prop-form").waitFor();
        await page.locator("#name").fill("Glen View Cottage");
        await page.locator("#n-scotland").check();
        await page.locator("#address1").fill("12 Sample Street");
        await page.locator("#town").fill("Inverness");
        await page.locator("#postcode").fill("IV2 3XA");
        await page.locator("#council-sc").selectOption("Highland Council");
        await page.locator("#max_guests").fill("4");
        await page.locator("#lt-secondary_letting").check();
        await page.locator("#council-status").filter({ hasText: "checked" }).waitFor();
      },
    });

    const save = page.locator("#prop-form button[type=submit]");
    await demo.step({
      id: "save-property",
      title: "Save the property",
      subtitle: "Save: we've checked Highland Council's renewal rules.",
      holdMs: 300,
      target: save,
      action: "click",
      run: async () => {
        await save.click();
        await page.locator("#lic-form").waitFor();
      },
    });

    await demo.step({
      id: "licence",
      title: "Licence number and dates",
      subtitle: "Type the licence number and dates exactly as printed.",
      holdMs: 500,
      target: page.locator("#licence_number"),
      action: "type",
      run: async () => {
        await page.locator("#licence_number").fill("HI-00123-F");
        await page.locator("#issue_date").fill("2024-03-01");
        await page.locator("#expiry_date").fill("2027-03-31");
        await page.locator("#lic-form button[type=submit]").click();
        await page.getByText("Licence details saved.").first().waitFor();
        // Saving re-renders the page lower down; bring the saved licence back while the line is read.
        await page.getByText("HI-00123-F").first().evaluate((el) => el.scrollIntoView({ block: "center" }));
      },
    });

    const card = page.locator('[data-council-state="verified"]');
    await demo.step({
      id: "council-card",
      title: "Highland Council, in its own words",
      subtitle: "Beside it, the council's own words on renewing, with the source.",
      holdMs: 600,
      target: card.locator(".submit-before"),
      action: "point",
      run: () => page.waitForTimeout(150),
    });

    await demo.step({
      id: "certificates",
      title: "Certificate dates",
      subtitle: "Add gas safety, the electrical safety report, and the EPC.",
      holdMs: 500,
      target: page.locator("#ec-gas"),
      action: "click",
      run: async () => {
        for (const [kind, date] of [["gas", "2027-02-20"], ["eicr", "2027-06-30"], ["epc", "2027-11-15"]] as const) {
          await page.locator(`#ec-${kind}`).click();
          await page.locator(`#cd-${kind}`).fill(date);
          await page.locator(`form[data-cert="${kind}"] button[type=submit]`).click();
          await page.locator(`#ec-${kind}`).waitFor();
        }
        await page.locator("#cert-h").scrollIntoViewIfNeeded();
      },
    });

    await demo.step({
      id: "dashboard",
      title: "Your properties",
      subtitle: "Your properties page shows the next date for each one.",
      holdMs: 500,
      target: nav("Properties"),
      action: "click",
      run: async () => {
        await nav("Properties").click();
        await page.locator("ul.rows-dated").first().waitFor();
      },
    });

    await demo.step({
      id: "ics",
      title: "Calendar file (.ics)",
      subtitle: "Export a calendar file, with reminders 90, 30 and 7 days before each date.",
      holdMs: 600,
      target: nav("Export"),
      action: "click",
      run: async () => {
        await nav("Export").click();
        const link = page.getByRole("link", { name: "Download calendar file (.ics)" });
        await link.waitFor();
        const download = page.waitForEvent("download");
        await link.click();
        const file = await download;
        if (!file.suggestedFilename().endsWith(".ics")) throw new Error(`export gave ${file.suggestedFilename()}`);
      },
    });

    await demo.step({
      id: "day-15",
      title: "After the trial: the free plan",
      subtitle: "Two weeks on, the free plan keeps one property.",
      holdMs: 600,
      run: async () => {
        const r = await fetch(`${base}/__demo/day/15`, { method: "POST" });
        if (!r.ok) throw new Error(`could not move to day 15: ${r.status} ${await r.text()}`);
        await page.goto(`${base}/short-lets/#/dashboard`, { waitUntil: "load" });
        await page.locator("#plan-note").filter({ hasText: "free plan" }).waitFor();
      },
    });

    await demo.step({
      id: "paywall",
      title: "A second property asks for a plan",
      subtitle: "Adding a second asks you to choose a plan.",
      holdMs: 300,
      target: addButton,
      action: "click",
      run: async () => {
        await addButton.click();
        await page.locator("#prop-form").waitFor();
        await page.locator("#name").fill("Harbour Flat");
        await page.locator("#n-scotland").check();
        await page.locator("#address1").fill("3 Example Quay");
        await page.locator("#town").fill("Ullapool");
        await page.locator("#postcode").fill("IV26 2XB");
        await page.locator("#council-sc").selectOption("Highland Council");
        await page.locator("#max_guests").fill("2");
        await page.locator("#lt-secondary_letting").check();
        await page.locator("#prop-form button[type=submit]").click();
        await page.locator("#pw-h").waitFor();
      },
    });

    await demo.step({
      id: "not-on-sale",
      title: "Plans aren't on sale yet",
      subtitle: "Plans aren't on sale yet; nothing is charged.",
      holdMs: 400,
      target: page.locator("section.paywall"),
      action: "point",
      run: () => page.waitForTimeout(150),
    });

    await demo.step({
      id: "price-ours",
      title: "£9 a month for up to 5 properties",
      subtitle: "Short-lets is £9 a month, for up to 5 properties.",
      // Pointing at the whole page first zooms the camera out, so the slide is never cropped.
      target: page.locator("body"),
      action: "point",
      holdMs: 400,
      run: async () => {
        await page.goto(`${base}/__demo/slides/short-lets-price.html#n1`, { waitUntil: "load" });
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
      },
    });

    await demo.step({
      id: "price-theirs",
      title: "YourCompliance: £29.95 a month for 5",
      subtitle: "A broader platform, YourCompliance, is £5.99 per property per month: £29.95 for five properties.",
      holdMs: 600,
      run: () => highlight("n2"),
    });

    await demo.step({
      id: "price-caveat",
      title: "Price only, and the arithmetic is ours",
      subtitle: "Price only: YourCompliance does much more. The arithmetic is ours.",
      holdMs: 600,
      run: () => highlight("none"),
    });

    await demo.step({
      id: "price-recall",
      title: "Against the cost of letting without a licence",
      subtitle: "Against a fine of up to £2,500, and a one-year ban.",
      holdMs: 800,
      run: () => page.waitForTimeout(150),
    });
  },
});
