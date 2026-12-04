import { join } from "node:path";
import { defineDemo } from "@plaintake/scenario";

/**
 * RRA Register Tracker, v2: the problem and its cost, the job end to end, the free plan and the
 * paywall, then the price against that cost. About 90 seconds.
 *
 * Recorded against the local build served by `demos/stage.mjs` (http://localhost:8811), with
 * fresh local D1s, the localhost-only fake Google picker (FAKE_GOOGLE=1) and the localhost-only
 * test dates: day 1 of the trial is 18 Mar 2027, and the `day-15` step moves the app to 1 Apr 2027
 * by POSTing to the stage's `/__demo/day/15`, which restarts wrangler on the same databases.
 *
 * Caption band: the subtitles are burned into the bottom of the frame, so during the recording the page
 * scrolls inside the top 880px of the 1920x1080 viewport (a stylesheet appended to plainlab-ui.css by
 * `page.route`, this recording only) and the bottom 200px stays an empty white band for them. Nothing the
 * page shows can sit under a subtitle. That only holds with the camera off: a zoomed crop would move the
 * subtitles back over the page, so record with `--camera off` (demos/README.md).
 *
 * The 28-day clock: 12 Sample Street is marked registered on 11 March 2027, inside the West Midlands
 * window (15 Dec 2026 to 14 Mar 2027) and a week before day 1, so the page shows the clock running:
 * "21 days left", due 8 Apr 2027. GOV.UK: the property record must be completed within 28 days
 * of registering. The fee for that date is GOV.UK's formula: £65 x 117 chargeable days / 366 = £20.77.
 *
 * Pinned clock: nothing on screen shows the real date. The browser clock is fixed to the test day
 * (`page.clock.setFixedTime`), and the one server value that still uses the real clock, the status
 * history's `changed_at`, is rewritten to the test day in the API responses the page receives
 * (`page.route`, this recording only; the app and its database are not changed).
 *
 * The opening and closing slides are static pages in demos/slides, served by the stage. Every
 * number on them is from research/wtp/rra.md, section 4, re-checked against its source on
 * 4 December 2026, and each carries its source line. A card is highlighted by changing the URL
 * hash (the slide CSS styles `:target`), because the slides' CSP blocks inline script.
 *
 * Everything else on screen is invented: Sam Taylor (the fake Google account), the agency, the
 * landlords, example.com emails and "Sample Street"-style addresses (assets/rra-portfolio.csv).
 * Billing is not configured locally, so the paywall says plans aren't on sale and nothing is
 * charged or faked.
 *
 * Subtitles are written as captions; the voice reads them through `pronunciations` below (see
 * demos/README.md for how each one was checked).
 */

const ASSETS = join(import.meta.dirname, "assets");
let base = "http://localhost:8811";
// The stage's RRA test dates (demos/stage.mjs): day 1 and day 15 of the trial.
const DAY_1 = "2027-03-18";
const DAY_15 = "2027-04-01";
let today = DAY_1;
const at = (day: string, time: string) => new Date(`${day}T${time}:00Z`);
// A status change's time comes from the server's real clock; show it on the test day instead.
const pinDates = (body: string) => body.replace(/"changed_at":"\d{4}-\d\d-\d\d[^"]*"/g, `"changed_at":"${today}T09:41:00.000Z"`);
// The page scrolls inside the top 880px; the bottom 200px is the subtitles' band (see the header).
const CAPTION_BAND = `
/* demos/rra-tracker.demo.ts, recording only: keep the bottom 200px of the frame empty for subtitles. */
html { height: 100%; overflow: hidden; background: #fff; }
body { height: calc(100vh - 200px) !important; min-height: 0 !important; overflow-y: auto !important; scrollbar-width: none; border-bottom: 1px solid #e3e8e6; }
`;
// GET responses fetched just before a page opens, served once from here so it opens without a loading flash.
const warm = new Map<string, { status: number; headers: Record<string, string>; body: string }>();
type Getter = { request: { get(url: string): Promise<{ status(): number; headers(): Record<string, string>; text(): Promise<string> }> } };
async function warmProperty(page: Getter, id: string) {
  for (const path of ["/session", "/meta", `/properties/${id}`, "/landlords", `/properties/${id}/history`]) {
    const r = await page.request.get(`${base}/rra/api${path}`);
    warm.set(`${base}/rra/api${path}`, { status: r.status(), headers: r.headers(), body: pinDates(await r.text()) });
  }
}

export default defineDemo({
  schema: "agent-demo.scenario/v1",
  id: "rra-tracker-v2",
  title: "RRA Register Tracker: what the register costs, and what the tracker costs",
  language: "en",
  viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light",
  reducedMotion: "reduce",

  pronunciations: {
    "app.plainlab.dev": "app dot plain lab dot dev",
    "11 March 2027": "the eleventh of March, twenty twenty seven",
        "GOV.UK": "guv dot U K",
    PlainLab: "Plain Lab",
    RRA: "R R ay",
    CSV: "C S V",
    "5,250": "five thousand two hundred and fifty pounds",
    "7,000": "seven thousand pounds",
    "20.77": "twenty pounds seventy seven",
    "150": "a hundred and fifty",
    "65": "sixty five pounds",
    "35": "thirty five pounds",
    "29": "twenty nine pounds",
  },

  speech: { speed: 1.2 },

  // The paywall is a 402 from the add-property API, which Chromium logs as a failed resource.
  allowedConsoleErrors: [
    "Failed to load resource: the server responded with a status of 402 (Payment Required)",
  ],

  async warmup({ page, demo, baseURL }) {
    base = baseURL;
    await page.clock.setFixedTime(at(DAY_1, "09:30"));
    await page.route("**/rra/api/**", async (route) => {
      const hit = route.request().method() === "GET" ? warm.get(route.request().url()) : undefined;
      if (hit) { warm.delete(route.request().url()); return route.fulfill(hit); }
      const response = await route.fetch();
      // Saving a status reloads the property page: have its data ready first, so the reload doesn't flash.
      const saved = route.request().method() === "POST" && response.ok() ? /\/properties\/([^/]+)\/status$/.exec(new URL(route.request().url()).pathname) : null;
      if (saved) await warmProperty(page, saved[1]);
      if (!(response.headers()["content-type"] ?? "").includes("application/json")) return route.fulfill({ response });
      return route.fulfill({ response, body: pinDates(await response.text()) });
    });
    await page.route("**/assets/plainlab-ui.css*", async (route) => {
      const response = await route.fetch();
      // The title slides are laid out for the full frame with their own room for subtitles: leave them alone.
      if ((route.request().headers()["referer"] ?? "").includes("/__demo/slides/")) return route.fulfill({ response });
      return route.fulfill({ response, body: (await response.text()) + CAPTION_BAND });
    });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
    await page.goto(`${baseURL}/__demo/slides/rra-problem.html`, { waitUntil: "load" });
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
      id: "cost-fee",
      title: "£65 per property, every year",
      subtitle: "England's new landlord register costs £65 per property, every year.",
      holdMs: 400,
      run: () => highlight("n1"),
    });

    await demo.step({
      id: "cost-penalty",
      title: "Up to £7,000 for a landlord who doesn't register",
      subtitle: "A landlord who doesn't register can face up to £7,000.",
      holdMs: 400,
      run: () => highlight("n2"),
    });

    await demo.step({
      id: "cost-time",
      title: "24 minutes per property, government estimate",
      subtitle: "The government estimates 24 minutes to register each one.",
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
        await page.locator('[data-app="rra"] button[data-start]').waitFor({ state: "visible" });
      },
    });

    const start = page.locator('[data-app="rra"] button[data-start]');
    await demo.step({
      id: "start",
      title: "Start free",
      subtitle: "Start free, with everything unlocked.",
      holdMs: 300,
      target: start,
      action: "click",
      run: async () => {
        await start.click();
        await page.waitForURL(/\/rra\/board/);
        await page.locator("#plan-note").waitFor({ state: "visible" });
        // Off camera: the agency name and the email chaser messages quote, so the copied message has no gaps.
        const saved = await page.evaluate(() =>
          (window as any).RRA.api("/account", { method: "PATCH", body: { agency_name: "Northgate Lettings", chaser_email: "lettings@northgate.example.com" } }),
        );
        if (saved.status !== 200) throw new Error(`could not set the chaser email: ${saved.status}`);
      },
    });


    await demo.step({
      id: "import-upload",
      title: "Upload the portfolio CSV",
      subtitle: "Import twenty properties by CSV.",
      holdMs: 300,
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
      subtitle: "Check, then import.",
      holdMs: 300,
      target: page.locator("#go"),
      action: "click",
      run: async () => {
        await page.locator("#go").click();
        await page.getByText(/Imported 20 properties/).first().waitFor();
      },
    });

    await demo.step({
      id: "board",
      title: "Windows and days left",
      subtitle: "Each shows its register window and days left.",
      holdMs: 400,
      target: nav("Properties"),
      action: "click",
      run: async () => {
        await nav("Properties").click();
        await page.getByText("Showing 20 of 20 properties").waitFor();
        // Off camera: fetch what the property page asks for, so it opens without a 0.4 s loading flash (saving the status does the same, in the route above).
        const href = await page.getByRole("link", { name: "12 Sample Street, Birmingham" }).first().getAttribute("href");
        await warmProperty(page, new URL(href ?? "", base).searchParams.get("id") ?? "");
      },
    });

    const first = page.getByRole("link", { name: "12 Sample Street, Birmingham" }).first();
    await demo.step({
      id: "open-property",
      title: "Open a property",
      subtitle: "Open 12 Sample Street.",
      holdMs: 300,
      target: first,
      action: "click",
      run: async () => {
        await first.click();
        await page.locator("#status").waitFor();
      },
    });

    await demo.step({
      id: "mark-registered",
      title: "Property registered on 11 March 2027",
      subtitle: "Registered on 11 March 2027: the 28-day clock shows 21 days left.",
      holdMs: 400,
      target: page.locator("label[for=st-property_registered]"),
      action: "click",
      run: async () => {
        await page.locator("#st-property_registered").check();
        await page.locator("#reg-on").fill("2027-03-11");
        await page.locator("#pnum").fill("P-1234-5678");
        await page.locator("#status button[type=submit]").click();
        await page.getByText(/28-day clock started/).first().waitFor();
        // What the subtitle says must be on screen: the clock running, not overdue.
        await page.getByText("21 days left").first().waitFor();
      },
    });

    await demo.step({
      id: "fee",
      title: "Fee estimate, cited to GOV.UK",
      subtitle: "The fee estimate is £20.77, with the GOV.UK source.",
      holdMs: 400,
      target: page.locator("#fee-out"),
      action: "point",
      run: async () => {
        await page.locator("#fee-out").filter({ hasText: "£20.77" }).waitFor();
        await page.locator("#fee-out").scrollIntoViewIfNeeded();
      },
    });

    await demo.step({
      id: "chase",
      title: "Chase list",
      subtitle: "The chase list puts urgent landlords first.",
      holdMs: 300,
      target: nav("Chase list"),
      action: "click",
      run: async () => {
        await nav("Chase list").click();
        await page.locator(".chase-item").first().waitFor();
      },
    });

    const copy = page.locator(".copy").first();
    await demo.step({
      id: "copy-chaser",
      title: "Copy a chaser message",
      subtitle: "Copy a ready-written chaser.",
      holdMs: 300,
      target: copy,
      action: "click",
      run: async () => {
        await page.getByText("Preview and edit the message").first().click();
        await copy.click();
        await page.locator(".copied").filter({ hasText: "Copied" }).first().waitFor();
      },
    });


    await demo.step({
      id: "day-15",
      title: "Two weeks later",
      subtitle: "Two weeks on, the trial ends.",
      holdMs: 300,
      run: async () => {
        const r = await fetch(`${base}/__demo/day/15`, { method: "POST" });
        if (!r.ok) throw new Error(`could not move to day 15: ${r.status} ${await r.text()}`);
        today = DAY_15;
        await page.clock.setFixedTime(at(DAY_15, "09:30"));
        await page.goto(`${base}/rra/board`, { waitUntil: "load" });
        await page.locator("#plan-note").filter({ hasText: "free plan" }).waitFor();
      },
    });

    await demo.step({
      id: "free-plan",
      title: "The free plan keeps five active properties",
      subtitle: "The free plan keeps five active properties.",
      holdMs: 400,
      target: page.locator("#plan-note"),
      action: "point",
      run: () => page.waitForTimeout(150),
    });

    const add = page.getByRole("link", { name: "Add property" }).first();
    await demo.step({
      id: "paywall",
      title: "Adding one more asks for a plan",
      subtitle: "Adding another asks for a plan.",
      holdMs: 300,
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

    await demo.step({
      id: "not-on-sale",
      title: "Plans aren't on sale yet",
      subtitle: "Plans aren't on sale yet; nothing is charged.",
      holdMs: 300,
      target: page.locator("section.paywall"),
      action: "point",
      run: () => page.waitForTimeout(150),
    });


    await demo.step({
      id: "price-ours",
      title: "£29 a month for up to 150 properties",
      subtitle: "This tracker is £29 a month for up to 150 properties.",
      // Pointing at the whole page first zooms the camera out, so the slide is never cropped.
      target: page.locator("body"),
      action: "point",
      holdMs: 400,
      run: async () => {
        await page.goto(`${base}/__demo/slides/rra-price.html#n1`, { waitUntil: "load" });
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
      },
    });

    await demo.step({
      id: "price-theirs",
      title: "Landlord Logbook: £5,250 in year one for 150",
      subtitle: "Landlord Logbook is £35 per property: £5,250 in year one for 150.",
      holdMs: 600,
      run: () => highlight("n2"),
    });

    await demo.step({
      id: "price-caveat",
      title: "Price only, and the arithmetic is ours",
      subtitle: "Price only: Logbook is a different product, and does more. Arithmetic is ours.",
      holdMs: 600,
      run: () => highlight("none"),
    });

    await demo.step({
      id: "price-recall",
      title: "Against the cost of the register",
      subtitle: "Against £65 per property, every year.",
      holdMs: 800,
      run: () => page.waitForTimeout(150),
    });
  },
});
