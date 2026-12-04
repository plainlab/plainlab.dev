// Every /short-lets/api/* request. The logic lives in src/short-lets/api.ts (outside functions/, so Pages doesn't route it).
// waitUntil lets password-reset emails go out after the response, so its timing is the same for every email.
import { handleApi, type Env } from "../../../src/short-lets/api";

export const onRequest: PagesFunction<Env> = ({ request, env, waitUntil }) => handleApi(request, env, Date.now(), { waitUntil });
