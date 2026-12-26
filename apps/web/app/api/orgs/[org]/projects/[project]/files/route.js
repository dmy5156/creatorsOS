import { auth } from "@clerk/nextjs/server";
import { ownsProject } from "../../../../../../ownership.mjs";
import { handleFiles } from "../../../../../../storage.mjs";

async function files(request, { params }) {
  return handleFiles(request, await params, await auth(), ownsProject);
}
export { files as GET, files as POST, files as DELETE };
