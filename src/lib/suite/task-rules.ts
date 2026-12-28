import type { Task, Dept, Priority } from './data';
import { isCalendarDate } from './clock';
import { canOperateTask } from './staff-access';

export const isCleaningTask = (task: Pick<Task, 'dept' | 'kind'>) => task.dept === 'housekeeping' && task.kind !== 'general';
export interface FreeTaskInput { title: string; room: string; dept: Dept; priority: Priority; taskDate: string; deadline: string; comments: string; assignee: string; assigneeId?: string }
export function freeTaskError(input: FreeTaskInput, role: string, rooms: string[]): string | null {
  if (!canOperateTask(role, input.dept)) return 'No puedes crear tareas de este departamento.';
  if (!input.title.trim()) return 'Indica una descripción de la tarea.';
  if (!rooms.includes(input.room)) return 'Selecciona una habitación del hotel.';
  if (!isCalendarDate(input.taskDate)) return 'Indica una fecha válida.';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.deadline)) return 'Indica una hora límite válida.';
  return null;
}
