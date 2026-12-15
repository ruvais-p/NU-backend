import test from "node:test";
import assert from "node:assert/strict";
import { adminApi } from "../dist/admin.js";
import { demoStore } from "../dist/demo-store.js";

function setup(t) {
  const store = demoStore(":memory:");
  t.after(() => store.db.close());
  const api = adminApi(store);
  const request =
    (token = "") =>
    (method, path, body = {}) =>
      api(
        method,
        path,
        new Headers({
          "content-type": "application/json",
          cookie: "nu_admin=" + token,
        }),
        body,
        "test",
      );
  const password = "test-account-pass";
  const login = (username) =>
    request(request()("POST", "login", { username, password }).adminCookie);
  const old = process.env.ADMIN_RECOVERY_KEY;
  try {
    process.env.ADMIN_RECOVERY_KEY = "fixture";
    request()("POST", "recover", {
      recovery: "fixture",
      newUsername: "root",
      newPassword: password,
    });
  } finally {
    if (old === undefined) delete process.env.ADMIN_RECOVERY_KEY;
    else process.env.ADMIN_RECOVERY_KEY = old;
  }
  const root = login("root");
  const branch = root("POST", "branches", {
    name: "South",
    code: "S",
  }).branches.find((b) => b.code === "S");
  function member(name, roleId = "crm", branches = ["main"]) {
    root("POST", "staff", { name, username: name, roleId, branches, password });
    return login(name);
  }
  return { store, root, login, branch, member };
}

test("staff, branch and permission changes restrict the API and invalidate disabled sessions", (t) => {
  const { root, branch, member, login } = setup(t);
  const stock = member("Stock", "inventory", [branch.id]);
  assert.equal(stock("GET", "vehicles").items.length, 0);
  for (const route of [
    "leads",
    "sales",
    "directory",
    "vehicles/nu-demo-1",
    "enquiries",
    "bids",
  ])
    assert.throws(() => stock("GET", route), { status: 403 });
  assert.throws(() => stock("POST", "roles", {}), { status: 403 });
  const entry = root("GET", "vehicles/nu-demo-1");
  entry.vehicle.id = "new-car";
  assert.throws(() => stock("POST", "vehicles", entry), { status: 403 });
  entry.vehicle.branchId = branch.id;
  stock("POST", "vehicles", entry);
  assert.equal(stock("GET", "vehicles").items.length, 1);
  const { staff, roles } = root("GET", "directory");
  assert.ok(!JSON.stringify(staff).includes("digest"));
  const role = roles.find((r) => r.id === "inventory");
  root("POST", "roles", { ...role, permissions: ["inventory", "edit"] });
  entry.vehicle.price++;
  assert.throws(() => stock("PUT", "vehicles/new-car", entry), { status: 403 });
  root("POST", "staff", { ...staff[0], active: false });
  assert.throws(() => stock("GET", "session"), { status: 401 });
  assert.throws(() => login("Stock"), { status: 401 });
  assert.equal(root("GET", "session").admin, true);
});

test("exclusive claims, branch scope, attribution and release", (t) => {
  const { root, branch, member, store } = setup(t);
  const alice = member("Alice"),
    bob = member("Bob"),
    south = member("South", "crm", [branch.id]);
  const phone = "+919876543210";
  store.leads.verified(phone);
  store.enquire("nu-demo-1", "Booking", phone, "Buyer");
  const rows = (call) => call("GET", "sales").items;
  const preview = rows(alice)[0];
  assert.ok(preview.masked);
  assert.ok(!JSON.stringify(rows(alice)).includes(phone));
  assert.equal(rows(south).length, 1);
  const request = {
    id: preview.id,
    revision: 0,
    action: "claim",
    branchId: "main",
  };
  const owned = alice("PUT", "sales", request);
  assert.equal(owned.phone, phone);
  assert.equal(owned.details.owner, "Alice");
  assert.equal(rows(south).length, 0);
  assert.throws(() => bob("PUT", "sales", request), { status: 403 });
  assert.throws(
    () =>
      bob("PUT", "sales", {
        id: preview.id,
        revision: 1,
        changes: { stage: "Lost" },
      }),
    { status: 403 },
  );
  const updated = alice("PUT", "sales", {
    id: preview.id,
    revision: 1,
    actor: "Bob",
    changes: { stage: "Qualified" },
    comment: "Internal",
  });
  assert.equal(updated.history[0].actor, "Alice");
  alice("PUT", "sales", { id: preview.id, revision: 2, action: "release" });
  assert.equal(rows(bob)[0].history.length, 0);
  const directory = root("GET", "directory");
  const ownerId = directory.staff.find((s) => s.name === "Bob").id;
  root("PUT", "sales", {
    id: preview.id,
    revision: 3,
    action: "assign",
    ownerId,
  });
  assert.equal(rows(bob)[0].mine, true);
  assert.ok(!JSON.stringify(rows(alice)).includes("Internal"));
});

test("confirming stock is atomic across leads and enquiries, including cancellation and delivery", (t) => {
  const { root, store, member } = setup(t);
  const alice = member("Alice");
  const phone = "+919123450001";
  const vehicleId = "nu-demo-1";
  store.leads.verified(phone);
  store.enquire(vehicleId, "Booking", "+919123450002", "Another");
  const [lead, request] = alice("GET", "sales").items;
  const change = (call, r, changes, extra = {}) =>
    call("PUT", "sales", { id: r.id, revision: r.revision, changes, ...extra });
  const owned = change(alice, lead, {}, { action: "claim" });
  assert.throws(() => change(alice, owned, { stage: "Booking confirmed" }), {
    status: 400,
  });
  const booked = change(
    alice,
    owned,
    { stage: "Booking confirmed" },
    { vehicleId },
  );
  assert.equal(store.get(vehicleId).status, "Booked");
  assert.throws(() => change(root, request, { stage: "Confirmed" }), {
    status: 409,
  });
  assert.equal(
    root("GET", "sales").items.find((r) => r.id === request.id).revision,
    0,
  );
  const payload = root("GET", "vehicles/" + vehicleId);
  payload.vehicle.status = "In stock";
  assert.throws(() => root("PUT", "vehicles/" + vehicleId, payload), {
    status: 409,
  });
  assert.throws(() => root("DELETE", "vehicles/" + vehicleId), { status: 409 });
  assert.throws(() => change(alice, booked, { stage: "Booking cancelled" }), {
    status: 403,
  });
  change(root, booked, { stage: "Booking cancelled" });
  assert.equal(store.get(vehicleId).status, "In stock");
  const next = change(root, request, { stage: "Confirmed" });
  change(root, next, { stage: "Delivered" });
  assert.equal(store.get(vehicleId).status, "Sold");
});

test("custom roles, staff credential rotation and disabled branches apply to active access", (t) => {
  const { root, member, branch, login, store } = setup(t);
  const directory = root("POST", "roles", {
    name: "Observer",
    permissions: ["inventory", "allBranches"],
  });
  const role = directory.roles.find((r) => r.name === "Observer");
  const viewer = member("Viewer", role.id, []);
  assert.equal(viewer("GET", "session").branches.length, 2);
  const stock = root("GET", "vehicles/nu-demo-1");
  assert.throws(() => viewer("PUT", "vehicles/nu-demo-1", stock), {
    status: 403,
  });
  root("POST", "branches", { ...branch, active: false });
  assert.equal(viewer("GET", "session").branches.length, 1);
  viewer("POST", "credentials", {
    password: "test-account-pass",
    newUsername: "Renamed",
    newPassword: "test-account-pass",
  });
  assert.throws(() => viewer("GET", "session"), { status: 401 });
  assert.equal(login("Renamed")("GET", "session").admin, false);
  assert.equal(login("root")("GET", "session").admin, true);
  assert.equal(store.get("nu-demo-1").status, "In stock");
});

test("a rejected contact rolls back confirmation and legacy notes never reserve stock", (t) => {
  const { root, store } = setup(t);
  store.enquire("nu-demo-1", "Booking", "+919123450002", "Buyer");
  const [booking] = root("GET", "sales").items;
  const save = (revision, changes, extra = {}) =>
    root("PUT", "sales", { id: booking.id, revision, changes, ...extra });
  assert.throws(() => save(0, { stage: "Confirmed" }, { channel: "Phone" }), {
    status: 400,
  });
  assert.equal(store.get("nu-demo-1").status, "In stock");
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM Reservation").get().n,
    0,
  );
  const recordId = JSON.stringify([
    "Booking",
    booking.phone,
    booking.vehicleId,
    null,
    booking.createdAt,
  ]);
  store.db
    .prepare("INSERT INTO SalesActivity VALUES(?,?,?,?,?,?,?,?)")
    .run(
      recordId,
      1,
      new Date().toISOString(),
      "Old",
      "",
      "",
      "",
      JSON.stringify({ stage: "Confirmed" }),
    );
  save(1, {}, { comment: "Historical note" });
  assert.equal(store.get("nu-demo-1").status, "In stock");
  save(2, {}, { vehicleId: "nu-demo-1" });
  assert.equal(store.get("nu-demo-1").status, "Booked");
});

test("dashboard separates personal and team activity, branches and inventory snapshots", (t) => {
  const { root, member, store, branch } = setup(t);
  const agent = member("Maya");
  const manager = member("Jay", "inventory", [branch.id]);
  const phone = "+919000001234";
  store.leads.verified(phone);
  const lead = agent("GET", "sales").items[0];
  const owned = agent("PUT", "sales", {
    action: "claim",
    id: lead.id,
    revision: 0,
  });
  const reserved = agent("PUT", "sales", {
    id: lead.id,
    revision: owned.revision,
    changes: {
      stage: "Booking confirmed",
      driveStatus: "Completed",
      followStatus: "Completed",
      followAt: new Date().toISOString(),
      nextAction: "Call",
    },
    channel: "Phone",
    outcome: "Connected",
    vehicleId: "nu-demo-1",
    comment: "Personal comment",
  });
  agent("PUT", "sales", {
    id: lead.id,
    revision: reserved.revision,
    action: "release",
  });
  const payload = root("GET", "vehicles/nu-demo-2");
  payload.vehicle.id = "south-1";
  payload.vehicle.branchId = branch.id;
  manager("POST", "vehicles", payload);
  payload.vehicle.price++;
  manager("PUT", "vehicles/south-1", payload);
  const report = (call) => call("GET", "dashboard");
  const crm = report(agent);
  assert.deepEqual(crm.staff, []);
  assert.equal(crm.daily.length, 1);
  assert.deepEqual(crm.daily[0].counts, {
    activity: 3,
    crm: 3,
    claims: 1,
    contacts: 1,
    followUps: 1,
    drives: 1,
    bookings: 1,
  });
  assert.equal(crm.daily[0].branchId, "main");
  assert.equal(crm.stock[branch.id], undefined);
  assert.equal(crm.sheet[branch.id], undefined);
  assert.deepEqual(crm.movements, []);
  const stock = report(manager);
  assert.deepEqual(stock.staff, []);
  assert.equal(stock.sales, false);
  assert.equal(stock.stock.main, undefined);
  assert.equal(stock.daily.length, 1);
  assert.deepEqual(stock.daily[0].counts, {
    activity: 2,
    inventory: 2,
    added: 1,
    edited: 1,
  });
  const team = report(root);
  assert.equal(team.daily.length, 2);
  assert.equal(team.staff.length, 3);
  assert.equal(team.dates.length, 180);
  assert.ok(!JSON.stringify(team).includes(phone));
  assert.ok(!JSON.stringify(team).includes("Personal comment"));
  assert.throws(() => manager("DELETE", "vehicles/south-1"), { status: 403 });
  assert.deepEqual(report(manager).daily, stock.daily);
  root("DELETE", "vehicles/south-1");
  assert.equal(
    report(root).daily.find((r) => r.staffId === "admin").counts.removed,
    1,
  );
});

test("dashboard respects India calendar boundaries and keeps legacy events separate", (t) => {
  const { root, store, member } = setup(t);
  const agent = member("Tara");
  const dates = root("GET", "dashboard").dates;
  const insert = store.db.prepare(
    "INSERT INTO SalesActivity VALUES(?,?,?,?,?,?,?,?)",
  );
  const record = JSON.stringify(["Lead", "+919000000001", null, null, null]);
  for (const [i, at] of [
    dates[0] + "T00:00:00+05:30",
    dates[1] + "T18:29:59Z",
    dates[1] + "T18:30:00Z",
    dates[2] + "T18:30:00Z",
  ].entries()) {
    const iso = new Date(Date.parse(at) - (i === 0 ? 1 : 0)).toISOString();
    insert.run(
      record,
      i + 1,
      iso,
      "Tara",
      "",
      "",
      "",
      JSON.stringify({ stage: "Contacted" }),
    );
  }
  assert.deepEqual(
    root("GET", "dashboard")
      .daily.map((d) => d.day)
      .sort(),
    dates.slice(1, 4),
  );
  assert.deepEqual(agent("GET", "dashboard").daily, []);
});

test("older activity uses the branch at that revision, never a later reassignment", (t) => {
  const { root, store, member, branch } = setup(t);
  const agent = member("Maya");
  const actor = agent("GET", "session").id;
  const insert = store.db.prepare(
    "INSERT INTO SalesActivity VALUES(?,?,?,?,?,?,?,?)",
  );
  const record = JSON.stringify(["Lead", "+919000000001", null, null, null]);
  [{}, { branchId: "main" }, {}, { branchId: branch.id }, {}].forEach(
    (changes, i) => {
      insert.run(
        record,
        i + 1,
        new Date().toISOString(),
        "Maya",
        "",
        "",
        "",
        JSON.stringify({ ...changes, recordedById: actor }),
      );
    },
  );
  const totals = (call) =>
    Object.fromEntries(
      call("GET", "dashboard").daily.map((d) => [
        d.branchId,
        d.counts.activity,
      ]),
    );
  assert.deepEqual(totals(root), { "": 1, main: 2, [branch.id]: 2 });
  assert.deepEqual(totals(agent), { main: 2 });
});
