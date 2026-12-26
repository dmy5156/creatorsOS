import { inWorkspace } from "./database.mjs";
export async function ownsProject(org, project) {
  if (!process.env.DATABASE_URL) throw new Error("Missing database");
  const rows = await inWorkspace(
    org,
    (sql) => sql`select id from creator_projects where org_id=${org} and id=${project}`,
  );
  return rows.length === 1;
}
