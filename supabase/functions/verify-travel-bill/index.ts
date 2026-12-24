// verify-travel-bill (D'Moksha, 1 Dec 2026; food bill added 4 Dec 2026; structured AI reply 14 Dec 2026)
// A designer submits a travel bill with, per trip, the Rapido invoice and the UPI / Google Pay payment screenshot.
// The designer does NOT type the fare: this function reads it from the payment screenshot and writes it on the bill.
// It reads every image with Claude (vision), compares invoice vs payment amounts and dates, checks the images / UPI
// transaction were not used on another bill, and either auto-approves (ai_status = verified) or sends the bill to
// Sarfaraz / founders (ai_status = flagged, with a plain reason). Needs the secret ANTHROPIC_API_KEY.
// Optional food bill: the typed food_amount must match the amount on the food bill photo (±₹1, date ±1 day).
// Any failure (AI down, unreadable reply) => flagged, never silently approved.
//
// 14 Dec 2026 fix: the AI used to answer in free text that we parsed with JSON.parse — about 1 in 2 replies had a
// small JSON mistake ("Expected ',' or ']' after array element ..."), the check stopped and the fare stayed ₹0.
// Now the AI must fill a fixed form (tool use with a JSON schema), so the reply is always valid. One retry on failure.
// The source of this function lives in the repo at supabase/functions/verify-travel-bill/index.ts.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const URL_ = Deno.env.get("SUPABASE_URL")!;
const MODEL = Deno.env.get("AI_MODEL") || "claude-haiku-5-5";
const TOL = 1; // rupees

async function fetchImage(path: string) {
  const r = await fetch(`${URL_}/storage/v1/object/public/invoices/${path}`);
  if (!r.ok) throw new Error(`image not found: ${path}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buf))).map(b => b.toString(16).padStart(2, "0")).join("");
  let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  let mt = (r.headers.get("content-type") || "image/jpeg").split(";")[0];
  if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mt)) mt = "image/jpeg";
  return { b64: btoa(bin), mt, hash };
}

// JSON-schema pieces for the AI's form
const num = { type: ["number", "null"] };
const str = { type: ["string", "null"] };
const LEG_SCHEMA = {
  type: "object",
  properties: {
    invoices: { type: "array", description: "One entry per RIDE INVOICE image, in order", items: { type: "object", properties: {
      amount: { ...num, description: "Total fare actually charged in rupees (after discounts), or null if not visible" },
      date: { ...str, description: "Ride date as YYYY-MM-DD, or null" },
      provider: { type: "string", description: "Rapido / Uber / Ola / other" },
      is_ride_invoice: { type: "boolean" },
    }, required: ["amount", "date", "provider", "is_ride_invoice"] } },
    payments: { type: "array", description: "One entry per PAYMENT SCREENSHOT image, in order", items: { type: "object", properties: {
      amount: { ...num, description: "Amount paid in rupees, or null if not visible" },
      date: { ...str, description: "Payment date as YYYY-MM-DD, or null" },
      paid_to: { ...str, description: "Name / UPI id shown, or null" },
      upi_txn_id: { ...str, description: "UPI transaction / reference id, or null" },
      status: { type: "string", enum: ["success", "failed", "pending", "unknown"] },
      is_payment_screenshot: { type: "boolean" },
    }, required: ["amount", "date", "paid_to", "upi_txn_id", "status", "is_payment_screenshot"] } },
    notes: { type: "string", description: "Short note if anything is unclear, else empty" },
  },
  required: ["invoices", "payments", "notes"],
};
const FOOD_SCHEMA = {
  type: "object",
  properties: {
    bills: { type: "array", description: "One entry per FOOD BILL image, in order", items: { type: "object", properties: {
      amount: { ...num, description: "Grand total paid in rupees after taxes and discounts, or null if not visible" },
      date: { ...str, description: "Bill date as YYYY-MM-DD, or null" },
      merchant: str,
      is_food_bill: { type: "boolean" },
      same_bill: { type: "boolean", description: "true if this image shows the SAME bill as an earlier image (e.g. the bill and its UPI payment)" },
    }, required: ["amount", "date", "merchant", "is_food_bill", "same_bill"] } },
    notes: { type: "string", description: "Short note if anything is unclear, else empty" },
  },
  required: ["bills", "notes"],
};

// Ask Claude to fill the form. Forced tool use => the API returns an already-parsed object, never broken JSON.
async function askAI(content: unknown[], schema: unknown, maxTokens = 1500) {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({
          model: MODEL, max_tokens: maxTokens,
          tools: [{ name: "record_receipts", description: "Record what the receipt images show.", input_schema: schema }],
          tool_choice: { type: "tool", name: "record_receipts" },
          messages: [{ role: "user", content }],
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(`AI error: ${d?.error?.message || r.status}`);
      const tu = (d.content || []).find((c: { type?: string }) => c.type === "tool_use");
      if (!tu || typeof tu.input !== "object" || tu.input === null) throw new Error("AI reply could not be read");
      if (d.stop_reason === "max_tokens") throw new Error("AI reply was cut short");
      return tu.input as Record<string, unknown>;
    } catch (e) { lastErr = e as Error; }
  }
  throw lastErr || new Error("AI reply could not be read");
}

async function readLeg(invoices: { b64: string; mt: string }[], payments: { b64: string; mt: string }[]) {
  const content: unknown[] = [];
  invoices.forEach((im, i) => { content.push({ type: "text", text: `RIDE INVOICE image ${i + 1}:` }); content.push({ type: "image", source: { type: "base64", media_type: im.mt, data: im.b64 } }); });
  payments.forEach((im, i) => { content.push({ type: "text", text: `PAYMENT SCREENSHOT image ${i + 1}:` }); content.push({ type: "image", source: { type: "base64", media_type: im.mt, data: im.b64 } }); });
  content.push({ type: "text", text: `These are receipts for ONE taxi/bike-taxi ride in India (Rapido, Uber, Ola, auto). The RIDE INVOICE images are the ride receipt; the PAYMENT SCREENSHOT images are UPI app screenshots (Google Pay, PhonePe, Paytm...). Record them with the record_receipts tool: one invoices entry per RIDE INVOICE image and one payments entry per PAYMENT SCREENSHOT image, in order. Amounts are plain numbers in rupees (no ₹ sign, no commas). Use the final amount actually charged/paid (after discounts). Do not guess: use null when a value is not visible.` });
  return askAI(content, LEG_SCHEMA);
}

async function readFood(images: { b64: string; mt: string }[]) {
  const content: unknown[] = [];
  images.forEach((im, i) => { content.push({ type: "text", text: `FOOD BILL image ${i + 1}:` }); content.push({ type: "image", source: { type: "base64", media_type: im.mt, data: im.b64 } }); });
  content.push({ type: "text", text: `These images are a food / restaurant bill (or a UPI payment for food) from a staff member's field visit in India. Record them with the record_receipts tool: one bills entry per image, in order. If two images show the SAME bill (e.g. the bill and its UPI payment), set same_bill to true on the second one. Amounts are plain numbers in rupees. Use the grand total after taxes and discounts. Do not guess: use null when a value is not visible.` });
  return askAI(content, FOOD_SCHEMA, 1200);
}

const dayDiff = (a: string, b: string) => Math.abs((new Date(a + "T00:00:00Z").getTime() - new Date(b + "T00:00:00Z").getTime()) / 86400000);
const rs = (n: number) => `₹${Math.round(n * 100) / 100}`;
const r2 = (n: number) => Math.round(n * 100) / 100;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let billId: string | null = null;
  const fares: Record<string, number> = {};
  const finish = async (status: "verified" | "flagged", reason: string | null, result: unknown, hashes: string[] = [], txns: string[] = []) => {
    const patch: Record<string, unknown> = { ai_status: status, ai_reason: reason, ai_result: result, ai_checked_at: new Date().toISOString(), img_hashes: hashes, upi_txn_ids: txns };
    if (fares.to != null) patch.fare_to = fares.to;
    if (fares.back != null) patch.fare_back = fares.back;
    if (status === "verified") Object.assign(patch, { review_status: "approved", reviewed_by: "AI check", reviewed_at: new Date().toISOString(), review_note: null });
    await admin.from("travel_expenses").update(patch).eq("id", billId);
    const { data: after } = await admin.from("travel_expenses").select("fare_to,fare_back,food_amount").eq("id", billId).maybeSingle();
    return json({ status, reason, fare_to: after?.fare_to ?? null, fare_back: after?.fare_back ?? null, food_amount: after?.food_amount ?? null });
  };
  try {
    const { id } = await req.json();
    if (!id) return json({ error: "id required" }, 400);
    // Read the bill AS THE CALLER: row-level security decides if they may see it.
    // Server-to-server (24 Dec 2026): the expense-portal bridges in this same
    // project (portal-expenses, portal-meeting-travel) send this project's
    // service key in x-internal-key; they have already checked who the claim
    // belongs to, so they read with the service client. This is what lets
    // travel_expenses be closed to the public key (policy exp_anon_read dropped).
    const internal = req.headers.get("x-internal-key") || "";
    const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const isServer = !!internal && !!SERVICE_KEY && internal === SERVICE_KEY;
    const asUser = isServer ? admin : createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
    const { data: e, error } = await asUser.from("travel_expenses").select("*").eq("id", id).maybeSingle();
    if (error || !e) return json({ error: "bill not found" }, 404);
    billId = id;
    if (e.ai_status === "verified" || e.paid_on) return json({ status: e.ai_status, reason: e.ai_reason, fare_to: e.fare_to, fare_back: e.fare_back, food_amount: e.food_amount });
    if (e.payment_method === "Petty cash") return await finish("flagged", "Paid from petty cash — no payment screenshot, needs a manual check", null);
    if (!Deno.env.get("ANTHROPIC_API_KEY")) return await finish("flagged", "AI check is not switched on yet — needs a manual check (enter the amount when approving)", null);

    const mk = (key: string, label: string, fare: number, km: unknown, inv: string[], pay: string[]) => ({ key, label, fare, km, inv, pay });
    const legs = e.travel_mode === "none" ? [] : [
      mk("to", "Trip to the customer", Number(e.fare_to || 0), e.km_to, (e.invoice_to_paths?.length ? e.invoice_to_paths : (e.invoice_to_path ? [e.invoice_to_path] : [])), e.pay_to_paths || []),
      mk("back", "Return trip", Number(e.fare_back || 0), e.km_back, (e.invoice_back_paths?.length ? e.invoice_back_paths : (e.invoice_back_path ? [e.invoice_back_path] : [])), e.pay_back_paths || []),
    ].filter(l => l.km == null && (l.fare > 0 || l.inv.length > 0 || l.pay.length > 0));
    const problems: string[] = []; const result: Record<string, unknown> = {}; const hashes: string[] = []; const txns: string[] = [];
    for (const l of legs) {
      if (!l.inv.length) { problems.push(`${l.label}: no Rapido invoice`); continue; }
      if (!l.pay.length) { problems.push(`${l.label}: no payment screenshot`); continue; }
      const inv = await Promise.all(l.inv.map(fetchImage)); const pay = await Promise.all(l.pay.map(fetchImage));
      [...inv, ...pay].forEach(x => hashes.push(x.hash));
      let r: Record<string, unknown>;
      // One leg failing to read must not stop the other leg (or leave its fare at ₹0).
      try { r = await readLeg(inv, pay); } catch (ex) { problems.push(`${l.label}: AI could not read the images (${String((ex as Error).message || ex).slice(0, 80)}) — check manually`); continue; }
      result[l.key] = r;
      const invs = (r.invoices || []) as { amount: number | null; date: string | null; is_ride_invoice?: boolean }[];
      const pays = (r.payments || []) as { amount: number | null; date: string | null; upi_txn_id: string | null; status: string; is_payment_screenshot?: boolean }[];
      if (invs.some(x => x.is_ride_invoice === false)) problems.push(`${l.label}: an invoice image does not look like a ride receipt`);
      if (pays.some(x => x.is_payment_screenshot === false)) problems.push(`${l.label}: a payment image does not look like a UPI payment`);
      const payOk = pays.length > 0 && pays.every(x => x.amount != null && !isNaN(Number(x.amount)));
      const paySum = payOk ? pays.reduce((s, x) => s + Number(x.amount), 0) : null;
      // The fare on the bill = what the payment screenshot shows (designer does not type it)
      if (paySum != null && !(l.fare > 0)) fares[l.key] = r2(paySum);
      if (!invs.length || invs.some(x => x.amount == null || isNaN(Number(x.amount))) || paySum == null) { problems.push(`${l.label}: could not read an amount clearly`); continue; }
      const invSum = invs.reduce((s, x) => s + Number(x.amount), 0);
      if (Math.abs(invSum - paySum) > TOL) problems.push(`${l.label}: Rapido invoice ${rs(invSum)} but payment ${rs(paySum)}`);
      if (l.fare > 0 && Math.abs(invSum - l.fare) > TOL) problems.push(`${l.label}: entered ${rs(l.fare)} but invoice shows ${rs(invSum)}`);
      const bad = pays.find(x => x.status === "failed" || x.status === "pending");
      if (bad) problems.push(`${l.label}: payment shows as ${bad.status}`);
      for (const d of [...invs, ...pays].map(x => x.date).filter(Boolean) as string[]) if (dayDiff(d, e.expense_date) > 1) { problems.push(`${l.label}: dated ${d}, bill is for ${e.expense_date}`); break; }
      pays.forEach(x => { if (x.upi_txn_id) txns.push(String(x.upi_txn_id).trim()); });
    }
    // Food bill (optional)
    const foodAmt = Number(e.food_amount || 0);
    if (foodAmt > 0) {
      const fp: string[] = e.food_paths || [];
      if (!fp.length) problems.push("Food: no bill photo");
      else {
        const imgs = await Promise.all(fp.map(fetchImage));
        imgs.forEach(x => hashes.push(x.hash));
        let r: Record<string, unknown> | null = null;
        try { r = await readFood(imgs); } catch (ex) { problems.push(`Food: AI could not read the bill (${String((ex as Error).message || ex).slice(0, 80)}) — check manually`); }
        if (r) {
          result.food = r;
          const bills = ((r.bills || []) as { amount: number | null; date: string | null; is_food_bill?: boolean; same_bill?: boolean }[]).filter(b => !b.same_bill);
          if (bills.some(b => b.is_food_bill === false)) problems.push("Food: the photo does not look like a food bill");
          if (!bills.length || bills.some(b => b.amount == null)) problems.push("Food: could not read the amount clearly");
          else {
            const sum = bills.reduce((s, b) => s + Number(b.amount), 0);
            if (Math.abs(sum - foodAmt) > TOL) problems.push(`Food: entered ${rs(foodAmt)} but the bill shows ${rs(sum)}`);
          }
          for (const d of bills.map(b => b.date).filter(Boolean) as string[]) if (dayDiff(d, e.expense_date) > 1) { problems.push(`Food: bill dated ${d}, visit is on ${e.expense_date}`); break; }
        }
      }
    }
    if (!legs.length && !(foodAmt > 0)) problems.push("No Rapido trip on this bill to check");
    if (hashes.length) {
      const { data: dup } = await admin.from("travel_expenses").select("id,expense_date,staff_name").neq("id", id).overlaps("img_hashes", hashes).limit(1);
      if (dup?.length) problems.push(`Same image already used on ${dup[0].staff_name}'s bill of ${dup[0].expense_date}`);
    }
    if (txns.length) {
      const { data: dup } = await admin.from("travel_expenses").select("id,expense_date,staff_name").neq("id", id).overlaps("upi_txn_ids", txns).limit(1);
      if (dup?.length) problems.push(`Same UPI transaction already used on ${dup[0].staff_name}'s bill of ${dup[0].expense_date}`);
    }
    return await finish(problems.length ? "flagged" : "verified", problems.length ? problems.join(" · ") : null, Object.keys(result).length ? result : null, hashes, txns);
  } catch (err) {
    const msg = String((err as Error).message || err);
    if (billId) return await finish("flagged", `AI check could not finish (${msg.slice(0, 120)}) — needs a manual check`, null);
    return json({ error: msg }, 500);
  }
});

