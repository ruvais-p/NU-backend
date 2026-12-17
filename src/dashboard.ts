import { allowed, branchOf, sectionFor } from "./access.ts";
import { ApiError } from "./auth.ts";

const dayMs = 86400000;
const indiaDay = (time: number) =>
  new Date(time + 330 * 60000).toISOString().slice(0, 10);

export function dashboardStore(store, access) {
  const db = store.db;
  if (db.postgres) db.prepare("INSERT INTO InventoryTracking VALUES (1,?) ON CONFLICT DO NOTHING").run(new Date().toISOString());
  else db.exec(`
    CREATE TABLE IF NOT EXISTS InventoryActivity (
      id INTEGER PRIMARY KEY, at TEXT NOT NULL, staffId TEXT NOT NULL,
      branchId TEXT NOT NULL, vehicleId TEXT NOT NULL, action TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS InventoryTracking (
      id INTEGER PRIMARY KEY CHECK(id=1), startedAt TEXT NOT NULL
    );
    INSERT OR IGNORE INTO InventoryTracking VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
    CREATE INDEX IF NOT EXISTS InventoryActivityTime ON InventoryActivity(at);
    CREATE INDEX IF NOT EXISTS SalesActivityTime ON SalesActivity(at);
  `);

  function record(user, car, action) {
    db.prepare(
      "INSERT INTO InventoryActivity(at,staffId,branchId,vehicleId,action) VALUES(?,?,?,?,?)",
    ).run(new Date().toISOString(), user.id, branchOf(car), car.id, action);
  }

  function report(user, register) {
    const can = (name: string) => user.permissions.includes(name);
    const sales = ["leads", "bids", "enquiries"].some(can);
    const inventory = can("inventory");
    const inventoryActivity = inventory && ["add", "edit", "remove"].some(can);
    if (!sales && !inventory)
      throw new ApiError(403, "Dashboard access required.");
    const now = Date.now();
    const dates = Array.from({ length: 180 }, (_, i) =>
      indiaDay(now - (179 - i) * dayMs),
    );
    const from = new Date(
      Date.parse(dates[0] + "T00:00:00+05:30"),
    ).toISOString();
    const until = new Date(now).toISOString();
    const daily = new Map();
    const staff = user.admin
      ? [
          { id: "admin", name: user.name },
          ...access.staff().map(({ id, name }) => ({ id, name })),
        ]
      : [];
    const stock = new Map();

    const sheet = new Map();
    const movements = new Map();
    if (inventory)
      register.eachRow(user, (branchId, values, car) => {
        if (car) {
          const counts = stock.get(branchId) ?? {};
          counts[car.status] = (counts[car.status] ?? 0) + 1;
          stock.set(branchId, counts);
        }
        // Return counts only. Customer, employee and financial data stay in the sheet.
        const groups = sheet.get(branchId) ?? {};
        for (const key of [
          "stock",
          "make",
          "fuel",
          "source",
          "location",
          "year",
        ]) {
          const counts = (groups[key] ??= Object.create(null));
          const label = values[key] || "Not entered";
          counts[label] = (counts[label] ?? 0) + 1;
        }
        sheet.set(branchId, groups);
        for (const field of ["physical", "delivery"]) {
          const day = values[field];
          if (!day || day < dates[0] || day > dates.at(-1)) continue;
          const key = JSON.stringify([branchId, day]);
          const row = movements.get(key) ?? { branchId, day, counts: {} };
          row.counts[field] = (row.counts[field] ?? 0) + 1;
          movements.set(key, row);
        }
      });

    // One saved update counts once in the total even if it includes several milestones.
    function count(at, branchId, staffId, metrics: string[]) {
      if (
        !user.admin &&
        (staffId !== user.id || !branchId || !allowed(user, branchId))
      )
        return;
      const day = indiaDay(Date.parse(at));
      const key = JSON.stringify([day, branchId, staffId]);
      const bucket = daily.get(key) ?? { day, branchId, staffId, counts: {} };
      for (const metric of metrics)
        bucket.counts[metric] = (bucket.counts[metric] ?? 0) + 1;
      daily.set(key, bucket);
    }

    if (sales) {
      const rows = db
        .prepare(
          `SELECT a.at,a.channel,a.changes,json_extract(a.recordId,'$[0]') kind,
            COALESCE(json_extract(a.changes,'$.activityBranch'),
              (SELECT json_extract(b.changes,'$.branchId')
               FROM SalesActivity b WHERE b.recordId=a.recordId AND b.revision<=a.revision
                 AND json_extract(b.changes,'$.branchId') IS NOT NULL
               ORDER BY b.revision DESC LIMIT 1),'') AS branchId
           FROM SalesActivity a WHERE a.at BETWEEN ? AND ?`,
        )
        .iterate(from, until);
      for (const event of rows) {
        if (!can(sectionFor(event.kind))) continue;
        const c = JSON.parse(event.changes);
        const branchId = event.branchId;
        const metrics = ["activity", "crm"];
        if (event.channel) metrics.push("contacts");
        if (c.ownerId && c.ownerId === c.recordedById) metrics.push("claims");
        if (c.followStatus === "Completed") metrics.push("followUps");
        if (c.driveStatus === "Completed") metrics.push("drives");
        if (c.bookingState === "Booked") metrics.push("bookings");
        if (c.bookingState === "Sold") metrics.push("sold");
        if (c.bookingState === "Cancelled") metrics.push("cancelled");
        count(event.at, branchId, c.recordedById || "legacy", metrics);
      }
    }
    if (inventoryActivity) {
      for (const event of db
        .prepare(
          "SELECT at,staffId,branchId,action FROM InventoryActivity WHERE at BETWEEN ? AND ?",
        )
        .iterate(from, until)) {
        count(event.at, event.branchId, event.staffId, [
          "activity",
          "inventory",
          event.action,
        ]);
      }
    }
    if (
      user.admin &&
      Array.from(daily.values()).some((r) => r.staffId === "legacy")
    )
      staff.push({ id: "legacy", name: "Earlier manual entries" });
    return {
      dates,
      asOf: until,
      staff,
      sales,
      inventory,
      trackingSince: inventoryActivity
        ? db.prepare("SELECT startedAt FROM InventoryTracking").get().startedAt
        : null,
      branches: user.branches.map(({ id, name }) => ({ id, name })),
      daily: Array.from(daily.values()),
      stock: Object.fromEntries(stock),
      sheet: Object.fromEntries(sheet),
      movements: Array.from(movements.values()),
    };
  }
  return { record, report };
}
