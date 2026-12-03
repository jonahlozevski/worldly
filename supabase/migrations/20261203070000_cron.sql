-- Run the notification sender every 15 minutes. The shared secret lives in Vault (not in this public repo).
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('worldly-notify') where exists (select 1 from cron.job where jobname = 'worldly-notify');
select cron.schedule('worldly-notify', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://tjayxryojlwbpcfvgcik.supabase.co/functions/v1/notify',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb)
$$);
