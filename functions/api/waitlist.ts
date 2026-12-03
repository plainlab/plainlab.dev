// POST /api/waitlist  (JSON from forms.js, or a plain urlencoded form post without JavaScript)
import { handleWaitlist, type Env } from "../../server/waitlist";

export const onRequestPost: PagesFunction<Env> = ({ request, env }) => handleWaitlist(request, env);
