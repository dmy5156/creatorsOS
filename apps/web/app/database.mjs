import postgres from "postgres";

let db;
export function inWorkspace(org, operation) {
  db ??= postgres(process.env.DATABASE_URL, { max: 4 });
  return db.begin(async (sql) => {
    await sql`select set_config('app.org_id', ${org}, true)`;
    return operation(sql);
  });
}
