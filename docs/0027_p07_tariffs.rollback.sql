-- Isolated rollback only. Export tariff definitions privately before authorized real rollback.
DROP FUNCTION public.suite_save_tariff(uuid,text,bigint,jsonb);
DROP TABLE public.hotel_tariff_plans;
DROP FUNCTION public.suite_tariff_guard();
