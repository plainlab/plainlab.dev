// Every /short-lets/api/* request. The logic lives in src/short-lets/api.ts (outside functions/, so Pages doesn't route it).
// waitUntil lets work run after the response is sent.
// noindex makes sure every response, whatever path it took, carries X-Robots-Tag (app.plainlab.dev stays out of search).
import { handleApi, type Env } from "../../../src/short-lets/api";
import { noindex } from "../../../src/shared/http";

export const onRequest: PagesFunction<Env> = async ({ request, env, waitUntil }) => noindex(await handleApi(request, env, Date.now(), { waitUntil }));
