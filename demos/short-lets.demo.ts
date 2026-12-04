import { defineDemo } from "@plaintake/scenario";

/**
 * PlainLab Short-lets: a Highland host's licence and certificate dates, in about 80 seconds.
 *
 * Recorded against the local build served by `demos/stage.mjs` (http://localhost:8811), with a
 * fresh local D1 and the localhost-only test dates: day 1 of the trial is 4 Jan 2027, and the
 * `day-15` step moves the app to 18 Jan 2027 by POSTing to the stage's `/__demo/day/15`, which
 * restarts wrangler on the same database. The restart takes about a second and runs inside a
 * narrated step, so the video never sits silent and frozen.
 *
 * Everything typed is invented: the host's example.com email, "Loch View Cottage" at 12 Sample
 * Street, the licence number and every date. The Highland Council card is the app's own verified
 * quote of the council's public page. Billing is not configured locally, so the paywall shows
 * "Plans aren't available to buy yet" and nothing is charged or faked.
 *
 * Subtitles are written as captions; the voice reads them through `pronunciations` below. Each
 * mapping was checked against PlainTake's phonemizer (see demos/README.md). The key for the
 * calendar file is `ics`, not `.ics`: keys match on word boundaries, and a leading period is not
 * a word character.
 */

let base = "http://localhost:8811";

export default defineDemo({
  schema: "agent-demo.scenario/v1",
  id: "short-lets",
  title: "Short-let licence and certificate reminders",
  language: "en",
  viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light",
  reducedMotion: "reduce",

  pronunciations: {
    ics: "dot I C S",
    EPC: "E P C",
    EICR: "E I C R",
    "GOV.UK": "guv dot U K",
    PlainLab: "Plain Lab",
  },

  intro: {
    lines: ["Short-let licence reminders", "For hosts in Scotland and England"],
    narration: "Your licence and certificate dates, with a reminder before each one is due.",
    durationMs: 2_500,
  },

  camera: { maxZoom: 1.35, minDwellMs: 900 },

  // The paywall is a 402 from the add-property API, which Chromium logs as a failed resource.
  allowedConsoleErrors: [
    "Failed to load resource: the server responded with a status of 402 (Payment Required)",
  ],

  async warmup({ page, demo, baseURL }) {
    base = baseURL;
    await page.goto(`${baseURL}/short-lets/#/signup`, { waitUntil: "load" });
    await demo.waitFor({
      id: "signup-ready",
      title: "The sign-up form is up",
      timeoutMs: 30_000,
      until: () => page.locator("#auth-form #email").waitFor({ state: "visible", timeout: 0 }),
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
  },

  async run({ page, demo }) {
    const nav = (name: string) => page.locator("nav a").filter({ hasText: name }).first();
    const addButton = page.locator('#main a.btn[href="#/add"]').first();

    await demo.chapter("Sign up and add a property");

    await demo.step({
      id: "signup",
      title: "Create an account",
      subtitle: "Sign up with an email and a password. No card needed.",
      holdMs: 800,
      target: page.locator("#auth-form #email"),
      action: "type",
      run: async () => {
        await page.locator("#email").fill("morag@glenview.example.com");
        await page.locator("#password").fill("demo password 2027");
        await page.locator("#auth-form button[type=submit]").click();
        await page.waitForFunction(() => location.hash === "#/dashboard");
        await addButton.waitFor();
      },
    });

    await demo.step({
      id: "add-property",
      title: "A cottage in the Highlands",
      subtitle: "Add a cottage near Inverness, and choose Highland Council.",
      holdMs: 1_000,
      target: addButton,
      action: "click",
      run: async () => {
        await addButton.click();
        await page.locator("#prop-form").waitFor();
        await page.locator("#name").fill("Loch View Cottage");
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
      subtitle: "We've checked Highland Council's renewal rules, so we can show them. Save.",
      holdMs: 800,
      target: save,
      action: "click",
      run: async () => {
        await save.click();
        await page.locator("#lic-form").waitFor();
      },
    });

    await demo.chapter("Licence and certificates");

    await demo.step({
      id: "licence",
      title: "Licence number and dates",
      subtitle: "Type the licence number and dates exactly as printed. PlainLab never works them out.",
      holdMs: 1_000,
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
      subtitle: "Beside it, Highland Council's own words on renewing, quoted with the source.",
      holdMs: 1_200,
      target: card.locator(".submit-before"),
      action: "point",
      run: () => page.waitForTimeout(150),
    });

    await demo.step({
      id: "certificates",
      title: "Certificate dates",
      subtitle: "Add your certificate dates: gas safety, EICR and EPC.",
      holdMs: 1_000,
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

    await demo.chapter("What's due");

    await demo.step({
      id: "dashboard",
      title: "Your properties",
      subtitle: "Your properties page shows the next date for each one.",
      holdMs: 800,
      target: nav("Properties"),
      action: "click",
      run: async () => {
        await nav("Properties").click();
        await page.locator(".plist").waitFor();
      },
    });

    const due = page.locator('[data-action="filter"][data-v="due"]');
    await demo.step({
      id: "due-90",
      title: "Due in 90 days",
      subtitle: "Due in 90 days shows what's coming up, and anything already passed.",
      holdMs: 1_000,
      target: due,
      action: "click",
      run: async () => {
        await due.click();
        await page.locator('[data-v="due"][aria-pressed="true"]').waitFor();
      },
    });

    await demo.step({
      id: "trial-note",
      title: "Fourteen-day trial",
      subtitle: "For the first fourteen days, every feature is unlocked.",
      holdMs: 800,
      target: page.locator("#plan-note"),
      action: "point",
      run: () => page.waitForTimeout(150),
    });

    await demo.step({
      id: "ics",
      title: "Calendar file (.ics)",
      subtitle: "Export a calendar file, .ics, with reminders 90, 30 and 7 days before each date.",
      holdMs: 1_200,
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

    await demo.chapter("After the trial");

    await demo.step({
      id: "day-15",
      title: "Two weeks later",
      subtitle: "Two weeks later, the trial is over. The free plan keeps one property.",
      holdMs: 1_000,
      target: nav("Properties"),
      action: "click",
      run: async () => {
        const r = await fetch(`${base}/__demo/day/15`, { method: "POST" });
        if (!r.ok) throw new Error(`could not move to day 15: ${r.status} ${await r.text()}`);
        await nav("Properties").click();
        await page.locator("#plan-note").filter({ hasText: "free plan" }).waitFor();
      },
    });

    await demo.step({
      id: "paywall",
      title: "A second property asks for a plan",
      subtitle: "Adding a second property asks you to choose a plan.",
      holdMs: 800,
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
      subtitle: "Plans aren't on sale yet, so nothing is charged.",
      holdMs: 1_000,
      target: page.getByText("Plans aren't available to buy yet").first(),
      action: "point",
      run: () => page.waitForTimeout(150),
    });

    await demo.step({
      id: "still-usable",
      title: "The first property stays fully usable",
      subtitle: "Loch View Cottage stays fully usable. Add or change its dates any time.",
      holdMs: 1_000,
      target: nav("Properties"),
      action: "click",
      run: async () => {
        await nav("Properties").click();
        await page.getByRole("link", { name: "Loch View Cottage" }).first().click();
        await page.locator("#ec-fire").click();
        await page.locator("#cd-fire").fill("2027-09-09");
        await page.locator('form[data-cert="fire"] button[type=submit]').click();
        await page.locator("#ec-fire").waitFor();
        await page.locator("#ch-fire").scrollIntoViewIfNeeded();
      },
    });
  },
});
