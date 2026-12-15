import test from "node:test";
import assert from "node:assert/strict";
import { fields, parseValue, shared } from "../dist/register-fields.js";
import { catalogueChoices } from "../dist/choices.js";
test("workbook order and choices", () => {
  const list = fields(catalogueChoices(null), []);
  assert.equal(list.length, 74);
  assert.equal(
    list.map((c) => c.key).join(" "),
    "serial registration customer contact make model variant fuel seats year km color owner insurer cover expiry tax validity purchaseAt zone month payment physical purchase tkm nippon po poId ptl ptlId source newModel newSO newSOId newTL newTLId cert insurance service paint polish pollution fuelCost wash misc stock transfer location deliveryMonth delivery salesAt salesZone buyer buyerPhone sale gst mode lender payout margin accessories accMargin parking docs so soId leader leaderId enquiry saleType notes price manufactured chassis",
  );
  assert.equal(list.filter((c) => c.options).length, 22);
  for (const k of ["month", "deliveryMonth"])
    assert.equal(new Set(list.find((c) => c.key === k).options).size, 12);
  for (const k of [
    "registration",
    "chassis",
    "contact",
    "ptlId",
    "newSOId",
    "newTLId",
  ])
    assert.equal(
      parseValue(
        list.find((c) => c.key === k),
        "0012345",
      ),
      "0012345",
    );
});
import { adminApi } from "../dist/admin.js";
import { demoStore } from "../dist/demo-store.js";
import { createApi } from "../dist/api.js";
import { randomUUID } from "node:crypto";
function setup(t) {
  const store = demoStore(":memory:");
  t.after(() => store.db.close());
  const password = "register-example-123";
  process.env.ADMIN_USERNAME = "root";
  process.env.ADMIN_PASSWORD = password;
  const api = adminApi(store);
  const request = (name) => {
    const headers = new Headers({ "Content-Type": "application/json" });
    const token = api(
      "POST",
      "login",
      headers,
      { username: name, password },
      "test",
    ).adminCookie;
    headers.set("cookie", "nu_admin=" + token);
    return (method, path, body = {}) =>
      api(method, path, headers, body, "test");
  };
  const root = request("root");
  function staff(name, roleId = "inventory", employeeId = "001") {
    root("POST", "staff", {
      name,
      username: name,
      roleId,
      password,
      branches: ["main"],
      employeeId,
    });
    return request(name);
  }
  return { store, root, staff };
}
function change(row, values) {
  return { id: row.id, version: row.version, branch: row.branch, values };
}
function fresh(values) {
  return change(
    { id: "nu-reg-" + randomUUID(), branch: "main", version: null },
    values,
  );
}
const read = (actor) => actor("GET", "register");
const write = (actor, ...changes) => actor("PUT", "register", { changes });
test("dashboard uses saved sheet rows, operational status and dated movements within the user's branch", (t) => {
  const { root, staff } = setup(t);
  const manager = staff("chartviewer");
  const before = root("GET", "dashboard");
  const today = before.dates.at(-1);
  const row = read(root).rows[0];
  const other = root("POST", "branches", {
    code: "West",
    name: "West",
  }).branches.find((b) => b.code === "WEST");
  write(
    root,
    change(row, {
      stock: "BLOCKED",
      physical: before.dates[0],
      delivery: today,
    }),
    fresh({
      registration: "00121",
      make: "Tata",
      fuel: "Diesel",
      physical: today,
      location: "KTM",
      customer: "Hidden contact",
      purchase: "912345",
    }),
    {
      ...fresh({ registration: "00122", stock: "SOLD", delivery: today }),
      branch: other.id,
    },
  );
  const local = manager("GET", "dashboard");
  assert.deepEqual(Object.keys(local.sheet), ["main"]);
  const groups = local.sheet.main;
  assert.equal(groups.stock.BLOCKED, 1);
  assert.equal(groups.stock["Not entered"], 1);
  assert.equal(groups.make.Tata, before.sheet.main.make.Tata + 1);
  assert.equal(groups.location.KTM, 1);
  for (const counts of Object.values(groups))
    assert.equal(
      Object.values(counts).reduce((a, b) => a + b, 0),
      read(manager).rows.length,
    );
  assert.doesNotMatch(JSON.stringify(local), /Hidden contact|"912345"|"00121"/);
  assert.deepEqual(local.movements.find((m) => m.day === today).counts, {
    physical: 1,
    delivery: 1,
  });
  assert.equal(local.movements.length, 2);
  const all = root("GET", "dashboard");
  assert.equal(all.sheet[other.id].stock.SOLD, 1);
  assert.equal(all.movements.length, 3);
});
test("all ten fields sync both ways and notify open screens only after saving", async (t) => {
  const { root } = setup(t);
  const { sharedFields, syncSharedRows } =
    await import("../../frontend/src/components/admin/registerModel.ts");
  const initial = read(root);
  const first = initial.rows[0];
  const path = "vehicles/" + first.id;
  const original = root("GET", path);
  const patch = {
    make: "Tata",
    model: "Nexon",
    variant: "XZ",
    fuel: "Diesel",
    seats: "6",
    year: "2023",
    km: "30000",
    color: "Red",
    owner: "2",
    price: "890000",
  };
  assert.deepEqual(sharedFields, shared);
  assert.deepEqual(Object.keys(patch), shared);
  const updates = [];
  const stop = root("GET", "register/updates").subscribe(
    () => updates.push(root("GET", path).vehicle.price),
    () => assert.fail("unexpected disconnect"),
  );
  const saved = write(root, change(first, patch));
  const edited = root("GET", path);
  for (const key of shared)
    assert.equal(String(edited.vehicle[key]), patch[key]);
  const merged = syncSharedRows(initial, saved, {
    [first.id]: { notes: "draft" },
  });
  assert.equal(merged.rows[0].version, saved.rows[0].version);
  const conflict = syncSharedRows(initial, saved, {
    [first.id]: { price: "11111" },
  });
  assert.equal(conflict.rows[0], first);
  Object.assign(edited.vehicle, original.sharedValues);
  root("PUT", path, edited);
  const latest = read(root).rows[0];
  for (const key of shared) assert.equal(latest.values[key], first.values[key]);
  assert.throws(() => write(root, change(saved.rows[0], patch)), {
    status: 409,
  });
  write(root, change(latest, { notes: "private" }));
  stop();
  write(root, change(read(root).rows[0], patch));
  assert.deepEqual(updates, [890000, original.vehicle.price]);
});

test("a stale editor can save other fields without undoing a sheet edit", (t) => {
  const { root } = setup(t);
  const row = read(root).rows[0];
  const path = "vehicles/" + row.id;
  const entry = root("GET", path);
  write(root, change(row, { price: "777777", km: "35000" }));
  entry.vehicle.variant = "Updated";
  root("PUT", path, entry);
  const latest = read(root).rows[0];
  assert.equal(latest.values.price, "777777");
  assert.equal(latest.values.km, "35000");
  assert.equal(latest.values.variant, "Updated");
  entry.vehicle.price = 999999;
  assert.throws(() => root("PUT", path, entry), { status: 409 });
  assert.equal(read(root).rows[0].values.price, "777777");
});
test("draft reload preserves leading zeros and isolates private inventory", (t) => {
  const { root, store } = setup(t);
  const old = root("GET", "vehicles");
  const draft = fresh({ registration: "00993", contact: "0099887766" });
  write(root, draft);
  const row = read(root).rows.find((r) => r.id === draft.id);
  assert.equal(row.values.contact, "0099887766");
  assert.equal(row.published, false);
  assert.deepEqual(root("GET", "vehicles"), old);
  assert.equal(store.get(row.id), undefined);
  assert.throws(() => write(root, change(row, { registration: "" })), {
    status: 400,
  });
});
test("scope by role, branch and public projection", async (t) => {
  const { root, store, staff } = setup(t);
  const manager = staff("manager");
  const row = read(root).rows[0];
  write(
    root,
    change(row, {
      customer: "secret-customer",
      sale: "552233",
      purchase: "1234",
    }),
  );
  const privateRow = read(manager).rows[0];
  assert.equal(privateRow.values.customer, undefined);
  assert.equal(privateRow.values.sale, undefined);
  assert.throws(
    () => write(manager, change(privateRow, { contact: "123456" })),
    { status: 403 },
  );
  const south = root("POST", "branches", {
    code: "South",
    name: "South",
  }).branches.find((b) => b.code === "SOUTH");
  write(root, { ...change(read(root).rows[0], {}), branch: south.id });
  let signals = 0;
  const stop = manager("GET", "register/updates").subscribe(
    () => signals++,
    () => assert.fail("unexpected disconnect"),
  );
  write(root, change(read(root).rows[0], { km: "45678" }));
  assert.equal(signals, 0);
  stop();
  assert.ok(!read(manager).rows.some((r) => r.id === row.id));
  assert.throws(
    () => write(manager, change(privateRow, { registration: "123" })),
    { status: 403 },
  );
  store.setSaved("123", row.id, true);
  const dispatch = createApi(store, { requireUser: () => "123" });
  for (const path of [
    "vehicles",
    "vehicles/" + row.id,
    "vehicles/" + read(root).rows[1].id,
    "me/wishlist",
    "me/account",
  ]) {
    const response = await dispatch(
      "GET",
      new URL("https://local/api/v1/" + path),
      new Headers({ cookie: "nu_session=abc" }),
      {},
      "test",
    );
    assert.doesNotMatch(
      JSON.stringify(response),
      /secret-customer|552233|branchId/,
    );
  }
});
test("batch rejects stale, restricted and reserved edits atomically", (t) => {
  const { root, store, staff } = setup(t);
  const role = root("POST", "roles", {
    name: "Editor",
    permissions: ["inventory", "edit"],
  }).roles.find((r) => r.name === "Editor");
  const editor = staff("editor", role.id);
  const [a, b] = read(root).rows;
  const price = change(a, { price: "601230" });
  assert.throws(() => write(editor, price), { status: 403 });
  write(root, change(b, { registration: "CHANGED" }));
  assert.throws(() => write(root, price, change(b, { price: "443322" })), {
    status: 409,
  });
  assert.equal(read(root).rows[0].version, a.version);
  const current = read(root).rows[1];
  store.db
    .prepare(
      "INSERT INTO Reservation VALUES('r','lead',?,'main','root','today','Booked')",
    )
    .run(b.id);
  assert.throws(() => write(root, price, change(current, { stock: "SOLD" })), {
    status: 409,
  });
  assert.equal(read(root).rows[0].version, a.version);
  const branch = root("POST", "branches", {
    code: "South",
    name: "South",
  }).branches.find((b) => b.code === "SOUTH");
  assert.throws(
    () => write(root, price, { ...change(current, {}), branch: branch.id }),
    { status: 409 },
  );
  assert.equal(read(root).rows[0].version, a.version);
  assert.throws(
    () => write(root, price, change(current, { payment: "2026-02-30" })),
    { status: 400 },
  );
  assert.equal(read(root).rows[0].version, a.version);
  write(root, price);
  assert.equal(store.get(a.id).price, 601230);
});
test("three live employee lookups can be replaced and cleared", (t) => {
  const { root, staff } = setup(t);
  staff("Alex", "inventory", "007");
  staff("Bill", "inventory", "008");
  const [a, b] = Object.keys(read(root).directory);
  for (const [name, id] of [
    [a, "007"],
    [b, "008"],
    ["", ""],
  ]) {
    const v = write(
      root,
      change(read(root).rows[0], { po: name, so: name, leader: name }),
    ).rows[0].values;
    assert.deepEqual([v.poId, v.soId, v.leaderId], [id, id, id]);
  }
});
test("register only returns data entry fields and protects financial inputs", (t) => {
  const { root, staff } = setup(t);
  const amounts = {
    purchase: "570000",
    sale: "555000",
    gst: "18%",
    misc: "5453",
  };
  const saved = write(root, change(read(root).rows[0], amounts));
  for (const sheet of [saved, read(root)]) {
    assert.equal(sheet.columns.length, 74);
    assert.deepEqual(Object.keys(sheet).sort(), [
      "columns",
      "directory",
      "models",
      "rows",
    ]);
    const row = sheet.rows[0];
    assert.deepEqual(Object.keys(row).sort(), [
      "branch",
      "city",
      "id",
      "published",
      "values",
      "version",
    ]);
    for (const [key, value] of Object.entries(amounts))
      assert.equal(row.values[key], value);
    assert.ok(
      Object.keys(row.values).every((key) =>
        sheet.columns.some((c) => c.key === key),
      ),
    );
  }
  const restricted = staff("restricted");
  const row = read(restricted).rows[0];
  for (const key of Object.keys(amounts))
    assert.equal(row.values[key], undefined);
  assert.throws(() => write(restricted, change(row, amounts)), { status: 403 });
});
test("publication links a private record and preserves media and inspection on subsequent grid edits", (t) => {
  const { root, store } = setup(t);
  const row = write(
    root,
    fresh({ registration: "0045", contact: "0123400001", price: "10000" }),
  ).rows.at(-1);
  const template = root("GET", "vehicles/nu-demo-1");
  template.vehicle.id = row.id;
  template.vehicle.price = 10000;
  assert.throws(() => root("POST", "vehicles", template), { status: 409 });
  root("POST", "vehicles", { ...template, registerVersion: row.version });
  const linked = read(root).rows.find((r) => r.id === row.id);
  assert.equal(linked.published, true);
  assert.equal(linked.values.contact, "0123400001");
  write(root, change(linked, { price: "20000" }));
  assert.deepEqual(store.detail(row.id), template.detail);
  assert.equal(store.get(row.id).price, 20000);
  assert.equal(store.get(row.id).contact, undefined);
});
test("booking, cancellation, and delivery flow through to register status", (t) => {
  const { root, store } = setup(t);
  const id = read(root).rows[0].id;
  store.enquire(id, "Booking", "+919001234567", "Buyer");
  const booking = root("GET", "sales").items[0];
  const update = (revision, stage) =>
    root("PUT", "sales", { id: booking.id, revision, changes: { stage } });
  const stock = () => read(root).rows[0].values.stock;
  update(0, "Confirmed");
  assert.equal(stock(), "BOOKED");
  update(1, "Cancelled");
  assert.equal(stock(), "OPEN");
  update(2, "Confirmed");
  update(3, "Delivered");
  assert.equal(stock(), "SOLD");
});
test("Excel rectangles validate before staging edits across a sorted set", async (t) => {
  const { stage } =
    await import("../../frontend/src/components/admin/registerModel.ts");
  const { root } = setup(t);
  const sheet = read(root),
    rows = sheet.rows.slice().reverse();
  const allow = (r, c) => !c.locked;
  const staged = stage(
    sheet,
    rows,
    {},
    0,
    1,
    [
      ["kl07", "First", "0099988776"],
      ["kl08", "Second", "0077788991"],
    ],
    allow,
  );
  assert.equal(staged[rows[1].id].contact, "0077788991");
  assert.equal(staged[rows[0].id].registration, "KL07");
  const original = structuredClone(staged);
  for (const [start, values] of [
    [
      1,
      [
        ["KL04", "Third"],
        ["KL05", "=SUM(A1:A2)"],
      ],
    ],
    [0, [["1"]]],
    [3, [["0099887766", "unknown"]]],
    [21, [["2026-02-30"]]],
    [26, [["", "8899"]]],
  ]) {
    assert.throws(() => stage(sheet, rows, staged, 0, start, values, allow));
    assert.deepEqual(staged, original);
  }
  const valid = stage(sheet, rows, staged, 0, 4, [["Tata", "Nexon"]], allow);
  assert.equal(valid[rows[0].id].model, "Nexon");
  assert.equal(
    stage(sheet, rows, staged, 1, 21, [["31/07/2026"]], allow)[rows[1].id]
      .payment,
    "2026-07-31",
  );
});
