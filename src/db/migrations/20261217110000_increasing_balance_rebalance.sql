-- «С нарастающим остатком» (INCREASING_BALANCE): the schedule is built as an annuity.
-- When a customer payment (ПКО) leaves a month that is already due underpaid, that month is
-- closed at the amount actually paid and the following months are made equal again:
-- (their sum + shortfall) / their count. The contract total never changes.
--   * "Already due" = due_date on or before the last day of the payment's month.
--   * A month with no payment at all is NOT reduced: it stays overdue (only a partial payment
--     triggers the spread).
--   * Overpayment is not touched: as before, FIFO counts it toward the next months.
--   * Voiding a payment later does not undo an earlier spread (the audit log keeps the old rows).
-- Allocation mirrors src/utils/fifoPaymentAllocation.js: ACTIVE/POSTED payments, first the
-- down payment, then schedule rows by due_date, id.

CREATE OR REPLACE FUNCTION public.rebalance_increasing_balance_schedule(p_deal_id bigint, p_as_of date)
RETURNS integer
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  d public.deals%ROWTYPE;
  pool bigint;
  paid bigint;
  shortfall bigint;
  total bigint;
  future_count integer;
  unit bigint;
  share bigint;
  extra bigint;
  i integer;
  closed_id bigint;
  closed_amount bigint;
  closed_paid bigint;
  closed_due date;
  sched record;
  month_end date := (date_trunc('month', p_as_of) + interval '1 month - 1 day')::date;
  old_rows jsonb;
  stamp text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'); -- updated_at is text
  changes integer := 0;
BEGIN
  SELECT * INTO d FROM public.deals WHERE id = p_deal_id FOR UPDATE;
  IF NOT FOUND OR d.installment_type IS DISTINCT FROM 'INCREASING_BALANCE' OR (to_jsonb(d) ->> 'company_closure_snapshot') IS NOT NULL THEN -- column exists only in newer schemas
    RETURN 0;
  END IF;
  PERFORM 1 FROM public.deal_payment_schedules WHERE deal_id = d.id ORDER BY id FOR UPDATE;

  LOOP
    SELECT coalesce(sum(amount_minor), 0) INTO pool FROM public.payments
      WHERE deal_id = d.id AND status IN ('ACTIVE', 'POSTED');
    pool := greatest(0, pool - least(pool, coalesce(d.down_payment_minor, 0)));

    closed_id := NULL;
    FOR sched IN SELECT id, due_date::date AS due_on, amount_minor FROM public.deal_payment_schedules
                 WHERE deal_id = d.id ORDER BY due_date, id LOOP
      paid := least(pool, sched.amount_minor);
      pool := pool - paid;
      IF sched.due_on <= month_end AND paid > 0 AND paid < sched.amount_minor THEN
        closed_id := sched.id; closed_amount := sched.amount_minor; closed_paid := paid; closed_due := sched.due_on;
        EXIT;
      END IF;
    END LOOP;
    EXIT WHEN closed_id IS NULL;

    SELECT count(*) INTO future_count FROM public.deal_payment_schedules
      WHERE deal_id = d.id AND (due_date::date, id) > (closed_due, closed_id) AND due_date::date > month_end
        AND coalesce(status, '') <> 'CANCELLED';
    EXIT WHEN future_count = 0; -- nothing left to spread over: the month stays underpaid

    shortfall := closed_amount - closed_paid;
    SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.due_date, x.id), '[]'::jsonb) INTO old_rows
      FROM public.deal_payment_schedules x WHERE x.deal_id = d.id;

    -- All later months become equal again: (their sum + shortfall) / count, in whole dollars
    -- when the total allows it; leftover units go to the first rows.
    SELECT coalesce(sum(amount_minor), 0) + shortfall INTO total FROM public.deal_payment_schedules
      WHERE deal_id = d.id AND (due_date::date, id) > (closed_due, closed_id) AND due_date::date > month_end
        AND coalesce(status, '') <> 'CANCELLED';
    unit := CASE WHEN total % 100 = 0 THEN 100 ELSE 1 END;
    share := (total / unit) / future_count * unit;
    extra := (total - share * future_count) / unit; -- rows that get one more unit

    UPDATE public.deal_payment_schedules
       SET amount_minor = closed_paid, paid_amount_minor = closed_paid, status = 'PAID', updated_at = stamp
     WHERE id = closed_id;

    i := 0;
    FOR sched IN SELECT id FROM public.deal_payment_schedules
                 WHERE deal_id = d.id AND (due_date::date, id) > (closed_due, closed_id) AND due_date::date > month_end
                   AND coalesce(status, '') <> 'CANCELLED'
                 ORDER BY due_date, id LOOP
      i := i + 1;
      UPDATE public.deal_payment_schedules
         SET amount_minor = share + CASE WHEN i <= extra THEN unit ELSE 0 END, updated_at = stamp
       WHERE id = sched.id;
    END LOOP;

    INSERT INTO public.deal_audit_logs(deal_id, user_id, action, changes_json)
    VALUES (d.id, NULL, 'INCREASING_BALANCE_REBALANCE', jsonb_build_object(
      'as_of', p_as_of, 'closed_schedule_id', closed_id, 'planned_minor', closed_amount,
      'paid_minor', closed_paid, 'shortfall_minor', shortfall, 'spread_over', future_count,
      'old_schedules', old_rows));
    changes := changes + 1;
    EXIT WHEN changes >= 240;
  END LOOP;
  RETURN changes;
END $$;

REVOKE ALL ON FUNCTION public.rebalance_increasing_balance_schedule(bigint, date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION tozon_internal.rebalance_increasing_balance_on_payment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  IF NEW.deal_id IS NULL OR NEW.status NOT IN ('ACTIVE', 'POSTED') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('ACTIVE', 'POSTED') AND OLD.amount_minor IS NOT DISTINCT FROM NEW.amount_minor
     AND OLD.deal_id IS NOT DISTINCT FROM NEW.deal_id THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.deals WHERE id = NEW.deal_id AND installment_type = 'INCREASING_BALANCE') THEN
    PERFORM public.rebalance_increasing_balance_schedule(NEW.deal_id,
      CASE WHEN NEW.payment_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN left(NEW.payment_date, 10)::date
           ELSE (now() AT TIME ZONE 'Asia/Dushanbe')::date END);
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS zz_increasing_balance_rebalance ON public.payments;
CREATE TRIGGER zz_increasing_balance_rebalance AFTER INSERT OR UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION tozon_internal.rebalance_increasing_balance_on_payment();
