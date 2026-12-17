import {
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { ApiError } from "./auth.ts";

export const grants = {
  leads: "View leads",
  bids: "View bids",
  enquiries: "View enquiries",
  pool: "View unassigned previews",
  claim: "Claim work",
  release: "Release own work",
  team: "View other owners' records",
  assign: "Assign and reassign work",
  editSales: "Update sales stages and preferences",
  contact: "Log contacts and comments",
  follow: "Manage follow-ups",
  drive: "Manage test drives",
  approve: "Approve negotiated prices",
  book: "Confirm bookings",
  cancel: "Cancel confirmed bookings",
  deliver: "Complete sales",
  inventory: "View inventory",
  registerContacts: "Access private inventory contacts and identifiers",
  registerFinance: "Access inventory costs and sales amounts",
  add: "Add vehicles",
  edit: "Edit vehicle details and media",
  price: "Change selling prices",
  offer: "Change bidding amounts",
  stock: "Update availability",
  transfer: "Transfer vehicles between branches",
  remove: "Delete vehicles",
  allBranches: "Access all active branches",
};
export const sectionFor = (kind) =>
  kind === "Lead" ? "leads" : kind === "Bid" ? "bids" : "enquiries";
export function requireGrant(user, key) {
  if (!user.admin && !user.permissions.includes(key))
    throw new ApiError(403, "You do not have permission for this action.");
}
export function allowed(user, branchId) {
  return user.admin || user.branches.some((b) => b.id === branchId && b.active);
}
export function checkBranch(user, branchId) {
  if (!allowed(user, branchId))
    throw new ApiError(403, "This branch is outside your access.");
}
export const branchOf = (car) => car?.branchId || "main";
function invalid(msg): never {
  throw new ApiError(400, msg);
}
function field(value, required = false) {
  if (
    typeof value !== "string" ||
    value.length > 180 ||
    (required && !value.trim())
  )
    invalid("Check the required fields and use up to 180 characters.");
  return value.trim();
}
function secret(password) {
  if (typeof password !== "string" || password.length < 12)
    invalid("Use a password of at least 12 characters.");
  const salt = randomBytes(16).toString("hex");
  return { salt, digest: scryptSync(password, salt, 64).toString("hex") };
}

export function accessStore(db) {
  if (!db?.postgres) db.exec(`
    CREATE TABLE IF NOT EXISTS StaffRole(id TEXT PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE,permissions TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS Branch(id TEXT PRIMARY KEY,code TEXT UNIQUE COLLATE NOCASE,profile TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS Staff(id TEXT PRIMARY KEY,username TEXT UNIQUE COLLATE NOCASE,name TEXT NOT NULL,
      roleId TEXT NOT NULL REFERENCES StaffRole(id),branches TEXT NOT NULL,active INTEGER NOT NULL,
      salt TEXT NOT NULL,digest TEXT NOT NULL,profile TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS AdminAccount(id INTEGER PRIMARY KEY, username TEXT, salt TEXT, digest TEXT);
    CREATE TABLE IF NOT EXISTS Reservation(id TEXT PRIMARY KEY,recordId TEXT NOT NULL,vehicleId TEXT NOT NULL,branchId TEXT NOT NULL,
      staffId TEXT NOT NULL,createdAt TEXT NOT NULL,state TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS reservedStock ON Reservation(vehicleId) WHERE state='Booked';
    CREATE UNIQUE INDEX IF NOT EXISTS reservedRecord ON Reservation(recordId) WHERE state='Booked';
  `);
  const seed = db.prepare("INSERT INTO StaffRole VALUES(?,?,?) ON CONFLICT DO NOTHING");
  seed.run(
    "crm",
    "CRM Member",
    JSON.stringify([
      "leads",
      "bids",
      "enquiries",
      "pool",
      "claim",
      "release",
      "editSales",
      "contact",
      "follow",
      "drive",
      "book",
      "deliver",
      "inventory",
    ]),
  );
  seed.run(
    "inventory",
    "Inventory Manager",
    JSON.stringify(["inventory", "add", "edit", "price", "offer", "stock"]),
  );
  db.prepare("INSERT INTO Branch VALUES(?,?,?) ON CONFLICT DO NOTHING").run(
    "main",
    "MAIN",
    JSON.stringify({ name: "Main", active: true }),
  );
  const sessions = new Map<string, { id: string; until: number }>();
  const failures = new Map<string, { count: number; end: number }>();
  const admin = () => db.prepare("SELECT * FROM AdminAccount WHERE id=1").get();
  function setAdmin(username, password) {
    const salt = randomBytes(16).toString("hex");
    db.prepare("INSERT INTO AdminAccount VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET username=excluded.username,salt=excluded.salt,digest=excluded.digest").run(
      username,
      salt,
      scryptSync(password, salt, 64).toString("hex"),
    );
    sessions.clear();
  }
  if (!admin() && process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD)
    setAdmin(process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD);
  const roles = () =>
    db
      .prepare("SELECT * FROM StaffRole ORDER BY name")
      .all()
      .map((r) => ({ ...r, permissions: JSON.parse(r.permissions) }));
  const branches = () =>
    db
      .prepare("SELECT * FROM Branch ORDER BY code")
      .all()
      .map((b) => ({ id: b.id, code: b.code, ...JSON.parse(b.profile) }));
  const staff = () =>
    db
      .prepare(
        "SELECT id,name,username,active,branches,roleId,profile FROM Staff ORDER BY name",
      )
      .all()
      .map(({ profile, branches, active, ...r }) => ({
        ...r,
        ...JSON.parse(profile),
        active: !!active,
        branches: JSON.parse(branches),
      }));
  const directory = () => ({
    roles: roles(),
    branches: branches(),
    staff: staff(),
    grants,
  });
  function person(id) {
    if (id === "admin")
      return {
        id,
        admin: true,
        name: admin()?.username,
        role: "Admin",
        permissions: Object.keys(grants),
        branches: branches(),
      };
    const row = db
      .prepare(
        "SELECT s.*,r.name AS role,r.permissions FROM Staff s JOIN StaffRole r ON r.id=s.roleId WHERE s.id=? AND s.active=1",
      )
      .get(id);
    if (!row) return null;
    const permissions = JSON.parse(row.permissions),
      assigned = JSON.parse(row.branches);
    return {
      id,
      admin: false,
      name: row.name,
      role: row.role,
      permissions,
      branches: branches().filter(
        (b) =>
          b.active &&
          (permissions.includes("allBranches") || assigned.includes(b.id)),
      ),
    };
  }
  function invalidate(id) {
    for (const [key, s] of sessions) if (s.id === id) sessions.delete(key);
  }
  function unique(username, exceptId) {
    if (
      (exceptId !== "admin" &&
        admin()?.username.toLowerCase() === username.toLowerCase()) ||
      db
        .prepare("SELECT id FROM Staff WHERE username=? AND id<>?")
        .get(username, exceptId)
    )
      invalid("Username is already taken.");
  }
  function manage(path, body) {
    const id = body.id ? field(body.id, true) : randomUUID();
    const name = field(body.name, true);
    const active = body.active !== false;
    const profile = (keys) =>
      Object.fromEntries(keys.map((k) => [k, field(body[k] ?? "")]));
    if (path === "roles") {
      if (body.id && !roles().some((r) => r.id === id))
        invalid("Unknown role.");
      if (
        name.toLowerCase() === "admin" ||
        roles().some(
          (r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase(),
        )
      )
        invalid("Choose a unique role name.");
      const p = body.permissions;
      if (
        !Array.isArray(p) ||
        !p.every((k) => typeof k === "string" && Object.hasOwn(grants, k))
      )
        invalid("Choose valid permissions.");
      db.prepare(
        "INSERT INTO StaffRole VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,permissions=excluded.permissions",
      ).run(id, name, JSON.stringify([...new Set(p)]));
    } else if (path === "branches") {
      const code = field(body.code, true).toUpperCase();
      if (body.id && !branches().some((b) => b.id === id))
        invalid("Unknown branch.");
      if (branches().some((b) => b.id !== id && b.code === code))
        invalid("Branch code is already in use.");
      if (!active && !branches().some((b) => b.id !== id && b.active))
        invalid("Keep at least one branch active.");
      db.prepare(
        "INSERT INTO Branch VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code,profile=excluded.profile",
      ).run(
        id,
        code,
        JSON.stringify({
          name,
          active,
          ...profile([
            "address",
            "city",
            "district",
            "pin",
            "phone",
            "email",
            "manager",
            "hours",
            "map",
          ]),
        }),
      );
    } else {
      const existing = db.prepare("SELECT * FROM Staff WHERE id=?").get(id);
      if (body.id && !existing) invalid("Unknown staff member.");
      const username = field(body.username, true);
      unique(username, id);
      const role = roles().find((r) => r.id === body.roleId);
      if (!role) invalid("Select a role.");
      const selected = body.branches;
      if (
        !Array.isArray(selected) ||
        !selected.every((k) => branches().some((b) => b.id === k)) ||
        (active &&
          !role.permissions.includes("allBranches") &&
          !branches().some((b) => b.active && selected.includes(b.id)))
      )
        invalid("Select at least one active branch.");
      const { salt, digest } =
        existing && !body.password ? existing : secret(body.password);
      db.prepare(
        `INSERT INTO Staff VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        username=excluded.username,name=excluded.name,roleId=excluded.roleId,branches=excluded.branches,
        active=excluded.active,salt=excluded.salt,digest=excluded.digest,profile=excluded.profile`,
      ).run(
        id,
        username,
        name,
        role.id,
        JSON.stringify(selected),
        Number(active),
        salt,
        digest,
        JSON.stringify(profile(["email", "phone", "employeeId"])),
      );
      invalidate(id);
    }
    return directory();
  }
  function session(token) {
    const s = sessions.get(token);
    const user = s && s.until > Date.now() && person(s.id);
    if (!user) throw new ApiError(401, "Sign in to continue.");
    return user;
  }
  function authenticate(path, body, token, ip) {
    const now = Date.now(),
      attempt = failures.get(ip);
    if (attempt && attempt.end > now && attempt.count >= 10)
      throw new ApiError(429, "Try again in 15 minutes.");
    const root = admin();
    const current = path === "credentials" ? session(token) : null;
    const account = current
      ? current.admin
        ? root
        : db.prepare("SELECT * FROM Staff WHERE id=?").get(current.id)
      : path === "recover" || body.username === root?.username
        ? root
        : db
            .prepare("SELECT * FROM Staff WHERE username=? AND active=1")
            .get(typeof body.username === "string" ? body.username : "");
    const key = process.env.ADMIN_RECOVERY_KEY;
    const valid =
      path === "recover"
        ? key &&
          typeof body.recovery === "string" &&
          Buffer.byteLength(key) === Buffer.byteLength(body.recovery) &&
          timingSafeEqual(Buffer.from(key), Buffer.from(body.recovery))
        : account &&
          typeof body.password === "string" &&
          timingSafeEqual(
            Buffer.from(account.digest, "hex"),
            scryptSync(body.password, account.salt, 64),
          );
    if (!valid) {
      failures.set(
        ip,
        attempt && attempt.end > now
          ? { ...attempt, count: attempt.count + 1 }
          : { count: 1, end: now + 900000 },
      );
      throw new ApiError(401, "Credentials were not accepted.");
    }
    failures.delete(ip);
    const id = account === root ? "admin" : account.id;
    if (path !== "login") {
      const username = field(body.newUsername, true);
      unique(username, id);
      const { salt, digest } = secret(body.newPassword);
      if (id === "admin") setAdmin(username, body.newPassword);
      else {
        db.prepare(
          "UPDATE Staff SET username=?,salt=?,digest=? WHERE id=?",
        ).run(username, salt, digest, id);
        invalidate(id);
      }
      return { adminCookie: "" };
    }
    for (const [key, s] of sessions) if (s.until <= now) sessions.delete(key);
    const cookie = randomBytes(32).toString("hex");
    sessions.set(cookie, { id, until: now + 28800000 });
    return { adminCookie: cookie };
  }
  return {
    session,
    authenticate,
    person,
    staff,
    directory,
    manage,
    logout: (token) => sessions.delete(token),
  };
}
