import { describe, expect, it } from 'vitest';
import { canReviewCleaning } from '@/lib/suite/staff-access';
import { freeTaskError, isCleaningTask, type FreeTaskInput } from '@/lib/suite/task-rules';
const input: FreeTaskInput = { title: 'Preparar bienvenida', room: '101', dept: 'recepcion', priority: 'media', taskDate: '2026-12-28', deadline: '14:00', comments: '', assignee: '' };
describe('revisión independiente y tareas libres', () => {
  it('housekeeping no aprueba ni su limpieza ni la de otra camarera', () => {
    expect(canReviewCleaning('housekeeping','Ana',{cleanedBy:'Ana',cleanedByUserId:'ana'},'ana')).toBe(false);
    expect(canReviewCleaning('housekeeping','Ana',{cleanedBy:'Otra',cleanedByUserId:'otra'},'ana')).toBe(false);
  });
  it('dirección no puede revisar un ciclo que ejecutó, aunque cambie su nombre', () => expect(canReviewCleaning('director','Nombre nuevo',{cleanedBy:'Nombre antiguo',cleanedByUserId:'same'},'same')).toBe(false));
  it('un revisor autorizado diferente sí puede aprobar', () => expect(canReviewCleaning('director','Directora',{cleanedBy:'Ana',cleanedByUserId:'ana'},'director')).toBe(true));
  it('demo conserva revisión por otra persona y rechaza revisión propia', () => {
    expect(canReviewCleaning('owner','Juan',{cleanedBy:'María'})).toBe(true);
    expect(canReviewCleaning('owner','Juan',{cleanedBy:'Juan'})).toBe(false);
  });
  it('una tarea libre de housekeeping no abre un ciclo de habitación', () => {
    expect(isCleaningTask({dept:'housekeeping',kind:'general'})).toBe(false);
    expect(isCleaningTask({dept:'housekeeping',kind:'limpieza'})).toBe(true);
  });
  it('permite una tarea libre válida a recepción', () => expect(freeTaskError(input,'reception',['101'])).toBeNull());
  it('rechaza un departamento ajeno al puesto', () => expect(freeTaskError(input,'housekeeping',['101'])).toBe('No puedes crear tareas de este departamento.'));
  it('rechaza una habitación ajena al hotel', () => expect(freeTaskError(input,'director',['102'])).toBe('Selecciona una habitación del hotel.'));
  it('rechaza fechas inexistentes y horas inválidas', () => {
    expect(freeTaskError({...input,taskDate:'2026-02-30'},'director',['101'])).toBe('Indica una fecha válida.');
    expect(freeTaskError({...input,deadline:'24:00'},'director',['101'])).toBe('Indica una hora límite válida.');
  });
});
