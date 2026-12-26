import { auth } from "@clerk/nextjs/server";
import { ownsProject } from "../../../../../../ownership.mjs";
import { jobs } from "../../../../../../queue.mjs";

async function route(request, { params }) {
  return jobs(request, await params, await auth(), ownsProject);
}
export { route as GET, route as POST, route as DELETE };
