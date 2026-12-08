-- Run once in the Supabase SQL Editor after enabling pg_cron and pg_net,
-- creating Vault secret `order_automation_secret`, deploying the tracking-only
-- function, and storing the same value as Edge Function secret ORDER_AUTOMATION_SECRET.
select cron.schedule(
  'urbann-order-automation-every-minute',
  '* * * * *',
  $$
    select net.http_post(
      url := 'https://gezqgavjxonrpovcbdhe.supabase.co/functions/v1/process-order-automations',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-order-automation-secret', (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'order_automation_secret'
          limit 1
        )
      ),
      body := '{}'::jsonb
    );
  $$
);
