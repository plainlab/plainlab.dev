// Daily reminder run (Cron Trigger in wrangler.toml). The logic lives in src/ so it is unit-tested;
// a failure in one app's run is logged and doesn't stop the other's.
import { runCbamReminders, type CbamReminderEnv } from "../../src/cbam/reminders";
import { runRraReminders, type RraReminderEnv } from "../../src/rra/reminders";
import { mailerFromEnv } from "../../src/shared/mail";
import { runShortletsReminders, type ShortletsReminderEnv } from "../../src/short-lets/reminders";

export type Env = RraReminderEnv & ShortletsReminderEnv & CbamReminderEnv;

const RUNS = {
  rra: runRraReminders,
  short_lets: runShortletsReminders,
  // Sends only on the 1st of the month (UK date); other days it finds nothing due.
  cbam: runCbamReminders,
} as const;

export async function runAll(env: Env, now: number): Promise<Record<string, unknown>> {
  const mailer = mailerFromEnv(env, false);
  const out: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(RUNS)) {
    try {
      out[name] = await run(env, mailer, now);
    } catch (e) {
      console.error(`${name} reminders failed`, String(e).slice(0, 300));
      out[name] = { error: true };
    }
  }
  console.log("reminders", JSON.stringify(out));
  return out;
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runAll(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
