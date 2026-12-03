// POST /api/waitlist  (JSON from forms.js, or a plain urlencoded form post without JavaScript)
import { handleWaitlist, methodNotAllowed, type Env } from "../../server/waitlist";

export const onRequestPost: PagesFunction<Env> = ({ request, env }) => handleWaitlist(request, env);
// Every other method gets a 405 instead of falling through to the 404 page.
export const onRequest: PagesFunction<Env> = () => methodNotAllowed();
