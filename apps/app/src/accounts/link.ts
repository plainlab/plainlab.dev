// Turns a verified sign-in (Google or an email code) into a PlainLab account id.
//
// A sign-in method is found by (provider, subject). A new one is linked to the account that already
// uses its email address, or a new account is made. Only verified addresses are linked: Google's
// email_verified must be true, and an email code proves the address by itself.

import type { VerifiedIdentity } from "./oidc";

export type Identity = Omit<VerifiedIdentity, "provider"> & { provider: VerifiedIdentity["provider"] | "email" };

export class LinkError extends Error {
  constructor(public code: "email_unverified") {
    super(code);
  }
}

const isUnique = (e: unknown) => /UNIQUE|constraint/i.test(String(e));

export async function linkIdentity(db: D1Database, id: Identity, now: number): Promise<number> {
  if (!id.emailVerified) throw new LinkError("email_unverified");
  const ts = new Date(now).toISOString();
  const email = id.email.trim().toLowerCase();

  const known = await db.prepare("SELECT user_id FROM identities WHERE provider = ? AND subject = ?").bind(id.provider, id.subject).first<{ user_id: number }>();
  if (known) {
    await db.batch([
      db.prepare("UPDATE identities SET email = ?, email_verified = 1, last_used_at = ? WHERE provider = ? AND subject = ?").bind(email, ts, id.provider, id.subject),
      db.prepare("UPDATE users SET name = COALESCE(name, ?) WHERE id = ?").bind(id.name, known.user_id),
    ]);
    return Number(known.user_id);
  }

  const userByEmail = () => db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: number }>();
  let user = await userByEmail();
  if (!user) {
    try {
      const r = await db.prepare("INSERT INTO users (email, name, created_at) VALUES (?, ?, ?)").bind(email, id.name, ts).run();
      user = { id: Number(r.meta.last_row_id) };
    } catch (e) {
      // Another sign-in for the same address made the account first.
      if (!isUnique(e)) throw e;
      user = await userByEmail();
      if (!user) throw e;
    }
  } else if (id.name) {
    await db.prepare("UPDATE users SET name = COALESCE(name, ?) WHERE id = ?").bind(id.name, user.id).run();
  }

  // OR IGNORE: if the same sign-in raced us, the row it wrote wins and is returned below.
  await db
    .prepare("INSERT OR IGNORE INTO identities (provider, subject, user_id, email, email_verified, created_at, last_used_at) VALUES (?, ?, ?, ?, 1, ?, ?)")
    .bind(id.provider, id.subject, user.id, email, ts, ts)
    .run();
  const linked = await db.prepare("SELECT user_id FROM identities WHERE provider = ? AND subject = ?").bind(id.provider, id.subject).first<{ user_id: number }>();
  return Number(linked?.user_id ?? user.id);
}
