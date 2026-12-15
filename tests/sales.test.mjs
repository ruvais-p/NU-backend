import test from "node:test";
import assert from "node:assert/strict";
import { demoStore } from "../dist/demo-store.js";
import { adminApi } from "../dist/admin.js";

function fixture(t) {
  const store = demoStore(":memory:");
  t.after(() => store.db.close());
  const phone = "+919000000001";
  store.leads.verified(phone);
  for (const biddingAmount of [850000, 900000]) {
    store.leads.bid(
      phone,
      "Anu",
      { ...store.get("nu-demo-1"), biddingAmount },
      new Date(Date.now() - 60000).toISOString(),
    );
  }
  store.enquire("nu-demo-1", "Test drive", phone, "Anu");
  store.enquire("nu-demo-1", "Loan eligibility", phone.slice(3));
  const api = adminApi(store);
  const headers = new Headers({ "content-type": "application/json" });
  assert.throws(() => api("GET", "sales", headers, {}), { status: 401 });
  assert.throws(() => api("PUT", "sales", headers, {}), { status: 401 });
  const key = process.env.ADMIN_RECOVERY_KEY;
  try {
    process.env.ADMIN_RECOVERY_KEY = "sales-fixture";
    api("POST", "recover", headers, {
      recovery: "sales-fixture",
      newUsername: "sales",
      newPassword: "sales-fixture-password",
    });
  } finally {
    if (key === undefined) delete process.env.ADMIN_RECOVERY_KEY;
    else process.env.ADMIN_RECOVERY_KEY = key;
  }
  headers.set(
    "cookie",
    "nu_admin=" +
      api("POST", "login", headers, {
        username: "sales",
        password: "sales-fixture-password",
      }).adminCookie.split(";")[0],
  );
  const list = () => api("GET", "sales", headers, {}).items;
  const save = (row, changes, contact = {}) =>
    api("PUT", "sales", headers, {
      id: row.id,
      revision: row.revision,
      actor: "Asha",
      changes,
      ...contact,
    });
  return { store, list, save, phone };
}

test("first response ignores attempts, comments and later replies on the same bid", (t) => {
  const { list, save } = fixture(t);
  const [bid, other] = list().filter((r) => r.kind === "Bid");
  const called = save(
    bid,
    { counter: "950000", stage: "Negotiating" },
    { channel: "Phone", outcome: "No answer", comment: "Call after lunch" },
  );
  assert.equal(called.response, null);
  assert.equal(called.history[0].comment, "Call after lunch");
  assert.throws(() => save(bid, { owner: "Tom" }), { status: 409 });
  const reply = save(
    called,
    {},
    { actor: "Sam", channel: "WhatsApp", outcome: "Reply sent" },
  );
  assert.ok(reply.response.elapsedMs >= 60000);
  assert.equal(reply.response.actor, "sales");
  const final = save(
    reply,
    { stage: "Accepted" },
    { channel: "Phone", outcome: "Connected" },
  );
  assert.deepEqual(final.response, reply.response);
  const rows = list();
  assert.deepEqual(
    rows.find((r) => r.id === other.id),
    other,
  );
  assert.equal(final.amount, bid.amount);
  assert.equal(final.details.counter, "950000");
  assert.equal(rows.find((r) => r.id === bid.id).history.length, 3);
});

test("stage compatibility, independent appointments, follow-up validation and rescheduling", (t) => {
  const { store, list, save, phone } = fixture(t);
  const lead = list().find((r) => r.kind === "Lead");
  const loan = list().find((r) => r.kind === "Loan eligibility");
  assert.equal(loan.verified, 0);
  assert.throws(() => save(loan, { counter: "800000" }), { status: 400 });
  const updated = save(
    lead,
    { stage: "Qualified" },
    { channel: "Phone", outcome: "Connected" },
  );
  assert.equal(updated.response.elapsedMs, null);
  store.leads.verified(phone);
  assert.equal(store.leads.list().items[0].status, "Qualified");
  const drive = list().find((r) => r.kind === "Test drive");
  for (const invalid of [
    { driveStatus: "Scheduled" },
    { driveAt: "tomorrow" },
    { followStatus: "Pending" },
    { stage: "invalid" },
  ])
    assert.throws(() => save(drive, invalid), { status: 400 });
  const followAt = new Date(Date.now() - 60000).toISOString();
  const driveAt = new Date(Date.now() + 86400000).toISOString();
  const scheduled = save(drive, {
    followAt,
    followStatus: "Pending",
    nextAction: "Confirm",
    driveAt,
    driveStatus: "Scheduled",
  });
  const moved = save(scheduled, {
    followStatus: "Rescheduled",
    followAt: driveAt,
  });
  assert.equal(moved.history[1].changes.followAt, followAt);
  const closed = save(moved, {
    followStatus: "Completed",
    driveStatus: "Completed",
    feedback: "Interested",
  });
  assert.equal(closed.details.feedback, "Interested");
  assert.deepEqual(
    list().find((r) => r.id === drive.id),
    closed,
  );
  assert.equal(list().find((r) => r.kind === "Lead").revision, 1);
});

test("only confirmed bookings reserve stock and sales notes stay private", (t) => {
  const { store, list, save, phone } = fixture(t);
  store.enquire("nu-demo-1", "Booking", phone, "Anu");
  const before = store.bookings(phone);
  const loan = list().find((r) => r.kind === "Loan eligibility");
  const booking = list().find((r) => r.kind === "Booking");
  assert.throws(() => save(booking, { token: "-1" }), { status: 400 });
  assert.throws(() => save(booking, { paymentStatus: "Invalid" }), {
    status: 400,
  });
  const confirmed = save(
    booking,
    {
      stage: "Confirmed",
      token: "5000",
      paymentStatus: "Token received",
    },
    { comment: "Internal handover" },
  );
  const application = save(loan, {
    stage: "Submitted",
    loan: "450000",
    downPayment: "100000",
    lender: "Example",
  });
  assert.equal(application.details.loan, "450000");
  assert.equal(confirmed.response, null);
  assert.equal(store.bookings(phone)[0].requestedAt, before[0].requestedAt);
  assert.equal(
    JSON.stringify(store.enquiries()).includes("Internal handover"),
    false,
  );
  assert.equal(store.get("nu-demo-1").status, "Booked");
});
