import {
  cars,
  groups,
  topBrands,
  otherBrands,
  transmissions,
  slug,
} from "./inventory.ts";
import { ApiError } from "./auth.ts";

const unique = (values) => [...new Set(values)];
const defaults = {
  topBrands,
  otherBrands,
  models: Object.fromEntries(
    [...topBrands, ...otherBrands].map((make) => [
      make,
      unique(cars.filter((c) => c.make === make).map((c) => c.model)),
    ]),
  ),
  transmissions,
  ...Object.fromEntries(
    Object.entries(groups).map(([key, [, values]]) => [key, values]),
  ),
};
export function catalogueChoices(db) {
  const row = db
    ?.prepare("SELECT content FROM CatalogueSettings WHERE id=1")
    .get();
  return decodeCatalogueChoices(row);
}
export function decodeCatalogueChoices(row) {
  const choices = row ? JSON.parse(row.content) : structuredClone(defaults);
  choices.availability = [...defaults.availability];
  return choices;
}
const fields = {
  fuel: "fuel",
  color: "color",
  bodyType: "bodyType",
  city: "city",
  rto: "rto",
  availability: "status",
  topBrands: "make",
  otherBrands: "make",
  models: "model",
  families: "family",
  transmissions: "gear",
};
const invalid = (message) => {
  throw new ApiError(400, message);
};
export function seatChoice(count, choices) {
  const exact = choices.find((v) => !v.includes("+") && parseInt(v) === count);
  return (
    exact ||
    choices
      .filter((v) => v.includes("+") && count >= parseInt(v))
      .sort((a, b) => parseInt(b) - parseInt(a))[0]
  );
}
export function editChoices(store, { group, parent, oldValue, value, action }) {
  const settings = catalogueChoices(store.db);
  const nested = group === "models" || group === "transmissions";
  if (
    group === "availability" ||
    !["add", "rename", "remove"].includes(action) ||
    (!Object.hasOwn(defaults, group) && group !== "families")
  )
    invalid("Choose a valid category and action.");
  if (nested && !Object.hasOwn(settings[group], parent))
    invalid("Choose a parent option.");
  const list = nested
    ? settings[group][parent]
    : group === "families"
      ? Object.keys(settings.transmissions)
      : settings[group];
  const next = typeof value === "string" ? value.trim() : "";
  if (action !== "add" && !list.includes(oldValue))
    invalid("The option has changed. Reload settings.");
  const siblings =
    group === "topBrands"
      ? settings.otherBrands
      : group === "otherBrands"
        ? settings.topBrands
        : group === "safety"
          ? settings.feature
          : group === "feature"
            ? settings.safety
            : [];
  if (
    action !== "remove" &&
    (!next ||
      next.length > 100 ||
      !slug(next) ||
      ["constructor", "prototype", "__proto__"].includes(next) ||
      [...list, ...siblings].some(
        (v) =>
          slug(v) === slug(next) && !(action === "rename" && v === oldValue),
      ))
  )
    invalid("Enter a unique option name.");
  if (
    group === "owner" &&
    action !== "remove" &&
    !/^[1-9]\d*(st|nd|rd|th) owner$/.test(next)
  )
    invalid("Use an owner label such as 4th owner.");
  if (
    group === "seats" &&
    action !== "remove" &&
    !/^[1-9]\d*\+? seater$/.test(next)
  )
    invalid("Use a seat label such as 5 seater or 6+ seater.");
  if (
    ["seats", "owner"].includes(group) &&
    action !== "remove" &&
    list.some((v) => parseInt(v) === parseInt(next) && v !== oldValue)
  )
    invalid("That number is already configured.");
  const field = fields[group];
  const affected =
    action === "add"
      ? []
      : store.list().filter((c) => {
          if (
            (group === "models" && c.make !== parent) ||
            (group === "transmissions" && c.family !== parent)
          )
            return false;
          if (group === "owner") return c.owner === parseInt(oldValue);
          if (group === "seats") return seatChoice(c.seats, list) === oldValue;
          if (["safety", "feature"].includes(group))
            return c.equipment.includes(oldValue);
          return c[field] === oldValue;
        });
  if (action === "remove" && affected.length)
    invalid("This option is used by a vehicle. Reassign the vehicle first.");
  const children = ["topBrands", "otherBrands"].includes(group)
    ? settings.models
    : group === "families"
      ? settings.transmissions
      : null;
  if (action === "remove" && children?.[oldValue]?.length)
    invalid("Remove the child options first.");
  if (
    action === "rename" &&
    ["owner", "seats"].includes(group) &&
    affected.length &&
    parseInt(next) !== parseInt(oldValue)
  )
    invalid("Reassign vehicles before changing this number.");
  if (children) {
    if (action !== "remove") children[next] = children[oldValue] || [];
    if (action === "remove" || (action === "rename" && next !== oldValue))
      delete children[oldValue];
  }
  if (group !== "families") {
    if (action === "add") list.push(next);
    else
      list.splice(
        list.indexOf(oldValue),
        1,
        ...(action === "rename" ? [next] : []),
      );
  }
  const db = store.db;
  db.exec("BEGIN");
  try {
    for (const c of affected) {
      if (group === "families" && c.gear === oldValue) c.gear = next;
      if (field) c[field] = next;
      if (["safety", "feature"].includes(group))
        c.equipment = c.equipment.map((v) => (v === oldValue ? next : v));
      db.prepare("UPDATE Vehicle SET record=? WHERE id=?").run(
        JSON.stringify(c),
        c.id,
      );
    }
    db.prepare("INSERT INTO CatalogueSettings VALUES(1,?) ON CONFLICT(id) DO UPDATE SET content=excluded.content").run(
      JSON.stringify(settings),
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return settings;
}
export function validateChoices(v, previous, s) {
  for (const [group, field] of Object.entries(fields)) {
    const choices =
      group === "models"
        ? s.models[v.make] || []
        : group === "transmissions"
          ? [...(s.transmissions[v.family] || []), v.family]
          : group === "families"
            ? Object.keys(s.transmissions)
            : group === "topBrands" || group === "otherBrands"
              ? [...s.topBrands, ...s.otherBrands]
              : s[group];
    if (
      !choices.includes(v[field]) &&
      !(
        previous?.[field] === v[field] &&
        (group !== "models" || v.make === previous.make) &&
        (group !== "transmissions" || v.family === previous.family)
      )
    )
      invalid("Choose a configured " + field + ".");
  }
  if (
    !s.owner.some((label) => parseInt(label) === v.owner) &&
    previous?.owner !== v.owner
  )
    invalid("Choose a configured owner.");
  if (
    (!Number.isInteger(v.seats) || !seatChoice(v.seats, s.seats)) &&
    previous?.seats !== v.seats
  )
    invalid("Choose a configured seat count.");
  if (
    v.equipment.some(
      (item) =>
        ![...s.safety, ...s.feature, ...(previous?.equipment || [])].includes(
          item,
        ),
    )
  )
    invalid("Choose configured safety and feature options.");
}
