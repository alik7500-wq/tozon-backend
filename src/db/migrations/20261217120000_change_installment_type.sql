-- Change the installment type of an existing (signed or reserved) contract.
-- Rows that already received money (FIFO allocation, stored paid amount or PAID/PARTIAL status)
-- stay exactly as they are. Only untouched rows are recalculated; their count and due dates
-- are kept and their total stays the same, so the contract price never changes.
--   ANNUITY / INCREASING_BALANCE: equal amounts (whole dollars when the sum allows).
--   HYBRID: share% of the base in ordinary months, a top-up every N-th rebuilt month,
--           the last row closes the balance (same formula as buildHybridAmounts).
-- The schedule SMS trigger queues one «график изменён» message per transaction in CONFIRM mode,
-- so staff decide whether to send it.
CREATE OR REPLACE FUNCTION public.change_installment_type_atomic(p_deal_id bigint,p_user_id bigint,p_changes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
 d public.deals%ROWTYPE; r record; old_deal jsonb; old_plan jsonb; result jsonb;
 new_type text; new_settings jsonb; share numeric; every_n integer;
 paid bigint; pool bigint; alloc bigint;
 ids bigint[] := '{}'; amounts bigint[] := '{}'; k integer; total bigint := 0;
 unit bigint; base_share bigint; extra bigint; regular bigint; topup bigint; running bigint := 0; a bigint; i integer;
 stamp text := to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=p_user_id AND role='ADMIN' AND is_active=1) THEN
  RAISE EXCEPTION 'TYPE_CHANGE_INVALID: Менять тип рассрочки может только администратор'; END IF;
 IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'TYPE_CHANGE_INVALID: Некорректный запрос'; END IF;
 new_type := upper(coalesce(p_changes->>'installment_type',''));
 IF new_type NOT IN ('ANNUITY','HYBRID','INCREASING_BALANCE') THEN RAISE EXCEPTION 'TYPE_CHANGE_INVALID: Неизвестный тип рассрочки'; END IF;
 IF new_type='HYBRID' THEN
  share := coalesce((p_changes->'installment_settings'->>'regular_share_percent')::numeric,40);
  every_n := coalesce((p_changes->'installment_settings'->>'top_up_every_months')::integer,6);
  IF share<=0 OR share>=100 OR round(share,2)<>share THEN RAISE EXCEPTION 'TYPE_CHANGE_INVALID: Доля платежа в обычные месяцы должна быть больше 0%% и меньше 100%%'; END IF;
  IF every_n<2 OR every_n>60 THEN RAISE EXCEPTION 'TYPE_CHANGE_INVALID: Доплата должна приходиться на каждый 2–60-й месяц'; END IF;
  new_settings := jsonb_build_object('regular_share_percent',share,'top_up_every_months',every_n);
 END IF;

 SELECT * INTO d FROM public.deals WHERE id=p_deal_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'DEAL_NOT_FOUND'; END IF;
 IF d.status NOT IN ('SIGNED','RESERVED') OR d.payment_type NOT IN ('INSTALLMENT','PARTIAL_BARTER') THEN
  RAISE EXCEPTION 'TYPE_CHANGE_INVALID: Тип можно менять только у действующей рассрочки'; END IF;
 IF to_jsonb(d)->>'company_closure_snapshot' IS NOT NULL THEN
  RAISE EXCEPTION 'TYPE_CHANGE_INVALID: Договор закрыт при закрытии компании'; END IF;
 IF p_changes->>'expected_updated_at' IS NULL OR
  d.updated_at::timestamptz IS DISTINCT FROM (p_changes->>'expected_updated_at')::timestamptz THEN
  RAISE EXCEPTION 'STALE_DEAL'; END IF;
 IF d.installment_type=new_type AND (new_type<>'HYBRID' OR d.installment_settings IS NOT DISTINCT FROM new_settings) THEN
  RAISE EXCEPTION 'TYPE_CHANGE_INVALID: У договора уже этот тип рассрочки'; END IF;

 old_deal := to_jsonb(d);
 PERFORM id FROM public.payments WHERE deal_id=d.id ORDER BY id FOR UPDATE;
 PERFORM id FROM public.deal_payment_schedules WHERE deal_id=d.id ORDER BY id FOR UPDATE;
 SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.payment_number,x.id),'[]'::jsonb) INTO old_plan
  FROM public.deal_payment_schedules x WHERE x.deal_id=d.id;

 SELECT coalesce(sum(amount_minor),0) INTO paid FROM public.payments WHERE deal_id=d.id AND status IN ('ACTIVE','POSTED');
 pool := greatest(0,paid-coalesce(d.down_payment_minor,0));
 FOR r IN SELECT id,amount_minor,coalesce(paid_amount_minor,0) AS stored_paid,status
   FROM public.deal_payment_schedules WHERE deal_id=d.id AND status<>'CANCELLED' ORDER BY due_date,id LOOP
  alloc := least(pool,r.amount_minor); pool := pool-alloc;
  IF alloc=0 AND r.stored_paid=0 AND r.status NOT IN ('PAID','PARTIAL') THEN
   ids := ids||r.id; amounts := amounts||r.amount_minor; total := total+r.amount_minor;
  END IF;
 END LOOP;
 k := coalesce(array_length(ids,1),0);
 IF k=0 THEN RAISE EXCEPTION 'TYPE_CHANGE_INVALID: Все месяцы уже оплачены, пересчитывать нечего'; END IF;
 IF total<k THEN RAISE EXCEPTION 'TYPE_CHANGE_INVALID: Остаток слишком мал для пересчёта'; END IF;

 IF new_type='HYBRID' THEN
  regular := round(total*share/100.0/k);
  topup := round(total*(every_n-(every_n-1)*share/100.0)/k);
  FOR i IN 1..k LOOP
   IF i<k THEN a := CASE WHEN i%every_n=0 THEN topup ELSE regular END; running := running+a;
   ELSE a := total-running; END IF;
   IF a<=0 THEN RAISE EXCEPTION 'TYPE_CHANGE_INVALID: Для гибридного графика осталось слишком мало месяцев'; END IF;
   amounts[i] := a;
  END LOOP;
 ELSE
  unit := CASE WHEN total%100=0 AND total/100>=k THEN 100 ELSE 1 END;
  base_share := (total/unit)/k*unit; extra := ((total/unit)%k);
  FOR i IN 1..k LOOP amounts[i] := base_share + CASE WHEN i<=extra THEN unit ELSE 0 END; END LOOP;
 END IF;

 FOR i IN 1..k LOOP
  UPDATE public.deal_payment_schedules SET amount_minor=amounts[i],updated_at=stamp
   WHERE id=ids[i] AND amount_minor IS DISTINCT FROM amounts[i];
 END LOOP;
 UPDATE public.deals SET installment_type=new_type,installment_settings=new_settings,updated_at=stamp WHERE id=d.id;
 SELECT to_jsonb(x) INTO result FROM public.deals x WHERE x.id=d.id;
 INSERT INTO public.deal_audit_logs(deal_id,user_id,action,changes_json)
 VALUES(d.id,p_user_id,'INSTALLMENT_TYPE_CHANGED',jsonb_build_object(
  'old_type',d.installment_type,'old_settings',d.installment_settings,'new_type',new_type,'new_settings',new_settings,
  'rebuilt_rows',k,'rebuilt_total_minor',total,'old_schedules',old_plan,
  'new_schedules',(SELECT jsonb_agg(to_jsonb(x) ORDER BY payment_number,id) FROM public.deal_payment_schedules x WHERE x.deal_id=d.id),
  'old_deal',old_deal));
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.change_installment_type_atomic(bigint,bigint,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.change_installment_type_atomic(bigint,bigint,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
