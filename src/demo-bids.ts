import type { demoStore } from "./demo-store.ts";

// Use synthetic numbers outside the mobile ranges accepted by the OTP service.
const examples = [
  { id: "nu-demo-1", model: "Creta", amount: 1250000, customers: ["Anu", "Rahul"] },
  { id: "nu-demo-4", model: "Nexon", amount: 975000, customers: ["Meera", "Arjun"] },
  { id: "nu-demo-5", model: "Kwid", amount: 265000, customers: ["Nisha"] },
];

export function seedDemoBids(store: ReturnType<typeof demoStore>) {
  const { db } = store;
  const update = db.prepare("UPDATE Vehicle SET record=? WHERE id=?");
  const previous = db.prepare("SELECT 1 FROM BidLead WHERE vehicleId=? LIMIT 1");
  const now = Date.now();
  let sequence = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const { id, model, amount, customers } of examples) {
      const offset = sequence;
      sequence += customers.length;
      const car = store.get(id);
      if (car?.model !== model || car.status !== "In stock") continue;
      // Preserve configured offers and listings where bidding was later disabled.
      if (car.biddingAmount != null || previous.get(id)) continue;
      car.biddingAmount = amount;
      update.run(JSON.stringify(car), id);
      customers.forEach((name, index) => {
        const number = offset + index + 1;
        const phone = "+91" + String(number).padStart(10, "0");
        const submitted = new Date(now - number * number * 3600000);
        store.leads.bid(phone, name + " (Demo)", car, submitted.toISOString());
      });
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
