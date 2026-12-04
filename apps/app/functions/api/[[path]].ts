// /api/*: the PlainLab account (who is signed in, email sign-in codes, sign-out, the launcher's app list).
import { handleAccounts, type Env } from "../../src/accounts/api";
import { noindex } from "../../src/shared/http";

export const onRequest: PagesFunction<Env> = async ({ request, env }) => noindex(await handleAccounts(request, env, Date.now()));
