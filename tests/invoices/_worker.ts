/* Child process used by concurrency.test.ts: creates and issues invoices (no PDF) in a loop. */
import { createDraft } from "@/lib/invoices/repository";
import { freezeAndNumber } from "@/lib/invoices/issue";
import { parseDraftInput } from "@/lib/invoices/input";
import { sampleDraft } from "./helpers";

const count = Number(process.env.WORKER_COUNT ?? 5);
const numbers: string[] = [];
for (let i = 0; i < count; i += 1) {
  const draft = createDraft(parseDraftInput(sampleDraft()));
  const { invoice } = freezeAndNumber(draft.id);
  numbers.push(invoice.number as string);
}
process.stdout.write(JSON.stringify(numbers));
