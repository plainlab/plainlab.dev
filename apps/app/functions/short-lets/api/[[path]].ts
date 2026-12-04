import { handleApi, type Env } from "../../../src/short-lets/api";

export const onRequest: PagesFunction<Env> = ({ request, env }) => handleApi(request, env);
