import { registerStore } from "./register.ts";
import { shared } from "./register-fields.ts";
import { dashboardStore } from "./dashboard.ts";
import { salesStore } from "./sales.ts";
import { catalogueChoices, editChoices, validateChoices } from "./choices.ts";
import {
  accessStore,
  allowed,
  branchOf,
  checkBranch,
  requireGrant,
} from "./access.ts";
import { ApiError } from "./auth.ts";
import { cars } from "./inventory.ts";
import { cretaDetail } from "./detail.ts";

function fail(code, message) {
  throw new ApiError(code, message);
}
// Keep newer sheet values when an older listing form saves unrelated edits.
function mergeShared(current, submitted, original) {
  const merged = { ...submitted };
  for (const key of shared) {
    if (submitted[key] === original[key]) merged[key] = current[key];
    else if (current[key] !== original[key] && current[key] !== submitted[key])
      fail(
        409,
        "Another user changed " + key + ". Reopen the vehicle to review it.",
      );
  }
  return merged;
}
function shape(value, sample) {
  if (Array.isArray(sample))
    return (
      Array.isArray(value) &&
      value.every((item) =>
        Array.isArray(sample[0])
          ? Array.isArray(item) &&
            item.length === sample[0].length &&
            item.every((v) => typeof v === "string")
          : shape(item, sample[0]),
      )
    );
  if (sample && typeof sample === "object")
    return (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.entries(sample).every(([key, example]) =>
        shape(value[key], example),
      )
    );
  return (
    typeof value === typeof sample &&
    (typeof sample !== "number" || (Number.isFinite(value) && value >= 0))
  );
}
export function adminApi(store) {
  const db = store.db;
  const access = db && accessStore(db);
  const sales = db && salesStore(store, access);
  const dashboard = db && dashboardStore(store, access);
  if (!db?.postgres) db?.exec(
    "CREATE TABLE IF NOT EXISTS CatalogueSettings(id INTEGER PRIMARY KEY,content TEXT NOT NULL)",
  );
  const register = db && registerStore(store, access, dashboard);
  const listeners = new Set();
  function notify(branches) {
    if (branches.size) for (const listener of listeners) listener(branches);
  }
  return (method, path, headers, body, ip) => {
    const token = (headers.get("cookie") || "").match(
      /(?:^|;\s*)nu_admin=([a-f0-9]+)/,
    )?.[1];
    if (
      method !== "GET" &&
      !headers.get("content-type")?.toLowerCase().startsWith("application/json")
    )
      fail(415, "Send a JSON request.");
    if (method === "POST" && ["login", "recover", "credentials"].includes(path))
      return access.authenticate(path, body, token, ip);
    const user = access.session(token);
    if (path === "session" && method === "GET") return user;
    if (path === "logout" && method === "POST") {
      access.logout(token);
      return { adminCookie: "" };
    }
    if (path === "dashboard" && method === "GET")
      return dashboard.report(user, register);
    if (path === "sales") {
      if (
        !["leads", "bids", "enquiries"].some((k) =>
          user.permissions.includes(k),
        )
      )
        fail(403, "Sales access required.");
      if (method === "GET") return sales.list(user);
      if (method === "PUT") return sales.save(body, false, user);
    }
    if (
      path === "settings" &&
      method === "GET" &&
      (user.admin || user.permissions.includes("inventory"))
    )
      return catalogueChoices(db);
    if (path === "register/updates" && method === "GET") {
      requireGrant(user, "inventory");
      return {
        subscribe(send, close) {
          const listener = (branches) => {
            try {
              const current = access.session(token);
              requireGrant(current, "inventory");
              if ([...branches].some((branch) => allowed(current, branch)))
                send();
            } catch {
              close();
            }
          };
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
    }
    if (path === "register" && ["GET", "PUT"].includes(method)) {
      requireGrant(user, "inventory");
      if (method === "PUT") {
        register.write(user, body.changes);
        notify(
          new Set(
            body.changes
              .filter(({ values }) =>
                shared.some((key) => Object.hasOwn(values, key)),
              )
              .map(({ branch }) => branch),
          ),
        );
      }
      return register.read(user);
    }
    if (!path.startsWith("vehicles")) {
      if (!user.admin) fail(403, "Admin access required.");
      if (path === "directory" && method === "GET") return access.directory();
      if (["staff", "branches", "roles"].includes(path) && method === "POST")
        return access.manage(path, body);
      if (path === "leads" && method === "GET") return store.leads.list();
      if (path === "bids" && method === "GET") return store.leads.bids();
      if (path === "enquiries" && method === "GET") return store.enquiries();
      if (path === "leads" && method === "PUT")
        return sales.save(body, true, user);
      if (path === "settings" && method === "POST")
        return editChoices(store, body);
      fail(404, "Route not found.");
    }
    requireGrant(user, "inventory");
    if (path === "vehicles" && method === "GET") {
      const items = store.list().filter((c) => allowed(user, branchOf(c)));
      return {
        items,
        photos: items.reduce(
          (sum, c) => sum + (store.detail(c.id)?.gallery?.length || 0),
          0,
        ),
        enquiries: user.admin
          ? db.prepare("SELECT count(*) AS n FROM VehicleEnquiry").get().n
          : null,
      };
    }
    const id = path.match(/^vehicles\/([\w-]+)$/)?.[1];
    const previous = id && store.get(id);
    if (id && !previous) fail(404, "Vehicle not found.");
    if (previous) checkBranch(user, branchOf(previous));
    const reserved =
      id &&
      db
        .prepare(
          "SELECT 1 FROM Reservation WHERE vehicleId=? AND state='Booked'",
        )
        .get(id);
    if (id && method === "GET")
      return {
        vehicle: previous,
        detail: store.detail(id),
        sharedValues: Object.fromEntries(
          shared.map((key) => [key, previous[key]]),
        ),
      };
    if (id && method === "DELETE") {
      requireGrant(user, "remove");
      if (reserved)
        fail(409, "Cancel the booking before deleting this vehicle.");
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM wishlist WHERE vehicle=?").run(id);
        db.prepare("DELETE FROM Register WHERE id=?").run(id);
        db.prepare("DELETE FROM Vehicle WHERE id=?").run(id);
        dashboard.record(user, previous, "removed");
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return { id };
    }
    if (
      (path === "vehicles" && method === "POST") ||
      (id && method === "PUT")
    ) {
      const { vehicle, detail: d } = body;
      // Shared inventory fields are owned by the data punching sheet. Ignore
      // values from an older editor payload, even when they include those keys.
      const v = previous && vehicle
        ? { ...mergeShared(previous, vehicle, Object.fromEntries(shared.map((key) => [key, vehicle[key]]))),
            ...Object.fromEntries(shared.map((key) => [key, previous[key]])) }
        : vehicle;
      if (
        !shape(v, cars[0]) ||
        !/^[-\w]{1,100}$/.test(v.id) ||
        !v.make.trim() ||
        !v.model.trim() ||
        !Number.isInteger(v.owner) ||
        (id && id !== v.id)
      )
        fail(400, "Check the vehicle fields, ID and owner number.");
      if (
        v.biddingAmount !== undefined &&
        (!Number.isSafeInteger(v.biddingAmount) || v.biddingAmount <= 0)
      )
        fail(
          400,
          "Enter a positive bidding amount in whole rupees or leave it blank.",
        );
      requireGrant(user, id ? "edit" : "add");
      const target = branchOf(v);
      if (!user.branches.some((b) => b.id === target && b.active))
        fail(403, "Choose an active branch in your assignment.");
      if (previous && branchOf(previous) !== target)
        requireGrant(user, "transfer");
      if (previous && previous.price !== v.price) requireGrant(user, "price");
      if (previous?.biddingAmount !== v.biddingAmount)
        requireGrant(user, "offer");
      if (
        (previous?.status ?? "In stock") !== v.status ||
        !!previous?.waitlist !== !!v.waitlist
      )
        requireGrant(user, "stock");
      if (reserved && (v.status !== "Booked" || branchOf(previous) !== target))
        fail(409, "This vehicle has an active booking. Update it from CRM.");
      if (previous?.status === "Booked" && v.status !== "Booked" && !user.admin)
        fail(403, "Only Admin can release booked stock.");
      if (!user.admin && v.status === "Booked" && previous?.status !== "Booked")
        fail(403, "Confirm a booking in CRM.");
      validateChoices(v, previous, catalogueChoices(db));
      if (!d || typeof d !== "object" || Array.isArray(d))
        fail(400, "Invalid vehicle details.");
      const mapping = ["overview", "specs", "checks"];
      function detailValid(value, template) {
        return Object.entries(value).every(
          ([k, val]) =>
            Object.hasOwn(template, k) &&
            (mapping.includes(k)
              ? val &&
                typeof val === "object" &&
                !Array.isArray(val) &&
                Object.values(val).every((v) => typeof v === "string")
              : k === "report"
                ? val &&
                  typeof val === "object" &&
                  !Array.isArray(val) &&
                  detailValid(val, template[k])
                : shape(val, template[k])),
        );
      }
      if (
        (d.report &&
          !["score", "date", "integrity", "systems", "checks"].every((k) =>
            Object.hasOwn(d.report, k),
          )) ||
        !detailValid(d, cretaDetail) ||
        d.gallery?.some((g) => !/^https?:\/\//i.test(g.src))
      )
        fail(400, "Check the detail fields and gallery URLs.");
      if (!id && store.get(v.id)) fail(409, "This vehicle ID is in use.");
      db.exec("BEGIN IMMEDIATE");
      try {
        if (!id) register.publish(user, v, body.registerVersion);
        db.prepare(
          "INSERT INTO Vehicle VALUES(?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record",
        ).run(v.id, JSON.stringify(v));
        db.prepare("INSERT INTO VehicleDetail VALUES(?,?) ON CONFLICT(vehicleId) DO UPDATE SET content=excluded.content").run(
          v.id,
          JSON.stringify(d),
        );
        dashboard.record(user, v, id ? "edited" : "added");
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      if (shared.some((key) => previous?.[key] !== v[key]))
        notify(new Set([target]));
      return { id: v.id };
    }
    fail(404, "Route not found.");
  };
}
