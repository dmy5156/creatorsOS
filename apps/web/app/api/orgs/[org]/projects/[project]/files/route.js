import { auth } from "@clerk/nextjs/server";
import { inWorkspace } from "../../../../../../database.mjs";
import { handleFiles } from "../../../../../../storage.mjs";

async function files(request, { params }) {
  return handleFiles(request, await params, await auth(), async (org, project) => {
    if (!process.env.DATABASE_URL) throw new Error("Missing database");
    const rows = await inWorkspace(
      org,
      (sql) => sql`select id from creator_projects where org_id=${org} and id=${project}`,
    );
    return rows.length === 1;
  });
}
export { files as GET, files as POST, files as DELETE };
