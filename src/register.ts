import { createHash, randomUUID } from "node:crypto";
import { allowed, branchOf, requireGrant } from "./access.ts";
import { ApiError } from "./auth.ts";
import { catalogueChoices, validateChoices } from "./choices.ts";
import {
  fields,
  employees,
  shared,
  numeric,
  privateKeys,
  parseValue,
} from "./register-fields.ts";

const statusMap = { "In stock": "OPEN", Booked: "BOOKED", Sold: "SOLD" };
const reverse = { OPEN: "In stock", BOOKED: "Booked", SOLD: "Sold" };
const fail = (message, status = 400) => {
  throw new ApiError(status, message);
};
const version = (car, info) =>
  createHash("sha256")
    .update(JSON.stringify([car, info?.revision]))
    .digest("hex");
export function registerStore(store, access, dashboard) {
  const { db } = store;
  if (!db?.postgres) db.exec(
    "CREATE TABLE IF NOT EXISTS Register(id TEXT PRIMARY KEY,branch TEXT NOT NULL,content TEXT NOT NULL,revision TEXT NOT NULL)",
  );
  const find = db.prepare("SELECT * FROM Register WHERE id=?");
  const save = db.prepare("INSERT INTO Register VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET branch=excluded.branch,content=excluded.content,revision=excluded.revision");
  function context(user) {
    const can = (k) => user.admin || user.permissions.includes(k);
    const settings = catalogueChoices(db);
    const staff = can("registerContacts")
      ? access
          .staff()
          .filter(
            (p) =>
              p.active &&
              (user.admin || p.branches.some((id) => allowed(user, id))),
          )
      : [];
    const directory = Object.fromEntries(
      staff.map((p) => [
        p.name + " · " + (p.employeeId || p.username) + " (" + p.username + ")",
        p.employeeId || p.id,
      ]),
    );
    const columns = fields(settings, Object.keys(directory)).map((col) => {
      const finance =
        (col.type === "money" && col.key !== "price") ||
        ["gst", "mode", "lender"].includes(col.key);
      const hidden =
        (finance && !can("registerFinance")) ||
        (privateKeys.has(col.key) && !can("registerContacts"));
      const grant = {
        price: "price",
        stock: "stock",
        location: "transfer",
        transfer: "transfer",
      }[col.key];
      return {
        ...col,
        hidden,
        locked: hidden || col.type === "locked" || (!!grant && !can(grant)),
      };
    });
    return { columns, directory, settings };
  }
  function values(car, info) {
    const v = info ? JSON.parse(info.content) : {};
    if (car) {
      for (const k of shared) v[k] = String(car[k] ?? "");
      if (!v.stock || ["Booked", "Sold"].includes(car.status))
        v.stock = statusMap[car.status] || car.status;
    }
    return v;
  }
  // The sheet and dashboard must resolve a linked listing to a single row.
  function eachRow(user, visit) {
    const records = new Map(
      db
        .prepare("SELECT * FROM Register")
        .all()
        .map((r) => [r.id, r]),
    );
    function add(id, car, info) {
      const branch = car ? branchOf(car) : info.branch;
      if (!allowed(user, branch)) return;
      visit(branch, values(car, info), car, info, id);
    }
    for (const car of store.list()) {
      add(car.id, car, records.get(car.id));
      records.delete(car.id);
    }
    for (const info of records.values()) add(info.id, null, info);
  }
  function read(user) {
    const { columns, directory, settings } = context(user);
    const rows = [];
    eachRow(user, (branch, v, car, info, id) => {
      for (const col of columns) if (col.hidden) delete v[col.key];
      rows.push({
        id,
        branch,
        version: version(car, info),
        published: !!car,
        city: car?.city || "",
        values: v,
      });
    });
    return {
      rows,
      columns,
      directory,
      models: settings.models,
    };
  }
  function write(user, changes) {
    if (!Array.isArray(changes) || !changes.length)
      fail("Supply at least one row.");
    db.exec("BEGIN IMMEDIATE");
    try {
      const { columns, directory, settings } = context(user);
      const seen = new Set();
      for (const change of changes) {
        const { id, branch, values: patch } = change || {};
        if (
          typeof id !== "string" ||
          !/^[-\w]{1,100}$/.test(id) ||
          seen.has(id) ||
          !patch ||
          typeof patch !== "object" ||
          Array.isArray(patch)
        )
          fail("Invalid row or duplicate ID.");
        seen.add(id);
        const car = store.get(id),
          info = find.get(id);
        const existing = !!(info || car);
        const bad = (msg, status = 400) => fail(id + " · " + msg, status);
        const current = car ? branchOf(car) : info?.branch;
        if (
          (existing && !allowed(user, current)) ||
          !user.branches.some((b) => b.active && b.id === branch)
        )
          bad("Branch access denied", 403);
        if (
          existing
            ? change.version !== version(car, info)
            : change.version !== null || !/^nu-reg-[a-f0-9-]{36}$/.test(id)
        )
          bad("Row changed. Refresh to compare before saving.", 409);
        requireGrant(user, existing ? "edit" : "add");
        if (existing && branch !== current) requireGrant(user, "transfer");
        const booked =
          car &&
          db
            .prepare(
              "SELECT 1 FROM Reservation WHERE vehicleId=? AND state='Booked'",
            )
            .get(id);
        if (
          booked &&
          (current !== branch ||
            ["stock", "location", "transfer", "delivery", "sale"].some((k) =>
              Object.hasOwn(patch, k),
            ))
        )
          bad("Active booking. Update it through CRM.", 409);
        const v = values(car, info);
        const operationalStock = info && JSON.parse(info.content).stock;
        for (const [k, raw] of Object.entries(patch)) {
          const col = columns.find((c) => c.key === k);
          if (!col || col.locked) bad("Protected field " + k, 403);
          try {
            v[k] = parseValue(col, raw);
          } catch (e) {
            bad(e.message);
          }
          if (Object.hasOwn(employees, k))
            v[employees[k]] = v[k] ? directory[v[k]] : "";
        }
        if (!car && !v.registration) bad("Registration no is required");
        if (
          ("model" in patch || "make" in patch) &&
          v.model &&
          !settings.models[v.make]?.includes?.(v.model)
        )
          bad("Choose a model for this make");
        if (v.stock === "BOOKED" && "stock" in patch && !user.admin)
          bad("Confirm a booking in CRM", 403);
        if (car) {
          const next = { ...car, branchId: branch };
          for (const k of shared)
            if (k in patch) {
              if (!v[k] && k !== "variant") bad("Missing " + k);
              next[k] = numeric.includes(k) ? Number(v[k]) : v[k];
            }
          if ("stock" in patch) {
            if (!v.stock) bad("Choose a stock status");
            if (car.status === "Booked" && !user.admin)
              bad("Release booking through CRM", 403);
            if (Object.hasOwn(reverse, v.stock)) next.status = reverse[v.stock];
          }
          try {
            validateChoices(next, car, settings);
          } catch (e) {
            bad(e.message);
          }
          db.prepare("UPDATE Vehicle SET record=? WHERE id=?").run(
            JSON.stringify(next),
            id,
          );
          for (const k of shared) delete v[k];
          if (!("stock" in patch) && operationalStock)
            v.stock = operationalStock;
          else if (
            Object.hasOwn(reverse, v.stock) ||
            !Object.hasOwn(patch, "stock")
          )
            delete v.stock;
        }
        save.run(id, branch, JSON.stringify(v), randomUUID());
        dashboard.record(
          user,
          { id, branchId: branch },
          existing ? "edited" : "added",
        );
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function publish(user, vehicle, expected) {
    const info = find.get(vehicle.id);
    if (!info && !expected) return;
    requireGrant(user, "inventory");
    if (
      !info ||
      !allowed(user, info.branch) ||
      expected !== version(null, info)
    )
      fail("Register row already in use or changed", 409);
    if (branchOf(vehicle) !== info.branch) requireGrant(user, "transfer");
    const privateData = JSON.parse(info.content);
    if (String(vehicle.price) !== (privateData.price || "0"))
      requireGrant(user, "price");
    if (
      ["BOOKED", "SOLD"].includes(privateData.stock) &&
      statusMap[vehicle.status] !== privateData.stock
    )
      fail("Review the stock status before publishing");
    for (const key of shared) delete privateData[key];
    if (Object.hasOwn(reverse, privateData.stock)) delete privateData.stock;
    save.run(
      vehicle.id,
      branchOf(vehicle),
      JSON.stringify(privateData),
      randomUUID(),
    );
  }
  return { read, write, publish, eachRow };
}
