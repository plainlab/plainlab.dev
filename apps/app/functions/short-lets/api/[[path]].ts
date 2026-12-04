// Every /short-lets/api/* request. The logic lives in src/short-lets/api.ts (outside functions/, so Pages doesn't route it).
// waitUntil lets password-reset emails go out after the response, so its timing is the same for every email.
// noindex makes sure every response, whatever path it took, carries X-Robots-Tag (app.plainlab.dev stays out of search).
import { handleApi, type Env } from "../../../src/short-lets/api";
import { noindex } from "../../../src/shared/http";

export const onRequest: PagesFunction<Env> = async ({ request, env, waitUntil }) => noindex(await handleApi(request, env, Date.now(), { waitUntil }));
