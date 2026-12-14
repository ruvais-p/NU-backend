CREATE TABLE "VehicleDetail" (
  "vehicleId" TEXT PRIMARY KEY REFERENCES "Vehicle"("id") ON DELETE CASCADE,
  "content" JSONB NOT NULL
);
CREATE TABLE "VehicleEnquiry" (
  "vehicleId" TEXT NOT NULL REFERENCES "Vehicle"("id") ON DELETE CASCADE,
  "kind" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("vehicleId", "kind", "phone")
);
