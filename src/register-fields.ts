import { ApiError } from "./auth.ts";

const months = "JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC";
const locations =
  "TWRS|NTR|MVPA|KYKLM|TCR|IJK|KTM|EDPLY|PTA|PALA|INCHKL|KZKTM|KOLLAM";
export const employees = { po: "poId", so: "soId", leader: "leaderId" };
export const shared = [
  "make",
  "model",
  "variant",
  "fuel",
  "seats",
  "year",
  "km",
  "color",
  "owner",
  "price",
];
export const numeric = ["seats", "year", "km", "owner", "price"];
export const privateKeys = new Set(
  "customer contact buyer buyerPhone po poId ptl ptlId newSO newSOId newTL newTLId so soId leader leaderId notes chassis".split(
    " ",
  ),
);

export function fields(settings, staff) {
  const choices = {
    make: [
      ...new Set([
        ...settings.topBrands,
        ...settings.otherBrands,
        "Hindustan",
        "Opel",
        "Premier",
        "Ashok Leyland",
        "Rolls-Royce",
        "Others",
      ]),
    ],
    fuel: [
      ...new Set([
        ...settings.fuel,
        "CNG - OE",
        "CNG - LOCAL",
        "LPG - OE",
        "LPG - LOCAL",
      ]),
    ],
    seats: Array.from({ length: 9 }, (_, i) => String(i + 4)),
    owner: Array.from({ length: 10 }, (_, i) => String(i + 1)),
    cover: "B 2 B|FULL COVER|THIRD PARTY|INSURANCE EXPIRED",
    tax: "YEARLY|LIFE|QRTLY|MONTHLY|1 YEAR|2 YEARS",
    purchaseAt: locations,
    month: months,
    po: staff,
    source:
      "N/C TRADE IN|EMP REF|FRIEND REF|TD VEHICLE|PARK & SELL|EX CUST REF|U TRUST X CHNGE|U TRUST SELLING|OLX|TOYOTA WEB SITE|SERVICE VALUATION|OTHER",
    newModel:
      "CRYSTA|ETIOS|PRIUS|LIVA|KIA|TD|LEXUS ES|MARKET PURCHASE|LAND CRUISER|CROSS|GLANZA|PRADO|YARIS|ALTIS|CAMRY|FORTUNER",
    stock:
      "BOOKED|BLOCKED|TRANSFERED|PARK & SELL|PARK & SELL RETURNED|TD VEHICLE|OPEN|SOLD",
    location: locations,
    deliveryMonth: months,
    salesAt: locations + "|OTHER U CAR DLR|THRU BROKER",
    gst: "12%|18%",
    mode: "CASH|IN HOUSE FIN|OUT HSE FIN",
    lender:
      "NIL|TFS|HDFC|FEDERAL BANK|MAHINDRA & MAHINDRA|MUTHOOT|SBI|KOTAK|SHRIRAM|SUNDARAM|MAGMA|NATIONALISED BANK|OTHERS",
    so: staff,
    leader: staff,
    enquiry:
      "UTRUST SR WALK IN|EMP REFERENCE|EX CUST REFERENCE|FRIEND & FAMILY REFERENCE|FINANCE CO REFERENCE|CALL CENTRE|CAR TRADE|U TRUST WEBSITE|ADVERTISEMENT|TELE IN|OLX|OTHERS",
    saleType: "WHOLESALE|MARGIN PAID|RETAIL",
  };
  const result = [];
  function group(group, definitions) {
    for (const part of definitions.split("|")) {
      const [key, label, type = "text"] = part.split(":");
      const options = choices[key];
      result.push({
        key,
        label,
        group,
        type,
        options: typeof options === "string" ? options.split("|") : options,
      });
    }
  }
  group(
    "Vehicle identity",
    "serial:SL NO:locked|registration:REGISTRATION NO:code|customer:CUSTOMER NAME|contact:CONTACT NUMBER:phone|make:MAKE|model:MODEL",
  );
  group(
    "Vehicle details",
    "variant:Suffix|fuel:Fuel|seats:Seats|year:Model year:year|km:Odometer (km):integer|color:Colour|owner:Owner",
  );
  group(
    "Insurance",
    "insurer:Insurance company|cover:Insurance type|expiry:Valid up to:date",
  );
  group("Road tax", "tax:Tax status|validity:Validity till:date");
  group(
    "Purchase",
    "purchaseAt:Purchase location|zone:Zone|month:Month|payment:Payment date:date|physical:Physical purchase:date|purchase:Purchase price:money",
  );
  group("Exchange bonus", "tkm:TKM:money|nippon:Nippon:money");
  group(
    "Procurement staff",
    "po:PO name|poId:PO ID:locked|ptl:PTL name|ptlId:PTL ID",
  );
  group(
    "Procurement source",
    "source:Source|newModel:New car model|newSO:New car SO|newSOId:New car SO ID|newTL:New car TL|newTLId:New car TL ID",
  );
  group("Expenses", "cert:Certification:money|insurance:Insurance:money");
  group(
    "Refurbishment cost",
    "service:Service cost:money|paint:Painting:money|polish:Polishing & interior:money",
  );
  group(
    "Other expenses",
    "pollution:Pollution:money|fuelCost:Fuel cost:money|wash:Washing:money|misc:Miscellaneous:money",
  );
  group(
    "Stock",
    "stock:Status|transfer:Transfer date:date|location:Current location",
  );
  group(
    "Delivery",
    "deliveryMonth:Delivery month|delivery:Delivery date:date|salesAt:Sales location|salesZone:Zone|buyer:Buyer name|buyerPhone:Buyer contact:phone|sale:Selling price:money|gst:GST rate",
  );
  group("Finance", "mode:Mode|lender:Finance company|payout:Payout:money");
  group(
    "Other revenue",
    "margin:Insurance margin:money|accessories:Accessories sales:money|accMargin:Accessories margin:money",
  );
  group("Charges", "parking:Park & sell:money|docs:Docs & service:money");
  group(
    "Sales team",
    "so:UTrust SO|soId:SO ID:locked|leader:SO TL|leaderId:TL ID:locked",
  );
  group(
    "Sales",
    "enquiry:Enquiry source|saleType:Wholesale / retail|notes:Remarks|price:Asking price:money",
  );
  group(
    "Manufacturing",
    "manufactured:Manufactured:month|chassis:Full chassis number:code",
  );
  return result;
}

export function parseValue(field, raw) {
  const bad = () => {
    throw new ApiError(400, "Invalid " + field.label);
  };
  if (typeof raw !== "string" || raw.length > 500 || /[\x00-\x1f]/.test(raw))
    bad();
  const v = raw.trim();
  if (!v) return "";
  if (/^[=@+-]/.test(v) && !(field.type === "phone" && /^\+\d+$/.test(v)))
    bad();
  if (field.options && !field.options.includes(v)) bad();
  switch (field.type) {
    case "integer":
      if (!/^\d{1,10}$/.test(v)) bad();
      break;
    case "year":
      if (!/^[12]\d{3}$/.test(v)) bad();
      break;
    case "phone":
      if (!/^\+?\d{5,18}$/.test(v)) bad();
      break;
    case "date":
      if (
        !/^[12]\d{3}-\d\d-\d\d$/.test(v) ||
        !Number.isFinite(Date.parse(v)) ||
        new Date(v).toISOString().slice(0, 10) !== v
      )
        bad();
      break;
    case "month":
      if (!/^[12]\d{3}-(0[1-9]|1[0-2])$/.test(v)) bad();
      break;
    case "money":
      if (!/^\d{1,12}(\.\d{1,2})?$/.test(v)) bad();
      break;
    case "code":
      return v.toUpperCase();
  }
  return v;
}
