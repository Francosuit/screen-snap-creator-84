/** Single password rule for signup and password reset. Returns the problem in Spanish, or null when acceptable. */
export const PASSWORD_MIN = 8;
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `Usa al menos ${PASSWORD_MIN} caracteres.`;
  if (password.length > 72) return "Usa como máximo 72 caracteres.";
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) return "Combina letras y números.";
  return null;
}
