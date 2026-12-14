import {catalogueChoices,editChoices,validateChoices} from './choices.ts';
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { ApiError } from "./auth.ts";
import { cars } from "./inventory.ts";
import { cretaDetail } from "./detail.ts";

function fail(code, message) {
  throw new ApiError(code, message);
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
  const sessions = new Map<string, number>();
  const failures = new Map<string, { count: number; end: number }>();
  function setCredentials(name, password) {
    const salt = randomBytes(16).toString("hex");
    db.prepare("INSERT OR REPLACE INTO AdminAccount VALUES(1,?,?,?)").run(
      name,
      salt,
      scryptSync(password, salt, 64).toString("hex"),
    );
    sessions.clear();
  }
  if (db) {
    db.exec("CREATE TABLE IF NOT EXISTS CatalogueSettings(id INTEGER PRIMARY KEY,content TEXT NOT NULL)");
    db.exec(
      "CREATE TABLE IF NOT EXISTS AdminAccount(id INTEGER PRIMARY KEY, username TEXT, salt TEXT, digest TEXT)",
    );
    if (
      !db.prepare("SELECT id FROM AdminAccount").get() &&
      process.env.ADMIN_USERNAME &&
      process.env.ADMIN_PASSWORD
    )
      setCredentials(process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD);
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
    if (
      method === "POST" &&
      ["login", "recover", "credentials"].includes(path)
    ) {
      const now = Date.now(),
        attempt = failures.get(ip);
      if (attempt && attempt.end > now && attempt.count >= 10)
        fail(429, "Try again in 15 minutes.");
      const account = db.prepare("SELECT * FROM AdminAccount").get();
      const validPassword = () =>
        account &&
        typeof body.password === "string" &&
        timingSafeEqual(
          Buffer.from(account.digest, "hex"),
          scryptSync(body.password, account.salt, 64),
        );
      const key = process.env.ADMIN_RECOVERY_KEY;
      const valid =
        path === "recover"
          ? key &&
            typeof body.recovery === "string" &&
            Buffer.byteLength(key) === Buffer.byteLength(body.recovery) &&
            timingSafeEqual(Buffer.from(key), Buffer.from(body.recovery))
          : (path === "login"
              ? body.username === account?.username
              : sessions.get(token) > now) && validPassword();
      if (!valid) {
        failures.set(
          ip,
          attempt && attempt.end > now
            ? { ...attempt, count: attempt.count + 1 }
            : { count: 1, end: now + 900000 },
        );
        fail(401, "Credentials were not accepted.");
      }
      failures.delete(ip);
      if (path !== "login") {
        if (
          typeof body.newUsername !== "string" ||
          !body.newUsername.trim() ||
          typeof body.newPassword !== "string" ||
          body.newPassword.length < 12
        )
          fail(
            400,
            "Enter a username and a password of at least 12 characters.",
          );
        setCredentials(body.newUsername.trim(), body.newPassword);
        return { adminCookie: "" };
      }
      for (const [key, end] of sessions) if (end <= now) sessions.delete(key);
      const id = randomBytes(32).toString("hex");
      sessions.set(id, now + 28800000);
      return { adminCookie: id };
    }
    if (!(sessions.get(token) > Date.now())) fail(401, "Sign in to continue.");
    if(path==='leads'&&method==='GET')return store.leads.list();
    if(path==='leads'&&method==='PUT')return store.leads.update(body.phone,body.status);
    if(path==='settings'&&method==='POST')return editChoices(store,body);
    if(path==='settings'&&method==='GET')return catalogueChoices(db);
    if (path === "logout" && method === "POST") {
      sessions.delete(token);
      return { adminCookie: "" };
    }
    if (path === "vehicles" && method === "GET")
      return {
        items: store.list(),
        photos: db
          .prepare(
            "SELECT coalesce(sum(json_array_length(content,'$.gallery')),0) AS n FROM VehicleDetail",
          )
          .get().n,
        enquiries: db.prepare("SELECT count(*) AS n FROM VehicleEnquiry").get()
          .n,
      };
    const id = path.match(/^vehicles\/([\w-]+)$/)?.[1];
    if (id && !store.get(id)) fail(404, "Vehicle not found.");
    if (id && method === "GET")
      return { vehicle: store.get(id), detail: store.detail(id) };
    if (id && method === "DELETE") {
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM wishlist WHERE vehicle=?").run(id);
        db.prepare("DELETE FROM Vehicle WHERE id=?").run(id);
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
      const { vehicle: v, detail: d } = body;
      if (
        !shape(v, cars[0]) ||
        !/^[-\w]{1,100}$/.test(v.id) ||
        !v.make.trim() ||
        !v.model.trim() ||
        !Number.isInteger(v.owner) ||
        (id && id !== v.id)
      )
        fail(400, "Check the vehicle fields, ID and owner number.");
      validateChoices(v,id&&store.get(id),catalogueChoices(db));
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
      db.exec("BEGIN");
      try {
        db.prepare(
          "INSERT INTO Vehicle VALUES(?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record",
        ).run(v.id, JSON.stringify(v));
        db.prepare("INSERT OR REPLACE INTO VehicleDetail VALUES(?,?)").run(
          v.id,
          JSON.stringify(d),
        );
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return { id: v.id };
    }
    fail(404, "Route not found.");
  };
}
