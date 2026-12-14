import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const secret = () => randomBytes(32).toString("base64url");
writeFileSync(
  new URL("../.env", import.meta.url),
  [
    "ADMIN_USERNAME=admin",
    "ADMIN_PASSWORD=" + secret(),
    "ADMIN_RECOVERY_KEY=" + secret(),
    "",
  ].join("\n"),
  { flag: "wx", mode: 0o600 },
);
console.log("Initial credentials saved to backend/.env");
