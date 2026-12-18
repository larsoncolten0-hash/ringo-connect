// The Payment Reliability project's exemptions from the per-initiative scope guards that otherwise refuse any change to a music, shop, protection or payment file
// ("unchanged since the starting revision"). An exemption is CONTENT-PINNED: a file is exempt only while its content (line endings normalised) is byte-identical to the
// version that was reviewed, so ANY later edit to one of these files re-trips the guards and has to be reviewed again. They are not blanket, permanent exemptions.
// Only the files a guard actually inspects are listed. The Fapshi client and adapters, the Fapshi webhook and status routes, the PawaPay code, migrations,
// vercel.json and every other payment file are NOT here, so those guards stay strict for them.
//
// After an intentional, reviewed edit of a pinned file, regenerate its hash:  node -e "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync(process.argv[1],'utf8').replace(/\\r\\n/g,'\\n')).digest('hex'))" <file>
import fs from "fs";
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

export const PAYMENT_RELIABILITY_PINS = {
  "src/app/api/admin/requests/[id]/charge/route.ts": "7feb553979b884398f1ef579e79c0ce5c677f9288bfdd7df2abd930599528b96",
  "src/app/api/association/billing/fapshi/initiate/route.ts": "5757cd3f55829ce98df395d251529901d5d68c167df1743c21544b4ba8b4f181",
  "src/app/api/billing/fapshi/initiate/route.ts": "062cfc326ba947ca07b62a0eb8d296069254fd80626d0d108025d38c04d68238",
  "src/app/api/music/orders/[id]/pay/route.ts": "f222938984d7e40f00f642d9f5cc627f9c30077dad55970c289da6036dcde7c8",
  "src/app/api/products/orders/[id]/pay/route.ts": "f8faecb90667a278fe0f1f789f88cc5f8492e013433731326892ab320cf94521",
  "src/app/api/protection/transactions/[id]/pay/route.ts": "acded130f2ebe2c513176405af302771cda0307cde48f8b9e5271c84485d50fd",
  "src/app/api/public/church-gifts/route.ts": "b20b9385b1c97b0e642c4707607e292ad0460a2104e5b44c7c48a7f9bfd601b5",
  "src/app/api/ringo-cards/bundle/initiate/route.ts": "5160d618989bd060e59e554bb3b9a0b2462b0ad4c7955c4e1475f81be9701898",
  "src/components/music/MusicStorePage.tsx": "d454f95afa8b81c2b755ed160562b282dae9d77a014ca20850a3aa243e081413",
  "src/lib/musicOrderPayment.ts": "80947c3dc6a64473a5a15008da269527d3eb29eed036b1169e4f56ce4934a9d1",
  "src/lib/musicOrderPaymentBinding.ts": "ba2d5c60a15e9278083df56c3272376410968b2eb6467a0a4e87c8e72d582ef5",
};

const sha256 = (rel) => {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(path.join(REPO, rel), "utf8").replace(/\r\n/g, "\n")).digest("hex");
  } catch {
    return null;
  }
};

/** Same shape as the other exemption sets (`.has(path)`), but true only while the file still matches its reviewed content. */
export const PAYMENT_RELIABILITY_FILES = {
  has: (rel) => typeof rel === "string" && Object.prototype.hasOwnProperty.call(PAYMENT_RELIABILITY_PINS, rel) && sha256(rel) === PAYMENT_RELIABILITY_PINS[rel],
};
