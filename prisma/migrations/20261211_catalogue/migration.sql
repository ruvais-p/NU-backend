CREATE TABLE "Vehicle" ("id" TEXT PRIMARY KEY, "record" JSONB NOT NULL);
CREATE TABLE "WishlistEntry" (
  "phone" TEXT NOT NULL,
  "vehicleId" TEXT NOT NULL REFERENCES "Vehicle"("id"),
  PRIMARY KEY ("phone", "vehicleId")
);
CREATE INDEX "Vehicle_search" ON "Vehicle" USING gin (
  to_tsvector('simple', coalesce("record"->>'year','') || ' ' || coalesce("record"->>'make','') || ' ' || coalesce("record"->>'model','') || ' ' || coalesce("record"->>'variant',''))
);
