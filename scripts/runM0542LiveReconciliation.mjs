#!/usr/bin/env node
/**
 * M05.4.2 — Live Financial Reconciliation Runner (STRICTLY tozon_marketing_readonly + 6 marketing_readonly.v_* views).
 * NEVER uses postgres/service_role, NEVER queries public.*, NEVER prints secrets or PII.
 */
import postgres from 'postgres';

const hosts = String(process.env.TMP_PROD_RO_HOSTS || '').split(',').filter(Boolean);
const port = Number(process.env.TMP_PROD_RO_PORT || 5432);
const username = String(process.env.TMP_PROD_RO_USER || '');
const password = String(process.env.TMP_PROD_RO_PW || '');

if (!hosts.length || !username.startsWith('tozon_marketing_readonly.') || !password) {
  console.error(JSON.stringify({ status: 'FAIL', error: 'INVALID_OR_FORBIDDEN_ROLE_PARAMS' }));
  process.exit(1);
}

let sql = null;
let connectedHost = null;
let lastErr = null;

for (const host of hosts) {
  const candidate = postgres({
    host,
    port,
    database: 'postgres',
    username,
    password,
    ssl: 'require',
    prepare: false,
    max: 1,
    connect_timeout: 12,
  });
  try {
    await candidate`SELECT 1`;
    sql = candidate;
    connectedHost = host;
    break;
  } catch (err) {
    lastErr = { host, code: err?.code || 'ERR' };
    await candidate.end({ timeout: 2 }).catch(() => {});
  }
}

if (!sql) {
  console.error(JSON.stringify({ status: 'FAIL', error: 'POOLER_CONNECT_FAILED', lastErr }));
  process.exit(1);
}

try {
  const result = await sql.begin('READ ONLY', async (tx) => {
    await tx`SET LOCAL statement_timeout = '5000ms'`;
    await tx`SET LOCAL lock_timeout = '1000ms'`;

    const [meta] = await tx`
      SELECT
        (NOW() AT TIME ZONE 'UTC') AS reconciled_at_utc,
        current_user AS current_user,
        current_setting('default_transaction_read_only') AS ro_default,
        current_setting('statement_timeout') AS stmt_timeout
    `;

    if (meta.current_user !== 'tozon_marketing_readonly') {
      throw new Error(`FORBIDDEN_ROLE_ACTIVE: ${meta.current_user}`);
    }

    const v1 = Array.from(await tx`SELECT * FROM marketing_readonly.v_projects_and_contours ORDER BY project_id, building_id`);
    const v2 = Array.from(await tx`SELECT * FROM marketing_readonly.v_commercial_deals_summary ORDER BY project_id, contour_code, deal_status, payment_type`);
    const v3 = Array.from(await tx`SELECT * FROM marketing_readonly.v_cash_collected_summary ORDER BY project_id, contour_code, payment_method`);
    const v4 = Array.from(await tx`SELECT * FROM marketing_readonly.v_receivables_and_schedules ORDER BY project_id, contour_code, schedule_status`);
    const v5 = Array.from(await tx`SELECT * FROM marketing_readonly.v_barter_and_compensation_status ORDER BY project_id`);
    const v6 = Array.from(await tx`SELECT * FROM marketing_readonly.v_fx_and_attribution_summary ORDER BY project_id, attribution_channel_group, sales_source`);

    return { meta, v1, v2, v3, v4, v5, v6 };
  });

  // Compute clean per-contour reconciliation totals in integer minor units
  const contours = {};
  const ensure = (pid, contour) => {
    const key = `P${pid}_${contour}`;
    if (!contours[key]) {
      contours[key] = {
        project_id: Number(pid),
        contour_code: contour,
        active_deals_count: 0,
        cancelled_deals_count: 0,
        active_base_price_minor: 0,
        active_discount_minor: 0,
        active_final_price_minor: 0,
        active_down_payment_minor: 0,
        active_barter_minor: 0,
        cancelled_final_price_minor: 0,
        refund_amount_minor: 0,
        retained_amount_minor: 0,
        active_payments_count: 0,
        cash_collected_minor: 0,
        voided_payments_minor: 0,
        excluded_internal_transfer_minor: 0,
        schedule_planned_minor: 0,
        schedule_paid_minor: 0,
        schedule_receivables_minor: 0,
        schedule_overdue_minor: 0,
      };
    }
    return contours[key];
  };

  for (const r of result.v2) {
    const c = ensure(r.project_id, r.contour_code);
    if (r.is_active_commercial) {
      c.active_deals_count += Number(r.deals_count);
      c.active_base_price_minor += Number(r.sum_base_price_minor);
      c.active_discount_minor += Number(r.sum_discount_minor);
      c.active_final_price_minor += Number(r.sum_final_price_minor);
      c.active_down_payment_minor += Number(r.sum_down_payment_minor);
      c.active_barter_minor += Number(r.sum_barter_amount_minor);
    } else {
      c.cancelled_deals_count += Number(r.deals_count);
      c.cancelled_final_price_minor += Number(r.sum_final_price_minor);
    }
    c.refund_amount_minor += Number(r.sum_refund_amount_minor);
    c.retained_amount_minor += Number(r.sum_retained_amount_minor);
  }

  for (const r of result.v3) {
    const c = ensure(r.project_id, r.contour_code);
    c.active_payments_count += Number(r.active_payments_count);
    c.cash_collected_minor += Number(r.cash_collected_minor);
    c.voided_payments_minor += Number(r.voided_payments_minor);
    c.excluded_internal_transfer_minor += Number(r.excluded_internal_transfer_minor);
  }

  for (const r of result.v4) {
    const c = ensure(r.project_id, r.contour_code);
    c.schedule_planned_minor += Number(r.sum_planned_minor);
    c.schedule_paid_minor += Number(r.sum_paid_minor);
    c.schedule_receivables_minor += Number(r.sum_receivables_minor);
    c.schedule_overdue_minor += Number(r.sum_overdue_minor);
  }

  // Exact mathematical decomposition of contract vs schedule vs cash
  for (const c of Object.values(contours)) {
    c.raw_baseline_gap_minor =
      c.active_final_price_minor - (c.cash_collected_minor + c.active_barter_minor + c.schedule_receivables_minor);
    c.contract_minus_schedule_planned_minor = c.active_final_price_minor - c.schedule_planned_minor;
    c.schedule_paid_minus_cash_pko_minor = c.schedule_paid_minor - c.cash_collected_minor;
    // Identity: active_final - (cash + barter + receivables)
    //         = (active_final - schedule_planned) + (schedule_paid - cash) - barter + (schedule_planned - schedule_paid - receivables)
    c.schedule_overpayment_adjustment_minor =
      c.schedule_planned_minor - c.schedule_paid_minor - c.schedule_receivables_minor;
    c.residual_check_minor =
      c.raw_baseline_gap_minor -
      (c.contract_minus_schedule_planned_minor +
        c.schedule_paid_minus_cash_pko_minor -
        c.active_barter_minor +
        c.schedule_overpayment_adjustment_minor);
  }

  console.log(JSON.stringify({
    event: 'M05_4_2_LIVE_RECONCILIATION_DATA',
    status: 'PASS',
    poolerHost: connectedHost,
    port,
    meta: result.meta,
    contourSummaries: contours,
    rawViews: {
      v_projects_and_contours: result.v1,
      v_commercial_deals_summary: result.v2,
      v_cash_collected_summary: result.v3,
      v_receivables_and_schedules: result.v4,
      v_barter_and_compensation_status: result.v5,
      v_fx_and_attribution_summary: result.v6,
    },
  }, null, 2));
} finally {
  await sql.end({ timeout: 3 }).catch(() => {});
}
