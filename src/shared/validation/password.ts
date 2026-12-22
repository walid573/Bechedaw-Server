/**
 * Authoritative password policy shared by BetterAuth signup/credential hooks
 * and mirrored by the client signup form.
 *
 * Policy (Milestone 1):
 * - 8 to 128 characters (BetterAuth's maximum is 128).
 * - At least one uppercase ASCII letter.
 * - At least one lowercase ASCII letter.
 *
 * BetterAuth remains the only password hashing/storage authority; this module
 * only validates the plaintext value before BetterAuth processes it.
 */

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Returns a user-safe policy violation message, or null when compliant.
 * Never includes the password value itself.
 */
export function passwordPolicyError(password: unknown): string | null {
  if (typeof password !== "string" || password.length === 0) {
    return "Password is required";
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer`;
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password)) {
    return "Password must include at least one uppercase letter and one lowercase letter";
  }
  return null;
}

export function isPasswordPolicyCompliant(password: unknown): boolean {
  return passwordPolicyError(password) === null;
}
