import { auth } from "@clerk/nextjs/server";
import { ownsProject } from "../../../../../../ownership.mjs";
import { composition } from "../../../../../../storage.mjs";

async function route(request, { params }) {
  return composition(request, await params, await auth(), ownsProject);
}
export { route as GET, route as PUT };
