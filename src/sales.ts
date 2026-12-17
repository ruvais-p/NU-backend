import { ApiError } from "./auth.ts";
import { pipelineStages, vehicleTitle } from "./leads.ts";
import { createHmac, randomBytes } from "node:crypto";
import {
  allowed,
  checkBranch,
  branchOf,
  requireGrant,
  sectionFor,
} from "./access.ts";
import { syncReservation } from "./reservations.ts";

const common = {
  priority: ["High", "Normal", "Low"],
  temperature: ["Hot", "Warm", "Cold"],
  followStatus: ["Pending", "Rescheduled", "Completed", "Cancelled"],
  followAt: "date",
  nextAction: "text",
  driveStatus: [
    "Requested",
    "Scheduled",
    "Rescheduled",
    "Completed",
    "No-show",
    "Cancelled",
  ],
  driveAt: "date",
  location: "text",
  driveOwner: "staff",
  feedback: "text",
  lostReason: "text",
};
const fields = {
  Lead: {
    stage: pipelineStages,
    token: "money",
    agreed: "money",
    deliveryAt: "date",
    interests: "text",
    budget: "money",
    purchase: [
      "Immediately",
      "Within 7 days",
      "Within 30 days",
      "Within 3 months",
      "Exploring",
    ],
    payment: ["Cash", "Finance", "Undecided"],
    exchange: "text",
    source: "text",
  },
  Bid: {
    stage: [
      "New",
      "Reviewing",
      "Negotiating",
      "Accepted",
      "Rejected",
      "Expired",
      "Converted",
    ],
    revised: "money",
    counter: "money",
    agreed: "money",
    validUntil: "date",
    approval: ["Pending", "Approved", "Declined"],
  },
  Booking: {
    stage: [
      "New",
      "Contacted",
      "Confirmed",
      "Documentation",
      "Delivered",
      "Cancelled",
    ],
    token: "money",
    agreed: "money",
    deliveryAt: "date",
    paymentStatus: [
      "Pending",
      "Token received",
      "Paid",
      "Refund pending",
      "Refunded",
    ],
  },
  "Loan eligibility": {
    stage: [
      "New",
      "Contacted",
      "Documents pending",
      "Submitted",
      "Approved",
      "Rejected",
      "Disbursed",
    ],
    loan: "money",
    downPayment: "money",
    lender: "text",
  },
  "Test drive": {
    stage: ["New", "Contacted", "Qualified", "Negotiation", "Won", "Lost"],
  },
};
const channels = ["Phone", "WhatsApp", "Email", "Showroom visit"];
const outcomes = [
  "Connected",
  "Reply sent",
  "No answer",
  "Busy",
  "Switched off",
  "Wrong number",
];

function invalid(message: string): never {
  throw new ApiError(400, message);
}
function clean(value: unknown, limit: number) {
  if (typeof value !== "string" || value.length > limit)
    invalid("Check the length of your entry.");
  return value.trim();
}
function validate(record, input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    invalid("Invalid sales details.");
  const rules = { ...common, ...fields[record.kind] };
  const changes: Record<string, string> = {};
  for (const [key, raw] of Object.entries(input)) {
    if (!Object.hasOwn(rules, key)) invalid("Unknown sales field.");
    const rule = rules[key];
    const value = clean(raw, rule === "staff" ? 80 : 300);
    if (!value && ["stage", "priority"].includes(key))
      invalid("Choose a stage and priority.");
    if (value) {
      if (Array.isArray(rule) && !rule.includes(value))
        invalid("Choose a valid option.");
      if (rule === "money" && !/^[1-9]\d{0,10}$/.test(value))
        invalid("Enter a positive whole rupee amount.");
      if (
        rule === "date" &&
        (!Number.isFinite(Date.parse(value)) ||
          new Date(value).toISOString() !== value)
      )
        invalid("Enter a valid date and time.");
    }
    if ((record.details[key] ?? "") !== value) changes[key] = value;
  }
  const next = { ...record.details, ...changes };
  if (next.followStatus && (!next.followAt || !next.nextAction))
    invalid("Add a date and next action for this follow-up.");
  if (!next.followStatus && (next.followAt || next.nextAction))
    invalid("Choose a follow-up status.");
  if (["Scheduled", "Rescheduled"].includes(next.driveStatus) && !next.driveAt)
    invalid("Choose a test drive date and time.");
  if (next.driveAt && !next.driveStatus) invalid("Choose a test drive status.");
  return changes;
}

export function salesStore(store, access) {
  // Keep the phone-based storage key private, including on unclaimed previews.
  const key = randomBytes(32);
  const publicId = (id) => createHmac("sha256", key).update(id).digest("hex");
  const db = store.db;
  if (!db?.postgres) db.exec(`CREATE TABLE IF NOT EXISTS SalesActivity (
    recordId TEXT NOT NULL, revision INTEGER NOT NULL, at TEXT NOT NULL,
    actor TEXT NOT NULL, channel TEXT NOT NULL, outcome TEXT NOT NULL,
    comment TEXT NOT NULL, changes TEXT NOT NULL,
    PRIMARY KEY(recordId,revision)
  )`);

  // A submission has its own history, even if the same buyer requests another price or car.
  function sources() {
    return [
      ...store.leads.list().items.map((row) => ({
        ...row,
        kind: "Lead",
        verified: !!row.lastVerifiedAt,
      })),
      ...store.leads
        .bids()
        .items.map((row) => ({ ...row, kind: "Bid", verified: true })),
      ...store.enquiries().items,
    ].map((row) => ({
      ...row,
      id: JSON.stringify([
        row.kind,
        row.phone,
        row.vehicleId,
        row.amount,
        row.createdAt,
      ]),
    }));
  }
  function read(source, events) {
    const details = {
      priority: "Normal",
      stage: "New",
      ...(source.kind === "Test drive" && { driveStatus: "Requested" }),
    };
    for (const event of events) Object.assign(details, event.changes);
    if (source.kind === "Lead") details.stage = source.status;
    const first = events.find((event) =>
      ["Connected", "Reply sent"].includes(event.outcome),
    );
    const response = first
      ? {
          actor: first.actor,
          at: first.at,
          elapsedMs: source.createdAt
            ? Math.max(0, Date.parse(first.at) - Date.parse(source.createdAt))
            : null,
        }
      : null;
    return {
      ...source,
      details,
      response,
      revision: events.length,
      history: events.reverse(),
    };
  }
  function history(id?: string) {
    const rows = db
      .prepare(
        `SELECT * FROM SalesActivity ${id ? "WHERE recordId=?" : ""} ORDER BY recordId,revision`,
      )
      .all(...(id ? [id] : []));
    const grouped = new Map<string, any[]>();
    for (const { recordId, changes, ...event } of rows) {
      if (!grouped.has(recordId)) grouped.set(recordId, []);
      grouped.get(recordId)!.push({ ...event, changes: JSON.parse(changes) });
    }
    return grouped;
  }
  function scoped(record, user) {
    const { id, details } = record;
    const branchId = record.vehicleId
      ? branchOf(store.get(record.vehicleId))
      : details.branchId || "";
    if (
      !user.permissions.includes(sectionFor(record.kind)) ||
      (record.removed && !user.admin) ||
      (branchId ? !allowed(user, branchId) : !user.branches.length)
    )
      return null;
    const ownerId = details.ownerId || "";
    const mine = ownerId === user.id;
    const result = { ...record, id: publicId(id), branchId, ownerId, mine };
    if (user.admin || mine || user.permissions.includes("team")) return result;
    if (ownerId || !user.permissions.includes("pool")) return null;
    return {
      ...result,
      masked: true,
      name: null,
      phone: "•••• " + record.phone.slice(-4),
      history: [],
      response: null,
      details: { stage: details.stage, priority: details.priority },
    };
  }

  function assign(record, user, body) {
    const action = body.action;
    let targetId = "";
    if (action === "claim") {
      requireGrant(user, "claim");
      requireGrant(user, "pool");
      if (record.ownerId)
        throw new ApiError(409, "This record has already been claimed.");
      targetId = user.id;
    } else if (action === "release") {
      if (!record.mine) requireGrant(user, "assign");
      else requireGrant(user, "release");
      if (!record.ownerId) invalid("This record is already unassigned.");
    } else if (action === "assign") {
      requireGrant(user, "assign");
      targetId = clean(body.ownerId, 80);
      if (!targetId) invalid("Select an owner.");
    } else invalid("Unknown ownership action.");
    const target = targetId ? access.person(targetId) : null;
    const canMove =
      action === "assign" &&
      record.kind === "Lead" &&
      user.admin &&
      record.details.bookingState !== "Booked";
    const branchId =
      (canMove && body.branchId) ||
      record.branchId ||
      body.branchId ||
      target?.branches.find((b) => b.active && allowed(user, b.id))?.id;
    if (!branchId) invalid("Choose an active branch.");
    checkBranch(user, branchId);
    if (
      targetId &&
      (!target ||
        !target.permissions.includes(sectionFor(record.kind)) ||
        !target.branches.some((b) => b.active && b.id === branchId))
    )
      invalid(
        "Select an active member of this branch with access to the record.",
      );
    return { ownerId: targetId, owner: target?.name || "", branchId };
  }
  function save(body, legacy = false, user) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const source = sources().find((row) =>
        legacy
          ? row.kind === "Lead" && row.phone === body.phone
          : publicId(row.id) === body.id,
      );
      if (!source) throw new ApiError(404, "Sales record not found.");
      const record = read(source, history(source.id).get(source.id) ?? []);
      const visible = scoped(record, user);
      if (!visible) throw new ApiError(403, "You cannot access this record.");
      if (!legacy && body.revision !== record.revision)
        throw new ApiError(
          409,
          "Another update was saved. Reopen this section to load the latest version.",
        );
      const actor = user.name;
      let changes;
      if (body.action) {
        changes = assign(visible, user, body);
      } else {
        if (
          !user.admin &&
          !visible.mine &&
          (!user.permissions.includes("assign") ||
            !user.permissions.includes("team"))
        )
          throw new ApiError(403, "Claim this record before editing it.");
        changes = validate(
          record,
          legacy ? { stage: body.status } : body.changes,
        );
        for (const key of Object.keys(changes)) {
          const grant = ["followStatus", "followAt", "nextAction"].includes(key)
            ? "follow"
            : [
                  "driveStatus",
                  "driveAt",
                  "location",
                  "driveOwner",
                  "feedback",
                ].includes(key)
              ? "drive"
              : key === "approval"
                ? "approve"
                : "editSales";
          requireGrant(user, grant);
        }
        syncReservation(
          store,
          user,
          { ...record, branchId: visible.branchId },
          changes,
          body.vehicleId,
        );
      }
      const comment = body.action ? "" : clean(body.comment ?? "", 1500);
      const channel = body.action ? "" : (body.channel ?? "");
      const outcome = body.action ? "" : (body.outcome ?? "");
      if (comment || channel) requireGrant(user, "contact");
      if (
        (channel !== "" || outcome !== "") &&
        (!channels.includes(channel) || !outcomes.includes(outcome))
      )
        invalid("Choose both a contact method and an outcome.");
      if (!channel && !comment && !Object.keys(changes).length && !legacy)
        invalid(
          "Add a comment, log a contact or change a detail before saving.",
        );
      if (source.kind === "Lead" && changes.stage)
        store.leads.update(source.phone, changes.stage);
      if (!legacy || changes.stage) {
        changes.recordedById = user.id;
        changes.activityBranch = changes.branchId ?? visible.branchId;
        db.prepare(
          `INSERT INTO SalesActivity(recordId,revision,at,actor,channel,outcome,comment,changes)
          VALUES(?,?,?,?,?,?,?,?)`,
        ).run(
          source.id,
          record.revision + 1,
          new Date().toISOString(),
          actor,
          channel,
          outcome,
          comment,
          JSON.stringify(changes),
        );
      }
      if (source.kind === "Lead" && changes.stage)
        source.status = changes.stage;
      const saved = legacy
        ? { phone: body.phone, status: body.status }
        : (scoped(read(source, history(source.id).get(source.id)), user) ?? {
            released: true,
          });
      db.exec("COMMIT");
      return saved;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    save,
    list(user) {
      const events = history();
      return {
        items: sources()
          .map((row) => scoped(read(row, events.get(row.id) ?? []), user))
          .filter(Boolean),
        user,
        staff: user.permissions.includes("assign")
          ? access
              .staff()
              .filter((s) => s.active)
              .map((s) => access.person(s.id))
              .map((s) => ({
                id: s.id,
                name: s.name,
                branches: s.branches
                  .filter((b) => allowed(user, b.id))
                  .map((b) => b.id),
                permissions: s.permissions,
              }))
              .filter((s) => s.branches.length)
          : [],
        stock: user.permissions.includes("book")
          ? store
              .list()
              .filter(
                (c) =>
                  c.status === "In stock" &&
                  user.branches.some((b) => b.id === branchOf(c) && b.active),
              )
              .map((c) => ({
                id: c.id,
                title: vehicleTitle(c),
                branchId: branchOf(c),
              }))
          : [],
        fields,
        common,
        channels,
        outcomes,
      };
    },
  };
}
