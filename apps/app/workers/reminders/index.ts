// Daily reminder run (Cron Trigger in wrangler.toml). The logic lives in src/ so it is unit-tested;
// a failure in one app's run is logged and doesn't stop the other's.
import { runRraReminders, type RraReminderEnv } from "../../src/rra/reminders";
import { mailerFromEnv } from "../../src/shared/mail";

export type Env = RraReminderEnv;

export async function runAll(env: Env, now: number): Promise<Record<string, unknown>> {
  const mailer = mailerFromEnv(env, false);
  const out: Record<string, unknown> = {};
  try {
    out.rra = await runRraReminders(env, mailer, now);
  } catch (e) {
    console.error("rra reminders failed", String(e).slice(0, 300));
    out.rra = { error: true };
  }
  console.log("reminders", JSON.stringify(out));
  return out;
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runAll(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
