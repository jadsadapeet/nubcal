-- Run ONLY in the nubcal-test Supabase project, after supabase/schema.sql. Never in production.
-- Lets `nubcal-verify.mjs cleanup` delete the Uverify% test rows it creates.
grant delete on public.meal_logs to service_role;
