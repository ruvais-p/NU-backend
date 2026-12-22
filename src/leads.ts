import { ApiError } from "./auth.ts";

export const pipelineStages = [
  "New",
  "Contact attempted",
  "Contacted",
  "Qualified",
  "Test drive scheduled",
  "Test drive completed",
  "Negotiation",
  "Booking confirmed",
  "Booking cancelled",
  "Payment and documentation",
  "On hold",
  "Won",
  "Lost",
];

export function vehicleTitle(car) {
  return [car.year, car.make, car.model, car.variant].join(" ").trim();
}

export function leadStore(db) {
  if (!db?.postgres) db.exec(`CREATE TABLE IF NOT EXISTS Lead (
    phone TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'New',
    firstVerifiedAt TEXT, lastVerifiedAt TEXT, name TEXT
  )`);
  // Wishlist writes already require a verified session. Historical timestamps were never recorded.
  db.prepare(`INSERT INTO Lead(phone)
    SELECT DISTINCT phone FROM wishlist WHERE length(phone)=13 AND phone LIKE '+91%' ON CONFLICT DO NOTHING`).run();
  // Keep the vehicle and offer as submitted, even after a listing changes or is removed.
  if (!db?.postgres) db.exec(`CREATE TABLE IF NOT EXISTS BidLead (
    phone TEXT NOT NULL, name TEXT NOT NULL, vehicleId TEXT NOT NULL,
    vehicleTitle TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0),
    createdAt TEXT NOT NULL, PRIMARY KEY(phone, vehicleId, amount)
  )`);
  if (!db.postgres && !db.prepare("SELECT 1 FROM pragma_table_info('Lead') WHERE name='name'").get()) {
    // Keep the latest verified name from requests submitted before this migration.
    db.exec(`BEGIN;
      ALTER TABLE Lead ADD COLUMN name TEXT;
      WITH requests AS (
        SELECT phone, name, createdAt FROM BidLead
        UNION ALL
        SELECT phone, name, createdAt FROM VehicleEnquiry WHERE kind IN ('Booking', 'Test drive')
      ), ranked AS (
        SELECT phone, trim(name) AS name,
          row_number() OVER (PARTITION BY phone ORDER BY julianday(createdAt) DESC) AS position
        FROM requests WHERE length(trim(name)) BETWEEN 1 AND 100
      )
      UPDATE Lead SET name = ranked.name FROM ranked
      WHERE Lead.phone = ranked.phone AND ranked.position = 1 AND Lead.lastVerifiedAt IS NOT NULL;
      COMMIT;`);
  }
  return {
    name(phone: string) {
      return db.prepare("SELECT name FROM Lead WHERE phone=?").get(phone)?.name ?? null;
    },
    rememberName(phone: string, name: string) {
      db.prepare("UPDATE Lead SET name=? WHERE phone=?").run(name, phone);
    },
    bid(phone: string, name: string, car, createdAt = new Date().toISOString()) {
      return db.prepare(
        `INSERT INTO BidLead(phone,name,vehicleId,vehicleTitle,amount,createdAt)
         VALUES(?,?,?,?,?,?) ON CONFLICT(phone,vehicleId,amount) DO NOTHING`,
      ).run(phone, name, car.id, vehicleTitle(car), car.biddingAmount, createdAt).changes > 0;
    },
    bids() {
      return {
        items: db.prepare(`SELECT b.*, v.id IS NULL AS removed FROM BidLead b
          LEFT JOIN Vehicle v ON v.id = b.vehicleId
          ORDER BY b.createdAt DESC, b.rowid DESC`).all(),
      };
    },
    verified(phone: string) {
      const now = new Date().toISOString();
      const first = db.prepare(`INSERT INTO Lead(phone,firstVerifiedAt,lastVerifiedAt) VALUES(?,?,?)
        ON CONFLICT(phone) DO UPDATE SET firstVerifiedAt=excluded.firstVerifiedAt,lastVerifiedAt=excluded.lastVerifiedAt
        WHERE Lead.lastVerifiedAt IS NULL`).run(phone, now, now).changes > 0;
      if(!first)db.prepare('UPDATE Lead SET lastVerifiedAt=? WHERE phone=?').run(now,phone);
      return first;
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
