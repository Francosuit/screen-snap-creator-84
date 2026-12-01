CREATE OR REPLACE FUNCTION public.has_hotel_role(_hotel uuid, _uid uuid, _roles public.hotel_role[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT (auth.uid() IS NULL OR _uid = auth.uid()) AND (
    EXISTS (SELECT 1 FROM public.hotels h WHERE h.id = _hotel AND h.org_owner = _uid)
    OR EXISTS (SELECT 1 FROM public.hotel_members m WHERE m.hotel_id = _hotel AND m.user_id = _uid AND m.active AND m.role = ANY(_roles)))
$function$;