import { randomUUID } from "node:crypto";
import { requireGrant, branchOf, checkBranch } from "./access.ts";
import { ApiError } from "./auth.ts";

export function syncReservation(store, user, record, changes, selected) {
  const lead = record.kind === "Lead";
  if (!lead && record.kind !== "Booking") return;
  const db = store.db;
  const active = db
    .prepare("SELECT * FROM Reservation WHERE recordId=? AND state='Booked'")
    .get(record.id);
  const confirm = lead ? "Booking confirmed" : "Confirmed";
  const cancel = lead ? "Booking cancelled" : "Cancelled";
  const deliver = lead ? "Won" : "Delivered";
  const next = changes.stage;
  if (!next && !(selected && !active && record.details.stage === confirm))
    return;
  const vehicleId = active?.vehicleId || record.vehicleId || selected;
  if (active) {
    checkBranch(user, active.branchId);
    if (
      [confirm, lead ? "Payment and documentation" : "Documentation"].includes(
        next,
      )
    )
      return;
    if (next !== cancel && next !== deliver)
      throw new ApiError(
        409,
        "Cancel or deliver this booking before changing the stage.",
      );
    requireGrant(user, next === cancel ? "cancel" : "deliver");
    const state = next === cancel ? "Cancelled" : "Sold";
    db.prepare("UPDATE Reservation SET state=? WHERE id=?").run(
      state,
      active.id,
    );
    changes.bookingState = state;
  } else {
    if (
      next === deliver ||
      next === (lead ? "Payment and documentation" : "Documentation")
    )
      throw new ApiError(409, "Confirm a booking before completing this sale.");
    if (
      next !== confirm &&
      !(selected && !next && record.details.stage === confirm)
    )
      return;
    requireGrant(user, "book");
    if (typeof vehicleId !== "string" || !vehicleId)
      throw new ApiError(400, "Select a vehicle to reserve.");
    const car = store.get(vehicleId);
    if (!car || car.status !== "In stock")
      throw new ApiError(409, "This vehicle is no longer available.");
    const branch = branchOf(car);
    checkBranch(user, branch);
    if (
      !user.branches.some((b) => b.id === branch && b.active) ||
      (record.branchId && record.branchId !== branch)
    )
      throw new ApiError(403, "Select stock at the assigned active branch.");
    const bookingId = randomUUID();
    db.prepare("INSERT INTO Reservation VALUES(?,?,?,?,?,?,?)").run(
      bookingId,
      record.id,
      vehicleId,
      branch,
      user.id,
      new Date().toISOString(),
      "Booked",
    );
    Object.assign(changes, {
      bookingId,
      stockId: vehicleId,
      bookingState: "Booked",
      branchId: branch,
    });
  }
  const state =
    changes.bookingState === "Cancelled" ? "In stock" : changes.bookingState;
  const result = db
    .prepare(
      "UPDATE Vehicle SET record=json_set(record,'$.status',?) WHERE id=? AND json_extract(record,'$.status')=?",
    )
    .run(state, vehicleId, active ? "Booked" : "In stock");
  if (!result.changes)
    throw new ApiError(409, "Stock changed. Refresh and try again.");
}
