-- DRAFT ONLY: narrow investigation of task creation, NOT applied to production.
-- Keep the existing management and maintenance branches; add only housekeeping's own department.
ALTER POLICY operational_insert ON public.hotel_tasks TO authenticated WITH CHECK (
  public.suite_can_access(hotel_id,'tareas') AND (
    public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['owner','director','reception']::public.hotel_role[])
    OR (data->>'dept'='mantenimiento' AND public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['maintenance']::public.hotel_role[]))
    OR (data->>'dept'='housekeeping' AND public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['housekeeping']::public.hotel_role[]))
  )
);
-- Existing update/delete policies and operational field guard stay unchanged.
-- Existing fields: room, title/comments, priority, day/dueDate, assignee and status.
-- This is a department-level permission, not a new per-assignee access model.