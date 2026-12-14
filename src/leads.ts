import { ApiError } from "./auth.ts";

export const pipelineStages = [
  "New",
  "Contacted",
  "Qualified",
  "Test drive scheduled",
  "Won",
  "Lost",
];

export function leadStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS Lead (
    phone TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'New',
    firstVerifiedAt TEXT, lastVerifiedAt TEXT
  )`);
  // Wishlist writes already require a verified session. Historical timestamps were never recorded.
  db.exec(`INSERT OR IGNORE INTO Lead(phone)
    SELECT DISTINCT phone FROM wishlist WHERE length(phone)=13 AND phone LIKE '+91%'`);
  return {
    verified(phone: string) {
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO Lead(phone,firstVerifiedAt,lastVerifiedAt) VALUES(?,?,?)
        ON CONFLICT(phone) DO UPDATE SET lastVerifiedAt=excluded.lastVerifiedAt`,
      ).run(phone, now, now);
    },
    list() {
      return {
        stages: pipelineStages,
        items: db
          .prepare("SELECT * FROM Lead ORDER BY lastVerifiedAt DESC, phone")
          .all(),
      };
    },
    update(phone: string, status: string) {
      if (!pipelineStages.includes(status))
        throw new ApiError(400, "Choose a valid pipeline stage.");
      if (
        !db.prepare("UPDATE Lead SET status=? WHERE phone=?").run(status, phone)
          .changes
      )
        throw new ApiError(404, "Lead not found.");
      return { phone, status };
    },
  };
}
