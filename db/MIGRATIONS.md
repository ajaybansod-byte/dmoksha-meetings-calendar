# Schema changes for the Meetings Calendar

All were applied directly in Supabase (`pncdmkqhfclymmyldmas`). The exact SQL of each is stored in Supabase under
Database → Migrations (table `supabase_migrations.schema_migrations`), searchable by the name below.

| Date | Migration | What it did |
|---|---|---|
| 2026-05-28 | `create_designer_meetings_table` | Meetings table, indexes, `set_updated_at` trigger |
| 2026-06-09 | `add_timing_range_columns` | `timing_from`, `timing_to` |
| 2026-06-16 | `add_address_column` | `address` |
| 2026-06-29 | `add_home_budget_curtains` | home ownership, budget per curtain, curtains required |
| 2026-07-06 | `add_soft_delete` | `deleted_at` (Trash) |
| 2026-07-14 | `add_location_column` | City (`location`), existing rows set to Mumbai |
| 2026-09-21 | `add_visit_type_and_field_visits` | `visit_type` on meetings; new `field_visits` table |
| 2026-09-22 | `staff_portal_schema` | `staff`, `travel_expenses`, `petty_cash_advances`, `invoices` bucket, RLS |
| 2026-09-24 | `travel_expenses_multi_invoices` | Several screenshots per leg |
| 2026-10-01 | `client_id_schema`, `client_id_norm_mobile_fix`, `client_id_backfill_apply`, `client_id_triggers`, `client_id_four_digits` | Client ID system (DC-DI-A0001), backfill of 526 customers |
| 2026-10-08 | `field_work_schema`, `job_completions_unique_job`, `field_visits_install_items` | Visit ↔ order link, job sheets, curtains per visit |
| 2026-10-10 | `staff_mobile_optional` | Staff with email login (no mobile) |
| 2026-10-23 | `office_admin_access_field_team`, `travel_expenses_payment_tracking` | Office access, bill review, accounts payment (UTR) |
| 2026-10-26 | `schedule_visit_status` | Done / Cancel / Rescheduled |
| 2026-10-31 | `installations_alterations` | Outcomes, alteration cases/issues/costs, ERP view |
| 2026-11-02 | `factory_dispatch`, `staff_role_factory` | Factory per-item dispatch approval, returns, factory role |
| 2026-11-12 | `ops_admin_portal` | `ops` role, `submitted_by` on bills, Amit's ops profile |
| 2026-11-15 | `116_alteration_designer_approval` | Alteration issues: guided answers (`problem`), `fix`, designer decision (`designer_status`, note, by, at); cases: `designer_name`, `cost_bearer`, `needs_approval`; designer read policies; `designer_decide_alteration()` RPC; ERP view gets fix / approval columns. Also ERP `db/migrations/116_*.sql`. |
| 2026-11-17 | `119_measure_request_assign_on_calendar` | Partner measurement requests arrive unassigned; when the office sets `field_visits.support_name`, trigger `trg_sync_measure_request_staff` copies the support person onto `hl_measure_requests` (staff_id / staff_name now nullable). Also ERP `db/migrations/119_*.sql`. |
| 2026-11-17 | `120_measure_request_visit_removable` | Removing a measurement visit on the calendar now works: a waiting partner request is cancelled (`trg_cancel_measure_request_on_visit_delete`) and the link is set null (FK `on delete set null`). Also ERP `db/migrations/120_*.sql`. |
| 2026-11-17 | `121_alteration_size_numbers` | Size fixes as numbers: `alteration_issues.size_dim` (height/width), `size_now` (from the order), `size_new`; `designer_decide_alteration()` gets `p_size` (designer sets the new size; Approve blocked while a size is not set). Case #5 back-filled with Amit's written sizes (sheer + Den's room 88.25", living room main left unset). Alteration job sheet printed from the calendar case window and the factory portal. |
| 2026-11-18 | `122_bike_travel` | Travel by own bike: `travel_expenses.travel_mode` (cab/bike), `km_to`, `km_back`, `rate_per_km` (₹10/km, no bill); `staff.uses_bike` (true for Rakesh). Operations can pick Bike for anyone. `123_travel_mode_none`: operations can save "No travel cost" (₹0, reason required, auto-approved) so a visit leaves Bills pending. |
| 2026-11-20 | `alteration_factory_mistake_size` | Factory made the wrong size: `alteration_issues.size_cause` ('factory_mistake' or null) and `size_ordered` (the order's finished size). For a factory mistake `size_now` = the size as made (measured at site) and `size_new` = the final size to make (defaults to the order's size), so 86" made on an 88" order prints 86" → 88", not 88" → 89". Outcome form asks "Why does the height/width need to change?"; job sheets (calendar, factory portal, ERP) tag the row FACTORY MISTAKE. No existing rows changed. |
| 2026-11-30 | `124_travel_mode_mixed` | Bike chosen per leg: one trip by Rapido (bill), the other by own bike (km × ₹10) → `travel_mode = mixed`; `km_to` / `km_back` only on bike legs. `uses_bike` on for Rakesh and Satyaprakash. Support staff can save "Went with a colleague" (₹0, auto-approved). |
| 2026-11-30 | `125_bills_against_submitter` | Bills entered by operations are owed to the person who entered them: `staff_id`/`staff_name` = Amit, new `travelled_by` = whose trip. 61 unpaid bills moved from the support staff to Amit (none were paid). Support staff still see those visits as covered. |
| 2026-12-01 | `126_ai_bill_check` | AI check of designer travel bills: `pay_to_paths` / `pay_back_paths` (UPI payment screenshots), `ai_status` (checking / verified / flagged), `ai_reason`, `ai_result`, `img_hashes`, `upi_txn_ids`; `can_approve_flagged_bills()` (founders + Sarfaraz); trigger blocks anyone else approving a flagged bill. Edge function `verify-travel-bill` (needs secret `ANTHROPIC_API_KEY`; optional `AI_MODEL`). |
| 2026-12-01 | `127_travel_bill_review_guard` | Staff can no longer approve / mark paid / set AI results on their own bills (only office users and the AI function can); a staff insert always starts as pending (₹0 "no travel cost" records excepted). |
| 2026-12-02 | `128_support_staff_incentives` | Support-staff incentives: `order_curtain_items()` and `staff_incentives(from, to)` — ₹100 per meeting attended as support, ₹100 per Main / Sheer curtain installed (from `installation_reviews`; an alteration outcome still earns; each curtain pays once per order; staff on the same installation split it; blinds / Other items / track installation earn nothing). Office users see everyone; a support-staff login sees only its own rows. |
| 2026-12-02 | `129_meeting_incentive_by_windows` | Meeting incentive by windows: `meeting_incentive(windows)` — 1–3 windows ₹80, 4–6 ₹100, 7+ ₹120 (windows not entered → ₹80). For meeting rows `staff_incentives().curtains` carries the window count. |
| 2026-12-04 | `130_food_bill` | Optional food bill on a travel bill: `travel_expenses.food_amount` (₹, default 0), `food_paths` (bill photos), `food_note`, `food_rejected` (office rejects only the food; counts ₹0). Staff can't set `food_rejected` (trigger `guard_travel_bill_fields`). Paid with the bill; `verify-travel-bill` v5 also reads the food bill photo for designers (±₹1, date ±1 day). ERP P&L: "5. Food" on the order, "Less: Food" in the monthly / P&L Review, counted by meeting / visit date — not travel. |
| 2026-12-16 | `180_travel_other_costs` | Other costs on a travel claim made in the Expense Portal: `travel_expenses.other_costs` (jsonb list of type, amount, date, bill photos) and `other_amount` (their sum, default 0). `trip_type` is now filled for portal claims: `meeting` or `installation`. Bill totals in the calendar include `other_amount`. Adding a travel bill on behalf of support staff is switched off in the Staff Portal. |

Not stored as migrations (data only): staff logins created for designers, support, factory and ops; Ajay's ops profile (2026-11-14). Regan moved from `support` to `ops` (2026-11-17).
