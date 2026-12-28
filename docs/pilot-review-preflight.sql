-- READ ONLY. Save these results privately immediately before the approved deployment.
SELECT now() AS checked_at;
SELECT tablename,policyname,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname='public' ORDER BY tablename,policyname;
SELECT c.relname,c.relacl::text,c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname;
SELECT p.proname,pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('suite_apply_operations','suite_operational_guard');
SELECT tgname,tgrelid::regclass FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('public.hotel_tasks'::regclass,'public.hotel_room_operations'::regclass,'public.hotel_incidents'::regclass);
SELECT data->>'kind' kind,count(*) FROM public.hotel_tasks GROUP BY 1;
SELECT count(*) legacy_completed_without_start_identity FROM public.hotel_tasks t WHERE t.data->>'dept'='housekeeping' AND t.data->>'status'='completada' AND NOT EXISTS(SELECT 1 FROM public.audit_log a WHERE a.hotel_id=t.hotel_id AND a.entity='hotel_tasks' AND a.entity_key=t.id AND a.action='cleaning_start');
