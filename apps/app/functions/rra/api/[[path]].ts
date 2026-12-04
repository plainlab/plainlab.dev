// Every /rra/api/* request. The logic lives in src/rra/api.ts (outside functions/, so Pages doesn't route it).
import { handleApi, type Env } from "../../../src/rra/api";

export const onRequest: PagesFunction<Env> = ({ request, env }) => handleApi(request, env);
