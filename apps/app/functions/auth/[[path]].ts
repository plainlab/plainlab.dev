// /auth/*: "Continue with Google" (start and callback) and, on localhost only, the fake Google provider.
import { handleAccounts, type Env } from "../../src/accounts/api";
import { noindex } from "../../src/shared/http";

export const onRequest: PagesFunction<Env> = async ({ request, env }) => noindex(await handleAccounts(request, env, Date.now()));
