BEGIN;

ALTER TABLE public.sms_messages
    DROP CONSTRAINT IF EXISTS sms_messages_status_check,
    ADD CONSTRAINT sms_messages_status_check
        CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'failed', 'delivery_unknown')),
    ADD COLUMN IF NOT EXISTS payom_checked_status text
        CHECK (payom_checked_status IN ('sent', 'delivered', 'not_accepted')),
    ADD COLUMN IF NOT EXISTS payom_checked_at timestamptz,
    ADD COLUMN IF NOT EXISTS payom_checked_by bigint;

-- Serialize the check and the transition to sending for the same Payom payload.
CREATE SCHEMA IF NOT EXISTS tozon_internal;
REVOKE ALL ON SCHEMA tozon_internal FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION tozon_internal.guard_payom_sms_dispatch() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF NEW.provider <> 'PAYOM' OR NEW.status <> 'sending' THEN
        RETURN NEW;
    END IF;

    IF NEW.payment_id IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('payom-payment:' || NEW.payment_id, 0));
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(
        jsonb_build_array(NEW.phone, NEW.sender_name, NEW.message)::text, 0
    ));

    IF EXISTS (
        SELECT 1
        FROM public.sms_messages previous
        WHERE previous.id <> NEW.id
          AND previous.provider = NEW.provider
          AND (
              (previous.phone = NEW.phone AND previous.sender_name = NEW.sender_name AND previous.message = NEW.message)
              OR previous.payment_id = NEW.payment_id
          )
          AND (
              (previous.payom_checked_status IS NULL AND (
                  previous.status IN ('sending', 'delivery_unknown')
                  OR (previous.status = 'failed' AND (
                      previous.error_code IN ('PAYOM_TIMEOUT', 'PAYOM_NETWORK_ERROR', 'PAYOM_HTTP_408')
                      OR previous.error_code ~ '^PAYOM_HTTP_5[0-9]{2}$'
                  ))
              ))
              OR (
                  COALESCE(previous.payom_checked_status, previous.status) IN ('sent', 'delivered')
                  AND (
                      previous.payment_id = NEW.payment_id
                      OR COALESCE(previous.payom_checked_at, previous.sent_at, previous.updated_at)
                          > clock_timestamp() - interval '1 minute'
                  )
              )
          )
    ) THEN
        RAISE EXCEPTION USING ERRCODE = 'P4091', MESSAGE = 'SMS_DUPLICATE_DISPATCH';
    END IF;

    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION tozon_internal.guard_payom_sms_dispatch() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_payom_sms_dispatch ON public.sms_messages;
CREATE TRIGGER guard_payom_sms_dispatch
    BEFORE INSERT OR UPDATE OF status ON public.sms_messages
    FOR EACH ROW EXECUTE FUNCTION tozon_internal.guard_payom_sms_dispatch();

COMMIT;
